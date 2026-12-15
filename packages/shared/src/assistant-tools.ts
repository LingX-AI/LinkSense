import { z } from "zod";

import {
  assistantTodoPrioritySchema,
  assistantTodoSchema,
  assistantTodoStatusSchema,
} from "./assistant.js";
import { timestampSchema, uuidSchema } from "./common.js";
import { errorCodeSchema } from "./errors.js";

export const ASSISTANT_TOOL_BODY_LIMIT = 256 * 1024;

export const assistantTodoToolInputs = {
  assistant_todo_list: z.strictObject({
    status: assistantTodoStatusSchema.optional(),
    conversation_id: uuidSchema.optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),
  assistant_todo_create: z.strictObject({
    title: z.string().trim().min(1).max(200),
    notes: z.string().trim().max(4_000).nullable().optional(),
    priority: assistantTodoPrioritySchema.optional(),
    due_at: timestampSchema.nullable().optional(),
    conversation_id: uuidSchema.nullable().optional(),
  }),
  assistant_todo_update: z.strictObject({
    todo_id: uuidSchema,
    title: z.string().trim().min(1).max(200).optional(),
    notes: z.string().trim().max(4_000).nullable().optional(),
    priority: assistantTodoPrioritySchema.optional(),
    status: assistantTodoStatusSchema.optional(),
    due_at: timestampSchema.nullable().optional(),
    conversation_id: uuidSchema.nullable().optional(),
  }),
  assistant_todo_complete: z.strictObject({ todo_id: uuidSchema }),
} as const;

export const assistantTodoToolOperations = {
  assistant_todo_list: "list",
  assistant_todo_create: "create",
  assistant_todo_update: "update",
  assistant_todo_complete: "complete",
} as const;

export const assistantTodoToolNames = [
  "assistant_todo_list",
  "assistant_todo_create",
  "assistant_todo_update",
  "assistant_todo_complete",
] as const;
export const assistantTodoToolNameSchema = z.enum(assistantTodoToolNames);

export const assistantTodoToolRequestSchema = z.discriminatedUnion("operation", [
  assistantTodoToolInputs.assistant_todo_list.extend({ operation: z.literal("list") }),
  assistantTodoToolInputs.assistant_todo_create.extend({ operation: z.literal("create") }),
  assistantTodoToolInputs.assistant_todo_update.extend({ operation: z.literal("update") }),
  assistantTodoToolInputs.assistant_todo_complete.extend({ operation: z.literal("complete") }),
]);
export type AssistantTodoToolRequest = z.infer<typeof assistantTodoToolRequestSchema>;

export const assistantTodoToolResultSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("list"), items: z.array(assistantTodoSchema) }),
  z.strictObject({
    operation: z.enum(["create", "update", "complete"]),
    todo: assistantTodoSchema,
  }),
]);
export type AssistantTodoToolResult = z.infer<typeof assistantTodoToolResultSchema>;

export const assistantToolFailureSchema = z.strictObject({
  code: errorCodeSchema,
  retryable: z.boolean(),
});

export const internalAssistantToolRequestSchema = z.strictObject({
  conversationId: uuidSchema,
  turnId: uuidSchema,
  request: assistantTodoToolRequestSchema,
});
export type InternalAssistantToolRequest = z.infer<
  typeof internalAssistantToolRequestSchema
>;
