import { readdir, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import type { HarnessV2Skill, HarnessV2SkillFile } from "@ai-sdk/harness";
import { mergeSkillsV2 } from "@ai-sdk/harness/utils";
import { parseDocument } from "yaml";

import { readBoundedSandboxFile } from "./workspace-sandbox.js";

const maxFileBytes = 256 * 1024;
const maxTotalBytes = 512 * 1024;
const maxFiles = 200;
const maxEntries = 800;
const maxDepth = 8;
const utf8 = new TextDecoder();

type DiscoveryOptions = {
  includeReferenceFiles: boolean;
  signal?: AbortSignal;
};

type Budget = { bytes: number; files: number; entries: number };

export async function readProjectHarnessSkills({ workspace, ...options }: DiscoveryOptions & {
  workspace: string;
}): Promise<HarnessV2Skill[]> {
  options.signal?.throwIfAborted();
  const root = await realpath(workspace).catch(() => null);
  if (!root) return [];
  const directory = await skillPath(join(root, ".agents", "skills"), root);
  if (!directory) return [];
  const folders = (await visibleEntries(directory))
    .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
    .map(entry => join(directory, entry.name));
  return readSkillFolders(folders, options, root);
}

export function readLinkedHarnessSkills({ folders, ...options }: DiscoveryOptions & {
  folders: readonly string[];
}): Promise<HarnessV2Skill[]> {
  const unique = new Map<string, string>();
  for (const folder of folders) {
    const name = basename(folder);
    if (/^[a-z0-9][a-z0-9-]{0,63}$/u.test(name) && !unique.has(name)) unique.set(name, folder);
  }
  return readSkillFolders([...unique.values()].sort((a, b) => basename(a).localeCompare(basename(b))), options);
}

async function skillPath(path: string, workspace?: string) {
  const target = await realpath(path).catch(() => null);
  if (!target) return null;
  // Project aliases may stay within the workspace. Linked folders only expose their own files.
  if (!workspace) return path === target ? target : null;
  const fromRoot = relative(workspace, target);
  return fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot) ? null : target;
}

async function visibleEntries(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  return entries.filter(({ name }) => !name.startsWith(".") && name !== "node_modules" && !name.includes("\\"))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function hasBudget(budget: Budget) {
  return budget.bytes > 0 && budget.files > 0 && budget.entries > 0;
}

async function readText(path: string, budget: Budget, signal?: AbortSignal) {
  const limit = Math.min(maxFileBytes, budget.bytes);
  const bytes = await readBoundedSandboxFile(path, limit, signal).catch(() => null);
  signal?.throwIfAborted();
  if (!bytes) return null;
  budget.files--;
  budget.bytes -= bytes.length;
  return utf8.decode(bytes);
}

function parseSkill(name: string, source: string): HarnessV2Skill | null {
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  const end = lines.indexOf("---", 1);
  if (lines[0] !== "---" || end < 0) return null;
  try {
    const document = parseDocument(lines.slice(1, end).join("\n"), { schema: "failsafe", prettyErrors: false });
    const declaredName = document.get("name");
    const description = document.get("description");
    if (document.errors.length || typeof description !== "string" || !description.trim()) return null;
    if (declaredName != null && (typeof declaredName !== "string" || (declaredName.trim() && declaredName.trim() !== name))) {
      return null;
    }
    return { name, description: description.trim(), content: lines.slice(end + 1).join("\n").trim() };
  } catch {
    return null;
  }
}

async function readSkillFolders(folders: readonly string[], options: DiscoveryOptions, workspace?: string) {
  const { includeReferenceFiles, signal } = options;
  signal?.throwIfAborted();
  const budget = { bytes: maxTotalBytes, files: maxFiles, entries: maxEntries };
  const skills: HarnessV2Skill[] = [];
  for (const folder of folders) {
    signal?.throwIfAborted();
    if (!hasBudget(budget)) break;
    budget.entries--;
    const directory = await skillPath(folder, workspace);
    const manifest = directory && await skillPath(join(directory, "SKILL.md"), workspace);
    if (!directory || !manifest) continue;
    const source = await readText(manifest, budget, signal);
    const skill = source === null ? null : parseSkill(basename(folder), source);
    if (!skill) continue;
    const files = includeReferenceFiles ? await readReferences(directory, budget, signal, workspace) : [];
    skills.push(files.length ? { ...skill, files } : skill);
  }
  signal?.throwIfAborted();
  return mergeSkillsV2({ configured: skills, workDir: [] });
}

async function readReferences(root: string, budget: Budget, signal?: AbortSignal, workspace?: string) {
  const files: HarnessV2SkillFile[] = [];
  const visited = new Set([root]);
  async function walk(directory: string, prefix: string, depth: number) {
    if (!hasBudget(budget) || depth >= maxDepth) return;
    for (const entry of await visibleEntries(directory)) {
      signal?.throwIfAborted();
      if (!hasBudget(budget)) break;
      if (!prefix && entry.name === "SKILL.md") continue;
      budget.entries--;
      const canonical = await skillPath(join(directory, entry.name), workspace);
      if (!canonical) continue;
      const info = entry.isSymbolicLink() ? await stat(canonical).catch(() => null) : entry;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (info?.isDirectory() && !visited.has(canonical)) {
        visited.add(canonical);
        await walk(canonical, path, depth + 1);
      } else if (info?.isFile()) {
        const content = await readText(canonical, budget, signal);
        if (content !== null) files.push({ path, content });
      }
    }
  }
  await walk(root, "", 0);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
