import { isDeepStrictEqual } from "node:util";

import {
  LINKSENSE_HARNESS_FORM_THREAD_ID,
  conversationFormRecommendationDelayMs,
  conversationFormRequestedSchema,
  conversationFormResponseContentSchema,
  conversationFormResponseMatchesSchema,
  conversationFormResponseSemanticsMatchesSchema,
  conversationFormResponseSemanticsSchema,
  conversationFormWaitingPolicyMatchesSchema,
  conversationFormWaitingPolicySchema,
  coreMcpServerKey,
  type ConversationFormRequestedSchema,
  type ConversationFormResponseContent,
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
import type { RunnerClient } from "../../adapters/runner.js";
import { AppError } from "../../lib/errors.js";
import { nextConversationEventSequence } from "../events/sequence.js";

type FormChange = { request: ConversationUserInputRequest; event: ConversationEvent | null };
type FormResponseInput = {
  prisma: PrismaClient;
  runner: Pick<RunnerClient, "respondUserInputRequest">;
  ownerId: string;
  conversationId: string;
  requestId: string;
  response?: ConversationUserInputResponse;
  now?: Date;
};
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
    (request.status === "cancelled" && request.resolvedAction === "cancel" && (!response || response.action === "cancel"))) {
    return { request, event: null };
  }
  throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
}

function formResponseRules(
  request: ConversationUserInputRequest,
  now: Date,
): { schema: ConversationFormRequestedSchema; recommendation: ConversationFormResponseContent | undefined } {
  const schema = conversationFormRequestedSchema.parse(request.formSchemaJson);
  const semantics = conversationFormResponseSemanticsSchema.parse(request.formResponseSemanticsJson);
  const policy = request.formWaitingPolicyJson === null
    ? { kind: "required" as const }
    : conversationFormWaitingPolicySchema.parse(request.formWaitingPolicyJson);
  if (!conversationFormWaitingPolicyMatchesSchema(policy, schema, semantics)) {
    throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
  }
  const recommendation = policy.kind === "optional" && request.autoResolveAt !== null && request.autoResolveAt <= now
    ? policy.recommendation
    : undefined;
  return { schema, recommendation };
}

function formResponseContent(
  schema: ConversationFormRequestedSchema,
  response: ConversationUserInputResponse,
): ConversationFormResponseContent | null {
  if (response.action === "cancel") return null;
  if (response.action === "accept") {
    const content = conversationFormResponseContentSchema.safeParse(response.content).data;
    if (content && conversationFormResponseMatchesSchema(schema, content)) return content;
  }
  throw new AppError("VALIDATION_ERROR");
}

export async function respondToFormUserInput(input: FormResponseInput): Promise<FormChange> {
  const where = { id: input.requestId, conversationId: input.conversationId, ownerId: input.ownerId, requestKind: "form" };
  const stored = await input.prisma.conversationUserInputRequest.findFirst({ where });
  if (!stored) throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
  if (stored.status !== "pending" && stored.status !== "answering") return terminalForm(stored, input.response);
  // Numeric requests still belong to the waiting Runner. UUID requests are consumed by polling.
  if (stored.codexItemId !== harnessFormPrefix + stored.id) return respondToRunnerForm(input, where);
  if (stored.status !== "pending") return terminalForm(stored, input.response);
  return input.prisma.$transaction(async tx => {
    await assertLiveTurn(tx, stored);
    const current = await tx.conversationUserInputRequest.findFirst({ where });
    if (!current) throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
    if (current.status !== "pending") return terminalForm(current, input.response);
    const now = input.now ?? new Date();
    const { schema, recommendation } = formResponseRules(current, now);
    const recommended = recommendation !== undefined && input.response?.action !== "cancel";
    const response = recommended
      ? { action: "accept" as const, content: recommendation }
      : input.response;
    if (!response) return { request: current, event: null };
    const content = formResponseContent(schema, response);
    const request = await tx.conversationUserInputRequest.update({ where: { id: current.id }, data: {
      status: response.action === "accept" ? "answered" : "cancelled",
      resolvedAction: response.action, resolvedAt: now, responseSource: recommended ? "recommendation" : "user",
      responseContentJson: content ?? Prisma.DbNull,
    } });
    return { request, event: await formEvent(tx, request) };
  });
}

async function respondToRunnerForm(
  input: FormResponseInput,
  where: Prisma.ConversationUserInputRequestWhereInput,
): Promise<FormChange> {
  const now = input.now ?? new Date();
  const claimed = await input.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM conversations WHERE id = ${input.conversationId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM conversation_user_input_requests WHERE id = ${input.requestId}::uuid FOR UPDATE`;
    const request = await tx.conversationUserInputRequest.findFirst({ where });
    if (!request) throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
    if (request.status !== "pending" && request.status !== "answering") {
      return { ...terminalForm(request, input.response), response: null, done: true };
    }
    const [conversation, turn] = await Promise.all([
      tx.conversation.findFirst({
        where: {
          id: input.conversationId,
          ownerId: input.ownerId,
          archiveStatus: "active",
        },
      }),
      tx.conversationTurn.findFirst({
        where: {
          id: request.turnId,
          conversationId: input.conversationId,
          submittedBy: input.ownerId,
          status: "running",
          interruptRequestedAt: null,
        },
      }),
    ]);
    const harnessForm = request.codexThreadId === LINKSENSE_HARNESS_FORM_THREAD_ID;
    const identityMatches = harnessForm
      ? turn?.codexThreadId === null &&
        turn?.codexTurnId === null &&
        request.codexTurnId === turn.id
      : conversation?.codexThreadId === request.codexThreadId &&
        turn?.codexThreadId === request.codexThreadId &&
        turn?.codexTurnId === request.codexTurnId;
    if (!conversation || !turn || !identityMatches || request.nativeRequestId === null) {
      throw new AppError("USER_INPUT_REQUEST_UNAVAILABLE");
    }
    const { schema, recommendation } = formResponseRules(request, now);
    const useRecommendation = recommendation !== undefined && input.response?.action !== "cancel";
    if (!input.response && recommendation === undefined) return { request, response: null, done: true };
    if (request.status === "answering") {
      if (now.getTime() - request.updatedAt.getTime() < 30_000) {
        return { request, response: null, done: true };
      }
      // The first claimant owns both the answer and its source. A scheduled
      // timeout must never replace a user's already accepted submission.
      if (
        (!input.response && request.responseSource !== "recommendation") ||
        (input.response &&
          request.responseSource === "user" &&
          (input.response.action !== request.resolvedAction ||
            (input.response.action === "accept" &&
              !isDeepStrictEqual(input.response.content, request.responseContentJson))))
      ) {
        return { request, response: null, done: true };
      }
      const response: ConversationUserInputResponse = request.resolvedAction === "accept"
        ? {
            action: "accept",
            content: conversationFormResponseContentSchema.parse(request.responseContentJson),
          }
        : { action: "cancel" };
      const reclaimed = await tx.conversationUserInputRequest.update({
        where: { id: request.id },
        data: { updatedAt: now },
      });
      return {
        request: reclaimed,
        response,
        done: false,
        harnessForm,
        codexThreadId: request.codexThreadId,
        codexTurnId: request.codexTurnId,
        codexItemId: request.codexItemId,
        nativeRequestId: Number(request.nativeRequestId),
      };
    }
    const reserved = request.responseSource !== null && request.resolvedAction !== null;
    const response: ConversationUserInputResponse = reserved
      ? request.resolvedAction === "accept"
        ? {
            action: "accept",
            content: conversationFormResponseContentSchema.parse(request.responseContentJson),
          }
        : { action: "cancel" }
      : useRecommendation
        ? { action: "accept", content: recommendation }
        : input.response ?? { action: "cancel" };
    const content = formResponseContent(schema, response);
    const stored = await tx.conversationUserInputRequest.update({
      where: { id: request.id },
      data: {
        status: "answering",
        resolvedAction: response.action,
        responseSource: reserved
          ? request.responseSource
          : useRecommendation
            ? "recommendation"
            : "user",
        responseContentJson: content ?? Prisma.DbNull,
      },
    });
    return {
      request: stored,
      response,
      done: false,
      harnessForm,
      codexThreadId: request.codexThreadId,
      codexTurnId: request.codexTurnId,
      codexItemId: request.codexItemId,
      nativeRequestId: Number(request.nativeRequestId),
    };
  });
  if (claimed.done || !claimed.response) return { request: claimed.request, event: null };
  try {
    await input.runner.respondUserInputRequest({
      conversationId: input.conversationId,
      ownerId: input.ownerId,
      requestId: claimed.nativeRequestId,
      turnId: claimed.codexTurnId,
      itemId: claimed.codexItemId,
      response: claimed.response,
      ...(claimed.harnessForm
        ? {}
        : {
            codexThreadId: claimed.codexThreadId,
            codexTurnId: claimed.codexTurnId,
          }),
    });
  } catch (error) {
    const current = await input.prisma.conversationUserInputRequest.findUniqueOrThrow({
      where: { id: claimed.request.id },
    });
    if (current.status === "answered") return { request: current, event: null };
    await input.prisma.conversationUserInputRequest.updateMany({
      where: { id: claimed.request.id, status: "answering" },
      data: { status: "pending" },
    });
    // Preserve the claimed answer after an uncertain delivery. A retry uses
    // the same native request identity, never starts or replays a turn.
    throw error;
  }
  return input.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM conversations WHERE id = ${input.conversationId}::uuid FOR UPDATE`;
    const updated = await tx.conversationUserInputRequest.updateMany({
      where: { id: claimed.request.id, status: "answering" },
      data: {
        status: claimed.response?.action === "accept" ? "answered" : "cancelled",
        resolvedAt: now,
      },
    });
    const request = await tx.conversationUserInputRequest.findUniqueOrThrow({
      where: { id: claimed.request.id },
    });
    if (updated.count === 0) return { request, event: null };
    return { request, event: await formEvent(tx, request) };
  });
}
