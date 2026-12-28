import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, unlink } from "node:fs/promises";
import { constants } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http";
import { createServer, request as httpRequest } from "node:http";
import type { Duplex } from "node:stream";

import type { HarnessV2RequestTransformation } from "@ai-sdk/harness";
import {
  isGatewayCredentialPlaceholder,
  maxCodexReadableFileBytes,
  readBoundedSandboxFile,
} from "@linksense/ai-adapter/workspace-sandbox";
import {
  aiHarnessKindSchema,
  HARNESS_SESSION_MAX_LEASE_TTL_MS,
  runtimeAiHarnessHeader,
  runtimeBindingEpochHeader,
  runtimeBindingOwnerHeader,
  runtimeServiceSessionHeader,
  runtimeWorkspaceHeader,
  userWorkspacePathSchema,
  type AiHarnessKind,
} from "@linksense/shared";
import type { Logger } from "pino";
import WebSocket, { WebSocketServer, type RawData } from "ws";
import { z } from "zod";

import { isolatedChildInvocation, type ProcessIdentity } from "../child-process-isolation.js";
import { ownerWorkerSecret } from "./storage-key.js";
import type { WorkspaceManager } from "../workspace/workspace-manager.js";

const channelPath = "/internal/harness/sandbox";
// Operational limits are set well below the WebSocket frame limit after
// base64/JSON expansion, so oversized payloads fail with a protocol error
// instead of closing the socket with 1009.
const maxMessageBytes = 16 * 1024 * 1024;
const maxFileBytes = 8 * 1024 * 1024;
const maxGatewayRequestBodyBytes = 8 * 1024 * 1024;
const maxOutputBytes = 1024 * 1024;
const backpressureBytes = 4 * 1024 * 1024;
// Runtime variables materialized for user tools; never copy Worker secrets.
const taskRuntimeEnvironmentKeys = [
  "PATH",
  "TMPDIR",
  "BASH_ENV",
  "VIRTUAL_ENV",
  "UV_PROJECT_ENVIRONMENT",
  "UV_CACHE_DIR",
  "UV_DEFAULT_INDEX",
  "UV_INDEX_STRATEGY",
  "PIP_INDEX_URL",
  "PNPM_HOME",
  "npm_config_store_dir",
  "NPM_CONFIG_PREFIX",
  "NPM_CONFIG_REGISTRY",
  "COREPACK_HOME",
  "XDG_CACHE_HOME",
  "NODE_OPTIONS",
  "NODE_PATH",
  "PYTHONNOUSERSITE",
  "LINKSENSE_RUNTIME_TOOL_BIN",
  "LINKSENSE_PYTHON_PACKAGE_INDEX_URL",
  "LINKSENSE_NODE_PACKAGE_REGISTRY_URL",
  "LINKSENSE_USER_PYTHON_ROOT",
  "LINKSENSE_USER_PYTHON_VENV",
  "LINKSENSE_USER_NODE_PROJECT",
  "LINKSENSE_PYTHON_BASE_SITE_PACKAGES",
  "PYTHON_BASE_VENV",
  "LINKSENSE_NODE_BASE_PROJECT",
  "LINKSENSE_NODE_USER_PACKAGE_TEMPLATE",
] as const;
const uuid = z.uuid();

const clientMessageSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("request"),
    id: z.string().min(1).max(64),
    op: z.enum([
      "bindCredential",
      "readTextFile",
      "readBinaryFile",
      "writeTextFile",
      "writeBinaryFile",
      "stat",
      "listDirectory",
      "deleteFile",
      "mkdir",
      "spawn",
    ]),
    path: z.string().min(1).max(4096).optional(),
    encoding: z.string().max(32).optional(),
    startLine: z.number().int().positive().optional(),
    endLine: z.number().int().positive().optional(),
    content: z.string().optional(),
    contentBase64: z.string().optional(),
    command: z.string().min(1).max(32_768).optional(),
    workingDirectory: z.string().max(4096).optional(),
    stdin: z.boolean().optional(),
    env: z.record(z.string().min(1).max(128), z.string().max(8192)).optional(),
  }),
  z.strictObject({
    kind: z.literal("lease-renewed"),
    expiresAt: z.number().int().positive(),
  }),
  z.strictObject({
    kind: z.literal("stdin"),
    id: z.string().min(1).max(64),
    data: z.string(),
  }),
  z.strictObject({
    kind: z.literal("stdin-close"),
    id: z.string().min(1).max(64),
  }),
  z.strictObject({
    kind: z.literal("cancel"),
    id: z.string().min(1).max(64),
  }),
  z.strictObject({
    kind: z.literal("http-request"),
    id: z.string().min(1).max(64),
    method: z.literal("POST"),
    path: z.string().min(1).max(4096),
    headers: z.record(z.string().min(1).max(128), z.string().max(8192)),
    body: z.string(),
  }),
  z.strictObject({
    kind: z.literal("http-cancel"),
    id: z.string().min(1).max(64),
  }),
]);

const serverMessageSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("hello"),
    defaultWorkingDirectory: z.string().min(1).max(4096),
    nativeGatewayBaseUrl: z.string().regex(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/v1$/u).optional(),
  }),
  z.strictObject({
    kind: z.literal("response"),
    id: z.string(),
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: z
      .strictObject({
        message: z.string(),
        code: z.string().nullable(),
      })
      .optional(),
  }),
  z.strictObject({
    kind: z.literal("stdout"),
    id: z.string(),
    data: z.string(),
  }),
  z.strictObject({
    kind: z.literal("stderr"),
    id: z.string(),
    data: z.string(),
  }),
  z.strictObject({
    kind: z.literal("exit"),
    id: z.string(),
    exitCode: z.number().int(),
  }),
  z.strictObject({
    kind: z.literal("http-head"),
    id: z.string(),
    status: z.number().int(),
    headers: z.record(z.string(), z.string()),
  }),
  z.strictObject({
    kind: z.literal("http-chunk"),
    id: z.string(),
    data: z.string(),
  }),
  z.strictObject({
    kind: z.literal("http-end"),
    id: z.string(),
  }),
  z.strictObject({
    kind: z.literal("http-error"),
    id: z.string(),
    message: z.string(),
  }),
]);

type ClientMessage = z.infer<typeof clientMessageSchema>;
type ServerMessage = z.infer<typeof serverMessageSchema>;

export type DurableTurnFence = {
  ownerInstanceId: string;
  ownerLeaseEpoch: number;
};

export function readDurableFence(
  request: Pick<IncomingMessage, "headers">,
): { ok: true; fence?: DurableTurnFence } | { ok: false } {
  const owner = request.headers[runtimeBindingOwnerHeader];
  const epochRaw = request.headers[runtimeBindingEpochHeader];
  if (owner === undefined && epochRaw === undefined) return { ok: true };
  if (typeof owner !== "string" || typeof epochRaw !== "string") return { ok: false };
  const ownerInstanceId = owner.trim();
  if (!ownerInstanceId || ownerInstanceId.length > 120 || !/^\d+$/u.test(epochRaw)) {
    return { ok: false };
  }
  const ownerLeaseEpoch = Number(epochRaw);
  if (!Number.isSafeInteger(ownerLeaseEpoch)) return { ok: false };
  return { ok: true, fence: { ownerInstanceId, ownerLeaseEpoch } };
}

/** The Worker installs this scope during HTTP prepare/recover, before the channel opens. */
export type HarnessSandboxTurnScope = {
  ownerId: string;
  serviceSessionId?: string | undefined;
  harness: AiHarnessKind;
  runtimeGeneration: string;
  projectionTurnId: string;
  workspacePath: string;
  readableAttachmentPaths: readonly string[];
  fence: DurableTurnFence | undefined;
  lease: { token: string };
};

export type HarnessSandboxChannelOptions = {
  sharedSecret: string;
  /**
   * Worker processes receive a per-owner derived secret through
   * LINKSENSE_RUNNER_SHARED_SECRET, so the channel must compare it directly.
   * Controller/test hosts pass the root secret and derive the owner token.
   */
  sharedSecretIsOwnerScoped?: boolean;
  getTurnScope(conversationId: string): HarnessSandboxTurnScope | undefined;
  workspaceManager: Pick<WorkspaceManager, "ownerFor" | "pathsFor" | "readRuntimeGeneration">;
  /** Loopback URL of the Worker-owned Model Gateway. */
  modelGatewayBaseUrl?: string;
  /** Task identity used for setpriv isolation inside Docker workers. */
  processIdentity?: ProcessIdentity;
  /** Non-secret user runtime environment for task commands. */
  runtimeEnvironmentForOwner?: (ownerId: string) => Promise<Record<string, string>>;
  logger?: Pick<Logger, "warn">;
};

export type HarnessSandboxChannelServer = {
  revoke(conversationId: string): void;
  close(): Promise<void>;
};

/**
 * Worker-side half of the authenticated Controller↔Worker sandbox channel.
 * Each channel is tied to one Worker turn and its current Controller lease.
 */
export function attachHarnessSandboxChannel(
  server: HttpServer,
  options: HarnessSandboxChannelOptions,
): HarnessSandboxChannelServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: maxMessageBytes });
  type ChannelBinding = {
    scope: HarnessSandboxTurnScope;
    revision: number;
    socket: WebSocket;
    cancellation: AbortController;
  };
  const channels = new Map<string, ChannelBinding>();
  const revoke = (conversationId: string) => {
    const current = channels.get(conversationId);
    channels.delete(conversationId);
    current?.cancellation.abort();
    current?.socket.terminate();
  };

  const reject = (socket: Duplex, status: string) => {
    options.logger?.warn({ status }, "harness sandbox channel upgrade rejected");
    socket.write(`HTTP/1.1 403 Forbidden\r\nConnection: close\r\nX-Linksense-Error: ${status}\r\n\r\n`);
    socket.destroy();
  };

  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    let url: URL;
    try {
      url = new URL(request.url ?? "", "http://worker");
    } catch {
      reject(socket, "INVALID_URL");
      return;
    }
    if (url.pathname !== channelPath) return;
    void handleUpgrade(request, socket, head).catch((error: unknown) => {
      options.logger?.warn(
        { errorClass: error instanceof Error ? error.name : "unknown" },
        "harness sandbox channel upgrade failed",
      );
      reject(socket, "INVALID_AUTH");
    });
  };

  async function handleUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ) {
    const ownerId = uuid.safeParse(request.headers["x-linksense-owner-id"]);
    const conversationId = uuid.safeParse(request.headers["x-linksense-conversation-id"]);
    const runtimeGeneration = uuid.safeParse(request.headers["x-linksense-runtime-generation"]);
    const projectionTurnId = uuid.safeParse(request.headers["x-linksense-projection-turn-id"]);
    const revision = z.coerce
      .number()
      .int()
      .positive()
      .safeParse(request.headers["x-linksense-binding-revision"]);
    const fence = readDurableFence(request);
    const expiry = z.coerce.number().int().positive().safeParse(request.headers["x-linksense-binding-expires-at"]);
    const harness = aiHarnessKindSchema.safeParse(request.headers[runtimeAiHarnessHeader]);
    const service = uuid.optional().safeParse(request.headers[runtimeServiceSessionHeader]);
    const workspace = userWorkspacePathSchema.optional().safeParse(
      request.headers[runtimeWorkspaceHeader],
    );
    if (
      !ownerId.success ||
      !conversationId.success ||
      !runtimeGeneration.success ||
      !projectionTurnId.success ||
      !revision.success ||
      !fence.ok || !fence.fence?.ownerLeaseEpoch ||
      !expiry.success || expiry.data <= Date.now() || expiry.data > Date.now() + HARNESS_SESSION_MAX_LEASE_TTL_MS ||
      !harness.success ||
      !service.success ||
      !workspace.success
    ) {
      reject(socket, "INVALID_IDENTITY");
      return;
    }
    const expected = options.sharedSecretIsOwnerScoped
      ? options.sharedSecret
      : ownerWorkerSecret(
          ownerId.data,
          options.sharedSecret,
          service.data,
        );
    const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
    if (!token || token !== expected) {
      reject(socket, "INVALID_AUTH");
      return;
    }
    const id = conversationId.data;
    const scope = options.getTurnScope(id);
    if (!scope || scope.ownerId !== ownerId.data || scope.serviceSessionId !== service.data ||
        scope.projectionTurnId !== projectionTurnId.data || scope.runtimeGeneration !== runtimeGeneration.data ||
        scope.harness !== harness.data || scope.workspacePath !== workspace.data ||
        scope.fence?.ownerInstanceId !== fence.fence.ownerInstanceId ||
        scope.fence.ownerLeaseEpoch !== fence.fence.ownerLeaseEpoch) {
      reject(socket, "STALE_TURN");
      return;
    }
    let home: string;
    let root: string;
    try {
      if (options.workspaceManager.ownerFor(id) !== scope.ownerId ||
          await options.workspaceManager.readRuntimeGeneration(id) !== scope.runtimeGeneration) {
        reject(socket, "STALE_GENERATION");
        return;
      }
      // Only the HTTP preparation path may bind an owner or select a workspace.
      const paths = options.workspaceManager.pathsFor(id);
      if (relative(paths.home, paths.workspace) !== scope.workspacePath) {
        reject(socket, "WORKSPACE_MISMATCH");
        return;
      }
      home = await realpath(paths.home);
      root = confinePath(home, home, scope.workspacePath);
      await assertNoSymlinkPath(home, root);
      if (!(await lstat(root)).isDirectory()) throw new Error("missing workspace");
    } catch {
      reject(socket, "WORKSPACE_UNAVAILABLE");
      return;
    }
    let runtimeEnvironment: Record<string, string> = {};
    if (options.runtimeEnvironmentForOwner) {
      try {
        runtimeEnvironment = await options.runtimeEnvironmentForOwner(ownerId.data);
      } catch {
        reject(socket, "RUNTIME_UNAVAILABLE");
        return;
      }
    }
    if (options.getTurnScope(id) !== scope || expiry.data <= Date.now()) {
      reject(socket, "STALE_TURN");
      return;
    }
    const previous = channels.get(id);
    if (previous?.scope === scope &&
        (revision.data < previous.revision ||
          (revision.data === previous.revision && previous.socket.readyState === WebSocket.OPEN))) {
      reject(socket, "STALE_REVISION");
      return;
    }
    wss.handleUpgrade(request, socket, head, ws => {
      revoke(id);
      const cancellation = new AbortController();
      channels.set(id, { scope, revision: revision.data, socket: ws, cancellation });
      const roots: SandboxRoots = {
        root,
        home,
        scope,
        signal: cancellation.signal,
        modelGatewayBaseUrl: options.modelGatewayBaseUrl,
        ...(options.processIdentity ? { processIdentity: options.processIdentity } : {}),
        runtimeEnvironment,
      };
      let leaseExpiresAt = expiry.data;
      let timer: ReturnType<typeof setTimeout>;
      const expire = () => {
        cancellation.abort();
        ws.terminate();
      };
      const renew = (expiresAt: number) => {
        if (expiresAt > Date.now() + HARNESS_SESSION_MAX_LEASE_TTL_MS) return expire();
        if (expiresAt < leaseExpiresAt) return;
        leaseExpiresAt = expiresAt;
        clearTimeout(timer);
        timer = setTimeout(expire, Math.max(0, expiresAt - Date.now()));
        timer.unref();
      };
      const active = () => !cancellation.signal.aborted && ws.readyState === WebSocket.OPEN &&
        options.getTurnScope(id) === scope && leaseExpiresAt > Date.now();
      ws.once("close", () => cancellation.abort());
      cancellation.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
      renew(leaseExpiresAt);
      void serveSandboxSocket(ws, roots, active, renew).catch(() => expire());
    });
  }

  server.on("upgrade", onUpgrade);
  return {
    revoke,
    async close() {
      server.off("upgrade", onUpgrade);
      for (const id of channels.keys()) revoke(id);
      await new Promise<void>((resolveClose) => wss.close(() => resolveClose()));
    },
  };
}

function confinePath(home: string, workspace: string, target: string): string {
  if (target.includes("\0")) throw new Error("path contains a NUL byte");
  const resolved = isAbsolute(target) ? resolve(target) : resolve(workspace, target);
  const rel = relative(home, resolved);
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
    throw new Error("path escapes the owner sandbox");
  }
  return resolved;
}

type SandboxRoots = {
  root: string;
  home: string;
  scope: HarnessSandboxTurnScope;
  signal: AbortSignal;
  modelGatewayBaseUrl?: string | undefined;
  processIdentity?: ProcessIdentity;
  runtimeEnvironment?: Record<string, string>;
};

const allowedGatewayRequestHeaders = new Set([
  "authorization",
  "content-type",
  "accept",
  "openai-beta",
  "anthropic-version",
  "anthropic-beta",
  "ai-gateway-protocol-version",
  "ai-gateway-auth-method",
  "ai-language-model-id",
  "ai-language-model-specification-version",
  "ai-language-model-streaming",
]);
const allowedGatewayResponseHeaders = new Set([
  "content-type",
  "cache-control",
  "request-id",
  "x-request-id",
  "retry-after",
]);
const maxGatewayResponseBytes = 64 * 1024 * 1024;

function matchesTransformationPart(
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

function matchesGatewayTransformation(
  transformation: HarnessV2RequestTransformation,
  url: URL,
  headers: Record<string, string>,
  method: string,
): boolean {
  if (transformation.match.host !== url.hostname) return false;
  if (transformation.match.method !== undefined &&
      !transformation.match.method.includes(method)) {
    return false;
  }
  if (transformation.match.path !== undefined &&
      !matchesTransformationPart(url.pathname, transformation.match.path)) {
    return false;
  }
  for (const matcher of transformation.match.queryString ?? []) {
    const values = [...url.searchParams.entries()]
      .filter(([key]) =>
        matcher.key === undefined || matchesTransformationPart(key, matcher.key))
      .map(([, value]) => value);
    if (!values.some((value) =>
      matcher.value === undefined || matchesTransformationPart(value, matcher.value))) {
      return false;
    }
  }
  for (const matcher of transformation.match.headers ?? []) {
    const values = Object.entries(headers).flatMap(([key, value]) => {
      if (matcher.key !== undefined &&
          !matchesTransformationPart(key, matcher.key, true)) {
        return [];
      }
      return [value];
    });
    if (!values.some((value) =>
      matcher.value === undefined || matchesTransformationPart(value, matcher.value))) {
      return false;
    }
  }
  return true;
}

function resolveGatewayUrl(baseUrl: string, requestPath: string): URL {
  if (!requestPath.startsWith("/v1/") || requestPath.startsWith("//")) {
    throw new Error("gateway path must start with /v1/");
  }
  const base = new URL(baseUrl);
  if (base.protocol !== "http:" || base.hostname !== "127.0.0.1") {
    throw new Error("worker model gateway must be loopback HTTP");
  }
  const parsedRequest = new URL(requestPath, "http://127.0.0.1");
  if (parsedRequest.origin !== "http://127.0.0.1") {
    throw new Error("gateway path must stay on loopback");
  }
  const basePath = base.pathname.replace(/\/+$/u, "");
  let suffix = parsedRequest.pathname;
  if (basePath === "/v1" && suffix.startsWith("/v1/")) {
    suffix = suffix.slice(3);
  }
  const target = new URL(base.origin);
  target.pathname = `${basePath}${suffix}`;
  target.search = parsedRequest.search;
  if (!target.pathname.startsWith("/v1/")) {
    throw new Error("gateway path must resolve under /v1/");
  }
  if (target.pathname.split("/").includes("..")) {
    throw new Error("gateway path traversal is forbidden");
  }
  return target;
}

/** Both native CLIs and remote sandbox callers use the same bounded, fixed-target hop. */
async function forwardGatewayRequest(
  roots: SandboxRoots,
  options: Parameters<HarnessWorkerSandbox["gatewayRequest"]>[0],
): Promise<void> {
  if (!roots.modelGatewayBaseUrl) throw new Error("worker model gateway is unavailable");
  const target = resolveGatewayUrl(roots.modelGatewayBaseUrl, options.path);
  if (options.body.byteLength > maxGatewayRequestBodyBytes) throw new Error("gateway request body too large");
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.headers)) {
    const lower = name.toLowerCase();
    if (allowedGatewayRequestHeaders.has(lower)) headers[lower] = value;
  }
  if (headers.authorization !== "Bearer " + roots.scope.lease.token) {
    throw new Error("gateway credential unavailable");
  }
  headers["content-length"] = String(options.body.byteLength);
  const response = await new Promise<IncomingMessage>((resolveResponse, reject) => {
    const outbound = httpRequest(
      target,
      { method: "POST", headers, timeout: 130_000, signal: options.signal },
      resolveResponse,
    );
    outbound.on("timeout", () => outbound.destroy(new Error("gateway request timed out")));
    outbound.on("error", reject);
    outbound.end(options.body);
  });
  try {
    const responseHeaders: Record<string, string> = {};
    for (const [name, value] of Object.entries(response.headers)) {
      const lower = name.toLowerCase();
      if (!allowedGatewayResponseHeaders.has(lower) || value === undefined) continue;
      responseHeaders[lower] = Array.isArray(value) ? value.join(", ") : value;
    }
    options.onHead(response.statusCode ?? 502, responseHeaders);
    let total = 0;
    for await (const chunk of response) {
      total += chunk.length;
      if (total > maxGatewayResponseBytes) throw new Error("gateway response too large");
      await options.onChunk(chunk);
    }
  } finally {
    response.destroy();
  }
}

async function serveSandboxSocket(
  ws: WebSocket,
  roots: SandboxRoots,
  active: () => boolean,
  renew: (expiresAt: number) => void,
) {
  const processes = new Map<string, ChildProcess>();
  const gatewayRequests = new Map<string, AbortController>();
  const send = (message: ServerMessage) => {
    if (!active()) return;
    ws.send(JSON.stringify(message));
  };
  const sendError = (id: string, error: unknown) => {
    const code =
      error && typeof error === "object" && "code" in error && typeof error.code === "string"
        ? error.code
        : null;
    send({
      kind: "response",
      id,
      ok: false,
      error: {
        message: error instanceof Error ? error.message : "sandbox operation failed",
        code,
      },
    });
  };
  let nativeProxy: Awaited<ReturnType<typeof createHarnessGatewayProxy>> | undefined;
  let credential: string | undefined;
  roots.signal.addEventListener("abort", () => {
    for (const child of processes.values()) killProcessGroup(child);
    processes.clear();
    for (const pending of gatewayRequests.values()) pending.abort();
    gatewayRequests.clear();
    void nativeProxy?.close();
  }, { once: true });
  ws.on("error", () => ws.terminate());
  const { harness, lease } = roots.scope;
  if (harness === "codex" || harness === "claude") {
    nativeProxy = await createHarnessGatewayProxy({
      applyGatewayRequestTransformations: ({ headers }) => {
        if (!active() || !credential || headers.authorization !== credential) {
          throw new Error("gateway credential unavailable");
        }
        return { ...headers, authorization: "Bearer " + lease.token };
      },
      gatewayRequest: options => {
        const path = options.path.split("?")[0];
        if (!active() || (harness === "codex"
          ? path !== "/v1/responses"
          : path !== "/v1/messages" && path !== "/v1/messages/count_tokens")) {
          throw new Error("gateway route unavailable");
        }
        return forwardGatewayRequest(roots, {
          ...options,
          signal: options.signal ? AbortSignal.any([roots.signal, options.signal]) : roots.signal,
        });
      },
    });
    if (!active()) {
      await nativeProxy.close();
      return;
    }
  }
  send({
    kind: "hello",
    defaultWorkingDirectory: roots.root,
    ...(nativeProxy ? { nativeGatewayBaseUrl: nativeProxy.baseUrl } : {}),
  });
  ws.on("message", (data: RawData) => {
    void (async () => {
      if (!active()) return ws.terminate();
      let message: ClientMessage;
      try {
        const raw = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        message = clientMessageSchema.parse(JSON.parse(raw.toString("utf8")));
      } catch {
        ws.close(1008, "invalid message");
        return;
      }
      if (message.kind === "lease-renewed") {
        renew(message.expiresAt);
        return;
      }
      if (message.kind === "stdin") {
        const child = processes.get(message.id);
        if (child?.stdin && !child.stdin.destroyed) {
          child.stdin.write(Buffer.from(message.data, "base64"));
        }
        return;
      }
      if (message.kind === "stdin-close") {
        processes.get(message.id)?.stdin?.end();
        return;
      }
      if (message.kind === "cancel") {
        const child = processes.get(message.id);
        if (child) killProcessGroup(child);
        return;
      }
      if (message.kind === "http-request") {
        const { id, path, headers } = message;
        if (nativeProxy || gatewayRequests.has(id)) return ws.terminate();
        const request = new AbortController();
        gatewayRequests.set(id, request);
        try {
          await forwardGatewayRequest(roots, {
            path,
            headers,
            body: Buffer.from(message.body, "base64"),
            signal: request.signal,
            onHead: (status, headers) => send({ kind: "http-head", id, status, headers }),
            onChunk: chunk => {
              if (!active()) throw new Error("sandbox closed");
              const payload = JSON.stringify({
                kind: "http-chunk", id, data: Buffer.from(chunk).toString("base64"),
              } satisfies ServerMessage);
              if (ws.bufferedAmount <= backpressureBytes) return ws.send(payload);
              return new Promise<void>((resolve, reject) => {
                ws.send(payload, error => error ? reject(error) : resolve());
              });
            },
          });
          send({ kind: "http-end", id });
        } catch {
          send({ kind: "http-error", id, message: "gateway request failed" });
        } finally {
          gatewayRequests.delete(id);
        }
        return;
      }
      if (message.kind === "http-cancel") {
        gatewayRequests.get(message.id)?.abort();
        return;
      }
      if (message.op === "spawn") {
        await handleSpawn(ws, message, roots, processes, send, sendError);
        return;
      }
      try {
        if (message.op === "bindCredential") {
          if (!nativeProxy || !message.content || !isGatewayCredentialPlaceholder(message.content)) {
            throw new Error("gateway credential unavailable");
          }
          credential = message.content;
          send({ kind: "response", id: message.id, ok: true });
          return;
        }
        const result = await handleRequest(message, roots);
        const payload = JSON.stringify({
          kind: "response",
          id: message.id,
          ok: true,
          result,
        } satisfies ServerMessage);
        if (Buffer.byteLength(payload) > maxMessageBytes) {
          sendError(message.id, new Error("sandbox response exceeds channel limit"));
          return;
        }
        if (active()) ws.send(payload);
      } catch (error) {
        sendError(message.id, error);
      }
    })().catch(() => ws.terminate());
  });
}

async function assertNoSymlinkPath(
  home: string,
  target: string,
  options: { allowFinalSymlink?: boolean } = {},
): Promise<void> {
  const rel = relative(home, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("path escapes the owner sandbox");
  }
  if (!(await lstat(home)).isDirectory()) throw new Error("invalid sandbox home");
  const parts = rel.split(sep).filter((part) => part.length > 0 && part !== ".");
  let current = home;
  for (let index = 0; index < parts.length; index += 1) {
    current = join(current, parts[index]!);
    let info;
    try {
      info = await lstat(current);
    } catch (error) {
      if (isNodeError(error, "ENOENT")) return;
      throw error;
    }
    const final = index === parts.length - 1;
    if (info.isSymbolicLink() && !(final && options.allowFinalSymlink)) {
      throw new Error("path must not traverse symbolic links");
    }
    if (!final && !info.isDirectory()) {
      throw new Error("path parent is not a directory");
    }
  }
}

async function ensureTaskDirectory(home: string, directory: string, signal: AbortSignal): Promise<void> {
  const rel = relative(home, directory);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("path escapes the owner sandbox");
  }
  if (rel === "" || rel === ".") return;
  let current = home;
  for (const part of rel.split(sep)) {
    if (!part || part === ".") continue;
    current = join(current, part);
    for (let attempt = 0; ; attempt += 1) {
      try {
        const info = await lstat(current);
        if (info.isSymbolicLink()) throw new Error("path must not traverse symbolic links");
        if (!info.isDirectory()) throw new Error("path parent is not a directory");
        break;
      } catch (error) {
        if (!isNodeError(error, "ENOENT") || attempt > 0) {
          if (isNodeError(error, "EEXIST") && attempt === 0) continue;
          throw error;
        }
        try {
          signal.throwIfAborted();
          await mkdir(current);
        } catch (mkdirError) {
          if (!isNodeError(mkdirError, "EEXIST")) throw mkdirError;
        }
      }
    }
  }
}

async function resolveWorkerPath(
  roots: SandboxRoots,
  target: string | undefined,
  op: Extract<ClientMessage, { kind: "request" }>["op"],
): Promise<string> {
  if (!target) throw new Error("path is required");
  const { home, root, scope, signal } = roots;
  const resolved = confinePath(home, root, target);
  const read = op === "readTextFile" || op === "readBinaryFile" || op === "stat";
  const attachment = scope.readableAttachmentPaths.includes(resolved);
  // The official sandbox also stores session state below HOME/.ai-sdk-harness.
  const state = join(home, ".ai-sdk-harness");
  const inWorkspace = resolved === root || resolved.startsWith(root + sep);
  const inState = resolved === state || resolved.startsWith(state + sep);
  if (attachment ? !read : !inWorkspace && !inState) {
    throw new Error("path is unavailable in this task");
  }
  await assertNoSymlinkPath(home, resolved, { allowFinalSymlink: op === "deleteFile" });
  signal.throwIfAborted();
  return resolved;
}

async function writeSandboxFile(roots: SandboxRoots, path: string, content: Buffer): Promise<void> {
  if (content.byteLength > maxFileBytes) throw new Error("file exceeds channel limit");
  await ensureTaskDirectory(roots.home, dirname(path), roots.signal);
  roots.signal.throwIfAborted();
  // Check the open descriptor before truncating so a hard link cannot
  // silently turn a workspace write into an edit to an attachment.
  const file = await open(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  try {
    const [info, current, canonical] = await Promise.all([file.stat(), lstat(path), realpath(path)]);
    if (!info.isFile() || info.nlink !== 1 || canonical !== path ||
        info.dev !== current.dev || info.ino !== current.ino) {
      throw new Error("file is unavailable in this task");
    }
    roots.signal.throwIfAborted();
    await file.truncate(0);
    await file.writeFile(content, { signal: roots.signal });
  } finally {
    await file.close();
  }
}

function buildTaskEnvironment(
  roots: SandboxRoots,
  requested: Record<string, string> | undefined,
): Record<string, string> {
  const runtime = roots.runtimeEnvironment ?? {};
  const environment: Record<string, string> = {
    HOME: roots.home,
    PATH: runtime.PATH ?? `${dirname(process.execPath)}:/usr/bin:/bin`,
  };
  for (const key of taskRuntimeEnvironmentKeys) {
    const value = runtime[key];
    if (value !== undefined) environment[key] = value;
  }
  if (requested) {
    for (const [key, value] of Object.entries(requested)) {
      if (key === "LINKSENSE_RUNNER_SHARED_SECRET") continue;
      environment[key] = value;
    }
  }
  return environment;
}

async function handleRequest(
  message: Extract<ClientMessage, { kind: "request" }>,
  roots: SandboxRoots,
): Promise<unknown> {
  const path = await resolveWorkerPath(roots, message.path, message.op);
  switch (message.op) {
    case "readBinaryFile":
    case "readTextFile": {
      const limit = roots.scope.harness === "codex" ? maxCodexReadableFileBytes : maxFileBytes;
      const content = await readBoundedSandboxFile(path, limit, roots.signal).catch((error: unknown) => {
        if (isNodeError(error, "ENOENT")) return null;
        throw error;
      });
      if (content === null) return null;
      if (message.op === "readBinaryFile") return content.toString("base64");
      const encoding = message.encoding ?? "utf-8";
      if (!Buffer.isEncoding(encoding)) throw new Error("invalid file encoding");
      const text = content.toString(encoding);
      if (message.startLine === undefined && message.endLine === undefined) return text;
      const lines = text.split("\n");
      const start = Math.max((message.startLine ?? 1) - 1, 0);
      const end =
        message.endLine === undefined
          ? lines.length
          : Math.min(message.endLine, lines.length);
      return lines.slice(start, end).join("\n");
    }
    case "writeTextFile": {
      const encoding = message.encoding ?? "utf-8";
      if (!Buffer.isEncoding(encoding)) throw new Error("invalid file encoding");
      await writeSandboxFile(roots, path, Buffer.from(message.content ?? "", encoding));
      return null;
    }
    case "writeBinaryFile": {
      await writeSandboxFile(roots, path, Buffer.from(message.contentBase64 ?? "", "base64"));
      return null;
    }
    case "stat": {
      try {
        const info = await lstat(path);
        return {
          type: info.isDirectory() ? "directory" : info.isFile() ? "file" : "other",
          size: info.size,
        };
      } catch (error) {
        if (isNodeError(error, "ENOENT")) return null;
        throw error;
      }
    }
    case "listDirectory": {
      try {
        const entries = await readdir(path, { withFileTypes: true });
        return entries.map((entry) => ({
          name: entry.name,
          type: entry.isSymbolicLink()
            ? "symlink"
            : entry.isDirectory()
              ? "directory"
              : entry.isFile()
                ? "file"
                : "other",
        }));
      } catch (error) {
        if (isNodeError(error, "ENOENT")) return null;
        throw error;
      }
    }
    case "deleteFile": {
      try {
        await unlink(path);
        return true;
      } catch (error) {
        if (isNodeError(error, "ENOENT")) return false;
        throw error;
      }
    }
    case "mkdir":
      await ensureTaskDirectory(roots.home, path, roots.signal);
      return null;
    default:
      throw new Error("unsupported sandbox operation");
  }
}

async function handleSpawn(
  ws: WebSocket,
  message: Extract<ClientMessage, { kind: "request" }>,
  roots: SandboxRoots,
  processes: Map<string, ChildProcess>,
  send: (message: ServerMessage) => void,
  sendError: (id: string, error: unknown) => void,
) {
  try {
    if (!message.command) throw new Error("command is required");
    const cwd = await resolveWorkerPath(roots, message.workingDirectory ?? ".", "spawn");
    if (processes.has(message.id)) throw new Error("duplicate process id");
    roots.signal.throwIfAborted();
    const invocation = isolatedChildInvocation(
      "/bin/bash",
      ["-c", message.command],
      roots.processIdentity,
    );
    const child = spawn(invocation.command, invocation.args, {
      cwd,
      env: buildTaskEnvironment(roots, message.env),
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    processes.set(message.id, child);
    child.once("error", (error) => {
      processes.delete(message.id);
      sendError(message.id, error);
    });
    const stream = (source: (NodeJS.ReadableStream & { destroy?: () => void }) | null, kind: "stdout" | "stderr") => {
      source?.on("data", (chunk: Buffer) => {
        if (ws.readyState !== WebSocket.OPEN) {
          source.destroy?.();
          return;
        }
        const payload = JSON.stringify({
          kind,
          id: message.id,
          data: chunk.toString("base64"),
        } satisfies ServerMessage);
        if (ws.bufferedAmount > backpressureBytes) {
          source.pause();
          ws.send(payload, () => {
            if (ws.readyState === WebSocket.OPEN) source.resume();
          });
        } else {
          ws.send(payload);
        }
      });
    };
    stream(child.stdout, "stdout");
    stream(child.stderr, "stderr");
    child.once("close", (code, signal) => {
      processes.delete(message.id);
      const signalNumber =
        signal === null ? undefined : constants.signals[signal];
      send({
        kind: "exit",
        id: message.id,
        exitCode: code ?? (signalNumber === undefined ? 1 : 128 + signalNumber),
      });
    });
    send({
      kind: "response",
      id: message.id,
      ok: true,
      result: { pid: child.pid ?? null },
    });
  } catch (error) {
    sendError(message.id, error);
  }
}

function killProcessGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (!isNodeError(error, "ESRCH")) throw error;
  }
}

function isNodeError(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

export type HarnessWorkerSandboxProcess = {
  pid?: number;
  stdout: ReadableStream<Uint8Array>;
  stderr: ReadableStream<Uint8Array>;
  stdin: WritableStream<Uint8Array>;
  wait(): Promise<{ exitCode: number }>;
  kill(): Promise<void>;
};

function encodeClientMessage(message: unknown): string {
  const payload = JSON.stringify(message);
  if (Buffer.byteLength(payload) > maxMessageBytes) {
    throw new Error("sandbox message exceeds channel limit");
  }
  return payload;
}

export class HarnessWorkerSandbox {
  readonly id: string;
  readonly description = "Worker task workspace";
  private defaultWorkingDirectoryValue = ".";
  private nativeGatewayUrl: string | undefined;

  get nativeGatewayBaseUrl(): string | undefined {
    return this.nativeGatewayUrl;
  }

  renewLease(expiresAt: number): void {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(encodeClientMessage({ kind: "lease-renewed", expiresAt }));
  }
  readonly ports: never[] = [];
  get defaultWorkingDirectory(): string {
    return this.defaultWorkingDirectoryValue;
  }
  private readonly pending = new Map<
    string,
    {
      resolve(value: unknown): void;
      reject(error: unknown): void;
      cleanup?: () => void;
    }
  >();
  private readonly requestTransformations: HarnessV2RequestTransformation[] = [];

  private readonly gatewayPending = new Map<
    string,
    {
      onHead(status: number, headers: Record<string, string>): void;
      onChunk(chunk: Uint8Array): Promise<void> | void;
      resolve(): void;
      reject(error: unknown): void;
    }
  >();
  private messageQueue: Promise<void> = Promise.resolve();
  private readonly onReady: (() => void) | undefined;
  private readonly processes = new Map<
    string,
    {
      stdout: ReadableStreamDefaultController<Uint8Array>;
      stderr: ReadableStreamDefaultController<Uint8Array>;
      exit: { resolve(value: { exitCode: number }): void; reject(error: unknown): void };
      closed: boolean;
    }
  >();
  private sequence = 0;
  private closed = false;

  constructor(
    private readonly ws: WebSocket,
    options: { sessionId: string; onClose?: () => void; onReady?: () => void },
  ) {
    this.id = options.sessionId;
    this.onReady = options.onReady;
    ws.on("message", (data) => {
      this.messageQueue = this.messageQueue
        .then(() => this.handleMessage(data))
        .catch(() => undefined);
    });
    ws.once("close", () => {
      this.closed = true;
      this.failPending(new Error("worker sandbox channel closed"));
      for (const entry of this.gatewayPending.values()) {
        entry.reject(new Error("worker sandbox channel closed"));
      }
      this.gatewayPending.clear();
      for (const [id, process] of this.processes) {
        if (!process.closed) {
          process.exit.reject(new Error("worker sandbox channel closed"));
          try {
            process.stdout.close();
            process.stderr.close();
          } catch {
            // already closed
          }
          this.processes.delete(id);
        }
      }
      options.onClose?.();
    });
    ws.on("error", () => {
      this.failPending(new Error("worker sandbox channel failed"));
      for (const entry of this.gatewayPending.values()) {
        entry.reject(new Error("worker sandbox channel failed"));
      }
      this.gatewayPending.clear();
    });
  }

  static connect(
    endpointUrl: string,
    headers: Record<string, string>,
    options: { sessionId: string; onClose?: () => void; timeoutMs?: number },
  ): Promise<HarnessWorkerSandbox> {
    return new Promise((resolveConnect, rejectConnect) => {
      const url = new URL(channelPath, endpointUrl.replace(/^http/u, "ws"));
      const ws = new WebSocket(url, { headers, maxPayload: maxMessageBytes });
      const timer = setTimeout(() => {
        ws.terminate();
        rejectConnect(new Error("worker sandbox channel connection timed out"));
      }, options.timeoutMs ?? 10_000);
      ws.once("open", () => {
        const sandbox = new HarnessWorkerSandbox(ws, {
          sessionId: options.sessionId,
          ...(options.onClose === undefined ? {} : { onClose: options.onClose }),
          onReady: () => {
            clearTimeout(timer);
            resolveConnect(sandbox);
          },
        });
        void sandbox;
      });
      ws.once("error", (error) => {
        clearTimeout(timer);
        rejectConnect(error);
      });
      ws.once("close", () => {
        clearTimeout(timer);
        rejectConnect(new Error("worker sandbox channel closed"));
      });
    });
  }

  async getPortEndpoint(): Promise<never> {
    throw new Error("Worker sandbox channel does not expose ports");
  }

  async getPortUrl(): Promise<never> {
    throw new Error("Worker sandbox channel does not expose ports");
  }

  restricted(): this {
    return this;
  }

  async addRequestTransformations(
    transformations: ReadonlyArray<HarnessV2RequestTransformation>,
  ): Promise<void> {
    if (!this.nativeGatewayUrl) {
      this.requestTransformations.push(...transformations);
      return;
    }
    // Direct-mode Codex and Claude inject a placeholder into the child
    // environment. Send only that value to the Worker, never an upstream
    // target or provider credential. The Worker already owns the lease.
    const url = new URL(this.nativeGatewayUrl);
    for (const transformation of transformations) {
      const header = transformation.match.headers?.find(item =>
        item.key && "exact" in item.key && item.key.exact.toLowerCase() === "authorization",
      );
      const authorization = header?.value && "exact" in header.value ? header.value.exact : undefined;
      if (!authorization || !isGatewayCredentialPlaceholder(authorization) ||
          !matchesGatewayTransformation(transformation, url, { authorization }, "POST")) {
        throw new Error("unsupported native gateway transformation");
      }
      await this.request({ op: "bindCredential", content: authorization });
    }
  }

  applyGatewayRequestTransformations(input: {
    method: string;
    url: URL;
    /** Additional URLs to match against (for example the stripped path when a
     * capability prefix is part of the advertised base URL). */
    alternateUrls?: URL[];
    headers: Record<string, string>;
  }): Record<string, string> {
    let result = input.headers;
    const urls = input.alternateUrls ? [input.url, ...input.alternateUrls] : [input.url];
    for (const transformation of this.requestTransformations) {
      if (!urls.some((url) => matchesGatewayTransformation(
        transformation,
        url,
        input.headers,
        input.method,
      ))) continue;
      if (result === input.headers) result = { ...input.headers };
      for (const [name, value] of Object.entries(transformation.transform.headers)) {
        result[name.toLowerCase()] = value;
      }
    }
    return result;
  }

  async stop(): Promise<void> {
    await this.close();
  }

  async destroy(): Promise<void> {
    await this.close();
  }

  private async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.ws.close();
    this.failPending(new Error("worker sandbox channel closed"));
  }

  private failPending(error: Error): void {
    for (const entry of this.pending.values()) {
      entry.cleanup?.();
      entry.reject(error);
    }
    this.pending.clear();
  }

  private async handleMessage(data: RawData): Promise<void> {
    let message: ServerMessage;
    try {
      const raw = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      message = serverMessageSchema.parse(JSON.parse(raw.toString("utf8")));
    } catch {
      this.ws.close(1008, "invalid message");
      return;
    }
    if (message.kind === "hello") {
      this.defaultWorkingDirectoryValue = message.defaultWorkingDirectory;
      this.nativeGatewayUrl = message.nativeGatewayBaseUrl;
      this.onReady?.();
      return;
    }
    if (message.kind === "response") {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      pending.cleanup?.();
      if (message.ok) pending.resolve(message.result);
      else {
        const error = new Error(
          message.error?.message ?? "sandbox operation failed",
        ) as NodeJS.ErrnoException;
        if (message.error?.code) error.code = message.error.code;
        pending.reject(error);
      }
      return;
    }
    if (
      message.kind === "http-head" ||
      message.kind === "http-chunk" ||
      message.kind === "http-end" ||
      message.kind === "http-error"
    ) {
      const pending = this.gatewayPending.get(message.id);
      if (!pending) return;
      if (message.kind === "http-head") {
        pending.onHead(message.status, message.headers);
      } else if (message.kind === "http-chunk") {
        await pending.onChunk(new Uint8Array(Buffer.from(message.data, "base64")));
      } else if (message.kind === "http-end") {
        this.gatewayPending.delete(message.id);
        pending.resolve();
      } else {
        this.gatewayPending.delete(message.id);
        pending.reject(new Error(message.message));
      }
      return;
    }
    const process = this.processes.get(message.id);
    if (!process || process.closed) return;
    if (message.kind === "stdout" || message.kind === "stderr") {
      process[message.kind].enqueue(Buffer.from(message.data, "base64"));
      return;
    }
    process.closed = true;
    this.processes.delete(message.id);
    try {
      process.stdout.close();
      process.stderr.close();
    } catch {
      // already closed
    }
    process.exit.resolve({ exitCode: message.exitCode });
  }

  /**
   * Sends one non-redirecting POST /v1 request through the Worker's loopback
   * Model Gateway. Only whitelisted request headers are forwarded.
   */
  gatewayRequest(options: {
    path: string;
    headers: Record<string, string>;
    body: Uint8Array;
    signal?: AbortSignal;
    onHead(status: number, headers: Record<string, string>): void;
    onChunk(chunk: Uint8Array): Promise<void> | void;
  }): Promise<void> {
    options.signal?.throwIfAborted();
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("worker sandbox channel is closed"));
    }
    if (!options.path.startsWith("/v1/") || options.path.startsWith("//")) {
      return Promise.reject(new Error("gateway path must start with /v1/"));
    }
    if (options.body.byteLength > maxGatewayRequestBodyBytes) {
      return Promise.reject(new Error("gateway request body too large"));
    }
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(options.headers)) {
      const lower = name.toLowerCase();
      if (allowedGatewayRequestHeaders.has(lower)) headers[lower] = value;
    }
    const id = `g${++this.sequence}`;
    let payload: string;
    try {
      payload = encodeClientMessage({
        kind: "http-request",
        id,
        method: "POST",
        path: options.path,
        headers,
        body: Buffer.from(options.body).toString("base64"),
      });
    } catch (error) {
      return Promise.reject(error);
    }
    return new Promise((resolveRequest, rejectRequest) => {
      const onAbort = () => {
        this.gatewayPending.delete(id);
        if (!this.closed && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ kind: "http-cancel", id }));
        }
        rejectRequest(options.signal?.reason ?? new Error("gateway request aborted"));
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });
      this.gatewayPending.set(id, {
        onHead: options.onHead,
        onChunk: options.onChunk,
        resolve: () => {
          options.signal?.removeEventListener("abort", onAbort);
          resolveRequest();
        },
        reject: (error) => {
          options.signal?.removeEventListener("abort", onAbort);
          rejectRequest(error);
        },
      });
      this.ws.send(payload);
    });
  }

  private request(
    message: Record<string, unknown>,
    signal?: AbortSignal,
    explicitId?: string,
  ): Promise<unknown> {
    signal?.throwIfAborted();
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("worker sandbox channel is closed"));
    }
    const id = explicitId ?? `r${++this.sequence}`;
    let payload: string;
    try {
      payload = encodeClientMessage({ kind: "request", id, ...message });
    } catch (error) {
      return Promise.reject(error);
    }
    return new Promise((resolveRequest, rejectRequest) => {
      const onAbort = () => {
        this.pending.delete(id);
        rejectRequest(signal?.reason ?? new Error("sandbox request aborted"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        resolve: (value) => {
          signal?.removeEventListener("abort", onAbort);
          resolveRequest(value);
        },
        reject: (error) => {
          signal?.removeEventListener("abort", onAbort);
          rejectRequest(error);
        },
        cleanup: () => signal?.removeEventListener("abort", onAbort),
      });
      this.ws.send(payload);
    });
  }

  async readTextFile(options: {
    path: string;
    encoding?: string;
    startLine?: number;
    endLine?: number;
    abortSignal?: AbortSignal | undefined;
  }): Promise<string | null> {
    return (await this.request(
      {
        op: "readTextFile",
        path: options.path,
        ...(options.encoding ? { encoding: options.encoding } : {}),
        ...(options.startLine !== undefined ? { startLine: options.startLine } : {}),
        ...(options.endLine !== undefined ? { endLine: options.endLine } : {}),
      },
      options.abortSignal,
    )) as string | null;
  }

  async readBinaryFile(options: {
    path: string;
    abortSignal?: AbortSignal | undefined;
  }): Promise<Uint8Array | null> {
    const encoded = (await this.request(
      { op: "readBinaryFile", path: options.path },
      options.abortSignal,
    )) as string | null;
    return encoded === null ? null : new Uint8Array(Buffer.from(encoded, "base64"));
  }

  async readFile(options: {
    path: string;
    abortSignal?: AbortSignal | undefined;
  }): Promise<ReadableStream<Uint8Array> | null> {
    const content = await this.readBinaryFile(options);
    if (content === null) return null;
    const copy = new Uint8Array(content.byteLength);
    copy.set(content);
    return new Blob([copy]).stream();
  }

  async writeTextFile(options: {
    path: string;
    content: string;
    encoding?: string;
    abortSignal?: AbortSignal | undefined;
  }): Promise<void> {
    if (
      Buffer.byteLength(options.content, (options.encoding ?? "utf-8") as BufferEncoding) >
      maxFileBytes
    ) {
      throw new Error("file exceeds channel limit");
    }
    await this.request(
      {
        op: "writeTextFile",
        path: options.path,
        content: options.content,
        ...(options.encoding ? { encoding: options.encoding } : {}),
      },
      options.abortSignal,
    );
  }

  async writeBinaryFile(options: {
    path: string;
    content: Uint8Array;
    abortSignal?: AbortSignal | undefined;
  }): Promise<void> {
    if (options.content.byteLength > maxFileBytes) {
      throw new Error("file exceeds channel limit");
    }
    await this.request(
      {
        op: "writeBinaryFile",
        path: options.path,
        contentBase64: Buffer.from(options.content).toString("base64"),
      },
      options.abortSignal,
    );
  }

  async writeFile(options: {
    path: string;
    content: ReadableStream<Uint8Array>;
    abortSignal?: AbortSignal | undefined;
  }): Promise<void> {
    const reader = options.content.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        total += chunk.value.byteLength;
        if (total > maxFileBytes) throw new Error("file exceeds channel limit");
        chunks.push(Buffer.from(chunk.value));
      }
    } finally {
      reader.releaseLock();
    }
    await this.writeBinaryFile({
      path: options.path,
      content: new Uint8Array(Buffer.concat(chunks)),
      abortSignal: options.abortSignal,
    });
  }

  async stat(options: {
    path: string;
    abortSignal?: AbortSignal | undefined;
  }): Promise<{ type: "file" | "directory" | "other"; size: number } | null> {
    return (await this.request(
      { op: "stat", path: options.path },
      options.abortSignal,
    )) as { type: "file" | "directory" | "other"; size: number } | null;
  }

  async listDirectory(options: {
    path: string;
    abortSignal?: AbortSignal | undefined;
  }): Promise<
    Array<{
      name: string;
      type: "file" | "directory" | "symlink" | "other";
    }> | null
  > {
    return (await this.request(
      { op: "listDirectory", path: options.path },
      options.abortSignal,
    )) as Array<{
      name: string;
      type: "file" | "directory" | "symlink" | "other";
    }> | null;
  }

  async deleteFile(options: {
    path: string;
    abortSignal?: AbortSignal | undefined;
  }): Promise<boolean> {
    return (await this.request(
      { op: "deleteFile", path: options.path },
      options.abortSignal,
    )) as boolean;
  }

  async spawn(options: {
    command: string;
    workingDirectory?: string;
    env?: Record<string, string>;
    stdin?: boolean;
    abortSignal?: AbortSignal | undefined;
  }): Promise<HarnessWorkerSandboxProcess> {
    options.abortSignal?.throwIfAborted();
    const id = `p${++this.sequence}`;
    let stdoutController!: ReadableStreamDefaultController<Uint8Array>;
    let stderrController!: ReadableStreamDefaultController<Uint8Array>;
    let resolveExit!: (value: { exitCode: number }) => void;
    let rejectExit!: (error: unknown) => void;
    const exit = new Promise<{ exitCode: number }>((resolvePromise, rejectPromise) => {
      resolveExit = resolvePromise;
      rejectExit = rejectPromise;
    });
    // The channel can close before the caller starts waiting for this process.
    void exit.catch(() => undefined);
    const stdout = new ReadableStream<Uint8Array>({
      start(controller) {
        stdoutController = controller;
      },
    });
    const stderr = new ReadableStream<Uint8Array>({
      start(controller) {
        stderrController = controller;
      },
    });
    const processState = {
      stdout: stdoutController,
      stderr: stderrController,
      exit: { resolve: resolveExit, reject: rejectExit },
      closed: false,
    };
    this.processes.set(id, processState);
    let raw: { pid: number | null };
    try {
      raw = (await this.request(
        {
          op: "spawn",
          command: options.command,
          ...(options.workingDirectory ? { workingDirectory: options.workingDirectory } : {}),
          ...(options.env ? { env: options.env } : {}),
          ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
        },
        options.abortSignal,
        id,
      )) as { pid: number | null };
    } catch (error) {
      this.processes.delete(id);
      try {
        stdoutController.close();
        stderrController.close();
      } catch {
        // already closed
      }
      throw error;
    }
    // The server may emit a very fast exit before the spawn response is
    // handled; in that case the temporary controller fields above are
    // replaced with the streams' actual controllers.
    processState.stdout = stdoutController;
    processState.stderr = stderrController;

    const stdin = new WritableStream<Uint8Array>({
      write: (chunk) => {
        if (this.closed) throw new Error("worker sandbox channel is closed");
        this.ws.send(
          JSON.stringify({
            kind: "stdin",
            id,
            data: Buffer.from(chunk).toString("base64"),
          }),
        );
      },
      close: () => {
        if (!this.closed) {
          this.ws.send(JSON.stringify({ kind: "stdin-close", id }));
        }
      },
    });
    return {
      ...(raw.pid === null ? {} : { pid: raw.pid }),
      stdout,
      stderr,
      stdin,
      wait: () => exit,
      kill: async () => {
        if (!this.closed) {
          this.ws.send(JSON.stringify({ kind: "cancel", id }));
        }
      },
    };
  }

  async run(options: {
    command: string;
    workingDirectory?: string;
    env?: Record<string, string>;
    abortSignal?: AbortSignal | undefined;
  }): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    options.abortSignal?.throwIfAborted();
    const process = await this.spawn(options);
    const read = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
      const reader = stream.getReader();
      const chunks: Buffer[] = [];
      let total = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          total += chunk.value.byteLength;
          if (total <= maxOutputBytes) chunks.push(Buffer.from(chunk.value));
        }
      } finally {
        reader.releaseLock();
      }
      const buffer = Buffer.concat(chunks);
      return buffer.subarray(Math.max(0, buffer.length - maxOutputBytes)).toString("utf8");
    };
    const reads = Promise.all([read(process.stdout), read(process.stderr)]);
    const onAbort = () => {
      void process.kill();
    };
    options.abortSignal?.addEventListener("abort", onAbort, { once: true });
    try {
      const [exit, [stdout, stderr]] = await Promise.all([process.wait(), reads]);
      options.abortSignal?.throwIfAborted();
      return { exitCode: exit.exitCode, stdout, stderr };
    } finally {
      options.abortSignal?.removeEventListener("abort", onAbort);
    }
  }
}

export async function createHarnessGatewayProxy(
  sandbox: Pick<HarnessWorkerSandbox, "applyGatewayRequestTransformations" | "gatewayRequest">,
  options: { maxRequestBytes?: number } = {},
): Promise<{ baseUrl: string; close(): Promise<void> }> {
  const maxRequestBytes = options.maxRequestBytes ?? maxGatewayRequestBodyBytes;
  const bindHost = "127.0.0.1";
  const capability = randomBytes(16).toString("hex");
  const prefix = `/${capability}`;
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      try {
        if (request.method !== "POST") {
          response.writeHead(405, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "method_not_allowed" }));
          return;
        }
        const rawPath = request.url ?? "";
        if (!rawPath.startsWith(`${prefix}/v1/`)) {
          response.writeHead(404, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "not_found" }));
          return;
        }
        const path = rawPath.slice(prefix.length);
        if (!path.startsWith("/v1/") || path.startsWith("//")) {
          response.writeHead(404, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "not_found" }));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const chunk of request) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buffer.byteLength;
          if (total > maxRequestBytes) {
            response.writeHead(413, { "content-type": "application/json" });
            response.end(JSON.stringify({ error: "request_too_large" }));
            request.destroy();
            return;
          }
          chunks.push(buffer);
        }
        const controller = new AbortController();
        response.once("close", () => {
          if (!response.writableEnded) controller.abort(new Error("gateway proxy closed"));
        });
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(request.headers)) {
          if (value === undefined) continue;
          const lower = name.toLowerCase();
          if (allowedGatewayRequestHeaders.has(lower)) {
            headers[lower] = Array.isArray(value) ? value.join(", ") : value;
          }
        }
        const transformedHeaders = sandbox.applyGatewayRequestTransformations({
          method: request.method,
          url: new URL(rawPath, "http://" + bindHost),
          alternateUrls: [new URL(path, "http://" + bindHost)],
          headers,
        });
        await sandbox.gatewayRequest({
          path,
          headers: transformedHeaders,
          body: new Uint8Array(Buffer.concat(chunks)),
          signal: controller.signal,
          onHead(status, responseHeaders) {
            response.writeHead(status, responseHeaders);
          },
          async onChunk(chunk) {
            if (response.destroyed) throw new Error("gateway proxy closed");
            if (!response.write(chunk)) {
              await new Promise<void>((resolveDrain) => {
                response.once("drain", resolveDrain);
                response.once("close", resolveDrain);
              });
            }
          },
        });
        if (!response.writableEnded) response.end();
      } catch (error) {
        if (!response.headersSent) {
          response.writeHead(502, { "content-type": "application/json" });
        }
        if (!response.writableEnded) {
          response.end(JSON.stringify({ error: "gateway_proxy_failed" }));
        }
        void error;
      }
    })();
  });
  server.requestTimeout = 130_000;
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, bindHost, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    throw new Error("gateway proxy failed to bind a port");
  }
  return {
    baseUrl: `http://${bindHost}:${address.port}${prefix}/v1`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    },
  };
}

export const harnessSandboxChannelTesting = {
  channelPath,
  confinePath,
  clientMessageSchema,
  serverMessageSchema,
  isMissing: (error: unknown) => isNodeError(error, "ENOENT"),
};