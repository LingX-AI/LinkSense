import { HarnessCapabilityUnsupportedError } from "@ai-sdk/harness";
import type { HarnessV2 } from "@ai-sdk/harness";
import type { HarnessAgentMcpServerConfig } from "@ai-sdk/harness/agent";
import type { Context, ToolSet } from "@ai-sdk/provider-utils";
import { HarnessAgent } from "@ai-sdk/harness/agent";
import { createAiSdk } from "@ai-sdk/harness-ai-sdk";
import { createAiSdkBuiltinTools } from "@ai-sdk/harness-ai-sdk/builtin-tools";
import { modelAutoCompactTokenLimitFor } from "@linksense/shared";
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

export type AiSdkSessionInput = SessionInput;

export const DURABLE_AI_SDK_AGENT_ID = "linksense-ai-sdk-v1";

export type DurableAiSdkBuiltinToolName = "bash" | "readFile" | "writeFile";

export type DurableAiSdkSessionContext = DurableHarnessSessionContextBase & {
  readonly activeTools?: readonly DurableAiSdkBuiltinToolName[];
};

export type DurableAiSdkCallOptions = { sessionId: string };
export type DurableAiSdkAgent = DurableHarnessAgent;
export type { DurableHarnessWorld };

/**
 * Builds the stable, reusable AI SDK durable Agent definition. All mutable
 * owner credentials, directories, models and permissions are resolved from
 * the session id on every call so one Agent/World can serve concurrent owners.
 */
export function createDurableAiSdkAgent(options: {
  world: DurableHarnessWorld;
  resolveContext: (
    sessionId: string,
  ) => DurableAiSdkSessionContext | undefined | Promise<DurableAiSdkSessionContext | undefined>;
}): DurableAiSdkAgent {
  const builtinTools = createAiSdkBuiltinTools();
  const defaultActiveTools: readonly DurableAiSdkBuiltinToolName[] = [
    "bash",
    "readFile",
    "writeFile",
  ];
  const requireContext = async (sessionId: string): Promise<DurableAiSdkSessionContext> => {
    const context = await options.resolveContext(sessionId);
    if (!context) {
      throw durableSessionUnauthorizedError(sessionId);
    }
    return context;
  };
  return new HarnessAgent<HarnessV2, ToolSet, Context, never, DurableAiSdkCallOptions>({
    id: DURABLE_AI_SDK_AGENT_ID,
    world: options.world,
    harness: createAiSdk({
      tools: {
        bash: builtinTools.bash,
        readFile: builtinTools.readFile,
        writeFile: builtinTools.writeFile,
      },
    }),
    getSandboxSession: async ({ sandboxId }) =>
      (await requireContext(sandboxId)).getSandbox(sandboxId),
    callOptionsSchema: z.object({ sessionId: z.uuid() }),
    auth: async ({ sessionId }) => {
      const context = await requireContext(sessionId);
      return {
        mode: "ai-gateway" as const,
        env: {
          AI_GATEWAY_BASE_URL: context.gatewayBaseUrl,
          AI_GATEWAY_API_KEY: context.gatewayToken,
        },
      };
    },
    prepareCall: async ({ options, ...rest }) => {
      const context = await requireContext(options.sessionId);
      if (context.reasoningEffort === "ultra") {
        throw unsupported("AI SDK does not support the ultra reasoning level");
      }
      const planning = context.collaborationMode === "plan";
      if (planning && context.goal) {
        throw unsupported("An AI SDK planning turn cannot execute a goal");
      }
      const activeTools = context.activeTools ??
        (planning || context.disableBuiltinTools ? ["readFile" as const] : defaultActiveTools);
      const approvalPolicy = context.approvalPolicy ??
        await durableBuiltinToolApprovalPolicy({
          planning,
          readableAttachmentPaths: context.readableAttachmentPaths,
          denied: context.disableBuiltinTools,
        });
      return {
        ...rest,
        model: context.model,
        reasoning: context.reasoningEffort,
        activeTools: [...activeTools],
        builtinToolApprovalPolicy: approvalPolicy,
        instructions: HARNESS_SHELL_GUIDANCE,
        ...(context.mcpServers === undefined ? {} : { mcpServers: context.mcpServers }),
      };
    },
    builtinToolApprovalPolicy: { status: "denied" },
    sandboxConfig: { workDir: "." },
  });
}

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
        harness: createAiSdk({
          ...(contextWindow && {
            compaction: {
              maxContextTokens: contextWindow,
              reserveTokens,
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
        auth: {
          mode: "ai-gateway",
          env: {
            AI_GATEWAY_BASE_URL: gatewayBaseUrl,
            AI_GATEWAY_API_KEY: gatewayToken,
          },
        },
        tools: mcpTools,
        activeTools,
        builtinToolApprovalPolicy: approvalPolicy,
        instructions: HARNESS_SHELL_GUIDANCE,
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
