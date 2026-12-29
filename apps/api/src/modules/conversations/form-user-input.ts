import { isDeepStrictEqual } from "node:util";

import {
  conversationFormRecommendationDelayMs,
  conversationFormRequestedSchema,
  conversationFormResponseContentSchema,
  conversationFormResponseMatchesSchema,
  conversationFormResponseSemanticsMatchesSchema,
  conversationFormResponseSemanticsSchema,
  conversationFormWaitingPolicyMatchesSchema,
  conversationFormWaitingPolicySchema,
  coreMcpServerKey,
  type ConversationUserInputResponse,
  type HarnessFormExchange,
  type HarnessFormResult,
} from "@linksense/shared";

import {
  Prisma,
  type ConversationEvent,
  type ConversationUserInputRequest,
  type PrismaClient,
} from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import { nextConversationEventSequence } from "../events/sequence.js";

type FormChange = { request: ConversationUserInputRequest; event: ConversationEvent | null };
export const harnessFormPrefix = "harness-form:";

async function formEvent(
  tx: Prisma.TransactionClient,
  { id, conversationId, turnId, status }: ConversationUserInputRequest,
): Promise<ConversationEvent> {
  const sequenceNo = await nextConversationEventSequence(tx, conversationId);
  return tx.conversationEvent.create({ data: {
    conversationId, turnId, sequenceNo,
    eventType: "conversation.user_input_request.updated", visibility: "user_visible",
    payloadJson: { schema_version: 1, user_input_request_id: id, status },
    sseEventId: `${conversationId}:${sequenceNo}`,
  } });
}

async function assertLiveTurn(
  tx: Prisma.TransactionClient,
  input: { ownerId: string; conversationId: string; turnId: string; runtimeGeneration?: string },
): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM conversations
    WHERE id = ${input.conversationId}::uuid AND owner_id = ${input.ownerId}::uuid
      AND archive_status = 'active'
      ${input.runtimeGeneration ? Prisma.sql`AND runtime_generation = ${input.runtimeGeneration}::uuid` : Prisma.empty}
    FOR NO KEY UPDATE`;
  if (!rows.length) throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
  const turn = await tx.conversationTurn.findFirst({
    where: {
      id: input.turnId, conversationId: input.conversationId, submittedBy: input.ownerId,
      codexThreadId: null, codexTurnId: null, status: "running", interruptRequestedAt: null,
      collaborationMode: "default", taskKind: { not: "compact" },
    },
    select: { idempotencyKey: true },
  });
  if (!turn || turn.idempotencyKey?.startsWith("automation:")) throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
}

export async function exchangeHarnessForm(
  prisma: PrismaClient, ownerId: string, input: HarnessFormExchange,
): Promise<FormChange> {
  const { conversationId, turnId, requestId, form } = input;
  const codexItemId = harnessFormPrefix + requestId;
  return prisma.$transaction(async tx => {
    await assertLiveTurn(tx, { ...input, ownerId });
    const existing = await tx.conversationUserInputRequest.findFirst({
      where: { id: requestId, ownerId, conversationId, turnId, codexItemId, requestKind: "form" },
    });
    if (existing) {
      if (form && (existing.messageText !== form.message ||
        !isDeepStrictEqual(existing.formSchemaJson, form.requestedSchema) ||
        !isDeepStrictEqual(existing.formUiHintsJson, form.uiHints) ||
        !isDeepStrictEqual(existing.formWaitingPolicyJson, form.waitingPolicy) ||
        !isDeepStrictEqual(existing.formResponseSemanticsJson, form.responseSemantics))) {
        throw new AppError("CONFLICT");
      }
      return { request: existing, event: null };
    }
    if (!form) throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
    if (!conversationFormResponseSemanticsMatchesSchema(form.responseSemantics, form.requestedSchema) ||
      !conversationFormWaitingPolicyMatchesSchema(form.waitingPolicy, form.requestedSchema, form.responseSemantics)) {
      throw new AppError("VALIDATION_ERROR");
    }
    const request = await tx.conversationUserInputRequest.create({ data: {
      id: requestId, ownerId, conversationId, turnId, requestKind: "form", questionsJson: [],
      // The shared form table requires a numeric request id. The scoped UUID,
      // not a native JSON-RPC response, identifies this blocking MCP call.
      codexThreadId: harnessFormPrefix + conversationId, codexTurnId: turnId, codexItemId, nativeRequestId: 0n,
      serverName: coreMcpServerKey, messageText: form.message, formSchemaJson: form.requestedSchema,
      formUiHintsJson: form.uiHints, formResponseSemanticsJson: form.responseSemantics,
      formWaitingPolicyJson: form.waitingPolicy, status: "pending",
      autoResolveAt: form.waitingPolicy.kind === "optional" ? new Date(Date.now() + conversationFormRecommendationDelayMs) : null,
    } });
    return { request, event: await formEvent(tx, request) };
  });
}

export function harnessFormResult(request: ConversationUserInputRequest): HarnessFormResult {
  if (request.status === "pending") return { response: null };
  if (request.status === "answered" && request.resolvedAction === "accept") {
    return { response: { action: "accept", content: conversationFormResponseContentSchema.parse(request.responseContentJson) } };
  }
  if (request.status === "cancelled") return { response: { action: "cancel" } };
  throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
}

function terminalForm(request: ConversationUserInputRequest, response?: ConversationUserInputResponse): FormChange {
  if ((request.status === "answered" && (!response || request.responseSource === "recommendation" ||
      (request.resolvedAction === "accept" && response.action === "accept" &&
        isDeepStrictEqual(request.responseContentJson, response.content)))) ||
    (request.status === "cancelled" && request.resolvedAction === "cancel" && response?.action === "cancel")) {
    return { request, event: null };
  }
  throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
}

export async function respondToFormUserInput(input: {
  prisma: PrismaClient;
  ownerId: string;
  conversationId: string;
  requestId: string;
  response?: ConversationUserInputResponse;
}): Promise<FormChange> {
  const where = { id: input.requestId, conversationId: input.conversationId, ownerId: input.ownerId, requestKind: "form" };
  const stored = await input.prisma.conversationUserInputRequest.findFirst({ where });
  if (!stored) throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
  if (stored.status !== "pending") return terminalForm(stored, input.response);
  if (stored.codexItemId !== harnessFormPrefix + stored.id) throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
  return input.prisma.$transaction(async tx => {
    await assertLiveTurn(tx, stored);
    const current = await tx.conversationUserInputRequest.findFirst({ where });
    if (!current) throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
    if (current.status !== "pending") return terminalForm(current, input.response);
    const schema = conversationFormRequestedSchema.parse(current.formSchemaJson);
    const semantics = conversationFormResponseSemanticsSchema.parse(current.formResponseSemanticsJson);
    const policy = conversationFormWaitingPolicySchema.parse(current.formWaitingPolicyJson);
    if (!conversationFormWaitingPolicyMatchesSchema(policy, schema, semantics)) throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
    const now = new Date();
    const due = policy.kind === "optional" && current.autoResolveAt && current.autoResolveAt <= now;
    const recommended = due && input.response?.action !== "cancel";
    const response = recommended && policy.kind === "optional"
      ? { action: "accept" as const, content: policy.recommendation }
      : input.response;
    if (!response) return { request: current, event: null };
    const content = response.action === "accept" ? conversationFormResponseContentSchema.safeParse(response.content).data : undefined;
    if (response.action === "decline" || (response.action === "accept" &&
        (!content || !conversationFormResponseMatchesSchema(schema, content)))) throw new AppError("VALIDATION_ERROR");
    const request = await tx.conversationUserInputRequest.update({ where: { id: current.id }, data: {
      status: response.action === "accept" ? "answered" : "cancelled",
      resolvedAction: response.action, resolvedAt: now, responseSource: recommended ? "recommendation" : "user",
      responseContentJson: content ?? Prisma.DbNull,
    } });
    return { request, event: await formEvent(tx, request) };
  });
}
