import { isDeepStrictEqual } from "node:util";

import type { ConversationUserInputResponse } from "@linksense/shared";

import type {
  ConversationUserInputRequest,
  PrismaClient,
} from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";

/**
 * Native Codex form requests cannot be resumed by Harness V2. Preserve
 * idempotent reads of already-terminal records and reject pending delivery.
 */
export async function respondToFormUserInput(input: {
  prisma: PrismaClient;
  ownerId: string;
  conversationId: string;
  requestId: string;
  response?: ConversationUserInputResponse;
}): Promise<{ request: ConversationUserInputRequest; event: null }> {
  const request = await input.prisma.conversationUserInputRequest.findFirst({
    where: {
      id: input.requestId,
      conversationId: input.conversationId,
      ownerId: input.ownerId,
      requestKind: "form",
    },
  });
  if (!request) throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
  if (request.status === "answered") {
    if (
      !input.response ||
      request.responseSource === "recommendation" ||
      (request.resolvedAction === input.response.action &&
        input.response.action === "accept" &&
        isDeepStrictEqual(request.responseContentJson, input.response.content))
    ) {
      return { request, event: null };
    }
    throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
  }
  if (
    request.status === "cancelled" &&
    request.resolvedAction === "cancel" &&
    input.response?.action === "cancel"
  ) {
    return { request, event: null };
  }
  throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
}
