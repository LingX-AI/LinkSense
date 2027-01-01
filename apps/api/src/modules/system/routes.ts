import type { FastifyPluginAsync } from "fastify"
import {
  agentRuntimeActionSchema,
  prepareAgentPackageSchema,
  quotaSettingsSchema,
  selectAiHarnessSchema,
  updateWebSearchSettingsSchema,
  testWebSearchSettingsSchema,
  maintenanceStatusSchema,
  resetMemberQuotasInputSchema,
  applyMemberCreditLimitsInputSchema,
  deleteModelProviderSchema,
  deleteModelProviderModelSchema,
  patchProductSettingsSchema,
  updateExecutionConcurrencySettingsSchema,
  updateKnowledgeModelSettingsSchema,
  updateImageGenerationSettingsSchema,
  discoverImageGenerationModelsInputSchema,
  discoverVoiceTranscriptionModelsInputSchema,
  updateVoiceTranscriptionSettingsSchema,
  updateImageUnderstandingSelectionSchema,
  updateMaintenanceSettingsSchema,
  updateRegistrationSettingsSchema,
  updateSystemUpdateSettingsSchema,
  updateModelAvailabilitySchema,
  updateModelProviderSettingsSchema,
  modelProviderProbeInputSchema,
  detectModelProviderProtocolInputSchema,
  detectModelProviderProtocolResultSchema,
  testModelProviderConnectionInputSchema,
  discoverModelProviderResultSchema,
  testModelProviderConnectionResultSchema,
  updateOidcAuthenticationSettingsSchema,
  updateSmtpAuthenticationSettingsSchema,
  updateTeamsAuthenticationSettingsSchema,
  updateSharePointConnectionSettingsSchema,
} from "@linksense/shared"
import { z } from "zod"

import { AppError } from "../../lib/errors.js"
import { ok, sendAppError } from "../../lib/http.js"
import type { AuthenticatedRequest } from "../../plugins/authentication.js"
import type { AppServices } from "../../services.js"

const completeInitialSetupSchema = selectAiHarnessSchema.extend({
  expected_revision: updateModelProviderSettingsSchema.shape.expected_revision,
})

const DEPLOYMENT_KEYS = new Set([
  "database_url",
  "redis_url",
  "minio_endpoint",
  "smtp_host",
  "oidc_issuer_url",
  "teams_tenant_id",
  "runner_url",
  "jwt_secret",
  "credential_master_key",
  "max_concurrent_conversations",
  "upload_max_file_size_mb",
])

function isAdminModelManagementEnabled(services: AppServices): boolean {
  return services.config?.adminModelManagementEnabled !== false
}

function requireAdminModelManagement(services: AppServices): void {
  if (!isAdminModelManagementEnabled(services)) {
    throw new AppError("MODEL_MANAGEMENT_DISABLED")
  }
}

export const systemRoutes: FastifyPluginAsync<{
  services: AppServices
}> = async (app, { services }) => {
  app.get("/bootstrap", async (request, reply) =>
    reply
      .header("cache-control", "no-store")
      .send(ok(await services.system.bootstrap(), request.id))
  )

  app.get("/logo", async (_request, reply) => {
    const logo = await services.system.readProductLogo()
    if (!logo) throw new AppError("NOT_FOUND")
    return reply
      .header("content-type", logo.contentType)
      .header("cache-control", "public, max-age=31536000, immutable")
      .header("last-modified", new Date(logo.updatedAt).toUTCString())
      .send(logo.data)
  })

  app.get(
    "/health/live",
    { logLevel: "warn" },
    async (request, reply) =>
      reply.send(ok({ status: "available" }, request.id))
  )

  app.get(
    "/health/ready",
    { logLevel: "warn" },
    async (request, reply) => {
      const health = await services.system.readiness()
      return reply
        .code(health.readiness === "ready" ? 200 : 503)
        .send(ok(health, request.id))
    }
  )
}

export const adminSystemRoutes: FastifyPluginAsync<{
  services: AppServices
}> = async (app, { services }) => {
  app.addHook("preHandler", app.requireAdmin)

  app.get("/system-update", async (request, reply) => {
    const settings = await services.systemUpdateSettings.read()
    return reply
      .header("cache-control", "private, no-store")
      .send(
        ok(
          await services.systemUpdate.getStatus(false, settings.auto_check),
          request.id,
        ),
      )
  })

  app.post("/system-update/check", async (request, reply) => {
    const settings = await services.systemUpdateSettings.read()
    return reply
      .header("cache-control", "private, no-store")
      .send(
        ok(
          await services.systemUpdate.getStatus(true, settings.auto_check),
          request.id,
        ),
      )
  })

  app.patch("/system-update", async (request, reply) => {
    const actor = (request as AuthenticatedRequest).authUser
    const result = await services.systemUpdateSettings.update(
      actor.id,
      updateSystemUpdateSettingsSchema.parse(request.body),
      {
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"] ?? null,
      },
    )
    return reply
      .header("cache-control", "private, no-store")
      .send(ok(result, request.id))
  })

  app.get("/agent-runtime", async (request, reply) =>
    reply.header("cache-control", "private, no-store").send(ok(await services.runner.agentRuntime(), request.id))
  )

  app.post("/agent-runtime", async (request, reply) => {
    const actor = (request as AuthenticatedRequest).authUser
    const command = agentRuntimeActionSchema.parse(request.body)
    const status = await services.runner.agentRuntime(command)
    await services.audit.write({
      actorId: actor.id,
      action: "agent_runtime_action_requested",
      targetType: "system_settings",
      result: "success",
      metadata: { ...command },
      ipAddress: request.ip,
      userAgent: request.headers["user-agent"] ?? null,
    })
    return reply.header("cache-control", "private, no-store").send(ok(status, request.id))
  })

  app.get("/product-settings", async (request, reply) =>
    reply.send(ok(await services.system.getProductSettings(), request.id))
  )

  app.get("/ai-harness-settings", async (request, reply) =>
    reply
      .header("cache-control", "private, no-store")
      .send(ok(await services.system.getAiHarnessSettings(), request.id))
  )

  app.post("/ai-harness-settings/prepare", async (request, reply) => {
    const command = prepareAgentPackageSchema.parse(request.body)
    const progress = await services.runner.prepareAgentPackage(command)
    return reply.header("cache-control", "private, no-store").send(ok(progress, request.id))
  })

  app.put("/ai-harness-settings", async (request, reply) => {
    const actor = (request as AuthenticatedRequest).authUser
    const { harness } = selectAiHarnessSchema.parse(request.body)
    const settings = await services.system.selectAiHarness(actor.id, harness, {
      ipAddress: request.ip,
      userAgent: request.headers["user-agent"] ?? null,
    })
    return reply.header("cache-control", "private, no-store").send(ok(settings, request.id))
  })

  app.post("/initial-setup/complete", async (request, reply) => {
    const actor = (request as AuthenticatedRequest).authUser
    const completed = await services.system.completeInitialSetup(
      actor.id,
      completeInitialSetupSchema.parse(request.body),
      services.modelProviderSettings,
      { ipAddress: request.ip, userAgent: request.headers["user-agent"] ?? null },
    )
    return reply.header("cache-control", "private, no-store").send(ok(completed, request.id))
  })

  app.get("/execution-concurrency-settings", async (request, reply) =>
    reply.send(
      ok(
        await services.system.getExecutionConcurrencySettings(),
        request.id,
      ),
    )
  )

  app.put("/execution-concurrency-settings", async (request, reply) => {
    const actor = (request as AuthenticatedRequest).authUser
    const settings = await services.system.updateExecutionConcurrencySettings(
      actor.id,
      updateExecutionConcurrencySettingsSchema.parse(request.body),
      {
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"] ?? null,
      },
    )
    return reply.send(
      ok({ code: "SYSTEM_SETTINGS_UPDATED", settings }, request.id),
    )
  })

  app.patch("/product-settings", async (request, reply) => {
    const raw =
      request.body &&
      typeof request.body === "object" &&
      !Array.isArray(request.body)
        ? (request.body as Record<string, unknown>)
        : {}
    const keys = Object.keys(raw)
    if (keys.some((key) => DEPLOYMENT_KEYS.has(key))) {
      throw new AppError("DEPLOYMENT_SETTING_READ_ONLY")
    }
    if (
      keys.some(
        (key) => key !== "organization_display_name" && key !== "default_locale"
      )
    ) {
      throw new AppError("PRODUCT_SETTING_UNKNOWN")
    }
    const patch = patchProductSettingsSchema.parse(raw)
    const actor = (request as AuthenticatedRequest).authUser
    const result = await services.system.patchProductSettings(
      actor.id,
      {
        ...(patch.organization_display_name
          ? { organization_display_name: patch.organization_display_name }
          : {}),
        ...(patch.default_locale
          ? { default_locale: patch.default_locale }
          : {}),
      },
      {
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"] ?? null,
      }
    )
    return reply.send(
      ok({ code: "SYSTEM_SETTINGS_UPDATED", ...result }, request.id)
    )
  })

  app.post("/product-settings/logo", async (request, reply) => {
    if (!request.isMultipart()) throw new AppError("PRODUCT_LOGO_UPLOAD_INVALID")
    const file = await request.file({
      limits: { files: 1, fileSize: 2 * 1024 * 1024 },
    })
    if (!file) throw new AppError("PRODUCT_LOGO_UPLOAD_INVALID")
    let bytes: Buffer
    try {
      bytes = await file.toBuffer()
    } catch {
      throw new AppError("PRODUCT_LOGO_UPLOAD_INVALID")
    }
    const actor = (request as AuthenticatedRequest).authUser
    const result = await services.system.replaceProductLogo(
      actor.id,
      {
        filename: file.filename,
        declaredMimeType: file.mimetype,
        bytes,
      },
      {
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"] ?? null,
      }
    )
    return reply.send(
      ok({ code: "SYSTEM_SETTINGS_UPDATED", ...result }, request.id)
    )
  })

  app.delete("/product-settings/logo", async (request, reply) => {
    const actor = (request as AuthenticatedRequest).authUser
    const result = await services.system.deleteProductLogo(actor.id, {
      ipAddress: request.ip,
      userAgent: request.headers["user-agent"] ?? null,
    })
    return reply.send(
      ok({ code: "SYSTEM_SETTINGS_UPDATED", ...result }, request.id)
    )
  })

  app.get("/maintenance-settings", async (request, reply) =>
    reply.send(ok(await services.system.getMaintenanceStatus(), request.id))
  )

  app.put("/maintenance-settings", async (request, reply) => {
    const actor = (request as AuthenticatedRequest).authUser
    const settings = await services.system.updateMaintenanceSettings(
      actor.id,
      updateMaintenanceSettingsSchema.parse(request.body),
      {
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"] ?? null,
      }
    )
    return reply.send(
      ok(
        {
          code: "SYSTEM_SETTINGS_UPDATED",
          settings: maintenanceStatusSchema.strip().parse(settings),
        },
        request.id,
      )
    )
  })

  app.get("/quota-settings", async (request, reply) =>
    reply.send(ok(await services.quotaSettings.getSettings(), request.id))
  )

  app.put("/quota-settings", async (request, reply) => {
    const actor = (request as AuthenticatedRequest).authUser
    const settings = await services.quotaSettings.updateSettings(
      actor.id,
      quotaSettingsSchema.parse(request.body),
      { ipAddress: request.ip, userAgent: request.headers["user-agent"] ?? null },
    )
    return reply.send(ok({ code: "SYSTEM_SETTINGS_UPDATED", settings }, request.id))
  })

  app.post("/quota-settings/reset", async (request, reply) => {
    const actor = (request as AuthenticatedRequest).authUser
    const result = await services.quotaSettings.resetMemberQuotas(
      actor.id,
      resetMemberQuotasInputSchema.parse(request.body),
      { ipAddress: request.ip, userAgent: request.headers["user-agent"] ?? null },
    )
    return reply.send(ok(result, request.id))
  })

  app.post("/quota-settings/apply-member-limits", async (request, reply) => {
    const actor = (request as AuthenticatedRequest).authUser
    const result = await services.quotaSettings.applyMemberLimits(
      actor.id,
      applyMemberCreditLimitsInputSchema.parse(request.body),
      { ipAddress: request.ip, userAgent: request.headers["user-agent"] ?? null },
    )
    return reply.send(ok(result, request.id))
  })

  app.get("/registration-settings", async (request, reply) =>
    reply.send(ok(await services.system.getRegistrationSettings(), request.id))
  )

  app.put("/registration-settings", async (request, reply) => {
    const actor = (request as AuthenticatedRequest).authUser
    const settings = await services.system.updateRegistrationSettings(
      actor.id,
      updateRegistrationSettingsSchema.parse(request.body),
      {
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"] ?? null,
      }
    )
    return reply.send(
      ok({ code: "SYSTEM_SETTINGS_UPDATED", settings }, request.id)
    )
  })

  app.get("/authentication-settings", async (request, reply) =>
    reply.send(
      ok(await services.authenticationSettings.getAdminSettings(), request.id)
    )
  )

  app.put("/authentication-settings/:provider", async (request, reply) => {
    const { provider } = z
      .strictObject({ provider: z.enum(["smtp", "oidc", "teams"]) })
      .parse(request.params)
    const actor = (request as AuthenticatedRequest).authUser
    const context = {
      ipAddress: request.ip,
      userAgent: request.headers["user-agent"] ?? null,
    }
    const settings =
      provider === "smtp"
        ? await services.authenticationSettings.updateSmtp(
            actor.id,
            updateSmtpAuthenticationSettingsSchema.parse(request.body),
            context
          )
        : provider === "oidc"
          ? await services.authenticationSettings.updateOidc(
              actor.id,
              updateOidcAuthenticationSettingsSchema.parse(request.body),
              context
            )
          : await services.authenticationSettings.updateTeams(
              actor.id,
              updateTeamsAuthenticationSettingsSchema.parse(request.body),
              context
            )
    return reply.send(
      ok({ code: "AUTHENTICATION_SETTINGS_UPDATED", settings }, request.id)
    )
  })

  app.get("/model-provider-settings", async (request, reply) => {
    const settings = await services.modelProviderSettings.getAdminSettings()
    return reply.send(
      ok(
        {
          ...settings,
          management_enabled: isAdminModelManagementEnabled(services),
        },
        request.id
      )
    )
  })

  app.put("/model-provider-settings", async (request, reply) => {
    requireAdminModelManagement(services)
    const actor = (request as AuthenticatedRequest).authUser
    const settings = await services.modelProviderSettings.update(
      actor.id,
      updateModelProviderSettingsSchema.parse(request.body),
      {
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"] ?? null,
      }
    )
    return reply.send(
      ok({ code: "SYSTEM_SETTINGS_UPDATED", settings }, request.id)
    )
  })

  app.post("/model-provider-settings/discover", async (request, reply) => {
    requireAdminModelManagement(services)
    const result = await services.modelProviderSettings.discover(modelProviderProbeInputSchema.parse(request.body))
    return reply.header("cache-control", "private, no-store").send(ok(discoverModelProviderResultSchema.parse(result), request.id))
  })

  app.post("/model-provider-settings/test-connection", async (request, reply) => {
    requireAdminModelManagement(services)
    const result = await services.modelProviderSettings.testConnection(testModelProviderConnectionInputSchema.parse(request.body))
    return reply.header("cache-control", "private, no-store").send(ok(testModelProviderConnectionResultSchema.parse(result), request.id))
  })

  app.post("/model-provider-settings/detect-protocol", async (request, reply) => {
    requireAdminModelManagement(services)
    const input = detectModelProviderProtocolInputSchema.parse(request.body)
    const controller = new AbortController()
    const abort = () => controller.abort()
    reply.raw.once("close", abort)
    try {
      const result = await services.modelProviderSettings.detectProtocol(input, controller.signal)
      return reply.header("cache-control", "private, no-store").send(ok(detectModelProviderProtocolResultSchema.parse(result), request.id))
    } finally {
      reply.raw.off("close", abort)
    }
  })

  app.patch(
    "/model-provider-settings/models/availability",
    async (request, reply) => {
      requireAdminModelManagement(services)
      const actor = (request as AuthenticatedRequest).authUser
      const settings =
        await services.modelProviderSettings.updateModelAvailability(
          actor.id,
          updateModelAvailabilitySchema.parse(request.body),
          {
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"] ?? null,
          }
        )
      return reply.send(
        ok({ code: "SYSTEM_SETTINGS_UPDATED", settings }, request.id)
      )
    }
  )

  app.delete("/model-provider-settings/models", async (request, reply) => {
    requireAdminModelManagement(services)
    const actor = (request as AuthenticatedRequest).authUser
    const settings = await services.modelProviderSettings.deleteModel(
      actor.id,
      deleteModelProviderModelSchema.parse(request.body),
      {
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"] ?? null,
      }
    )
    return reply.send(
      ok({ code: "SYSTEM_SETTINGS_UPDATED", settings }, request.id)
    )
  })

  app.delete("/model-provider-settings/providers", async (request, reply) => {
    requireAdminModelManagement(services)
    const actor = (request as AuthenticatedRequest).authUser
    const settings = await services.modelProviderSettings.deleteProvider(
      actor.id,
      deleteModelProviderSchema.parse(request.body),
      {
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"] ?? null,
      }
    )
    return reply.send(
      ok({ code: "SYSTEM_SETTINGS_UPDATED", settings }, request.id)
    )
  })

  app.get("/image-understanding-settings", async (request, reply) =>
    reply.send(
      ok(
        await services.imageUnderstandingSettings.getAdminSettings(),
        request.id
      )
    )
  )

  app.get("/web-search-settings", async (request, reply) =>
    reply.header("cache-control", "private, no-store").send(ok(await services.webSearchSettings.getAdminSettings(), request.id)),
  )
  app.put("/web-search-settings", async (request, reply) => {
    const actor = (request as AuthenticatedRequest).authUser
    const settings = await services.webSearchSettings.update(actor.id, updateWebSearchSettingsSchema.parse(request.body), {
      ipAddress: request.ip, userAgent: request.headers["user-agent"] ?? null,
    })
    return reply.header("cache-control", "private, no-store").send(ok({ code: "SYSTEM_SETTINGS_UPDATED", settings }, request.id))
  })
  app.post("/web-search-settings/test-connection", async (request, reply) => {
    const controller = new AbortController()
    const abort = () => controller.abort()
    const onClose = () => { if (!reply.raw.writableEnded) abort() }
    request.raw.once("aborted", abort)
    reply.raw.once("close", onClose)
    try {
      const result = await services.webSearchSettings.testConnection(testWebSearchSettingsSchema.parse(request.body), controller.signal)
      return reply.header("cache-control", "private, no-store").send(ok(result, request.id))
    } finally {
      request.raw.off("aborted", abort)
      reply.raw.off("close", onClose)
    }
  })

  app.get("/image-generation-settings", async (request, reply) =>
    reply.send(
      ok(await services.imageGenerationSettings.getAdminSettings(), request.id)
    )
  )

  app.post("/image-generation-settings/discover", async (request, reply) => {
    requireAdminModelManagement(services)
    const result = await services.imageGenerationSettings.discover(discoverImageGenerationModelsInputSchema.parse(request.body))
    return reply.header("cache-control", "private, no-store").send(ok(discoverModelProviderResultSchema.parse(result), request.id))
  })

  app.get("/voice-transcription-settings", async (request, reply) =>
    reply.send(
      ok(
        await services.voiceTranscriptionSettings.getAdminSettings(),
        request.id,
      ),
    ),
  )

  app.post("/voice-transcription-settings/discover", async (request, reply) => {
    requireAdminModelManagement(services)
    const result = await services.voiceTranscriptionSettings.discover(
      discoverVoiceTranscriptionModelsInputSchema.parse(request.body),
    )
    return reply.header("cache-control", "private, no-store").send(
      ok(discoverModelProviderResultSchema.parse(result), request.id),
    )
  })

  app.put("/voice-transcription-settings", async (request, reply) => {
    requireAdminModelManagement(services)
    const actor = (request as AuthenticatedRequest).authUser
    const settings = await services.voiceTranscriptionSettings.update(
      actor.id,
      updateVoiceTranscriptionSettingsSchema.parse(request.body),
      {
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"] ?? null,
      },
    )
    return reply.send(
      ok({ code: "SYSTEM_SETTINGS_UPDATED", settings }, request.id),
    )
  })

  app.put("/image-generation-settings", async (request, reply) => {
    requireAdminModelManagement(services)
    const actor = (request as AuthenticatedRequest).authUser
    const settings = await services.imageGenerationSettings.update(
      actor.id,
      updateImageGenerationSettingsSchema.parse(request.body),
      {
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"] ?? null,
      }
    )
    return reply.send(
      ok({ code: "SYSTEM_SETTINGS_UPDATED", settings }, request.id)
    )
  })

  app.put("/image-understanding-settings", async (request, reply) => {
    requireAdminModelManagement(services)
    const actor = (request as AuthenticatedRequest).authUser
    const settings = await services.imageUnderstandingSettings.update(
      actor.id,
      updateImageUnderstandingSelectionSchema.parse(request.body),
      {
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"] ?? null,
      }
    )
    return reply.send(
      ok({ code: "SYSTEM_SETTINGS_UPDATED", settings }, request.id)
    )
  })

  const knowledgeModelSettings = services.knowledgeModelSettings
  if (knowledgeModelSettings) {
    app.get("/knowledge-model-settings", async (request, reply) =>
      reply.send(ok(await knowledgeModelSettings.getAdminSettings(), request.id))
    )

    app.put("/knowledge-model-settings", async (request, reply) => {
      requireAdminModelManagement(services)
      const actor = (request as AuthenticatedRequest).authUser
      const settings = await knowledgeModelSettings.update(
        actor.id,
        updateKnowledgeModelSettingsSchema.parse(request.body),
        {
          ipAddress: request.ip,
          userAgent: request.headers["user-agent"] ?? null,
        }
      )
      return reply.send(
        ok({ code: "SYSTEM_SETTINGS_UPDATED", settings }, request.id)
      )
    })
  }

  const sharePointSettings = services.sharePointSettings
  if (sharePointSettings) {
    app.get("/knowledge-source-settings/sharepoint", async (request, reply) =>
      reply.send(ok(await sharePointSettings.getAdminSettings(), request.id))
    )

    app.put("/knowledge-source-settings/sharepoint", async (request, reply) => {
      const actor = (request as AuthenticatedRequest).authUser
      const settings = await sharePointSettings.update(
        actor.id,
        updateSharePointConnectionSettingsSchema.parse(request.body),
        {
          ipAddress: request.ip,
          userAgent: request.headers["user-agent"] ?? null,
        }
      )
      return reply.send(
        ok({ code: "SYSTEM_SETTINGS_UPDATED", settings }, request.id)
      )
    })
  }

  app.get("/health", async (request, reply) =>
    reply.header("cache-control", "no-store").send(
      ok(
        await services.system.health({ includeCleanupFailures: true }),
        request.id
      )
    )
  )

  app.post("/health/cleanup/retry-all", async (request, reply) => {
    const confirmation = z
      .strictObject({ confirmed: z.literal(true) })
      .safeParse(request.body)
    if (!confirmation.success) {
      return sendAppError(
        reply,
        request,
        new AppError("VALIDATION_ERROR"),
        (request as AuthenticatedRequest).authUser.preferredLocale,
      )
    }
    const actor = (request as AuthenticatedRequest).authUser
    const result = await services.system.retryAllCleanupFailures(actor.id, {
      ipAddress: request.ip,
      userAgent: request.headers["user-agent"] ?? null,
    })
    return reply.code(202).send(ok(result, request.id))
  })

  app.post("/health/cleanup/:jobId/retry", async (request, reply) => {
    const { jobId } = z
      .strictObject({
        jobId: z
          .string()
          .trim()
          .min(1)
          .max(160)
          .regex(/^[A-Za-z0-9_-]+$/u),
      })
      .parse(request.params)
    const actor = (request as AuthenticatedRequest).authUser
    const result = await services.system.retryCleanupFailure(actor.id, jobId, {
      ipAddress: request.ip,
      userAgent: request.headers["user-agent"] ?? null,
    })
    return reply.code(202).send(ok(result, request.id))
  })
}
