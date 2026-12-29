import { LINKSENSE_HARNESS_FORM_THREAD_ID, type HarnessFormExchange } from "@linksense/shared";
import { describe, expect, it, vi } from "vitest";

import type { RunnerClient } from "../src/adapters/runner.js";
import { Prisma, type ConversationUserInputRequest, type PrismaClient } from "../src/generated/prisma/client.js";
import { exchangeHarnessForm, harnessFormResult, respondToFormUserInput } from "../src/modules/conversations/form-user-input.js";

const ownerId = "10000000-0000-4000-8000-000000000001";
const conversationId = "20000000-0000-4000-8000-000000000001";
const requestId = "30000000-0000-4000-8000-000000000001";
const turnId = "40000000-0000-4000-8000-000000000001";
const identity = {
  conversationId, requestId, turnId, runtimeGeneration: "50000000-0000-4000-8000-000000000001",
};
const form: NonNullable<HarnessFormExchange["form"]> = {
  message: "Choose scope",
  requestedSchema: {
    type: "object", properties: { scope: { type: "string", enum: ["small", "full"] } }, required: ["scope"],
  },
  uiHints: {},
  responseSemantics: { kind: "input" },
  waitingPolicy: { kind: "required" },
};
const accept = { action: "accept", content: { scope: "full" } } as const;
const cancel = { action: "cancel" } as const;
const deadline = new Date("2026-12-18T00:03:00.000Z");

function runnerForm(overrides: Partial<ConversationUserInputRequest> = {}): ConversationUserInputRequest {
  return {
    id: requestId,
    ownerId,
    conversationId,
    turnId,
    codexThreadId: LINKSENSE_HARNESS_FORM_THREAD_ID,
    codexTurnId: turnId,
    codexItemId: "linksense-form-17",
    nativeRequestId: 17n,
    requestKind: "form",
    questionsJson: [],
    serverName: "linksense_core",
    messageText: form.message,
    formSchemaJson: form.requestedSchema,
    formUiHintsJson: form.uiHints,
    formResponseSemanticsJson: form.responseSemantics,
    formWaitingPolicyJson: form.waitingPolicy,
    responseSource: null,
    responseContentJson: null,
    responseDeliveryJson: null,
    status: "pending",
    autoResolveAt: null,
    resolvedAction: null,
    resolvedAt: null,
    createdAt: new Date("2026-12-18T00:00:00.000Z"),
    updatedAt: new Date("2026-12-18T00:00:00.000Z"),
    ...overrides,
  };
}

const liveTurn = { id: turnId, idempotencyKey: "user", codexThreadId: null, codexTurnId: null };
type TurnFixture = { id: string; idempotencyKey: string; codexThreadId: string | null; codexTurnId: string | null };
type FormWrite = Partial<Omit<ConversationUserInputRequest, "responseContentJson">> & {
  responseContentJson?: Prisma.JsonValue | typeof Prisma.DbNull;
};

function fixture(initial: ConversationUserInputRequest | null = null) {
  let row = initial;
  const write = ({ responseContentJson, ...data }: FormWrite) => {
    row = runnerForm({
      ...row,
      ...data,
      responseContentJson: responseContentJson === undefined ? row?.responseContentJson ?? null
        : responseContentJson instanceof Prisma.NullTypes.DbNull ? null : responseContentJson,
    });
    return row;
  };
  const model = {
    create: vi.fn(({ data }: { data: FormWrite }) => write(data)),
    update: vi.fn(({ data }: { data: FormWrite }) => write(data)),
    updateMany: vi.fn(async ({ where, data }: { where: { status: string }; data: FormWrite }) => {
      if (row?.status !== where.status) return { count: 0 };
      write(data);
      return { count: 1 };
    }),
    findFirst: vi.fn(async ({ where }: { where: Prisma.ConversationUserInputRequestWhereInput }) => {
      const current = row;
      return current && Object.entries(where).every(([key, value]) => Reflect.get(current, key) === value)
        ? current : null;
    }),
    findUniqueOrThrow: vi.fn(async () => row),
  };
  const tx = {
    $executeRaw: vi.fn(async () => 1),
    $queryRaw: vi.fn(async () => [{ id: conversationId }]),
    conversationUserInputRequest: model,
    conversation: {
      findFirst: vi.fn<() => Promise<{ codexThreadId: string | null } | null>>(async () => ({ codexThreadId: null })),
    },
    conversationTurn: {
      findFirst: vi.fn<() => Promise<TurnFixture | null>>(async () => liveTurn),
    },
    conversationEvent: {
      create: vi.fn(({ data }) => data),
      findFirst: vi.fn(async () => null),
    },
  };
  const prisma = { ...tx, $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } as unknown as PrismaClient;
  const runner = {
    respondUserInputRequest: vi.fn<RunnerClient["respondUserInputRequest"]>(async () => ({ accepted: true })),
  };
  return { prisma, runner, tx, binding: { prisma, runner, ownerId, conversationId, requestId }, get row() { return row; } };
}

describe("Harness V2 forms consumed by polling", () => {
  it("persists a form once, rejects a conflicting retry, and returns a cancellation on poll", async () => {
    const { binding, prisma, runner, tx } = fixture();
    const first = await exchangeHarnessForm(prisma, ownerId, { ...identity, form });
    expect(harnessFormResult(first.request)).toEqual({ response: null });
    expect(first.event?.payloadJson).toEqual({ schema_version: 1, status: "pending", user_input_request_id: requestId });
    expect((await exchangeHarnessForm(prisma, ownerId, { ...identity, form })).event).toBeNull();
    expect(tx.conversationUserInputRequest.create).toHaveBeenCalledOnce();
    await expect(exchangeHarnessForm(prisma, ownerId, { ...identity, form: { ...form, message: "Changed" } }))
      .rejects.toMatchObject({ code: "CONFLICT" });
    expect((await respondToFormUserInput({ ...binding, response: cancel })).request.status).toBe("cancelled");
    expect((await respondToFormUserInput({ ...binding, response: cancel })).event).toBeNull();
    expect((await respondToFormUserInput(binding)).request.status).toBe("cancelled");
    expect(harnessFormResult((await exchangeHarnessForm(prisma, ownerId, identity)).request)).toEqual({ response: cancel });
    expect(tx.conversationEvent.create).toHaveBeenCalledTimes(2);
    expect(runner.respondUserInputRequest).not.toHaveBeenCalled();
  });

  it("uses a valid recommendation only at the optional form deadline", async () => {
    const { binding, prisma, runner, tx } = fixture();
    const recommendation = { scope: "small" };
    const { request: created } = await exchangeHarnessForm(prisma, ownerId, {
      ...identity, form: { ...form, waitingPolicy: { kind: "optional", recommendation } },
    });
    const autoResolveAt = created.autoResolveAt ?? new Date(0);
    expect(autoResolveAt.getTime()).toBeGreaterThan(Date.now());
    expect((await respondToFormUserInput({ ...binding, now: new Date(autoResolveAt.getTime() - 1) })).request.status).toBe("pending");
    expect(tx.conversationUserInputRequest.update).not.toHaveBeenCalled();
    const { request: resolved } = await respondToFormUserInput({ ...binding, now: autoResolveAt });
    expect(resolved.responseSource).toBe("recommendation");
    expect(harnessFormResult(resolved)).toEqual({ response: { action: "accept", content: recommendation } });
    expect(tx.conversationUserInputRequest.update).toHaveBeenCalledOnce();
    expect(runner.respondUserInputRequest).not.toHaveBeenCalled();
  });

  it("rejects unavailable owners, inactive turns, automation runs and unknown poll IDs", async () => {
    const { tx, prisma } = fixture();
    tx.$queryRaw.mockResolvedValueOnce([]);
    tx.conversationTurn.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...liveTurn, idempotencyKey: "automation:scheduled" });
    for (const input of [{ ...identity, form }, { ...identity, form }, { ...identity, form }, identity]) {
      await expect(exchangeHarnessForm(prisma, ownerId, input)).rejects.toMatchObject({ code: "USER_INPUT_REQUEST_UNAVAILABLE" });
    }
    expect(tx.conversationUserInputRequest.create).not.toHaveBeenCalled();
    expect(tx.conversationTurn.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: "running", submittedBy: ownerId, collaborationMode: "default", interruptRequestedAt: null }),
    }));
  });

  it("records a valid answer once and publishes a status without the answer", async () => {
    const { binding, prisma, runner, tx } = fixture();
    await exchangeHarnessForm(prisma, ownerId, { ...identity, form });
    await expect(respondToFormUserInput({ ...binding, response: { action: "accept", content: { bad: true } } }))
      .rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(respondToFormUserInput({ ...binding, response: { action: "decline" } }))
      .rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const first = await respondToFormUserInput({ ...binding, response: accept });
    expect(first.request).toMatchObject({ status: "answered", responseSource: "user", responseContentJson: accept.content });
    expect(first.event?.payloadJson).toEqual({ schema_version: 1, status: "answered", user_input_request_id: requestId });
    expect((await respondToFormUserInput({ ...binding, response: accept })).event).toBeNull();
    expect(tx.conversationUserInputRequest.update).toHaveBeenCalledOnce();
    expect(runner.respondUserInputRequest).not.toHaveBeenCalled();
  });
});

describe("Forms delivered to a waiting Runner", () => {
  it("keeps a pre-upgrade form without a stored waiting policy pending until the user answers", async () => {
    const { binding, runner } = fixture(runnerForm({ formWaitingPolicyJson: null }));
    expect((await respondToFormUserInput({ ...binding, now: deadline })).request.status).toBe("pending");
    expect(runner.respondUserInputRequest).not.toHaveBeenCalled();
    const result = await respondToFormUserInput({ ...binding, response: accept });
    expect(runner.respondUserInputRequest).toHaveBeenCalledExactlyOnceWith({
      conversationId, ownerId, requestId: 17, turnId, itemId: "linksense-form-17", response: accept,
    });
    expect(result.request).toMatchObject({ status: "answered", resolvedAction: "accept", responseSource: "user", responseContentJson: accept.content });
    expect(result.event?.payloadJson).toEqual({ schema_version: 1, user_input_request_id: requestId, status: "answered" });
    expect((await respondToFormUserInput({ ...binding, response: accept })).event).toBeNull();
    expect(runner.respondUserInputRequest).toHaveBeenCalledOnce();
  });

  it.each([
    ["recommends an answer", undefined, { action: "accept", content: { scope: "small" } }, "recommendation", "answered"],
    ["honours an explicit cancellation", cancel, cancel, "user", "cancelled"],
  ] as const)("%s at the optional deadline", async (_name, response, delivered, source, status) => {
    const { binding, runner } = fixture(runnerForm({
      formWaitingPolicyJson: { kind: "optional", recommendation: { scope: "small" } }, autoResolveAt: deadline,
    }));
    expect((await respondToFormUserInput({ ...binding, now: new Date(deadline.getTime() - 1) })).request.status).toBe("pending");
    expect(runner.respondUserInputRequest).not.toHaveBeenCalled();
    const result = await respondToFormUserInput({ ...binding, ...(response ? { response } : {}), now: deadline });
    expect(result.request).toMatchObject({ status, responseSource: source });
    expect(runner.respondUserInputRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ response: delivered }));
  });

  it("retains the first accepted answer after an uncertain delivery and a later timeout", async () => {
    const f = fixture(runnerForm({
      formWaitingPolicyJson: { kind: "optional", recommendation: { scope: "small" } }, autoResolveAt: deadline,
    }));
    f.runner.respondUserInputRequest.mockRejectedValueOnce(new Error("runner disconnected"));
    await expect(respondToFormUserInput({ ...f.binding, response: accept, now: new Date(0) }))
      .rejects.toThrow("runner disconnected");
    expect(f.row).toMatchObject({ status: "pending", responseSource: "user", responseContentJson: accept.content });
    const result = await respondToFormUserInput({ ...f.binding, now: deadline });
    expect(result.request).toMatchObject({ status: "answered", responseSource: "user", responseContentJson: accept.content });
    expect(f.runner.respondUserInputRequest).toHaveBeenCalledTimes(2);
    expect(f.runner.respondUserInputRequest).toHaveBeenLastCalledWith(expect.objectContaining({ requestId: 17, response: accept }));
    expect(f.tx.conversationEvent.create).toHaveBeenCalledOnce();
  });

  it("rejects a different owner, an interrupted turn and a mismatched projected turn", async () => {
    const { binding, runner, tx } = fixture(runnerForm());
    const otherOwner = "10000000-0000-4000-8000-000000000002";
    await expect(respondToFormUserInput({ ...binding, ownerId: otherOwner, response: accept }))
      .rejects.toMatchObject({ code: "USER_INPUT_REQUEST_UNAVAILABLE" });
    expect(tx.conversationTurn.findFirst).not.toHaveBeenCalled();
    tx.conversationTurn.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...liveTurn, codexThreadId: "replaced-thread" });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(respondToFormUserInput({ ...binding, response: accept }))
        .rejects.toMatchObject({ code: "USER_INPUT_REQUEST_UNAVAILABLE" });
    }
    expect(tx.conversationTurn.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ submittedBy: ownerId, status: "running", interruptRequestedAt: null }),
    }));
    expect(runner.respondUserInputRequest).not.toHaveBeenCalled();
    expect(tx.conversationUserInputRequest.update).not.toHaveBeenCalled();
  });

  it("delivers a pre-upgrade native form only while its native conversation and turn still match", async () => {
    const native = runnerForm({ codexThreadId: "native-thread", codexTurnId: "native-turn", codexItemId: "native-item" });
    const { binding, runner, tx } = fixture(native);
    await expect(respondToFormUserInput({ ...binding, response: accept }))
      .rejects.toMatchObject({ code: "USER_INPUT_REQUEST_UNAVAILABLE" });
    expect(runner.respondUserInputRequest).not.toHaveBeenCalled();
    expect(tx.conversationUserInputRequest.update).not.toHaveBeenCalled();
    tx.conversation.findFirst.mockResolvedValueOnce({ codexThreadId: native.codexThreadId });
    tx.conversationTurn.findFirst.mockResolvedValueOnce({
      ...liveTurn, codexThreadId: native.codexThreadId, codexTurnId: native.codexTurnId,
    });
    expect((await respondToFormUserInput({ ...binding, response: accept })).request.status).toBe("answered");
    expect(runner.respondUserInputRequest).toHaveBeenCalledExactlyOnceWith({
      conversationId, ownerId, requestId: 17, turnId: native.codexTurnId, itemId: native.codexItemId,
      response: accept, codexThreadId: native.codexThreadId, codexTurnId: native.codexTurnId,
    });
  });

  it("returns the original answered form for an identical reply and rejects a changed reply", async () => {
    const answered = runnerForm({
      status: "answered", resolvedAction: "accept", responseSource: "user", responseContentJson: accept.content,
    });
    const { binding, runner } = fixture(answered);
    await expect(respondToFormUserInput({ ...binding, response: accept })).resolves.toEqual({ request: answered, event: null });
    await expect(respondToFormUserInput({ ...binding, response: cancel })).rejects.toMatchObject({ code: "USER_INPUT_REQUEST_UNAVAILABLE" });
    expect(runner.respondUserInputRequest).not.toHaveBeenCalled();
  });
});
