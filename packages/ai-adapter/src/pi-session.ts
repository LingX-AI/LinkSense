import { HarnessCapabilityUnsupportedError } from "@ai-sdk/harness";
import type { HarnessV2 } from "@ai-sdk/harness";
import type { ToolSet } from "@ai-sdk/provider-utils";
import { HarnessAgent } from "@ai-sdk/harness/agent";
import { createPi } from "@ai-sdk/harness-pi";
import { modelAutoCompactTokenLimitFor } from "@linksense/shared";

import {
  openHarnessV2Session,
  sessionConfigurationSchema,
  type HarnessTurn,
  type SessionInput,
} from "./harness-v2-session.js";
import { createWorkspaceSandbox } from "./workspace-sandbox.js";

export async function openPiSession(
  input: SessionInput,
): Promise<{ session: HarnessTurn; model: string }> {
  input.signal.throwIfAborted();
  const parsed = sessionConfigurationSchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid Pi session configuration");
  const configuration = parsed.data;
  const {
    sessionId,
    workspace,
    gatewayBaseUrl,
    gatewayToken,
    model,
    contextWindow,
    reasoningEffort,
  } = configuration;
  if (reasoningEffort === "ultra") {
    throw unsupported("Pi does not support the ultra reasoning level");
  }
  const planning = configuration.collaborationMode === "plan";
  if (planning && configuration.goal) {
    throw unsupported("A Pi planning turn cannot execute a goal");
  }
  const effectiveContextWindow = contextWindow ?? 128_000;
  const reserveTokens =
    effectiveContextWindow - modelAutoCompactTokenLimitFor(effectiveContextWindow);
  const compaction = {
    maxContextTokens: effectiveContextWindow,
    reserveTokens,
    keepRecentTokens: Math.min(20_000, reserveTokens),
  };
  const sandbox = createWorkspaceSandbox(workspace, "Task workspace", sessionId, { ...(input.host && {
    inheritProcessEnvironment: false,
    bashPath: input.host.bashPath,
    processEnvironment: input.host.environment,
  }), ...(input.host?.devServer ? { devServer: input.host.devServer } : {}) });
  return openHarnessV2Session({
    harnessId: "pi",
    configuration,
    input,
    sandbox,
    createAgent(mcpTools, approvalPolicy) {
      const activeTools = planning
        ? ["read", ...Object.keys(mcpTools)]
        : [
            "read",
            "write",
            "edit",
            "bash",
            "grep",
            "find",
            "ls",
            ...Object.keys(mcpTools),
          ];
      const harness = createPi({
        providers: {
          linksense: {
            baseUrl: gatewayBaseUrl,
            api: "openai-responses",
            apiKey: gatewayToken,
            models: [{
              id: model,
              name: model,
              reasoning: input.host ? reasoningEffort !== undefined : true,
              thinkingLevelMap: { xhigh: "xhigh", max: "max" },
              input: input.host?.imageInput ? ["text", "image"] : ["text"],
              contextWindow: effectiveContextWindow,
              maxTokens: 16_384,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            }],
          },
        },
        compaction,
      });
      return new HarnessAgent<HarnessV2, ToolSet>({
        harness,
        getSandboxSession: async () => sandbox,
        auth: {
          mode: "direct",
          provider: "openai",
          env: { OPENAI_API_KEY: gatewayToken, OPENAI_BASE_URL: gatewayBaseUrl },
        },
        model: `linksense/${model}`,
        ...(reasoningEffort === undefined ? {} : { reasoning: reasoningEffort }),
        ...(input.host?.skills?.length ? { skills: input.host.skills } : {}),
        // Pi's system prompt omits its working directory, so the model otherwise
        // guesses absolute paths from skill locations instead of the workspace.
        instructions: [
          `Current working directory: ${workspace}`,
          'Use this directory for relative paths and when a tool asks for a working directory.',
        ].join('\n'),
        tools: mcpTools,
        activeTools,
        builtinToolApprovalPolicy: approvalPolicy,
        sandboxConfig: { workDir: ".", ...(input.host && { trustPolicy: {} }) },
      });
    },
  });
}

function unsupported(message: string): HarnessCapabilityUnsupportedError {
  return new HarnessCapabilityUnsupportedError({ harnessId: "pi", message });
}
