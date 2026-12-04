import { z } from "zod"

import { apiRequest, ApiError } from "@/api/client"
import {
  conversationDetailSchema,
  conversationSchema,
  paginatedSchema,
} from "@/api/contracts"

import type { LoginSessionBoundary } from "@/api/session"

export const desktopCloudConversationIdSchema = z.uuid()

const desktopCloudListSchema = paginatedSchema(conversationSchema).transform(
  (page) => ({
    ...page,
    items: page.items.filter(
      (conversation) => conversation.execution_target === "cloud"
    ),
  })
)

export function listDesktopCloudConversations({
  archived,
  cursor,
  search,
  signal,
  loginSessionBoundary,
}: {
  archived: boolean
  cursor: string | undefined
  search: string
  signal: AbortSignal
  loginSessionBoundary: LoginSessionBoundary
}) {
  return apiRequest("/conversations", {
    schema: desktopCloudListSchema,
    query: { archived, cursor, execution_target: "cloud", limit: 30, search },
    signal,
    loginSessionBoundary,
  })
}

export async function readDesktopCloudConversation(
  id: string,
  aroundTurn: number | undefined,
  signal: AbortSignal,
  loginSessionBoundary: LoginSessionBoundary
) {
  const result = await apiRequest(`/conversations/${id}`, {
    schema: conversationDetailSchema,
    query: { around_turn: aroundTurn, execution_target: "cloud" },
    signal,
    loginSessionBoundary,
  })
  if (result.id !== id || result.execution_target !== "cloud") {
    throw new ApiError({ status: 404, errorCode: "NOT_FOUND" })
  }
  return result
}
