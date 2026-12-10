import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";
import { v5 as uuidV5 } from "uuid";

import { AppError } from "../src/lib/errors.js";
import { AssistantService } from "../src/modules/assistant/service.js";

const ownerId = "10000000-0000-4000-8000-000000000001";
const otherOwnerId = "10000000-0000-4000-8000-000000000002";
const conversationId = "20000000-0000-4000-8000-000000000001";
const todoId = "30000000-0000-4000-8000-000000000001";
const turnId = "40000000-0000-4000-8000-000000000001";
const now = new Date("2026-12-09T01:00:00.000Z");

function todoRow(overrides: Record<string, unknown> = {}) {
  return {
    id: todoId,
    ownerId,
    title: "Prepare review",
    notes: null,
    status: "pending",
    priority: "normal",
    dueAt: null,
    conversationId: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function fixture(enabled = true) {
  const prisma = {
    assistantProfile: {
      findUnique: vi.fn(async () => null),
      upsert: vi.fn(async ({ create }: { create: unknown; update?: unknown }) => create),
    },
    assistantTodo: {
      findMany: vi.fn(async () => [todoRow()]),
      findFirst: vi.fn(async () => todoRow()),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => todoRow(data)),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => todoRow(data)),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    conversation: {
      findFirst: vi.fn(async () => ({ id: conversationId, collaborationMode: "default" })),
    },
    conversationTurn: {
      findFirst: vi.fn(async () => ({ id: turnId })),
    },
    user: {
      findUnique: vi.fn(async () => ({ status: "active" })),
    },
  };
  const conversations = {
    createPinnedConversation: vi.fn<(
      ownerId: string,
      title: string,
      fallbackLocale?: string,
      idempotentConversationId?: string,
    ) => Promise<{ id: string }>>(async () => ({ id: conversationId })),
    acceptTurn: vi.fn(async () => ({ pending_request_id: turnId, status: "running" as const })),
  };
  const service = new AssistantService(prisma as never, conversations as never, enabled);
  return { prisma, conversations, service };
}

describe("personal assistant service", () => {
  it("keeps the feature disabled without touching persistence", async () => {
    const f = fixture(false);
    await expect(f.service.bootstrap(ownerId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.prisma.assistantProfile.findUnique).not.toHaveBeenCalled();
  });

  it("creates one deterministic home and reuses it on later bootstrap calls", async () => {
    const f = fixture();
    const first = await f.service.bootstrap(ownerId);
    f.prisma.assistantProfile.findUnique.mockResolvedValueOnce({ conversationId } as never);
    const second = await f.service.bootstrap(ownerId);
    expect(first).toEqual(second);
    expect(f.conversations.createPinnedConversation).toHaveBeenCalledTimes(1);
    expect(f.prisma.assistantProfile.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { ownerId },
      create: expect.objectContaining({ ownerId, conversationId }),
    }));
  });

  it("recovers deterministically after the home conversation is archived", async () => {
    const f = fixture();
    const homeId = uuidV5("personal-assistant-home", ownerId);
    const recoveredId = uuidV5("personal-assistant-home:recovery:1", ownerId);
    f.prisma.assistantProfile.findUnique.mockResolvedValue({ conversationId: homeId } as never);
    f.prisma.conversation.findFirst.mockResolvedValue(null as never);
    f.conversations.createPinnedConversation
      .mockRejectedValueOnce(new AppError("CONFLICT"))
      .mockResolvedValueOnce({ id: recoveredId } as never);

    await expect(f.service.bootstrap(ownerId)).resolves.toEqual({ conversation_id: recoveredId });
    expect(f.conversations.createPinnedConversation).toHaveBeenNthCalledWith(
      1,
      ownerId,
      "Personal Assistant",
      "en-US",
      homeId,
    );
    expect(f.conversations.createPinnedConversation).toHaveBeenNthCalledWith(
      2,
      ownerId,
      "Personal Assistant",
      "en-US",
      recoveredId,
    );
    expect(f.prisma.assistantProfile.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: { conversationId: recoveredId },
    }));
  });

  it("converges concurrent archived-home bootstraps on one recovery conversation", async () => {
    const f = fixture();
    const homeId = uuidV5("personal-assistant-home", ownerId);
    const recoveredId = uuidV5("personal-assistant-home:recovery:1", ownerId);
    const createdIds: string[] = [];
    let active: { id: string } | null = null;
    let recoveryAttempts = 0;
    let releaseRecovery!: () => void;
    const bothRecovering = new Promise<void>((resolve) => { releaseRecovery = resolve; });
    f.prisma.assistantProfile.findUnique.mockResolvedValue({ conversationId: homeId } as never);
    f.prisma.conversation.findFirst.mockResolvedValue(null as never);
    f.conversations.createPinnedConversation.mockImplementation(async (
      _owner,
      _title,
      _locale,
      candidateId: string | undefined,
    ) => {
      if (candidateId === homeId) throw new AppError("CONFLICT");
      if (!candidateId) throw new Error("missing deterministic candidate id");
      if (active?.id === candidateId) return active as never;
      recoveryAttempts += 1;
      if (recoveryAttempts === 2) releaseRecovery();
      await bothRecovering;
      if (active?.id === candidateId) return active as never;
      active = { id: candidateId };
      createdIds.push(candidateId);
      return active as never;
    });

    const results = await Promise.all([f.service.bootstrap(ownerId), f.service.bootstrap(ownerId)]);
    expect(results).toEqual([
      { conversation_id: recoveredId },
      { conversation_id: recoveredId },
    ]);
    expect(createdIds).toEqual([recoveredId]);
    expect(f.prisma.assistantProfile.upsert).toHaveBeenCalledTimes(2);
    for (const [input] of f.prisma.assistantProfile.upsert.mock.calls) {
      expect(input.update).toEqual({ conversationId: recoveredId });
    }
  });

  it("scopes list and owner reads to the current user", async () => {
    const f = fixture();
    await f.service.listTodos(ownerId, { status: "pending", limit: 20 });
    expect(f.prisma.assistantTodo.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { ownerId, status: "pending" },
      take: 20,
    }));
    f.prisma.assistantTodo.findFirst.mockResolvedValueOnce(null as never);
    await expect(f.service.updateTodo(otherOwnerId, todoId, { title: "Stolen" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(f.prisma.assistantTodo.findFirst).toHaveBeenLastCalledWith({
      where: { id: todoId, ownerId: otherOwnerId },
    });
  });

  it("rejects links to conversations outside the owner's active ordinary tasks", async () => {
    const f = fixture();
    f.prisma.conversation.findFirst.mockResolvedValueOnce(null as never);
    await expect(f.service.createTodo(ownerId, {
      title: "Invalid link",
      notes: null,
      priority: "normal",
      due_at: null,
      conversation_id: conversationId,
    })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(f.prisma.assistantTodo.create).not.toHaveBeenCalled();
  });

  it("dispatches once and reopens the linked task without starting another turn", async () => {
    const f = fixture();
    const dispatched = await f.service.dispatchTodo(ownerId, todoId, {});
    expect(dispatched.conversation_id).toBe(conversationId);
    expect(f.conversations.acceptTurn).toHaveBeenCalledWith(ownerId, conversationId, expect.objectContaining({
      idempotencyKey: `assistant:todo:${todoId}:dispatch`,
    }), {});
    f.prisma.assistantTodo.findFirst.mockResolvedValueOnce(todoRow({ conversationId }) as never);
    await f.service.dispatchTodo(ownerId, todoId, {});
    expect(f.conversations.acceptTurn).toHaveBeenCalledTimes(1);
  });

  it("does not persist a linked task when dispatch fails, allowing a safe retry", async () => {
    const f = fixture();
    f.conversations.acceptTurn.mockRejectedValueOnce(new Error("runner unavailable"));
    await expect(f.service.dispatchTodo(ownerId, todoId, {})).rejects.toThrow("runner unavailable");
    expect(f.prisma.assistantTodo.update).not.toHaveBeenCalled();
    await expect(f.service.dispatchTodo(ownerId, todoId, {})).resolves.toMatchObject({ conversation_id: conversationId });
    expect(f.conversations.createPinnedConversation).toHaveBeenCalledTimes(2);
    expect(f.prisma.assistantTodo.update).toHaveBeenCalledTimes(1);
  });

  it("enforces an active owned running turn for tools and keeps Plan mode read-only", async () => {
    const f = fixture();
    const base = { conversationId, turnId };
    await f.service.executeTool(ownerId, {
      ...base,
      request: { operation: "list", status: "pending", limit: 20 },
    });
    f.prisma.conversation.findFirst.mockResolvedValue({ id: conversationId, collaborationMode: "plan" });
    await expect(f.service.executeTool(ownerId, {
      ...base,
      request: { operation: "create", title: "Not allowed" },
    })).rejects.toMatchObject({ code: "COLLABORATION_MODE_UNAVAILABLE" });
    f.prisma.conversationTurn.findFirst.mockResolvedValueOnce(null as never);
    await expect(f.service.executeTool(ownerId, {
      ...base,
      request: { operation: "list", limit: 20 },
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("creates unique todo ids and records completion through the shared service", async () => {
    const f = fixture();
    await f.service.createTodo(ownerId, {
      title: "First",
      notes: null,
      priority: "high",
      due_at: null,
      conversation_id: null,
    });
    expect(f.prisma.assistantTodo.create.mock.calls[0]?.[0].data.id).toMatch(/^[0-9a-f-]{36}$/u);
    await f.service.completeTodo(ownerId, todoId);
    expect(f.prisma.assistantTodo.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "completed", completedAt: expect.any(Date) }),
    }));
    expect(randomUUID()).not.toBe(todoId);
  });
});
