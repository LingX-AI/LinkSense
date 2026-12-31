import { HarnessSandboxAuthenticationError } from "@ai-sdk/harness";
import type { HarnessV2 } from "@ai-sdk/harness";
import type {
  BuiltinToolApprovalPolicy,
  HarnessAgent,
  HarnessAgentMcpServerConfig,
} from "@ai-sdk/harness/agent";
import type { Context, Experimental_SandboxSession, ToolSet } from "@ai-sdk/provider-utils";
import type { harnessReasoningEffortSchema } from "./harness-v2-session.js";
import type { z } from "zod";

type HarnessAgentConstructorSettings = ConstructorParameters<
  typeof HarnessAgent<HarnessV2, ToolSet, Context, never, DurableHarnessCallOptions>
>[0];

export type DurableHarnessWorld = NonNullable<HarnessAgentConstructorSettings["world"]>;
export type DurableHarnessCallOptions = { sessionId: string };
export type DurableHarnessAgent = HarnessAgent<
  HarnessV2,
  ToolSet,
  Context,
  never,
  DurableHarnessCallOptions
>;

export type DurableCollaborationMode = "default" | "plan";
export type DurableGoal = {
  readonly objective: string;
  readonly tokenBudget?: number | null | undefined;
};

/**
 * Session-scoped settings that every durable harness factory resolves from
 * the persisted session id on each call. Nothing here is fixed at agent
 * construction time, so one stable Agent definition can serve concurrent
 * owners and rotate gateway leases without restarting.
 */
export const DURABLE_HARNESS_AUTH_PROVIDER_ID = "linksense-worker";

/**
 * Non-retryable authorization failure for a revoked or lease-less durable
 * session. Upstream classifies `HarnessSandboxAuthenticationError` as
 * `permanent` in both effect and drive error policies, so the harness finishes
 * the open turn with an error instead of re-enqueueing drives or nacking the
 * queue job.
 */
export function durableSessionUnauthorizedError(
  sessionId: string,
): HarnessSandboxAuthenticationError {
  return new HarnessSandboxAuthenticationError({
    message: `Durable harness session ${sessionId} is no longer authorized`,
    sandboxProviderId: DURABLE_HARNESS_AUTH_PROVIDER_ID,
  });
}

export type DurableHarnessSessionContextBase = {
  readonly model: string;
  readonly reasoningEffort: z.infer<typeof harnessReasoningEffortSchema>;
  readonly gatewayBaseUrl: string;
  readonly gatewayToken: string;
  readonly sandboxId?: string | undefined;
  readonly workspace?: string | undefined;
  readonly collaborationMode?: DurableCollaborationMode | undefined;
  readonly organizationMemoryEnabled?: boolean;
  readonly goal?: DurableGoal | undefined;
  readonly readableAttachmentPaths?: readonly string[] | undefined;
  readonly disableBuiltinTools?: true | undefined;
  readonly mcpServers?: Readonly<Record<string, HarnessAgentMcpServerConfig>> | undefined;
  readonly approvalPolicy?: BuiltinToolApprovalPolicy | undefined;
  readonly getSandbox: (
    sandboxId: string,
  ) => Experimental_SandboxSession | Promise<Experimental_SandboxSession>;
};
