import { join } from "node:path";

import { HarnessCapabilityUnsupportedError } from "@ai-sdk/harness";
import type { HarnessV2 } from "@ai-sdk/harness";
import type { Context, ToolSet } from "@ai-sdk/provider-utils";
import { HarnessAgent } from "@ai-sdk/harness/agent";
import {
  createClaudeCode,
  type ClaudeCodeHarnessSettings,
} from "@ai-sdk/harness-claude-code";
import { z } from "zod";

import {
  durableSessionUnauthorizedError,
  type DurableHarnessAgent,
  type DurableHarnessSessionContextBase,
  type DurableHarnessWorld,
} from "./durable-agent.js";
import {
  durableBuiltinToolApprovalPolicy,
  HARNESS_SHELL_GUIDANCE,
  openHarnessV2Session,
  sessionConfigurationSchema,
  type HarnessTurn,
  type SessionInput,
} from "./harness-v2-session.js";
import { createWorkspaceSandbox } from "./workspace-sandbox.js";

export type ClaudeHarnessSettings = ClaudeCodeHarnessSettings;

export function createClaude(
  settings: ClaudeHarnessSettings = {},
): ReturnType<typeof createClaudeCode> {
  return createClaudeCode(settings);
}

export const DURABLE_CLAUDE_AGENT_ID = "linksense-claude-v1";

export type DurableClaudeSessionContext = DurableHarnessSessionContextBase;
export type DurableClaudeCallOptions = { sessionId: string };
export type DurableClaudeAgent = DurableHarnessAgent;

function claudeCodeSessionEnv(sessionId: string, sandboxHomeDir: string) {
  return {
    CLAUDE_CONFIG_DIR: join(sandboxHomeDir, ".linksense", "claude", sessionId),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
    ENABLE_TOOL_SEARCH: "false",
    DISABLE_AUTOUPDATER: "1",
  };
}

/**
 * Builds the stable Claude Code durable Agent. Each session resolves its own
 * config/transcript directory, gateway lease, model, MCP servers and
 * per-turn Plan/attachment permission policy from the persisted session id.
 */
export function createDurableClaudeAgent(options: {
  world: DurableHarnessWorld;
  resolveContext: (
    sessionId: string,
  ) => DurableClaudeSessionContext | undefined | Promise<DurableClaudeSessionContext | undefined>;
}): DurableClaudeAgent {
  const requireContext = async (sessionId: string): Promise<DurableClaudeSessionContext> => {
    const context = await options.resolveContext(sessionId);
    if (!context) throw durableSessionUnauthorizedError(sessionId);
    return context;
  };
  return new HarnessAgent<HarnessV2, ToolSet, Context, never, DurableClaudeCallOptions>({
    id: DURABLE_CLAUDE_AGENT_ID,
    world: options.world,
    harness: createClaudeCode({
      env: ({ sessionId, sandboxHomeDir }) =>
        claudeCodeSessionEnv(sessionId, sandboxHomeDir),
    }),
    getSandboxSession: async ({ sandboxId }) =>
      (await requireContext(sandboxId)).getSandbox(sandboxId),
    callOptionsSchema: z.object({ sessionId: z.uuid() }),
    auth: async ({ sessionId }) => {
      const context = await requireContext(sessionId);
      return {
        mode: "direct" as const,
        provider: "anthropic",
        env: {
          ANTHROPIC_BASE_URL: claudeGatewayBaseUrl(context.gatewayBaseUrl),
          ANTHROPIC_AUTH_TOKEN: context.gatewayToken,
        },
      };
    },
    prepareCall: async ({ options, ...rest }) => {
      const context = await requireContext(options.sessionId);
      if (context.reasoningEffort === "minimal" || context.reasoningEffort === "ultra") {
        throw unsupported("Claude does not support this reasoning level");
      }
      const planning = context.collaborationMode === "plan";
      if (planning && context.goal) {
        throw unsupported("A Claude planning turn cannot execute a goal");
      }
      const approvalPolicy = context.approvalPolicy ??
        await durableBuiltinToolApprovalPolicy({
          planning,
          readableAttachmentPaths: context.readableAttachmentPaths,
          denied: context.disableBuiltinTools,
        });
      const activeTools = planning
        ? ["Read"]
        : ["Read", "Write", "Edit", "Glob", "Grep"];
      return {
        ...rest,
        model: context.model,
        reasoning: context.reasoningEffort,
        activeTools: activeTools as never,
        builtinToolApprovalPolicy: approvalPolicy,
        instructions: HARNESS_SHELL_GUIDANCE,
        ...(context.mcpServers === undefined ? {} : { mcpServers: context.mcpServers }),
      };
    },
    builtinToolApprovalPolicy: { status: "denied" },
    sandboxConfig: { workDir: "." },
  });
}

export async function openClaudeSession(
  input: SessionInput,
): Promise<{ session: HarnessTurn; model: string }> {
  input.signal.throwIfAborted();
  const parsed = sessionConfigurationSchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid Claude session configuration");
  const configuration = parsed.data;
  const {
    sessionId,
    workspace,
    runtimeHome,
    gatewayBaseUrl,
    gatewayToken,
    model,
    reasoningEffort,
  } = configuration;
  if (reasoningEffort === "minimal" || reasoningEffort === "ultra") {
    throw unsupported("Claude does not support this reasoning level");
  }
  const planning = configuration.collaborationMode === "plan";
  if (planning && configuration.goal) {
    throw unsupported("A Claude planning turn cannot execute a goal");
  }
  const claudeGatewayBaseUrlValue = claudeGatewayBaseUrl(gatewayBaseUrl);
  const claudeConfigDir = runtimeHome === undefined
    ? undefined
    : join(runtimeHome, ".claude");
  const sandbox = createWorkspaceSandbox(workspace, "Task workspace", sessionId, { modelGatewayBaseUrl: gatewayBaseUrl, ...(input.host && {
    inheritProcessEnvironment: false,
    bashPath: input.host.bashPath,
    processEnvironment: input.host.environment,
  }), ...(input.host?.devServer ? { devServer: input.host.devServer } : {}) });
  return openHarnessV2Session({
    harnessId: "claude",
    configuration,
    input,
    sandbox,
    transcriptDir: claudeConfigDir && join(claudeConfigDir, "projects"),
    createAgent(mcpTools, approvalPolicy) {
      const activeTools = planning
        ? ["Read", ...Object.keys(mcpTools)]
        : ["Read", "Write", "Edit", "Glob", "Grep", ...(input.host ? ["Bash"] : []), ...Object.keys(mcpTools)];
      const harness = createClaudeCode({
        env: {
          ...(claudeConfigDir === undefined
            ? {}
            : { CLAUDE_CONFIG_DIR: claudeConfigDir }),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
          CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
          ENABLE_TOOL_SEARCH: "false",
          DISABLE_AUTOUPDATER: "1",
        },
      });
      return new HarnessAgent<HarnessV2, ToolSet>({
        harness: harness,
        auth: {
          mode: "direct",
          provider: "anthropic",
          env: {
            ANTHROPIC_BASE_URL: claudeGatewayBaseUrlValue,
            ANTHROPIC_AUTH_TOKEN: gatewayToken,
          },
        },
        getSandboxSession: async () => sandbox,
        model,
        ...(reasoningEffort === undefined ? {} : { reasoning: reasoningEffort }),
        ...(input.host?.skills?.length ? { skills: input.host.skills } : {}),
        tools: mcpTools,
        activeTools,
        builtinToolApprovalPolicy: approvalPolicy,
        instructions: HARNESS_SHELL_GUIDANCE,
        sandboxConfig: { workDir: ".", ...(input.host && { trustPolicy: {} }) },
      });
    },
  });
}

/**
 * Claude Code appends `/v1/messages` to `ANTHROPIC_BASE_URL`, while the
 * gateway base URL already ends with `/v1`. Keep any capability prefix that
 * precedes `/v1` but remove the trailing version segment.
 */
function claudeGatewayBaseUrl(gatewayBaseUrl: string): string {
  const url = new URL(gatewayBaseUrl);
  url.pathname = url.pathname.replace(/\/v1\/?$/u, "");
  return url.toString().replace(/\/$/u, "");
}

function unsupported(message: string): HarnessCapabilityUnsupportedError {
  return new HarnessCapabilityUnsupportedError({
    harnessId: "claude",
    message,
  });
}
