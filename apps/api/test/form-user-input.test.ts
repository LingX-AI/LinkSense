import { describe, expect, it, vi } from "vitest";

import type {
  ConversationUserInputRequest,
  PrismaClient,
} from "../src/generated/prisma/client.js";
import { exchangeHarnessForm, harnessFormResult, respondToFormUserInput } from "../src/modules/conversations/form-user-input.js";

const ownerId = "10000000-0000-4000-8000-000000000001";
const conversationId = "20000000-0000-4000-8000-000000000001";
const requestId = "30000000-0000-4000-8000-000000000001";

function request(
  overrides: Partial<ConversationUserInputRequest> = {},
): ConversationUserInputRequest {
  return {
    id: requestId,
    ownerId,
    conversationId,
    turnId: "40000000-0000-4000-8000-000000000001",
    codexThreadId: "native-thread",
    codexTurnId: "native-turn",
    codexItemId: "native-item",
    nativeRequestId: 17n,
    requestKind: "form",
    questionsJson: [],
    serverName: "linksense_core",
    messageText: "Choose scope",
    formSchemaJson: { type: "object" },
    formUiHintsJson: {},
    formResponseSemanticsJson: { kind: "input" },
    formWaitingPolicyJson: null,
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
  } as ConversationUserInputRequest;
}

function fixture(stored: ConversationUserInputRequest) {
  const update = vi.fn();
  const prisma = {
    conversationUserInputRequest: {
      findFirst: vi.fn(async () => stored),
      update,
    },
  } as unknown as PrismaClient;
  return { prisma, update };
}

const identity = {
  conversationId, requestId, turnId: request().turnId, runtimeGeneration: "50000000-0000-4000-8000-000000000001",
};
const form = {
  message: "Choose scope",
  requestedSchema: { type: "object" as const, properties: { scope: { type: "string" as const } }, required: ["scope"] },
  uiHints: {}, responseSemantics: { kind: "input" as const }, waitingPolicy: { kind: "required" as const },
};

function liveFixture() {
  let row: ConversationUserInputRequest | null = null;
  const create = vi.fn(({ data }) => (row = request(data)));
  const update = vi.fn(({ data }) => (row = request({ ...row, ...data })));
  const tx = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(async () => [{ id: conversationId }]),
    conversationUserInputRequest: { create, update, findFirst: vi.fn(async () => row) },
    conversationTurn: { findFirst: vi.fn<() => Promise<{ idempotencyKey: string } | null>>(async () => ({ idempotencyKey: "user" })) },
    conversationEvent: { create: vi.fn(({ data }) => data), findFirst: vi.fn(async () => null) },
  };
  const prisma = { ...tx, $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } as unknown as PrismaClient;
  return { tx, prisma, create, update };
}

describe("Harness V2 form user input", () => {
  it("persists one pending form, rejects conflicting retries and returns the user's cancellation on poll", async () => {
    const { prisma, create, tx } = liveFixture();
    const first = await exchangeHarnessForm(prisma, ownerId, { ...identity, form });
    expect(harnessFormResult(first.request)).toEqual({ response: null });
    expect(first.event?.payloadJson).toEqual({ schema_version: 1, status: "pending", user_input_request_id: requestId });
    expect((await exchangeHarnessForm(prisma, ownerId, { ...identity, form })).event).toBeNull();
    expect(create).toHaveBeenCalledOnce();
    await expect(exchangeHarnessForm(prisma, ownerId, { ...identity, form: { ...form, message: "Changed" } }))
      .rejects.toMatchObject({ code: "CONFLICT" });
    const binding = { prisma, ownerId, conversationId, requestId, response: { action: "cancel" } as const };
    expect((await respondToFormUserInput(binding)).request.status).toBe("cancelled");
    expect((await respondToFormUserInput(binding)).event).toBeNull();
    expect(harnessFormResult((await exchangeHarnessForm(prisma, ownerId, identity)).request)).toEqual({ response: { action: "cancel" } });
    expect(tx.conversationEvent.create).toHaveBeenCalledTimes(2);
  });

  it("uses a valid recommendation only after the optional form deadline", async () => {
    const { prisma, update } = liveFixture();
    const recommendation = { scope: "team" };
    const { request: created } = await exchangeHarnessForm(prisma, ownerId, {
      ...identity, form: { ...form, waitingPolicy: { kind: "optional", recommendation } },
    });
    const binding = { prisma, ownerId, conversationId, requestId };
    expect((await respondToFormUserInput(binding)).request.status).toBe("pending");
    expect(update).not.toHaveBeenCalled();
    expect(created.autoResolveAt?.getTime()).toBeGreaterThan(Date.now());
    created.autoResolveAt = new Date(0);
    const { request: resolved } = await respondToFormUserInput(binding);
    expect(resolved.responseSource).toBe("recommendation");
    expect(harnessFormResult(resolved)).toEqual({ response: { action: "accept", content: recommendation } });
    expect(update).toHaveBeenCalledOnce();
  });

  it("rejects unavailable owners, inactive turns, automation runs and unknown poll IDs", async () => {
    const { tx, prisma, create } = liveFixture();
    tx.$queryRaw.mockResolvedValueOnce([]);
    tx.conversationTurn.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ idempotencyKey: "automation:scheduled" });
    for (const input of [{ ...identity, form }, { ...identity, form }, { ...identity, form }, identity]) {
      await expect(exchangeHarnessForm(prisma, ownerId, input)).rejects.toMatchObject({ code: "USER_INPUT_REQUEST_UNAVAILABLE" });
    }
    expect(create).not.toHaveBeenCalled();
    expect(tx.conversationTurn.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: "running", submittedBy: ownerId, collaborationMode: "default", interruptRequestedAt: null }),
    }));
  });

  it("answers a live Harness form once and publishes a status without the answer", async () => {
    const stored = request({
      codexItemId: "harness-form:" + requestId,
      formSchemaJson: { type: "object", properties: { scope: { type: "string" } }, required: ["scope"] },
      formWaitingPolicyJson: { kind: "required" },
    });
    const update = vi.fn(({ data }) => Object.assign(stored, data));
    const create = vi.fn(({ data }) => data);
    const tx = {
      $executeRaw: vi.fn(),
      $queryRaw: vi.fn(async () => [{ id: conversationId }]),
      conversationUserInputRequest: { findFirst: vi.fn(async () => stored), update },
      conversationTurn: { findFirst: vi.fn(async () => ({ id: stored.turnId })) },
      conversationEvent: { create, findFirst: vi.fn(async () => null) },
    };
    const prisma = { ...tx, $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } as unknown as PrismaClient;
    const binding = { prisma, ownerId, conversationId, requestId };
    await expect(respondToFormUserInput({ ...binding, response: { action: "accept", content: { bad: true } } }))
      .rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const response = { action: "accept", content: { scope: "only-my-choice" } } as const;
    const first = await respondToFormUserInput({ ...binding, response });
    expect(first.request).toMatchObject({ status: "answered", responseSource: "user", responseContentJson: response.content });
    expect(first.event).toMatchObject({ eventType: "conversation.user_input_request.updated" });
    expect(JSON.stringify(first.event?.payloadJson)).not.toContain("only-my-choice");
    expect((await respondToFormUserInput({ ...binding, response })).event).toBeNull();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("rejects a pending native form without persisting an acknowledgement", async () => {
    const { prisma, update } = fixture(request());
    await expect(
      respondToFormUserInput({
        prisma,
        ownerId,
        conversationId,
        requestId,
        response: { action: "accept", content: { scope: "full" } },
      }),
    ).rejects.toMatchObject({ code: "USER_INPUT_REQUEST_UNAVAILABLE" });
    expect(update).not.toHaveBeenCalled();
  });

  it("keeps an already answered form idempotent without calling a runner", async () => {
    const answered = request({
      status: "answered",
      resolvedAction: "accept",
      responseSource: "user",
      responseContentJson: { scope: "full" },
    });
    const { prisma, update } = fixture(answered);
    await expect(
      respondToFormUserInput({
        prisma,
        ownerId,
        conversationId,
        requestId,
        response: { action: "accept", content: { scope: "full" } },
      }),
    ).resolves.toEqual({ request: answered, event: null });
    expect(update).not.toHaveBeenCalled();
  });

  it("rejects a changed answer to an already answered form", async () => {
    const answered = request({
      status: "answered",
      resolvedAction: "accept",
      responseSource: "user",
      responseContentJson: { scope: "full" },
    });
    const { prisma } = fixture(answered);
    await expect(
      respondToFormUserInput({
        prisma,
        ownerId,
        conversationId,
        requestId,
        response: { action: "cancel" },
      }),
    ).rejects.toMatchObject({ code: "USER_INPUT_REQUEST_UNAVAILABLE" });
  });
});
