import {
  assistantBootstrapResponseSchema,
  assistantTodoCreateInputSchema,
  assistantTodoDispatchResponseSchema,
  assistantTodoListQuerySchema,
  assistantTodoListResponseSchema,
  assistantTodoSchema,
  assistantTodoUpdateInputSchema,
} from "@linksense/shared";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import { ok } from "../../lib/http.js";
import type { AuthenticatedRequest } from "../../plugins/authentication.js";
import type { AssistantService } from "./service.js";

const paramsSchema = z.strictObject({ id: z.uuid() });

export const assistantRoutes: FastifyPluginAsync<{
  service: AssistantService;
}> = async (app, { service }) => {
  app.addHook("preHandler", app.authenticate);

  app.post("/bootstrap", async (request, reply) => {
    const user = (request as AuthenticatedRequest).authUser;
    const result = await service.bootstrap(user.id);
    return reply.send(ok(assistantBootstrapResponseSchema.parse(result), request.id));
  });

  app.get("/todos", async (request, reply) => {
    const user = (request as AuthenticatedRequest).authUser;
    const query = assistantTodoListQuerySchema.parse(request.query);
    const result = await service.listTodos(user.id, query);
    return reply.send(ok(assistantTodoListResponseSchema.parse(result), request.id));
  });

  app.post("/todos", async (request, reply) => {
    const user = (request as AuthenticatedRequest).authUser;
    const input = assistantTodoCreateInputSchema.parse(request.body);
    const result = await service.createTodo(user.id, input);
    return reply.code(201).send(ok(assistantTodoSchema.parse(result), request.id));
  });

  app.patch("/todos/:id", async (request, reply) => {
    const user = (request as AuthenticatedRequest).authUser;
    const { id } = paramsSchema.parse(request.params);
    const input = assistantTodoUpdateInputSchema.parse(request.body);
    const result = await service.updateTodo(user.id, id, input);
    return reply.send(ok(assistantTodoSchema.parse(result), request.id));
  });

  app.post("/todos/:id/complete", async (request, reply) => {
    const user = (request as AuthenticatedRequest).authUser;
    const { id } = paramsSchema.parse(request.params);
    const result = await service.completeTodo(user.id, id);
    return reply.send(ok(assistantTodoSchema.parse(result), request.id));
  });

  app.post("/todos/:id/dispatch", async (request, reply) => {
    const user = (request as AuthenticatedRequest).authUser;
    const { id } = paramsSchema.parse(request.params);
    const result = await service.dispatchTodo(user.id, id, auditContext(request));
    return reply.code(202).send(ok(assistantTodoDispatchResponseSchema.parse(result), request.id));
  });

  app.delete("/todos/:id", async (request, reply) => {
    const user = (request as AuthenticatedRequest).authUser;
    const { id } = paramsSchema.parse(request.params);
    await service.deleteTodo(user.id, id);
    return reply.code(204).send();
  });
};

function auditContext(request: {
  ip: string;
  headers: { "user-agent"?: string | undefined };
}) {
  return {
    ipAddress: request.ip,
    userAgent: request.headers["user-agent"] ?? null,
  };
}
