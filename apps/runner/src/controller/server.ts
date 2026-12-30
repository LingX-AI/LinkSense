import { AUTOMATION_TOOL_BODY_LIMIT, imageEditingLimits, imageGenerationTimeouts, MICROSOFT_CONNECTION_BODY_LIMIT, WEB_SITE_BACKEND_PREPARE_TIMEOUT_MS, WEB_SITE_TOOL_BODY_LIMIT } from "@linksense/shared"
import { timingSafeEqual } from "node:crypto"

import Fastify, { type FastifyReply, type FastifyRequest } from "fastify"
import { createLoggerOptions, RunnerLogController } from "../lib/logger.js"
import { z } from "zod"
import { agentRuntimeActionSchema, prepareAgentPackageSchema } from "@linksense/shared"
import { bundledAgentRuntime, type AgentRuntimeUpdater } from "./agent-runtime-updater.js"
import { aiHarnessKindSchema, DEFAULT_AI_HARNESS, runnerHarnessStatusInputSchema, RUNNER_HARNESS_MISMATCH, runnerRequestIdHeader, runtimeAiHarnessHeader, runtimeWorkspaceHeader, runtimeServiceSessionHeader, runtimeCleanupEnvironmentHeader, userWorkspacePathSchema } from "@linksense/shared"

import type { RunnerConfig } from "../config.js"
import { fetchImageGeneration, imageGenerationInternalPath, type ImageGenerationResponse } from "../image-generation-http.js"
import {
  knowledgeDownloadInternalPath,
  knowledgeDownloadIssueInternalPath,
  sendKnowledgeDownloadStream,
} from "../knowledge-download-relay.js"
import { deriveKnowledgeSearchTimeouts } from "../knowledge-search-timeout.js"
import {
  reconcileBodySchema,
  startTurnBodySchema,
  stdioMcpProbeBodySchema,
} from "../server.js"
import { sanitizeZodIssues, TURN_START_BODY_LIMIT } from "../turn-start-contract.js"
import { ownerWorkerSecret } from "./storage-key.js"
import {
  WorkerContractVersionMismatchError,
  type WorkerManager,
} from "./worker-manager.js"
import { RuntimeCleanupError } from "../runtime-cleanup.js"
import type { WorkerRequestTrace } from "./worker-lifecycle.js"
import type { Logger } from "pino"
import { DurableTurnController } from "./durable-turn-controller.js"
import type { HarnessSupervisor } from "./harness-supervisor.js"

const uuid = z.uuid()
const apiRequestIdSchema = z.string().max(128).regex(/^[\w.-]+$/u)
const preparesWebSiteBackendSchema = z.object({ request: z.object({ tool: z.literal("prepare_web_site_backend") }) })

function workerRequestTrace(request: FastifyRequest): WorkerRequestTrace {
  const apiRequestId = apiRequestIdSchema.safeParse(request.headers[runnerRequestIdHeader])
  return { requestId: request.id, ...(apiRequestId.success ? { apiRequestId: apiRequestId.data } : {}) }
}

export type DurableHarnessControllerHealth =
  | { status: "disabled" }
  | { status: "unavailable" }
  | {
      status: "ready";
      deploymentId: string;
      agentIds: readonly string[];
    }

export type DurableHarnessHealthSource =
  | DurableHarnessControllerHealth
  | (() => DurableHarnessControllerHealth)

export type DurableHarnessRuntimeSource = {
  getSupervisor: () => HarnessSupervisor | undefined;
  logger?: Logger;
};

export function buildControllerServer(
  config: RunnerConfig,
  workers: WorkerManager,
  runtime?: Pick<AgentRuntimeUpdater, "status" | "execute">,
  durableHarness: DurableHarnessHealthSource = { status: "disabled" },
  durableHarnessRuntime?: DurableHarnessRuntimeSource,
) {
  const knowledgeSearchTimeouts = deriveKnowledgeSearchTimeouts(
    config.LINKSENSE_KNOWLEDGE_SEARCH_TIMEOUT_MS,
  )
  const app = Fastify({
    logController: new RunnerLogController(),
    logger: createLoggerOptions(),
    bodyLimit: TURN_START_BODY_LIMIT,
  })
  const durableTurnController = durableHarnessRuntime
    ? new DurableTurnController({
        config,
        workers,
        getSupervisor: durableHarnessRuntime.getSupervisor,
        logger: durableHarnessRuntime.logger ?? (app.log as unknown as Logger),
      })
    : undefined
  if (durableTurnController) {
    app.addHook("onClose", async () => {
      await durableTurnController.close()
    })
  }

  app.addHook("onRequest", async (request, reply) => {
    if (request.url === "/health/live") return
    const token = request.headers.authorization?.replace(/^Bearer\s+/iu, "")
    if (request.url.startsWith("/internal/")) {
      const ownerId = parseOwnerHeader(request.headers["x-linksense-owner-id"])
      const service = uuid.optional().safeParse(request.headers[runtimeServiceSessionHeader])
      if (
        !ownerId || !service.success ||
        !token ||
        !safeEqual(
          token,
          ownerWorkerSecret(ownerId, config.LINKSENSE_RUNNER_SHARED_SECRET, service.data),
        )
      ) {
        return reply.code(401).send({ error_code: "RUNNER_UNAUTHORIZED" })
      }
      return
    }
    if (!token || !safeEqual(token, config.LINKSENSE_RUNNER_SHARED_SECRET)) {
      return reply.code(401).send({ error_code: "RUNNER_UNAUTHORIZED" })
    }
  })

  app.addHook("preHandler", async (request, reply) => {
    if (request.url.startsWith("/conversations/") &&
        !aiHarnessKindSchema.optional().safeParse(request.headers[runtimeAiHarnessHeader]).success) {
      return reply.code(400).send({ error_code: RUNNER_HARNESS_MISMATCH })
    }
    const scope = uuid.optional().safeParse(request.headers[runtimeServiceSessionHeader])
    if (!scope.success) return reply.code(400).send({ error_code: "RUNNER_SERVICE_SCOPE_INVALID" })
    if (!scope.data) return
    const route = request.routeOptions.url ?? ""
    if (route.startsWith("/internal/connections/")) {
      return reply.code(403).send({ error_code: "CONNECTION_ACCESS_DENIED" })
    }
    if (route.startsWith("/internal/browser-use/") || route.startsWith("/internal/local-browser/")) {
      return reply.code(403).send({ error_code: "FORBIDDEN" })
    }
    if (route.startsWith("/internal/organization-memory/")) {
      return reply.code(403).send({ error_code: "FORBIDDEN" })
    }
    if (
      route.startsWith("/internal/skill-creator/") ||
      route.startsWith("/internal/skills/") ||
      route === "/internal/application-builder" ||
      route === "/internal/web-sites" ||
      route.startsWith("/internal/web-sites/") ||
      route.startsWith("/internal/automations/")
    ) {
      return reply.code(403).send({ error_code: "RUNNER_SERVICE_SCOPE_MISMATCH" })
    }
  })

  app.get(
    "/health/live",
    { logLevel: "warn" },
    async () => ({ status: "available" }),
  )
  app.get(
    "/health/ready",
    { logLevel: "warn" },
    async (request, reply) => {
      const query = z.object({
        include_resource_usage: z.literal("true").optional(),
        include_ai_harnesses: z.literal("true").optional(),
        ai_harness: aiHarnessKindSchema.optional(),
      }).safeParse(request.query)
      if (!query.success || (query.data.include_ai_harnesses && query.data.ai_harness)) {
        return reply.code(400).send({ error_code: "INVALID_INPUT" })
      }
      const result = await workers.health({
        includeResourceUsage: query.data.include_resource_usage === "true",
        ...(query.data.include_ai_harnesses ? { includeAiHarnesses: true } : {}),
        ...(query.data.ai_harness ? { aiHarness: query.data.ai_harness } : {}),
      })
      return reply.code(result.statusCode).send({
        ...result.body,
        ...(config.LINKSENSE_RUNNER_INSTANCE_ID
          ? { runner_instance_id: config.LINKSENSE_RUNNER_INSTANCE_ID }
          : {}),
        durable_harness:
          typeof durableHarness === "function" ? durableHarness() : durableHarness,
      })
    },
  )

  app.post("/agent-packages/prepare", { bodyLimit: 1024 }, async (request, reply) => {
    const command = prepareAgentPackageSchema.safeParse(request.body)
    if (!command.success) return reply.code(400).send({ error_code: "INVALID_INPUT" })
    const { harness, start } = command.data
    return reply.header("cache-control", "no-store").send(workers.prepareAgentPackage(harness, start))
  })

  app.get("/agent-runtime", async (_request, reply) =>
    reply.header("cache-control", "no-store").send(runtime?.status() ?? bundledAgentRuntime()),
  )
  app.post("/agent-runtime", { bodyLimit: 1024 }, async (request, reply) => {
    const command = agentRuntimeActionSchema.safeParse(request.body)
    if (!command.success) return reply.code(400).send({ error_code: "INVALID_INPUT" })
    const status = await runtime?.execute(command.data)
    if (!status) return reply.code(409).send({ error_code: "CONFLICT" })
    return reply.header("cache-control", "no-store").send(status)
  })

  app.get("/model-catalog", async (_request, reply) => {
    const catalog = workers.getModelCatalog()
    return catalog
      ? reply.send(catalog)
      : reply
          .code(503)
          .send({ error_code: "CODEX_MODEL_CATALOG_UNAVAILABLE" })
  })

  if (config.LINKSENSE_ENABLE_DEVELOPMENT_ENDPOINTS) {
    app.post("/development/workers/stop-all", async (_request, reply) => {
      await workers.stopAllWorkers()
      return reply.code(204).send()
    })
  }

  // Public applications use their application ID as a dedicated worker scope.
  // Visitor IDs never become container identities or generic execution users.
  app.route({ method: ["GET", "POST"], url: "/public-knowledge/*", handler: async (request, reply) => {
    const applicationId = parseOwnerHeader(request.headers["x-linksense-owner-id"]);
    if (!applicationId) return reply.code(403).send({ error_code: "RUNNER_OWNER_REQUIRED" });
    try {
      return sendWorkerResponse(reply, await workers.requestPublicKnowledge(applicationId, request.url, request.method,
        request.body === undefined ? undefined : Buffer.from(JSON.stringify(request.body)), 210_000, workerRequestTrace(request)));
    } catch (error) { return sendWorkerTransportFailure(reply, error); }
  } });

  app.post("/workers/prewarm", async (request, reply) => {
    const ownerId = parseOwnerHeader(request.headers["x-linksense-owner-id"])
    if (!ownerId) {
      return reply.code(403).send({ error_code: "RUNNER_OWNER_REQUIRED" })
    }
    try {
      await workers.prewarm(ownerId, workerRequestTrace(request))
      return reply.code(204).send()
    } catch (error) {
      return sendWorkerTransportFailure(reply, error)
    }
  })

  app.post("/mcp/stdio/probe", async (request, reply) => {
    const ownerId = parseOwnerHeader(request.headers["x-linksense-owner-id"])
    const body = stdioMcpProbeBodySchema.safeParse(request.body)
    if (!ownerId || !body.success || body.data.ownerId !== ownerId) {
      return reply.code(400).send({ error_code: "MCP_STDIO_PROBE_INVALID" })
    }
    try {
      const response = await workers.request(
        ownerId,
        request.url,
        request.method,
        Buffer.from(JSON.stringify(body.data)),
        Math.min(body.data.timeoutMs + 10_000, 130_000),
        undefined,
        undefined,
        workerRequestTrace(request),
      )
      return sendWorkerResponse(reply, response)
    } catch (error) {
      return sendWorkerTransportFailure(reply, error)
    }
  })

  for (const route of [
    "/internal/runner/heartbeat",
    "/internal/runner/sensitive-data",
    "/internal/runner/start-settled",
    "/internal/runner/events",
    "/internal/runner/interactive-form",
    "/internal/runner/memory-usage",
    "/internal/runner/privacy-masking",
    "/internal/runner/process-exit",
    "/internal/image-previews",
    "/internal/file-service/register-artifact",
    "/internal/file-service/view-image",
    imageGenerationInternalPath,
    "/internal/knowledge/search",
    "/internal/knowledge/documents",
    "/internal/knowledge/document-markdown",
    knowledgeDownloadIssueInternalPath,
    knowledgeDownloadInternalPath,
    "/internal/skill-creator/preview",
    "/internal/skill-creator/confirm",
    "/internal/skills/execute",
    "/internal/current-user/info",
    "/internal/organization-memory/full",
    "/internal/organization-memory/entry",
    "/internal/organization-memory/prepare-proposal",
    "/internal/organization-memory/proposals",
    "/internal/browser-use/execute",
    "/internal/local-browser/execute",
    "/internal/local-tools/execute",
    "/internal/conversation-references/read",
    "/internal/automations/request-stop",
    "/internal/web-search/search",
    "/internal/automations/execute",
    "/internal/web-sites/execute",
    "/internal/web-sites/confirm",
    "/internal/connections/execute",
    "/internal/application-events/emit",
    "/internal/application-builder",
    "/internal/web-sites",
  ]) {
    const bodyLimit = route === "/internal/connections/execute" ? MICROSOFT_CONNECTION_BODY_LIMIT
      : route === imageGenerationInternalPath ? imageEditingLimits.requestBodyBytes
      : route === "/internal/automations/execute" ? AUTOMATION_TOOL_BODY_LIMIT
      : route === "/internal/local-tools/execute" ? 8 * 1024 * 1024
      : route.startsWith("/internal/web-sites/") ? WEB_SITE_TOOL_BODY_LIMIT : undefined
    app.post(route, bodyLimit === undefined ? {} : { bodyLimit }, async (request, reply) => {
      const ownerId = parseOwnerHeader(request.headers["x-linksense-owner-id"])
      if (!ownerId) {
        return reply.code(401).send({ error_code: "RUNNER_UNAUTHORIZED" })
      }
      const controller = new AbortController()
      const abortRequest = () => controller.abort()
      const abortDisconnectedReply = () => {
        if (!reply.raw.writableEnded) controller.abort()
      }
      request.raw.once("aborted", abortRequest)
      reply.raw.once("close", abortDisconnectedReply)
      try {
        return await proxyToApi(
          config,
          route,
          request.body,
          ownerId,
          reply,
          route.startsWith("/internal/knowledge/")
            ? knowledgeSearchTimeouts.apiProxyMs
            : route.startsWith("/internal/web-search/") ? 70_000
            : route === imageGenerationInternalPath
              ? imageGenerationTimeouts.apiProxyMs
            : route === "/internal/runner/process-exit"
              ? 130_000
            : route === "/internal/local-tools/execute"
              ? 130_000
            : route === "/internal/web-sites/execute" && preparesWebSiteBackendSchema.safeParse(request.body).success
              ? WEB_SITE_BACKEND_PREPARE_TIMEOUT_MS
            : route === "/internal/application-builder" || route === "/internal/web-sites" || route.startsWith("/internal/web-sites/") || route === "/internal/connections/execute" || route === "/internal/browser-use/execute" || route === "/internal/local-browser/execute" || route === "/internal/automations/execute" || route === "/internal/skills/execute"
              ? 60_000
            : 15_000,
          controller.signal,
          uuid.optional().parse(request.headers[runtimeServiceSessionHeader]),
        )
      } finally {
        request.raw.off("aborted", abortRequest)
        reply.raw.off("close", abortDisconnectedReply)
      }
    })
  }

  for (const route of [
    { method: "GET" as const, path: "/personalization" },
    { method: "PATCH" as const, path: "/personalization" },
    {
      method: "POST" as const,
      path: "/personalization/memories/reset",
    },
  ]) {
    app.route({
      method: route.method,
      url: route.path,
      handler: async (request, reply) => {
        const ownerId = parseOwnerHeader(
          request.headers["x-linksense-owner-id"],
        )
        if (!ownerId) {
          return reply
            .code(403)
            .send({ error_code: "RUNNER_OWNER_REQUIRED" })
        }
        const serialized =
          request.body === undefined
            ? undefined
            : Buffer.from(JSON.stringify(request.body))
        try {
          const response = await workers.request(
            ownerId,
            request.url,
            request.method,
            serialized,
            route.path.endsWith("/reset") ? 30_000 : undefined,
            undefined,
            undefined,
            workerRequestTrace(request),
          )
          return sendWorkerResponse(reply, response)
        } catch (error) {
          return sendWorkerTransportFailure(reply, error)
        }
      },
    })
  }

  app.post<{ Params: { conversationId: string } }>(
    "/conversations/:conversationId/runtime/close",
    async (request, reply) => {
      const ownerId = parseOwnerHeader(request.headers["x-linksense-owner-id"])
      const conversationId = uuid.safeParse(request.params.conversationId)
      if (!ownerId || !conversationId.success) return reply.code(403).send({ error_code: "RUNNER_OWNER_REQUIRED" })
      try {
        const serviceSessionId = uuid.optional().parse(request.headers[runtimeServiceSessionHeader])
        await durableTurnController?.closeConversation(ownerId, conversationId.data, serviceSessionId)
        return sendWorkerResponse(reply, await workers.closeConversationRuntime(ownerId, conversationId.data, serviceSessionId))
      } catch (error) {
        if (error instanceof RuntimeCleanupError) return reply.code(503).send({ error_code: error.reasonCode, cleanup_stage: error.stage })
        return sendWorkerTransportFailure(reply, error)
      }
    },
  )

  app.delete<{ Params: { conversationId: string } }>(
    "/conversations/:conversationId/runtime",
    async (request, reply) => {
      const ownerId = parseOwnerHeader(request.headers["x-linksense-owner-id"])
      const conversationId = uuid.safeParse(request.params.conversationId)
      if (!ownerId || !conversationId.success) {
        return reply
          .code(403)
          .send({ error_code: "RUNNER_OWNER_REQUIRED" })
      }
      try {
        const cleanup = durableTurnController ?? workers
        return sendWorkerResponse(reply, await cleanup.cleanupConversation(
          ownerId, conversationId.data, uuid.optional().parse(request.headers[runtimeServiceSessionHeader]),
          z.literal("true").optional().parse(request.headers[runtimeCleanupEnvironmentHeader]) === "true",
        ))
      } catch (error) {
        if (error instanceof RuntimeCleanupError) {
          return reply.code(503).send({
            error_code: error.reasonCode,
            cleanup_stage: error.stage,
          })
        }
        return sendWorkerTransportFailure(reply, error)
      }
    },
  )

  app.all("/conversations/*", async (request, reply) => {
    const ownerId = parseOwnerHeader(request.headers["x-linksense-owner-id"])
    if (!ownerId) {
      return reply.code(403).send({ error_code: "RUNNER_OWNER_REQUIRED" })
    }
    const conversationMatch = request.url.match(
      /^\/conversations\/([0-9a-f-]{36})(?:\/|$)/iu,
    )
    if (!conversationMatch || !uuid.safeParse(conversationMatch[1]).success) {
      return reply.code(404).send({ error_code: "RUNNER_ROUTE_NOT_FOUND" })
    }

    const harness = aiHarnessKindSchema.optional().parse(request.headers[runtimeAiHarnessHeader])
    let body = request.body
    const isStartRequest =
      request.method === "POST" && /\/turns\/start(?:\?|$)/u.test(request.url)
    const isReconcileRequest =
      request.method === "POST" && /\/reconcile(?:\?|$)/u.test(request.url)
    if (
      !isStartRequest &&
      body &&
      typeof body === "object" &&
      "ownerId" in body &&
      (body as { ownerId?: unknown }).ownerId !== ownerId
    ) {
      return reply.code(403).send({ error_code: "RUNNER_OWNER_MISMATCH" })
    }
    if (isStartRequest) {
      const parsedStart = startTurnBodySchema.safeParse(body)
      if (!parsedStart.success) {
        request.log.warn(
          {
            requestId: request.id,
            conversationId: conversationMatch[1],
            phase: "controller-input",
            issues: sanitizeZodIssues(parsedStart.error),
          },
          "runner turn-start validation failed",
        )
        return reply
          .code(400)
          .send({ error_code: "RUNNER_TURN_START_INVALID" })
      }
      const start = parsedStart.data
      if (start.ownerId !== ownerId) {
        return reply.code(403).send({ error_code: "RUNNER_OWNER_MISMATCH" })
      }
      if (start.harness !== (harness ?? DEFAULT_AI_HARNESS)) {
        return reply.code(409).send({ error_code: RUNNER_HARNESS_MISMATCH })
      }
      body = start
    } else if (request.method === "POST" && /\/harness\/status(?:\?|$)/u.test(request.url)) {
      const status = runnerHarnessStatusInputSchema.safeParse(body)
      if (!status.success) return reply.code(400).send({ error_code: "RUNNER_RECOVERY_INVALID" })
      if (status.data.harness !== (harness ?? DEFAULT_AI_HARNESS)) {
        return reply.code(409).send({ error_code: RUNNER_HARNESS_MISMATCH })
      }
      body = status.data
    } else if (isReconcileRequest) {
      const parsedRecovery = reconcileBodySchema.safeParse(body)
      if (!parsedRecovery.success) {
        request.log.warn(
          {
            requestId: request.id,
            conversationId: conversationMatch[1],
            phase: "controller-reconcile-input",
            issues: sanitizeZodIssues(parsedRecovery.error),
          },
          "runner recovery validation failed",
        )
        return reply
          .code(400)
          .send({ error_code: "RUNNER_RECOVERY_INVALID" })
      }
      const recovery = parsedRecovery.data
      if (recovery.ownerId !== ownerId) {
        return reply.code(403).send({ error_code: "RUNNER_OWNER_MISMATCH" })
      }
      body = recovery
    }
    const workspace = userWorkspacePathSchema.optional().safeParse(request.headers[runtimeWorkspaceHeader])
    if (!workspace.success) return reply.code(400).send({ error_code: "RUNNER_WORKSPACE_INVALID" })
    const serviceSessionId = uuid.optional().parse(request.headers[runtimeServiceSessionHeader])
    if (durableTurnController) {
      const pathname = new URL(request.url, "http://linksense-controller.local").pathname
      const durable = await durableTurnController.handleConversationRequest({
        method: request.method,
        pathname,
        body,
        ctx: {
          conversationId: uuid.parse(conversationMatch[1]),
          ownerId,
          harness: harness ?? DEFAULT_AI_HARNESS,
          workspace: workspace.data,
          serviceSessionId,
          trace: workerRequestTrace(request),
        },
      })
      if (durable) return reply.code(durable.statusCode).send(durable.body)
    }
    const serialized = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    try {
      const response = await workers.request(
        ownerId,
        request.url,
        request.method,
        serialized,
        request.url.endsWith("/reconcile") ? 110_000 : undefined,
        workspace.data,
        uuid.optional().parse(request.headers[runtimeServiceSessionHeader]),
        workerRequestTrace(request),
        ...(harness === undefined ? [] as const : [harness] as const),
      )
      return sendWorkerResponse(reply, response)
    } catch (error) {
      return sendWorkerTransportFailure(reply, error)
    }
  })

  return app
}

async function proxyToApi(
  config: RunnerConfig,
  requestPath: string,
  body: unknown,
  ownerId: string,
  reply: FastifyReply,
  timeoutMs: number,
  callerSignal?: AbortSignal,
  serviceSessionId?: string,
) {
  const downloadsOriginal = requestPath === knowledgeDownloadInternalPath
  if (downloadsOriginal || requestPath === knowledgeDownloadIssueInternalPath || requestPath.startsWith("/internal/organization-memory/")) {
    reply.header("cache-control", "private, no-store")
  }
  let response: Response
  const isImageGeneration = requestPath === imageGenerationInternalPath
  const signal = AbortSignal.any([
    AbortSignal.timeout(timeoutMs),
    ...(callerSignal ? [callerSignal] : []),
  ])
  try {
    const url = new URL(requestPath, config.LINKSENSE_API_INTERNAL_URL)
    const init = {
      method: "POST" as const,
      ...(downloadsOriginal ? { redirect: "error" as const } : {}),
      headers: {
        authorization: `Bearer ${config.LINKSENSE_RUNNER_SHARED_SECRET}`,
        "content-type": "application/json",
        ...(downloadsOriginal ? { "accept-encoding": "identity" } : {}),
        ...(serviceSessionId ? { [runtimeServiceSessionHeader]: serviceSessionId } : {}),
        "x-linksense-owner-id": ownerId,
      },
      body: JSON.stringify(body ?? {}),
      signal,
    }
    if (isImageGeneration) {
      return await sendBufferedApiResponse(reply, await fetchImageGeneration(url, init))
    }
    response = await fetch(url, init)
  } catch {
    return reply.code(503).send({ error_code: isImageGeneration ? "IMAGE_GENERATION_UNAVAILABLE" : "RUNNER_UNAVAILABLE" })
  }
  if (downloadsOriginal && response.ok) {
    try {
      return await sendKnowledgeDownloadStream(reply, response)
    } catch {
      if (reply.raw.headersSent || reply.raw.destroyed) return reply
      return reply.code(503).send({ error_code: "KNOWLEDGE_ORIGINAL_UNAVAILABLE" })
    }
  }
  return sendBufferedApiResponse(reply, response)
}

async function sendBufferedApiResponse(
  reply: FastifyReply,
  response: Pick<ImageGenerationResponse, "headers" | "status" | "arrayBuffer">,
) {
  const responseBody = Buffer.from(await response.arrayBuffer())
  const contentType = response.headers.get("content-type")
  if (contentType) reply.header("content-type", contentType)
  return reply.code(response.status).send(responseBody)
}

function sendWorkerResponse(
  reply: FastifyReply,
  response: {
    statusCode: number
    headers: Record<string, string>
    body: Buffer
  },
) {
  const contentType = response.headers["content-type"]
  if (contentType) reply.header("content-type", contentType)
  return reply.code(response.statusCode).send(response.body)
}

function sendWorkerTransportFailure(reply: FastifyReply, error: unknown) {
  return reply.code(503).send({
    error_code:
      error instanceof WorkerContractVersionMismatchError
        ? "RUNNER_CONTRACT_MISMATCH"
        : "RUNNER_UNAVAILABLE",
  })
}

function parseOwnerHeader(value: string | string[] | undefined): string | undefined {
  const parsed = uuid.safeParse(Array.isArray(value) ? value[0] : value)
  return parsed.success ? parsed.data : undefined
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left)
  const rightBuffer = Buffer.from(right)
  return (
    leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer)
  )
}
