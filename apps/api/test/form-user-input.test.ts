import { describe, expect, it, vi } from "vitest";
import { LINKSENSE_HARNESS_FORM_THREAD_ID } from "@linksense/shared";

import {
  Prisma,
  type ConversationUserInputRequest,
  type PrismaClient,
} from "../src/generated/prisma/client.js";
import type { RunnerClient } from "../src/adapters/runner.js";
import { respondToFormUserInput } from "../src/modules/conversations/form-user-input.js";

const ownerId = "10000000-0000-4000-8000-000000000001";
const conversationId = "20000000-0000-4000-8000-000000000001";
const requestId = "30000000-0000-4000-8000-000000000001";
const turnId = "40000000-0000-4000-8000-000000000001";

function request(
  overrides: Partial<ConversationUserInputRequest> = {},
): ConversationUserInputRequest {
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
    messageText: "Choose scope",
    formSchemaJson: {
      type: "object",
      properties: { scope: { type: "string", enum: ["small", "full"] } },
      required: ["scope"],
    },
    formUiHintsJson: {},
    formResponseSemanticsJson: { kind: "input" },
    formWaitingPolicyJson: { kind: "required" },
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

function readFixture(stored: ConversationUserInputRequest) {
  const tx = {
    $queryRaw: vi.fn(async () => []),
    conversationUserInputRequest: {
      findFirst: vi.fn(async () => stored),
    },
  };
  const prisma = {
    conversationUserInputRequest: {
      findFirst: vi.fn(async () => stored),
    },
    $transaction: (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
  } as unknown as PrismaClient;
  const runner = {
    respondUserInputRequest: vi.fn<RunnerClient["respondUserInputRequest"]>(async () => ({
      accepted: true as const,
    })),
  };
  return { prisma, runner };
}

function pendingFixture(overrides: { codexThreadId?: string | null; codexTurnId?: string | null } = {}) {
  let row = request();
  const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    row = {
      ...row,
      ...Object.fromEntries(
        Object.entries(data).map(([key, value]) => [key, value === Prisma.DbNull ? null : value]),
      ),
    };
    return row;
  });
  const updateMany = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    row = {
      ...row,
      ...Object.fromEntries(
        Object.entries(data).map(([key, value]) => [key, value === Prisma.DbNull ? null : value]),
      ),
    };
    return { count: 1 };
  });
  const model = {
    findFirst: vi.fn(async () => row),
    findUniqueOrThrow: vi.fn(async () => row),
    update,
    updateMany,
  };
  const tx = {
    $queryRaw: vi.fn(async () => []),
    $executeRaw: vi.fn(async () => 1),
    conversationUserInputRequest: model,
    conversation: {
      findFirst: vi.fn(async () => ({ id: conversationId, ownerId, codexThreadId: null })),
    },
    conversationTurn: {
      findFirst: vi.fn(async () => ({
        id: turnId,
        codexThreadId: overrides.codexThreadId ?? null,
        codexTurnId: overrides.codexTurnId ?? null,
      })),
    },
    conversationEvent: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
    },
  };
  const prisma = {
    conversationUserInputRequest: model,
    $transaction: (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
  } as unknown as PrismaClient;
  const runner = {
    respondUserInputRequest: vi.fn<RunnerClient["respondUserInputRequest"]>(async () => ({
      accepted: true as const,
    })),
  };
  return { prisma, runner, tx, get row() { return row; } };
}

describe("Harness V2 form user input", () => {
  it("delivers a Harness form answer to the runner and acknowledges it", async () => {
    const fixture = pendingFixture();
    const result = await respondToFormUserInput({
      prisma: fixture.prisma,
      runner: fixture.runner,
      ownerId,
      conversationId,
      requestId,
      response: { action: "accept", content: { scope: "full" } },
    });
    expect(fixture.runner.respondUserInputRequest).toHaveBeenCalledExactlyOnceWith({
      conversationId,
      ownerId,
      requestId: 17,
      turnId,
      itemId: "linksense-form-17",
      response: { action: "accept", content: { scope: "full" } },
    });
    expect(result.request).toMatchObject({
      status: "answered",
      resolvedAction: "accept",
      responseSource: "user",
      responseContentJson: { scope: "full" },
    });
    expect(result.event).toMatchObject({
      eventType: "conversation.user_input_request.updated",
      payloadJson: { schema_version: 1, user_input_request_id: requestId, status: "answered" },
    });
  });

  it("rejects a pending Harness form whose projected turn identity is no longer active", async () => {
    const fixture = pendingFixture({ codexThreadId: "legacy-thread" });
    await expect(
      respondToFormUserInput({
        prisma: fixture.prisma,
        runner: fixture.runner,
        ownerId,
        conversationId,
        requestId,
        response: { action: "accept", content: { scope: "full" } },
      }),
    ).rejects.toMatchObject({ code: "USER_INPUT_REQUEST_UNAVAILABLE" });
    expect(fixture.runner.respondUserInputRequest).not.toHaveBeenCalled();
  });

  it("keeps an already answered form idempotent without calling a runner", async () => {
    const answered = request({
      status: "answered",
      resolvedAction: "accept",
      responseSource: "user",
      responseContentJson: { scope: "full" },
    });
    const { prisma, runner } = readFixture(answered);
    await expect(
      respondToFormUserInput({
        prisma,
        runner,
        ownerId,
        conversationId,
        requestId,
        response: { action: "accept", content: { scope: "full" } },
      }),
    ).resolves.toEqual({ request: answered, event: null });
    expect(runner.respondUserInputRequest).not.toHaveBeenCalled();
  });

  it("rejects a changed answer to an already answered form", async () => {
    const answered = request({
      status: "answered",
      resolvedAction: "accept",
      responseSource: "user",
      responseContentJson: { scope: "full" },
    });
    const { prisma, runner } = readFixture(answered);
    await expect(
      respondToFormUserInput({
        prisma,
        runner,
        ownerId,
        conversationId,
        requestId,
        response: { action: "cancel" },
      }),
    ).rejects.toMatchObject({ code: "USER_INPUT_REQUEST_UNAVAILABLE" });
  });
});
