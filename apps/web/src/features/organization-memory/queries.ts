import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { z } from "zod"
import {
  adminOrganizationMemorySnapshotSchema,
  organizationMemoryEntrySchema,
  organizationMemoryProposalListSchema,
  organizationMemoryProposalSchema,
  organizationMemorySettingsInputSchema,
  organizationMemorySnapshotSchema,
  organizationMemoryWithdrawalSchema,
  type AdminOrganizationMemorySnapshot,
  type OrganizationMemoryChange,
  type OrganizationMemoryReviewInput,
  type OrganizationMemorySnapshot,
} from "@linksense/shared"

import { apiRequest } from "@/api/client"

type Scope = "member" | "admin"
const paths = {
  member: "/organization-memory",
  admin: "/admin/organization-memory",
} as const
const deletionPaths = {
  entry: `${paths.admin}/entries`,
  adminProposal: `${paths.admin}/proposals`,
  memberProposal: `${paths.member}/proposals`,
}
export type MemoryDeletionTarget = keyof typeof deletionPaths
const keys = {
  all: ["organization-memory"] as const,
  snapshot: (scope: Scope) =>
    ["organization-memory", scope, "snapshot"] as const,
  proposals: (scope: Scope, all: boolean) =>
    ["organization-memory", scope, "proposals", all] as const,
}

export function useOrganizationMemory() {
  return useQuery({
    queryKey: keys.snapshot("member"),
    queryFn: ({ signal }) =>
      apiRequest(paths.member, {
        schema: organizationMemorySnapshotSchema,
        signal,
      }),
  })
}

export function useAdminOrganizationMemory() {
  return useQuery({
    queryKey: keys.snapshot("admin"),
    queryFn: ({ signal }) =>
      apiRequest(paths.admin, {
        schema: adminOrganizationMemorySnapshotSchema,
        signal,
      }),
  })
}

export function useOrganizationMemoryProposals(
  scope: Scope,
  enabled: boolean,
  all = false
) {
  return useQuery({
    enabled,
    queryKey: keys.proposals(scope, all),
    queryFn: ({ signal }) =>
      apiRequest(`${paths[scope]}/proposals${all ? "?scope=all" : ""}`, {
        schema: organizationMemoryProposalListSchema,
        signal,
      }),
  })
}

export function useSaveOrganizationMemory(
  scope: Scope,
  previousRequestId?: string
) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (body: OrganizationMemoryChange) => {
      if (scope === "admin") {
        return await apiRequest(`${paths.admin}/entries`, {
          method: "POST",
          body,
          schema: organizationMemoryEntrySchema,
        })
      }
      const proposalPath = `${paths.member}/proposals`
      return await apiRequest(
        previousRequestId
          ? `${proposalPath}/${previousRequestId}/resubmit`
          : proposalPath,
        {
          method: "POST",
          body,
          schema: organizationMemoryProposalSchema,
        }
      )
    },
    onSettled: () => client.invalidateQueries({ queryKey: keys.all }),
  })
}

export function useOrganizationMemorySettings() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (enabled: boolean) =>
      apiRequest(`${paths.admin}/settings`, {
        method: "PATCH",
        body: { enabled },
        schema: organizationMemorySettingsInputSchema,
      }),
    onSuccess: async ({ enabled }) => {
      await client.cancelQueries({ queryKey: keys.all })
      client.setQueryData<AdminOrganizationMemorySnapshot>(
        keys.snapshot("admin"),
        (snapshot) => snapshot && { ...snapshot, enabled }
      )
      if (!enabled) {
        client.setQueryData<OrganizationMemorySnapshot>(
          keys.snapshot("member"),
          { enabled, entries: [] }
        )
      }
      await client.invalidateQueries({ queryKey: keys.all })
    },
  })
}

export function useReviewOrganizationMemory(id: string, withdrawalId?: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (body: OrganizationMemoryReviewInput) => {
      const proposalPath = `${paths.admin}/proposals/${id}`
      if (withdrawalId) {
        return await apiRequest(
          `${proposalPath}/withdrawals/${withdrawalId}/review`,
          {
            method: "POST",
            body,
            schema: organizationMemoryWithdrawalSchema,
          }
        )
      }
      return await apiRequest(`${proposalPath}/review`, {
        method: "POST",
        body,
        schema: organizationMemoryProposalSchema,
      })
    },
    onSettled: () => client.invalidateQueries({ queryKey: keys.all }),
  })
}

export function useWithdrawOrganizationMemory() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest(`${paths.member}/proposals/${id}/withdrawals`, {
        method: "POST",
        schema: organizationMemoryWithdrawalSchema,
      }),
    onSettled: () => client.invalidateQueries({ queryKey: keys.all }),
  })
}

export function useDeleteOrganizationMemory(
  id: string,
  target: MemoryDeletionTarget
) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      apiRequest(`${deletionPaths[target]}/${id}`, {
        method: "DELETE",
        schema: z.null(),
      }),
    onSettled: () => client.invalidateQueries({ queryKey: keys.all }),
  })
}
