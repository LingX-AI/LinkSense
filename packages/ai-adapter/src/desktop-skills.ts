import { cp, lstat, mkdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import type { HarnessV2Skill } from "@ai-sdk/harness";
import { readWorkDirSkillsV2 } from "@ai-sdk/harness/utils";

import { createWorkspaceSandbox } from "./workspace-sandbox.js";

const maxFileBytes = 256 * 1024;
const maxTotalBytes = 512 * 1024;
const maxFiles = 200;
const maxEntries = 800;

type DiscoveryOptions = {
  environment: Readonly<Record<string, string>>;
  bashPath?: string | undefined;
  signal: AbortSignal;
};

export function readProjectHarnessSkills(options: DiscoveryOptions & {
  workspace: string;
  includeReferenceFiles: boolean;
}): Promise<HarnessV2Skill[]> {
  return readSkillDirectory(options.workspace, ".agents/skills", options.includeReferenceFiles, options);
}

export async function readLinkedHarnessSkills(options: DiscoveryOptions & {
  folders: readonly string[];
  runtimeHome: string;
  includeReferenceFiles: boolean;
}): Promise<HarnessV2Skill[]> {
  const { folders, runtimeHome, signal } = options;
  if (!folders.length) return [];
  const staging = join(runtimeHome, "linked-skills");
  await mkdir(staging, { mode: 0o700 });
  const seen = new Set<string>();
  let entries = 0;
  let files = 0;
  let bytes = 0;
  for (const folder of folders) {
    const name = basename(folder);
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/u.test(name) || seen.has(name)) continue;
    seen.add(name);
    const target = join(staging, name);
    await cp(folder, target, {
      recursive: true,
      filter: async source => {
        signal.throwIfAborted();
        if (++entries > maxEntries) return false;
        const name = basename(source);
        if (name.startsWith(".") || name === "node_modules") return false;
        const file = await lstat(source).catch(() => null);
        if (file?.isDirectory()) return true;
        if (!file?.isFile() || (!options.includeReferenceFiles && name !== "SKILL.md") ||
          file.nlink !== 1 || file.size > maxFileBytes ||
          files >= maxFiles || bytes + file.size > maxTotalBytes) return false;
        files += 1;
        bytes += file.size;
        return true;
      },
    }).catch(async error => {
      signal.throwIfAborted();
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      await rm(target, { recursive: true, force: true });
    });
  }
  return readSkillDirectory(runtimeHome, "linked-skills", options.includeReferenceFiles, options);
}

async function readSkillDirectory(
  workspace: string,
  directory: string,
  includeReferenceFiles: boolean,
  options: DiscoveryOptions,
): Promise<HarnessV2Skill[]> {
  const sandbox = createWorkspaceSandbox(workspace, "Workspace skills", undefined, {
    inheritProcessEnvironment: false,
    processEnvironment: options.environment,
    bashPath: options.bashPath,
  });
  try {
    const discovered = await readWorkDirSkillsV2({
      sandboxSession: sandbox,
      directoryPaths: [directory],
      includeReferenceFiles,
      maxFileBytes,
      maxTotalBytes,
      maxFiles,
      abortSignal: options.signal,
    });
    return discovered[directory] ?? [];
  } finally {
    await sandbox.stop();
  }
}
