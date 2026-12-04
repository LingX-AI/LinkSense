import { htmlPreviewSourceSchema } from "@linksense/shared"
import { apiRequest } from "@/api/client"
import type { LoginSessionBoundary } from "@/api/session"

export function openHtmlPreview(
  conversationId: string,
  fileId: string,
  signal: AbortSignal,
  sessionId?: string,
  options?: {
    executionTarget: "cloud"
    loginSessionBoundary: LoginSessionBoundary
  }
) {
  return apiRequest(
    `/conversations/${conversationId}/files/${fileId}/html-preview`,
    {
      method: "POST",
      body: sessionId ? { session_id: sessionId } : {},
      schema: htmlPreviewSourceSchema,
      signal,
      ...(options && {
        query: { execution_target: options.executionTarget },
        loginSessionBoundary: options.loginSessionBoundary,
      }),
    }
  )
}
