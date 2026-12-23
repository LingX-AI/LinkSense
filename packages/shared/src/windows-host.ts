import { spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, delimiter, isAbsolute, join } from "node:path";

// Git's MSYS shell and coreutils share a directory. System32/bash.exe runs WSL.
export function findWindowsGitBash(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const roots = env.ProgramFiles ? [join(env.ProgramFiles, "Git")] : [];
  for (const directory of (env.PATH ?? "").split(delimiter).filter(isAbsolute)) {
    if (/^(cmd|bin)$/iu.test(basename(directory)) && existsSync(join(directory, "git.exe"))) {
      roots.push(join(directory, ".."));
    }
  }
  for (const root of roots) {
    const shell = join(root, "usr", "bin", "bash.exe");
    if (existsSync(shell)) return shell;
  }
  return undefined;
}

export function windowsGitBash(env: NodeJS.ProcessEnv = process.env): string {
  const shell = findWindowsGitBash(env);
  if (!shell) throw new Error("Bash tools require Git for Windows. Add its cmd directory to PATH.");
  return shell;
}

export function windowsSystemDirectory(): string {
  const root = process.env.SystemRoot ?? "";
  if (process.platform === "win32" && !isAbsolute(root)) throw new Error("Missing Windows system directory");
  return join(root, "System32");
}

export function stopWindowsProcessTree(pid: number, run = spawnSync): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) throw new Error("Invalid child PID");
  const result = run(join(windowsSystemDirectory(), "taskkill.exe"), ["/pid", String(pid), "/t", "/f"], {
    windowsHide: true, timeout: 5_000,
  });
  if (result.error) throw result.error;
  if (result.status === 0) return true;
  // Ctrl+C can reach the console children ahead of taskkill.
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
  throw new Error(`Failed to stop Windows process tree ${pid}`);
}

export function killWindowsProcessTree(
  child: Pick<ChildProcess, "exitCode" | "signalCode"> & { pid?: number | undefined },
): void {
  if (child.pid && child.exitCode === null && child.signalCode === null) stopWindowsProcessTree(child.pid);
}
