import { harnessLimitReasonSchema, type HarnessFinishReason } from "@linksense/shared";
import { randomBytes, randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Duplex } from "node:stream";
import { codexPlanToolNames, harnessPlanToolNames } from "../harness/plan-tools.js";
import {
  knowledgeCoreMcpModule,
  knowledgeDownloadCoreMcpModule,
} from "../mcp/core-services/knowledge-service.js";
import { ClaudeMessage, claudeError, claudeMessagesRequest, claudeRequestDiagnostics } from "./claude-messages.js";
import { UpstreamLatency } from "./latency.js";

import { createOpenAI } from "@ai-sdk/openai";
import { APICallError, type LanguageModelV4CallOptions } from "@ai-sdk/provider";
import type { Logger } from "pino";
import { ProxyAgent } from "proxy-agent";
import { getProxyForUrl } from "proxy-from-env";
import { Agent, EnvHttpProxyAgent, fetch as undiciFetch } from "undici";
import WebSocket, {
  WebSocketServer,
  type ClientOptions as WebSocketClientOptions,
  type RawData,
} from "ws";
import { z } from "zod";

import type {
  LinkSenseEdition,
  MemoryGenerationOperation,
  MemoryExtractionRuntime,
  ReasoningEffort,
  ModelProviderProtocolMode,
  ModelGatewayFailureCode,
  ModelTokenPricing,
  LocalModelUsage,
  PrivacyMaskingHint,
  TaskProtectionRuntime,
  ProtectionDecision,
  RunnerHarnessUsage,
  RunnerMemoryUsageCapture,
  RunnerPrivacyMaskingCapture,
} from "@linksense/shared";
import {
  CONTEXT_LENGTH_EXCEEDED,
  PRIVACY_MASKING_ACTIVITY_HINT_LIMIT,
  coreMcpServerKey,
  organizationMemoryToolNames,
  createModelProviderFetch,
  isContextLengthExceededError,
  isModelProviderEndpointMissing,
  modelProviderFallbackUrl,
  modelGatewayErrorMessages,
  modelGatewayFailureCode,
  readModelGatewayFailure,
  modelTransitionCompactionFromTurnMetadata,
  nativeProviderSpendLimitCode,
  omitUnsupportedModelImages,
  usesRuleEngine,
  type ModelTransitionCompactionAuthorization,
} from "@linksense/shared";

import {
  buildChatCompletionRequest,
  chatCompletionStreamToResponses,
  chatCompletionToResponse,
  responseMessageItem,
  rewriteResponsesPayload,
  translateResponsesRequest,
  type ResponsesStreamEvent,
  type ToolCompatibilityContext,
} from "@linksense/shared/model-gateway";
import {
  ModelRequestBodyTooLargeError,
  ModelRequestImageError,
  ModelRequestImageTimeoutError,
  prepareModelRequestImages,
} from "./image-input.js";
import { estimateModelTokens, serializeModelContent, type ModelTokenEstimate } from "./token-estimation.js";
import {
  beginSseResponse,
  parseSseStream,
  writeResponseChunk,
  writeSseEvent,
} from "./sse.js";
import {
  PrivacyMasker,
  PrivacyRestorer,
  maskResponsesRequest,
  restoreJsonValue,
  withChatPlaceholderNote,
  withPlaceholderNote,
  type MaskRequestHit,
  type PrivacyMaskHit,
  type RestoredEvent,
} from "../privacy-masking/index.js";
import {
  resolveSensitiveDataRequest,
  SensitiveDataRequestBlocked,
  type SensitiveDataRelay,
} from "./sensitive-data.js";

const DEFAULT_REQUEST_BODY_LIMIT = 128 * 1024 * 1024;
const DEFAULT_UPSTREAM_HEADER_TIMEOUT_MS = 30_000;
const DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS = 120_000;
const DEFAULT_UPSTREAM_WEBSOCKET_HANDSHAKE_TIMEOUT_MS = 10_000;
const DEFAULT_CLOSE_GRACE_MS = 5_000;
const DEFAULT_WEBSOCKET_QUEUE_MESSAGE_LIMIT = 1_024;
const UPSTREAM_ERROR_BODY_LIMIT = 64 * 1024;
const RESPONSES_WEBSOCKET_BETA = "responses_websockets=2026-02-06";
const responseInterruptSchema = z.strictObject({
  type: z.literal("response.interrupt"),
  response_id: z.string().min(1),
  mode: z.literal("discard_partial_items"),
});
const MODEL_GATEWAY_ENV_KEY = "LINKSENSE_MODEL_GATEWAY_TOKEN";
const RESPONSE_PATHS = new Set(["/responses", "/v1/responses"]);
const AI_SDK_LANGUAGE_MODEL_PATHS = new Set([
  "/v4/ai/language-model",
  "/v1/v4/ai/language-model",
]);
const aiSdkReasoningDelta = z.object({
  type: z.literal("response.reasoning_text.delta"),
  item_id: z.string().min(1),
  delta: z.string().min(1),
});
const CHAT_STREAM_USAGE_ENDPOINTS = new Set([
  "https://api.openai.com/v1/chat/completions",
  "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
]);
const SAFE_WEBSOCKET_RESPONSE_HEADERS = [
  "openai-model",
  "x-codex-turn-state",
  "x-models-etag",
  "x-reasoning-included",
  "x-request-id",
] as const;

type JsonObject = Record<string, unknown>;

const codexKnowledgeToolNames = new Set(
  [...knowledgeCoreMcpModule.toolNames, ...knowledgeDownloadCoreMcpModule.toolNames]
    .map(name => `mcp_${coreMcpServerKey}__${name}`),
);

function coreToolAliases(name: string): string[] {
  return [
    `mcp_${coreMcpServerKey}__${name}`,
    `mcp__${coreMcpServerKey}__${name}`,
    `mcp__harness__mcp__${coreMcpServerKey}__${name}`,
  ];
}
const formToolNames = new Set(coreToolAliases("request_user_form"));
const imageViewerNames = new Set(coreToolAliases("view_image"));
const memoryToolNames = new Set(Object.values(organizationMemoryToolNames).flatMap(coreToolAliases));
const memoryProposalNames = new Set(coreToolAliases(organizationMemoryToolNames.propose));

function restrictHarnessTools(
  body: JsonObject,
  lease: ModelGatewayLeaseInput,
  edition: LinkSenseEdition | undefined,
): void {
  const omitKnowledge = edition === "core" && lease.harness === "codex";
  // The Claude adapter applies its own Plan allowlist before conversion.
  const planTools = lease.toolPolicy === "harness-plan" && lease.harness !== "claude"
    ? (lease.harness === "codex" ? codexPlanToolNames : harnessPlanToolNames)
    : undefined;
  // Resumed Codex threads can restore saved declarations independently of
  // today's MCP list. Filter declarations only, preserving past tool results.
  const visible = (tool: unknown, namespace?: string) => {
    if (!isRecord(tool) || typeof tool.name !== "string") return !planTools;
    const name = namespace ? `${namespace}__${tool.name}` : tool.name;
    if (planTools && (tool.type !== "function" || !planTools.has(name))) return false;
    if (memoryToolNames.has(name)) {
      return lease.organizationMemoryEnabled === true &&
        (lease.toolPolicy !== "harness-plan" || !memoryProposalNames.has(name));
    }
    if (lease.harness === "codex" && (name === "request_user_input" || name === "message_user__request_user_input")) return false;
    if (lease.automationExecution && formToolNames.has(name)) return false;
    if (omitKnowledge && codexKnowledgeToolNames.has(name)) return false;
    return lease.supportsImageInput !== false || !imageViewerNames.has(name);
  };
  const filterTools = (tools: unknown[]) => tools.flatMap(tool => {
    if (!isRecord(tool) || tool.type !== "namespace" || typeof tool.name !== "string" || !Array.isArray(tool.tools)) {
      return visible(tool) ? [tool] : [];
    }
    const namespace = tool.name;
    const children = tool.tools.filter((child: unknown) => visible(child, namespace));
    return children.length ? [{ ...tool, tools: children }] : [];
  });
  const tools = Array.isArray(body.tools) ? filterTools(body.tools) : [];
  if (planTools || Array.isArray(body.tools)) body.tools = tools;
  let hasTools = tools.length > 0;
  if (Array.isArray(body.input)) {
    body.input = body.input.flatMap((item: unknown) => {
      if (!isRecord(item) || item.type !== "additional_tools" || !Array.isArray(item.tools)) return [item];
      const additional = filterTools(item.tools);
      if (!additional.length) return [];
      hasTools = true;
      return [{ ...item, tools: additional }];
    });
  }
  if (body.tool_choice !== "none" && (planTools || !visible(body.tool_choice))) {
    body.tool_choice = hasTools ? "auto" : "none";
  }
  if (planTools && !hasTools) delete body.parallel_tool_calls;
}

export type ModelGatewayLeaseInput = {
  automationExecution?: boolean | undefined;
  organizationMemoryEnabled?: boolean;
  /** Selects the adapter-specific protocol and tool names. */
  harness?: "claude" | "codex" | "pi" | "dsh" | "ai-sdk";
  modelContextWindow?: number | undefined;
  maxOutputTokens?: number | undefined;
  onHarnessFinish?: (reason: HarnessFinishReason) => Promise<void>;
  /** Some SDKs discard the response body before reporting a terminal error. */
  onHarnessFailure?: (code: ModelGatewayFailureCode) => Promise<void>;
  reasoningEffort?: ReasoningEffort;
  /**
   * `none` is for runtimes that never expose executable tools to inference.
   * Builtin tools of Pi and DSH are passed through like Codex's; their
   * execution is governed by the harness permission mode and the Worker.
   */
  toolPolicy?: "none" | "harness-builtin" | "harness-plan";
  /** Per-request metering for runtimes that do not emit Codex token snapshots. */
  onHarnessUsage?: (capture: RunnerHarnessUsage, status: "completed" | "incomplete") => Promise<void>;
  conversationId: string;
  ownerId: string;
  revision: number;
  upstreamBaseUrl: string;
  apiKey: string;
  protocolMode: ModelProviderProtocolMode;
  model: string;
  pricing: ModelTokenPricing;
  /** Only an explicit false disables image inputs. */
  supportsImageInput?: boolean | undefined;
  memoryExtraction?: MemoryExtractionRuntime;
  /** Present only while the owner's privacy masking is enabled. */
  privacyMasking?: TaskProtectionRuntime;
};

export type ModelGatewayTransitionSource = Omit<
  ModelGatewayLeaseInput,
  "conversationId" | "ownerId" | "memoryExtraction" | "onHarnessUsage"
>;

export type ModelGatewayTurnCorrelation = {
  turnId: string;
  codexTurnId: string | null;
  modelTransitionNonce: string | null;
};

export type ModelGatewayLease = {
  token: string;
  localModelUsage?: () => LocalModelUsage | undefined;
  setTurnCorrelation: (correlation: ModelGatewayTurnCorrelation | null) => void;
  /**
   * Temporarily route Codex model-switch compaction to the exact source
   * provider. Ordinary requests remain primary-only.
   */
  setModelTransition: (
    source: ModelGatewayTransitionSource | null,
    transitionNonce: string | null,
  ) => void;
  /** Authorize the standalone native compaction initiated by LinkSense. */
  setManualModelTransitionCompaction: (enabled: boolean) => void;
  release: () => void;
};

export interface ModelGatewayRuntime {
  readonly baseUrl: string;
  issueLease(input: ModelGatewayLeaseInput): ModelGatewayLease;
}

export function modelGatewaySupportsWebSockets(
  protocolMode: ModelProviderProtocolMode,
): boolean {
  return protocolMode !== "chat_completions_bridge";
}

type StoredLease = Readonly<ModelGatewayLeaseInput> & {
  claudeLifetime?: AbortController;
  extractionOnly?: boolean;
  extractionReasoningEffort?: ReasoningEffort;
  turnCorrelation: {
    current: Readonly<ModelGatewayTurnCorrelation> | null;
  };
  transitionSource: {
    current: Readonly<ModelGatewayTransitionSource> | null;
  };
  transitionNonce: { current: string | null };
  manualModelTransitionCompaction: { current: boolean };
  localInference: { current: { turnId: string; usage: LocalModelUsage } | null };
};

type PendingWebSocketRequest = {
  body: JsonObject;
  compatibilityContext: ToolCompatibilityContext | null;
  context: ModelGatewayRequestContext;
  model: string;
};

type ModelGatewayWebSocketSession = {
  token: string;
  rawSocket: Duplex;
  downstream: WebSocket | null;
  upstream: WebSocket | null;
  closed: boolean;
  pendingRequest: PendingWebSocketRequest | null;
  interruptibleResponseId: string | null;
  toolContextsByResponseId: Map<string, ToolCompatibilityContext>;
  downstreamQueuedBytes: number;
  upstreamQueuedBytes: number;
  downstreamQueuedMessages: number;
  upstreamQueuedMessages: number;
};

type BufferedUpstreamWebSocketEvent =
  | { type: "message"; data: RawData; isBinary: boolean }
  | { type: "error"; error: Error }
  | { type: "close"; code: number }
  | { type: "queue_overflow" };

type UpstreamWebSocketConnection = {
  socket: WebSocket;
  responseHeaders: ReadonlyMap<string, string>;
  releaseBufferedEvents: () => BufferedUpstreamWebSocketEvent[];
};

type ModelGatewayAbortSource =
  | "lease_released"
  | "client_request_aborted"
  | "client_response_closed"
  | "upstream_header_timeout"
  | "upstream_idle_timeout"
  | "upstream_response_too_large"
  | "upstream_stream_cancelled";

type ModelGatewayRequestContext = {
  tokenEstimate?: ModelTokenEstimate;
  modelInfo?: { model: string; harness: string; contextWindow: number | null };
  localSensitiveDataRoute?: boolean;
  protectionOutcome?: ProtectionDecision["outcome"];
  latency?: UpstreamLatency;
  upstreamStreaming?: boolean;
  requestId: string;
  startedAt: number;
  conversationId: string | null;
  turnId: string | null;
  codexTurnId: string | null;
  leaseTurnCorrelation: StoredLease["turnCorrelation"] | null;
  memoryOperation: MemoryGenerationOperation | null;
  claudeMessages?: boolean;
  harnessTokenUsage?: RunnerHarnessUsage["token_usage"];
  abortSource: ModelGatewayAbortSource | null;
  /** Counts only: never a value, a word or an allowlisted entry. */
  masking?: {
    values: number;
    kinds: JsonObject;
    actions: JsonObject;
    tookMs: number;
  };
};

type ModelGatewayRequestAbort = {
  controller: AbortController;
  abort: (source: ModelGatewayAbortSource) => void;
};

type ModelGatewayOptions = {
  logger: Logger;
  edition?: LinkSenseEdition;
  requestBodyLimit?: number;
  incomingRequestBodyLimit?: number;
  webSocketQueueLimit?: number;
  webSocketQueueMessageLimit?: number;
  upstreamHeaderTimeoutMs?: number;
  upstreamIdleTimeoutMs?: number;
  closeGraceMs?: number;
  fetch?: typeof fetch;
  onMemoryUsage?: (capture: RunnerMemoryUsageCapture) => Promise<void>;
  /** Counts only; reported after a request had values replaced. */
  onPrivacyMasking?: (
    capture: RunnerPrivacyMaskingCapture,
  ) => Promise<void>;
  sensitiveDataRelay?: SensitiveDataRelay;
};

class GatewayHttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(code);
    this.name = "GatewayHttpError";
  }
}

class UpstreamWebSocketHandshakeError extends Error {
  constructor(
    readonly statusCode: number | null,
    readonly errorClass: string,
  ) {
    super("model provider websocket handshake failed");
    this.name = "UpstreamWebSocketHandshakeError";
  }
}

class WebSocketBackpressureError extends Error {
  constructor() {
    super("model gateway websocket queue limit exceeded");
    this.name = "WebSocketBackpressureError";
  }
}

export class ModelGateway implements ModelGatewayRuntime {
  private readonly leases = new Map<string, StoredLease>();
  /** One placeholder registry per lease, so values survive across turns. */
  private readonly privacyMaskers = new Map<string, PrivacyMasker>();
  private readonly webSocketSessions = new Set<ModelGatewayWebSocketSession>();
  private readonly webSocketServer: WebSocketServer;
  private readonly webSocketResponseHeaders = new WeakMap<
    IncomingMessage,
    ReadonlyMap<string, string>
  >();
  private readonly httpProxyDispatcher: EnvHttpProxyAgent;
  private readonly localDispatcher = new Agent();
  private readonly webSocketProxyAgent: ProxyAgent;
  private readonly server: Server;
  private listeningBaseUrl: string | null = null;
  private closing = false;
  private closePromise: Promise<void> | null = null;

  constructor(private readonly options: ModelGatewayOptions) {
    this.httpProxyDispatcher = new EnvHttpProxyAgent();
    this.webSocketProxyAgent = new ProxyAgent({
      getProxyForUrl: proxyUrlForWebSocket,
    });
    this.webSocketServer = new WebSocketServer({
      noServer: true,
      clientTracking: false,
      maxPayload: this.incomingRequestBodyLimit,
      perMessageDeflate: false,
    });
    this.webSocketServer.on("headers", (headers, request) => {
      const responseHeaders = this.webSocketResponseHeaders.get(request);
      if (!responseHeaders) return;
      for (const [name, value] of responseHeaders) {
        headers.push(`${name}: ${value}`);
      }
    });
    this.server = createServer((request, response) => {
      const context = createRequestContext();
      void this.handleRequest(request, response, context).catch(
        (error: unknown) => {
          this.handleRequestFailure(response, error, context);
        },
      );
    });
    this.server.on("upgrade", (request, socket, head) => {
      void this.handleWebSocketUpgrade(request, socket, head).catch(
        (error: unknown) => {
          this.options.logger.error(
            {
              errorClass: error instanceof Error ? error.name : "unknown",
            },
            "model gateway websocket upgrade failed",
          );
          if (!socket.destroyed) socket.destroy();
        },
      );
    });
    this.server.headersTimeout = 10_000;
    this.server.requestTimeout = 130_000;
    this.server.keepAliveTimeout = 5_000;
  }

  get baseUrl(): string {
    if (!this.listeningBaseUrl) {
      throw new Error("model gateway has not started");
    }
    return this.listeningBaseUrl;
  }

  private get webSocketQueueLimit(): number {
    return (
      this.options.webSocketQueueLimit ??
      this.incomingRequestBodyLimit
    );
  }

  private get incomingRequestBodyLimit(): number {
    return this.options.incomingRequestBodyLimit ?? this.options.requestBodyLimit ?? DEFAULT_REQUEST_BODY_LIMIT;
  }

  private get webSocketQueueMessageLimit(): number {
    return (
      this.options.webSocketQueueMessageLimit ??
      DEFAULT_WEBSOCKET_QUEUE_MESSAGE_LIMIT
    );
  }

  async start(): Promise<void> {
    if (this.listeningBaseUrl) throw new Error("model gateway already started");
    if (this.closing) throw new Error("model gateway is closing");
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        this.server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        this.server.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(0, "127.0.0.1");
    });
    const address = this.server.address();
    if (!address || typeof address === "string") {
      throw new Error("model gateway returned an invalid listen address");
    }
    this.listeningBaseUrl = `http://127.0.0.1:${address.port}/v1`;
  }

  issueLease(input: ModelGatewayLeaseInput): ModelGatewayLease {
    if (!this.listeningBaseUrl || this.closing) {
      throw new Error("model gateway is unavailable");
    }
    const masker = input.privacyMasking && "placeholder_key" in input.privacyMasking
      ? new PrivacyMasker(input.privacyMasking) : null;
    const token = randomBytes(32).toString("base64url");
    const turnCorrelation: StoredLease["turnCorrelation"] = { current: null };
    const transitionSource: StoredLease["transitionSource"] = {
      current: null,
    };
    const transitionNonce: StoredLease["transitionNonce"] = { current: null };
    const manualModelTransitionCompaction: StoredLease["manualModelTransitionCompaction"] =
      { current: false };
    const localInference: StoredLease["localInference"] = { current: null };
    const claudeLifetime = input.harness === "claude" ? new AbortController() : null;
    this.leases.set(
      token,
      Object.freeze({
        ...input,
        ...(claudeLifetime ? { claudeLifetime } : {}),
        turnCorrelation,
        transitionSource,
        transitionNonce,
        manualModelTransitionCompaction,
        localInference,
      }),
    );
    if (masker) this.privacyMaskers.set(token, masker);
    let released = false;
    return {
      token,
      localModelUsage: () => localInference.current?.turnId === turnCorrelation.current?.turnId
        ? localInference.current?.usage
        : undefined,
      setTurnCorrelation: (correlation) => {
        if (released) return;
        turnCorrelation.current = correlation
          ? Object.freeze({ ...correlation })
          : null;
      },
      setModelTransition: (source, nonce) => {
        if (released) return;
        transitionSource.current = null;
        transitionNonce.current = null;
        manualModelTransitionCompaction.current = false;
        const normalizedNonce = nonce?.trim() ?? "";
        const normalizedModel = source?.model.trim() ?? "";
        if (
          !source ||
          !normalizedNonce ||
          !normalizedModel ||
          normalizedModel === input.model
        ) {
          return;
        }
        transitionSource.current = Object.freeze({
          ...source,
          model: normalizedModel,
          pricing: Object.freeze({ ...source.pricing }),
        });
        transitionNonce.current = normalizedNonce;
      },
      setManualModelTransitionCompaction: (enabled) => {
        if (released) return;
        manualModelTransitionCompaction.current =
          enabled && transitionSource.current !== null;
      },
      release: () => {
        if (released) return;
        released = true;
        claudeLifetime?.abort();
        this.leases.delete(token);
        this.privacyMaskers.delete(token);
        this.terminateWebSocketSessionsForToken(token);
      },
    };
  }

  async close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    for (const lease of this.leases.values()) lease.claudeLifetime?.abort();
    this.leases.clear();
    this.privacyMaskers.clear();
    this.terminateAllWebSocketSessions();
    this.server.closeIdleConnections();
    const serverClosePromise = new Promise<void>((resolve, reject) => {
      this.server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const forceTimer = setTimeout(
      () => this.server.closeAllConnections(),
      this.options.closeGraceMs ?? DEFAULT_CLOSE_GRACE_MS,
    );
    forceTimer.unref();
    this.closePromise = (async () => {
      try {
        await serverClosePromise;
      } finally {
        clearTimeout(forceTimer);
        this.listeningBaseUrl = null;
        this.webSocketProxyAgent.destroy();
        await this.httpProxyDispatcher.close();
        await this.localDispatcher.close();
      }
    })();
    return this.closePromise;
  }

  private async handleWebSocketUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> {
    const context = createRequestContext();
    if (this.closing) {
      rejectWebSocketUpgrade(socket, 503, "gateway_unavailable");
      return;
    }
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    if (!RESPONSE_PATHS.has(requestUrl.pathname) || requestUrl.search !== "") {
      rejectWebSocketUpgrade(socket, 404, "not_found");
      return;
    }
    if (!isValidWebSocketUpgradeRequest(request)) {
      rejectWebSocketUpgrade(socket, 400, "invalid_websocket_upgrade");
      return;
    }
    const token = bearerToken(request.headers.authorization);
    const baseLease = token ? this.leases.get(token) : undefined;
    const lease = baseLease &&
      memoryOperationFromHeaders(request.headers) === "extract" &&
      baseLease.memoryExtraction
      ? extractionLease(baseLease, baseLease.memoryExtraction)
      : baseLease;
    if (!token || !lease || lease.harness === "claude") {
      rejectWebSocketUpgrade(socket, 401, "invalid_gateway_token");
      return;
    }
    context.conversationId = lease.conversationId;
    context.leaseTurnCorrelation = lease.turnCorrelation;
    applyTurnCorrelation(context, lease.turnCorrelation.current);
    context.memoryOperation = memoryOperationFromHeaders(request.headers);

    if (
      !modelGatewaySupportsWebSockets(lease.protocolMode) ||
      lease.privacyMasking ||
      observesHarness(lease)
    ) {
      rejectWebSocketUpgrade(socket, 426, "websocket_transport_unavailable");
      return;
    }

    const session: ModelGatewayWebSocketSession = {
      token,
      rawSocket: socket,
      downstream: null,
      upstream: null,
      closed: false,
      pendingRequest: null,
      interruptibleResponseId: null,
      toolContextsByResponseId: new Map(),
      downstreamQueuedBytes: 0,
      upstreamQueuedBytes: 0,
      downstreamQueuedMessages: 0,
      upstreamQueuedMessages: 0,
    };
    this.webSocketSessions.add(session);
    const handshakeAbort = new AbortController();
    const abortHandshake = () => handshakeAbort.abort();
    socket.once("close", abortHandshake);
    socket.once("error", abortHandshake);

    let connection: UpstreamWebSocketConnection;
    try {
      if (await this.requiresGuardedHttp(lease, handshakeAbort.signal)) {
        this.webSocketSessions.delete(session);
        rejectWebSocketUpgrade(socket, 426, "websocket_transport_unavailable");
        return;
      }
      connection = await this.connectUpstreamWebSocket(
        lease,
        request,
        context,
        AbortSignal.any([
          handshakeAbort.signal,
          AbortSignal.timeout(Math.min(
            this.options.upstreamHeaderTimeoutMs ?? DEFAULT_UPSTREAM_HEADER_TIMEOUT_MS,
            DEFAULT_UPSTREAM_WEBSOCKET_HANDSHAKE_TIMEOUT_MS,
          )),
        ]),
      );
    } catch (error) {
      this.webSocketSessions.delete(session);
      if (socket.destroyed || handshakeAbort.signal.aborted) return;
      const handshakeError =
        error instanceof UpstreamWebSocketHandshakeError ? error : null;
      const downstreamStatus = websocketHandshakeStatusForClient(
        handshakeError?.statusCode ?? null,
      );
      this.options.logger.warn(
        {
          ...requestLogFields(context),
          providerRevision: lease.revision,
          protocolMode: lease.protocolMode,
          upstreamStatus: handshakeError?.statusCode ?? undefined,
          errorClass:
            handshakeError?.errorClass ??
            (error instanceof Error ? error.name : "unknown"),
          fallbackToHttp: downstreamStatus === 426,
        },
        "model provider websocket handshake failed",
      );
      rejectWebSocketUpgrade(
        socket,
        downstreamStatus,
        downstreamStatus === 426
          ? "websocket_transport_unavailable"
          : modelGatewayFailureCode(handshakeError?.statusCode ?? 502),
      );
      return;
    } finally {
      socket.off("close", abortHandshake);
      socket.off("error", abortHandshake);
    }

    session.upstream = connection.socket;
    if (
      session.closed ||
      socket.destroyed ||
      connection.socket.readyState !== WebSocket.OPEN
    ) {
      this.terminateWebSocketSession(session);
      return;
    }

    this.webSocketResponseHeaders.set(request, connection.responseHeaders);
    let downstreamAccepted = false;
    try {
      this.webSocketServer.handleUpgrade(
        request,
        socket,
        head,
        (downstream) => {
          downstreamAccepted = true;
          this.webSocketResponseHeaders.delete(request);
          if (
            session.closed ||
            connection.socket.readyState !== WebSocket.OPEN
          ) {
            downstream.terminate();
            this.terminateWebSocketSession(session);
            return;
          }
          session.downstream = downstream;
          this.bridgeWebSocketSession(session, lease, context, connection);
        },
      );
      // ws rejects malformed Upgrade requests synchronously without invoking
      // the callback or throwing. The upstream socket was opened first so its
      // response headers can be forwarded; explicitly release it in that path.
      if (!downstreamAccepted) {
        this.webSocketResponseHeaders.delete(request);
        session.closed = true;
        this.webSocketSessions.delete(session);
        terminateWebSocket(connection.socket);
      }
    } catch (error) {
      this.webSocketResponseHeaders.delete(request);
      this.terminateWebSocketSession(session);
      throw error;
    }
  }

  private connectUpstreamWebSocket(
    lease: StoredLease,
    request: IncomingMessage,
    context: ModelGatewayRequestContext,
    signal: AbortSignal,
    alternateUrl?: URL,
  ): Promise<UpstreamWebSocketConnection> {
    const url = alternateUrl ?? endpointWebSocketUrl(lease.upstreamBaseUrl, "responses");
    const headers: Record<string, string> = {
      authorization: `Bearer ${lease.apiKey}`,
      "openai-beta":
        singleHeaderValue(request.headers["openai-beta"]) ??
        RESPONSES_WEBSOCKET_BETA,
      "user-agent": "LinkSense-Model-Gateway/1.0",
      "x-linksense-request-id": context.requestId,
    };
    for (const name of [
      "session-id",
      "thread-id",
      "x-client-request-id",
    ] as const) {
      const value = singleHeaderValue(request.headers[name]);
      if (value) headers[name] = value;
    }
    const clientOptions: WebSocketClientOptions = {
      followRedirects: false,
      handshakeTimeout: Math.min(
        this.options.upstreamHeaderTimeoutMs ??
          DEFAULT_UPSTREAM_HEADER_TIMEOUT_MS,
        DEFAULT_UPSTREAM_WEBSOCKET_HANDSHAKE_TIMEOUT_MS,
      ),
      headers,
      agent: this.webSocketProxyAgent,
      maxPayload: this.options.requestBodyLimit ?? DEFAULT_REQUEST_BODY_LIMIT,
      perMessageDeflate: false,
    };

    return new Promise<UpstreamWebSocketConnection>((resolve, reject) => {
      const upstream = new WebSocket(url, clientOptions);
      let responseHeaders = new Map<string, string>();
      let settled = false;
      const bufferedEvents: BufferedUpstreamWebSocketEvent[] = [];
      let bufferedMessageBytes = 0;
      let bufferedMessageCount = 0;
      let bufferingReleased = false;
      const onBufferedMessage = (data: RawData, isBinary: boolean) => {
        const messageBytes = rawWebSocketDataByteLength(data);
        bufferedMessageBytes += messageBytes;
        bufferedMessageCount += 1;
        if (
          bufferedMessageBytes > this.webSocketQueueLimit ||
          bufferedMessageCount > this.webSocketQueueMessageLimit
        ) {
          if (
            !bufferedEvents.some((event) => event.type === "queue_overflow")
          ) {
            bufferedEvents.push({ type: "queue_overflow" });
          }
          upstream.terminate();
          return;
        }
        bufferedEvents.push({ type: "message", data, isBinary });
      };
      const onBufferedError = (error: Error) => {
        bufferedEvents.push({ type: "error", error });
      };
      const onBufferedClose = (code: number) => {
        bufferedEvents.push({ type: "close", code });
      };
      const releaseBufferedEvents = () => {
        if (!bufferingReleased) {
          bufferingReleased = true;
          upstream.off("message", onBufferedMessage);
          upstream.off("error", onBufferedError);
          upstream.off("close", onBufferedClose);
        }
        return bufferedEvents.splice(0);
      };
      const removeHandshakeListeners = () => {
        signal.removeEventListener("abort", onAbort);
        upstream.off("open", onOpen);
        upstream.off("upgrade", onUpgrade);
        upstream.off("unexpected-response", onUnexpectedResponse);
        upstream.off("error", onError);
      };
      const fail = (error: UpstreamWebSocketHandshakeError) => {
        if (settled) return;
        settled = true;
        removeHandshakeListeners();
        upstream.on("error", () => undefined);
        if (
          upstream.readyState === WebSocket.CONNECTING ||
          upstream.readyState === WebSocket.OPEN
        ) {
          upstream.terminate();
        }
        reject(error);
      };
      const onAbort = () => {
        fail(new UpstreamWebSocketHandshakeError(null, "AbortError"));
      };
      const onUpgrade = (response: IncomingMessage) => {
        const safeHeaders = new Map<string, string>();
        for (const name of SAFE_WEBSOCKET_RESPONSE_HEADERS) {
          const value = singleHeaderValue(response.headers[name]);
          if (value) safeHeaders.set(name, value);
        }
        responseHeaders = safeHeaders;
      };
      const onUnexpectedResponse = (
        _webSocket: WebSocket,
        response: IncomingMessage,
      ) => {
        response.resume();
        fail(
          new UpstreamWebSocketHandshakeError(
            response.statusCode ?? null,
            "UnexpectedResponse",
          ),
        );
      };
      const onError = (error: Error) => {
        fail(
          new UpstreamWebSocketHandshakeError(
            null,
            error.name || "WebSocketError",
          ),
        );
      };
      const onOpen = () => {
        if (settled) return;
        settled = true;
        // The provider can deliver a frame in the same network read as its 101
        // response. Buffer transition events before dropping the handshake
        // listeners so no message is lost and no unhandled error can escape.
        upstream.on("message", onBufferedMessage);
        upstream.on("error", onBufferedError);
        upstream.on("close", onBufferedClose);
        removeHandshakeListeners();
        resolve({ socket: upstream, responseHeaders, releaseBufferedEvents });
      };

      signal.addEventListener("abort", onAbort, { once: true });
      upstream.once("upgrade", onUpgrade);
      upstream.once("unexpected-response", onUnexpectedResponse);
      upstream.once("error", onError);
      upstream.once("open", onOpen);
      if (signal.aborted) onAbort();
    }).catch((error: unknown) => {
      if (!alternateUrl && !signal.aborted && error instanceof UpstreamWebSocketHandshakeError && isModelProviderEndpointMissing(error.statusCode)) {
        const alternate = modelProviderFallbackUrl(lease.upstreamBaseUrl, endpointUrl(lease.upstreamBaseUrl, "responses"));
        if (alternate) {
          alternate.protocol = url.protocol;
          return this.connectUpstreamWebSocket(lease, request, context, signal, alternate);
        }
      }
      throw error;
    });
  }

  private bridgeWebSocketSession(
    session: ModelGatewayWebSocketSession,
    lease: StoredLease,
    connectionContext: ModelGatewayRequestContext,
    connection: UpstreamWebSocketConnection,
  ): void {
    const downstream = session.downstream;
    const upstream = session.upstream;
    if (!downstream || !upstream) {
      this.terminateWebSocketSession(session);
      return;
    }
    let downstreamChain = Promise.resolve();
    let upstreamChain = Promise.resolve();
    const closeDownstreamAfterUpstreamDrain = (code: number) => {
      void upstreamChain.then(() => {
        if (!session.closed) {
          this.closeWebSocketSessionFromPeer(session, downstream, code);
        }
      });
    };
    const enqueueMessage = (
      direction: "downstream" | "upstream",
      data: RawData,
      isBinary: boolean,
    ) => {
      const messageBytes = rawWebSocketDataByteLength(data);
      const target = direction === "downstream" ? upstream : downstream;
      if (
        !this.reserveWebSocketQueue(
          session,
          lease,
          connectionContext,
          direction,
          messageBytes,
          target,
        )
      ) {
        return;
      }
      if (direction === "downstream") {
        downstreamChain = downstreamChain
          .then(async () => {
            if (session.closed) return;
            await this.forwardDownstreamWebSocketMessage(
              session,
              lease,
              data,
              isBinary,
            );
          })
          .catch((error: unknown) => {
            this.logWebSocketBridgeFailure(
              connectionContext,
              lease,
              "downstream_message",
              error,
            );
            this.terminateWebSocketSession(session);
          })
          .finally(() => {
            this.releaseWebSocketQueue(session, direction, messageBytes);
          });
        return;
      }
      upstreamChain = upstreamChain
        .then(async () => {
          if (session.closed) return;
          await this.forwardUpstreamWebSocketMessage(
            session,
            lease,
            data,
            isBinary,
          );
        })
        .catch((error: unknown) => {
          this.logWebSocketBridgeFailure(
            connectionContext,
            lease,
            "upstream_message",
            error,
          );
          this.terminateWebSocketSession(session);
        })
        .finally(() => {
          this.releaseWebSocketQueue(session, direction, messageBytes);
        });
    };

    downstream.on("message", (data, isBinary) => {
      enqueueMessage("downstream", data, isBinary);
    });
    upstream.on("message", (data, isBinary) => {
      enqueueMessage("upstream", data, isBinary);
    });
    downstream.on("close", (code) => {
      this.closeWebSocketSessionFromPeer(session, upstream, code);
    });
    upstream.on("close", (code) => {
      closeDownstreamAfterUpstreamDrain(code);
    });
    downstream.on("error", (error) => {
      this.logWebSocketBridgeFailure(
        connectionContext,
        lease,
        "downstream_socket",
        error,
      );
      this.terminateWebSocketSession(session);
    });
    upstream.on("error", (error) => {
      this.logWebSocketBridgeFailure(
        connectionContext,
        lease,
        "upstream_socket",
        error,
      );
      this.terminateWebSocketSession(session);
    });

    for (const event of connection.releaseBufferedEvents()) {
      if (session.closed) break;
      if (event.type === "message") {
        enqueueMessage("upstream", event.data, event.isBinary);
      } else if (event.type === "close") {
        closeDownstreamAfterUpstreamDrain(event.code);
        break;
      } else {
        const error =
          event.type === "error"
            ? event.error
            : new WebSocketBackpressureError();
        this.logWebSocketBridgeFailure(
          connectionContext,
          lease,
          "upstream_transition",
          error,
        );
        this.terminateWebSocketSession(session);
      }
    }
  }

  private reserveWebSocketQueue(
    session: ModelGatewayWebSocketSession,
    lease: StoredLease,
    connectionContext: ModelGatewayRequestContext,
    direction: "downstream" | "upstream",
    messageBytes: number,
    target: WebSocket,
  ): boolean {
    if (session.closed) return false;
    const queuedBytes =
      direction === "downstream"
        ? session.downstreamQueuedBytes
        : session.upstreamQueuedBytes;
    const queuedMessages =
      direction === "downstream"
        ? session.downstreamQueuedMessages
        : session.upstreamQueuedMessages;
    const nextQueuedBytes = queuedBytes + messageBytes;
    const nextQueuedMessages = queuedMessages + 1;
    const bufferedBytes = target.bufferedAmount;
    if (
      messageBytes > this.webSocketQueueLimit ||
      nextQueuedBytes + bufferedBytes > this.webSocketQueueLimit ||
      nextQueuedMessages > this.webSocketQueueMessageLimit
    ) {
      this.options.logger.warn(
        {
          ...requestLogFields(connectionContext),
          providerRevision: lease.revision,
          protocolMode: lease.protocolMode,
          direction,
          messageBytes,
          queuedBytes,
          queuedMessages,
          bufferedBytes,
          queueLimit: this.webSocketQueueLimit,
          messageLimit: this.webSocketQueueMessageLimit,
        },
        "model gateway websocket queue limit exceeded",
      );
      this.terminateWebSocketSession(session);
      return false;
    }
    if (direction === "downstream") {
      session.downstreamQueuedBytes = nextQueuedBytes;
      session.downstreamQueuedMessages = nextQueuedMessages;
    } else {
      session.upstreamQueuedBytes = nextQueuedBytes;
      session.upstreamQueuedMessages = nextQueuedMessages;
    }
    return true;
  }

  private releaseWebSocketQueue(
    session: ModelGatewayWebSocketSession,
    direction: "downstream" | "upstream",
    messageBytes: number,
  ): void {
    if (direction === "downstream") {
      session.downstreamQueuedBytes = Math.max(
        0,
        session.downstreamQueuedBytes - messageBytes,
      );
      session.downstreamQueuedMessages = Math.max(
        0,
        session.downstreamQueuedMessages - 1,
      );
    } else {
      session.upstreamQueuedBytes = Math.max(
        0,
        session.upstreamQueuedBytes - messageBytes,
      );
      session.upstreamQueuedMessages = Math.max(
        0,
        session.upstreamQueuedMessages - 1,
      );
    }
  }

  private async forwardDownstreamWebSocketMessage(
    session: ModelGatewayWebSocketSession,
    lease: StoredLease,
    data: RawData,
    isBinary: boolean,
  ): Promise<void> {
    if (isBinary) throw new Error("binary websocket frames are unsupported");
    const downstream = requiredOpenWebSocket(session.downstream);
    let source: JsonObject;
    try {
      source = normalizeResponsesRequest(parseJsonObject(data.toString()));
    } catch {
      await sendWebSocketError(
        downstream,
        400,
        "invalid_json",
        "The WebSocket event is invalid.",
        this.webSocketQueueLimit,
      );
      return;
    }
    if (source.type === "response.interrupt") {
      const interrupt = responseInterruptSchema.safeParse(source);
      if (!interrupt.success || interrupt.data.response_id !== session.interruptibleResponseId) {
        await sendWebSocketError(
          downstream, 400, "invalid_websocket_event", "Invalid response interruption.",
          this.webSocketQueueLimit,
        );
        return;
      }
      // Native cancellation may wait for the provider's acknowledgment even
      // when response.completed crossed the interrupt in flight.
      session.interruptibleResponseId = null;
      await sendWebSocketJson(requiredOpenWebSocket(session.upstream), interrupt.data, this.webSocketQueueLimit);
      return;
    }
    if (session.pendingRequest) {
      await sendWebSocketError(
        downstream,
        409,
        "websocket_request_in_progress",
        "A response is already in progress on this connection.",
        this.webSocketQueueLimit,
      );
      return;
    }
    if (source.type !== "response.create") {
      await sendWebSocketError(
        downstream,
        400,
        "invalid_websocket_event",
        "Unsupported Responses WebSocket event.",
        this.webSocketQueueLimit,
      );
      return;
    }
    const operation = memoryOperationFromClientMetadata(source.client_metadata);
    const requestedModel = stringValue(source.model);
    const authorizedLease = requestedModel
      ? authorizeModelRequest(
          lease,
          requestedModel,
          modelTransitionCompactionFromClientMetadata(source.client_metadata),
          operation,
        )
      : null;
    if (!authorizedLease) {
      await sendWebSocketError(
        downstream,
        403,
        "model_not_authorized",
        "The model is not authorized.",
        this.webSocketQueueLimit,
      );
      return;
    }
    if (authorizedLease !== lease) {
      await sendWebSocketError(
        downstream,
        403,
        "model_transition_requires_http",
        "Model transition compaction requires HTTP transport.",
        this.webSocketQueueLimit,
      );
      return;
    }
    const context = createRequestContext();
    context.conversationId = lease.conversationId;
    context.modelInfo = modelLogFields(authorizedLease);
    context.leaseTurnCorrelation = lease.turnCorrelation;
    applyTurnCorrelation(context, lease.turnCorrelation.current);
    // Codex reuses a Responses WebSocket across turns. Handshake headers only
    // describe the request that opened the connection, while client_metadata
    // is rebuilt for every response.create. Never carry a handshake memory
    // marker into later ordinary requests on the same socket.
    context.memoryOperation = memoryOperationFromClientMetadata(
      source.client_metadata,
    );
    source = extractionRequestBody(source, authorizedLease, operation);
    restrictHarnessTools(source, authorizedLease, this.options.edition);
    if (authorizedLease.toolPolicy === "none") {
      source.tools = [];
      source.tool_choice = "none";
      delete source.parallel_tool_calls;
    }
    const preparationAbort = new AbortController();
    const abortPreparation = () => preparationAbort.abort();
    downstream.once("close", abortPreparation);
    try {
      if (await this.requiresGuardedHttp(lease, preparationAbort.signal)) {
        // Reused connections from before protection was enabled must close
        // before any new model request reaches the external provider.
        downstream.close(1012, "HTTP transport required");
        return;
      }
      await this.prepareRequestImages(
        source,
        preparationAbort.signal,
        authorizedLease,
        context,
      );
    } catch (error) {
      if (!(error instanceof GatewayHttpError)) throw error;
      this.logPreparationFailure(context, error.code);
      await sendWebSocketError(
        downstream, error.statusCode, error.code, publicErrorMessage(error.code),
        this.webSocketQueueLimit,
      );
      return;
    } finally {
      downstream.off("close", abortPreparation);
    }
    if (session.closed) return;
    let body = source;
    let compatibilityContext: ToolCompatibilityContext | null = null;
    if (lease.protocolMode === "responses_tool_compat") {
      const previousResponseId = stringValue(source.previous_response_id);
      const previousContext = previousResponseId && !Object.hasOwn(source, "tools")
        ? session.toolContextsByResponseId.get(previousResponseId)
        : undefined;
      const translated = translateResponsesRequest(source, previousContext);
      body = translated.body;
      compatibilityContext = translated.context;
      if (!Object.hasOwn(source, "tools") && Array.isArray(body.tools) && body.tools.length === 0) {
        delete body.tools;
      }
    }
    if (Buffer.byteLength(JSON.stringify(body)) > (this.options.requestBodyLimit ?? DEFAULT_REQUEST_BODY_LIMIT)) {
      this.logPreparationFailure(context, "request_body_too_large");
      await sendWebSocketError(
        downstream, 413, "request_body_too_large", publicErrorMessage("request_body_too_large"),
        this.webSocketQueueLimit,
      );
      return;
    }
    session.interruptibleResponseId = null;
    session.pendingRequest = {
      body: source,
      compatibilityContext,
      context,
      model: authorizedLease.model,
    };
    context.upstreamStreaming = true;
    context.latency = this.createUpstreamLatency(context, "websocket", true);
    try {
      await sendWebSocketJson(
        requiredOpenWebSocket(session.upstream),
        body,
        this.webSocketQueueLimit,
      );
    } catch (error) {
      session.pendingRequest = null;
      throw error;
    }
  }

  private async forwardUpstreamWebSocketMessage(
    session: ModelGatewayWebSocketSession,
    lease: StoredLease,
    data: RawData,
    isBinary: boolean,
  ): Promise<void> {
    if (isBinary) throw new Error("model provider returned a binary frame");
    const source = parseJsonObject(data.toString());
    const pending = session.pendingRequest;
    if (pending && source.type === "response.created" && isRecord(source.response)) {
      session.interruptibleResponseId = stringValue(source.response.id);
    }
    pending?.context.latency?.event(source);
    const rewritten = pending?.compatibilityContext
      ? rewriteResponsesPayload(source, pending.compatibilityContext)
      : source;
    const terminal = isTerminalWebSocketEvent(source);
    if (terminal) pending?.context.latency?.mark("upstream_end");
    if (source.type === "response.completed" && isRecord(source.response) &&
      typeof source.response.id === "string" && pending?.compatibilityContext) {
      // A native generate:false warmup can be the parent of later incremental
      // requests. Keep its aliases within this connection, bounded by history.
      session.toolContextsByResponseId.set(source.response.id, pending.compatibilityContext);
      while (session.toolContextsByResponseId.size > 32) {
        const oldestId = session.toolContextsByResponseId.keys().next().value;
        if (oldestId === undefined) break;
        session.toolContextsByResponseId.delete(oldestId);
      }
    }
    if (terminal) session.pendingRequest = null;
    if (rewritten !== null) {
      await sendWebSocketJson(
        requiredOpenWebSocket(session.downstream),
        rewritten,
        this.webSocketQueueLimit,
      );
    }
    const completed = isRecord(rewritten)
      ? completedResponseFromEvent(rewritten)
      : null;
    if (
      completed &&
      pending?.context.memoryOperation &&
      pending.body.generate !== false
    ) {
      await this.captureMemoryUsage(
        lease,
        pending.context.memoryOperation,
        pending.body,
        completed,
        pending.context,
      );
    }
  }

  private closeWebSocketSessionFromPeer(
    session: ModelGatewayWebSocketSession,
    peer: WebSocket,
    closeCode: number,
  ): void {
    if (session.closed) return;
    session.closed = true;
    this.webSocketSessions.delete(session);
    if (peer.readyState === WebSocket.CONNECTING) {
      peer.terminate();
      return;
    }
    if (
      peer.readyState === WebSocket.OPEN ||
      peer.readyState === WebSocket.CLOSING
    ) {
      if (peer.readyState === WebSocket.OPEN) {
        peer.close(safeWebSocketCloseCode(closeCode));
      }
      const forceTimer = setTimeout(
        () => terminateWebSocket(peer),
        this.options.closeGraceMs ?? DEFAULT_CLOSE_GRACE_MS,
      );
      forceTimer.unref();
      peer.once("close", () => clearTimeout(forceTimer));
    }
  }

  private terminateWebSocketSession(
    session: ModelGatewayWebSocketSession,
  ): void {
    if (session.closed) return;
    session.closed = true;
    this.webSocketSessions.delete(session);
    if (!session.rawSocket.destroyed) session.rawSocket.destroy();
    terminateWebSocket(session.downstream);
    terminateWebSocket(session.upstream);
  }

  private terminateWebSocketSessionsForToken(token: string): void {
    for (const session of [...this.webSocketSessions]) {
      if (session.token === token) this.terminateWebSocketSession(session);
    }
  }

  private terminateAllWebSocketSessions(): void {
    for (const session of [...this.webSocketSessions]) {
      this.terminateWebSocketSession(session);
    }
  }

  private logWebSocketBridgeFailure(
    context: ModelGatewayRequestContext,
    lease: StoredLease,
    stage: string,
    error: unknown,
  ): void {
    this.options.logger.warn(
      {
        ...requestLogFields(context),
        providerRevision: lease.revision,
        protocolMode: lease.protocolMode,
        model: lease.model,
        stage,
        errorClass: error instanceof Error ? error.name : "unknown",
      },
      "model gateway websocket bridge failed",
    );
  }

  private async handleRequest(
    request: IncomingMessage,
    response: ServerResponse,
    context: ModelGatewayRequestContext,
  ): Promise<void> {
    if (this.closing) {
      throw new GatewayHttpError(503, "gateway_unavailable");
    }
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    const countOnly = requestUrl.pathname === "/v1/messages/count_tokens";
    const claude = countOnly || requestUrl.pathname === "/v1/messages";
    const aiSdkLanguageModel = AI_SDK_LANGUAGE_MODEL_PATHS.has(requestUrl.pathname);
    context.claudeMessages = claude;
    if (claude) response.setHeader("request-id", context.requestId);
    if (
      request.method !== "POST" ||
      (!claude && !aiSdkLanguageModel && !RESPONSE_PATHS.has(requestUrl.pathname)) ||
      (requestUrl.search !== "" && !(claude && requestUrl.search === "?beta=true"))
    ) {
      throw new GatewayHttpError(404, "not_found");
    }
    if (!request.headers["content-type"]?.startsWith("application/json")) {
      throw new GatewayHttpError(415, "unsupported_media_type");
    }
    const token = bearerToken(request.headers.authorization);
    const lease = token ? this.leases.get(token) : undefined;
    if (!token || !lease || claude !== (lease.harness === "claude") ||
        (claude && (!lease.onHarnessUsage || !lease.toolPolicy))) {
      this.options.logger.warn(
        {
          path: requestUrl.pathname,
          hasAuthorization: Boolean(token),
          tokenLength: token?.length ?? 0,
          leaseCount: this.leases.size,
          claude,
          ...(lease ? { leaseHarness: lease.harness } : {}),
        },
        "model gateway credentials rejected",
      );
      throw new GatewayHttpError(401, "invalid_gateway_token");
    }
    context.conversationId = lease.conversationId;
    context.leaseTurnCorrelation = lease.turnCorrelation;
    applyTurnCorrelation(context, lease.turnCorrelation.current);
    context.memoryOperation = observesHarness(lease) ? null : memoryOperationFromHeaders(request.headers);
    context.modelInfo = modelLogFields(lease);

    const upstreamAbort = createRequestAbort(context);
    const abortOnRequest = () => {
      upstreamAbort.abort("client_request_aborted");
    };
    const abortOnResponse = () => {
      if (!response.writableFinished) {
        upstreamAbort.abort("client_response_closed");
      }
    };
    request.once("aborted", abortOnRequest);
    response.once("close", abortOnResponse);
    const abortOnRelease = () => upstreamAbort.abort("lease_released");
    lease.claudeLifetime?.signal.addEventListener("abort", abortOnRelease);
    let maskingHits: MaskRequestHit[] = [];
    let protectedModel: string | undefined;
    try {
      const raw = await readJsonRequest(request, this.incomingRequestBodyLimit);
      upstreamAbort.controller.signal.throwIfAborted();
      const requestedModel = aiSdkLanguageModel
        ? singleHeaderValue(request.headers["ai-language-model-id"])
        : stringValue(raw.model);
      if (aiSdkLanguageModel && requestedModel === null) {
        throw new GatewayHttpError(400, "model_provider_invalid_request");
      }
      let authorizedLease = requestedModel
        ? authorizeModelRequest(
            lease,
            requestedModel,
            claude || aiSdkLanguageModel
              ? null
              : modelTransitionCompactionFromHttpRequest(request.headers, raw),
            context.memoryOperation,
          )
        : null;
      if (!authorizedLease) {
        this.options.logger.warn(
          {
            requestedModel,
            leaseModel: lease.model,
            claude,
            aiSdkLanguageModel,
          },
          "model gateway model not authorized",
        );
        throw new GatewayHttpError(403, "model_not_authorized");
      }
      if (aiSdkLanguageModel) {
        if (requestedModel === null) {
          throw new GatewayHttpError(400, "model_provider_invalid_request");
        }
        await this.forwardAiSdkLanguageModel(
          raw,
          response,
          upstreamAbort,
          context,
          requestedModel,
          token,
        );
        return;
      }
      let body = claude
        ? claudeMessagesRequest(raw, countOnly, lease.toolPolicy === "harness-plan", lease.reasoningEffort)
        : extractionRequestBody(normalizeResponsesRequest(raw), authorizedLease, context.memoryOperation);
      if (!body) {
        if (claude) {
          const diagnostics = claudeRequestDiagnostics(raw);
          if (diagnostics.invalidImage) throw new ModelRequestImageError();
          this.options.logger.warn(
            { requestedModel: lease.model, ...diagnostics },
            "claude messages request rejected",
          );
        }
        throw new GatewayHttpError(400, "model_provider_invalid_request");
      }
      restrictHarnessTools(body, authorizedLease, this.options.edition);
      if (authorizedLease.toolPolicy === "none") {
        if (authorizedLease.onHarnessUsage && Array.isArray(body.input) &&
          body.input.some(item => !isRecord(item) ||
            (item.type !== undefined && item.type !== "message" && item.type !== "reasoning") ||
            item.role === "tool")) {
          throw new GatewayHttpError(400, "text_harness_tool_input_not_allowed");
        }
        body.tools = [];
        body.tool_choice = "none";
        delete body.parallel_tool_calls;
      }
      if (countOnly) {
        // The managed protocols have no Anthropic tokenizer. Estimate locally, never run paid inference.
        if (lease.supportsImageInput === false) omitUnsupportedModelImages(body);
        const estimate = await estimateModelTokens(serializeModelContent(body), authorizedLease, { signal: upstreamAbort.controller.signal });
        context.tokenEstimate = estimate;
        if (estimate.imageCount) this.options.logger.info(requestLogFields(context), "model input tokens counted");
        writeJson(response, 200, { input_tokens: estimate.totalTokens });
        return;
      }
      const masker = this.privacyMaskers.get(token) ?? null;
      const policy = lease.privacyMasking;
      if (policy && !("pinned" in policy)) {
        protectedModel = authorizedLease.model;
        if (!masker && usesRuleEngine(policy.organization.mode)) {
          throw new GatewayHttpError(503, "privacy_masking_unavailable");
        }
      }
      if (masker) {
        const began = performance.now();
        try {
          maskingHits = maskResponsesRequest(body, masker);
          if (maskingHits.some((hit) => hit.action === "block")) {
            throw new GatewayHttpError(422, "privacy_masking_blocked");
          }
          context.masking = maskingLogFields(
            maskingHits,
            performance.now() - began,
          );
        } catch (error) {
          if (error instanceof GatewayHttpError) throw error;
          this.options.logger.warn(
            {
              ...requestLogFields(context),
              errorClass:
                error instanceof Error ? error.name : "unknown",
            },
            "privacy masking failed",
          );
          throw new GatewayHttpError(503, "privacy_masking_unavailable");
        }
      }
      if (policy) {
        try {
          if (!this.options.sensitiveDataRelay) throw new SensitiveDataRequestBlocked();
          const auxiliary = context.memoryOperation !== null || authorizedLease !== lease;
          const routed = await resolveSensitiveDataRequest(
            this.options.sensitiveDataRelay,
            lease.ownerId,
            {
              conversation_id: lease.conversationId,
              execution_model: lease.model,
              turn_id: context.turnId,
            },
            {
              model: authorizedLease.model,
              baseUrl: authorizedLease.upstreamBaseUrl,
              auxiliary,
              policy,
              localOnly: maskingHits.some((hit) => hit.action === "local"),
            },
            body,
            upstreamAbort.controller.signal,
          );
          body = routed.body;
          if (!auxiliary && context.turnId) {
            lease.localInference.current = routed.local ? {
              turnId: context.turnId,
              usage: { model: routed.local.model, pricing: routed.local.pricing },
            } : null;
          }
          if (routed.local) {
            context.localSensitiveDataRoute = true;
            if (protectedModel) protectedModel = routed.local.model;
            authorizedLease = {
              ...authorizedLease,
              model: routed.local.model,
              upstreamBaseUrl: routed.local.baseUrl,
              apiKey: routed.local.apiKey,
              pricing: routed.local.pricing,
              revision: routed.local.revision,
              protocolMode: routed.local.protocolMode,
              supportsImageInput: routed.local.supportsImageInput,
            };
          }
        } catch (error) {
          if (upstreamAbort.controller.signal.aborted) throw error;
          const status = error instanceof SensitiveDataRequestBlocked ? 422 : 503;
          throw new GatewayHttpError(status, "sensitive_data_protection_blocked");
        }
      }
      upstreamAbort.controller.signal.throwIfAborted();
      context.modelInfo = modelLogFields(authorizedLease);
      await this.prepareRequestImages(
        body,
        upstreamAbort.controller.signal,
        authorizedLease,
        context,
      );
      if (masker) {
        if (authorizedLease.protocolMode !== "chat_completions_bridge") {
          body = withPlaceholderNote(body);
        }
      }
      if (observesHarness(authorizedLease) && !context.localSensitiveDataRoute) {
        const fits = await applyOutputBudget(body, authorizedLease, upstreamAbort.controller.signal, context);
        if (!fits) {
          this.options.logger.warn({
            ...requestLogFields(context), rejectionStage: "local_context_budget", failureCode: CONTEXT_LENGTH_EXCEEDED,
          }, "model request exceeds local context budget");
          await authorizedLease.onHarnessFailure?.("model_request_context_exceeded");
          await writeContextLengthExceeded(response, context, body.stream === true, modelGatewayErrorMessages.model_request_context_exceeded);
          return;
        }
        if (context.tokenEstimate?.imageCount) {
          this.options.logger.info({
            ...requestLogFields(context), outputBudget: body.max_output_tokens,
          }, "multimodal model request budgeted");
        }
      }
      if (claude) {
        await this.forwardClaudeMessages(authorizedLease, lease.model, body, response, upstreamAbort, context, masker);
        return;
      }
      if (authorizedLease.protocolMode === "native_responses") {
        await this.forwardNativeResponses(
          authorizedLease,
          body,
          response,
          upstreamAbort,
          context,
          masker,
        );
        return;
      }
      const translated = translateResponsesRequest(body);
      if (authorizedLease.protocolMode === "responses_tool_compat") {
        await this.forwardCompatibleResponses(
          authorizedLease,
          translated.body,
          translated.context,
          response,
          upstreamAbort,
          context,
          body,
          masker,
        );
        return;
      }
      await this.forwardChatCompletions(
        authorizedLease,
        translated.body,
        translated.context,
        response,
        upstreamAbort,
        context,
        body,
        masker,
      );
    } catch (error) {
      // The SDK talks to our own Responses endpoint. Only propagate known
      // gateway codes through the outer V4 transport.
      if (aiSdkLanguageModel && APICallError.isInstance(error) && error.statusCode) {
        const code = readModelGatewayFailure(error.data) ??
          (error.responseBody && readModelGatewayFailure(parseJsonObject(error.responseBody)));
        if (code) throw new GatewayHttpError(error.statusCode, code);
      }
      const failure = error instanceof ModelRequestImageError || error instanceof ModelRequestImageTimeoutError
        ? imageRequestFailure(error) : error;
      if (!countOnly && !aiSdkLanguageModel && failure instanceof GatewayHttpError && lease.onHarnessFailure) {
        const code = readModelGatewayFailure(failure);
        if (code) await lease.onHarnessFailure(code);
      }
      throw failure;
    } finally {
      if (protectedModel) {
        this.reportPrivacyMasking(maskingHits, { ...lease, model: protectedModel }, context);
      }
      lease.claudeLifetime?.signal.removeEventListener("abort", abortOnRelease);
      request.off("aborted", abortOnRequest);
      response.off("close", abortOnResponse);
    }
  }

  private async forwardAiSdkLanguageModel(
    raw: JsonObject,
    response: ServerResponse,
    abort: ModelGatewayRequestAbort,
    context: ModelGatewayRequestContext,
    model: string,
    token: string,
  ): Promise<void> {
    const provider = createOpenAI({
      apiKey: token,
      baseURL: this.baseUrl,
      headers: { "x-linksense-request-id": context.requestId },
    });
    const result = await provider(model).doStream({
      ...(raw as unknown as LanguageModelV4CallOptions),
      includeRawChunks: true,
      abortSignal: abort.controller.signal,
    });
    // The OpenAI provider opens native reasoning blocks but only translates
    // summary deltas. Forward explicit text on that same block, never raw
    // frames, encrypted content or provider-specific fields.
    const reasoningIds = new Map<string, string>();
    beginSseResponse(response);
    try {
      for await (const part of result.stream) {
        if (part.type === "raw") {
          if (reasoningIds.size) {
            const frame = aiSdkReasoningDelta.safeParse(part.rawValue);
            if (frame.success) {
              const id = reasoningIds.get(frame.data.item_id);
              if (id) await writeSseEvent(response, "message", {
                type: "reasoning-delta", id, delta: frame.data.delta,
              });
            }
          }
          continue;
        }
        if (part.type === "reasoning-start" || part.type === "reasoning-end") {
          const itemId = part.providerMetadata?.openai?.itemId;
          if (typeof itemId === "string") {
            if (part.type === "reasoning-start") reasoningIds.set(itemId, part.id);
            else if (reasoningIds.get(itemId) === part.id) reasoningIds.delete(itemId);
          }
        }
        await writeSseEvent(response, "message", part);
      }
    } finally {
      response.end();
    }
  }

  private async forwardClaudeMessages(
    lease: StoredLease,
    clientModel: string,
    body: JsonObject,
    response: ServerResponse,
    abort: ModelGatewayRequestAbort,
    context: ModelGatewayRequestContext,
    masker: PrivacyMasker | null,
  ): Promise<void> {
    // Claude only declares ordinary functions. No Codex custom-tool or namespace rewrites apply.
    const chat = lease.protocolMode === "chat_completions_bridge";
    const streaming = body.stream === true;
    const request = chat ? buildChatCompletionRequest(body, streaming) : body;
    const upstream = await this.callUpstream(
      lease.upstreamBaseUrl, chat ? "chat/completions" : "responses", lease.apiKey,
      chat && masker ? withChatPlaceholderNote(request) : request, abort, context,
    );
    if (await this.handleUnsuccessfulUpstream(upstream, lease, streaming, response, abort, context)) return;
    if (!upstream.body) throw new Error("Model provider returned an empty response");
    const message = new ClaudeMessage(response, context.requestId, clientModel, body);
    const finish = async (payload: unknown, incomplete: boolean) => {
      abort.controller.signal.throwIfAborted();
      if (!isRecord(payload) || !context.harnessTokenUsage) throw new Error("Invalid model response");
      const result = await message.finish(payload, context.harnessTokenUsage, incomplete);
      if (result) writeJson(response, 200, result);
    };
    const timeout = this.options.upstreamIdleTimeoutMs ?? DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS;
    if (streaming) await message.start();
    if (!isEventStream(upstream.headers.get("content-type"))) {
      const payload = await readJsonResponse(upstream, this.options.requestBodyLimit ?? DEFAULT_REQUEST_BODY_LIMIT, timeout, abort);
      if (payload.error || (chat && (!Array.isArray(payload.choices) || !payload.choices.length))) {
        throw new Error("Model provider returned an error");
      }
      const result = chat ? chatCompletionToResponse(payload, lease.model) : payload;
      await this.captureHarnessUsage(lease, body, result, context);
      await finish(masker ? restoreJsonValue(result, masker) : result, false);
      return;
    }
    // The Chat parser closes its reader at [DONE], before it yields the metered
    // terminal. Release the body without cancelling the pending Claude message.
    const stream = withIdleTimeout(upstream.body, timeout, abort, { abortOnCancel: !chat });
    const events = chat ? chatCompletionStreamToResponses(parseSseStream(stream), lease.model) : responsesEvents(stream);
    const restorer = masker ? new PrivacyRestorer(masker) : null;
    for await (const { event, data } of events) {
      await this.captureHarnessEventUsage(lease, body, data, context, event);
      if (event === "error" || event === "response.failed" || data.error) throw new Error("Model stream failed");
      const restored = restorer ? restorer.restoreEvent(event, data) : [{ event, payload: data }];
      for (const { event: name, payload } of restored) {
        if (streaming && (name === "response.reasoning_text.delta" || name === "response.reasoning_summary_text.delta")
          && typeof payload.delta === "string") {
          await message.thinkingDelta(payload.delta);
        }
        if (streaming && name === "response.output_text.delta" && typeof payload.delta === "string") {
          await message.textDelta(payload.delta);
        }
        if (name === "response.completed" || name === "response.incomplete") {
          await finish(payload.response, name === "response.incomplete");
          return;
        }
      }
    }
    throw new Error("Model stream closed before completion");
  }

  private async requiresGuardedHttp(lease: StoredLease, signal: AbortSignal): Promise<boolean> {
    // Active turns carry an authorized policy snapshot. Unbound sockets
    // (prewarm / between turns) have no such fence and must recheck before reuse.
    if (lease.turnCorrelation.current || !this.options.sensitiveDataRelay) return false;
    const result = await this.options.sensitiveDataRelay(lease.ownerId, {
      kind: "transport",
      conversation_id: lease.conversationId,
      execution_model: lease.model,
      turn_id: null,
    }, signal);
    return result.action !== "forward";
  }

  private async forwardNativeResponses(
    lease: StoredLease,
    body: JsonObject,
    response: ServerResponse,
    abort: ModelGatewayRequestAbort,
    context: ModelGatewayRequestContext,
    masker: PrivacyMasker | null,
  ): Promise<void> {
    const upstream = await this.callUpstream(
      lease.upstreamBaseUrl,
      "responses",
      lease.apiKey,
      body,
      abort,
      context,
    );
    if (
      await this.handleUnsuccessfulUpstream(
        upstream,
        lease,
        body.stream === true,
        response,
        abort,
        context,
      )
    ) {
      return;
    }
    if (masker) {
      await this.forwardRestoredNativeResponses(
        lease,
        body,
        response,
        abort,
        context,
        masker,
        upstream,
      );
      return;
    }
    copySafeUpstreamHeaders(upstream, response);
    if (observesHarness(lease) && body.stream === true && upstream.body &&
        !isEventStream(upstream.headers.get("content-type"))) {
      const payload = await readJsonResponse(
        upstream,
        this.options.requestBodyLimit ?? DEFAULT_REQUEST_BODY_LIMIT,
        this.options.upstreamIdleTimeoutMs ?? DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS,
        abort,
      );
      await this.captureHarnessUsage(lease, body, payload, context);
      await writeCompletedResponseAsSse(response, payload);
      return;
    }
    response.writeHead(upstream.status);
    if (!upstream.body) {
      response.end();
      return;
    }
    const stream = withIdleTimeout(
      upstream.body,
      this.options.upstreamIdleTimeoutMs ?? DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS,
      abort,
    );
    if (observesHarness(lease)) {
      if (isEventStream(upstream.headers.get("content-type"))) {
        for await (const event of parseSseStream(stream)) {
          if (event.data.trim() === "[DONE]") continue;
          const payload = parseJsonObject(event.data);
          await this.captureHarnessEventUsage(lease, body, payload, context, event.event);
          await writeSseEvent(response, event.event ?? stringValue(payload.type) ?? "message", payload);
        }
        response.end();
      } else {
        const payload = await readJsonStream(
          stream, this.options.requestBodyLimit ?? DEFAULT_REQUEST_BODY_LIMIT, abort,
        );
        await this.captureHarnessUsage(lease, body, payload, context);
        response.end(JSON.stringify(payload));
      }
      return;
    }
    if (
      context.memoryOperation &&
      isEventStream(upstream.headers.get("content-type"))
    ) {
      const [forwarded, inspected] = stream.tee();
      const inspection = this.inspectMemoryStream(
        lease,
        context.memoryOperation,
        body,
        inspected,
        context,
      );
      try {
        await pipeBody(forwarded, response);
      } finally {
        await inspection;
      }
      return;
    }
    if (context.memoryOperation) {
      const payload = await readJsonStream(
        stream,
        this.options.requestBodyLimit ?? DEFAULT_REQUEST_BODY_LIMIT,
        abort,
      );
      await this.captureMemoryUsage(
        lease,
        context.memoryOperation,
        body,
        payload,
        context,
      );
      response.end(JSON.stringify(payload));
      return;
    }
    await pipeBody(stream, response);
  }

  private async forwardRestoredNativeResponses(
    lease: StoredLease,
    body: JsonObject,
    response: ServerResponse,
    abort: ModelGatewayRequestAbort,
    context: ModelGatewayRequestContext,
    masker: PrivacyMasker,
    upstream: Response,
  ): Promise<void> {
    copySafeUpstreamHeaders(upstream, response);
    if (!upstream.body) {
      response.writeHead(upstream.status);
      response.end();
      return;
    }
    if (isEventStream(upstream.headers.get("content-type"))) {
      const stream = withIdleTimeout(
        upstream.body,
        this.options.upstreamIdleTimeoutMs ?? DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS,
        abort,
      );
      beginSseResponse(response);
      const restorer = new PrivacyRestorer(masker);
      const writeEvents = async (events: readonly RestoredEvent[]) => {
        for (const event of events) {
          await writeSseEvent(response, event.event, event.payload);
        }
      };
      for await (const event of parseSseStream(stream)) {
        if (event.data.trim() === "[DONE]") continue;
        let payload: JsonObject;
        try {
          payload = parseJsonObject(event.data);
        } catch {
          await writeResponseChunk(
            response,
            `event: ${event.event ?? "message"}\ndata: ${event.data}\n\n`,
          );
          continue;
        }
        const name =
          event.event ?? stringValue(payload.type) ?? "message";
        // Meter before the restorer can release a terminal event downstream.
        if (observesHarness(lease)) {
          await this.captureHarnessEventUsage(lease, body, payload, context, name);
        }
        const outputs = restorer.restoreEvent(name, payload);
        await writeEvents(outputs);
        if (context.memoryOperation) {
          const completed = outputs
            .map((output) => completedResponseFromEvent(output.payload))
            .find((value): value is JsonObject => value !== null);
          if (completed) {
            await this.captureMemoryUsage(
              lease,
              context.memoryOperation,
              body,
              completed,
              context,
            );
            context.memoryOperation = null;
          }
        }
      }
      await writeEvents(restorer.flush());
      response.end();
      return;
    }
    const payload = await readJsonResponse(
      upstream,
      this.options.requestBodyLimit ?? DEFAULT_REQUEST_BODY_LIMIT,
      this.options.upstreamIdleTimeoutMs ?? DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS,
      abort,
    );
    if (observesHarness(lease)) {
      // Meter before the restored reply is written downstream.
      await this.captureHarnessUsage(lease, body, payload, context);
    }
    const restored = restoreJsonValue(payload, masker);
    if (!isRecord(restored)) {
      throw new Error("model provider returned an invalid response");
    }
    if (context.memoryOperation) {
      await this.captureMemoryUsage(
        lease,
        context.memoryOperation,
        body,
        restored,
        context,
      );
      context.memoryOperation = null;
    }
    if (body.stream === true) {
      await writeCompletedResponseAsSse(response, restored);
      return;
    }
    writeJson(response, upstream.status, restored);
  }

  private async forwardCompatibleResponses(
    lease: StoredLease,
    body: JsonObject,
    context: ToolCompatibilityContext,
    response: ServerResponse,
    abort: ModelGatewayRequestAbort,
    requestContext: ModelGatewayRequestContext,
    meteredRequestBody: JsonObject,
    masker: PrivacyMasker | null,
  ): Promise<void> {
    let memoryOperation = requestContext.memoryOperation;
    const upstream = await this.callUpstream(
      lease.upstreamBaseUrl,
      "responses",
      lease.apiKey,
      body,
      abort,
      requestContext,
    );
    if (
      await this.handleUnsuccessfulUpstream(
        upstream,
        lease,
        body.stream === true,
        response,
        abort,
        requestContext,
      )
    ) {
      return;
    }
    const streamRequested = body.stream === true;
    if (
      streamRequested &&
      upstream.body &&
      isEventStream(upstream.headers.get("content-type"))
    ) {
      beginSseResponse(response);
      const stream = withIdleTimeout(
        upstream.body,
        this.options.upstreamIdleTimeoutMs ?? DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS,
        abort,
      );
      const restorer = masker ? new PrivacyRestorer(masker) : null;
      const writeEvents = async (events: readonly RestoredEvent[]) => {
        for (const event of events) {
          const completed = completedResponseFromEvent(event.payload);
          if (completed && memoryOperation) {
            await this.captureMemoryUsage(
              lease,
              memoryOperation,
              meteredRequestBody,
              completed,
              requestContext,
            );
            memoryOperation = null;
          }
          await writeSseEvent(response, event.event, event.payload);
        }
      };
      for await (const event of parseSseStream(stream)) {
        if (event.data.trim() === "[DONE]") continue;
        const payload = parseJsonObject(event.data);
        const rewritten = rewriteResponsesPayload(payload, context);
        if (!isRecord(rewritten)) continue;
        if (observesHarness(lease)) {
          await this.captureHarnessEventUsage(
            lease,
            meteredRequestBody,
            rewritten,
            requestContext,
          );
        }
        const name =
          event.event ?? stringValue(rewritten.type) ?? "message";
        await writeEvents(
          restorer
            ? restorer.restoreEvent(name, rewritten)
            : [{ event: name, payload: rewritten }],
        );
      }
      if (restorer) await writeEvents(restorer.flush());
      response.end();
      return;
    }
    const payload = await readJsonResponse(
      upstream,
      this.options.requestBodyLimit ?? DEFAULT_REQUEST_BODY_LIMIT,
      this.options.upstreamIdleTimeoutMs ?? DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS,
      abort,
    );
    const rewritten = rewriteResponsesPayload(payload, context);
    if (!isRecord(rewritten)) {
      throw new Error("model provider returned an invalid response");
    }
    if (observesHarness(lease)) {
      await this.captureHarnessUsage(
        lease,
        meteredRequestBody,
        rewritten,
        requestContext,
      );
    }
    const restored = masker ? restoreJsonValue(rewritten, masker) : rewritten;
    if (!isRecord(restored)) {
      throw new Error("model provider returned an invalid response");
    }
    if (memoryOperation) {
      await this.captureMemoryUsage(
        lease,
        memoryOperation,
        meteredRequestBody,
        restored,
        requestContext,
      );
    }
    if (streamRequested) {
      await writeCompletedResponseAsSse(response, restored);
      return;
    }
    writeJson(response, 200, restored);
  }

  private async forwardChatCompletions(
    lease: StoredLease,
    body: JsonObject,
    context: ToolCompatibilityContext,
    response: ServerResponse,
    abort: ModelGatewayRequestAbort,
    requestContext: ModelGatewayRequestContext,
    meteredRequestBody: JsonObject,
    masker: PrivacyMasker | null,
  ): Promise<void> {
    const streamRequested = body.stream === true;
    let memoryOperation = requestContext.memoryOperation;
    const chatBody = buildChatCompletionRequest(body, streamRequested);
    const upstream = await this.callUpstream(
      lease.upstreamBaseUrl,
      "chat/completions",
      lease.apiKey,
      masker ? withChatPlaceholderNote(chatBody) : chatBody,
      abort,
      requestContext,
    );
    if (
      await this.handleUnsuccessfulUpstream(
        upstream,
        lease,
        streamRequested,
        response,
        abort,
        requestContext,
      )
    ) {
      return;
    }
    if (
      streamRequested &&
      upstream.body &&
      isEventStream(upstream.headers.get("content-type"))
    ) {
      beginSseResponse(response);
      const timedResponse = new Response(
        withIdleTimeout(
          upstream.body,
          this.options.upstreamIdleTimeoutMs ??
            DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS,
          abort,
        ),
        { headers: upstream.headers, status: upstream.status },
      );
      if (!timedResponse.body) {
        throw new Error("model provider returned an empty stream");
      }
      const restorer = masker ? new PrivacyRestorer(masker) : null;
      const writeEvents = async (events: readonly RestoredEvent[]) => {
        for (const event of events) {
          const terminal =
            (event.payload.type === "response.completed" ||
              event.payload.type === "response.incomplete") &&
            isRecord(event.payload.response)
              ? event.payload.response
              : null;
          if (terminal && memoryOperation) {
            await this.captureMemoryUsage(
              lease,
              memoryOperation,
              meteredRequestBody,
              terminal,
              requestContext,
            );
            memoryOperation = null;
          }
          await writeSseEvent(response, event.event, event.payload);
        }
      };
      for await (const event of chatCompletionStreamToResponses(
        parseSseStream(timedResponse.body),
        lease.model,
      )) {
        const rewritten = rewriteResponsesPayload(event.data, context);
        if (!isRecord(rewritten)) continue;
        if (observesHarness(lease)) {
          await this.captureHarnessEventUsage(
            lease,
            meteredRequestBody,
            rewritten,
            requestContext,
          );
        }
        await writeEvents(
          restorer
            ? restorer.restoreEvent(event.event, rewritten)
            : [{ event: event.event, payload: rewritten }],
        );
      }
      if (restorer) await writeEvents(restorer.flush());
      response.end();
      return;
    }
    const completion = await readJsonResponse(
      upstream,
      this.options.requestBodyLimit ?? DEFAULT_REQUEST_BODY_LIMIT,
      this.options.upstreamIdleTimeoutMs ?? DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS,
      abort,
    );
    const bridged = chatCompletionToResponse(completion, lease.model);
    const rewritten = rewriteResponsesPayload(bridged, context);
    if (!isRecord(rewritten)) {
      throw new Error("model provider returned an invalid response");
    }
    if (observesHarness(lease)) {
      await this.captureHarnessUsage(
        lease,
        meteredRequestBody,
        rewritten,
        requestContext,
      );
    }
    const restored = masker ? restoreJsonValue(rewritten, masker) : rewritten;
    if (!isRecord(restored)) {
      throw new Error("model provider returned an invalid response");
    }
    if (memoryOperation) {
      await this.captureMemoryUsage(
        lease,
        memoryOperation,
        meteredRequestBody,
        restored,
        requestContext,
      );
    }
    if (streamRequested) {
      await writeCompletedResponseAsSse(response, restored);
      return;
    }
    writeJson(response, 200, restored);
  }

  private async callUpstream(
    baseUrl: string,
    endpoint: string,
    apiKey: string,
    body: JsonObject,
    abort: ModelGatewayRequestAbort,
    context: ModelGatewayRequestContext,
  ): Promise<Response> {
    const streaming = body.stream === true;
    const latency = this.createUpstreamLatency(context, "http", streaming);
    context.latency = latency;
    const timer = setTimeout(
      () => abort.abort("upstream_header_timeout"),
      this.options.upstreamHeaderTimeoutMs ??
        DEFAULT_UPSTREAM_HEADER_TIMEOUT_MS,
    );
    timer.unref();
    try {
      const requestInit = {
        method: "POST",
        headers: {
          accept: streaming ? "text/event-stream" : "application/json",
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          "x-linksense-request-id": context.requestId,
          "user-agent": "LinkSense-Model-Gateway/1.0",
        },
        redirect: "manual" as const,
        signal: abort.controller.signal,
      };
      const fetcher: typeof fetch = async (input) => {
        const includeUsage = streaming && endpoint === "chat/completions" &&
          CHAT_STREAM_USAGE_ENDPOINTS.has(String(input));
        const serialized = JSON.stringify(includeUsage
          ? { ...body, stream_options: { include_usage: true } }
          : body);
        if (Buffer.byteLength(serialized) > (this.options.requestBodyLimit ?? DEFAULT_REQUEST_BODY_LIMIT)) {
          throw new GatewayHttpError(413, "request_body_too_large");
        }
        const init = { ...requestInit, body: serialized };
        context.protectionOutcome = "unknown";
        if (this.options.fetch) return this.options.fetch(input, init);
        return await undiciFetch(input instanceof Request ? input.url : input, {
          ...init,
          dispatcher: context.localSensitiveDataRoute ? this.localDispatcher : this.httpProxyDispatcher,
        }) as unknown as Response;
      };
      const transport = createModelProviderFetch(baseUrl, fetcher);
      const upstream = await transport(endpointUrl(baseUrl, endpoint), requestInit);
      context.protectionOutcome = upstream.ok ? "accepted" : "rejected";
      context.upstreamStreaming = isEventStream(upstream.headers.get("content-type"));
      latency.mark("upstream_headers");
      if (!upstream.ok || !upstream.body) return upstream;
      return new Response(latency.stream(upstream.body, isEventStream(upstream.headers.get("content-type"))), {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: upstream.headers,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private async prepareRequestImages(
    body: JsonObject,
    signal: AbortSignal,
    lease: Pick<StoredLease, "ownerId" | "supportsImageInput">,
    context: ModelGatewayRequestContext,
  ): Promise<void> {
    // Never serialize images into text for a text-only model: upstreams count
    // base64 as ordinary tokens, which can consume the whole context window.
    if (lease.supportsImageInput === false) {
      omitUnsupportedModelImages(body);
      return;
    }
    try {
      const prepared = await prepareModelRequestImages(
        body, this.options.requestBodyLimit ?? DEFAULT_REQUEST_BODY_LIMIT, signal, lease.ownerId,
      );
      if (prepared?.timedOutImages) {
        this.options.logger.warn(
          { ...requestLogFields(context), timedOutImages: prepared.timedOutImages },
          "image compression timed out, continuing with validated images",
        );
      }
    } catch (error) {
      if (error instanceof ModelRequestBodyTooLargeError) {
        throw new GatewayHttpError(413, "request_body_too_large");
      }
      if (error instanceof ModelRequestImageError || error instanceof ModelRequestImageTimeoutError) {
        throw imageRequestFailure(error);
      }
      throw error;
    }
  }

  private createUpstreamLatency(
    context: ModelGatewayRequestContext,
    transport: "http" | "websocket",
    streaming: boolean,
  ): UpstreamLatency {
    return new UpstreamLatency(sample => this.options.logger.info({
      ...requestLogFields(context),
      ...sample,
      transport,
      streamRequested: streaming,
      upstreamStreaming: context.upstreamStreaming,
    }, "model upstream latency"));
  }

  private async handleUnsuccessfulUpstream(
    upstream: Response,
    lease: StoredLease,
    streamRequested: boolean,
    response: ServerResponse,
    abort: ModelGatewayRequestAbort,
    context: ModelGatewayRequestContext,
  ): Promise<boolean> {
    if (upstream.ok) return false;
    let payload: JsonObject | null = null;
    if (upstream.body) {
      try {
        payload = await readJsonStream(
          withIdleTimeout(
            upstream.body,
            this.options.upstreamIdleTimeoutMs ??
              DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS,
            abort,
          ),
          UPSTREAM_ERROR_BODY_LIMIT,
          abort,
        );
      } catch {
        payload = null;
      }
    }
    const statusCode =
      upstream.status >= 400 && upstream.status <= 599 ? upstream.status : 502;
    const contextLengthExceeded = isContextLengthExceededError(
      payload,
      upstream.status,
    );
    // Codex distinguishes gateway spend limits by this exact HTTP 429 pair.
    // Omit the provider's message so the native client supplies its own guidance.
    const providerError = payload?.error;
    const gatewaySpendLimit = !lease.onHarnessUsage && statusCode === 429 && isRecord(providerError) &&
      providerError.type === "usage_limit_reached" && providerError.code === "spend_limit_reached"
      ? { type: providerError.type, code: providerError.code }
      : undefined;
    const spendLimitCode = gatewaySpendLimit?.code ??
      (statusCode === 429 ? nativeProviderSpendLimitCode(payload) : undefined);
    const failureCode = contextLengthExceeded
      ? CONTEXT_LENGTH_EXCEEDED
      : spendLimitCode ?? modelGatewayFailureCode(statusCode);
    this.options.logger.warn(
      {
        ...requestLogFields(context),
        providerRevision: lease.revision,
        protocolMode: lease.protocolMode,
        upstreamStatus: upstream.status,
        model: lease.model,
        rejectionStage: "upstream",
        failureCode,
        upstreamRequestId: context.claudeMessages ? undefined :
          upstream.headers.get("x-request-id") ?? upstream.headers.get("request-id"),
        upstreamErrorCode: contextLengthExceeded
          ? CONTEXT_LENGTH_EXCEEDED
          : spendLimitCode,
      },
      "model provider request failed",
    );
    if (contextLengthExceeded) {
      await lease.onHarnessFailure?.(CONTEXT_LENGTH_EXCEEDED);
      await writeContextLengthExceeded(response, context, streamRequested, modelGatewayErrorMessages[CONTEXT_LENGTH_EXCEEDED]);
      return true;
    }
    if (context.claudeMessages) throw new GatewayHttpError(statusCode, failureCode);
    if (gatewaySpendLimit) {
      writeJson(response, statusCode, { error: gatewaySpendLimit });
      return true;
    }
    throw new GatewayHttpError(statusCode, failureCode);
  }

  private async captureHarnessEventUsage(
    lease: StoredLease,
    requestBody: JsonObject,
    payload: JsonObject,
    context: ModelGatewayRequestContext,
    eventType = stringValue(payload.type),
  ): Promise<void> {
    if (!observesHarness(lease)) return;
    if (isRecord(payload.response) && (eventType === "response.completed" || eventType === "response.incomplete" ||
        (eventType === "response.failed" && readProviderTokenUsage(payload.response)))) {
      await this.captureHarnessUsage(lease, requestBody, payload.response, context, eventType);
    }
    if ((eventType === "response.failed" || eventType === "error") && isContextLengthExceededError(payload)) {
      this.options.logger.warn({
        ...requestLogFields(context), failureCode: CONTEXT_LENGTH_EXCEEDED, rejectionStage: "upstream_stream",
      }, "model provider stream exceeded context");
      if (context.claudeMessages) throw new GatewayHttpError(400, CONTEXT_LENGTH_EXCEEDED);
      await lease.onHarnessFailure?.(CONTEXT_LENGTH_EXCEEDED);
      const target = isRecord(payload.response) ? payload.response : payload;
      if (isRecord(target.error)) target.error.message = modelGatewayErrorMessages[CONTEXT_LENGTH_EXCEEDED];
    }
  }

  private async captureHarnessUsage(
    lease: StoredLease,
    requestBody: JsonObject,
    completedResponse: JsonObject,
    context: ModelGatewayRequestContext,
    eventType?: string,
  ): Promise<void> {
    if (!observesHarness(lease) || context.harnessTokenUsage) return;
    const incomplete = eventType === "response.incomplete" || eventType === "response.failed" ||
      completedResponse.status === "incomplete" || completedResponse.status === "failed" ||
      completedResponse.incomplete_details != null;
    const details = completedResponse.incomplete_details;
    const reason = isRecord(details) ? details.reason : undefined;
    // The Chat bridge translates length to max_output_tokens on the Responses
    // wire. Keep the provider's original spelling in the task receipt.
    const nativeReason = lease.protocolMode === "chat_completions_bridge" && reason === "max_output_tokens"
      ? "length" : reason;
    const finish = !incomplete ? "stop" : nativeReason === "content_filter"
      ? "content_filter" : harnessLimitReasonSchema.safeParse(nativeReason).data ?? "incomplete";
    await lease.onHarnessFinish?.(finish);
    if (!lease.onHarnessUsage) return;
    const providerUsage = readProviderTokenUsage(completedResponse);
    const tokenUsage = providerUsage ?? await estimateTokenUsage(requestBody, completedResponse, lease, context.tokenEstimate);
    await lease.onHarnessUsage({
      request_id: context.requestId,
      model: lease.model,
      measurement_method: providerUsage ? "provider" : "estimated",
      token_usage: tokenUsage,
      pricing: lease.pricing,
      observed_at: new Date().toISOString(),
    }, incomplete ? "incomplete" : "completed");
    context.harnessTokenUsage = tokenUsage;
  }

  private async inspectMemoryStream(
    lease: StoredLease,
    operation: MemoryGenerationOperation,
    requestBody: JsonObject,
    stream: ReadableStream<Uint8Array>,
    context: ModelGatewayRequestContext,
  ): Promise<void> {
    try {
      for await (const event of parseSseStream(stream)) {
        if (event.data.trim() === "[DONE]") continue;
        const completed = completedResponseFromEvent(
          parseJsonObject(event.data),
        );
        if (!completed) continue;
        await this.captureMemoryUsage(
          lease,
          operation,
          requestBody,
          completed,
          context,
        );
        return;
      }
    } catch (error) {
      this.options.logger.warn(
        {
          ...requestLogFields(context),
          operation,
          errorClass: error instanceof Error ? error.name : "unknown",
        },
        "failed to inspect memory generation stream usage",
      );
    }
  }

  private async captureMemoryUsage(
    lease: StoredLease,
    operation: MemoryGenerationOperation,
    requestBody: JsonObject,
    completedResponse: JsonObject,
    context: ModelGatewayRequestContext,
  ): Promise<void> {
    if (!this.options.onMemoryUsage) return;
    const providerUsage = readProviderTokenUsage(completedResponse);
    const tokenUsage =
      providerUsage ?? await estimateTokenUsage(requestBody, completedResponse, lease, context.tokenEstimate);
    try {
      await this.options.onMemoryUsage({
        request_id: randomUUID(),
        owner_id: lease.ownerId,
        conversation_id: lease.conversationId,
        operation,
        model: lease.model,
        measurement_method: providerUsage ? "provider" : "estimated",
        token_usage: tokenUsage,
        pricing: lease.pricing,
        observed_at: new Date().toISOString(),
      });
    } catch (error) {
      this.options.logger.error(
        {
          ...requestLogFields(context),
          operation,
          errorClass: error instanceof Error ? error.name : "unknown",
        },
        "failed to persist memory generation usage",
      );
    }
  }

  private logPreparationFailure(context: ModelGatewayRequestContext, code: string): void {
    this.options.logger.warn({
      ...requestLogFields(context), failureCode: code,
      rejectionStage: code === "request_body_too_large" ? "request_size" : "image_processing",
    }, "model request preparation failed");
  }

  private handleRequestFailure(
    response: ServerResponse,
    error: unknown,
    context: ModelGatewayRequestContext,
  ): void {
    const known = error instanceof GatewayHttpError;
    const statusCode = known ? error.statusCode : 502;
    const timedOut =
      context.abortSource === "upstream_header_timeout" ||
      context.abortSource === "upstream_idle_timeout";
    let code = "model_gateway_error";
    if (known) code = error.code;
    else if (timedOut) code = "model_provider_timeout";
    if (code === "request_body_too_large" || code === "model_request_image_invalid" || code === "model_request_image_timeout") {
      this.logPreparationFailure(context, code);
    }
    if (!known) {
      this.options.logger.error(
        {
          ...requestLogFields(context),
          failureCode: code,
          errorClass: error instanceof Error ? error.name : "unknown",
        },
        "model gateway request failed",
      );
    }
    if (context.claudeMessages) {
      const failure = claudeError(statusCode, code, publicErrorMessage(code), context.requestId);
      if (!response.headersSent) writeJson(response, statusCode, failure);
      else if (!response.writableEnded && !response.destroyed) {
        response.end(`event: error\ndata: ${JSON.stringify(failure)}\n\n`);
      }
      return;
    }
    if (response.headersSent) {
      if (
        !response.writableEnded &&
        response.getHeader("content-type") ===
          "text/event-stream; charset=utf-8"
      ) {
        void writeSseEvent(response, "response.failed", {
          type: "response.failed",
          response: {
            status: "failed",
            error: {
              code,
              message: publicErrorMessage(code),
            },
          },
        })
          .catch(() => undefined)
          .finally(() => response.end());
      } else if (!response.writableEnded) {
        response.destroy();
      }
      return;
    }
    writeJson(response, statusCode, {
      error: {
        type: "model_gateway_error",
        code,
        message: publicErrorMessage(code),
      },
    });
  }

  private reportPrivacyMasking(
    hits: readonly MaskRequestHit[],
    lease: Pick<
      ModelGatewayLeaseInput,
      "ownerId" | "conversationId" | "model" | "privacyMasking"
    >,
    context: ModelGatewayRequestContext,
  ): void {
    if (!this.options.onPrivacyMasking) return;
    const kinds: Record<string, number> = {};
    const hintsByShape = new Map<string, PrivacyMaskingHint>();
    let maskedCount = 0;
    for (const hit of hits) {
      if (hit.action === "mask") maskedCount += 1;
      kinds[hit.kind] = Number(kinds[hit.kind] ?? 0) + 1;
      const key = `${hit.kind}\u0000${hit.length}\u0000${hit.location}`;
      const hint = hintsByShape.get(key);
      if (hint) hint.count += 1;
      else {
        hintsByShape.set(key, {
          kind: hit.kind,
          length: hit.length,
          location: hit.location,
          count: 1,
        });
      }
    }
    const policy = lease.privacyMasking;
    if (!policy) return;
    const outcome = context.protectionOutcome ?? "not_sent";
    const action = outcome === "not_sent" ? "blocked" : context.localSensitiveDataRoute ? "local"
      : maskedCount ? "mask" : hits.length ? "warn" : "forward";
    const hints = [...hintsByShape.values()]
      .sort(
        (left, right) =>
          right.count - left.count ||
          left.kind.localeCompare(right.kind) ||
          left.length - right.length ||
          left.location.localeCompare(right.location),
      )
      .slice(0, PRIVACY_MASKING_ACTIVITY_HINT_LIMIT);
    // Hints come from the hits already in memory; the report itself is
    // sent fire-and-forget so a slow API never delays the model request.
    const capture: RunnerPrivacyMaskingCapture = {
      request_id: context.requestId,
      owner_id: lease.ownerId,
      conversation_id: lease.conversationId,
      turn_id: context.turnId,
      model: lease.model,
      kinds,
      masked_count: maskedCount,
      decision: {
        revision: policy.policy_revision, source: "model", action, outcome,
        ...("placeholder_key" in policy && { personal_revision: policy.revision }),
      },
      hints,
      observed_at: new Date(context.startedAt).toISOString(),
    };
    void Promise.resolve()
      .then(() => this.options.onPrivacyMasking?.(capture))
      .catch((error: unknown) => {
        this.options.logger.warn(
          { errorClass: error instanceof Error ? error.name : "unknown", requestId: capture.request_id },
          "privacy masking report failed",
        );
      });
  }
}

export const modelGatewayEnvironmentKey = MODEL_GATEWAY_ENV_KEY;

function createRequestContext(): ModelGatewayRequestContext {
  return {
    requestId: randomUUID(),
    startedAt: Date.now(),
    conversationId: null,
    turnId: null,
    codexTurnId: null,
    leaseTurnCorrelation: null,
    memoryOperation: null,
    abortSource: null,
  };
}

function createRequestAbort(
  context: ModelGatewayRequestContext,
): ModelGatewayRequestAbort {
  const controller = new AbortController();
  return {
    controller,
    abort: (source) => {
      if (controller.signal.aborted) return;
      context.abortSource = source;
      controller.abort();
    },
  };
}

function applyTurnCorrelation(
  context: ModelGatewayRequestContext,
  correlation: Readonly<ModelGatewayTurnCorrelation> | null,
): void {
  if (!correlation) return;
  context.turnId = correlation.turnId;
  context.codexTurnId = correlation.codexTurnId;
}

function modelLogFields(lease: ModelGatewayLeaseInput) {
  return { model: lease.model, harness: lease.harness ?? "codex", contextWindow: lease.modelContextWindow ?? null };
}

function requestLogFields(context: ModelGatewayRequestContext): JsonObject {
  const latestCorrelation = context.leaseTurnCorrelation?.current ?? null;
  const latestMatchesRequest =
    latestCorrelation !== null &&
    (context.turnId === null || latestCorrelation.turnId === context.turnId);
  return {
    ...context.modelInfo,
    ...context.tokenEstimate,
    requestId: context.requestId,
    conversationId: context.conversationId,
    turnId: context.turnId ?? latestCorrelation?.turnId ?? null,
    codexTurnId:
      context.codexTurnId ??
      (latestMatchesRequest ? latestCorrelation.codexTurnId : null),
    memoryOperation: context.memoryOperation,
    abortSource: context.abortSource,
    masking: context.masking ?? null,
    durationMs: Math.max(0, Date.now() - context.startedAt),
  };
}

function maskingLogFields(
  hits: readonly PrivacyMaskHit[],
  tookMs: number,
): NonNullable<ModelGatewayRequestContext["masking"]> {
  const kinds: JsonObject = {};
  const actions: JsonObject = {};
  for (const hit of hits) {
    kinds[hit.kind] = Number(kinds[hit.kind] ?? 0) + 1;
    actions[hit.action] = Number(actions[hit.action] ?? 0) + 1;
  }
  return {
    values: hits.length,
    kinds,
    actions,
    tookMs: Math.max(1, Math.round(tookMs)),
  };
}

function endpointUrl(baseUrl: string, endpoint: string): URL {
  return new URL(`${baseUrl.replace(/\/+$/u, "")}/${endpoint}`);
}

function endpointWebSocketUrl(baseUrl: string, endpoint: string): URL {
  const url = endpointUrl(baseUrl, endpoint);
  if (url.protocol === "http:") url.protocol = "ws:";
  else if (url.protocol === "https:") url.protocol = "wss:";
  else throw new Error("model provider websocket URL is unsupported");
  return url;
}

function proxyUrlForWebSocket(target: string): string {
  const url = new URL(target);
  if (url.protocol === "ws:") url.protocol = "http:";
  else if (url.protocol === "wss:") url.protocol = "https:";
  return getProxyForUrl(url.toString());
}

function bearerToken(value: string | undefined): string | null {
  if (!value?.startsWith("Bearer ")) return null;
  const token = value.slice("Bearer ".length);
  return token === "" || /\s/u.test(token) ? null : token;
}

function isValidWebSocketUpgradeRequest(request: IncomingMessage): boolean {
  if (request.method !== "GET") return false;
  if (request.headers.upgrade?.toLowerCase() !== "websocket") return false;
  const key = singleHeaderValue(request.headers["sec-websocket-key"]);
  const version = singleHeaderValue(request.headers["sec-websocket-version"]);
  if (request.headers["sec-websocket-protocol"] !== undefined) return false;
  if (!key || (version !== "8" && version !== "13")) return false;
  const decoded = Buffer.from(key, "base64");
  return decoded.byteLength === 16 && decoded.toString("base64") === key;
}

function rejectWebSocketUpgrade(
  socket: Duplex,
  statusCode: number,
  code: string,
): void {
  if (socket.destroyed) return;
  const reason =
    statusCode === 400
      ? "Bad Request"
      : statusCode === 401
        ? "Unauthorized"
        : statusCode === 403
          ? "Forbidden"
          : statusCode === 404
            ? "Not Found"
            : statusCode === 426
              ? "Upgrade Required"
              : statusCode === 429
                ? "Too Many Requests"
                : statusCode === 503
                  ? "Service Unavailable"
                  : "Bad Gateway";
  const body = JSON.stringify({
    error: {
      type: "model_gateway_error",
      code,
      message: publicErrorMessage(code),
    },
  });
  const headers = [
    `HTTP/1.1 ${statusCode} ${reason}`,
    "Connection: close",
    "Content-Type: application/json; charset=utf-8",
    `Content-Length: ${Buffer.byteLength(body)}`,
    "Cache-Control: no-store",
    "X-Content-Type-Options: nosniff",
    ...(statusCode === 426 ? ["Upgrade: websocket"] : []),
    "",
    body,
  ].join("\r\n");
  socket.end(headers);
}

function requiredOpenWebSocket(socket: WebSocket | null): WebSocket {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    throw new Error("model gateway websocket is not open");
  }
  return socket;
}

function rawWebSocketDataByteLength(data: RawData): number {
  return Array.isArray(data)
    ? data.reduce((total, chunk) => total + chunk.byteLength, 0)
    : data.byteLength;
}

function sendWebSocketJson(
  socket: WebSocket,
  value: unknown,
  bufferLimit: number,
): Promise<void> {
  const serialized = JSON.stringify(value);
  if (socket.bufferedAmount + Buffer.byteLength(serialized) > bufferLimit) {
    return Promise.reject(new WebSocketBackpressureError());
  }
  return new Promise<void>((resolve, reject) => {
    socket.send(serialized, { binary: false }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function sendWebSocketError(
  socket: WebSocket,
  status: number,
  code: string,
  message: string,
  bufferLimit: number,
): Promise<void> {
  return sendWebSocketJson(
    socket,
    {
      type: "error",
      status,
      error: {
        type: "invalid_request_error",
        code,
        message,
      },
    },
    bufferLimit,
  );
}

function terminateWebSocket(socket: WebSocket | null): void {
  if (!socket || socket.readyState === WebSocket.CLOSED) return;
  socket.terminate();
}

function safeWebSocketCloseCode(code: number): number {
  return code === 1000 || (code >= 3000 && code <= 4999) ? code : 1011;
}

function isTerminalWebSocketEvent(payload: JsonObject): boolean {
  return (
    payload.type === "response.completed" ||
    payload.type === "response.failed" ||
    payload.type === "response.incomplete" ||
    payload.type === "error"
  );
}

function websocketHandshakeStatusForClient(
  upstreamStatus: number | null,
): number {
  if (
    upstreamStatus === null ||
    [404, 405, 426, 501].includes(upstreamStatus) ||
    upstreamStatus >= 500
  ) {
    return 426;
  }
  return upstreamStatus >= 400 && upstreamStatus <= 499 ? upstreamStatus : 426;
}

async function readJsonRequest(
  request: IncomingMessage,
  limit: number,
): Promise<JsonObject> {
  const contentLength = Number(request.headers["content-length"]);
  if (Number.isFinite(contentLength) && contentLength > limit) {
    request.resume();
    throw new GatewayHttpError(413, "request_body_too_large");
  }
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.byteLength;
    if (length > limit) {
      request.resume();
      throw new GatewayHttpError(413, "request_body_too_large");
    }
    chunks.push(buffer);
  }
  try {
    return parseJsonObject(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new GatewayHttpError(400, "invalid_json");
  }
}

async function readJsonResponse(
  response: Response,
  limit: number,
  idleTimeoutMs: number,
  abort: ModelGatewayRequestAbort,
): Promise<JsonObject> {
  if (!response.body) {
    throw new Error("model provider returned an empty response");
  }
  return readJsonStream(
    withIdleTimeout(response.body, idleTimeoutMs, abort),
    limit,
    abort,
  );
}

async function readJsonStream(
  body: ReadableStream<Uint8Array>,
  limit: number,
  abort: ModelGatewayRequestAbort,
): Promise<JsonObject> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of body) {
    length += chunk.byteLength;
    if (length > limit) {
      abort.abort("upstream_response_too_large");
      throw new Error("model provider response exceeded the size limit");
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(
    chunks.map((chunk) => Buffer.from(chunk)),
  ).toString("utf8");
  return parseJsonObject(text);
}

function parseJsonObject(value: string): JsonObject {
  const parsed: unknown = JSON.parse(value);
  if (!isRecord(parsed)) throw new Error("JSON value must be an object");
  return parsed;
}

function copySafeUpstreamHeaders(
  upstream: Response,
  response: ServerResponse,
): void {
  for (const name of ["content-type", "cache-control", "x-request-id"]) {
    const value = upstream.headers.get(name);
    if (value) response.setHeader(name, value);
  }
  response.setHeader("x-content-type-options", "nosniff");
}

async function pipeBody(
  body: ReadableStream<Uint8Array>,
  response: ServerResponse,
): Promise<void> {
  for await (const chunk of body) {
    await writeResponseChunk(response, chunk);
  }
  response.end();
}

function withIdleTimeout(
  source: ReadableStream<Uint8Array>,
  timeoutMs: number,
  abort: ModelGatewayRequestAbort,
  { abortOnCancel = true } = {},
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const timer = setTimeout(
        () => abort.abort("upstream_idle_timeout"),
        timeoutMs,
      );
      timer.unref();
      try {
        const next = await reader.read();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch (error) {
        controller.error(error);
      } finally {
        clearTimeout(timer);
      }
    },
    async cancel(reason) {
      if (abortOnCancel) abort.abort("upstream_stream_cancelled");
      await reader.cancel(reason).catch(() => undefined);
    },
  });
}

async function* responsesEvents(stream: ReadableStream<Uint8Array>): AsyncGenerator<ResponsesStreamEvent> {
  for await (const event of parseSseStream(stream)) {
    if (event.data.trim() === "[DONE]") return;
    const data = parseJsonObject(event.data);
    yield { event: event.event ?? stringValue(data.type) ?? "message", data };
  }
}

function isEventStream(contentType: string | null): boolean {
  return contentType?.toLowerCase().startsWith("text/event-stream") ?? false;
}

async function writeCompletedResponseAsSse(
  response: ServerResponse,
  result: JsonObject,
): Promise<void> {
  beginSseResponse(response);
  let sequence = 0;
  const failed = result.status === "failed" || result.error != null;
  const incomplete = result.status === "incomplete" || result.incomplete_details != null;
  const limited = incomplete && isRecord(result.incomplete_details) &&
    harnessLimitReasonSchema.safeParse(result.incomplete_details.reason).success;
  const items = Array.isArray(result.output) ? result.output : [];
  const output = failed || (incomplete && !limited) ? []
    : !items.length && typeof result.output_text === "string" && result.output_text
      ? [responseMessageItem(result.output_text, incomplete ? "incomplete" : "completed")]
      : items;
  const inProgress = {
    ...result,
    status: "in_progress",
    ...(incomplete ? { incomplete_details: null } : {}),
    output: [],
    output_text: "",
  };
  await writeSseEvent(response, "response.created", {
    type: "response.created",
    sequence_number: sequence++,
    response: inProgress,
  });
  await writeSseEvent(response, "response.in_progress", {
    type: "response.in_progress",
    sequence_number: sequence++,
    response: inProgress,
  });
  for (const [outputIndex, item] of output.entries()) {
    // Emit only assistant text for an incomplete reply. Never finalize a
    // partial tool call or mistake a failure for an executable tool.
    if (isRecord(item) && item.type === "message" &&
        item.role === "assistant" && Array.isArray(item.content)) {
      const id = stringValue(item.id) ?? "msg_" + outputIndex;
      await writeSseEvent(response, "response.output_item.added", {
        type: "response.output_item.added",
        sequence_number: sequence++,
        output_index: outputIndex,
        item: { type: "message", id, status: "in_progress", role: "assistant", content: [] },
      });
      for (const [contentIndex, part] of item.content.entries()) {
        if (!isRecord(part) || part.type !== "output_text" || typeof part.text !== "string" || !part.text) continue;
        const indices = { item_id: id, output_index: outputIndex, content_index: contentIndex };
        await writeSseEvent(response, "response.content_part.added", {
          type: "response.content_part.added", sequence_number: sequence++, ...indices,
          part: { type: "output_text", text: "", annotations: [] },
        });
        await writeSseEvent(response, "response.output_text.delta", {
          type: "response.output_text.delta", sequence_number: sequence++, ...indices, delta: part.text,
        });
      }
    } else if (!incomplete) {
      await writeSseEvent(response, "response.output_item.added", {
        type: "response.output_item.added",
        output_index: outputIndex,
        sequence_number: sequence++,
        item: isRecord(item) ? { ...item, status: "in_progress" } : item,
      });
    }
    if (incomplete) continue;
    await writeSseEvent(response, "response.output_item.done", {
      type: "response.output_item.done",
      output_index: outputIndex,
      sequence_number: sequence++,
      item,
    });
  }
  const terminalEvent = failed ? "response.failed" : incomplete ? "response.incomplete" : "response.completed";
  await writeSseEvent(response, terminalEvent, {
    type: terminalEvent,
    sequence_number: sequence,
    response: output !== items && output.length ? { ...result, output } : result,
  });
  response.end();
}

function imageRequestFailure(error: ModelRequestImageError | ModelRequestImageTimeoutError): GatewayHttpError {
  return error instanceof ModelRequestImageTimeoutError
    ? new GatewayHttpError(error.bodyTooLarge ? 413 : 422, "model_request_image_timeout")
    : new GatewayHttpError(400, "model_request_image_invalid");
}

async function writeContextLengthExceeded(
  response: ServerResponse, context: ModelGatewayRequestContext, stream: boolean, message: string,
): Promise<void> {
  if (context.claudeMessages) {
    writeJson(response, 400, claudeError(400, CONTEXT_LENGTH_EXCEEDED, message, context.requestId));
    return;
  }
  const error = { type: "invalid_request_error", code: CONTEXT_LENGTH_EXCEEDED, message };
  if (!stream) {
    writeJson(response, 400, { error });
    return;
  }
  beginSseResponse(response);
  await writeSseEvent(response, "response.failed", {
    type: "response.failed", sequence_number: 0, response: { status: "failed", error },
  });
  response.end();
}

function writeJson(
  response: ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(body));
}

function publicErrorMessage(code: string): string {
  if (Object.hasOwn(modelGatewayErrorMessages, code)) {
    return modelGatewayErrorMessages[
      code as keyof typeof modelGatewayErrorMessages
    ];
  }
  if (code === "invalid_gateway_token") return "Invalid gateway credentials.";
  if (code === "model_not_authorized") return "The model is not authorized.";
  if (code === "text_harness_tool_input_not_allowed") return "The text runtime does not accept tool input.";
  if (code === "invalid_json") return "The request body is invalid.";
  if (code === "unsupported_media_type") {
    return "The request content type is unsupported.";
  }
  if (code === "not_found") return "Not found.";
  if (code === "gateway_unavailable")
    return "The model gateway is unavailable.";
  if (code === "websocket_transport_unavailable") {
    return "The WebSocket transport is unavailable.";
  }
  return "The model gateway request failed.";
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function normalizeResponsesRequest(source: JsonObject): JsonObject {
  if (!Array.isArray(source.input)) return source;
  const input = source.input.filter(
    (item) =>
      !isRecord(item) ||
      item.type !== "reasoning" ||
      stringValue(item.encrypted_content) !== null,
  );
  return input.length === source.input.length ? source : { ...source, input };
}

function extractionLease(
  lease: StoredLease,
  extraction: MemoryExtractionRuntime,
): StoredLease {
  const result = {
    ...lease,
    model: extraction.model,
    upstreamBaseUrl: extraction.baseUrl,
    protocolMode: extraction.protocolMode,
    apiKey: extraction.apiKey,
    pricing: extraction.pricing,
    supportsImageInput: extraction.supportsImageInput,
    extractionOnly: true,
    extractionReasoningEffort: extraction.reasoningEffort,
  };
  delete result.memoryExtraction;
  return result;
}

function extractionRequestBody(
  body: JsonObject,
  lease: StoredLease,
  operation: MemoryGenerationOperation | null,
): JsonObject {
  if (operation !== "extract" || !lease.extractionReasoningEffort) return body;
  return {
    ...body,
    reasoning: {
      ...(isRecord(body.reasoning) ? body.reasoning : {}),
      effort: lease.extractionReasoningEffort,
    },
  };
}

function authorizeModelRequest(
  lease: StoredLease,
  requestedModel: string,
  compactionAuthorization: ModelTransitionCompactionAuthorization | null,
  operation: MemoryGenerationOperation | null = null,
): StoredLease | null {
  if (lease.extractionOnly && operation !== "extract") return null;
  if (operation === "extract" && lease.memoryExtraction) {
    return requestedModel === lease.memoryExtraction.model
      ? extractionLease(lease, lease.memoryExtraction)
      : null;
  }
  if (requestedModel === lease.model) {
    return lease;
  }
  const source = lease.transitionSource.current;
  if (
    source === null ||
    source.model !== requestedModel ||
    compactionAuthorization === null
  ) {
    return null;
  }
  if (
    compactionAuthorization.kind === "manual" &&
    lease.manualModelTransitionCompaction.current
  ) {
    return leaseForTransitionSource(lease, source);
  }
  const presentedTransitionNonce =
    compactionAuthorization.kind === "auto"
      ? compactionAuthorization.nonce
      : null;
  if (
    presentedTransitionNonce === null ||
    lease.turnCorrelation.current === null ||
    lease.transitionNonce.current === null ||
    lease.turnCorrelation.current.modelTransitionNonce === null ||
    presentedTransitionNonce !== lease.transitionNonce.current ||
    presentedTransitionNonce !==
      lease.turnCorrelation.current.modelTransitionNonce
  ) {
    return null;
  }
  return leaseForTransitionSource(lease, source);
}

function leaseForTransitionSource(
  lease: StoredLease,
  source: Readonly<ModelGatewayTransitionSource>,
): StoredLease {
  return Object.freeze({
    ...lease,
    ...source,
    supportsImageInput: source.supportsImageInput,
  });
}

function modelTransitionCompactionFromHttpRequest(
  headers: IncomingMessage["headers"],
  body: JsonObject,
): ModelTransitionCompactionAuthorization | null {
  return modelTransitionCompactionFromTurnMetadata(
    body.client_metadata,
    singleHeaderValue(headers["x-codex-turn-metadata"]),
    { requireBodyMetadata: true },
  );
}

function modelTransitionCompactionFromClientMetadata(
  value: unknown,
): ModelTransitionCompactionAuthorization | null {
  return modelTransitionCompactionFromTurnMetadata(value, null);
}

function memoryOperationFromHeaders(
  headers: IncomingMessage["headers"],
): MemoryGenerationOperation | null {
  return memoryOperationFromValues(
    singleHeaderValue(headers["x-openai-subagent"]),
    singleHeaderValue(headers["x-openai-memgen-request"]),
    singleHeaderValue(headers["x-codex-turn-metadata"]),
  );
}

function memoryOperationFromClientMetadata(
  value: unknown,
): MemoryGenerationOperation | null {
  if (!isRecord(value)) return null;
  return memoryOperationFromValues(
    stringValue(value["x-openai-subagent"]),
    stringValue(value["x-openai-memgen-request"]),
    stringValue(value["x-codex-turn-metadata"]),
  );
}

function memoryOperationFromValues(
  subagent: string | null,
  memgen: string | null,
  metadata: string | null,
): MemoryGenerationOperation | null {
  if (subagent === "memory_consolidation" || memgen === "true") {
    return "consolidate";
  }
  if (!metadata) return null;
  try {
    const parsed: unknown = JSON.parse(metadata);
    return isRecord(parsed) && parsed.request_kind === "memory"
      ? "extract"
      : null;
  } catch {
    return null;
  }
}

function singleHeaderValue(
  value: string | string[] | undefined,
): string | null {
  if (Array.isArray(value))
    return value.length === 1 ? (value[0] ?? null) : null;
  return value ?? null;
}

function completedResponseFromEvent(payload: JsonObject): JsonObject | null {
  return payload.type === "response.completed" && isRecord(payload.response)
    ? payload.response
    : null;
}

function readProviderTokenUsage(
  response: JsonObject,
): RunnerMemoryUsageCapture["token_usage"] | null {
  if (!isRecord(response.usage)) return null;
  const inputTokens = tokenCount(response.usage.input_tokens);
  const outputTokens = tokenCount(response.usage.output_tokens);
  if (inputTokens === null || outputTokens === null) return null;
  const totalTokens =
    tokenCount(response.usage.total_tokens) ?? inputTokens + outputTokens;
  const inputDetails = isRecord(response.usage.input_tokens_details)
    ? response.usage.input_tokens_details
    : {};
  const outputDetails = isRecord(response.usage.output_tokens_details)
    ? response.usage.output_tokens_details
    : {};
  const cachedInputTokens = tokenCount(inputDetails.cached_tokens) ?? 0;
  const reasoningOutputTokens = tokenCount(outputDetails.reasoning_tokens) ?? 0;
  if (cachedInputTokens > inputTokens || reasoningOutputTokens > outputTokens) {
    return null;
  }
  return {
    total_tokens: totalTokens,
    input_tokens: inputTokens,
    cached_input_tokens: cachedInputTokens,
    output_tokens: outputTokens,
    reasoning_output_tokens: reasoningOutputTokens,
  };
}

async function estimateTokenUsage(
  requestBody: JsonObject,
  response: JsonObject,
  lease: ModelGatewayLeaseInput,
  estimate?: ModelTokenEstimate,
): Promise<RunnerMemoryUsageCapture["token_usage"]> {
  const input = estimate ?? await estimateModelTokens(serializeModelContent(requestBody), lease, { metering: true });
  const inputTokens = input.totalTokens;
  const output = serializeModelContent(response.output ?? response.output_text ?? "");
  const outputTokens = (await estimateModelTokens(output, lease, { metering: true })).totalTokens;
  return {
    total_tokens: inputTokens + outputTokens,
    input_tokens: inputTokens,
    cached_input_tokens: 0,
    output_tokens: outputTokens,
    reasoning_output_tokens: 0,
  };
}

function observesHarness(lease: ModelGatewayLeaseInput): boolean {
  return Boolean(lease.onHarnessUsage || lease.onHarnessFinish);
}

/** Budget the final request, including history, tool schemas and previous results.
 * Do not treat the reasoning effort or the compaction threshold as an output limit. */
async function applyOutputBudget(
  body: JsonObject, lease: ModelGatewayLeaseInput, signal: AbortSignal, context: ModelGatewayRequestContext,
): Promise<boolean> {
  const declared = lease.maxOutputTokens;
  const requested = tokenCount(body.max_output_tokens);
  // Pi and DSH require a numeric SDK ceiling even for an unknown model. Never
  // forward their placeholder as a provider capability or an artificial cap.
  const managed = lease.harness === "pi" || lease.harness === "dsh";
  if (managed && declared === undefined) delete body.max_output_tokens;
  const ceiling = managed ? declared : Math.min(declared ?? Infinity, requested || Infinity);
  const window = lease.modelContextWindow;
  let budget = Number.isFinite(ceiling) ? ceiling : undefined;
  if (window) {
    // A token has at least one byte. Skip tokenization for requests guaranteed
    // to fit even under that conservative upper bound.
    const content = serializeModelContent(body);
    if (content.images.length || Buffer.byteLength(content.text) + (budget ?? 1) > window) {
      const estimate = await estimateModelTokens(content, lease, { signal });
      context.tokenEstimate = estimate;
      const remaining = window - estimate.totalTokens;
      if (remaining + estimate.uncertainImageTokens <= 0) return false;
      // A file reference or an unknown visual tariff alone cannot establish
      // overflow. Ask the provider with the smallest positive output budget.
      if (budget !== undefined) budget = Math.min(budget, Math.max(1, remaining));
    }
  }
  if (budget !== undefined) body.max_output_tokens = budget;
  return true;
}

function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
