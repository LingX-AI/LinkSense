import { randomUUID } from "node:crypto";

import {
  assistantInstructions,
  assistantTodoSchema,
  internalAssistantToolRequestSchema,
  type AssistantTodo,
  type AssistantTodoCreateInput,
  type AssistantTodoUpdateInput,
  type InternalAssistantToolRequest,
} from "@linksense/shared";
import { v5 as uuidV5 } from "uuid";

import type { PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import type { AuditContext } from "../audit/service.js";
import type { ConversationService } from "../conversations/service.js";

type AssistantPrisma = Pick<
  PrismaClient,
  "assistantProfile" | "assistantTodo" | "conversation" | "user" | "conversationTurn"
>;
type ConversationGateway = Pick<
  ConversationService,
  "createPinnedConversation" | "acceptTurn"
>;

type AssistantTodoRecord = {
  id: string;
  ownerId: string;
  title: string;
  notes: string | null;
  status: string;
  priority: string;
  dueAt: Date | null;
  conversationId: string | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function projectTodo(todo: AssistantTodoRecord): AssistantTodo {
  return assistantTodoSchema.parse({
    id: todo.id,
    title: todo.title,
    notes: todo.notes,
    status: todo.status,
    priority: todo.priority,
    due_at: todo.dueAt?.toISOString() ?? null,
    conversation_id: todo.conversationId,
    completed_at: todo.completedAt?.toISOString() ?? null,
    created_at: todo.createdAt.toISOString(),
    updated_at: todo.updatedAt.toISOString(),
  });
}

export class AssistantService {
  constructor(
    private readonly prisma: AssistantPrisma,
    private readonly conversations: ConversationGateway,
    private readonly enabled: boolean,
  ) {}

  private assertEnabled() {
    if (!this.enabled) throw new AppError("FORBIDDEN");
  }

  async bootstrap(ownerId: string) {
    this.assertEnabled();
    const existing = await this.prisma.assistantProfile.findUnique({
      where: { ownerId },
    });
    if (existing) {
      const conversation = await this.prisma.conversation.findFirst({
        where: {
          id: existing.conversationId,
          ownerId,
          archiveStatus: "active",
          applicationId: null,
        },
        select: { id: true },
      });
      if (conversation) return { conversation_id: conversation.id };
    }

    // Archived ids remain reserved. Every process walks the same recovery
    // sequence so concurrent bootstraps converge instead of creating random orphans.
    for (let attempt = 0; ; attempt += 1) {
      const candidateId = attempt === 0
        ? uuidV5("personal-assistant-home", ownerId)
        : uuidV5(`personal-assistant-home:recovery:${attempt}`, ownerId);
      let conversation: { id: string } | null;
      try {
        conversation = await this.conversations.createPinnedConversation(
          ownerId,
          "Personal Assistant",
          "en-US",
          candidateId,
        );
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== "CONFLICT") throw error;
        conversation = await this.prisma.conversation.findFirst({
          where: {
            id: candidateId,
            ownerId,
            archiveStatus: "active",
            applicationId: null,
            pinnedAt: { not: null },
            collaborationMode: "default",
          },
          select: { id: true },
        });
      }
      if (!conversation) continue;
      await this.prisma.assistantProfile.upsert({
        where: { ownerId },
        create: {
          ownerId,
          conversationId: conversation.id,
          instructions: assistantInstructions,
        },
        update: { conversationId: conversation.id },
      });
      return { conversation_id: conversation.id };
    }
  }

  async listTodos(
    ownerId: string,
    input: { status?: "pending" | "completed" | undefined; conversation_id?: string | undefined; limit: number },
  ) {
    this.assertEnabled();
    const items = await this.prisma.assistantTodo.findMany({
      where: {
        ownerId,
        ...(input.status ? { status: input.status } : {}),
        ...(input.conversation_id ? { conversationId: input.conversation_id } : {}),
      },
      orderBy: [{ status: "asc" }, { dueAt: "asc" }, { createdAt: "desc" }],
      take: input.limit,
    });
    return { items: items.map(projectTodo) };
  }

  private async assertConversationLink(ownerId: string, conversationId: string | null | undefined) {
    if (!conversationId) return;
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, ownerId, archiveStatus: "active", applicationId: null },
      select: { id: true },
    });
    if (!conversation) throw new AppError("VALIDATION_ERROR");
  }

  async createTodo(ownerId: string, input: AssistantTodoCreateInput) {
    this.assertEnabled();
    await this.assertConversationLink(ownerId, input.conversation_id);
    const todo = await this.prisma.assistantTodo.create({
      data: {
        id: randomUUID(),
        ownerId,
        title: input.title,
        notes: input.notes || null,
        priority: input.priority,
        dueAt: input.due_at ? new Date(input.due_at) : null,
        conversationId: input.conversation_id,
      },
    });
    return projectTodo(todo);
  }

  async updateTodo(ownerId: string, todoId: string, input: AssistantTodoUpdateInput) {
    this.assertEnabled();
    await this.assertConversationLink(ownerId, input.conversation_id);
    const existing = await this.prisma.assistantTodo.findFirst({ where: { id: todoId, ownerId } });
    if (!existing) throw new AppError("NOT_FOUND");
    const status = input.status ?? existing.status;
    const updated = await this.prisma.assistantTodo.update({
      where: { id: existing.id },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.notes !== undefined ? { notes: input.notes || null } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.due_at !== undefined ? { dueAt: input.due_at ? new Date(input.due_at) : null } : {}),
        ...(input.conversation_id !== undefined ? { conversationId: input.conversation_id } : {}),
        status,
        completedAt: status === "completed" ? existing.completedAt ?? new Date() : null,
      },
    });
    return projectTodo(updated);
  }

  async completeTodo(ownerId: string, todoId: string) {
    return this.updateTodo(ownerId, todoId, { status: "completed" });
  }

  async deleteTodo(ownerId: string, todoId: string) {
    this.assertEnabled();
    const result = await this.prisma.assistantTodo.deleteMany({ where: { id: todoId, ownerId } });
    if (result.count !== 1) throw new AppError("NOT_FOUND");
  }

  async dispatchTodo(ownerId: string, todoId: string, context: AuditContext) {
    this.assertEnabled();
    const existing = await this.prisma.assistantTodo.findFirst({ where: { id: todoId, ownerId } });
    if (!existing) throw new AppError("NOT_FOUND");
    if (existing.conversationId) {
      return { todo: projectTodo(existing), conversation_id: existing.conversationId };
    }

    const conversationId = uuidV5(`personal-assistant-todo:${todoId}`, ownerId);
    const conversation = await this.conversations.createPinnedConversation(
      ownerId,
      existing.title.slice(0, 160),
      "en-US",
      conversationId,
    );
    await this.conversations.acceptTurn(
      ownerId,
      conversation.id,
      {
        inputText: [
          existing.title,
          existing.notes ? `\n${existing.notes}` : "",
          "\nThis task was dispatched from the user's personal assistant todo ledger. Execute the request and report the concrete result. Keep the linked todo unchanged unless the user explicitly asks to update it.",
        ].join(""),
        priorityCapabilityIds: [],
        knowledgeBaseIds: [],
        idempotencyKey: `assistant:todo:${todoId}:dispatch`,
        submitMode: "normal",
      },
      context,
    );
    const linked = await this.prisma.assistantTodo.update({
      where: { id: existing.id },
      data: { conversationId: conversation.id, status: "pending", completedAt: null },
    });
    return { todo: projectTodo(linked), conversation_id: conversation.id };
  }

  async executeTool(ownerId: string, rawInput: InternalAssistantToolRequest) {
    this.assertEnabled();
    const input = internalAssistantToolRequestSchema.parse(rawInput);
    const [user, conversation, turn] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: ownerId }, select: { status: true } }),
      this.prisma.conversation.findFirst({
        where: { id: input.conversationId, ownerId, archiveStatus: "active", applicationId: null },
        select: { id: true, collaborationMode: true },
      }),
      this.prisma.conversationTurn.findFirst({
        where: { id: input.turnId, conversationId: input.conversationId, submittedBy: ownerId, status: "running" },
        select: { id: true },
      }),
    ]);
    if (!user || user.status !== "active" || !conversation || !turn) throw new AppError("FORBIDDEN");
    if (conversation.collaborationMode !== "default" && input.request.operation !== "list") {
      throw new AppError("COLLABORATION_MODE_UNAVAILABLE");
    }
    switch (input.request.operation) {
      case "list":
        return { operation: "list" as const, ...(await this.listTodos(ownerId, {
          status: input.request.status,
          conversation_id: input.request.conversation_id,
          limit: input.request.limit ?? 100,
        })) };
      case "create":
        return { operation: "create" as const, todo: await this.createTodo(ownerId, {
          title: input.request.title,
          notes: input.request.notes ?? null,
          priority: input.request.priority ?? "normal",
          due_at: input.request.due_at ?? null,
          conversation_id: input.request.conversation_id ?? null,
        }) };
      case "update":
        return { operation: "update" as const, todo: await this.updateTodo(ownerId, input.request.todo_id, {
          ...(input.request.title !== undefined ? { title: input.request.title } : {}),
          ...(input.request.notes !== undefined ? { notes: input.request.notes } : {}),
          ...(input.request.priority !== undefined ? { priority: input.request.priority } : {}),
          ...(input.request.due_at !== undefined ? { due_at: input.request.due_at } : {}),
          ...(input.request.conversation_id !== undefined ? { conversation_id: input.request.conversation_id } : {}),
          ...(input.request.status !== undefined ? { status: input.request.status } : {}),
        }) };
      case "complete":
        return { operation: "complete" as const, todo: await this.completeTodo(ownerId, input.request.todo_id) };
    }
  }
}
