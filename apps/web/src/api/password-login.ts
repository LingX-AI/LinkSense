import { apiRequest } from "@/api/client"
import { authSessionSchema, type AccessSession } from "@/api/contracts"

export function loginWithPassword(
  email: string,
  password: string
): Promise<AccessSession> {
  return apiRequest("/auth/login", {
    method: "POST",
    body: { email: email.trim(), password },
    schema: authSessionSchema,
    skipRefresh: true,
  })
}
