import { describe, expect, it, vi } from "vitest";

import type {
  ConversationUserInputRequest,
  PrismaClient,
} from "../src/generated/prisma/client.js";
import { respondToFormUserInput } from "../src/modules/conversations/form-user-input.js";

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

describe("Harness V2 form user input", () => {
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
