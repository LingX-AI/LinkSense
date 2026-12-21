import { createWorld, migrateDatabase } from "@workflow/world-postgres";
import {
  aiHarnessKindSchema,
  runtimeServiceSessionHeader,
  runtimeWorkspaceHeader,
  type AiHarnessKind,
  type HarnessSessionBinding,
  type RunnerHarnessSessionAttachInput,
  type RunnerHarnessSessionAttachResult,
} from "@linksense/shared";
import type { HarnessAgentMcpServerConfig } from "@ai-sdk/harness/agent";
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
import type {
  DurableCollaborationMode,
  DurableGoal,
  DurableHarnessAgent,
  DurableHarnessSessionContextBase,
  DurableHarnessWorld,
} from "@linksense/ai-adapter/durable-agent";
import type { Logger } from "pino";

import { ownerWorkerSecret } from "./storage-key.js";
import type { HarnessBindingClientLike } from "../harness/binding-client.js";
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
  ) => Promise<HarnessWorkerSandbox>;
};

export type OpenHarnessSessionInput = Omit<
  RunnerHarnessSessionAttachInput,
  "deploymentId"
> & {
  model: string;
  reasoningEffort: DurableAiSdkSessionContext["reasoningEffort"];
  gatewayToken: string;
  workspace?: string;
  collaborationMode?: DurableCollaborationMode;
  goal?: DurableGoal;
  readableAttachmentPaths?: readonly string[];
  disableBuiltinTools?: true;
  instructions?: string;
  contextWindow?: number;
  modelAutoCompactTokenLimit?: number;
  activeTools?: readonly DurableAiSdkBuiltinToolName[];
  mcpServers?: Readonly<Record<string, HarnessAgentMcpServerConfig>>;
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
  readonly goal?: DurableGoal | undefined;
  readonly readableAttachmentPaths?: readonly string[] | undefined;
  readonly disableBuiltinTools?: true | undefined;
  readonly instructions?: string | undefined;
  readonly contextWindow?: number | undefined;
  readonly modelAutoCompactTokenLimit?: number | undefined;
  readonly activeTools?: readonly DurableAiSdkBuiltinToolName[] | undefined;
  readonly mcpServers?: Readonly<Record<string, HarnessAgentMcpServerConfig>> | undefined;
  readonly deploymentId: string;
};

type SandboxHandle = {
  sandbox?: HarnessWorkerSandbox;
  proxy?: { baseUrl: string; close(): Promise<void> };
  release?: () => Promise<void>;
  opening?: Promise<HarnessWorkerSandbox> | undefined;
};

type HarnessSession = Awaited<ReturnType<DurableAiSdkAgent["createSession"]>>;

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
  private readonly contexts = new Map<string, RegisteredHarnessSession>();
  private readonly sandboxes = new Map<string, SandboxHandle>();
  private sessions = new Map<string, { agent: DurableHarnessAgent; session: HarnessSession }>();
  private startup: Promise<void> | undefined;
  private startupError: unknown;
  private closed = false;
  private closing: Promise<void> | undefined;

  private constructor(
    options: HarnessSupervisorOptions,
    settings: HarnessSupervisorWorldSettings,
    world: DurableHarnessWorld,
  ) {
    this.logger = options.logger;
    this.bindingClient = options.bindingClient;
    this.openWorkerEndpoint = options.openWorkerEndpoint;
    this.sharedSecret = options.sharedSecret;
    this.settings = settings;
    this.world = world;
    this.connectSandbox =
      options.connectSandbox ??
      ((sessionId, context, headers, endpoint) =>
        HarnessWorkerSandbox.connect(endpoint, headers, {
          sessionId,
          onClose: () => {
            this.logger.warn({ sessionId }, "harness worker sandbox channel closed");
          },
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
  }> {
    if (this.closed) throw new HarnessSupervisorShutdownError();
    if (this.startupError) throw this.startupError;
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
    };
    const attached = await this.bindingClient.attach(attachInput);
    if (attached.disposition !== "executable" || attached.binding === null) {
      throw new HarnessSupervisorUnavailableError(
        attached.disposition,
        attached.reasonCode,
      );
    }
    const binding = attached.binding;
    this.assertBindingMatches(binding, attachInput);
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
      ...(input.workspace === undefined ? {} : { workspace: input.workspace }),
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
      ...(input.modelAutoCompactTokenLimit === undefined
        ? {}
        : { modelAutoCompactTokenLimit: input.modelAutoCompactTokenLimit }),
      ...(input.activeTools === undefined ? {} : { activeTools: input.activeTools }),
      ...(input.mcpServers === undefined ? {} : { mcpServers: input.mcpServers }),
      deploymentId: binding.deploymentId,
    };
    if (this.closed) throw new HarnessSupervisorShutdownError();
    this.contexts.set(context.sessionId, context);
    const sessionOptions = {
      sessionId: context.sessionId,
      sandboxId: context.sandboxId,
      ...(context.runId === null ? {} : { runId: context.runId }),
    };
    try {
      const session = await this.ensureWorldStarted(agent, sessionOptions);
      if (this.closed) {
        this.contexts.delete(context.sessionId);
        throw new HarnessSupervisorShutdownError();
      }
      this.sessions.set(context.sessionId, { agent, session });
      return {
        sessionId: session.sessionId,
        sandboxId: session.sandboxId,
        runId: session.runId,
      };
    } catch (error) {
      this.contexts.delete(context.sessionId);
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
    if (this.startupError) throw this.startupError;
    if (this.startup) {
      await this.startup;
      if (this.startupError) throw this.startupError;
      return await agent.createSession(sessionOptions);
    }
    const first = agent.createSession(sessionOptions);
    this.startup = first.then(
      () => undefined,
      (error: unknown) => {
        this.startupError = error;
        this.logger.error(
          { errorClass: error instanceof Error ? error.name : "unknown" },
          "durable harness world startup failed",
        );
        throw error;
      },
    );
    this.startup.catch(() => undefined);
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
      binding.deploymentId !== this.settings.deploymentId
    ) {
      throw new HarnessSupervisorUnavailableError("unavailable", "binding_mismatch");
    }
  }

  private async resolveContextFor(
    harness: DurableV2HarnessKind,
    sessionId: string,
  ): Promise<SupervisorDurableContext | undefined> {
    if (this.closed) return undefined;
    const context = this.contexts.get(sessionId);
    if (!context || context.harness !== harness) return undefined;
    return await this.gatewayCredentials(context);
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
    let handle = this.sandboxes.get(context.sessionId);
    if (!handle) {
      handle = {};
      this.sandboxes.set(context.sessionId, handle);
    }
    if (handle.sandbox) return handle.sandbox;
    if (handle.opening) return await handle.opening;
    const opening = (async (): Promise<HarnessWorkerSandbox> => {
      const endpoint = await this.openWorkerEndpoint(
        context.ownerId,
        context.serviceSessionId,
      );
      handle!.release = endpoint.release;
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
        "x-linksense-binding-revision": String(context.bindingRevision),
      };
      if (context.serviceSessionId) {
        headers[runtimeServiceSessionHeader] = context.serviceSessionId;
      }
      if (context.workspace) {
        headers[runtimeWorkspaceHeader] = context.workspace;
      }
      let sandbox: HarnessWorkerSandbox;
      try {
        sandbox = await this.connectSandbox(
          context.sessionId,
          context,
          headers,
          endpoint.endpoint,
        );
      } catch (error) {
        await endpoint.release();
        throw error;
      }
      handle!.sandbox = sandbox;
      const proxy = await createHarnessGatewayProxy(sandbox);
      handle!.proxy = proxy;
      return sandbox;
    })();
    handle.opening = opening;
    try {
      return await opening;
    } catch (error) {
      this.sandboxes.delete(context.sessionId);
      throw error;
    } finally {
      handle.opening = undefined;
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
    await this.ensureSandbox(context);
    const proxy = this.sandboxes.get(context.sessionId)?.proxy;
    if (!proxy) throw new Error("harness gateway proxy is unavailable");
    return {
      model: context.model,
      reasoningEffort: context.reasoningEffort,
      gatewayBaseUrl: proxy.baseUrl,
      gatewayToken: context.gatewayToken,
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
  }

  async drive(sessionId: string, abortSignal?: AbortSignal) {
    const { agent, session } = this.requireSession(sessionId);
    return await agent.drive({
      session,
      ...(abortSignal === undefined ? {} : { abortSignal }),
    });
  }

  readStream(
    sessionId: string,
    start?: Parameters<DurableAiSdkAgent["readStream"]>[0]["start"],
  ) {
    const { agent, session } = this.requireSession(sessionId);
    return agent.readStream({
      session,
      ...(start === undefined ? {} : { start }),
    });
  }

  /** Revokes one session's credentials and channel; does not cancel its run. */
  async revokeSession(sessionId: string): Promise<void> {
    this.contexts.delete(sessionId);
    this.sessions.delete(sessionId);
    const handle = this.sandboxes.get(sessionId);
    this.sandboxes.delete(sessionId);
    if (!handle) return;
    await Promise.allSettled([
      handle.proxy?.close(),
      handle.sandbox?.destroy(),
      handle.opening?.then((sandbox) => sandbox.destroy()),
    ]);
    await handle.release?.();
  }

  private requireSession(sessionId: string): { agent: DurableHarnessAgent; session: HarnessSession } {
    if (this.closed) throw new HarnessSupervisorShutdownError();
    const entry = this.sessions.get(sessionId);
    if (!entry || !this.contexts.has(sessionId)) {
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
      const sessionIds = Array.from(
        new Set([...this.contexts.keys(), ...this.sandboxes.keys()]),
      );
      for (const sessionId of sessionIds) {
        await this.revokeSession(sessionId);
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