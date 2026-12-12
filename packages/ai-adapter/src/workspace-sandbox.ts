import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { constants } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";
import { Readable, Writable } from "node:stream";

import type {
  Experimental_SandboxProcess,
  Experimental_SandboxSession,
  Experimental_WritableSandboxProcess,
} from "@ai-sdk/provider-utils";

type ProcessOptions = Omit<Parameters<Experimental_SandboxSession["spawn"]>[0], "stdin"> & {
  stdin?: boolean;
};

const maxCommandOutputBytes = 1024 * 1024;

// Drain the pipe while retaining a byte tail for Pi's own tool output truncation.
async function readCommandOutput(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  let buffer: Buffer = Buffer.alloc(0);
  let totalBytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const bytes = chunk.value;
      const nextTotal = totalBytes + bytes.length;
      const needed = Math.min(maxCommandOutputBytes, nextTotal);
      if (needed > buffer.length) {
        const grown = Buffer.allocUnsafe(Math.min(maxCommandOutputBytes, Math.max(needed, buffer.length * 2)));
        buffer.copy(grown, 0, 0, totalBytes);
        buffer = grown;
      }
      const retained = bytes.subarray(Math.max(0, bytes.length - maxCommandOutputBytes));
      const writeOffset = (nextTotal - retained.length) % maxCommandOutputBytes;
      const contiguous = Math.min(retained.length, maxCommandOutputBytes - writeOffset);
      buffer.set(retained.subarray(0, contiguous), writeOffset);
      buffer.set(retained.subarray(contiguous), 0);
      totalBytes = nextTotal;
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes <= maxCommandOutputBytes) return buffer.toString("utf8", 0, totalBytes);
  const start = totalBytes % maxCommandOutputBytes;
  const tail = Buffer.concat([buffer.subarray(start), buffer.subarray(0, start)]);
  let offset = 0;
  // The first retained byte may be inside a UTF-8 character.
  while (offset < 3 && (tail.readUInt8(offset) & 0xc0) === 0x80) offset += 1;
  return tail.toString("utf8", offset);
}

/**
 * Runs an agent's builtin tools against one task workspace.
 *
 * Isolation comes from the Worker hosting this process, exactly as it does for
 * Codex: the task runs as a low-privileged identity inside a container with a
 * bounded filesystem and network. This object resolves paths and executes
 * commands; it is a tool backend, not a security boundary.
 */
export function createWorkspaceSandbox(
  workspace: string,
  description = "Task workspace",
): Experimental_SandboxSession {
  const root = resolve(workspace);

  const resolvePath = (target: string): string => {
    if (target.includes("\0")) throw new Error("path contains a NUL byte");
    return isAbsolute(target) ? resolve(target) : resolve(root, target);
  };
  const isMissing = (error: unknown): boolean =>
    (error as NodeJS.ErrnoException).code === "ENOENT";

  const startCommand = (input: ProcessOptions): Experimental_WritableSandboxProcess => {
    input.abortSignal?.throwIfAborted();
    const child = spawn("/bin/bash", ["-c", input.command], {
      cwd: input.workingDirectory ? resolvePath(input.workingDirectory) : root,
      env: { ...process.env, ...(input.env ?? {}) },
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let closed = false;
    const killGroup = (): void => {
      if (closed || child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      }
    };
    const exited = new Promise<{ exitCode: number }>((resolveExit, reject) => {
      child.once("exit", (code, signal) => {
        if (input.abortSignal?.aborted) {
          reject(input.abortSignal.reason);
          return;
        }
        const signalNumber = signal === null ? undefined : constants.signals[signal];
        resolveExit({ exitCode: code ?? (signalNumber === undefined ? 1 : 128 + signalNumber) });
      });
      child.once("error", reject);
    });
    child.once("close", () => {
      closed = true;
      input.abortSignal?.removeEventListener("abort", killGroup);
    });
    exited.catch(() => undefined);
    input.abortSignal?.addEventListener("abort", killGroup, { once: true });
    if (input.abortSignal?.aborted) killGroup();
    return {
      ...(child.pid === undefined ? {} : { pid: child.pid }),
      stdout: Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>,
      stderr: Readable.toWeb(child.stderr!) as ReadableStream<Uint8Array>,
      stdin: Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      wait: () => exited,
      kill: async () => {
        killGroup();
      },
    };
  };

  return {
    description,
    async readFile(options) {
      options.abortSignal?.throwIfAborted();
      const path = resolvePath(options.path);
      try {
        await lstat(path);
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
      return Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>;
    },
    async readBinaryFile(options) {
      options.abortSignal?.throwIfAborted();
      try {
        return new Uint8Array(await readFile(resolvePath(options.path)));
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    async readTextFile(options) {
      options.abortSignal?.throwIfAborted();
      let text: string;
      try {
        text = await readFile(resolvePath(options.path), {
          encoding: (options.encoding ?? "utf-8") as BufferEncoding,
        });
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
      if (options.startLine === undefined && options.endLine === undefined) return text;
      const lines = text.split("\n");
      const start = Math.max((options.startLine ?? 1) - 1, 0);
      const end = options.endLine === undefined ? lines.length : Math.min(options.endLine, lines.length);
      return lines.slice(start, end).join("\n");
    },
    async writeFile(options) {
      options.abortSignal?.throwIfAborted();
      const path = resolvePath(options.path);
      await mkdir(dirname(path), { recursive: true });
      const output = createWriteStream(path);
      const finished = new Promise<void>((resolveWrite, reject) => {
        output.once("finish", resolveWrite);
        output.once("error", reject);
      });
      await options.content.pipeTo(Writable.toWeb(output) as WritableStream<Uint8Array>);
      await finished;
    },
    async writeBinaryFile(options) {
      options.abortSignal?.throwIfAborted();
      const path = resolvePath(options.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, options.content);
    },
    async writeTextFile(options) {
      options.abortSignal?.throwIfAborted();
      const path = resolvePath(options.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, options.content, options.encoding as BufferEncoding | undefined);
    },
    async stat(options) {
      options.abortSignal?.throwIfAborted();
      const path = resolvePath(options.path);
      try {
        // The contract follows symbolic links.
        const info = await stat(path);
        return {
          type: info.isDirectory()
            ? ("directory" as const)
            : info.isFile()
              ? ("file" as const)
              : ("other" as const),
          size: info.size,
        };
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    async listDirectory(options) {
      options.abortSignal?.throwIfAborted();
      let entries;
      try {
        entries = await readdir(resolvePath(options.path), { withFileTypes: true });
      } catch (error) {
        // The contract resolves to null for a missing directory and rejects
        // only when the path exists but is not a directory.
        if (isMissing(error)) return null;
        throw error;
      }
      return entries.map((entry) => ({
        name: entry.name,
        type: entry.isSymbolicLink()
          ? ("symlink" as const)
          : entry.isDirectory()
            ? ("directory" as const)
            : entry.isFile()
              ? ("file" as const)
              : ("other" as const),
      }));
    },
    async deleteFile(options) {
      options.abortSignal?.throwIfAborted();
      try {
        await unlink(resolvePath(options.path));
        return true;
      } catch (error) {
        if (isMissing(error)) return false;
        throw error;
      }
    },
    spawn: (async (options: ProcessOptions) => {
      const started = startCommand(options);
      // The contract only exposes a writable stdin when the caller asked for it.
      if (options.stdin === true) return started;
      const { stdin: _stdin, ...withoutStdin } = started;
      return withoutStdin;
    }) as Experimental_SandboxSession["spawn"],
    async run(options) {
      const child = startCommand(options);
      const result = [
        child.wait(),
        readCommandOutput(child.stdout),
        readCommandOutput(child.stderr),
        child.stdin.close(),
      ] as const;
      try {
        const [exit, stdout, stderr] = await Promise.all(result);
        options.abortSignal?.throwIfAborted();
        return { exitCode: exit.exitCode, stdout, stderr };
      } catch (error) {
        await child.kill();
        await Promise.allSettled(result);
        options.abortSignal?.throwIfAborted();
        throw error;
      }
    },
  };
}
