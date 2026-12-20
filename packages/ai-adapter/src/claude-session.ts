import { join } from "node:path";

import { HarnessCapabilityUnsupportedError } from "@ai-sdk/harness";
import type { HarnessV2 } from "@ai-sdk/harness";
import type { ToolSet } from "@ai-sdk/provider-utils";
import { HarnessAgent } from "@ai-sdk/harness/agent";
import {
  createClaudeCode,
  type ClaudeCodeHarnessSettings,
} from "@ai-sdk/harness-claude-code";

import {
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
  const gatewayOrigin = new URL(gatewayBaseUrl).origin;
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
            ANTHROPIC_BASE_URL: gatewayOrigin,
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
        sandboxConfig: { workDir: ".", ...(input.host && { trustPolicy: {} }) },
      });
    },
  });
}

function unsupported(message: string): HarnessCapabilityUnsupportedError {
  return new HarnessCapabilityUnsupportedError({
    harnessId: "claude",
    message,
  });
}
