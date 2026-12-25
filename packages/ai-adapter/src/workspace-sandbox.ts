import { isUtf8 } from "node:buffer";
import { spawn, type SpawnOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fsConstants, createReadStream, createWriteStream, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, stat, unlink, writeFile } from "node:fs/promises";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type OutgoingHttpHeaders,
  type Server,
} from "node:http";
import { constants, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { Readable, Writable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { isSensitiveFileChangePath, MAX_FILE_CHANGE_PREVIEW_BYTES } from "@linksense/shared";
import { killWindowsProcessTree, windowsGitBash } from "@linksense/shared/windows-host";

import { isSandboxCredentialPlaceholder } from "@ai-sdk/harness/utils";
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
  /** Maximum runtime of a normal shell command. Long-lived protocol processes and dev servers are exempt. */
  commandTimeoutMs?: number;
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

export const DEFAULT_COMMAND_TIMEOUT_MS = 10 * 60_000;

function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

// A non-interactive command that leaves a background job holding stdout/stderr
// would keep the tool call waiting for EOF forever, and a bare `curl` against a
// wedged local server can wait without bound. BASH_ENV is sourced by every
// non-interactive bash, including shells spawned by Codex/Claude app-servers,
// so it is a single place to install cleanup and bound common network probes.
// Callers such as the cloud worker may supply their own BASH_ENV (for PATH
// restoration), so the prelude sources it before installing the wrappers.
export function renderBashEnvPrelude(originalBashEnv?: string): string {
  const sourceOriginal = originalBashEnv === undefined
    ? ""
    : `if [ -r ${shellSingleQuote(originalBashEnv)} ]; then . ${shellSingleQuote(originalBashEnv)}; fi\n`;
  return `${sourceOriginal}__linksense_is_local_url() {
  [[ "$1" =~ ^https?://(127\\.0\\.0\\.1|localhost|0\\.0\\.0\\.0|\\[::1\\])([:/]|$) ]]
}
__linksense_cleanup_background() {
  local pids
  pids="$(jobs -p 2>/dev/null)"
  [ -z "$pids" ] && return
  local pid winpid
  for pid in $pids; do
    if [ -r "/proc/$pid/winpid" ]; then
      winpid="$(cat "/proc/$pid/winpid" 2>/dev/null)"
      if [ -n "$winpid" ] && command -v taskkill >/dev/null 2>&1; then
        taskkill -F -T -PID "$winpid" >/dev/null 2>&1 || true
      fi
    fi
  done
  kill -9 $pids >/dev/null 2>&1 || true
}
trap __linksense_cleanup_background EXIT
if ! declare -F curl >/dev/null 2>&1; then
  curl() {
    local arg has_max_time=0 has_connect_timeout=0 is_local=0
    for arg in "$@"; do
      case "$arg" in
        -m|-m*|--max-time|--max-time=*) has_max_time=1 ;;
        --connect-timeout|--connect-timeout=*) has_connect_timeout=1 ;;
      esac
      if __linksense_is_local_url "$arg"; then is_local=1; fi
    done
    if [ "$has_max_time" -eq 1 ] || [ "$is_local" -eq 0 ]; then command curl "$@"
    elif [ "$has_connect_timeout" -eq 1 ]; then command curl --max-time "\${LINKSENSE_CURL_MAX_TIME:-20}" "$@"
    else command curl --connect-timeout "\${LINKSENSE_CURL_CONNECT_TIMEOUT:-5}" --max-time "\${LINKSENSE_CURL_MAX_TIME:-20}" "$@"; fi
  }
fi
if ! declare -F wget >/dev/null 2>&1; then
  wget() {
    local arg has_timeout=0 has_tries=0 is_local=0
    for arg in "$@"; do
      case "$arg" in
        -T|-T*|--timeout|--timeout=*) has_timeout=1 ;;
        --tries|--tries=*) has_tries=1 ;;
      esac
      if __linksense_is_local_url "$arg"; then is_local=1; fi
    done
    if [ "$has_timeout" -eq 1 ] || [ "$is_local" -eq 0 ]; then command wget "$@"
    elif [ "$has_tries" -eq 1 ]; then command wget --timeout="\${LINKSENSE_WGET_TIMEOUT:-15}" "$@"
    else command wget --timeout="\${LINKSENSE_WGET_TIMEOUT:-15}" --tries=1 "$@"; fi
  }
fi`;
}

const sandboxBashEnvs = new Map<string, string>();
const sandboxBashEnvDirs = new Set<string>();
let sandboxBashEnvExitHookInstalled = false;

function sandboxBashEnv(originalBashEnv?: string): string {
  const key = originalBashEnv ?? "";
  const cached = sandboxBashEnvs.get(key);
  if (cached !== undefined) return cached;
  const dir = mkdtempSync(join(tmpdir(), "linksense-bash-env-"));
  const file = join(dir, "prelude.sh");
  writeFileSync(file, renderBashEnvPrelude(originalBashEnv), { mode: 0o600 });
  sandboxBashEnvs.set(key, file);
  sandboxBashEnvDirs.add(dir);
  if (!sandboxBashEnvExitHookInstalled) {
    sandboxBashEnvExitHookInstalled = true;
    process.once("exit", () => {
      for (const directory of sandboxBashEnvDirs) {
        try {
          rmSync(directory, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup of the per-process shell preludes.
        }
      }
    });
  }
  return file;
}

function writeTopLevelScriptFile(originalBashEnv: string | undefined, command: string): { file: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "linksense-shell-script-"));
  const file = join(dir, "command.sh");
  writeFileSync(file, `${renderBashEnvPrelude(originalBashEnv)}\n${command}\n`, { mode: 0o600 });
  sandboxBashEnvDirs.add(dir);
  let cleaned = false;
  return {
    file,
    cleanup: () => {
      if (cleaned) return;
      cleaned = true;
      sandboxBashEnvDirs.delete(dir);
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup after the child shell closes its script handle.
      }
    },
  };
}

const developmentCommandPattern = /(?:\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|preview|serve)\b|\b(?:vite|next|astro|webpack(?:-dev-server)?|parcel|uvicorn|flask|http\.server|php\s+-S|go\s+run|cargo\s+run|dotnet\s+run|rails\s+server|docker\s+compose\s+up)\b)/iu;

function isDevelopmentServerCommand(command: string): boolean {
  return developmentCommandPattern.test(command) && !/\b(?:kill|pkill|stop)\b/iu.test(command);
}

function developmentServerTitle(command: string): string {
  const match = command.match(/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([^\s;&|]+)/iu);
  return match?.[1] ? `${match[1]} server` : "Development server";
}

// The official reader loads the source before it applies its line limits.
export const maxCodexReadableFileBytes = 512 * 1024;

/** Read an already authorized, canonical path without following a late link swap. */
export async function readBoundedSandboxFile(
  target: string,
  limit: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  signal?.throwIfAborted();
  const file = await open(target, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  try {
    const [info, current, canonical] = await Promise.all([file.stat(), lstat(target), realpath(target)]);
    if (!info.isFile() || info.nlink !== 1 || !current.isFile() || current.nlink !== 1 ||
        canonical !== target || info.dev !== current.dev || info.ino !== current.ino) {
      throw new Error("File is unavailable in this task");
    }
    if (info.size > limit) throw new Error("file exceeds channel limit");
    const chunks: Buffer[] = [];
    for await (const chunk of file.createReadStream({
      autoClose: false,
      end: limit,
      ...(signal ? { signal } : {}),
    })) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    if (bytes.length > limit) throw new Error("file exceeds channel limit");
    return bytes;
  } finally {
    await file.close();
  }
}

/** The direct Codex and Claude adapters broker a single Bearer placeholder. */
export function isGatewayCredentialPlaceholder(value: string): boolean {
  return value.startsWith("Bearer ") && isSandboxCredentialPlaceholder(value.slice("Bearer ".length));
}

const maxCommandOutputBytes = 1024 * 1024;
const maxPendingFileChanges = 256;

async function readFileChangePreview(path: string, limit: number): Promise<string | undefined> {
  const file = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) return undefined;
    const bytes = await buffer(file.createReadStream({ end: limit, autoClose: false }));
    return bytes.length <= limit && !bytes.includes(0) && isUtf8(bytes) ? bytes.toString("utf8") : undefined;
  } finally {
    await file.close();
  }
}

// Harness uses POSIX paths even when Node and the local filesystem use drive letters.
export function gitBashPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^([a-z]):\//iu, (_, drive: string) => "/" + drive.toLowerCase() + "/");
}

export function nativeWindowsPath(path: string): string {
  const drive = /^\/([a-z])(?:\/|$)/iu.exec(path)?.[1];
  return drive ? win32.join(drive.toUpperCase() + ":\\", path.slice(3)) : path;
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
  const resolveShell = (): string => {
    const shell = windows ? (options.bashPath ?? windowsGitBash()) : "/bin/bash";
    if (!shell || !isAbsolute(shell)) throw new Error("HARNESS_WINDOWS_BASH_REQUIRED");
    return shell;
  };
  const sandboxRoot = windows ? gitBashPath(root) : root;
  const native = (path: string) => windows ? nativeWindowsPath(path) : path;
  const pendingFileChanges: WorkspaceFileChange[] = [];
  // This sandbox instance serves one turn. Draining each tool's events does not reset the budget.
  let remainingPreviewBytes = MAX_FILE_CHANGE_PREVIEW_BYTES;
  const relativeFilePath = (base: string, path: string): string | undefined => {
    const filePath = relative(base, path);
    return !filePath || filePath === ".." || filePath.startsWith(`..${sep}`) || isAbsolute(filePath)
      ? undefined : filePath.split(sep).join("/");
  };
  const processEnvironment = options.processEnvironment === undefined ? undefined : {
    ...options.processEnvironment,
    ...(windows && options.processEnvironment.HOME && {
      HOME: gitBashPath(options.processEnvironment.HOME),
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
    if (windows) target = nativeWindowsPath(target);
    return isAbsolute(target) ? resolve(target) : resolve(root, target);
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
    const shell = resolveShell();
    const env: NodeJS.ProcessEnv = {
      ...(options.inheritProcessEnvironment === false ? {} : process.env),
      ...processEnvironment,
      ...options.toolEnvironment,
      ...(input.env ?? {}),
    };
    const originalBashEnv = env.BASH_ENV
      ? (windows ? gitBashPath(env.BASH_ENV) : env.BASH_ENV)
      : undefined;
    const bashEnvPath = sandboxBashEnv(originalBashEnv);
    env.BASH_ENV = windows ? gitBashPath(bashEnvPath) : bashEnvPath;
    if (windows) {
      if (env.HOME) env.HOME = gitBashPath(env.HOME);
      if (env.CODEX_HOME) env.CODEX_HOME = native(env.CODEX_HOME);
      env.PATH = [dirname(shell), env.PATH].filter(Boolean).join(delimiter);
    }
    const spawnOptions: SpawnOptions = {
      cwd: input.workingDirectory ? resolvePath(input.workingDirectory) : root,
      env,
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
        // The shell leader can exit while a detached foreground server it
        // started remains in the same process group.
        if (child.pid === undefined) return;
        if (windows) {
          stopping ??= (async () => {
            try {
              killWindowsProcessTree(child);
            } catch (error) {
              if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
            }
          })();
          return stopping;
        }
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
    // Inline the prelude for the top-level command so it never depends on bash
    // finding/sourcing BASH_ENV under heavy load; BASH_ENV stays set for nested shells.
    // Pass a script file path instead of concatenating user input into a shell -c string.
    const scriptFile = windows ? undefined : writeTopLevelScriptFile(originalBashEnv, input.command);
    const child = scriptFile === undefined
      ? spawn(shell, ["-c", input.command], spawnOptions)
      : spawn(shell, [scriptFile.file], spawnOptions);
    if (scriptFile) {
      child.once("close", scriptFile.cleanup);
      child.once("error", scriptFile.cleanup);
    }
    let closed = false;
    let stopping: Promise<void> | undefined;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const endStream = (stream: Readable | null) => {
      if (stream && !stream.destroyed && !stream.readableEnded) stream.push(null);
    };
    const finishStreams = () => {
      endStream(child.stdout);
      endStream(child.stderr);
    };
    const killGroup = async (): Promise<void> => {
      if (closed || child.pid === undefined) return;
      if (windows) {
        stopping ??= (async () => {
          try {
            killWindowsProcessTree(child);
          } catch (error) {
            if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
          }
        })();
        return stopping;
      }
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      }
    };
    const onAbort = () => { void killGroup().catch(() => undefined); };
    running.add(killGroup);
    let resolveTimedOut: ((result: { exitCode: number }) => void) | undefined;
    const commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    if (input.stdin !== true && Number.isFinite(commandTimeoutMs) && commandTimeoutMs > 0) {
      timer = setTimeout(() => {
        if (closed) return;
        timedOut = true;
        const notice = `\n[command timed out after ${commandTimeoutMs}ms]\n`;
        if (child.stderr && !child.stderr.destroyed && !child.stderr.readableEnded) {
          child.stderr.push(notice);
        }
        void killGroup().catch(() => undefined);
        if (child.exitCode !== null || child.signalCode !== null) finishStreams();
        // A platform-specific kill failure must not leave the tool call waiting forever.
        const fallback = setTimeout(() => {
          if (closed) return;
          try {
            child.kill("SIGKILL");
          } catch {
            // The process may already have exited.
          }
          finishStreams();
          resolveTimedOut?.({ exitCode: 124 });
        }, 1_000);
        fallback.unref?.();
      }, commandTimeoutMs);
      timer.unref?.();
    }
    const exited = new Promise<{ exitCode: number }>((resolveExit, reject) => {
      resolveTimedOut = resolveExit;
      child.once("exit", (code, signal) => {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        // The shell has exited. Reap any background job it left behind so the
        // output pipes reach EOF naturally once buffered output has drained.
        // Do not push EOF into stdout/stderr here: "exit" can fire before Node
        // has read the remaining bytes from the OS pipe.
        void killGroup().catch(() => undefined);
        if (input.abortSignal?.aborted) {
          reject(input.abortSignal.reason);
          return;
        }
        const signalNumber = signal === null ? undefined : constants.signals[signal];
        resolveExit({ exitCode: timedOut ? 124 : code ?? (signalNumber === undefined ? 1 : 128 + signalNumber) });
      });
      child.once("error", (error) => {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        finishStreams();
        reject(error);
      });
    });
    child.once("close", () => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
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
      await mkdir(dirname(path), { recursive: true });
      const relativePath = relativeFilePath(root, path);
      const change: WorkspaceFileChange | undefined = relativePath !== undefined &&
        pendingFileChanges.length < maxPendingFileChanges
        ? { path: relativePath, operation: "update" } : undefined;
      let previewBytes = 0;
      if (change) {
        try {
          const info = await lstat(path).catch(error => {
            if (!isMissing(error)) throw error;
            return null;
          });
          if (!info) change.operation = "add";
          const afterBytes = Buffer.byteLength(options.content);
          const limit = remainingPreviewBytes - afterBytes;
          if (limit >= (info?.size ?? 0) && !options.content.includes("\0") &&
              (!options.encoding || /^utf-?8$/iu.test(options.encoding)) &&
              !isSensitiveFileChangePath(change.path) && (!info || (info.isFile() && info.nlink === 1))) {
            const [physicalRoot, physicalParent] = await Promise.all([realpath(root), realpath(dirname(path))]);
            const physicalPath = join(physicalParent, basename(path));
            const physicalRelative = relativeFilePath(physicalRoot, physicalPath);
            if (physicalRelative && !isSensitiveFileChangePath(physicalRelative)) {
              const before = info ? await readFileChangePreview(physicalPath, limit) : undefined;
              if (!info || before !== undefined) {
                change.after = options.content;
                if (before !== undefined) change.before = before;
                previewBytes = afterBytes + Buffer.byteLength(before ?? "");
              }
            }
          }
        } catch {
          // A preview is best-effort. The write below enforces the filesystem's permissions.
        }
      }
      options.abortSignal?.throwIfAborted();
      await writeFile(path, options.content, options.encoding as BufferEncoding | undefined);
      if (change && pendingFileChanges.length < maxPendingFileChanges) {
        if (previewBytes <= remainingPreviewBytes) {
          remainingPreviewBytes -= previewBytes;
          pendingFileChanges.push(change);
        } else {
          pendingFileChanges.push({ path: change.path, operation: change.operation });
        }
      }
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
