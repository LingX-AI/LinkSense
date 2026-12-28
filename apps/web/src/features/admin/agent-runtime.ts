import {
  agentRuntimeActionSchema,
  agentPackageProgressSchema,
  prepareAgentPackageSchema,
  agentRuntimeStatusSchema,
  aiHarnessSettingsSchema,
  type AgentPackageFailure,
  type AgentPackagePreparingProgress,
  type AgentRuntimeAction,
  type AgentRuntimeStatus,
  type AiHarnessKind,
  type AiHarnessSettings,
} from "@linksense/shared"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiRequest } from "@/api/client"
import {
  getLoginSessionBoundary,
  isLoginSessionCurrent,
  type LoginSessionBoundary,
} from "@/api/session"

const runtimePath = "/admin/agent-runtime"
export const agentRuntimeQueryKey = ["admin", "agent-runtime"] as const
export const aiHarnessSettingsPath = "/admin/ai-harness-settings"
export class AgentPackageError extends Error {
  readonly reason: AgentPackageFailure

  constructor(reason: AgentPackageFailure = "download_failed") {
    super(reason)
    this.reason = reason
  }
}

// Only the first request starts work. A late response from another login or
// an abandoned screen must not save a different administrator's selection.
export async function prepareAgentPackage(
  harness: AiHarnessKind,
  loginSessionBoundary: LoginSessionBoundary,
  signal: AbortSignal,
  onProgress?: (progress: AgentPackagePreparingProgress) => void
): Promise<void> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)])
  for (let start = true; ; start = false) {
    deadline.throwIfAborted()
    if (!isLoginSessionCurrent(loginSessionBoundary))
      throw new AgentPackageError()
    const result = await apiRequest(aiHarnessSettingsPath + "/prepare", {
      method: "POST",
      body: prepareAgentPackageSchema.parse({ harness, start }),
      schema: agentPackageProgressSchema,
      loginSessionBoundary,
      signal: deadline,
    })
    if (result.status === "ready") return
    if (result.status === "failed") throw new AgentPackageError(result.error)
    onProgress?.(result)
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}
export const aiHarnessSettingsQueryKey = [
  "admin",
  "ai-harness-settings",
] as const

export function useAiHarnessSettings(placeholderData?: AiHarnessSettings) {
  return useQuery({
    queryKey: aiHarnessSettingsQueryKey,
    placeholderData,
    queryFn: ({ signal }) =>
      apiRequest(aiHarnessSettingsPath, {
        schema: aiHarnessSettingsSchema,
        signal,
      }),
  })
}

export function runtimeBusy({ phase }: AgentRuntimeStatus) {
  return phase !== "idle" && phase !== "failed"
}

export function useAgentRuntimeStatus(enabled = true) {
  return useQuery({
    queryKey: agentRuntimeQueryKey,
    enabled,
    queryFn: ({ signal }) =>
      apiRequest(runtimePath, { schema: agentRuntimeStatusSchema, signal }),
    staleTime: 15_000,
    refetchOnWindowFocus: "always",
    refetchInterval: ({ state }) =>
      state.data && !state.error && runtimeBusy(state.data) ? 2_000 : false,
  })
}

export function useAgentRuntimeAction() {
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: ({
      action,
      loginSessionBoundary,
    }: {
      action: AgentRuntimeAction
      loginSessionBoundary: LoginSessionBoundary
    }) =>
      apiRequest(runtimePath, {
        method: "POST",
        body: agentRuntimeActionSchema.parse(action),
        schema: agentRuntimeStatusSchema,
        loginSessionBoundary,
      }),
    onSuccess: async (status, { loginSessionBoundary }) => {
      if (!isLoginSessionCurrent(loginSessionBoundary)) return
      await queryClient.cancelQueries({
        queryKey: agentRuntimeQueryKey,
        exact: true,
      })
      if (isLoginSessionCurrent(loginSessionBoundary))
        queryClient.setQueryData(agentRuntimeQueryKey, status)
    },
    onError: async (_, { loginSessionBoundary }) => {
      // Another administrator may have started the operation, or its reply was lost.
      if (isLoginSessionCurrent(loginSessionBoundary))
        await queryClient.invalidateQueries({
          queryKey: agentRuntimeQueryKey,
          exact: true,
        })
    },
  })
  return {
    pending: mutation.isPending,
    error: mutation.error,
    run(action: AgentRuntimeAction) {
      if (!mutation.isPending)
        mutation.mutate({
          action,
          loginSessionBoundary: getLoginSessionBoundary(),
        })
    },
  }
}
