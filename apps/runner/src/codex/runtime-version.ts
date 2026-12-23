import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

import { isolatedChildInvocation, type ProcessIdentity } from "../child-process-isolation.js";
import { CODEX_SCHEMA_VERSION } from "./protocol.js";

const execFileAsync = promisify(execFile);
const versionOutputSchema = z.string().trim().regex(/^codex-cli \d+\.\d+\.\d+$/u);

export type CodexVersionCommand = (
  command: string,
  args: string[],
  options: { encoding: "utf8"; timeout: number; maxBuffer: number; env?: NodeJS.ProcessEnv },
) => Promise<{ stdout: string }>;

/** Resolve on the Worker's PATH before switching to the restricted task PATH. */
export function resolveCodexCommand(command: string, searchPath: string): string {
  if (process.platform === "win32") return resolveWindowsCodexCommand(command, searchPath);
  if (basename(command) !== command) return resolve(command);
  for (const directory of searchPath.split(delimiter).filter(isAbsolute)) {
    const executable = join(directory, command);
    try {
      accessSync(executable, constants.X_OK);
      if (statSync(executable).isFile()) return executable;
    } catch {
      // As with execvp, inaccessible entries do not stop the PATH search.
    }
  }
  throw new Error(`Cannot find Codex ${CODEX_SCHEMA_VERSION}; check the worker image and CODEX_BIN`);
}

function resolveWindowsCodexCommand(command: string, searchPath: string): string {
  const name = basename(command);
  const directories = name === command
    ? searchPath.split(delimiter).filter(isAbsolute)
    : [dirname(resolve(command))];
  for (const directory of directories) {
    if (!/\.cmd$/iu.test(name)) {
      const executable = join(directory, /\.exe$/iu.test(name) ? name : `${name}.exe`);
      if (existsSync(executable)) return executable;
    }
    if (!/^codex(?:\.cmd)?$/iu.test(name) || !existsSync(join(directory, "codex.cmd"))) continue;

    // npm's .cmd shim needs a shell. Use the native package shipped with the pinned CLI instead.
    const modules = basename(directory) === ".bin" ? dirname(directory) : join(directory, "node_modules");
    const cli = join(modules, "@openai", "codex");
    const triple = process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
    const platformPackage = `@openai/codex-win32-${process.arch}`;
    for (const root of [join(cli, "node_modules", platformPackage), join(modules, platformPackage), cli]) {
      const binary = join(root, "vendor", triple, "bin", "codex.exe");
      if (existsSync(binary)) return binary;
    }
  }
  throw new Error(`Cannot find native Codex ${CODEX_SCHEMA_VERSION}; set CODEX_BIN to the full path to codex.exe`);
}

/** Check the pinned version before launching a Codex session. */
export async function assertCodexRuntimeVersion(
  input: { command: string; processIdentity?: ProcessIdentity; environment?: NodeJS.ProcessEnv },
  runCommand: CodexVersionCommand = execFileAsync,
): Promise<string> {
  const invocation = isolatedChildInvocation(input.command, ["--version"], input.processIdentity);
  let stdout: string;
  try {
    ({ stdout } = await runCommand(invocation.command, invocation.args, {
      encoding: "utf8",
      timeout: 10_000,
      maxBuffer: 4096,
      ...(input.environment ? { env: input.environment } : {}),
    }));
  } catch {
    throw new Error(
      `Unable to verify Codex ${CODEX_SCHEMA_VERSION}; check the worker image and CODEX_BIN`,
    );
  }
  const output = versionOutputSchema.safeParse(stdout);
  if (!output.success) {
    throw new Error("Codex returned an invalid version response");
  }
  const actualVersion = output.data.slice("codex-cli ".length);
  if (actualVersion !== CODEX_SCHEMA_VERSION) {
    throw new Error(
      `Codex version mismatch: expected ${CODEX_SCHEMA_VERSION}, received ${actualVersion}`,
    );
  }
  return actualVersion;
}
