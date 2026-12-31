import { HarnessCapabilityUnsupportedError } from "@ai-sdk/harness";
import type { HarnessV2 } from "@ai-sdk/harness";
import type { Context, ToolSet } from "@ai-sdk/provider-utils";
import { HarnessAgent } from "@ai-sdk/harness/agent";
import { createPi } from "@ai-sdk/harness-pi";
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
  mergeHarnessInstructions,
  openHarnessV2Session,
  sessionConfigurationSchema,
  type HarnessTurn,
  type SessionInput,
} from "./harness-v2-session.js";
import { harnessModelLimits } from "./model-limits.js";
import { createWorkspaceSandbox } from "./workspace-sandbox.js";

export const DURABLE_PI_AGENT_ID = "linksense-pi-v1";

export type DurablePiSessionContext = DurableHarnessSessionContextBase & {
  readonly contextWindow?: number | undefined;
  readonly supportsImageInput?: boolean | undefined;
  readonly maxOutputTokens?: number | undefined;
};
export type DurablePiCallOptions = { sessionId: string };
export type DurablePiAgent = DurableHarnessAgent;

/**
 * Builds the stable Pi durable Agent. The Pi provider (URL, token, model and
 * context window) is constructed per drive from the session id, so an A/B
 * lease rotation never mutates another session's upstream or history.
 */
export function createDurablePiAgent(options: {
  world: DurableHarnessWorld;
  resolveContext: (
    sessionId: string,
  ) => DurablePiSessionContext | undefined | Promise<DurablePiSessionContext | undefined>;
}): DurablePiAgent {
  const requireContext = async (sessionId: string): Promise<DurablePiSessionContext> => {
    const context = await options.resolveContext(sessionId);
    if (!context) throw durableSessionUnauthorizedError(sessionId);
    return context;
  };
  return new HarnessAgent<HarnessV2, ToolSet, Context, never, DurablePiCallOptions>({
    id: DURABLE_PI_AGENT_ID,
    world: options.world,
    harness: createPi({
      providers: async ({ sessionId }) => {
        const context = await requireContext(sessionId);
        return {
          linksense: {
            baseUrl: context.gatewayBaseUrl,
            api: "openai-responses",
            apiKey: context.gatewayToken,
            models: [{
              id: context.model,
              name: context.model,
              reasoning: true,
              thinkingLevelMap: { xhigh: "xhigh", max: "max" },
              input: context.supportsImageInput === false ? ["text"] : ["text", "image"],
              ...harnessModelLimits(context),
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            }],
          },
        };
      },
    }),
    getSandboxSession: async ({ sandboxId }) =>
      (await requireContext(sandboxId)).getSandbox(sandboxId),
    callOptionsSchema: z.object({ sessionId: z.uuid() }),
    auth: async ({ sessionId }) => {
      const context = await requireContext(sessionId);
      return {
        mode: "direct" as const,
        provider: "openai",
        env: {
          OPENAI_API_KEY: context.gatewayToken,
          OPENAI_BASE_URL: context.gatewayBaseUrl,
        },
      };
    },
    prepareCall: async ({ options, ...rest }) => {
      const context = await requireContext(options.sessionId);
      if (context.reasoningEffort === "ultra") {
        throw unsupported("Pi does not support the ultra reasoning level");
      }
      const planning = context.collaborationMode === "plan";
      if (planning && context.goal) {
        throw unsupported("A Pi planning turn cannot execute a goal");
      }
      const approvalPolicy = context.approvalPolicy ??
        await durableBuiltinToolApprovalPolicy({
          planning,
          readableAttachmentPaths: context.readableAttachmentPaths,
          denied: context.disableBuiltinTools,
        });
      const activeTools = planning
        ? ["read"]
        : ["read", "write", "edit", "bash", "grep", "find", "ls"];
      return {
        ...rest,
        model: `linksense/${context.model}`,
        reasoning: context.reasoningEffort,
        activeTools: activeTools as never,
        builtinToolApprovalPolicy: approvalPolicy,
        instructions: mergeHarnessInstructions(),
        ...(context.mcpServers === undefined ? {} : { mcpServers: context.mcpServers }),
      };
    },
    builtinToolApprovalPolicy: { status: "denied" },
    sandboxConfig: { workDir: "." },
  });
}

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
    reasoningEffort,
  } = configuration;
  if (reasoningEffort === "ultra") {
    throw unsupported("Pi does not support the ultra reasoning level");
  }
  const planning = configuration.collaborationMode === "plan";
  if (planning && configuration.goal) {
    throw unsupported("A Pi planning turn cannot execute a goal");
  }
  // A full-window placeholder makes Pi's overflow recovery buffer every streamed step.
  const limits = harnessModelLimits({
    contextWindow: configuration.contextWindow,
    maxOutputTokens: configuration.maxOutputTokens ?? 16_384,
  });
  const reserveTokens = limits.contextWindow - modelAutoCompactTokenLimitFor(limits.contextWindow);
  const compaction = {
    maxContextTokens: limits.contextWindow,
    reserveTokens,
    keepRecentTokens: Math.min(20_000, reserveTokens),
    recoverLength: configuration.maxOutputTokens === undefined,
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
              input: (input.host?.imageInput ?? configuration.supportsImageInput ?? true) ? ["text", "image"] : ["text"],
              ...limits,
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
        instructions: mergeHarnessInstructions([
          `Current working directory: ${workspace}`,
          'Use this directory for relative paths and when a tool asks for a working directory.',
        ].join('\n')),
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
