import { randomUUID } from "node:crypto";

import { createWorld, migrateDatabase } from "@workflow/world-postgres";
import { z } from "zod";
import {
  aiHarnessKindSchema,
  runnerHarnessPendingRunInputSchema,
  HARNESS_SESSION_DEFAULT_LEASE_TTL_MS,
  runtimeAiHarnessHeader,
  runtimeBindingEpochHeader,
  runtimeBindingOwnerHeader,
  runtimeServiceSessionHeader,
  runtimeWorkspaceHeader,
  type AiHarnessKind,
  type HarnessExecutionScope,
  type HarnessSessionBinding,
  type RunnerHarnessSessionAdvanceInput,
  type RunnerHarnessSessionAttachInput,
  type RunnerHarnessSessionAttachResult,
  type RunnerHarnessSessionClaimInput,
  type RunnerHarnessSessionReserveInput,
} from "@linksense/shared";
import type { HarnessAgentMcpServerConfig, InMemoryWorld } from "@ai-sdk/harness/agent";
import {
  DURABLE_AI_SDK_AGENT_ID,
  createDurableAiSdkAgent,
  type DurableAiSdkAgent,
  type DurableAiSdkBuiltinToolName,
  type DurableAiSdkSessionContext,
} from "@linksense/ai-adapter/ai-sdk-session";
import {
  DURABLE_CODEX_AGENT_ID,
  createDurableCodexAgent,
} from "@linksense/ai-adapter/codex-session";
import {
  DURABLE_CLAUDE_AGENT_ID,
  createDurableClaudeAgent,
} from "@linksense/ai-adapter/claude-session";
import {
  DURABLE_PI_AGENT_ID,
  createDurablePiAgent,
} from "@linksense/ai-adapter/pi-session";
import {
  durableSessionUnauthorizedError,
  type DurableCollaborationMode,
  type DurableGoal,
  type DurableHarnessAgent,
  type DurableHarnessSessionContextBase,
  type DurableHarnessWorld,
} from "@linksense/ai-adapter/durable-agent";
import type { Logger } from "pino";

import { ownerWorkerSecret } from "./storage-key.js";
import {
  HarnessBindingClientError,
  type HarnessBindingClientLike,
} from "../harness/binding-client.js";
import {
  HarnessWorldConfigurationError,
  loadHarnessWorldSettings,
  type HarnessWorldEncryptionKey,
} from "../harness/world-config.js";
import {
  HarnessWorkerSandbox,
  createHarnessGatewayProxy,
} from "./harness-sandbox-channel.js";

export type HarnessSupervisorWorldSettings = {
  connectionString: string;
  encryptionKeys: HarnessWorldEncryptionKey[];
  deploymentId: string;
  queueConcurrency: number;
  maxPoolSize: number;
};

export type HarnessSupervisorWorkerEndpoint = {
  endpoint: string;
  release: () => Promise<void>;
};

type DurableV2HarnessKind = Exclude<AiHarnessKind, "dsh">;
type SupervisorDurableContext = DurableHarnessSessionContextBase & {
  readonly activeTools?: readonly DurableAiSdkBuiltinToolName[] | undefined;
  readonly instructions?: string | undefined;
  readonly contextWindow?: number | undefined;
  readonly supportsImageInput?: boolean | undefined;
  readonly maxOutputTokens?: number | undefined;
  readonly modelAutoCompactTokenLimit?: number | undefined;
};

export type HarnessSupervisorOptions = {
  logger: Pick<Logger, "info" | "warn" | "error">;
  bindingClient: HarnessBindingClientLike;
  openWorkerEndpoint: (
    ownerId: string,
    serviceSessionId?: string,
  ) => Promise<HarnessSupervisorWorkerEndpoint>;
  sharedSecret: string;
  env?: NodeJS.ProcessEnv;
  worldSettings?: HarnessSupervisorWorldSettings;
  now?: () => Date;
  /** Test seams. Production always uses the official Postgres World. */
  createWorld?: (settings: HarnessSupervisorWorldSettings) => DurableHarnessWorld;
  migrate?: (connectionString: string) => Promise<unknown>;
  createAgent?: (
    world: DurableHarnessWorld,
    resolveContext: (
      sessionId: string,
    ) => DurableAiSdkSessionContext | undefined | Promise<DurableAiSdkSessionContext | undefined>,
  ) => DurableAiSdkAgent;
  createAgentForHarness?: (
    harness: DurableV2HarnessKind,
    world: DurableHarnessWorld,
    resolveContext: (
      sessionId: string,
    ) => SupervisorDurableContext | undefined | Promise<SupervisorDurableContext | undefined>,
  ) => DurableHarnessAgent;
  connectSandbox?: (
    sessionId: string,
    context: RegisteredHarnessSession,
    headers: Record<string, string>,
    endpoint: string,
    onClose?: () => void,
  ) => Promise<HarnessWorkerSandbox>;
  /** Idle time after a driven turn before revoking session credentials and lease; 0 disables. */
  idleSessionTtlMs?: number;
  /** Stable identity for this Controller process; generated when omitted. */
  ownerInstanceId?: string;
  /** Binding ownership lease duration; renewed while sessions are registered. */
  leaseTtlMs?: number;
  /** Called when a locally registered session context is revoked. */
  onSessionRevoked?: (event: HarnessSessionRevokedEvent) => void;
};

export type HarnessSessionRevocationReason =
  | "lease_expired"
  | "lease_lost"
  | "session_revoked"
  | "turn_terminal"
  | "replaced"
  | "cleanup"
  | "shutdown";

export type HarnessSessionRevokedEvent = {
  readonly sessionId: string;
  readonly conversationId: string;
  readonly reason: HarnessSessionRevocationReason;
  /** True only when local credential loss invalidates an in-flight foreground turn. */
  readonly interruptsTurn: boolean;
};

const SESSION_CANCEL_TIMEOUT_MS = 5_000;
const deliverySchema = z.object({ runId: runnerHarnessPendingRunInputSchema.shape.runId });

function interruptsActiveTurn(reason: HarnessSessionRevocationReason): boolean {
  return reason === "lease_expired" || reason === "lease_lost" || reason === "session_revoked";
}

export type OpenHarnessSessionInput = Omit<
  RunnerHarnessSessionAttachInput,
  "deploymentId" | "ownerInstanceId"
> & {
  model: string;
  reasoningEffort: DurableAiSdkSessionContext["reasoningEffort"];
  gatewayToken: string;
  workspace?: string;
  workspaceHeader?: string;
  collaborationMode?: DurableCollaborationMode;
  organizationMemoryEnabled?: boolean;
  goal?: DurableGoal;
  readableAttachmentPaths?: readonly string[];
  disableBuiltinTools?: true;
  instructions?: string;
  contextWindow?: number;
  supportsImageInput?: boolean;
  maxOutputTokens?: number;
  modelAutoCompactTokenLimit?: number;
  activeTools?: readonly DurableAiSdkBuiltinToolName[];
  mcpServers?: Readonly<Record<string, HarnessAgentMcpServerConfig>>;
  runIncarnationId?: string;
  executionScope?: HarnessExecutionScope;
};

export class HarnessSupervisorUnavailableError extends Error {
  constructor(
    readonly disposition: RunnerHarnessSessionAttachResult["disposition"] | "unavailable",
    readonly reasonCode: string | null,
  ) {
    super(
      `Harness session is not executable: ${disposition}${reasonCode ? ` (${reasonCode})` : ""}`,
    );
    this.name = "HarnessSupervisorUnavailableError";
  }
}

export class HarnessSupervisorShutdownError extends Error {
  constructor() {
    super("Harness supervisor is shutting down");
    this.name = "HarnessSupervisorShutdownError";
  }
}

export type RegisteredHarnessSession = {
  readonly ownerId: string;
  readonly conversationId: string;
  readonly runtimeGeneration: string;
  readonly serviceSessionId?: string | undefined;
  readonly workspace?: string | undefined;
  readonly workspaceHeader?: string | undefined;
  readonly projectionTurnId: string;
  readonly bindingRevision: number;
  readonly harness: AiHarnessKind;
  readonly sessionId: string;
  readonly sandboxId: string;
  readonly runId: string | null;
  readonly model: string;
  readonly reasoningEffort: DurableAiSdkSessionContext["reasoningEffort"];
  readonly gatewayToken: string;
  readonly collaborationMode?: DurableCollaborationMode | undefined;
  readonly organizationMemoryEnabled: boolean;
  readonly goal?: DurableGoal | undefined;
  readonly readableAttachmentPaths?: readonly string[] | undefined;
  readonly disableBuiltinTools?: true | undefined;
  readonly instructions?: string | undefined;
  readonly contextWindow?: number | undefined;
  readonly supportsImageInput?: boolean | undefined;
  readonly maxOutputTokens?: number | undefined;
  readonly modelAutoCompactTokenLimit?: number | undefined;
  readonly activeTools?: readonly DurableAiSdkBuiltinToolName[] | undefined;
  readonly mcpServers?: Readonly<Record<string, HarnessAgentMcpServerConfig>> | undefined;
  readonly deploymentId: string;
  readonly ownerInstanceId: string;
  readonly ownerLeaseEpoch: number;
  readonly lease: { expiresAt: number; timer?: ReturnType<typeof setTimeout> };
  readonly runIncarnationId: string;
  readonly executionScope?: HarnessExecutionScope | undefined;
};

type SandboxHandle = {
  sandbox?: HarnessWorkerSandbox | undefined;
  proxy?: { baseUrl: string; close(): Promise<void> } | undefined;
  release?: (() => Promise<void>) | undefined;
  opening?: Promise<HarnessWorkerSandbox> | undefined;
};

type HarnessSession = Awaited<ReturnType<DurableAiSdkAgent["createSession"]>>;

function onceAsync(operation: () => Promise<void>): () => Promise<void> {
  let pending: Promise<void> | undefined;
  return () => {
    pending ??= Promise.resolve().then(operation);
    return pending;
  };
}

/**
 * Single long-lived durable harness Supervisor owned by the trusted
 * Controller. It registers one stable Agent definition per supported harness,
 * shares one official Postgres World, and resolves all owner-specific state
 * from the session id on each call.
 */
export class HarnessSupervisor {
  private readonly logger: HarnessSupervisorOptions["logger"];
  private readonly bindingClient: HarnessBindingClientLike;
  private readonly openWorkerEndpoint: HarnessSupervisorOptions["openWorkerEndpoint"];
  private readonly sharedSecret: string;
  private readonly settings: HarnessSupervisorWorldSettings;
  private readonly agents = new Map<DurableV2HarnessKind, DurableHarnessAgent>();
  private readonly world: DurableHarnessWorld;
  private readonly connectSandbox: NonNullable<HarnessSupervisorOptions["connectSandbox"]>;
  private readonly idleSessionTtlMs: number;
  private readonly ownerInstanceId: string;
  private readonly leaseTtlMs: number;
  private leaseHeartbeat: ReturnType<typeof setInterval> | undefined;
  private readonly contexts = new Map<string, RegisteredHarnessSession>();
  private readonly sandboxes = new Map<string, SandboxHandle>();
  private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private sessions = new Map<string, { agent: DurableHarnessAgent; session: HarnessSession }>();
  private startup: Promise<HarnessSession> | undefined;
  private worldStarted = false;
  private closed = false;
  private closing: Promise<void> | undefined;
  private sessionRevokedHandler: ((event: HarnessSessionRevokedEvent) => void) | undefined;

  private constructor(
    options: HarnessSupervisorOptions,
    settings: HarnessSupervisorWorldSettings,
    world: Exclude<DurableHarnessWorld, InMemoryWorld>,
  ) {
    this.logger = options.logger;
    this.bindingClient = options.bindingClient;
    this.ownerInstanceId = options.ownerInstanceId ?? randomUUID();
    this.leaseTtlMs = options.leaseTtlMs ?? HARNESS_SESSION_DEFAULT_LEASE_TTL_MS;
    this.openWorkerEndpoint = options.openWorkerEndpoint;
    this.sharedSecret = options.sharedSecret;
    this.settings = settings;
    // Gate the dedicated World's decoded delivery before SDK drive can consume a retry.
    const createQueueHandler = world.createQueueHandler;
    world.createQueueHandler = (
      prefix: string,
      handler: Parameters<typeof createQueueHandler>[1],
    ) => createQueueHandler.call(world, prefix, async (message, meta) => {
        if (await this.canDeliverRun(message)) return handler(message, meta);
    });
    this.world = world;
    this.idleSessionTtlMs = options.idleSessionTtlMs ?? 5 * 60_000;
    this.sessionRevokedHandler = options.onSessionRevoked;
    this.connectSandbox =
      options.connectSandbox ??
      ((sessionId, _context, headers, endpoint, onClose) =>
        HarnessWorkerSandbox.connect(endpoint, headers, {
          sessionId,
          ...(onClose ? { onClose } : {}),
        }));
    if (options.createAgent) {
      this.agents.set(
        "ai-sdk",
        options.createAgent(world, (sessionId) => this.resolveDurableContext(sessionId)),
      );
    }
    const kinds: readonly DurableV2HarnessKind[] = ["ai-sdk", "codex", "claude", "pi"];
    for (const kind of kinds) {
      if (kind === "ai-sdk" && this.agents.has("ai-sdk")) continue;
      const resolveContext = (sessionId: string) =>
        this.resolveContextFor(kind, sessionId);
      const injected = options.createAgentForHarness?.(kind, world, resolveContext);
      if (injected) {
        this.agents.set(kind, injected);
        continue;
      }
      // A test seam that only replaces AI SDK keeps the other definitions absent.
      if (options.createAgent && !options.createAgentForHarness) continue;
      this.agents.set(
        kind,
        kind === "ai-sdk"
          ? createDurableAiSdkAgent({
              world,
              resolveContext: (sessionId) =>
                this.resolveContextFor(kind, sessionId) as Promise<DurableAiSdkSessionContext | undefined>,
            })
          : kind === "codex"
            ? createDurableCodexAgent({
                world,
                resolveContext: (sessionId) =>
                  this.resolveContextFor(kind, sessionId) as Promise<import("@linksense/ai-adapter/codex-session").DurableCodexSessionContext | undefined>,
              })
            : kind === "claude"
              ? createDurableClaudeAgent({
                  world,
                  resolveContext: (sessionId) =>
                    this.resolveContextFor(kind, sessionId) as Promise<import("@linksense/ai-adapter/claude-session").DurableClaudeSessionContext | undefined>,
                })
              : createDurablePiAgent({
                  world,
                  resolveContext: (sessionId) =>
                    this.resolveContextFor(kind, sessionId) as Promise<import("@linksense/ai-adapter/pi-session").DurablePiSessionContext | undefined>,
                }),
      );
    }
  }

  static async create(options: HarnessSupervisorOptions): Promise<HarnessSupervisor> {
    const settings =
      options.worldSettings ??
      loadHarnessWorldSettings(options.env ?? process.env, options.now?.() ?? new Date());
    await options.bindingClient.probe();
    const migrate = options.migrate ?? ((connectionString: string) => migrateDatabase(connectionString));
    await migrate(settings.connectionString);
    const world =
      options.createWorld?.(settings) ??
      createWorld({
        connectionString: settings.connectionString,
        encryptionKeys: settings.encryptionKeys,
        deploymentId: settings.deploymentId,
        queueConcurrency: settings.queueConcurrency,
        maxPoolSize: settings.maxPoolSize,
        applicationManagedShutdown: true,
      });
    const supervisor = new HarnessSupervisor(options, settings, world);
    options.logger.info(
      {
        deploymentId: settings.deploymentId,
        agentIds: supervisor.registeredAgentIds(),
      },
      "durable harness supervisor initialized",
    );
    return supervisor;
  }

  get deploymentId(): string {
    return this.settings.deploymentId;
  }

  get agentId(): string {
    return DURABLE_AI_SDK_AGENT_ID;
  }

  /** Registers the stable Agent definitions before the first session exists. */
  registeredAgentIds(): readonly string[] {
    const ids: string[] = [];
    if (this.agents.has("ai-sdk")) ids.push(DURABLE_AI_SDK_AGENT_ID);
    if (this.agents.has("codex")) ids.push(DURABLE_CODEX_AGENT_ID);
    if (this.agents.has("claude")) ids.push(DURABLE_CLAUDE_AGENT_ID);
    if (this.agents.has("pi")) ids.push(DURABLE_PI_AGENT_ID);
    return ids;
  }

  async openSession(input: OpenHarnessSessionInput): Promise<{
    sessionId: string;
    sandboxId: string;
    runId: string;
    runIncarnationId: string;
    executionScope?: HarnessExecutionScope;
  }> {
    if (this.closed) throw new HarnessSupervisorShutdownError();
    const harness = aiHarnessKindSchema.parse(input.harness);
    if (harness === "dsh" || !this.agents.has(harness)) {
      throw new HarnessSupervisorUnavailableError("unavailable", "harness_not_supported");
    }
    const agent = this.agents.get(harness)!;
    const attachInput: RunnerHarnessSessionAttachInput = {
      ownerId: input.ownerId,
      conversationId: input.conversationId,
      runtimeGeneration: input.runtimeGeneration,
      harness,
      ...(input.serviceSessionId === undefined
        ? {}
        : { serviceSessionId: input.serviceSessionId }),
      deploymentId: this.settings.deploymentId,
      ownerInstanceId: this.ownerInstanceId,
    };
    let attached = await this.bindingClient.attach(attachInput);
    if (
      attached.disposition === "unavailable" &&
      attached.reasonCode === "lease_unavailable" &&
      attached.binding !== null &&
      !attached.binding.ownerInstanceId
    ) {
      // Bindings created before owner leases existed have no owner. Acquire
      // one before attaching so all later advances are fenced by epoch.
      const claimed = await this.bindingClient.claim({
        ownerId: input.ownerId,
        conversationId: input.conversationId,
        runtimeGeneration: input.runtimeGeneration,
        harness,
        ...(input.serviceSessionId === undefined
          ? {}
          : { serviceSessionId: input.serviceSessionId }),
        deploymentId: this.settings.deploymentId,
        ownerInstanceId: this.ownerInstanceId,
        projectionTurnId: attached.binding.projectionTurnId,
        leaseTtlMs: this.leaseTtlMs,
      });
      this.assertBindingMatches(claimed.binding, attachInput);
      attached = await this.bindingClient.attach(attachInput);
    }
    if (attached.disposition !== "executable" || attached.binding === null) {
      throw new HarnessSupervisorUnavailableError(
        attached.disposition,
        attached.reasonCode,
      );
    }
    const binding = attached.binding;
    this.assertBindingMatches(binding, attachInput);
    const expiresAt = Date.parse(binding.ownerLeaseExpiresAt ?? "");
    if (binding.ownerInstanceId !== this.ownerInstanceId || !binding.ownerLeaseEpoch || !(expiresAt > Date.now())) {
      throw new HarnessSupervisorUnavailableError("unavailable", "lease_unavailable");
    }
    const executionScope = input.executionScope ??
      binding.executionScope ??
      (input.workspace !== undefined && input.workspaceHeader !== undefined
        ? {
            workspace: input.workspace,
            workspaceHeader: input.workspaceHeader,
          }
        : undefined);
    const context: RegisteredHarnessSession = {
      ownerId: binding.ownerId,
      conversationId: binding.conversationId,
      runtimeGeneration: binding.runtimeGeneration,
      ...(input.serviceSessionId === undefined
        ? {}
        : { serviceSessionId: input.serviceSessionId }),
      projectionTurnId: binding.projectionTurnId,
      bindingRevision: binding.revision,
      harness: binding.harness,
      sessionId: binding.sessionId,
      sandboxId: binding.sandboxId,
      runId: binding.runId,
      model: input.model,
      reasoningEffort: input.reasoningEffort,
      gatewayToken: input.gatewayToken,
      organizationMemoryEnabled: input.organizationMemoryEnabled === true,
      ...(input.workspace === undefined ? {} : { workspace: input.workspace }),
      ...(input.workspaceHeader === undefined ? {} : { workspaceHeader: input.workspaceHeader }),
      ...(input.collaborationMode === undefined
        ? {}
        : { collaborationMode: input.collaborationMode }),
      ...(input.goal === undefined ? {} : { goal: input.goal }),
      ...(input.readableAttachmentPaths === undefined
        ? {}
        : { readableAttachmentPaths: input.readableAttachmentPaths }),
      ...(input.disableBuiltinTools === undefined
        ? {}
        : { disableBuiltinTools: input.disableBuiltinTools }),
      ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
      ...(input.contextWindow === undefined ? {} : { contextWindow: input.contextWindow }),
      ...(input.supportsImageInput === undefined ? {} : { supportsImageInput: input.supportsImageInput }),
      ...(input.maxOutputTokens === undefined ? {} : { maxOutputTokens: input.maxOutputTokens }),
      ...(input.modelAutoCompactTokenLimit === undefined
        ? {}
        : { modelAutoCompactTokenLimit: input.modelAutoCompactTokenLimit }),
      ...(input.activeTools === undefined ? {} : { activeTools: input.activeTools }),
      ...(input.mcpServers === undefined ? {} : { mcpServers: input.mcpServers }),
      deploymentId: binding.deploymentId,
      ownerInstanceId: binding.ownerInstanceId,
      ownerLeaseEpoch: binding.ownerLeaseEpoch,
      lease: { expiresAt },
      runIncarnationId: input.runIncarnationId ??
        binding.runIncarnationId ??
        randomUUID(),
      ...(executionScope === undefined ? {} : { executionScope }),
    };
    // Reopening rotates Worker credentials even when the binding revision is unchanged.
    const existing = this.contexts.get(context.sessionId);
    if (existing) {
      if (existing.ownerLeaseEpoch > context.ownerLeaseEpoch ||
          (existing.ownerLeaseEpoch === context.ownerLeaseEpoch && existing.bindingRevision > context.bindingRevision)) {
        throw new HarnessSupervisorUnavailableError("unavailable", "lease_unavailable");
      }
      await this.revokeSession(context.sessionId, { releaseLease: false, reason: "replaced" });
      if (this.contexts.has(context.sessionId)) {
        throw new HarnessSupervisorUnavailableError("unavailable", "lease_unavailable");
      }
    }
    if (this.closed) throw new HarnessSupervisorShutdownError();
    this.clearIdleTimer(context.sessionId);
    this.contexts.set(context.sessionId, context);
    this.scheduleLeaseExpiry(context);
    this.startLeaseHeartbeat();
    const sessionOptions = {
      sessionId: context.sessionId,
      sandboxId: context.sandboxId,
      ...(context.runId === null ? {} : { runId: context.runId }),
    };
    try {
      const session = await this.ensureWorldStarted(agent, sessionOptions);
      if (this.closed) throw new HarnessSupervisorShutdownError();
      this.assertCurrentLease(context);
      this.sessions.set(context.sessionId, { agent, session });
      return {
        sessionId: session.sessionId,
        sandboxId: session.sandboxId,
        runId: session.runId,
        runIncarnationId: context.runIncarnationId,
        ...(context.executionScope === undefined
          ? {}
          : { executionScope: context.executionScope }),
      };
    } catch (error) {
      if (this.contexts.get(context.sessionId)?.lease === context.lease) {
        await this.revokeSession(context.sessionId, { releaseLease: false, reason: "cleanup" });
      }
      throw error;
    }
  }

  private async ensureWorldStarted(
    agent: DurableHarnessAgent,
    sessionOptions: {
      sessionId: string;
      sandboxId: string;
      runId?: string;
    },
  ): Promise<HarnessSession> {
    if (this.worldStarted) return await agent.createSession(sessionOptions);
    if (this.startup) {
      const shared = this.startup;
      try {
        await shared;
      } catch {
        if (this.startup === shared) this.startup = undefined;
      }
      if (this.worldStarted) return await agent.createSession(sessionOptions);
    }
    const first = agent.createSession(sessionOptions);
    const marker = first.then(
      (session) => {
        this.worldStarted = true;
        return session;
      },
      (error: unknown) => {
        if (this.startup === marker) this.startup = undefined;
        this.logger.error(
          { errorClass: error instanceof Error ? error.name : "unknown" },
          "durable harness world startup failed",
        );
        throw error;
      },
    );
    this.startup = marker;
    marker.catch(() => undefined);
    return await first;
  }

  private assertBindingMatches(
    binding: HarnessSessionBinding,
    input: RunnerHarnessSessionAttachInput,
  ): void {
    if (
      binding.ownerId !== input.ownerId ||
      binding.conversationId !== input.conversationId ||
      binding.runtimeGeneration !== input.runtimeGeneration ||
      binding.harness !== input.harness ||
      binding.deploymentId !== this.settings.deploymentId ||
      (binding.ownerInstanceId !== undefined &&
        binding.ownerInstanceId !== null &&
        binding.ownerInstanceId !== this.ownerInstanceId)
    ) {
      throw new HarnessSupervisorUnavailableError("unavailable", "binding_mismatch");
    }
  }

  setSessionRevokedHandler(
    handler: ((event: HarnessSessionRevokedEvent) => void) | undefined,
  ): void {
    this.sessionRevokedHandler = handler;
  }

  private async resolveContextFor(
    harness: DurableV2HarnessKind,
    sessionId: string,
  ): Promise<SupervisorDurableContext | undefined> {
    if (this.closed) throw new HarnessSupervisorShutdownError();
    const context = this.contexts.get(sessionId);
    if (!context || context.harness !== harness) return undefined;
    try {
      return await this.gatewayCredentials(context);
    } catch (error) {
      // Lease/binding loss is permanent for this session execution: surface a
      // non-retryable harness error so upstream finishes the turn instead of
      // re-driving forever. Transient sandbox reconnect errors stay transient.
      if (error instanceof HarnessSupervisorUnavailableError &&
          this.contexts.get(sessionId)?.lease === context.lease) {
        throw durableSessionUnauthorizedError(sessionId);
      }
      throw error;
    }
  }

  private async resolveDurableContext(
    sessionId: string,
  ): Promise<DurableAiSdkSessionContext | undefined> {
    const context = await this.resolveContextFor("ai-sdk", sessionId);
    if (!context) return undefined;
    return context as DurableAiSdkSessionContext;
  }

  private async ensureSandbox(
    context: RegisteredHarnessSession,
  ): Promise<HarnessWorkerSandbox> {
    if (this.closed) throw new HarnessSupervisorShutdownError();
    this.assertCurrentLease(context);
    const existing = this.sandboxes.get(context.sessionId);
    if (existing?.sandbox) return existing.sandbox;
    if (existing?.opening) return await existing.opening;
    const handle: SandboxHandle = {};
    this.sandboxes.set(context.sessionId, handle);
    const opening = (async (): Promise<HarnessWorkerSandbox> => {
      const endpoint = await this.openWorkerEndpoint(
        context.ownerId,
        context.serviceSessionId,
      );
      const release = onceAsync(endpoint.release);
      handle.release = release;
      let sandbox: HarnessWorkerSandbox | undefined;
      let proxy: { baseUrl: string; close(): Promise<void> } | undefined;
      try {
        const current = this.assertCurrentLease(context);
        const expiresAt = current.lease.expiresAt;
        const headers: Record<string, string> = {
          authorization: `Bearer ${ownerWorkerSecret(
            context.ownerId,
            this.sharedSecret,
            context.serviceSessionId,
          )}`,
          "x-linksense-owner-id": context.ownerId,
          "x-linksense-conversation-id": context.conversationId,
          "x-linksense-runtime-generation": context.runtimeGeneration,
          "x-linksense-projection-turn-id": context.projectionTurnId,
          "x-linksense-binding-revision": String(current.bindingRevision),
          "x-linksense-binding-expires-at": String(expiresAt),
          [runtimeBindingOwnerHeader]: current.ownerInstanceId,
          [runtimeBindingEpochHeader]: String(current.ownerLeaseEpoch),
          [runtimeAiHarnessHeader]: context.harness,
        };
        if (context.serviceSessionId) {
          headers[runtimeServiceSessionHeader] = context.serviceSessionId;
        }
        const workspaceHeader = context.workspaceHeader ?? context.workspace;
        if (workspaceHeader) {
          headers[runtimeWorkspaceHeader] = workspaceHeader;
        }
        sandbox = await this.connectSandbox(
          context.sessionId,
          context,
          headers,
          endpoint.endpoint,
          () => this.handleSandboxClosed(context.sessionId, handle),
        );
        if (this.sandboxes.get(context.sessionId) !== handle) {
          throw new Error("worker sandbox channel was released while connecting");
        }
        // Native CLIs run in the Worker's network namespace. Its loopback
        // proxy is bound to the socket and uses only this turn's gateway lease.
        if (context.harness === "codex" || context.harness === "claude") {
          if (!sandbox.nativeGatewayBaseUrl) throw new Error("worker gateway proxy is unavailable");
        } else {
          proxy = await createHarnessGatewayProxy(sandbox);
        }
        this.assertCurrentLease(context);
        if (context.lease.expiresAt > expiresAt) sandbox.renewLease(context.lease.expiresAt);
        if (this.sandboxes.get(context.sessionId) !== handle) {
          throw new Error("worker sandbox channel was released while connecting");
        }
        handle.sandbox = sandbox;
        handle.proxy = proxy;
        return sandbox;
      } catch (error) {
        if (this.sandboxes.get(context.sessionId) === handle) {
          this.sandboxes.delete(context.sessionId);
        }
        if (handle.release === release) handle.release = undefined;
        handle.sandbox = undefined;
        handle.proxy = undefined;
        await Promise.allSettled([proxy?.close(), sandbox?.destroy(), release()]);
        throw error;
      }
    })();
    handle.opening = opening;
    try {
      return await opening;
    } catch (error) {
      if (this.sandboxes.get(context.sessionId) === handle) {
        this.sandboxes.delete(context.sessionId);
      }
      throw error;
    } finally {
      handle.opening = undefined;
    }
  }

  private handleSandboxClosed(sessionId: string, handle: SandboxHandle): void {
    if (this.sandboxes.get(sessionId) !== handle) return;
    this.logger.warn({ sessionId }, "harness worker sandbox channel closed");
    this.sandboxes.delete(sessionId);
    void this.disposeSandboxHandle(handle);
  }

  private async disposeSandboxHandle(handle: SandboxHandle): Promise<void> {
    const proxy = handle.proxy;
    const sandbox = handle.sandbox;
    const release = handle.release;
    handle.proxy = undefined;
    handle.sandbox = undefined;
    handle.release = undefined;
    const results = await Promise.allSettled([proxy?.close(), sandbox?.destroy(), release?.()]);
    for (const result of results) {
      if (result.status === "rejected") {
        this.logger.warn(
          { errorClass: result.reason instanceof Error ? result.reason.name : "unknown" },
          "harness sandbox cleanup failed",
        );
      }
    }
  }

  /**
   * Owner-scoped auth resolver hook used by the Agent definition. The local
   * loopback proxy is created through the session's Worker channel before any
   * model request is authorized.
   */
  private async gatewayCredentials(
    context: RegisteredHarnessSession,
  ): Promise<SupervisorDurableContext> {
    if (this.closed) throw new HarnessSupervisorShutdownError();
    const sandbox = await this.ensureSandbox(context);
    this.assertCurrentLease(context);
    const gatewayBaseUrl = context.harness === "codex" || context.harness === "claude"
      ? sandbox.nativeGatewayBaseUrl
      : this.sandboxes.get(context.sessionId)?.proxy?.baseUrl;
    if (!gatewayBaseUrl) throw new Error("harness gateway proxy is unavailable");
    return {
      model: context.model,
      reasoningEffort: context.reasoningEffort,
      gatewayBaseUrl,
      gatewayToken: context.gatewayToken,
      organizationMemoryEnabled: context.organizationMemoryEnabled,
      sandboxId: context.sandboxId,
      ...(context.workspace === undefined ? {} : { workspace: context.workspace }),
      ...(context.collaborationMode === undefined
        ? {}
        : { collaborationMode: context.collaborationMode }),
      ...(context.goal === undefined ? {} : { goal: context.goal }),
      ...(context.readableAttachmentPaths === undefined
        ? {}
        : { readableAttachmentPaths: context.readableAttachmentPaths }),
      ...(context.disableBuiltinTools === undefined
        ? {}
        : { disableBuiltinTools: context.disableBuiltinTools }),
      ...(context.instructions === undefined ? {} : { instructions: context.instructions }),
      ...(context.contextWindow === undefined ? {} : { contextWindow: context.contextWindow }),
      ...(context.supportsImageInput === undefined ? {} : { supportsImageInput: context.supportsImageInput }),
      ...(context.maxOutputTokens === undefined ? {} : { maxOutputTokens: context.maxOutputTokens }),
      ...(context.modelAutoCompactTokenLimit === undefined
        ? {}
        : { modelAutoCompactTokenLimit: context.modelAutoCompactTokenLimit }),
      ...(context.activeTools === undefined ? {} : { activeTools: context.activeTools }),
      ...(context.mcpServers === undefined ? {} : { mcpServers: context.mcpServers }),
      getSandbox: () => this.ensureSandbox(context),
    };
  }

  async prompt(input: {
    sessionId: string;
    prompt: string;
    submissionId?: string;
    abortSignal?: AbortSignal;
  }): Promise<{ submissionId: string }> {
    const { agent, session } = this.requireSession(input.sessionId);
    this.clearIdleTimer(input.sessionId);
    try {
      const result = await agent.prompt({
        session,
        prompt: input.prompt,
        options: { sessionId: input.sessionId },
        ...(input.submissionId === undefined
          ? {}
          : { submissionId: input.submissionId }),
        ...(input.abortSignal === undefined ? {} : { abortSignal: input.abortSignal }),
      });
      return { submissionId: result.submissionId };
    } finally {
      this.scheduleIdleRevoke(input.sessionId);
    }
  }

  async drive(sessionId: string, abortSignal?: AbortSignal) {
    const { agent, session } = this.requireSession(sessionId);
    this.clearIdleTimer(sessionId);
    try {
      return await agent.drive({
        session,
        ...(abortSignal === undefined ? {} : { abortSignal }),
      });
    } finally {
      this.scheduleIdleRevoke(sessionId);
    }
  }

  readStream(
    sessionId: string,
    start?: Parameters<DurableAiSdkAgent["readStream"]>[0]["start"],
    abortSignal?: AbortSignal,
  ): ReturnType<DurableAiSdkAgent["readStream"]> {
    const { agent, session } = this.requireSession(sessionId);
    return agent.readStream({
      session,
      ...(start === undefined ? {} : { start }),
      ...(abortSignal === undefined ? {} : { abortSignal }),
    });
  }

  get controllerInstanceId(): string {
    return this.ownerInstanceId;
  }

  async reserveBinding(
    input: Omit<
      RunnerHarnessSessionReserveInput,
      "deploymentId" | "ownerInstanceId" | "leaseTtlMs"
    >,
  ) {
    return await this.bindingClient.reserve({
      ...input,
      deploymentId: this.settings.deploymentId,
      ownerInstanceId: this.ownerInstanceId,
      leaseTtlMs: this.leaseTtlMs,
    });
  }

  async claimBinding(
    input: Omit<
      RunnerHarnessSessionClaimInput,
      "deploymentId" | "ownerInstanceId" | "leaseTtlMs"
    >,
  ): Promise<{ binding: HarnessSessionBinding; acquired: boolean }> {
    const result = await this.bindingClient.claim({
      ...input,
      deploymentId: this.settings.deploymentId,
      ownerInstanceId: this.ownerInstanceId,
      leaseTtlMs: this.leaseTtlMs,
    });
    return {
      binding: result.binding,
      acquired: result.acquired !== false,
    };
  }

  async releaseBinding(
    input: {
      ownerId: string;
      conversationId: string;
      runtimeGeneration: string;
      harness: AiHarnessKind;
      serviceSessionId?: string | undefined;
    },
    binding: HarnessSessionBinding,
  ): Promise<void> {
    if (!binding.ownerInstanceId) return;
    await this.bindingClient.release({
      ...input,
      deploymentId: this.settings.deploymentId,
      ownerInstanceId: binding.ownerInstanceId,
      ownerLeaseEpoch: binding.ownerLeaseEpoch ?? 0,
    });
  }

  async updateBinding(input: RunnerHarnessSessionAdvanceInput) {
    return await this.bindingClient.advance(input);
  }

  async advanceBinding(
    sessionId: string,
    update: {
      runId?: string;
      submissionId?: string;
      runIncarnationId?: string;
      executionScope?: HarnessExecutionScope;
      phase?: HarnessSessionBinding["phase"];
    },
  ) {
    const context = this.contexts.get(sessionId);
    if (!context) throw new Error(`Durable harness session ${sessionId} is unavailable`);
    const result = await this.bindingClient.advance({
      ownerId: context.ownerId,
      conversationId: context.conversationId,
      runtimeGeneration: context.runtimeGeneration,
      harness: context.harness,
      ...(context.serviceSessionId === undefined
        ? {}
        : { serviceSessionId: context.serviceSessionId }),
      expectedRevision: context.bindingRevision,
      expectedOwnerInstanceId: context.ownerInstanceId,
      expectedLeaseEpoch: context.ownerLeaseEpoch,
      projectionTurnId: context.projectionTurnId,
      ...(update.runId === undefined ? {} : { runId: update.runId }),
      ...(update.submissionId === undefined ? {} : { submissionId: update.submissionId }),
      ...(update.runIncarnationId === undefined ? {} : { runIncarnationId: update.runIncarnationId }),
      ...(update.executionScope === undefined ? {} : { executionScope: update.executionScope }),
      ...(update.phase === undefined ? {} : { phase: update.phase }),
    });
    const current = this.contexts.get(sessionId);
    if (current?.lease === context.lease && this.matchesLease(current, result.binding) &&
        result.binding.revision > current.bindingRevision) {
      this.contexts.set(sessionId, {
        ...current,
        bindingRevision: result.binding.revision,
        runId: result.binding.runId,
      });
    }
    return result;
  }

  async steer(sessionId: string, prompt: string): Promise<{ submissionId: string }> {
    const { agent, session } = this.requireSession(sessionId);
    return await agent.steer({ session, prompt });
  }

  private async canDeliverRun(message: unknown): Promise<boolean> {
    if (this.closed) throw new HarnessSupervisorShutdownError();
    const { runId } = deliverySchema.parse(message);
    for (const context of this.contexts.values()) {
      if (context.runId !== runId || context.lease.expiresAt <= Date.now()) continue;
      if (await this.ownsActiveRun(context)) return true;
      break;
    }
    // The first createSession starts recovery for every run in this deployment.
    // Let the World retry an unclaimed delivery without recording a drive error
    // against the turn. A retired binding has no remaining work to dispatch.
    const { pending } = await this.bindingClient.pendingRun({ runId, deploymentId: this.deploymentId });
    if (pending) throw new HarnessSupervisorUnavailableError("unavailable", "lease_unavailable");
    return false;
  }

  private async ownsActiveRun(context: RegisteredHarnessSession): Promise<boolean> {
    const { binding, disposition } = await this.bindingClient.attach({
      ownerId: context.ownerId,
      conversationId: context.conversationId,
      runtimeGeneration: context.runtimeGeneration,
      harness: context.harness,
      ...(context.serviceSessionId === undefined ? {} : { serviceSessionId: context.serviceSessionId }),
      deploymentId: context.deploymentId,
      ownerInstanceId: context.ownerInstanceId,
    });
    return disposition === "executable" && binding?.phase === "active" &&
      binding.runId !== null && binding.runId === this.sessions.get(context.sessionId)?.session.runId &&
      binding.deploymentId === context.deploymentId && Date.parse(binding.ownerLeaseExpiresAt ?? "") > Date.now() &&
      this.contexts.get(context.sessionId)?.lease === context.lease &&
      context.lease.expiresAt > Date.now() && this.matchesLease(context, binding);
  }

  async cancel(sessionId: string, projectionTurnId: string): Promise<{ submissionId: string }> {
    const context = this.contexts.get(sessionId);
    // SDK cancellation targets whichever turn is current on the reusable run.
    if (!context || context.projectionTurnId !== projectionTurnId || !await this.ownsActiveRun(context)) {
      throw new HarnessSupervisorUnavailableError("unavailable", "lease_unavailable");
    }
    this.assertCurrentLease(context);
    const { agent, session } = this.requireSession(sessionId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        agent.cancel({ session }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("durable native cancel timed out")), SESSION_CANCEL_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private clearIdleTimer(sessionId: string): void {
    const timer = this.idleTimers.get(sessionId);
    if (!timer) return;
    clearTimeout(timer);
    this.idleTimers.delete(sessionId);
  }

  private scheduleIdleRevoke(sessionId: string): void {
    this.clearIdleTimer(sessionId);
    if (this.closed || this.idleSessionTtlMs <= 0) return;
    const timer = setTimeout(() => {
      this.idleTimers.delete(sessionId);
      if (this.closed) return;
      void this.revokeSession(sessionId, { reason: "cleanup" }).catch((error: unknown) => {
        this.logger.warn(
          { sessionId, errorClass: error instanceof Error ? error.name : "unknown" },
          "durable harness idle session cleanup failed",
        );
      });
    }, this.idleSessionTtlMs);
    timer.unref?.();
    this.idleTimers.set(sessionId, timer);
  }

  private matchesLease(context: RegisteredHarnessSession, binding: HarnessSessionBinding): boolean {
    return binding.sessionId === context.sessionId &&
      binding.ownerId === context.ownerId &&
      binding.conversationId === context.conversationId &&
      binding.harness === context.harness &&
      binding.runtimeGeneration === context.runtimeGeneration &&
      binding.projectionTurnId === context.projectionTurnId &&
      binding.ownerInstanceId === context.ownerInstanceId &&
      binding.ownerLeaseEpoch === context.ownerLeaseEpoch;
  }

  private assertCurrentLease(context: RegisteredHarnessSession): RegisteredHarnessSession {
    const current = this.contexts.get(context.sessionId);
    if (current?.lease !== context.lease || current.lease.expiresAt <= Date.now()) {
      throw new HarnessSupervisorUnavailableError("unavailable", "lease_unavailable");
    }
    return current;
  }

  private scheduleLeaseExpiry(context: RegisteredHarnessSession): void {
    const { lease, sessionId } = context;
    clearTimeout(lease.timer);
    lease.timer = setTimeout(() => {
      if (this.closed || this.contexts.get(sessionId)?.lease !== lease) return;
      if (lease.expiresAt > Date.now()) {
        this.scheduleLeaseExpiry(context);
        return;
      }
      void this.revokeSession(sessionId, { releaseLease: false, reason: "lease_expired" }).catch((error: unknown) => {
        this.logger.warn(
          { sessionId, errorClass: error instanceof Error ? error.name : "unknown" },
          "expired harness lease cleanup failed",
        );
      });
    }, Math.max(0, lease.expiresAt - Date.now()));
    lease.timer.unref?.();
  }

  private startLeaseHeartbeat(): void {
    if (this.leaseHeartbeat || this.closed) return;
    const interval = Math.max(1_000, Math.floor(this.leaseTtlMs / 3));
    this.leaseHeartbeat = setInterval(() => {
      void this.renewLeases();
    }, interval);
    this.leaseHeartbeat.unref?.();
  }

  private async renewLeases(): Promise<void> {
    if (this.closed) return;
    const contexts = [...this.contexts.values()];
    await Promise.all(contexts.map(async (context) => {
      try {
        const result = await this.bindingClient.claim({
          ownerId: context.ownerId,
          conversationId: context.conversationId,
          runtimeGeneration: context.runtimeGeneration,
          harness: context.harness,
          ...(context.serviceSessionId === undefined
            ? {}
            : { serviceSessionId: context.serviceSessionId }),
          deploymentId: context.deploymentId,
          ownerInstanceId: context.ownerInstanceId,
          projectionTurnId: context.projectionTurnId,
          leaseTtlMs: this.leaseTtlMs,
        });
        const current = this.contexts.get(context.sessionId);
        // The same durable session can already have a different projection
        // and Worker channel by the time an earlier claim completes.
        if (current?.lease !== context.lease) return;
        const expiresAt = Date.parse(result.binding.ownerLeaseExpiresAt ?? "");
        // Compare against the newly granted expiry, not the previous local
        // expiry that may have lapsed while the claim HTTP request was in flight.
        if (result.acquired === false || !this.matchesLease(current, result.binding) ||
            !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
          await this.revokeSession(context.sessionId, { releaseLease: false, reason: "lease_lost" });
          return;
        }
        if (expiresAt !== current.lease.expiresAt) {
          current.lease.expiresAt = expiresAt;
          this.sandboxes.get(current.sessionId)?.sandbox?.renewLease(expiresAt);
        }
        this.scheduleLeaseExpiry(current);
        if (result.binding.revision > current.bindingRevision) {
          this.contexts.set(context.sessionId, {
            ...current,
            bindingRevision: result.binding.revision,
            runId: result.binding.runId,
          });
        }
      } catch (error) {
        this.logger.warn(
          {
            sessionId: context.sessionId,
            errorClass: error instanceof Error ? error.name : "unknown",
          },
          "durable harness lease renewal failed",
        );
        if (this.contexts.get(context.sessionId)?.lease === context.lease &&
            error instanceof HarnessBindingClientError && error.statusCode === 409) {
          await this.revokeSession(context.sessionId, { releaseLease: false, reason: "lease_lost" });
        }
      }
    }));
  }

  private async releaseBindingLease(context: RegisteredHarnessSession): Promise<void> {
    try {
      await this.bindingClient.release({
        ownerId: context.ownerId,
        conversationId: context.conversationId,
        runtimeGeneration: context.runtimeGeneration,
        harness: context.harness,
        ...(context.serviceSessionId === undefined
          ? {}
          : { serviceSessionId: context.serviceSessionId }),
        deploymentId: context.deploymentId,
        ownerInstanceId: context.ownerInstanceId,
        ownerLeaseEpoch: context.ownerLeaseEpoch,
      });
    } catch (error) {
      this.logger.warn(
        {
          sessionId: context.sessionId,
          errorClass: error instanceof Error ? error.name : "unknown",
        },
        "durable harness lease release failed",
      );
    }
  }

  /**
   * Revokes one session's local credentials and channel synchronously, then
   * disposes resources. Losing a lease only interrupts local work. Another
   * controller may already be running the next turn on the same session.
   */
  async revokeSession(
    sessionId: string,
    options: { releaseLease?: boolean; reason?: HarnessSessionRevocationReason } = {},
  ): Promise<void> {
    this.clearIdleTimer(sessionId);
    const context = this.contexts.get(sessionId);
    const reason = options.reason ?? "cleanup";
    const shouldInterrupt = context !== undefined && interruptsActiveTurn(reason);
    clearTimeout(context?.lease.timer);
    this.contexts.delete(sessionId);
    this.sessions.delete(sessionId);
    const handle = this.sandboxes.get(sessionId);
    this.sandboxes.delete(sessionId);
    const opening = handle?.opening;
    if (context && this.sessionRevokedHandler) {
      try {
        this.sessionRevokedHandler({
          sessionId,
          conversationId: context.conversationId,
          reason,
          interruptsTurn: shouldInterrupt,
        });
      } catch (error) {
        this.logger.warn(
          { sessionId, errorClass: error instanceof Error ? error.name : "unknown" },
          "durable session revocation handler failed",
        );
      }
    }
    await Promise.all([
      handle ? this.disposeSandboxHandle(handle) : undefined,
      context && options.releaseLease !== false ? this.releaseBindingLease(context) : undefined,
    ]);
    if (opening) {
      void opening.then(
        (sandbox) => sandbox.destroy().catch(() => undefined),
        () => undefined,
      );
    }
  }

  private requireSession(sessionId: string): { agent: DurableHarnessAgent; session: HarnessSession } {
    if (this.closed) throw new HarnessSupervisorShutdownError();
    const entry = this.sessions.get(sessionId);
    const context = this.contexts.get(sessionId);
    if (!entry || !context || context.lease.expiresAt <= Date.now()) {
      throw new Error(`Durable harness session ${sessionId} is unavailable`);
    }
    return entry;
  }

  /**
   * Stops accepting new work, revokes local access, closes channels and
   * waits for application-managed World shutdown. It never cancels active
   * durable runs: an in-flight turn can recover in a replacement process.
   */
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closing = (async () => {
      this.closed = true;
      if (this.leaseHeartbeat) clearInterval(this.leaseHeartbeat);
      this.leaseHeartbeat = undefined;
      for (const timer of this.idleTimers.values()) clearTimeout(timer);
      this.idleTimers.clear();
      const sessionIds = Array.from(
        new Set([...this.contexts.keys(), ...this.sandboxes.keys(), ...this.sessions.keys()]),
      );
      for (const sessionId of sessionIds) {
        await this.revokeSession(sessionId, { reason: "shutdown" });
      }
      await Promise.allSettled([this.startup]);
      await this.world.close?.();
    })();
    return this.closing;
  }
}

export function loadSupervisorSettingsFromEnv(
  env: NodeJS.ProcessEnv,
  now = new Date(),
): HarnessSupervisorWorldSettings | null {
  const required = ["WORKFLOW_POSTGRES_URL", "WORKFLOW_POSTGRES_ENCRYPTION_KEYS"].filter(
    (key) => !env[key]?.trim(),
  );
  if (required.length === 2) return null;
  if (required.length > 0) {
    throw new HarnessWorldConfigurationError(
      `Incomplete durable harness configuration: missing ${required.join(", ")}`,
    );
  }
  return loadHarnessWorldSettings(env, now);
}