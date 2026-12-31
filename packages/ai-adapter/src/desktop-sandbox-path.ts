import { execFile, type ChildProcess } from "node:child_process";
import { win32 } from "node:path";

export function toWindowsSandboxPath(path: string): string {
  const drive = /^([a-z]):[\\/](.*)$/iu.exec(path);
  if (!drive || path.includes("\0")) throw new Error("HARNESS_WINDOWS_PATH_UNSUPPORTED");
  return `/${drive[1]!.toLowerCase()}/${drive[2]!.replaceAll("\\", "/")}`;
}

export function fromWindowsSandboxPath(path: string): string {
  const drive = /^\/([a-z])(?:\/(.*))?$/iu.exec(path);
  if (!drive) return path;
  return win32.normalize(`${drive[1]!.toUpperCase()}:\\${drive[2] ?? ""}`);
}

export function killWindowsProcessTree(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const taskkill = win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
  return new Promise(resolve => {
    execFile(taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 2_000 }, error => {
      if (error && child.exitCode === null && child.signalCode === null) child.kill();
      resolve();
    });
  });
}
