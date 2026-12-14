import {
  agentRuntimeActionSchema,
  agentRuntimeStatusSchema,
  type AgentRuntimeAction,
  type AgentRuntimeStatus,
  type AiHarnessKind,
} from "@linksense/shared"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiRequest } from "@/api/client"
import {
  getLoginSessionBoundary,
  isLoginSessionCurrent,
  type LoginSessionBoundary,
} from "@/api/session"

export const harnessNames: Record<AiHarnessKind, string> = {
  codex: "Codex",
  pi: "Pi",
  dsh: "DSH",
}

const runtimePath = "/admin/agent-runtime"
export const agentRuntimeQueryKey = ["admin", "agent-runtime"] as const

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
