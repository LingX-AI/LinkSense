import { spawn, type SpawnOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type OutgoingHttpHeaders,
  type Server,
} from "node:http";
import { constants } from "node:os";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { Readable, Writable } from "node:stream";
import { fromWindowsSandboxPath, killWindowsProcessTree, toWindowsSandboxPath } from "./desktop-sandbox-path.js";

import type {
  HarnessV2NetworkSandboxSession,
  HarnessV2RequestTransformation,
} from "@ai-sdk/harness";
import type {
  Experimental_SandboxProcess,
  Experimental_SandboxSession,
  Experimental_WritableSandboxProcess,
} from "@ai-sdk/provider-utils";

type ProcessOptions = Omit<Parameters<Experimental_SandboxSession["spawn"]>[0], "stdin"> & {
  stdin?: boolean;
};
export interface WorkspaceFileChange {
  path: string;
  operation: "add" | "update";
  before?: string;
  after?: string;
}

type WorkspaceSandboxSession = HarnessV2NetworkSandboxSession & {
  addRequestTransformations: NonNullable<
    HarnessV2NetworkSandboxSession["addRequestTransformations"]
  >;
  drainFileChanges(): WorkspaceFileChange[];
};

type WorkspaceSandboxOptions = {
  modelGatewayBaseUrl?: string;
  /** The owner's non-secret shell environment for built-in workspace tools. */
  toolEnvironment?: Readonly<Record<string, string>>;
  /** Session-private environment applied before the harness overrides. */
  processEnvironment?: Readonly<Record<string, string>>;
  /** Keep the host environment out of an in-process, multi-session caller. */
  inheritProcessEnvironment?: boolean;
  bashPath?: string | undefined;
  devServer?: DevServerObserver;
};

export interface DetachedDevServer {
  id: string;
  command: string;
  title: string;
  stop(): Promise<void>;
}

export interface DevServerObserver {
  started(server: DetachedDevServer): void;
  output(id: string, chunk: string): void;
  exited(id: string, exitCode: number): void;
}

const developmentCommandPattern = /(?:\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|preview|serve)\b|\b(?:vite|next|astro|webpack(?:-dev-server)?|parcel|uvicorn|flask|http\.server|php\s+-S|go\s+run|cargo\s+run|dotnet\s+run|rails\s+server|docker\s+compose\s+up)\b)/iu;

function isDevelopmentServerCommand(command: string): boolean {
  return developmentCommandPattern.test(command) && !/\b(?:kill|pkill|stop)\b/iu.test(command);
}

function developmentServerTitle(command: string): string {
  const match = command.match(/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([^\s;&|]+)/iu);
  return match?.[1] ? `${match[1]} server` : "Development server";
}

const maxCommandOutputBytes = 1024 * 1024;
const maxFileChangePreviewBytes = 512 * 1024;
const maxPendingFileChanges = 256;

function boundedFilePreview(value: string | undefined): string | undefined {
  return value !== undefined && !value.includes("\0") &&
    Buffer.byteLength(value, "utf8") <= maxFileChangePreviewBytes ? value : undefined;
}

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
  id: string = randomUUID(),
  options: WorkspaceSandboxOptions = {},
): WorkspaceSandboxSession {
  const root = resolve(workspace);
  const windows = process.platform === "win32";
  const shell = windows ? options.bashPath : "/bin/bash";
  if (!shell || !isAbsolute(shell)) throw new Error("HARNESS_WINDOWS_BASH_REQUIRED");
  const sandboxRoot = windows ? toWindowsSandboxPath(root) : root;
  const native = (path: string) => windows ? fromWindowsSandboxPath(path) : path;
  const pendingFileChanges: WorkspaceFileChange[] = [];
  const recordFileChange = (path: string, operation: WorkspaceFileChange["operation"], before: string | undefined, after: string): void => {
    const relativePath = relative(root, path);
    if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) return;
    if (pendingFileChanges.length >= maxPendingFileChanges) return;
    const beforePreview = boundedFilePreview(before);
    const afterPreview = boundedFilePreview(after);
    pendingFileChanges.push({
      path: relativePath.split(sep).join("/"),
      operation,
      ...(beforePreview === undefined ? {} : { before: beforePreview }),
      ...(afterPreview === undefined ? {} : { after: afterPreview }),
    });
  };
  const processEnvironment = options.processEnvironment === undefined ? undefined : {
    ...options.processEnvironment,
    ...(windows && options.processEnvironment.HOME && {
      HOME: toWindowsSandboxPath(options.processEnvironment.HOME),
      USERPROFILE: options.processEnvironment.HOME,
      // Git Bash otherwise converts loopback URLs and JSON-bearing arguments heuristically.
      MSYS2_ARG_CONV_EXCL: "*",
    }),
  };
  const running = new Set<() => Promise<void>>();
  const requestTransformations: HarnessV2RequestTransformation[] = [];
  const gateway = options.modelGatewayBaseUrl ? new URL(options.modelGatewayBaseUrl) : undefined;
  if (gateway && (gateway.protocol !== "http:" || gateway.hostname !== "127.0.0.1" ||
      !gateway.port || gateway.username || gateway.password || gateway.pathname !== "/v1" ||
      gateway.search || gateway.hash)) {
    throw new Error("Request transformations require a loopback HTTP model gateway");
  }
  let localProxyPromise: Promise<{ origin: string; server: Server }> | undefined;

  const resolvePath = (target: string): string => {
    if (target.includes("\0")) throw new Error("path contains a NUL byte");
    const path = native(target);
    return isAbsolute(path) ? resolve(path) : resolve(root, path);
  };
  const isMissing = (error: unknown): boolean =>
    (error as NodeJS.ErrnoException).code === "ENOENT";

  const startLocalProxy = async (
    target: URL,
  ): Promise<{ origin: string; server: Server }> => {
    if (localProxyPromise !== undefined) {
      const proxy = await localProxyPromise;
      if (proxy.server.listening) return proxy;
    }
    localProxyPromise = new Promise((resolveProxy, reject) => {
      const server = createServer((incoming, response) => {
        const requestPath = incoming.url ?? "/";
        if (!requestPath.startsWith("/") || requestPath.startsWith("//") || requestPath.includes("\\")) {
          response.writeHead(400).end();
          return;
        }
        const upstreamUrl = new URL(requestPath, target);
        // WHATWG URL parsing treats scheme-relative and backslash paths as
        // another origin; the loopback proxy must only reach its gateway.
        if (upstreamUrl.origin !== target.origin) {
          response.writeHead(400).end();
          return;
        }
        const headers: OutgoingHttpHeaders = { ...incoming.headers };
        delete headers.host;
        for (const transformation of requestTransformations) {
          if (
            matchesTransformation(
              transformation,
              upstreamUrl,
              incoming.headers,
              incoming.method,
            )
          ) {
            Object.assign(headers, transformation.transform.headers);
          }
        }
        const upstream = httpRequest({
          hostname: "127.0.0.1",
          port: Number(target.port),
          path: upstreamUrl.pathname + upstreamUrl.search,
          method: incoming.method,
          headers,
        });
        upstream.on("error", () => {
          if (!response.headersSent) response.writeHead(502);
          response.end();
        });
        upstream.on("response", (upstreamResponse) => {
          response.writeHead(
            upstreamResponse.statusCode ?? 502,
            upstreamResponse.headers,
          );
          upstreamResponse.pipe(response);
        });
        response.once("close", () => upstream.destroy());
        incoming.pipe(upstream);
      });
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (address === null || typeof address === "string") {
          server.close();
          reject(new Error("Unable to bind the local request-transformation proxy"));
          return;
        }
        server.unref();
        resolveProxy({ origin: `http://127.0.0.1:${address.port}`, server });
      });
      server.unref();
    });
    return localProxyPromise;
  };

  const prepareCommandOptions = async <T extends ProcessOptions>(
    options: T,
  ): Promise<T> => {
    if (requestTransformations.length === 0) return options;
    if (!gateway) throw new Error("Request transformations require a model gateway");
    const targetOrigin = gateway.origin;
    const proxy = await startLocalProxy(gateway);
    const proxiedEnvironment = Object.fromEntries(
      Object.entries(options.env ?? {}).map(([key, value]) => {
        const url = URL.canParse(value) ? new URL(value) : undefined;
        return [
          key,
          url !== undefined && url.origin === targetOrigin
            ? value.replace(url.origin, proxy.origin)
            : value,
        ];
      }),
    );
    let command = options.command;
    command = command.replaceAll(targetOrigin, proxy.origin);
    return {
      ...options,
      ...(options.env === undefined ? {} : { env: proxiedEnvironment }),
      command,
    };
  };

  const closeLocalProxy = async () => {
    const pending = localProxyPromise;
    localProxyPromise = undefined;
    if (pending === undefined) return;
    const proxy = await pending.catch(() => undefined);
    if (proxy === undefined) return;
    proxy.server.closeAllConnections();
    await new Promise<void>((resolveClose) => {
      proxy.server.close(() => resolveClose());
    });
  };

  const startCommand = (input: ProcessOptions): Experimental_WritableSandboxProcess => {
    input.abortSignal?.throwIfAborted();
    const spawnOptions: SpawnOptions = {
      cwd: input.workingDirectory ? resolvePath(input.workingDirectory) : root,
      env: {
        ...(options.inheritProcessEnvironment === false ? {} : process.env),
        ...processEnvironment,
        ...options.toolEnvironment,
        ...(input.env ?? {}),
        ...(windows && input.env?.CODEX_HOME && { CODEX_HOME: native(input.env.CODEX_HOME) }),
      },
      windowsHide: true,
      detached: !windows,
      stdio: ["pipe", "pipe", "pipe"],
    };
    if (options.devServer && isDevelopmentServerCommand(input.command)) {
      const child = spawn(shell, ["-c", input.command], spawnOptions);
      const id = randomUUID();
      let closed = false;
      let stopping: Promise<void> | undefined;
      const kill = async (): Promise<void> => {
        if (closed || child.pid === undefined) return;
        if (windows) return stopping ??= killWindowsProcessTree(child);
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
        }
      };
      const sendOutput = (chunk: Buffer) => options.devServer?.output(id, chunk.toString("utf8"));
      child.stdout?.on("data", sendOutput);
      child.stderr?.on("data", sendOutput);
      child.once("close", () => { closed = true; });
      child.once("exit", (code, signal) => {
        const signalNumber = signal === null ? undefined : constants.signals[signal];
        options.devServer?.exited(id, code ?? (signalNumber === undefined ? 1 : 128 + signalNumber));
      });
      options.devServer.started({
        id,
        command: input.command,
        title: developmentServerTitle(input.command),
        stop: kill,
      });
      const output = new TextEncoder().encode(`Development server started in the background (${id}).`);
      const stream = () => new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(output);
          controller.close();
        },
      });
      return {
        ...(child.pid === undefined ? {} : { pid: child.pid }),
        stdout: stream(),
        stderr: new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } }),
        stdin: new WritableStream<Uint8Array>(),
        wait: async () => ({ exitCode: 0 }),
        kill: async () => undefined,
      };
    }
    const child = spawn(shell, ["-c", input.command], spawnOptions);
    let closed = false;
    let stopping: Promise<void> | undefined;
    const killGroup = async (): Promise<void> => {
      if (closed || child.pid === undefined) return;
      if (windows) return stopping ??= killWindowsProcessTree(child);
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      }
    };
    const onAbort = () => { void killGroup().catch(() => undefined); };
    running.add(killGroup);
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
      running.delete(killGroup);
      input.abortSignal?.removeEventListener("abort", onAbort);
    });
    exited.catch(() => undefined);
    input.abortSignal?.addEventListener("abort", onAbort, { once: true });
    if (input.abortSignal?.aborted) onAbort();
    return {
      ...(child.pid === undefined ? {} : { pid: child.pid }),
      stdout: Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>,
      stderr: Readable.toWeb(child.stderr!) as ReadableStream<Uint8Array>,
      stdin: Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>,
      wait: () => exited,
      kill: killGroup,
    };
  };

  const stop = async () => {
    await Promise.allSettled([...running].map(kill => kill()));
    await closeLocalProxy();
  };
  const sandbox: WorkspaceSandboxSession = {
    id,
    description,
    defaultWorkingDirectory: sandboxRoot,
    ports: [],
    async getPortEndpoint() {
      throw new Error("Local workspace sandbox does not expose ports");
    },
    async getPortUrl() {
      throw new Error("Local workspace sandbox does not expose ports");
    },
    stop,
    destroy: stop,
    restricted: () => sandbox,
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
      let before: string | undefined;
      let existed = false;
      try {
        const info = await stat(path);
        existed = info.isFile();
        if (existed && info.size <= maxFileChangePreviewBytes) {
          before = await readFile(path, { encoding: "utf8" });
        }
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, options.content, options.encoding as BufferEncoding | undefined);
      recordFileChange(path, existed ? "update" : "add", before, options.content);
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
      const prepared = await prepareCommandOptions(options);
      const started = startCommand(prepared);
      // The contract only exposes a writable stdin when the caller asked for it.
      if (prepared.stdin === true) return started;
      const { stdin: _stdin, ...withoutStdin } = started;
      return withoutStdin;
    }) as Experimental_SandboxSession["spawn"],
    async run(options) {
      const prepared = await prepareCommandOptions(options);
      const child = startCommand(prepared);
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
    async addRequestTransformations(transformations) {
      requestTransformations.push(...transformations);
    },
    drainFileChanges() {
      return pendingFileChanges.splice(0);
    },
  };
  return sandbox;
}

function matchesTransformation(
  transformation: HarnessV2RequestTransformation,
  url: URL,
  headers: IncomingHttpHeaders,
  method: string | undefined,
): boolean {
  if (transformation.match.host !== url.hostname) return false;
  if (
    transformation.match.method !== undefined &&
    (method === undefined || !transformation.match.method.includes(method))
  ) {
    return false;
  }
  if (
    transformation.match.path !== undefined &&
    !matchesPart(url.pathname, transformation.match.path)
  ) {
    return false;
  }
  for (const matcher of transformation.match.queryString ?? []) {
    const values = [...url.searchParams.entries()]
      .filter(
        ([key]) =>
          matcher.key === undefined || matchesPart(key, matcher.key),
      )
      .map(([, value]) => value);
    if (
      !values.some(
        (value) =>
          matcher.value === undefined || matchesPart(value, matcher.value),
      )
    ) {
      return false;
    }
  }
  for (const matcher of transformation.match.headers ?? []) {
    const values = Object.entries(headers).flatMap(([key, value]) => {
      if (
        matcher.key !== undefined &&
        !matchesPart(key, matcher.key, true)
      ) {
        return [];
      }
      if (value === undefined) return [];
      return Array.isArray(value) ? value : [value];
    });
    if (
      !values.some(
        (value) =>
          matcher.value === undefined || matchesPart(value, matcher.value),
      )
    ) {
      return false;
    }
  }
  return true;
}

function matchesPart(
  value: string,
  matcher:
    | { exact: string }
    | { startsWith: string }
    | { regex: string }
    | undefined,
  caseInsensitive = false,
): boolean {
  if (matcher === undefined) return true;
  if ("exact" in matcher) {
    return caseInsensitive
      ? value.toLowerCase() === matcher.exact.toLowerCase()
      : value === matcher.exact;
  }
  if ("startsWith" in matcher) {
    return caseInsensitive
      ? value.toLowerCase().startsWith(matcher.startsWith.toLowerCase())
      : value.startsWith(matcher.startsWith);
  }
  return new RegExp(matcher.regex, caseInsensitive ? "iu" : "u").test(value);
}
