import { HarnessCapabilityUnsupportedError } from "@ai-sdk/harness";
import type { HarnessV2 } from "@ai-sdk/harness";
import type { ToolSet } from "@ai-sdk/provider-utils";
import { HarnessAgent } from "@ai-sdk/harness/agent";
import { createAiSdk } from "@ai-sdk/harness-ai-sdk";
import { createAiSdkBuiltinTools } from "@ai-sdk/harness-ai-sdk/builtin-tools";
import { createOpenAI } from "@ai-sdk/openai";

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
    reasoningEffort,
  } = configuration;
  if (reasoningEffort === "ultra") {
    throw unsupported("AI SDK does not support the ultra reasoning level");
  }
  const planning = configuration.collaborationMode === "plan";
  if (planning && configuration.goal) {
    throw unsupported("An AI SDK planning turn cannot execute a goal");
  }

  const provider = createOpenAI({
    name: "linksense",
    baseURL: gatewayBaseUrl,
    apiKey: gatewayToken,
  });
  // AI SDK resolves string models through the default provider in this single-turn child.
  const previousProvider = globalThis.AI_SDK_DEFAULT_PROVIDER;
  globalThis.AI_SDK_DEFAULT_PROVIDER = provider;
  const sandbox = createWorkspaceSandbox(workspace, "Task workspace", sessionId, { ...(input.host && {
    inheritProcessEnvironment: false,
    bashPath: input.host.bashPath,
    processEnvironment: input.host.environment,
  }), });
  return openHarnessV2Session({
    harnessId: "ai-sdk",
    configuration,
    input,
    sandbox,
    onClose() {
      if (globalThis.AI_SDK_DEFAULT_PROVIDER === provider) {
        globalThis.AI_SDK_DEFAULT_PROVIDER = previousProvider;
      }
    },
    createAgent(mcpTools, approvalPolicy) {
      const builtinTools = createAiSdkBuiltinTools();
      const activeTools = planning
        ? ["readFile", ...Object.keys(mcpTools)]
        : ["bash", "readFile", "writeFile", ...Object.keys(mcpTools),
          ...(input.host?.skills?.length ? ["loadSkill"] : [])];
      return new HarnessAgent<HarnessV2, ToolSet>({
        harness: createAiSdk({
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
