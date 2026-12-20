import { HarnessCapabilityUnsupportedError } from "@ai-sdk/harness";
import type { HarnessV2 } from "@ai-sdk/harness";
import type { ToolSet } from "@ai-sdk/provider-utils";
import { HarnessAgent } from "@ai-sdk/harness/agent";
import { createAiSdk } from "@ai-sdk/harness-ai-sdk";
import { createAiSdkBuiltinTools } from "@ai-sdk/harness-ai-sdk/builtin-tools";
import { createOpenAI } from "@ai-sdk/openai";
import { modelAutoCompactTokenLimitFor } from "@linksense/shared";

import {
  openHarnessV2Session,
  sessionConfigurationSchema,
  type HarnessTurn,
  type SessionInput,
} from "./harness-v2-session.js";
import { createWorkspaceSandbox } from "./workspace-sandbox.js";

export type AiSdkSessionInput = SessionInput;

export async function openAiSdkSession(
  input: AiSdkSessionInput,
): Promise<{ session: HarnessTurn; model: string }> {
  input.signal.throwIfAborted();
  const parsed = sessionConfigurationSchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid AI SDK session configuration");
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
    throw unsupported("AI SDK does not support the ultra reasoning level");
  }
  const planning = configuration.collaborationMode === "plan";
  if (planning && configuration.goal) {
    throw unsupported("An AI SDK planning turn cannot execute a goal");
  }

  const reserveTokens = contextWindow === undefined ? 0 : contextWindow - modelAutoCompactTokenLimitFor(contextWindow);
  const languageModel = createOpenAI({
    name: "linksense",
    baseURL: gatewayBaseUrl,
    apiKey: gatewayToken,
  }).languageModel(model);
  const sandbox = createWorkspaceSandbox(workspace, "Task workspace", sessionId, { ...(input.host && {
    inheritProcessEnvironment: false,
    bashPath: input.host.bashPath,
    processEnvironment: input.host.environment,
  }), ...(input.host?.devServer ? { devServer: input.host.devServer } : {}) });
  return openHarnessV2Session({
    harnessId: "ai-sdk",
    configuration,
    input,
    sandbox,
    createAgent(mcpTools, approvalPolicy) {
      const builtinTools = createAiSdkBuiltinTools();
      const activeTools = planning
        ? ["readFile", ...Object.keys(mcpTools)]
        : ["bash", "readFile", "writeFile", ...Object.keys(mcpTools),
          ...(input.host?.skills?.length ? ["loadSkill"] : [])];
      return new HarnessAgent<HarnessV2, ToolSet>({
        // Scope even the fallback to this loopback route. Never inherit host Gateway credentials.
        auth: { mode: "ai-gateway", env: { AI_GATEWAY_BASE_URL: gatewayBaseUrl, AI_GATEWAY_API_KEY: gatewayToken } },
        harness: createAiSdk({
          prepareStep: () => ({ model: languageModel }),
          ...(contextWindow && {
            compaction: {
              maxContextTokens: contextWindow,
              reserveTokens,
              // Cap the SDK's default recent history budget for smaller models.
              keepRecentTokens: Math.min(20_000, reserveTokens),
            },
          }),
          tools: {
            bash: builtinTools.bash,
            readFile: builtinTools.readFile,
            writeFile: builtinTools.writeFile,
          },
        }),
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
    harnessId: "ai-sdk",
    message,
  });
}
