import { modelFinishReceipt } from "./harness/model-finish.js";
import { capabilityRequest } from "./mcp/core-services/capability-service.js";
import { capabilityPriorityIds } from "./harness/durable-request-fingerprint.js";
import { AGENT_RUNTIME_VERSION } from "@linksense/ai-adapter/versions";
import { OrganizationMemoryToolError, organizationMemoryToolRequestSchema } from "./organization-memory-tool.js";
import { browserPanelRequestSchema } from "@linksense/shared";
import { BrowserPanelError } from "./browser/session-control.js";
import { webSearchRequestSchema } from "@linksense/shared";
import { WebSearchRequestError } from "./web-search-error.js";
import { registerPublicKnowledgeRuntime } from "./public-knowledge/routes.js";
import type { RunnerEventSink } from "./event-sink.js";
import { MICROSOFT_CONNECTION_BODY_LIMIT } from "@linksense/shared";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { ApplicationBuilderRequestError } from "./application-builder-error.js";
import { WebSiteRequestError } from "./web-site-error.js";
import { constants } from "node:fs";
import { access, mkdir, realpath } from "node:fs/promises";
import path from "node:path";

import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { createLoggerOptions, RunnerLogController } from "./lib/logger.js";
import { z } from "zod";

import {
  aiHarnessCapabilities,
  aiHarnessKindSchema,
  DEFAULT_AI_HARNESS,
  runtimeAiHarnessHeader,
  runtimeServiceSessionHeader,
  runtimeWorkspaceHeader,
  applicationBuilderRequestSchema,
  userWorkspacePathSchema,
  webSiteLegacyToolRequestSchema,
  builtInCapabilityDefinitionForId,
  capabilitySelectionIdSchema,
  conversationUserInputResponseSchema,
  interactiveFormRequestSchema,
  harnessImageRequestSchema,
  emitInteractiveApplicationCustomEventInputSchema,
  getKnowledgeDocumentDownloadUrlInputSchema,
  getKnowledgeDocumentMarkdownInputSchema,
  imageGenerationRequestSchema,
  imageEditingLimits,
  knowledgeDocumentDownloadTokenSchema,
  listKnowledgeDocumentsInputSchema,
  modelIdentifierSchema,
  runnerModelProviderRuntimeSchema,
  personalizationSettingsSchema,
  reasoningEffortSchema,
  runnerKnowledgeBaseSelectionSchema,
  runnerHarnessStatusInputSchema,
  runnerCapabilitySchema,
  runnerEnvironmentSchema,
  runnerCodexAgentKeySchema,
  runnerCodexAgentKeysSchema,
  runtimeMcpCredentialSources,
  runtimeMcpServerSchema,
  RUNNER_HARNESS_MISMATCH,
  RUNNER_TURN_INTERRUPT_NOT_ACTIVE,
  RUNNER_TURN_INTERRUPT_REQUESTED,
  searchKnowledgeBaseInputSchema,
  STDIO_MCP_PROBE_MAX_TIMEOUT_MS,
  STDIO_MCP_PROBE_MIN_TIMEOUT_MS,
  updatePersonalizationSettingsSchema,
  WEB_SITE_TOOL_BODY_LIMIT,
  webSiteToolRequestSchema,
  type AiHarnessKind,
} from "@linksense/shared";

import type { RunnerConfig } from "./config.js";
import {
  attachHarnessSandboxChannel,
  readDurableFence,
  type DurableTurnFence,
  type HarnessSandboxChannelOptions,
  type HarnessSandboxTurnScope,
} from "./controller/harness-sandbox-channel.js";
import { createAgentPackageProbe } from "./agent-package-mount.js";
import { CurrentUserInfoRequestError } from "./current-user-error.js";
import { AutomationRequestError } from "./automation-error.js";
import { WebSiteToolRequestError } from "./web-site-tool-error.js";
import { AUTOMATION_TOOL_BODY_LIMIT, automationToolRequestSchema } from "@linksense/shared";
import { ConnectionRequestError } from "./connection-error.js";
import { connectionInputSchema } from "@linksense/shared";
import { FileServiceRequestError } from "./file-service-error.js";
import { ImageGenerationRequestError } from "./image-generation-error.js";
import { InteractiveFormRequestError } from "./interactive-form-error.js";
import { KnowledgeSearchRequestError } from "./knowledge-search-error.js";
import { KnowledgeServiceRequestError } from "./knowledge-service-error.js";
import { sendKnowledgeDownloadStream } from "./knowledge-download-relay.js";
import { SkillCreatorRequestError } from "./skill-creator-error.js";
import { SkillManagementRequestError } from "./skill-management-error.js";
import { skillManagementRequestSchema, skillManagementResultSchema } from "@linksense/shared";
import {
  ConversationOwnerMismatchError,
  ConversationOwnerRegistry,
} from "./owner-binding.js";
import {
  StartOperationIdempotencyConflictError,
  StartOperationRuntimeGenerationMismatchError,
  SteerOperationIdempotencyConflictError,
  ConversationRuntimeActiveError,
  UserInputRequestUnavailableError,
  type AppServerProcessPool,
} from "./process-pool.js";
import type { HarnessRuntime, HarnessStartInput } from "./harness/runtime.js";
import {
  HarnessAttachmentBoundaryError,
  HarnessPromptTooLargeError,
  HarnessSkillUnavailableError,
} from "./harness/runtime.js";
import { maxHarnessTextCharacters, turnGoalSchema } from "./harness/protocol.js";
import { durableTurnAuthorizationFingerprint, durableTurnRequestFingerprint } from "./harness/durable-request-fingerprint.js";
import type { ModelGatewayRuntime, ModelGatewayLease } from "./model-gateway/model-gateway.js";
import { createCoreServiceServer } from "./mcp/core-service-server-factory.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { RuntimeCleanupError, waitForRuntimeStop } from "./runtime-cleanup.js";
import type { StartOperationState } from "./start-operation.js";
import type {
  AlternativeSteerOperationState,
  SteerOperationState,
} from "./steer-operation.js";
import {
  sanitizeZodIssues,
  TURN_START_BODY_LIMIT,
  TURN_START_CONTRACT_VERSION,
} from "./turn-start-contract.js";
import {
  assertTaskDirectoryParents,
  WorkspaceOwnerMismatchError,
  type WorkspaceManager,
} from "./workspace/workspace-manager.js";
import {
  proxyUserMcpHttpRequest,
  UserMcpProxyRequestError,
} from "./mcp/http-egress-proxy.js";

const uuid = z.uuid();
const requestAiHarness = Symbol("requestAiHarness");
const environmentKey = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/u)
  .max(120);
const capabilityGeneration = z.string().regex(/^[0-9a-f]{64}$/u);
const emptyMcpGeneration =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const mcpArtifactBodySchema = z.strictObject({
  workspaceRelativePath: z.string().min(1).max(2_000),
  displayName: z.string().min(1).max(260),
  mimeType: z.string().max(160).optional(),
  artifactKind: z.string().max(80).optional(),
  webRootRelativePath: z.string().min(1).max(2_000).optional(),
});
const mcpInteractiveApplicationEventBodySchema =
  emitInteractiveApplicationCustomEventInputSchema;
const respondUserInputBodySchema = z.strictObject({
  ownerId: uuid,
  requestId: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  turnId: uuid,
  codexThreadId: z.string().min(1).max(240).optional(),
  codexTurnId: z.string().min(1).max(240).optional(),
  itemId: z.string().min(1).max(240),
  response: conversationUserInputResponseSchema,
});
const mcpImageGenerationBodySchema = imageGenerationRequestSchema;
const mcpKnowledgeSearchBodySchema = searchKnowledgeBaseInputSchema;
const mcpKnowledgeDocumentListBodySchema = listKnowledgeDocumentsInputSchema;
const mcpKnowledgeDocumentMarkdownBodySchema =
  getKnowledgeDocumentMarkdownInputSchema;
const mcpKnowledgeDownloadQuerySchema = z.strictObject({
  download_token: knowledgeDocumentDownloadTokenSchema,
});
const mcpSkillCreatorPreviewBodySchema = z.strictObject({
  workspaceRelativePath: z.string().min(1).max(2_000),
});
const mcpSkillCreatorConfirmBodySchema = z.strictObject({
  installToken: z.string().min(64).max(2_048),
});

const turnStartPriorityCapabilitySchema = z.strictObject({
  id: capabilitySelectionIdSchema,
  name: z.string().min(1),
  description: z.string().nullable().optional(),
});

const capabilityScopeFields = {
  capabilityCatalog: z.literal(true).optional(),
  applicationScoped: z.literal(true).optional(),
};

const recoverDurableTurnBodySchema = z.strictObject({
  ...capabilityScopeFields,
  priorityCapabilityIds: z.array(capabilitySelectionIdSchema).optional(),
  capabilityGeneration: capabilityGeneration.optional(),
  mcpGeneration: capabilityGeneration.optional(),
  capabilities: z.array(runnerCapabilitySchema).default([]),
  mcpServers: z.array(runtimeMcpServerSchema).max(30).default([]),
  environment: runnerEnvironmentSchema,
  ownerId: uuid,
  harness: aiHarnessKindSchema,
  projectionTurnId: uuid,
  expectedRuntimeGeneration: uuid,
  collaborationMode: z.enum(["default", "plan"]),
  organizationMemoryEnabled: z.boolean().optional(),
  operationFingerprint: capabilityGeneration,
  readableAttachmentPaths: z.array(z.string().min(1).max(4096).refine(value =>
    path.isAbsolute(value) && !value.includes("\0") && value === path.resolve(value),
  )),
  appServerProcessLimit: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  model: modelIdentifierSchema,
  reasoningEffort: reasoningEffortSchema,
  modelProvider: runnerModelProviderRuntimeSchema,
}).superRefine((body, context) => {
  if (body.capabilityCatalog && (body.collaborationMode !== "default" || !body.capabilityGeneration ||
      !body.mcpGeneration || !body.priorityCapabilityIds)) {
    context.addIssue({ code: "custom", message: "invalid_capability_scope" });
  }
  validateAuthorizedRuntime(body, context);
});

const modelTransitionSourceSchema = z.strictObject({
  model: modelIdentifierSchema,
  provider: runnerModelProviderRuntimeSchema,
});

function validateModelTransitionSource(
  body: {
    model: string;
    modelTransitionSource?:
      | z.infer<typeof modelTransitionSourceSchema>
      | undefined;
  },
  context: z.RefinementCtx,
): void {
  if (body.modelTransitionSource?.model === body.model) {
    context.addIssue({
      code: "custom",
      path: ["modelTransitionSource", "model"],
      message: "model_transition_source_must_differ",
    });
  }
}

type AuthorizedRuntimeBody = {
  capabilities: Array<z.infer<typeof runnerCapabilitySchema>>;
  mcpServers: Array<z.infer<typeof runtimeMcpServerSchema>>;
  environment: Record<string, string>;
};

function validateAuthorizedRuntime(
  body: AuthorizedRuntimeBody,
  context: z.RefinementCtx,
): void {
  const mappedSources: string[] = [];
  for (const [index, capability] of body.capabilities.entries()) {
    if (
      capability.name.length > 64 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(capability.name)
    ) {
      context.addIssue({
        code: "custom",
        path: ["capabilities", index, "name"],
        message:
          capability.type === "skill"
            ? "skill_name_invalid"
            : "plugin_name_invalid",
      });
    }
    const mappings = Object.entries(capability.credentialEnvironment ?? {});
    if (mappings.length > 0 && capability.type !== "plugin") {
      context.addIssue({
        code: "custom",
        path: ["capabilities", index, "credentialEnvironment"],
        message: "credential_environment_requires_plugin",
      });
    }
    for (const [name, source] of mappings) {
      if (isReservedPluginEnvironmentKey(name)) {
        context.addIssue({
          code: "custom",
          path: ["capabilities", index, "credentialEnvironment", name],
          message: "credential_environment_target_is_reserved",
        });
      }
      mappedSources.push(source);
    }
  }
  mappedSources.push(...body.mcpServers.flatMap(runtimeMcpCredentialSources));
  if (new Set(mappedSources).size !== mappedSources.length) {
    context.addIssue({
      code: "custom",
      path: ["capabilities"],
      message: "credential_environment_source_must_be_capability_scoped",
    });
  }
  const suppliedSources = Object.keys(body.environment).sort();
  const requiredSources = [...mappedSources].sort();
  if (JSON.stringify(suppliedSources) !== JSON.stringify(requiredSources)) {
    context.addIssue({
      code: "custom",
      path: ["environment"],
      message: "credential_environment_sources_do_not_match",
    });
  }
}

export const startTurnBodySchema = z
  .strictObject({
    ...capabilityScopeFields,
    harness: aiHarnessKindSchema.default(DEFAULT_AI_HARNESS),
    ownerId: uuid,
    projectionTurnId: uuid,
    appServerProcessLimit: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    operationKind: z.enum(["turn", "compact"]).default("turn"),
    eventProjectionTurnId: uuid.optional(),
    expectedRuntimeGeneration: uuid,
    capabilityGeneration,
    mcpGeneration: capabilityGeneration.default(emptyMcpGeneration),
    codexThreadId: z.string().min(1).nullable().optional(),
    forkFromCodexTurnId: z.string().min(1).optional(),
    goal: turnGoalSchema.optional(),
    collaborationMode: z.enum(["default", "plan"]).default("default"),
    modelTransitionSource: modelTransitionSourceSchema.optional(),
    context: z.strictObject({
      userInput: z.string(),
      conversationHistory: z.string().min(1).max(maxHarnessTextCharacters).optional(),
      approvedPlanImplementation: z.literal(true).optional(),
      approvedPlanText: z.string().trim().min(1).max(maxHarnessTextCharacters).optional(),
      requireFinalResponse: z.boolean().optional(),
      automationExecution: z.literal(true).optional(),
      organizationMemoryEnabled: z.boolean().optional(),
      applicationInstructions: z.string().min(1).max(20_000).optional(),
      selectedKnowledgeBases: runnerKnowledgeBaseSelectionSchema.optional(),
      officeSelectionContext: z.string().min(1).max(1_000_000).optional(),
      attachments: z.array(
        z.strictObject({
          filename: z.string().min(1),
          homeRelativePath: z.string().min(1).refine(value => !path.isAbsolute(value) && !value.includes("\0") && value.split("/").every(part => part !== "..")),
        }),
      ),
      priorityPlugins: z.array(turnStartPriorityCapabilitySchema),
      prioritySkills: z.array(turnStartPriorityCapabilitySchema),
    }),
    capabilities: z.array(runnerCapabilitySchema),
    mcpServers: z.array(runtimeMcpServerSchema).max(30).default([]),
    environment: runnerEnvironmentSchema,
    model: modelIdentifierSchema,
    reasoningEffort: reasoningEffortSchema,
    modelProvider: runnerModelProviderRuntimeSchema,
  })
  .superRefine((body, context) => {
    if (body.context.approvedPlanText !== undefined && !body.context.approvedPlanImplementation) {
      context.addIssue({ code: "custom", path: ["context", "approvedPlanText"], message: "approved_plan_text_requires_harness_implementation" });
    }
    if (
      (body.operationKind === "compact" &&
        (aiHarnessCapabilities(body.harness).compact !== "native" || body.collaborationMode !== "default")) ||
      body.eventProjectionTurnId ||
      body.codexThreadId || body.forkFromCodexTurnId || body.modelTransitionSource ||
      (body.goal && (body.collaborationMode === "plan" || aiHarnessCapabilities(body.harness).goal === "unsupported")) ||
      ((body.collaborationMode === "plan" || body.context.approvedPlanImplementation) && aiHarnessCapabilities(body.harness).plan === "unsupported") ||
      body.reasoningEffort === "ultra" || (body.harness === "claude" && body.reasoningEffort === "minimal") ||
      body.modelProvider.memoryExtraction ||
      (body.capabilityCatalog && (body.collaborationMode !== "default" || body.operationKind !== "turn")) ||
      (body.operationKind === "turn" && body.context.userInput.trim().length === 0 && body.context.attachments.length === 0) ||
      body.context.userInput.length > maxHarnessTextCharacters ||
      (body.context.approvedPlanImplementation && !body.context.approvedPlanText)
    ) {
      context.addIssue({ code: "custom", path: ["harness"], message: "harness_turn_context_unsupported" });
    }
    validateAuthorizedRuntime(body, context);
    validateModelTransitionSource(body, context);
    if (body.modelTransitionSource && !body.codexThreadId) {
      context.addIssue({
        code: "custom",
        path: ["modelTransitionSource"],
        message: "model_transition_requires_codex_thread",
      });
    }
    if (body.operationKind === "compact") {
      if (body.modelTransitionSource) {
        context.addIssue({
          code: "custom",
          path: ["modelTransitionSource"],
          message: "compact_cannot_transition_model",
        });
      }
      if (body.goal) {
        context.addIssue({
          code: "custom",
          path: ["goal"],
          message: "compact_cannot_start_goal",
        });
      }
      if (body.forkFromCodexTurnId) {
        context.addIssue({
          code: "custom",
          path: ["forkFromCodexTurnId"],
          message: "compact_cannot_fork",
        });
      }
      if (
        body.context.userInput !== "" ||
        body.context.attachments.length > 0 ||
        body.context.priorityPlugins.length > 0 ||
        body.context.prioritySkills.length > 0 ||
        body.context.approvedPlanImplementation ||
        body.context.requireFinalResponse ||
        body.context.automationExecution ||
        body.context.organizationMemoryEnabled ||
        body.context.applicationInstructions ||
        body.context.officeSelectionContext ||
        (body.context.selectedKnowledgeBases?.length ?? 0) !== 0
      ) {
        context.addIssue({
          code: "custom",
          path: ["context"],
          message: "compact_requires_empty_context",
        });
      }
    }
    if (body.context.approvedPlanImplementation) {
      if (body.collaborationMode !== "default") {
        context.addIssue({
          code: "custom",
          path: ["collaborationMode"],
          message: "approved_plan_implementation_requires_default_mode",
        });
      }
      if (body.context.userInput !== "Implement the plan.") {
        context.addIssue({
          code: "custom",
          path: ["context", "userInput"],
          message: "approved_plan_implementation_requires_canonical_input",
        });
      }
      if (body.goal) {
        context.addIssue({
          code: "custom",
          path: ["goal"],
          message: "approved_plan_implementation_cannot_start_goal",
        });
      }
    }
    if (body.forkFromCodexTurnId && !body.codexThreadId) {
      context.addIssue({
        code: "custom",
        path: ["forkFromCodexTurnId"],
        message: "fork_requires_codex_thread",
      });
    }
    const capabilityById = new Map(
      body.capabilities.map((capability) => [capability.id, capability]),
    );
    const priority = [
      ...body.context.priorityPlugins.map((capability) => ({
        ...capability,
        type: "plugin" as const,
      })),
      ...body.context.prioritySkills.map((capability) => ({
        ...capability,
        type: "skill" as const,
      })),
    ];
    if (
      new Set(priority.map((capability) => capability.id)).size !==
      priority.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["context"],
        message: "priority_capability_is_duplicated",
      });
    }
    for (const [index, requested] of priority.entries()) {
      const builtIn = builtInCapabilityDefinitionForId(requested.id);
      if (builtIn) {
        if (
          builtIn.type !== requested.type ||
          builtIn.slug !== requested.name
        ) {
          context.addIssue({
            code: "custom",
            path: ["context", index],
            message: "priority_capability_is_unavailable",
          });
        }
        continue;
      }
      const capability = capabilityById.get(requested.id);
      if (
        !capability ||
        capability.type !== requested.type ||
        capability.name !== requested.name
      ) {
        context.addIssue({
          code: "custom",
          path: ["context", index],
          message: "priority_capability_is_unavailable",
        });
      }
    }
  });

export const reconcileBodySchema = z
  .strictObject({
    ownerId: uuid,
    expectedRuntimeGeneration: uuid,
    capabilityGeneration,
    mcpGeneration: capabilityGeneration.default(emptyMcpGeneration),
    codexThreadId: z.string().min(1),
    codexTurnId: z.string().min(1),
    projectionTurnId: uuid,
    taskKind: z.enum(["turn", "goal", "compact"]),
    collaborationMode: z.enum(["default", "plan"]),
    capabilities: z.array(runnerCapabilitySchema),
    mcpServers: z.array(runtimeMcpServerSchema).max(30).default([]),
    environment: runnerEnvironmentSchema,
    model: modelIdentifierSchema,
    modelTransitionSource: modelTransitionSourceSchema.optional(),
    reasoningEffort: reasoningEffortSchema,
    modelProvider: runnerModelProviderRuntimeSchema,
  })
  .superRefine((body, context) => {
    validateAuthorizedRuntime(body, context);
    validateModelTransitionSource(body, context);
  });

const goalRuntimeFields = {
  ownerId: uuid,
  expectedRuntimeGeneration: uuid,
  capabilityGeneration,
  mcpGeneration: capabilityGeneration.default(emptyMcpGeneration),
  codexThreadId: z.string().min(1),
  projectionTurnId: uuid,
  capabilities: z.array(runnerCapabilitySchema),
  mcpServers: z.array(runtimeMcpServerSchema).max(30).default([]),
  environment: runnerEnvironmentSchema,
  model: modelIdentifierSchema,
  reasoningEffort: reasoningEffortSchema,
  modelProvider: runnerModelProviderRuntimeSchema,
};
export const goalRuntimeBodySchema = z
  .strictObject(goalRuntimeFields)
  .superRefine(validateAuthorizedRuntime);
export const goalClearBodySchema = z.strictObject({
  ownerId: uuid,
  expectedRuntimeGeneration: uuid,
  codexThreadId: z.string().min(1),
  projectionTurnId: uuid,
  model: modelIdentifierSchema,
  reasoningEffort: reasoningEffortSchema,
  modelProvider: runnerModelProviderRuntimeSchema,
});
export const forkThreadBodySchema = z.strictObject({
  ...goalClearBodySchema.omit({ codexThreadId: true }).shape,
  sourceConversationId: uuid,
  sourceCodexThreadId: z.string().min(1).max(240),
  throughCodexTurnId: z.string().min(1).max(240),
});
export const goalSetBodySchema = z
  .strictObject({
    ...goalRuntimeFields,
    objective: z.string().trim().min(1).max(4_000).optional(),
    status: z
      .enum([
        "active",
        "paused",
        "blocked",
        "usageLimited",
        "budgetLimited",
        "complete",
      ])
      .optional(),
    tokenBudget: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .nullable()
      .optional(),
  })
  .superRefine((body, context) => {
    validateAuthorizedRuntime(body, context);
    if (
      body.objective === undefined &&
      body.status === undefined &&
      body.tokenBudget === undefined
    ) {
      context.addIssue({
        code: "custom",
        path: [],
        message: "goal_update_is_empty",
      });
    }
  });

export const confirmRecoveryProjectionBodySchema = z.strictObject({
  ownerId: uuid,
  projectionTurnId: uuid,
  capabilityGeneration,
});

const steerOperationBody = z.strictObject({
  operationId: uuid,
  projectionTurnId: uuid,
  ownerId: uuid,
  text: z.string().min(1).max(1_000_000),
});
export const steerTurnBodySchema = z.union([
  steerOperationBody.extend({ expectedCodexTurnId: z.string().min(1) }),
  steerOperationBody.extend({
    harness: aiHarnessKindSchema,
    text: z.string().min(1).max(maxHarnessTextCharacters).regex(/\S/u),
  }),
]);

export const sealStartOperationBodySchema = z.strictObject({
  ownerId: uuid,
  expectedRuntimeGeneration: uuid,
});

export const subAgentDetailBodySchema = z.strictObject({
  ...goalClearBodySchema.shape,
  codexThreadId: z.string().min(1).max(240),
  codexTurnId: z.string().min(1).max(240),
  authorizedAgentKeys: runnerCodexAgentKeysSchema,
  agentKey: runnerCodexAgentKeySchema,
});

export const subAgentSummariesBodySchema = subAgentDetailBodySchema.omit({
  agentKey: true,
});

export const stdioMcpProbeBodySchema = z.strictObject({
  ownerId: uuid,
  command: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .refine((value) => !value.includes("\0")),
  args: z
    .array(
      z
        .string()
        .max(4_096)
        .refine((value) => !value.includes("\0")),
    )
    .max(128),
  environment: z
    .record(
      environmentKey,
      z
        .string()
        .max(64 * 1_024)
        .refine((value) => !value.includes("\0")),
    )
    .refine(
      (value) =>
        Object.keys(value).length <= 64 &&
        Object.keys(value).every((key) => !isReservedStdioEnvironmentKey(key)),
    ),
  timeoutMs: z.number().int().min(STDIO_MCP_PROBE_MIN_TIMEOUT_MS).max(STDIO_MCP_PROBE_MAX_TIMEOUT_MS),
});

function isReservedStdioEnvironmentKey(key: string): boolean {
  const upper = key.toUpperCase();
  return (
    [
      "PATH",
      "HOME",
      "LOGNAME",
      "USER",
      "SHELL",
      "BASH_ENV",
      "NODE_OPTIONS",
      "NODE_PATH",
      "LD_PRELOAD",
      "OPENAI_API_KEY",
      "CODEX_API_KEY",
      "AZURE_OPENAI_API_KEY",
    ].includes(upper) ||
    upper.startsWith("LINKSENSE_") ||
    upper.startsWith("CODEX_") ||
    upper.startsWith("DYLD_") ||
    upper.startsWith("NPM_CONFIG_") ||
    upper.startsWith("PNPM_") ||
    upper.startsWith("COREPACK_")
  );
}

function isReservedPluginEnvironmentKey(key: string): boolean {
  return (
    [
      "PATH",
      "HOME",
      "TMPDIR",
      "USER",
      "SHELL",
      "BASH_ENV",
      "NODE_OPTIONS",
      "NODE_PATH",
      "LD_PRELOAD",
      "OPENAI_API_KEY",
      "CODEX_API_KEY",
      "AZURE_OPENAI_API_KEY",
    ].includes(key) ||
    key.startsWith("LINKSENSE_") ||
    key.startsWith("CODEX_") ||
    key.startsWith("DYLD_")
  );
}

export const runnerServerTesting = {
  confirmRecoveryProjectionBodySchema,
  reconcileBodySchema,
  goalRuntimeBodySchema,
  goalClearBodySchema,
  goalSetBodySchema,
  resolveHealthRoots,
  sealStartOperationBodySchema,
  startTurnBodySchema,
  stdioMcpProbeBodySchema,
  subAgentDetailBodySchema,
  subAgentSummariesBodySchema,
};

export function buildRunnerServer(
  config: RunnerConfig,
  pool: AppServerProcessPool,
  workspaceManager: WorkspaceManager,
  ownerRegistry = new ConversationOwnerRegistry(
    config.LINKSENSE_RUNNER_MODE === "worker"
      ? config.LINKSENSE_WORKER_OWNER_ID
      : undefined,
  ),
  ensureUserRuntime?: (ownerId: string) => Promise<void>,
  userProcessCount: () => Promise<number> = async () => 0,
  publicEventSink?: Pick<RunnerEventSink, "publishBatch" | "stopConversationDelivery">,
  harnessRuntimes: Partial<Record<AiHarnessKind, HarnessRuntime>> = {},
  modelGateway?: { readonly baseUrl: string; readonly issueLease?: ModelGatewayRuntime["issueLease"] },
  sandboxChannelOptions?: Pick<
    HarnessSandboxChannelOptions,
    "processIdentity" | "runtimeEnvironmentForOwner"
  >,
) {
  const alternatives = Object.values(harnessRuntimes);
  const alternativeProcessCount = () => alternatives.reduce((total, runtime) => total + runtime.size, 0);
  const app = Fastify({
    logController: new RunnerLogController({
      disableRequestLogging: (request) => /[?&]download_token=/u.test(request.url),
    }),
    logger: createLoggerOptions(),
  });
  app.decorateRequest(requestAiHarness, DEFAULT_AI_HARNESS);
  const sandboxChannel = attachHarnessSandboxChannel(app.server, {
    sharedSecret: config.LINKSENSE_RUNNER_SHARED_SECRET,
    sharedSecretIsOwnerScoped: config.LINKSENSE_RUNNER_MODE === "worker",
    getTurnScope: conversationId => {
      const scope = durableTurnScopes.get(conversationId);
      return scope?.lease ? scope : undefined;
    },
    workspaceManager,
    ...(modelGateway ? { modelGatewayBaseUrl: modelGateway.baseUrl } : {}),
    ...(sandboxChannelOptions?.processIdentity
      ? { processIdentity: sandboxChannelOptions.processIdentity }
      : {}),
    ...(sandboxChannelOptions?.runtimeEnvironmentForOwner
      ? { runtimeEnvironmentForOwner: sandboxChannelOptions.runtimeEnvironmentForOwner }
      : {}),
    logger: app.log,
  });
  app.addHook("onClose", async () => {
    await sandboxChannel.close();
  });
  const harnessForRequest = (request: FastifyRequest) => request.getDecorator<AiHarnessKind>(requestAiHarness);
  const startOperationRuntime = (request: FastifyRequest) => {
    const harness = harnessForRequest(request);
    return harnessRuntimes[harness];
  };
  const withClosedConversation = (conversationId: string, action: () => Promise<void>) => {
    const run = alternatives.reduceRight<() => Promise<void>>(
      (next, runtime) => () => runtime.withIdleConversation(conversationId, next),
      async () => {
        await pool.closeConversation(conversationId);
        await action();
      },
    );
    return run();
  };
  const healthRoots = resolveHealthRoots(config);
  const onDemand = config.LINKSENSE_AGENT_PACKAGES;
  const packagePresent = createAgentPackageProbe(config.CODEX_BIN);

  app.addHook("onRequest", async (request, reply) => {
    if (
      request.url === "/health/live" ||
      request.url.startsWith("/mcp-file-service/") ||
      request.url.startsWith("/mcp-interactive-form/") ||
      request.url.startsWith("/mcp-image-generation/") ||
      request.url.startsWith("/mcp-knowledge-service/") ||
      request.url.startsWith("/mcp-skill-creator/") ||
      request.url.startsWith("/mcp-skills/") ||
      request.url.startsWith("/mcp-application-builder/") ||
      request.url.startsWith("/mcp-web-site/") ||
      request.url.startsWith("/mcp-web-search/") ||
      request.url.startsWith("/mcp-current-user/") ||
      request.url.startsWith("/mcp-automations/") ||
      request.url.startsWith("/mcp-web-sites/") ||
      request.url.startsWith("/mcp-connections/") ||
      request.url.startsWith("/mcp-user/")
    )
      return;
    const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token || !safeEqual(token, config.LINKSENSE_RUNNER_SHARED_SECRET)) {
      return reply.code(401).send({ error_code: "RUNNER_UNAUTHORIZED" });
    }
  });

  app.addHook("preHandler", async (request, reply) => {
    const match = request.url.match(
      /^\/conversations\/([0-9a-f-]{36})(?:\/|$)/iu,
    );
    if (!match) return;
    const conversationId = uuid.safeParse(match[1]);
    const ownerHeader = request.headers["x-linksense-owner-id"];
    const ownerId = uuid.safeParse(
      Array.isArray(ownerHeader) ? ownerHeader[0] : ownerHeader,
    );
    if (!conversationId.success || !ownerId.success) {
      return reply.code(403).send({ error_code: "RUNNER_OWNER_REQUIRED" });
    }
    const requestedHarness = aiHarnessKindSchema.optional().safeParse(request.headers[runtimeAiHarnessHeader]);
    if (!requestedHarness.success) return reply.code(400).send({ error_code: RUNNER_HARNESS_MISMATCH });
    const route = request.routeOptions.url ?? "";
    const durable = route.startsWith("/conversations/:conversationId/turns/durable/") ||
      route.startsWith("/conversations/:conversationId/internal/durable/mcp/");
    const steer = route.startsWith("/conversations/:conversationId/turns/steer");
    const harness = requestedHarness.data ?? DEFAULT_AI_HARNESS;
    if (steer && aiHarnessCapabilities(harness).steer !== "native") {
      return reply.code(409).send({ error_code: "AI_HARNESS_UNSUPPORTED" });
    }
    request.setDecorator(requestAiHarness, harness);
    const workspace = userWorkspacePathSchema.optional().safeParse(request.headers[runtimeWorkspaceHeader]);
    if (!workspace.success) return reply.code(400).send({ error_code: "RUNNER_WORKSPACE_INVALID" });
    if (durable) {
      const serviceSession = uuid.optional().safeParse(request.headers[runtimeServiceSessionHeader]);
      if (!serviceSession.success || (serviceSession.data !== undefined && serviceSession.data !== config.LINKSENSE_SERVICE_SESSION_ID)) {
        return reply.code(403).send({ error_code: "RUNNER_OWNER_MISMATCH" });
      }
    }
    const bodyOwner =
      request.body &&
      typeof request.body === "object" &&
      "ownerId" in request.body
        ? uuid.safeParse((request.body as { ownerId?: unknown }).ownerId)
        : null;
    if (bodyOwner && (!bodyOwner.success || bodyOwner.data !== ownerId.data)) {
      return reply.code(403).send({ error_code: "RUNNER_OWNER_MISMATCH" });
    }
    try {
      ownerRegistry.assertAndBind(conversationId.data, ownerId.data);
      workspaceManager.bindOwner(conversationId.data, ownerId.data);
      if (!durable && workspace.data !== undefined) workspaceManager.bindWorkspace(conversationId.data, workspace.data);
    } catch (error) {
      if (
        error instanceof ConversationOwnerMismatchError ||
        error instanceof WorkspaceOwnerMismatchError
      ) {
        return reply.code(403).send({ error_code: "RUNNER_OWNER_MISMATCH" });
      }
      throw error;
    }
  });

  const publicKnowledgeRuntime = registerPublicKnowledgeRuntime(app, config, workspaceManager, publicEventSink);

  app.get(
    "/health/live",
    { logLevel: "warn" },
    async () => ({ status: "available" }),
  );

  app.get("/personalization", async (request, reply) => {
    const ownerId = parseOwnerIdHeader(request.headers["x-linksense-owner-id"]);
    if (!ownerId) {
      return reply.code(403).send({ error_code: "RUNNER_OWNER_REQUIRED" });
    }
    try {
      await ensureUserRuntime?.(ownerId);
      const settings = await workspaceManager.getPersonalization(ownerId);
      return personalizationSettingsSchema.parse({
        custom_instructions: settings.custom_instructions,
        memories_enabled: settings.memories_enabled,
        show_reasoning: settings.show_reasoning,
        task_auto_naming: settings.task_auto_naming,
        ...(settings.sensitive_data ? { sensitive_data: settings.sensitive_data } : {}),
      });
    } catch (error) {
      request.log.error(
        { errorClass: error instanceof Error ? error.name : "unknown" },
        "personalization read failed",
      );
      return reply
        .code(503)
        .send({ error_code: "RUNNER_PERSONALIZATION_UNAVAILABLE" });
    }
  });

  app.patch("/personalization", async (request, reply) => {
    const ownerId = parseOwnerIdHeader(request.headers["x-linksense-owner-id"]);
    const update = updatePersonalizationSettingsSchema.safeParse(request.body);
    if (!ownerId) {
      return reply.code(403).send({ error_code: "RUNNER_OWNER_REQUIRED" });
    }
    if (!update.success) {
      return reply
        .code(400)
        .send({ error_code: "RUNNER_PERSONALIZATION_INVALID" });
    }
    try {
      await ensureUserRuntime?.(ownerId);
      const settings = await workspaceManager.updatePersonalization(
        ownerId,
        update.data,
      );
      if (
        update.data.custom_instructions !== undefined ||
        update.data.memories_enabled !== undefined
      ) {
        await pool.refreshOwnerPersonalization(ownerId);
      }
      return personalizationSettingsSchema.parse({
        custom_instructions: settings.custom_instructions,
        memories_enabled: settings.memories_enabled,
        show_reasoning: settings.show_reasoning,
        task_auto_naming: settings.task_auto_naming,
        ...(settings.sensitive_data ? { sensitive_data: settings.sensitive_data } : {}),
      });
    } catch (error) {
      request.log.error(
        { errorClass: error instanceof Error ? error.name : "unknown" },
        "personalization update failed",
      );
      return reply
        .code(503)
        .send({ error_code: "RUNNER_PERSONALIZATION_UNAVAILABLE" });
    }
  });

  app.post("/personalization/memories/reset", async (request, reply) => {
    const ownerId = parseOwnerIdHeader(request.headers["x-linksense-owner-id"]);
    if (!ownerId) {
      return reply.code(403).send({ error_code: "RUNNER_OWNER_REQUIRED" });
    }
    try {
      await ensureUserRuntime?.(ownerId);
      await pool.resetOwnerMemories(ownerId);
      return { reset: true };
    } catch (error) {
      request.log.error(
        { errorClass: error instanceof Error ? error.name : "unknown" },
        "native memory reset failed",
      );
      return reply
        .code(503)
        .send({ error_code: "RUNNER_MEMORY_RESET_UNAVAILABLE" });
    }
  });

  app.route<{
    Params: { conversationId: string; serverId: string };
  }>({
    method: ["GET", "POST", "DELETE"],
    url: "/mcp-user/:conversationId/:serverId",
    handler: async (request, reply) => {
      const conversationId = uuid.safeParse(request.params.conversationId);
      const serverId = uuid.safeParse(request.params.serverId);
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!conversationId.success || !serverId.success || !token) {
        return reply.code(403).send({ error_code: "MCP_PROXY_FORBIDDEN" });
      }
      const target = pool.resolveUserMcpProxyTarget(
        conversationId.data,
        serverId.data,
        token,
      );
      if (!target) {
        return reply.code(403).send({ error_code: "MCP_PROXY_FORBIDDEN" });
      }
      try {
        await proxyUserMcpHttpRequest(target, request, reply);
        return reply;
      } catch (error) {
        if (reply.sent) return reply;
        const code =
          error instanceof UserMcpProxyRequestError
            ? error.code
            : "UPSTREAM_UNAVAILABLE";
        return reply.code(502).send({
          error_code:
            code === "DESTINATION_FORBIDDEN"
              ? "MCP_DESTINATION_FORBIDDEN"
              : "MCP_UPSTREAM_UNAVAILABLE",
        });
      }
    },
  });

  app.post("/mcp/stdio/probe", async (request, reply) => {
    const parsed = stdioMcpProbeBodySchema.safeParse(request.body);
    const ownerHeader = request.headers["x-linksense-owner-id"];
    const ownerId = uuid.safeParse(
      Array.isArray(ownerHeader) ? ownerHeader[0] : ownerHeader,
    );
    if (
      !parsed.success ||
      !ownerId.success ||
      parsed.data.ownerId !== ownerId.data
    ) {
      return reply.code(400).send({ error_code: "MCP_STDIO_PROBE_INVALID" });
    }
    try {
      return await pool.probeStdioMcp(parsed.data);
    } catch (error) {
      request.log.warn(
        { errorClass: error instanceof Error ? error.name : "unknown" },
        "personal STDIO MCP connection test failed",
      );
      return reply
        .code(502)
        .send({ error_code: "MCP_STDIO_CONNECTION_FAILED" });
    }
  });

  app.get("/health/state", { logLevel: "warn" }, async (_request, reply) => {
    const checkedAt = new Date().toISOString();
    const [workspace, codexHome] = await Promise.all([
      probeDirectories(
        [healthRoots.workspace, healthRoots.control],
        "WORKSPACE_ROOT_UNAVAILABLE",
      ),
      probeDirectory(healthRoots.codexHome, "CODEX_HOME_ROOT_UNAVAILABLE"),
    ]);
    const available =
      workspace.status === "available" && codexHome.status === "available";
    const response = {
      status: available ? ("available" as const) : ("unavailable" as const),
      checked_at: checkedAt,
      workspace: { ...workspace, checked_at: checkedAt },
      codex_home: { ...codexHome, checked_at: checkedAt },
      turn_start_contract_version: TURN_START_CONTRACT_VERSION,
      user_processes: await userProcessCount(),
      running_turns: pool.runningCount + publicKnowledgeRuntime.size + alternativeProcessCount(),
      app_server_processes: pool.size + publicKnowledgeRuntime.size + alternativeProcessCount(),
    };
    return available ? response : reply.code(503).send(response);
  });

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-file-service/:conversationId/view-image",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!token) return reply.code(401).send({ code: "FILE_SERVICE_FORBIDDEN" });
      const body = harnessImageRequestSchema.pick({ workspaceRelativePath: true }).parse(request.body);
      try {
        return await pool.viewHarnessImage(conversationId, token, body.workspaceRelativePath);
      } catch (error) {
        if (error instanceof FileServiceRequestError) return reply.code(error.statusCode).send({ code: error.code });
        return reply.code(404).send({ code: "NOT_FOUND" });
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-file-service/:conversationId/register-artifact",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!token)
        return reply.code(401).send({ code: "FILE_SERVICE_FORBIDDEN" });
      const body = mcpArtifactBodySchema.parse(request.body);
      try {
        return await pool.registerArtifact(conversationId, token, {
          workspaceRelativePath: body.workspaceRelativePath,
          displayName: body.displayName,
          ...(body.mimeType ? { mimeType: body.mimeType } : {}),
          ...(body.artifactKind ? { artifactKind: body.artifactKind } : {}),
          ...(body.webRootRelativePath ? { webRootRelativePath: body.webRootRelativePath } : {}),
        });
      } catch (error) {
        const failure =
          error instanceof FileServiceRequestError
            ? error
            : new FileServiceRequestError(
                "ARTIFACT_REGISTRATION_UNAVAILABLE",
                true,
                503,
              );
        request.log.warn(
          {
            conversationId,
            reasonCode: failure.code,
            retryable: failure.retryable,
          },
          "artifact registration request rejected",
        );
        return reply.code(failure.statusCode).send({
          code: failure.code,
          retryable: failure.retryable,
          ...(failure.artifactId && { artifact_id: failure.artifactId }),
        });
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-interactive-form/:conversationId/request",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!token) {
        return reply.code(401).send({
          code: "INTERACTIVE_FORM_FORBIDDEN",
          retryable: false,
        });
      }
      const body = interactiveFormRequestSchema.parse(request.body);
      const controller = new AbortController();
      const abortRequest = () => controller.abort();
      const abortDisconnectedReply = () => {
        if (!reply.raw.writableEnded) controller.abort();
      };
      request.raw.once("aborted", abortRequest);
      reply.raw.once("close", abortDisconnectedReply);
      try {
        const runtime = alternatives.find(candidate => candidate.hasActiveConversation(conversationId));
        return runtime
          ? await runtime.requestUserForm(conversationId, token, body, controller.signal)
          : await pool.requestUserForm(conversationId, token, body, controller.signal);
      } catch (error) {
        const failure =
          error instanceof InteractiveFormRequestError
            ? error
            : new InteractiveFormRequestError(
                "INTERACTIVE_FORM_UNAVAILABLE",
                true,
                503,
              );
        request.log.warn(
          {
            conversationId,
            reasonCode: failure.code,
            retryable: failure.retryable,
          },
          "interactive form request rejected",
        );
        return reply.code(failure.statusCode).send({
          code: failure.code,
          retryable: failure.retryable,
        });
      } finally {
        request.raw.off("aborted", abortRequest);
        reply.raw.off("close", abortDisconnectedReply);
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/conversations/:conversationId/user-input/respond",
    async (request, reply) => {
      const conversationId = uuid.safeParse(request.params.conversationId);
      const ownerHeader = request.headers["x-linksense-owner-id"];
      const ownerId = uuid.safeParse(Array.isArray(ownerHeader) ? ownerHeader[0] : ownerHeader);
      const body = respondUserInputBodySchema.safeParse(request.body);
      if (!conversationId.success || !ownerId.success || !body.success) {
        return reply.code(400).send({ error_code: "VALIDATION_ERROR" });
      }
      try {
        const runtime = alternatives.find(candidate => candidate.hasActiveConversation(conversationId.data));
        if (runtime) {
          return await runtime.respondUserInputRequest({
            conversationId: conversationId.data,
            ownerId: ownerId.data,
            requestId: body.data.requestId,
            turnId: body.data.turnId,
            itemId: body.data.itemId,
            response: body.data.response,
          });
        }
        return await pool.respondUserInputRequest({
          conversationId: conversationId.data,
          ownerId: ownerId.data,
          requestId: body.data.requestId,
          codexThreadId: body.data.codexThreadId ?? body.data.turnId,
          codexTurnId: body.data.codexTurnId ?? body.data.turnId,
          itemId: body.data.itemId,
          response: body.data.response,
        });
      } catch (error) {
        if (error instanceof UserInputRequestUnavailableError) {
          return reply.code(409).send({ error_code: "USER_INPUT_REQUEST_UNAVAILABLE" });
        }
        throw error;
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-interactive-form/:conversationId/event",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!token) {
        return reply.code(401).send({
          code: "APPLICATION_CUSTOM_EVENT_FORBIDDEN",
          retryable: false,
        });
      }
      try {
        return await pool.emitInteractiveApplicationEvent(
          conversationId,
          token,
          mcpInteractiveApplicationEventBodySchema.parse(request.body),
        );
      } catch {
        return reply.code(400).send({
          code: "APPLICATION_CUSTOM_EVENT_INVALID",
          retryable: true,
        });
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-image-generation/:conversationId/generate",
    { bodyLimit: imageEditingLimits.requestBodyBytes },
    async (request, reply) => {
      const conversationId = request.params.conversationId;
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!token) {
        return reply.code(401).send({
          code: "IMAGE_GENERATION_FORBIDDEN",
          retryable: false,
        });
      }
      const controller = new AbortController();
      const abortRequest = () => controller.abort();
      const abortDisconnectedReply = () => {
        if (!reply.raw.writableEnded) controller.abort();
      };
      request.raw.once("aborted", abortRequest);
      reply.raw.once("close", abortDisconnectedReply);
      try {
        uuid.parse(conversationId);
        const body = mcpImageGenerationBodySchema.parse(request.body);
        return await pool.generateImage(
          conversationId,
          token,
          body,
          controller.signal,
        );
      } catch (error) {
        const failure =
          error instanceof ImageGenerationRequestError
            ? error
            : error instanceof z.ZodError
              ? new ImageGenerationRequestError("IMAGE_GENERATION_INVALID", false, 400)
              : new ImageGenerationRequestError("INTERNAL_ERROR", false, 500);
        request.log.warn(
          {
            conversationId,
            reasonCode: failure.code,
            retryable: failure.retryable,
            providerCode: failure.providerDetails.provider_code,
            providerRequestId: failure.providerDetails.provider_request_id,
          },
          "image generation request rejected",
        );
        return reply.code(failure.statusCode).send({
          code: failure.code,
          retryable: failure.retryable,
          ...failure.providerDetails,
        });
      } finally {
        request.raw.off("aborted", abortRequest);
        reply.raw.off("close", abortDisconnectedReply);
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-skill-creator/:conversationId/preview",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!token) {
        return reply.code(401).send({
          code: "SKILL_CREATOR_FORBIDDEN",
          retryable: false,
        });
      }
      const body = mcpSkillCreatorPreviewBodySchema.parse(request.body);
      try {
        return await pool.previewSkillZip(conversationId, token, body);
      } catch (error) {
        return sendSkillCreatorFailure(request, reply, conversationId, error);
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-application-builder/:conversationId",
    async (request, reply) => {
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!token) {
        return reply.code(401).send({ code: "APPLICATION_DEVELOPMENT_FORBIDDEN", retryable: false });
      }
      const conversationId = uuid.safeParse(request.params.conversationId);
      const body = applicationBuilderRequestSchema.safeParse(request.body);
      if (!conversationId.success || !body.success) {
        return reply.code(400).send({ code: "APPLICATION_DEVELOPMENT_INVALID", retryable: false });
      }
      try {
        return await pool.applicationBuilder(conversationId.data, token, body.data);
      } catch (error) {
        const failure = error instanceof ApplicationBuilderRequestError
          ? error
          : new ApplicationBuilderRequestError("APPLICATION_DEVELOPMENT_UNAVAILABLE", true, 503);
        request.log.warn({ conversationId: conversationId.data, reasonCode: failure.code }, "application development request rejected");
        return reply.code(failure.statusCode).send({ code: failure.code, retryable: failure.retryable });
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-web-site/:conversationId",
    async (request, reply) => {
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!token) {
        return reply.code(401).send({ code: "WEB_SITE_FORBIDDEN", retryable: false });
      }
      const conversationId = uuid.safeParse(request.params.conversationId);
      const body = webSiteLegacyToolRequestSchema.safeParse(request.body);
      if (!conversationId.success || !body.success) {
        return reply.code(400).send({ code: "WEB_SITE_INVALID", retryable: false });
      }
      try {
        return await pool.webSite(conversationId.data, token, body.data);
      } catch (error) {
        const failure = error instanceof WebSiteRequestError
          ? error
          : new WebSiteRequestError("WEB_SITE_UNAVAILABLE", true, 503);
        request.log.warn({ conversationId: conversationId.data, reasonCode: failure.code }, "web site request rejected");
        return reply.code(failure.statusCode).send({ code: failure.code, retryable: failure.retryable });
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-skill-creator/:conversationId/confirm",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!token) {
        return reply.code(401).send({
          code: "SKILL_CREATOR_FORBIDDEN",
          retryable: false,
        });
      }
      const body = mcpSkillCreatorConfirmBodySchema.parse(request.body);
      try {
        return await pool.confirmSkillInstall(conversationId, token, body);
      } catch (error) {
        return sendSkillCreatorFailure(request, reply, conversationId, error);
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-skills/:conversationId/execute",
    async (request, reply) => {
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "") ?? "";
      if (!token) return reply.code(401).send({ code: "FORBIDDEN", retryable: false });
      const conversationId = uuid.safeParse(request.params.conversationId);
      const body = skillManagementRequestSchema.safeParse(request.body);
      if (!conversationId.success || !body.success) return reply.code(400).send({ code: "VALIDATION_ERROR", retryable: false });
      const controller = new AbortController();
      const abort = () => controller.abort();
      const abortDisconnected = () => { if (!reply.raw.writableEnded) controller.abort(); };
      request.raw.once("aborted", abort);
      reply.raw.once("close", abortDisconnected);
      try {
        return skillManagementResultSchema.parse(await pool.manageSkills(conversationId.data, token, body.data, controller.signal));
      } catch (error) {
        const failure = error instanceof SkillManagementRequestError ? error : new SkillManagementRequestError("INTERNAL_ERROR", false, 503);
        request.log.warn({ conversationId: conversationId.data, reasonCode: failure.code }, "skill management request rejected");
        return reply.code(failure.statusCode).send({ code: failure.code, retryable: false });
      } finally {
        request.raw.off("aborted", abort);
        reply.raw.off("close", abortDisconnected);
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-automations/:conversationId/execute",
    { bodyLimit: AUTOMATION_TOOL_BODY_LIMIT },
    async (request, reply) => {
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "") ?? "";
      if (!token) return reply.code(401).send({ code: "FORBIDDEN", retryable: false });
      const conversationId = uuid.safeParse(request.params.conversationId);
      const body = automationToolRequestSchema.safeParse(request.body);
      if (!conversationId.success || !body.success) return reply.code(400).send({ code: "VALIDATION_ERROR", retryable: false });
      try {
        return await pool.manageAutomation(conversationId.data, token, body.data);
      } catch (error) {
        const failure = error instanceof AutomationRequestError ? error : new AutomationRequestError("INTERNAL_ERROR", true, 503);
        request.log.warn({ conversationId: conversationId.data, reasonCode: failure.code }, "automation request rejected");
        return reply.code(failure.statusCode).send({ code: failure.code, retryable: failure.retryable });
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-web-sites/:conversationId/execute",
    { bodyLimit: WEB_SITE_TOOL_BODY_LIMIT },
    async (request, reply) => {
      const authorization = request.headers.authorization;
      const token = authorization?.match(/^Bearer\s+(\S+)$/iu)?.[1];
      if (!token) return reply.code(401).send({ code: "FORBIDDEN", retryable: false });
      const conversationId = uuid.safeParse(request.params.conversationId);
      const body = webSiteToolRequestSchema.safeParse(request.body);
      if (!conversationId.success || !body.success) return reply.code(400).send({ code: "VALIDATION_ERROR", retryable: false });

      const controller = new AbortController();
      const abort = () => controller.abort();
      const abortDisconnectedReply = () => { if (!reply.raw.writableEnded) abort(); };
      request.raw.once("aborted", abort);
      reply.raw.once("close", abortDisconnectedReply);
      try {
        return await pool.manageWebSite(conversationId.data, token, body.data, controller.signal);
      } catch (error) {
        const failure = error instanceof WebSiteToolRequestError ? error : new WebSiteToolRequestError("INTERNAL_ERROR", 503);
        request.log.warn({ conversationId: conversationId.data, reasonCode: failure.code }, "site management request rejected");
        return reply.code(failure.statusCode).send({
          code: failure.code,
          retryable: failure.statusCode >= 500 && body.data.tool === "list_sites",
        });
      } finally {
        request.raw.off("aborted", abort);
        reply.raw.off("close", abortDisconnectedReply);
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-web-search/:conversationId/search", { bodyLimit: 8_192 }, async (request, reply) => {
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!token) return reply.code(401).send({ code: "WEB_SEARCH_FORBIDDEN", retryable: false });
      const conversationId = uuid.safeParse(request.params.conversationId);
      const body = webSearchRequestSchema.safeParse(request.body);
      if (!conversationId.success || !body.success) return reply.code(400).send({ code: "WEB_SEARCH_INVALID", retryable: false });
      const controller = new AbortController();
      const abort = () => controller.abort();
      const onClose = () => { if (!reply.raw.writableEnded) abort(); };
      request.raw.once("aborted", abort);
      reply.raw.once("close", onClose);
      try {
        return await pool.searchWeb(conversationId.data, token, body.data, controller.signal);
      } catch (error) {
        const failure = error instanceof WebSearchRequestError ? error : new WebSearchRequestError("WEB_SEARCH_UNAVAILABLE");
        request.log.warn({ conversationId: conversationId.data, reasonCode: failure.code }, "web search request rejected");
        return reply.code(failure.statusCode).send({ code: failure.code, retryable: failure.retryable });
      } finally {
        request.raw.off("aborted", abort);
        reply.raw.off("close", onClose);
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-current-user/:conversationId/info",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!token) {
        return reply.code(401).send({
          code: "CURRENT_USER_FORBIDDEN",
          retryable: false,
        });
      }
      try {
        return await pool.getCurrentUserInfo(conversationId, token);
      } catch (error) {
        const failure =
          error instanceof CurrentUserInfoRequestError
            ? error
            : new CurrentUserInfoRequestError(
                "CURRENT_USER_UNAVAILABLE",
                true,
                503,
              );
        request.log.warn(
          {
            conversationId,
            reasonCode: failure.code,
            retryable: failure.retryable,
          },
          "current user info request rejected",
        );
        return reply.code(failure.statusCode).send({
          code: failure.code,
          retryable: failure.retryable,
        });
      }
    },
  );

  app.post<{ Params: { conversationId: string; harness: string } }>(
    "/mcp-current-user/:conversationId/capabilities/:harness",
    async (request, reply) => {
      const token = request.headers.authorization?.match(/^Bearer ([\w-]{43})$/u)?.[1];
      const conversation = uuid.safeParse(request.params.conversationId);
      const harness = aiHarnessKindSchema.safeParse(request.params.harness);
      const parsed = capabilityRequest.safeParse(request.body);
      if (!token || !conversation.success || !harness.success || !parsed.success) {
        return reply.code(403).send({ code: "CAPABILITY_FORBIDDEN" });
      }
      const runtime = harnessRuntimes[harness.data];
      const controller = new AbortController();
      const abort = () => controller.abort();
      reply.raw.once("close", abort);
      try {
        const scope = durableTurnScopes.get(conversation.data);
        if (scope && (!scope.lease || scope.harness !== harness.data)) {
          return reply.code(403).send({ code: "CAPABILITY_FORBIDDEN" });
        }
        const result = await runtime?.executeCapability(
          conversation.data, token, parsed.data, controller.signal, scope?.fence?.ownerLeaseEpoch,
        );
        if (!result) return reply.code(403).send({ code: "CAPABILITY_FORBIDDEN" });
        return reply.header("cache-control", "no-store").send(result);
      } finally {
        reply.raw.off("close", abort);
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>("/conversations/:conversationId/browser", async (request, reply) => {
    const conversationId = uuid.safeParse(request.params.conversationId);
    const ownerId = uuid.safeParse(request.headers["x-linksense-owner-id"]);
    const body = browserPanelRequestSchema.safeParse(request.body);
    if (!conversationId.success || !ownerId.success || !body.success) return reply.code(400).send({ error_code: "VALIDATION_ERROR" });
    try {
      const runtime = harnessRuntimes[harnessForRequest(request)];
      if (!runtime) throw new BrowserPanelError("BROWSER_PANEL_UNAVAILABLE");
      return await runtime.browserPanel(conversationId.data, ownerId.data, body.data);
    }
    catch (error) { return reply.code(409).send({ error_code: error instanceof BrowserPanelError ? error.code : "BROWSER_PANEL_UNAVAILABLE" }); }
  });

  app.post<{ Params: { conversationId: string } }>("/mcp-current-user/:conversationId/stop-monitor", async (request, reply) => {
    const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
    const conversationId = uuid.safeParse(request.params.conversationId);
    if (!token) return reply.code(401).send({ code: "FORBIDDEN", retryable: false });
    if (!conversationId.success || !z.strictObject({}).safeParse(request.body).success) return reply.code(400).send({ code: "VALIDATION_ERROR", retryable: false });
    try { return await pool.requestMonitoringStop(conversationId.data, token); }
    catch (error) { return reply.code(error instanceof ConversationReferenceRequestError ? error.statusCode : 503).send({ code: "AUTOMATION_STOP_UNAVAILABLE", retryable: false }); }
  });

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-current-user/:conversationId/organization-memory",
    { bodyLimit: 24_000 },
    async (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const token = request.headers.authorization?.match(/^Bearer\s+(\S+)$/iu)?.[1];
      if (!token) return reply.code(401).send({ code: "FORBIDDEN", retryable: false });
      const conversationId = uuid.safeParse(request.params.conversationId);
      const body = organizationMemoryToolRequestSchema.safeParse(request.body);
      if (!conversationId.success || !body.success) {
        return reply.code(400).send({ code: "VALIDATION_ERROR", retryable: false });
      }

      const controller = new AbortController();
      const abort = () => { if (!reply.raw.writableEnded) controller.abort(); };
      reply.raw.once("close", abort);
      try {
        return await pool.accessOrganizationMemory(conversationId.data, token, body.data, controller.signal);
      } catch (error) {
        const failure = error instanceof OrganizationMemoryToolError ? error : new OrganizationMemoryToolError("INTERNAL_ERROR", 503);
        return reply.code(failure.statusCode).send({
          code: failure.code,
          retryable: failure.statusCode >= 500 && body.data.operation !== "propose",
        });
      } finally {
        reply.raw.off("close", abort);
      }
    },
  );

  for (const path of ["/mcp-current-user/:conversationId/browser-use", "/mcp-current-user/:conversationId/local-browser"]) app.post<{ Params: { conversationId: string } }>(path, { bodyLimit: 40_000 }, async (request, reply) => {
    const { browserUseRequestSchema, browserUseFailure, browserUseLegacyResult, browserUseResultSchema, runnerNativeIdSchema } = await import("@linksense/shared");
    const response = (result: import("@linksense/shared").BrowserUseResult) =>
      path.endsWith("/local-browser") ? browserUseLegacyResult(result) : result;
    const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
    const conversationId = uuid.safeParse(request.params.conversationId);
    const body = z.union([
      z.strictObject({ input: browserUseRequestSchema, nativeCallId: runnerNativeIdSchema }),
      browserUseRequestSchema.transform(input => ({ input, nativeCallId: undefined })),
    ]).safeParse(request.body);
    if (!token) return reply.code(401).send(response(browserUseFailure("BROWSER_USE_ACCESS_DENIED")));
    if (!conversationId.success || !body.success) return reply.code(400).send(response(browserUseFailure("BROWSER_USE_COMMAND_FAILED")));
    const controller = new AbortController();
    const abort = () => { if (!reply.raw.writableEnded) controller.abort(); };
    reply.raw.once("close", abort);
    try { return response(browserUseResultSchema.parse(await pool.browserUse(conversationId.data, token, body.data.input, controller.signal))); }
    catch (error) { return reply.code(error instanceof ConversationReferenceRequestError ? error.statusCode : 503).send(response(browserUseFailure("BROWSER_USE_COMMAND_FAILED"))); }
    finally { reply.raw.off("close", abort); }
  });

  app.post<{ Params: { conversationId: string } }>("/mcp-current-user/:conversationId/referenced-conversation", async (request, reply) => {
    const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
    const conversationId = uuid.safeParse(request.params.conversationId);
    const body = readConversationReferenceInputSchema.safeParse(request.body);
    if (!token) return reply.code(401).send({ code: "FORBIDDEN", retryable: false });
    if (!conversationId.success || !body.success) return reply.code(400).send({ code: "VALIDATION_ERROR", retryable: false });
    const controller = new AbortController();
    const abort = () => { if (!reply.raw.writableEnded) controller.abort(); };
    reply.raw.once("close", abort);
    try { return await pool.readConversationReference(conversationId.data, token, body.data, controller.signal); }
    catch (error) {
      const status = error instanceof ConversationReferenceRequestError ? error.statusCode : 503;
      return reply.code(status).send({ code: "CONVERSATION_REFERENCE_UNAVAILABLE", retryable: status >= 500 });
    } finally {
      reply.raw.off("close", abort);
    }
  });

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-connections/:conversationId/execute",
    { bodyLimit: MICROSOFT_CONNECTION_BODY_LIMIT },
    async (request, reply) => {
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "") ?? "";
      if (!token)
        return reply.code(401).send({ code: "CONNECTION_ACCESS_DENIED", retryable: false });
      const conversationId = uuid.safeParse(request.params.conversationId);
      const input = connectionInputSchema.safeParse(request.body);
      if (!conversationId.success || !input.success)
        return reply.code(400).send({ code: "VALIDATION_ERROR", retryable: false });
      const controller = new AbortController();
      const abort = () => {
        if (!reply.raw.writableEnded) controller.abort();
      };
      reply.raw.once("close", abort);
      try {
        return await pool.accessConnection(
          conversationId.data,
          token,
          input.data,
          controller.signal,
        );
      } catch (error) {
        const failure =
          error instanceof ConnectionRequestError
            ? error
            : new ConnectionRequestError("CONNECTION_UNAVAILABLE", true, 503);
        return reply.code(failure.statusCode).send({
          code: failure.code,
          retryable: failure.retryable,
        });
      } finally {
        reply.raw.off("close", abort);
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-knowledge-service/:conversationId/search",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!token) {
        return reply.code(401).send({
          code: "KNOWLEDGE_SEARCH_FORBIDDEN",
          retryable: false,
        });
      }
      const body = mcpKnowledgeSearchBodySchema.parse(request.body);
      const controller = new AbortController();
      const abortRequest = () => controller.abort();
      const abortDisconnectedReply = () => {
        if (!reply.raw.writableEnded) controller.abort();
      };
      request.raw.once("aborted", abortRequest);
      reply.raw.once("close", abortDisconnectedReply);
      try {
        return await pool.searchKnowledge(
          conversationId,
          token,
          {
            query: body.query,
            finalTopK: body.final_top_k,
            candidateMultiplier: body.candidate_multiplier,
            ...(body.num_candidates === undefined
              ? {}
              : { numCandidates: body.num_candidates }),
            minScore: body.min_score,
          },
          controller.signal,
        );
      } catch (error) {
        const failure =
          error instanceof KnowledgeSearchRequestError
            ? error
            : new KnowledgeSearchRequestError(
                "KNOWLEDGE_SEARCH_UNAVAILABLE",
                true,
                503,
              );
        request.log.warn(
          {
            conversationId,
            reasonCode: failure.code,
            retryable: failure.retryable,
          },
          "knowledge search request rejected",
        );
        return reply.code(failure.statusCode).send({
          code: failure.code,
          retryable: failure.retryable,
        });
      } finally {
        request.raw.off("aborted", abortRequest);
        reply.raw.off("close", abortDisconnectedReply);
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-knowledge-service/:conversationId/documents",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!token) {
        return reply.code(401).send({
          code: "KNOWLEDGE_DOCUMENT_LIST_FORBIDDEN",
          retryable: false,
        });
      }
      const body = mcpKnowledgeDocumentListBodySchema.parse(request.body);
      const controller = new AbortController();
      const abortRequest = () => controller.abort();
      const abortDisconnectedReply = () => {
        if (!reply.raw.writableEnded) controller.abort();
      };
      request.raw.once("aborted", abortRequest);
      reply.raw.once("close", abortDisconnectedReply);
      try {
        return await pool.listKnowledgeDocuments(
          conversationId,
          token,
          body.cursor === undefined ? {} : { cursor: body.cursor },
          controller.signal,
        );
      } catch (error) {
        const failure =
          error instanceof KnowledgeServiceRequestError
            ? error
            : new KnowledgeServiceRequestError(
                "KNOWLEDGE_DOCUMENT_LIST_UNAVAILABLE",
                true,
                503,
              );
        request.log.warn(
          {
            conversationId,
            reasonCode: failure.code,
            retryable: failure.retryable,
          },
          "knowledge document list request rejected",
        );
        return reply.code(failure.statusCode).send({
          code: failure.code,
          retryable: failure.retryable,
        });
      } finally {
        request.raw.off("aborted", abortRequest);
        reply.raw.off("close", abortDisconnectedReply);
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-knowledge-service/:conversationId/document-markdown",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!token) {
        return reply.code(401).send({
          code: "KNOWLEDGE_DOCUMENT_MARKDOWN_FORBIDDEN",
          retryable: false,
        });
      }
      const body = mcpKnowledgeDocumentMarkdownBodySchema.parse(request.body);
      const controller = new AbortController();
      const abortRequest = () => controller.abort();
      const abortDisconnectedReply = () => {
        if (!reply.raw.writableEnded) controller.abort();
      };
      request.raw.once("aborted", abortRequest);
      reply.raw.once("close", abortDisconnectedReply);
      try {
        return await pool.getKnowledgeDocumentMarkdown(
          conversationId,
          token,
          {
            documentRef: body.document_ref,
            ...(body.cursor === undefined ? {} : { cursor: body.cursor }),
          },
          controller.signal,
        );
      } catch (error) {
        const failure =
          error instanceof KnowledgeServiceRequestError
            ? error
            : new KnowledgeServiceRequestError(
                "KNOWLEDGE_DOCUMENT_MARKDOWN_UNAVAILABLE",
                true,
                503,
              );
        request.log.warn(
          {
            conversationId,
            reasonCode: failure.code,
            retryable: failure.retryable,
          },
          "knowledge document Markdown request rejected",
        );
        return reply.code(failure.statusCode).send({
          code: failure.code,
          retryable: failure.retryable,
        });
      } finally {
        request.raw.off("aborted", abortRequest);
        reply.raw.off("close", abortDisconnectedReply);
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/mcp-knowledge-service/:conversationId/document-download-url",
    async (request, reply) => {
      const conversationId = uuid.safeParse(request.params.conversationId);
      const document = getKnowledgeDocumentDownloadUrlInputSchema.safeParse(request.body);
      const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "");
      if (!token) {
        return reply.code(401).send({ code: "KNOWLEDGE_DOCUMENT_DOWNLOAD_FORBIDDEN", retryable: false });
      }
      if (!conversationId.success || !document.success) {
        return reply.code(400).send({ code: "KNOWLEDGE_DOCUMENT_DOWNLOAD_INVALID", retryable: false });
      }
      const controller = new AbortController();
      reply.raw.once("close", () => controller.abort());
      try {
        const ticket = await pool.issueKnowledgeDocumentDownload(
          conversationId.data,
          token,
          document.data,
          controller.signal,
        );
        return reply.header("cache-control", "private, no-store").send(ticket);
      } catch (error) {
        return sendKnowledgeDownloadFailure(reply, error);
      }
    },
  );

  app.get<{ Params: { conversationId: string } }>(
    "/mcp-knowledge-service/:conversationId/document-download",
    { exposeHeadRoute: false, logLevel: "silent" },
    async (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const conversationId = uuid.safeParse(request.params.conversationId);
      const query = mcpKnowledgeDownloadQuerySchema.safeParse(request.query);
      if (!conversationId.success || !query.success) {
        return reply.code(400).send({ code: "KNOWLEDGE_DOCUMENT_DOWNLOAD_INVALID", retryable: false });
      }
      const controller = new AbortController();
      reply.raw.once("close", () => controller.abort());
      try {
        const download = await pool.downloadKnowledgeDocument(
          conversationId.data,
          query.data.download_token,
          controller.signal,
        );
        return await sendKnowledgeDownloadStream(reply, download);
      } catch (error) {
        return sendKnowledgeDownloadFailure(reply, error);
      }
    },
  );

  const readinessQuery = z.object({
    include_ai_harnesses: z.literal("true").optional(),
    ai_harness: z.union([
      aiHarnessKindSchema.transform(kind => [kind]),
      z.array(aiHarnessKindSchema).min(1).max(aiHarnessKindSchema.options.length),
    ]).optional(),
  }).refine(query => !(query.include_ai_harnesses && query.ai_harness));
  app.get("/health/ready", { logLevel: "warn" }, async (request, reply) => {
    const query = readinessQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error_code: "INVALID_INPUT" });
    const checkedAt = new Date().toISOString();
    const [workspace, codexHome] = await Promise.all([
      probeDirectories(
        [healthRoots.workspace, healthRoots.control],
        "WORKSPACE_ROOT_UNAVAILABLE",
      ),
      probeDirectory(healthRoots.codexHome, "CODEX_HOME_ROOT_UNAVAILABLE"),
    ]);
    const available = workspace.status === "available" && codexHome.status === "available";
    const requested = aiHarnessKindSchema.options.filter(kind =>
      available && (query.data.include_ai_harnesses || query.data.ai_harness?.includes(kind)),
    );
    let codexProbeCached = false;
    const probedHarnesses = await Promise.all(
      requested.map(async (harness) => {
        const runtime = harnessRuntimes[harness];
        if (!runtime) return null;
        if (onDemand && !(await packagePresent(harness))) return null;
        if (harness === "codex") codexProbeCached = runtime.hasStartupProbe;
        return runtime.probeStartup().then(() => harness, () => null);
      }),
    );
    const codexAvailable = probedHarnesses.includes("codex");
    const response = {
      status: available ? ("available" as const) : ("unavailable" as const),
      checked_at: checkedAt,
      available_ai_harnesses: probedHarnesses.filter((harness) => harness != null),
      runtime_version: AGENT_RUNTIME_VERSION,
      workspace: { ...workspace, checked_at: checkedAt },
      codex_home: { ...codexHome, checked_at: checkedAt },
      codex_app_server: {
        status: codexAvailable ? "available" : "unavailable",
        reason_code: codexAvailable ? null : requested.includes("codex")
          ? "CODEX_APP_SERVER_HANDSHAKE_FAILED" : "CODEX_APP_SERVER_NOT_PROBED",
        checked_at: checkedAt,
        cached: codexProbeCached,
      },
      turn_start_contract_version: TURN_START_CONTRACT_VERSION,
      user_processes: await userProcessCount(),
      running_turns: pool.runningCount + publicKnowledgeRuntime.size + alternativeProcessCount(),
      app_server_processes: pool.size + publicKnowledgeRuntime.size + alternativeProcessCount(),
      concurrency_limit: config.LINKSENSE_MAX_CONCURRENT_CONVERSATIONS,
      app_server_process_limit:
        config.LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT,
      process_limit: config.LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT,
      ...(config.LINKSENSE_RUNNER_INSTANCE_ID
        ? { runner_instance_id: config.LINKSENSE_RUNNER_INSTANCE_ID }
        : {}),
    };
    return available ? response : reply.code(503).send(response);
  });

  app.post<{ Params: { conversationId: string } }>(
    "/conversations/:conversationId/turns/start",
    { bodyLimit: TURN_START_BODY_LIMIT },
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const parsedBody = startTurnBodySchema.safeParse(request.body);
      if (!parsedBody.success) {
        request.log.warn(
          {
            requestId: request.id,
            conversationId,
            phase: "worker-input",
            issues: sanitizeZodIssues(parsedBody.error),
          },
          "runner turn-start validation failed",
        );
        return reply
          .code(400)
          .send({ error_code: "RUNNER_TURN_START_INVALID" });
      }
      const body = parsedBody.data;
      if (body.harness !== harnessForRequest(request)) {
        return reply.code(409).send({ error_code: "RUNNER_HARNESS_MISMATCH" });
      }
      if (body.capabilityCatalog && !!body.applicationScoped !== !!config.LINKSENSE_SERVICE_SESSION_ID) {
        return reply.code(403).send({ error_code: "RUNNER_UNAUTHORIZED" });
      }
      const harnessRuntime = harnessRuntimes[body.harness];
      try {
        if (!harnessRuntime) {
          return reply.code(503).send({ error_code: "RUNNER_START_OPERATION_UNAVAILABLE" });
        }
        const operation = await harnessRuntime.beginStartOperation(buildHarnessStartInput(conversationId, body));
        return reply
          .code(operation.status === "starting" ? 202 : 200)
          .send(projectStartOperation(operation));
      } catch (error) {
        if (
          error instanceof HarnessPromptTooLargeError ||
          error instanceof HarnessAttachmentBoundaryError ||
          error instanceof HarnessSkillUnavailableError
        ) {
          return reply.code(400).send({ error_code: "RUNNER_TURN_START_INVALID" });
        }
        if (error instanceof StartOperationIdempotencyConflictError) {
          return reply
            .code(409)
            .send({ error_code: "RUNNER_START_OPERATION_CONFLICT" });
        }
        if (error instanceof StartOperationRuntimeGenerationMismatchError) {
          return reply.code(409).send({ error_code: "RUNNER_RUNTIME_GENERATION_MISMATCH" });
        }
        request.log.error(
          { errorClass: error instanceof Error ? error.name : "unknown" },
          "runner start failed",
        );
        return reply
          .code(503)
          .send({ error_code: "RUNNER_START_OPERATION_UNAVAILABLE" });
      }
    },
  );

  app.get<{
    Params: { conversationId: string; projectionTurnId: string };
  }>(
    "/conversations/:conversationId/turns/start/:projectionTurnId",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const projectionTurnId = uuid.parse(request.params.projectionTurnId);
      try {
        const runtime = startOperationRuntime(request);
        if (!runtime) {
          return reply.code(503).send({ error_code: "RUNNER_START_OPERATION_UNAVAILABLE" });
        }
        const operation = await runtime.getStartOperation(
          conversationId, projectionTurnId,
        );
        if (!operation) {
          return reply
            .code(404)
            .send({ error_code: "RUNNER_START_OPERATION_NOT_FOUND" });
        }
        return projectStartOperation(operation);
      } catch (error) {
        if (error instanceof StartOperationIdempotencyConflictError) {
          return reply.code(409).send({ error_code: "RUNNER_START_OPERATION_CONFLICT" });
        }
        if (error instanceof StartOperationRuntimeGenerationMismatchError) {
          return reply.code(409).send({ error_code: "RUNNER_RUNTIME_GENERATION_MISMATCH" });
        }
        request.log.error(
          { errorClass: error instanceof Error ? error.name : "unknown" },
          "runner start operation query failed",
        );
        return reply
          .code(503)
          .send({ error_code: "RUNNER_START_OPERATION_UNAVAILABLE" });
      }
    },
  );

  app.post<{
    Params: { conversationId: string; projectionTurnId: string };
  }>(
    "/conversations/:conversationId/turns/start/:projectionTurnId/seal",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const projectionTurnId = uuid.parse(request.params.projectionTurnId);
      const body = sealStartOperationBodySchema.parse(request.body);
      try {
        const runtime = startOperationRuntime(request);
        if (!runtime) {
          return reply.code(503).send({ error_code: "RUNNER_START_OPERATION_SEAL_UNAVAILABLE" });
        }
        const operation = await runtime.sealStartOperation({
          conversationId,
          projectionTurnId,
          ownerId: body.ownerId,
          expectedRuntimeGeneration: body.expectedRuntimeGeneration,
        });
        return reply
          .code(operation.status === "starting" ? 202 : 200)
          .send(projectStartOperation(operation));
      } catch (error) {
        if (error instanceof StartOperationIdempotencyConflictError) {
          return reply
            .code(409)
            .send({ error_code: "RUNNER_START_OPERATION_CONFLICT" });
        }
        if (error instanceof StartOperationRuntimeGenerationMismatchError) {
          return reply
            .code(409)
            .send({ error_code: "RUNNER_RUNTIME_GENERATION_MISMATCH" });
        }
        request.log.error(
          { errorClass: error instanceof Error ? error.name : "unknown" },
          "runner start operation seal failed",
        );
        return reply
          .code(503)
          .send({ error_code: "RUNNER_START_OPERATION_SEAL_UNAVAILABLE" });
      }
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/conversations/:conversationId/turns/steer",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const parsed = steerTurnBodySchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error_code: "TURN_STEER_REQUEST_FAILED" });
      const body = parsed.data;
      if (("harness" in body ? body.harness : DEFAULT_AI_HARNESS) !== harnessForRequest(request)) {
        return reply.code(409).send({ error_code: RUNNER_HARNESS_MISMATCH });
      }
      try {
        if (!("harness" in body)) {
          return reply.code(409).send({ error_code: "AI_HARNESS_UNSUPPORTED" });
        }
        const operation = await harnessRuntimes[body.harness]?.beginSteerOperation({
          conversationId,
          ...body,
        });
        if (!operation) return reply.code(503).send({ error_code: "RUNNER_STEER_OPERATION_UNAVAILABLE" });
        return reply
          .code(operation.status === "starting" ? 202 : 200)
          .send(projectSteerOperation(operation));
      } catch (error) {
        if (error instanceof SteerOperationIdempotencyConflictError) {
          return reply
            .code(409)
            .send({ error_code: "RUNNER_STEER_OPERATION_CONFLICT" });
        }
        request.log.error(
          { errorClass: error instanceof Error ? error.name : "unknown" },
          "runner steer failed",
        );
        return reply
          .code(409)
          .send({ error_code: "TURN_STEER_REQUEST_FAILED" });
      }
    },
  );

  app.get<{
    Params: { conversationId: string; operationId: string };
  }>(
    "/conversations/:conversationId/turns/steer/:operationId",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const operationId = uuid.parse(request.params.operationId);
      try {
        const runtime = startOperationRuntime(request);
        if (!runtime) return reply.code(503).send({ error_code: "RUNNER_STEER_OPERATION_UNAVAILABLE" });
        const operation = await runtime.getSteerOperation(conversationId, operationId);
        if (!operation) {
          return reply
            .code(404)
            .send({ error_code: "RUNNER_STEER_OPERATION_NOT_FOUND" });
        }
        return projectSteerOperation(operation);
      } catch (error) {
        if (error instanceof SteerOperationIdempotencyConflictError) {
          return reply.code(409).send({ error_code: "RUNNER_STEER_OPERATION_CONFLICT" });
        }
        request.log.error(
          { errorClass: error instanceof Error ? error.name : "unknown" },
          "runner steer operation query failed",
        );
        return reply
          .code(503)
          .send({ error_code: "RUNNER_STEER_OPERATION_UNAVAILABLE" });
      }
    },
  );

  app.post<{ Params: { conversationId: string; projectionTurnId: string } }>(
    "/conversations/:conversationId/turns/start/:projectionTurnId/interrupt",
    async (request, reply) => {
      const params = z.strictObject({
        conversationId: uuid,
        projectionTurnId: uuid,
      }).safeParse(request.params);
      const parsedBody = sealStartOperationBodySchema.safeParse(request.body);
      if (!params.success || !parsedBody.success) {
        return reply.code(400).send({ error_code: "TURN_INTERRUPT_REQUEST_FAILED" });
      }
      const { conversationId, projectionTurnId } = params.data;
      const body = parsedBody.data;
      try {
        const runtime = startOperationRuntime(request);
        if (!runtime) {
          return reply.code(503).send({ error_code: "TURN_INTERRUPT_REQUEST_FAILED" });
        }
        const outcome = await runtime.interruptStartOperation({
          conversationId,
          projectionTurnId,
          ownerId: body.ownerId,
          expectedRuntimeGeneration: body.expectedRuntimeGeneration,
        });
        return {
          code:
            outcome === "requested"
              ? RUNNER_TURN_INTERRUPT_REQUESTED
              : RUNNER_TURN_INTERRUPT_NOT_ACTIVE,
        };
      } catch (error) {
        if (error instanceof StartOperationIdempotencyConflictError) {
          return reply.code(409).send({ error_code: "RUNNER_START_OPERATION_CONFLICT" });
        }
        request.log.warn(
          {
            conversationId,
            errorClass: error instanceof Error ? error.name : "unknown",
          },
          "runner startup interrupt request failed",
        );
        return reply.code(409).send({ error_code: "TURN_INTERRUPT_REQUEST_FAILED" });
      }
    },
  );

  type DurableTurnScope = Omit<HarnessSandboxTurnScope, "lease"> & {
    workspaceDirectory: string;
    fingerprint: string;
    authorizationFingerprint: string;
    leaseId: string;
    expiry: ReturnType<typeof setTimeout>;
    requiresLeaseId: boolean;
  } & ({ lease: ModelGatewayLease } | { lease: null });
  const durableTurnScopes = new Map<string, DurableTurnScope>();
  const durableTurnLocks = new Map<string, Promise<void>>();
  const withDurableTurnLock = async <T>(conversationId: string, action: () => Promise<T>): Promise<T> => {
    const next = (durableTurnLocks.get(conversationId) ?? Promise.resolve()).then(action);
    const settled = next.then(() => undefined, () => undefined);
    durableTurnLocks.set(conversationId, settled);
    try {
      return await next;
    } finally {
      if (durableTurnLocks.get(conversationId) === settled) durableTurnLocks.delete(conversationId);
    }
  };
  const fenceDisposition = (
    current: DurableTurnFence | undefined,
    incoming: DurableTurnFence | undefined,
  ): "ok" | "takeover" | "stale" => {
    if (incoming === undefined) return current === undefined ? "ok" : "stale";
    if (current === undefined) return "takeover";
    if (incoming.ownerLeaseEpoch < current.ownerLeaseEpoch) return "stale";
    if (incoming.ownerLeaseEpoch === current.ownerLeaseEpoch) {
      return incoming.ownerInstanceId === current.ownerInstanceId ? "ok" : "stale";
    }
    return "takeover";
  };
  const disposeDurableLease = (lease: ModelGatewayLease) => {
    try {
      lease.release();
    } catch (error) {
      app.log.warn({ errorClass: error instanceof Error ? error.name : "unknown" }, "durable model lease release failed");
    }
  };
  const releaseDurableScope = async (conversationId: string, scope: DurableTurnScope): Promise<void> => {
    clearTimeout(scope.expiry);
    durableTurnScopes.delete(conversationId);
    sandboxChannel.revoke(conversationId);
    if (scope.lease) disposeDurableLease(scope.lease);
    await harnessRuntimes[scope.harness]?.releaseDurableTurn(conversationId, scope.projectionTurnId);
  };
  app.addHook("onClose", async () => {
    await Promise.all([...durableTurnScopes.keys()].map((conversationId) => withDurableTurnLock(conversationId, async () => {
      const scope = durableTurnScopes.get(conversationId);
      if (scope) await releaseDurableScope(conversationId, scope);
    })));
  });

  const openDurableTurn = async (
    request: FastifyRequest<{ Params: { conversationId: string } }>,
    reply: FastifyReply,
    mode: "prepare" | "recover",
  ) => {
    const conversation = uuid.safeParse(request.params.conversationId);
    const parsed = (mode === "recover" ? recoverDurableTurnBodySchema : startTurnBodySchema).safeParse(request.body);
    if (!conversation.success || !parsed.success) {
      return reply.code(400).send({ error_code: "RUNNER_TURN_START_INVALID" });
    }
    const conversationId = conversation.data;
    const body = parsed.data;
    const recovering = "operationFingerprint" in body;
    if (body.capabilityCatalog && !!body.applicationScoped !== !!config.LINKSENSE_SERVICE_SESSION_ID) {
      return reply.code(403).send({ error_code: "RUNNER_UNAUTHORIZED" });
    }
    if (body.harness !== harnessForRequest(request)) {
      return reply.code(409).send({ error_code: RUNNER_HARNESS_MISMATCH });
    }
    const harnessRuntime = harnessRuntimes[body.harness];
    const host = request.headers.host;
    if (!harnessRuntime || !modelGateway?.issueLease || !publicEventSink || !host) {
      return reply.code(503).send({ error_code: "RUNNER_START_OPERATION_UNAVAILABLE" });
    }
    const fenceResult = readDurableFence(request);
    if (!fenceResult.ok) return reply.code(400).send({ error_code: "RUNNER_TURN_START_INVALID" });
    const fence = fenceResult.fence;
    if (recovering && !fence?.ownerLeaseEpoch) {
      return reply.code(409).send({ error_code: "RUNNER_DURABLE_TURN_FENCED" });
    }
    const fingerprint = recovering ? body.operationFingerprint : durableTurnRequestFingerprint(body);
    const organizationMemoryEnabled = (recovering ? body : body.context).organizationMemoryEnabled === true;
    const authorizationFingerprint = durableTurnAuthorizationFingerprint(body, organizationMemoryEnabled);
    const workspacePath = userWorkspacePathSchema.optional().parse(request.headers[runtimeWorkspaceHeader]);
    return withDurableTurnLock(conversationId, async () => {
      // A replacement Worker trusts the Controller's API-claimed fence; its local scope begins here.
      let previous = durableTurnScopes.get(conversationId);
      const disposition = fenceDisposition(previous?.fence, fence);
      if (disposition === "stale") {
        return reply.code(409).send({ error_code: "RUNNER_DURABLE_TURN_FENCED" });
      }
      if (previous && previous.runtimeGeneration !== body.expectedRuntimeGeneration) {
        return reply.code(409).send({ error_code: "RUNNER_RUNTIME_GENERATION_MISMATCH" });
      }
      if (previous && (
        previous.projectionTurnId !== body.projectionTurnId ||
        previous.ownerId !== body.ownerId || previous.harness !== body.harness ||
        previous.fingerprint !== fingerprint || previous.authorizationFingerprint !== authorizationFingerprint ||
        (recovering && JSON.stringify(body.readableAttachmentPaths) !== JSON.stringify(previous.readableAttachmentPaths)) ||
        (workspacePath !== undefined && previous.workspacePath !== workspacePath)
      )) {
        return reply.code(409).send({ error_code: "RUNNER_START_OPERATION_CONFLICT" });
      }
      if (previous && disposition === "takeover") {
        // A confirmed takeover is permanent even when Worker setup fails.
        // Keep the fence and cleanup handle, but admit no channel or MCP
        // request until the successor has obtained a fresh gateway lease.
        sandboxChannel.revoke(conversationId);
        if (previous.lease) disposeDurableLease(previous.lease);
        previous = { ...previous, fence, lease: null };
        durableTurnScopes.set(conversationId, previous);
      }
      const expectedWorkspacePath = workspacePath ?? previous?.workspacePath;
      let prepared: Awaited<ReturnType<HarnessRuntime["prepareDurableTurn" | "recoverDurableTurn"]>>;
      let readableAttachmentPaths: readonly string[];
      try {
        if (recovering) {
          prepared = await harnessRuntime.recoverDurableTurn({
            ...body, conversationId, organizationMemoryEnabled, ...harnessCapabilityRuntime(body),
          }, expectedWorkspacePath);
          readableAttachmentPaths = body.readableAttachmentPaths;
        } else {
          const turn = await harnessRuntime.prepareDurableTurn(buildHarnessStartInput(conversationId, body), expectedWorkspacePath);
          prepared = turn;
          readableAttachmentPaths = turn.readableAttachmentPaths;
        }
      } catch (error) {
        if (
          error instanceof HarnessPromptTooLargeError ||
          error instanceof HarnessAttachmentBoundaryError ||
          error instanceof HarnessSkillUnavailableError
        ) {
          return reply.code(400).send({ error_code: "RUNNER_TURN_START_INVALID" });
        }
        if (error instanceof StartOperationRuntimeGenerationMismatchError) {
          return reply.code(409).send({ error_code: "RUNNER_RUNTIME_GENERATION_MISMATCH" });
        }
        if (error instanceof StartOperationIdempotencyConflictError) {
          return reply.code(409).send({ error_code: "RUNNER_START_OPERATION_CONFLICT" });
        }
        if (!(error instanceof ConversationRuntimeActiveError)) {
          request.log.error(
            { errorClass: error instanceof Error ? error.name : "unknown" },
            "durable harness Worker setup failed",
          );
        }
        return reply.code(503).send({ error_code: "RUNNER_START_OPERATION_UNAVAILABLE" });
      }

      const leaseId = randomUUID();
      const base = {
        harness: body.harness,
        turnId: body.projectionTurnId,
        runtimeGeneration: body.expectedRuntimeGeneration,
      };
      let lease: ModelGatewayLease | undefined;
      try {
        const receipt = modelFinishReceipt(workspaceManager.pathsFor(conversationId).taskControl, leaseId, { recovering });
        lease = modelGateway.issueLease?.({
          conversationId,
          ownerId: body.ownerId,
          model: body.model,
          revision: body.modelProvider.revision,
          upstreamBaseUrl: body.modelProvider.baseUrl,
          protocolMode: body.modelProvider.protocolMode,
          apiKey: body.modelProvider.apiKey,
          pricing: body.modelProvider.pricing ?? {
            input_price_per_million: "0",
            cached_input_price_per_million: "0",
            output_price_per_million: "0",
          },
          supportsImageInput: body.modelProvider.supportsImageInput,
          automationExecution: "automationExecution" in body && body.automationExecution === true,
          organizationMemoryEnabled,
          harness: body.harness,
          ...(body.harness === "claude" ? { reasoningEffort: body.reasoningEffort } : {}),
          modelContextWindow: body.modelProvider.modelContextWindow,
          maxOutputTokens: body.modelProvider.maxOutputTokens,
          onHarnessFinish: receipt.record,
          onHarnessFailure: receipt.record,
          toolPolicy: body.collaborationMode === "plan" ? "harness-plan" : "harness-builtin",
          ...(body.modelProvider.privacyMasking
            ? { privacyMasking: body.modelProvider.privacyMasking }
            : {}),
          onHarnessUsage: async (payload) => {
            await publicEventSink.publishBatch(conversationId, [{
              ...base,
              eventType: "linksense/harness/usage",
              visibility: "internal_sanitized",
              payload,
            }]);
          },
        });
        if (!lease) throw new Error("model gateway is unavailable");
        lease.setTurnCorrelation({
          turnId: body.projectionTurnId,
          codexTurnId: null,
          modelTransitionNonce: null,
        });
      } catch (error) {
        if (lease) disposeDurableLease(lease);
        if (!previous) await harnessRuntime.releaseDurableTurn(conversationId, body.projectionTurnId);
        request.log.error(
          { errorClass: error instanceof Error ? error.name : "unknown" },
          "durable harness model lease issue failed",
        );
        return reply.code(503).send({ error_code: "RUNNER_START_OPERATION_UNAVAILABLE" });
      }

      if (previous) {
        clearTimeout(previous.expiry);
        if (previous.lease) {
          sandboxChannel.revoke(conversationId);
          disposeDurableLease(previous.lease);
        }
      }
      const expiry = setTimeout(() => {
        void withDurableTurnLock(conversationId, async () => {
          const scope = durableTurnScopes.get(conversationId);
          if (scope?.leaseId === leaseId) await releaseDurableScope(conversationId, scope);
        }).catch((error: unknown) => {
          app.log.warn({ errorClass: error instanceof Error ? error.name : "unknown" }, "durable turn expiry cleanup failed");
        });
      }, 30 * 60_000);
      expiry.unref();
      durableTurnScopes.set(conversationId, {
        projectionTurnId: body.projectionTurnId,
        ownerId: body.ownerId,
        harness: body.harness,
        runtimeGeneration: body.expectedRuntimeGeneration,
        workspacePath: prepared.workspacePath,
        workspaceDirectory: prepared.workspaceDirectory,
        serviceSessionId: config.LINKSENSE_SERVICE_SESSION_ID,
        readableAttachmentPaths,
        fingerprint,
        authorizationFingerprint,
        fence,
        lease,
        leaseId,
        expiry,
        requiresLeaseId: recovering || previous !== undefined,
      });
      return reply.header("cache-control", "no-store").send({
        ...prepared,
        mcpServerUrl: `http://${host}/conversations/${conversationId}/internal/durable/mcp/${body.projectionTurnId}`,
        gatewayLeaseId: leaseId,
        gatewayToken: lease.token,
      });
    });
  };

  app.register(async (routes) => {
    const params = z.object({ conversationId: uuid });
    await routes.register(rateLimit, {
      global: false,
      hook: "preHandler",
      keyGenerator: (request) => params.safeParse(request.params).data?.conversationId.toLowerCase() ?? "invalid",
      errorResponseBuilder: (_request, { statusCode }) => ({ statusCode, error_code: "RUNNER_DURABLE_TURN_RATE_LIMITED" }),
    });
    // The Controller scans every five seconds. Keep a separate burst allowance per
    // operation and conversation on this Worker so prepares cannot starve recovery.
    const options = {
      bodyLimit: TURN_START_BODY_LIMIT,
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    };
    routes.post<{ Params: { conversationId: string } }>(
      "/conversations/:conversationId/turns/durable/prepare",
      options,
      (request, reply) => openDurableTurn(request, reply, "prepare"),
    );
    routes.post<{ Params: { conversationId: string } }>(
      "/conversations/:conversationId/turns/durable/recover",
      options,
      (request, reply) => openDurableTurn(request, reply, "recover"),
    );
  });

  app.post<{ Params: { conversationId: string } }>(
    "/conversations/:conversationId/turns/durable/release",
    async (request, reply) => {
      const conversation = uuid.safeParse(request.params.conversationId);
      const parsed = z.strictObject({
        projectionTurnId: uuid,
        gatewayLeaseId: uuid.optional(),
      }).safeParse(request.body);
      const fenceResult = readDurableFence(request);
      if (!conversation.success || !parsed.success || !fenceResult.ok) {
        return reply.code(400).send({ error_code: "RUNNER_TURN_START_INVALID" });
      }
      const conversationId = conversation.data;
      return withDurableTurnLock(conversationId, async () => {
        const scope = durableTurnScopes.get(conversationId);
        if (!scope || scope.projectionTurnId !== parsed.data.projectionTurnId || scope.harness !== harnessForRequest(request)) {
          return { released: true };
        }
        const fenceAction = fenceDisposition(scope.fence, fenceResult.fence);
        if (fenceAction === "stale" || (fenceAction === "takeover" && parsed.data.gatewayLeaseId === undefined)) {
          return reply.code(409).send({ error_code: "RUNNER_DURABLE_TURN_FENCED" });
        }
        if (
          parsed.data.gatewayLeaseId === undefined ? scope.requiresLeaseId : parsed.data.gatewayLeaseId !== scope.leaseId
        ) {
          return { released: false, fenced: true };
        }
        await releaseDurableScope(conversationId, scope);
        return { released: true };
      });
    },
  );

  app.route<{ Params: { conversationId: string; projectionTurnId: string } }>({
    method: ["GET", "POST", "DELETE"],
    url: "/conversations/:conversationId/internal/durable/mcp/:projectionTurnId",
    handler: async (request, reply) => {
      if (request.method !== "POST") {
        return reply.code(405).header("allow", "POST").send();
      }
      const conversationId = uuid.safeParse(request.params.conversationId);
      const projectionTurnId = uuid.safeParse(request.params.projectionTurnId);
      if (!conversationId.success || !projectionTurnId.success) {
        return reply.code(400).send({ error_code: "RUNNER_TURN_START_INVALID" });
      }
      const harness = harnessForRequest(request);
      const fenceResult = readDurableFence(request);
      if (!fenceResult.ok) {
        return reply.code(400).send({ error_code: "RUNNER_TURN_START_INVALID" });
      }
      const scope = durableTurnScopes.get(conversationId.data);
      const workspace = request.headers[runtimeWorkspaceHeader];
      if (!scope?.lease || scope.projectionTurnId !== projectionTurnId.data || scope.harness !== harness ||
          fenceDisposition(scope.fence, fenceResult.fence) !== "ok" ||
          (workspace !== undefined && workspace !== scope.workspacePath)) {
        return reply.code(403).send({ error_code: "DURABLE_HARNESS_TURN_INACTIVE" });
      }
      const environment = harnessRuntimes[harness]?.durableCoreToolEnvironment(
        conversationId.data,
        projectionTurnId.data,
      );
      if (!environment) {
        return reply.code(403).send({ error_code: "DURABLE_HARNESS_TURN_INACTIVE" });
      }
      // The task can change its own filesystem after the lease was issued.
      // Recheck the owner mount and the originally authorized directory.
      try {
        const paths = workspaceManager.pathsFor(conversationId.data);
        await assertTaskDirectoryParents(paths.home, path.join(paths.workspace, ".boundary"));
        if (path.relative(paths.home, paths.workspace) !== scope.workspacePath ||
            await realpath(paths.workspace) !== scope.workspaceDirectory) {
          return reply.code(403).send({ error_code: "DURABLE_HARNESS_TURN_INACTIVE" });
        }
      } catch {
        return reply.code(403).send({ error_code: "DURABLE_HARNESS_TURN_INACTIVE" });
      }
      const server = createCoreServiceServer(environment, {
        workspaceRoot: scope.workspaceDirectory,
        includeDefaultCatalog:
          harness === "codex" && environment.LINKSENSE_COLLABORATION_MODE === "plan",
      });
      const transport = new StreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      await server.connect(transport);
      reply.hijack();
      const cleanup = () => {
        void server.close().catch(() => undefined);
      };
      reply.raw.once("close", cleanup);
      try {
        await transport.handleRequest(request.raw, reply.raw, request.body);
      } catch (error) {
        cleanup();
        request.log.warn(
          { errorClass: error instanceof Error ? error.name : "unknown" },
          "durable core MCP request failed",
        );
        if (!reply.raw.headersSent) {
          reply.raw.statusCode = 500;
          reply.raw.setHeader("content-type", "application/json");
          reply.raw.end(JSON.stringify({ error: "MCP_REQUEST_FAILED" }));
        } else if (!reply.raw.writableEnded) {
          reply.raw.end();
        }
      }
    },
  });

  app.post<{ Params: { conversationId: string } }>(
    "/conversations/:conversationId/harness/status",
    async (request, reply) => {
      const conversationId = uuid.safeParse(request.params.conversationId);
      const body = runnerHarnessStatusInputSchema.safeParse(request.body);
      if (!conversationId.success || !body.success) {
        return reply.code(400).send({ error_code: "RUNNER_RECOVERY_INVALID" });
      }
      if (body.data.harness !== harnessForRequest(request)) {
        return reply.code(409).send({ error_code: RUNNER_HARNESS_MISMATCH });
      }
      const harnessRuntime = harnessRuntimes[body.data.harness];
      if (!harnessRuntime) return reply.code(503).send({ error_code: "RUNNER_RECOVERY_UNAVAILABLE" });
      try {
        return await harnessRuntime.status(conversationId.data, body.data);
      } catch (error) {
        if (error instanceof StartOperationRuntimeGenerationMismatchError) {
          return reply.code(409).send({ error_code: "RUNNER_RUNTIME_GENERATION_MISMATCH" });
        }
        if (error instanceof StartOperationIdempotencyConflictError) {
          return reply.code(409).send({ error_code: "RUNNER_START_OPERATION_CONFLICT" });
        }
        return reply.code(503).send({ error_code: "RUNNER_RECOVERY_UNAVAILABLE" });
      }
    },
  );

  app.put<{ Params: { conversationId: string } }>(
    "/conversations/:conversationId/runtime",
    async (request) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const ownerHeader = request.headers["x-linksense-owner-id"];
      uuid.parse(Array.isArray(ownerHeader) ? ownerHeader[0] : ownerHeader);
      const runtime = await workspaceManager.ensureConversation(conversationId);
      return {
        agentsTemplateVersion: config.LINKSENSE_AGENTS_TEMPLATE_VERSION,
        runtimeGeneration: runtime.runtimeGeneration,
      };
    },
  );

  app.get<{ Params: { conversationId: string } }>(
    "/conversations/:conversationId/runtime",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const runtimeGeneration =
        await workspaceManager.readRuntimeGeneration(conversationId);
      if (!runtimeGeneration) {
        return reply.code(404).send({ error_code: "RUNNER_RUNTIME_NOT_FOUND" });
      }
      return {
        agentsTemplateVersion: config.LINKSENSE_AGENTS_TEMPLATE_VERSION,
        runtimeGeneration,
      };
    },
  );

  app.post<{ Params: { conversationId: string } }>(
    "/conversations/:conversationId/runtime/close",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      try {
        await withClosedConversation(conversationId, async () => undefined);
      } catch (error) {
        return reply.code(error instanceof ConversationRuntimeActiveError ? 409 : 503).send({
          error_code: error instanceof ConversationRuntimeActiveError ? "CLEANUP_RUNTIME_ACTIVE" : "CLEANUP_RUNTIME_STATE_UNCERTAIN",
          cleanup_stage: "stop_runtime",
        });
      }
      return { success: true };
    },
  );

  app.delete<{ Params: { conversationId: string } }>(
    "/conversations/:conversationId/runtime",
    async (request, reply) => {
      const conversationId = uuid.parse(request.params.conversationId);
      const cleanup = { removing: false };
      const remove = async () => {
        // The API can see the terminal event while the worker is still
        // writing its local receipt into the directory about to be removed.
        if (publicEventSink?.stopConversationDelivery) {
          await waitForRuntimeStop(publicEventSink.stopConversationDelivery(conversationId));
        }
        cleanup.removing = true;
        await workspaceManager.removeConversation(conversationId);
      };
      try {
        await withClosedConversation(conversationId, remove);
      } catch (error) {
        if (!cleanup.removing && error instanceof ConversationRuntimeActiveError) {
          return reply.code(409).send({
            error_code: "CLEANUP_RUNTIME_ACTIVE",
            cleanup_stage: "stop_runtime",
          });
        }
        if (cleanup.removing && error instanceof RuntimeCleanupError) {
          return reply.code(503).send({
            error_code: error.reasonCode,
            cleanup_stage: error.stage,
          });
        }
        return reply.code(503).send({
          error_code: cleanup.removing ? "CLEANUP_VERIFICATION_FAILED" : "CLEANUP_RUNTIME_STATE_UNCERTAIN",
          cleanup_stage: cleanup.removing ? "verify_absent" : "stop_runtime",
        });
      }
      const ownerHeader = request.headers["x-linksense-owner-id"];
      const ownerId = uuid.parse(
        Array.isArray(ownerHeader) ? ownerHeader[0] : ownerHeader,
      );
      ownerRegistry.remove(conversationId, ownerId);
      return { success: true };
    },
  );

  return app;
}

function sendSkillCreatorFailure(
  request: FastifyRequest,
  reply: FastifyReply,
  conversationId: string,
  error: unknown,
) {
  const failure =
    error instanceof SkillCreatorRequestError
      ? error
      : new SkillCreatorRequestError("SKILL_CREATOR_UNAVAILABLE", true, 503);
  request.log.warn(
    {
      conversationId,
      reasonCode: failure.code,
      retryable: failure.retryable,
    },
    "skill creator request rejected",
  );
  return reply.code(failure.statusCode).send({
    code: failure.code,
    retryable: failure.retryable,
  });
}

async function probeDirectory(
  directory: string,
  reasonCode: "WORKSPACE_ROOT_UNAVAILABLE" | "CODEX_HOME_ROOT_UNAVAILABLE",
): Promise<{
  status: "available" | "unavailable";
  reason_code: typeof reasonCode | null;
}> {
  try {
    await mkdir(directory, { recursive: true });
    await access(directory, constants.R_OK | constants.W_OK);
    return { status: "available", reason_code: null };
  } catch {
    return { status: "unavailable", reason_code: reasonCode };
  }
}

async function probeDirectories(
  directories: string[],
  reasonCode: "WORKSPACE_ROOT_UNAVAILABLE" | "CODEX_HOME_ROOT_UNAVAILABLE",
): Promise<{
  status: "available" | "unavailable";
  reason_code: typeof reasonCode | null;
}> {
  const results = await Promise.all(
    directories.map((directory) => probeDirectory(directory, reasonCode)),
  );
  return results.every((result) => result.status === "available")
    ? { status: "available", reason_code: null }
    : { status: "unavailable", reason_code: reasonCode };
}

function resolveHealthRoots(config: RunnerConfig): {
  home: string;
  control: string;
  workspace: string;
  codexHome: string;
} {
  const home =
    config.LINKSENSE_RUNNER_MODE === "worker"
      ? config.LINKSENSE_USER_DATA_ROOT
      : path.join(config.LINKSENSE_USER_DATA_ROOT, ".runner-health", "home");
  const control =
    config.LINKSENSE_RUNNER_MODE === "worker"
      ? config.LINKSENSE_WORKER_CONTROL_ROOT ?? "/run/linksense-control"
      : path.join(config.LINKSENSE_USER_DATA_ROOT, ".runner-health", "control");
  return {
    home,
    control,
    workspace: path.join(home, "workspace"),
    codexHome: path.join(home, ".codex"),
  };
}

function sendKnowledgeDownloadFailure(reply: FastifyReply, error: unknown) {
  if (reply.raw.headersSent || reply.raw.destroyed) return reply;
  const failure = error instanceof KnowledgeServiceRequestError
    ? error
    : new KnowledgeServiceRequestError("KNOWLEDGE_DOCUMENT_DOWNLOAD_UNAVAILABLE", true, 503);
  return reply.code(failure.statusCode).send({
    code: failure.code,
    retryable: failure.retryable,
  });
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return (
    leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer)
  );
}

function parseOwnerIdHeader(
  value: string | string[] | undefined,
): string | null {
  const parsed = uuid.safeParse(Array.isArray(value) ? value[0] : value);
  return parsed.success ? parsed.data : null;
}

function harnessCapabilityRuntime(
  body: z.infer<typeof startTurnBodySchema> | z.infer<typeof recoverDurableTurnBodySchema>,
): Pick<HarnessStartInput, "capabilityRuntime"> {
  if (!body.capabilityCatalog || !body.capabilityGeneration || !body.mcpGeneration) return {};
  return {
    capabilityRuntime: {
      capabilities: body.capabilities, capabilityGeneration: body.capabilityGeneration,
      mcpServers: body.mcpServers, mcpGeneration: body.mcpGeneration, environment: body.environment,
      applicationScoped: body.applicationScoped === true,
      priorityCapabilityIds: "context" in body ? capabilityPriorityIds(body) : body.priorityCapabilityIds ?? [],
    },
  };
}

function buildHarnessStartInput(
  conversationId: string,
  body: z.infer<typeof startTurnBodySchema>,
): HarnessStartInput {
  return {
    conversationId,
    ...harnessCapabilityRuntime(body),
    operationKind: body.operationKind,
    projectionTurnId: body.projectionTurnId,
    ownerId: body.ownerId,
    expectedRuntimeGeneration: body.expectedRuntimeGeneration,
    appServerProcessLimit: body.appServerProcessLimit,
    text: body.context.userInput,
    ...(body.context.conversationHistory === undefined
      ? {}
      : { conversationHistory: body.context.conversationHistory }),
    ...(body.context.requireFinalResponse ? { requireFinalResponse: true } : {}),
    ...(body.context.automationExecution ? { automationExecution: true } : {}),
    organizationMemoryEnabled: body.context.organizationMemoryEnabled === true,
    ...(body.context.officeSelectionContext === undefined
      ? {}
      : { officeSelectionContext: body.context.officeSelectionContext }),
    collaborationMode: body.collaborationMode,
    ...(body.goal === undefined
      ? {}
      : {
          goal: {
            objective: body.goal.objective,
            ...(body.goal.tokenBudget === undefined ? {} : { tokenBudget: body.goal.tokenBudget }),
          },
        }),
    ...(body.context.approvedPlanText === undefined
      ? {}
      : { approvedPlanText: body.context.approvedPlanText }),
    ...(body.context.applicationInstructions === undefined
      ? {}
      : { applicationInstructions: body.context.applicationInstructions }),
    ...(body.context.attachments.length === 0
      ? {}
      : { attachments: body.context.attachments }),
    ...(body.context.selectedKnowledgeBases === undefined
      ? {}
      : { selectedKnowledgeBases: body.context.selectedKnowledgeBases }),
    ...(body.context.prioritySkills.length === 0
      ? {}
      : { prioritySkills: body.context.prioritySkills }),
    model: body.model,
    reasoningEffort: body.reasoningEffort,
    modelProvider: {
      revision: body.modelProvider.revision,
      baseUrl: body.modelProvider.baseUrl,
      protocolMode: body.modelProvider.protocolMode,
      apiKey: body.modelProvider.apiKey,
      ...(body.modelProvider.pricing ? { pricing: body.modelProvider.pricing } : {}),
      ...(body.modelProvider.modelContextWindow === undefined
        ? {} : { modelContextWindow: body.modelProvider.modelContextWindow }),
      ...(body.modelProvider.maxOutputTokens === undefined
        ? {} : { maxOutputTokens: body.modelProvider.maxOutputTokens }),
      ...(body.modelProvider.modelAutoCompactTokenLimit === undefined
        ? {} : { modelAutoCompactTokenLimit: body.modelProvider.modelAutoCompactTokenLimit }),
      ...(body.modelProvider.supportsImageInput === undefined
        ? {} : { supportsImageInput: body.modelProvider.supportsImageInput }),
      ...(body.modelProvider.privacyMasking
        ? { privacyMasking: body.modelProvider.privacyMasking } : {}),
    },
  };
}

export function projectStartOperation(state: StartOperationState) {
  return {
    conversationId: state.conversationId,
    projectionTurnId: state.projectionTurnId,
    status: state.status,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    ...(state.result ? { result: state.result } : {}),
    ...(state.errorCode ? { errorCode: state.errorCode } : {}),
  };
}

export function projectSteerOperation(
  state: SteerOperationState | AlternativeSteerOperationState,
) {
  return {
    operationId: state.operationId,
    conversationId: state.conversationId,
    projectionTurnId: state.projectionTurnId,
    ...("harness" in state ? { harness: state.harness } : { expectedCodexTurnId: state.expectedCodexTurnId }),
    status: state.status,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    ...(state.result ? { result: state.result } : {}),
    ...(state.errorCode ? { errorCode: state.errorCode } : {}),
  };
}
import { readConversationReferenceInputSchema } from "@linksense/shared";
import { ConversationReferenceRequestError } from "./conversation-reference-error.js";
