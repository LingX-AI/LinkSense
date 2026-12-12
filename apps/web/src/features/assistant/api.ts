import {
  assistantBootstrapResponseSchema,
  assistantTodoDispatchResponseSchema,
  assistantTodoListResponseSchema,
  assistantTodoSchema,
  type AssistantTodoCreateInput,
  type AssistantTodoUpdateInput,
} from "@linksense/shared";
import { z } from "zod";

import { apiRequest } from "@/api/client";

export const assistantKeys = {
  home: ["assistant", "home"] as const,
  todos: ["assistant", "todos"] as const,
};

export function bootstrapAssistant(signal?: AbortSignal) {
  return apiRequest("/assistant/bootstrap", {
    method: "POST",
    schema: assistantBootstrapResponseSchema,
    signal,
  });
}

export function listAssistantTodos(signal?: AbortSignal) {
  return apiRequest("/assistant/todos", {
    schema: assistantTodoListResponseSchema,
    signal,
  });
}

export function createAssistantTodo(input: AssistantTodoCreateInput) {
  return apiRequest("/assistant/todos", {
    method: "POST",
    body: input,
    schema: assistantTodoSchema,
  });
}

export function updateAssistantTodo(id: string, input: AssistantTodoUpdateInput) {
  return apiRequest(`/assistant/todos/${id}`, {
    method: "PATCH",
    body: input,
    schema: assistantTodoSchema,
  });
}

export function dispatchAssistantTodo(id: string) {
  return apiRequest(`/assistant/todos/${id}/dispatch`, {
    method: "POST",
    schema: assistantTodoDispatchResponseSchema,
  });
}

export function deleteAssistantTodo(id: string): Promise<null> {
  return apiRequest(`/assistant/todos/${id}`, {
    method: "DELETE",
    schema: z.null(),
  });
}
