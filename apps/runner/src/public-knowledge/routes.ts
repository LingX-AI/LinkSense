import type { FastifyInstance, preHandlerAsyncHookHandler } from "fastify";
import { z } from "zod";
import { createLogger } from "../lib/logger.js";
import { linksenseRuntimeIdentity, publicKnowledgeRunnerInputSchema } from "@linksense/shared";
import type { RunnerConfig } from "../config.js";
import { PublicKnowledgeRuntime } from "./runtime.js";
import type { RunnerEventSink } from "../event-sink.js";
import type { WorkspaceManager } from "../workspace/workspace-manager.js";

export function registerPublicKnowledgeRuntime(
  app: FastifyInstance,
  config: RunnerConfig,
  workspaceManager: WorkspaceManager,
  eventSink: Pick<RunnerEventSink, "publishBatch"> | undefined,
): PublicKnowledgeRuntime {
  const runtime = new PublicKnowledgeRuntime({
    root: config.LINKSENSE_USER_DATA_ROOT,
    logger: createLogger("public-knowledge"),
    codexBin: config.CODEX_BIN,
    ...(config.LINKSENSE_RUNNER_MODE === "worker" &&
    config.LINKSENSE_WORKER_PROVIDER === "docker"
      ? { processIdentity: { uid: linksenseRuntimeIdentity.taskUid, gid: linksenseRuntimeIdentity.sharedGid } }
      : {}),
  });
  const scope: preHandlerAsyncHookHandler = async (request, reply) => {
    const id = z.uuid().safeParse(request.headers["x-linksense-owner-id"]);
    if (
      !id.success ||
      (config.LINKSENSE_RUNNER_MODE === "worker" &&
        (config.LINKSENSE_WORKER_OWNER_ID !== id.data ||
          config.LINKSENSE_SERVICE_SESSION_ID !== id.data))
    )
      return reply.code(403).send({ error_code: "FORBIDDEN" });
  };
  const owner = (header: unknown): string => z.uuid().parse(header);
  app.post(
    "/public-knowledge/turn",
    { preHandler: scope },
    async (request, reply) => {
      const parsed = publicKnowledgeRunnerInputSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error_code: "VALIDATION_ERROR" });
      const input = parsed.data;
      if (
        owner(request.headers["x-linksense-owner-id"]) !== input.applicationId
      )
        return reply.code(403).send({ error_code: "FORBIDDEN" });
      try {
        if (!eventSink)
          return reply.code(503).send({ error_code: "RUNNER_UNAVAILABLE" });
        workspaceManager.bindOwner(input.conversationId, input.applicationId);
        return await runtime.run(input, (events) =>
          eventSink.publishBatch(input.conversationId, events),
        );
      } catch {
        return reply.code(503).send({ error_code: "RUNNER_UNAVAILABLE" });
      }
    },
  );
  const params = z.strictObject({
    conversationId: z.uuid(),
    operationId: z.uuid(),
  });
  const operation =
    "/public-knowledge/conversations/:conversationId/operations/:operationId";
  app.get(operation, { preHandler: scope }, async (request, reply) => {
    const { conversationId, operationId } = params.parse(request.params);
    const applicationId = owner(request.headers["x-linksense-owner-id"]);
    return reply.send({
      result: await runtime.result(applicationId, conversationId, operationId),
    });
  });
  app.post(
    `${operation}/interrupt`,
    { preHandler: scope },
    async (request, reply) => {
      const { conversationId, operationId } = params.parse(request.params);
      await runtime.interrupt(
        owner(request.headers["x-linksense-owner-id"]),
        conversationId,
        operationId,
      );
      return reply.code(204).send();
    },
  );
  app.addHook("preClose", async () => runtime.close());
  return runtime;
}
