import { timingSafeEqual } from "node:crypto";

import {
  ASSISTANT_TOOL_BODY_LIMIT,
  assistantTodoToolResultSchema,
  internalAssistantToolRequestSchema,
} from "@linksense/shared";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import type { AssistantService } from "./service.js";

export const internalAssistantRoutes: FastifyPluginAsync<{
  service: AssistantService;
  sharedSecret: string;
}> = async (app, options) => {
  app.addHook("onRequest", async (request, reply) => {
    const token = Buffer.from(
      request.headers.authorization?.replace(/^Bearer\s+/iu, "") ?? "",
    );
    const expected = Buffer.from(options.sharedSecret);
    if (token.length !== expected.length || !timingSafeEqual(token, expected)) {
      return reply.code(401).send({ error_code: "AUTH_REQUIRED" });
    }
    if (request.headers["x-linksense-service-session"]) {
      return reply.code(403).send({ error_code: "FORBIDDEN" });
    }
  });

  app.post("/execute", { bodyLimit: ASSISTANT_TOOL_BODY_LIMIT }, async (request) => {
    const input = internalAssistantToolRequestSchema.parse(request.body);
    const result = await options.service.executeTool(
      z.uuid().parse(request.headers["x-linksense-owner-id"]),
      input,
    );
    return assistantTodoToolResultSchema.parse(result);
  });
};
