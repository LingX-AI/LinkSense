import {
  defaultLocalDisclosure,
  defaultProtectionPolicy,
  sensitiveDataSettingsSchema,
  updateSensitiveDataSettingsSchema,
  type SensitiveDataSettings,
  type UpdateSensitiveDataSettings,
} from "@linksense/shared"
import { validatePrivacyMaskingRegexRules } from "@linksense/shared/privacy-masking-engine"
import { throwPrivacyMaskingRuleError } from "../privacy-masking/service.js"
import { z } from "zod"

import type { AppConfig } from "../../config.js"
import type { Prisma, PrismaClient } from "../../generated/prisma/client.js"
import { decryptJson, encryptJson, sha256 } from "../../lib/crypto.js"
import { AppError } from "../../lib/errors.js"
import type { AuditContext } from "../audit/service.js"
import type { ModelProviderSettingsService } from "../system/model-provider-settings.js"

const systemSettingsId = "00000000-0000-4000-8000-000000000001"
const settingsKey = "sensitive_data_settings_encrypted"
const encryptionContext = "linksense-sensitive-data-settings"
const storedSettingsSchema = sensitiveDataSettingsSchema
  .omit({ decision_key_configured: true, review_model_ids: true })
  .extend({
    decisionApiKey: z.string().nullable(),
    modelBindings: z.record(z.string(), z.string()),
  })

export type StoredSensitiveDataSettings = z.infer<typeof storedSettingsSchema>

const defaults: StoredSensitiveDataSettings = {
  enabled: false,
  revision: 0,
  inspection: "every_request",
  policy: defaultProtectionPolicy,
  local_model_ids: [],
  default_model_id: null,
  decision_endpoint: null,
  decision_model_id: null,
  detection_prompt: null,
  decisionApiKey: null,
  modelBindings: {},
}

export class SensitiveDataSettingsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: Pick<AppConfig, "credentialMasterKey" | "credentialKeyId">,
    private readonly models: Pick<ModelProviderSettingsService, "getAdminSettings">,
  ) {}

  async read(): Promise<StoredSensitiveDataSettings> {
    const row = await this.prisma.systemSetting.findUnique({
      where: { id: systemSettingsId },
      select: { settingsJson: true },
    })
    return this.decode(objectSettings(row?.settingsJson))
  }

  async getAdminSettings(): Promise<SensitiveDataSettings> {
    const stored = await this.read()
    if (!stored.local_model_ids.length) return projectSettings(stored)
    const { providers } = await this.models.getAdminSettings()
    const changed = stored.local_model_ids.filter(id => {
      const channel = providers.find(provider => provider.models.some(model => model.id === id && model.kind === "chat"))
      return !channel?.base_url || !channel.api_key_configured ||
        sensitiveDataModelBinding(channel.id, channel.base_url) !== stored.modelBindings[id]
    })
    return { ...projectSettings(stored), review_model_ids: changed }
  }

  async update(
    actorId: string,
    input: UpdateSensitiveDataSettings,
    audit: AuditContext,
  ): Promise<SensitiveDataSettings> {
    const { expected_revision, decision_api_key, detection_prompt, reviewed_models, ...settings } =
      updateSensitiveDataSettingsSchema.parse(input)
    try {
      validatePrivacyMaskingRegexRules(settings.policy?.custom_rules ?? [])
    } catch (error) {
      throwPrivacyMaskingRuleError(error)
    }
    const providers = settings.enabled && settings.local_model_ids.length > 0
      ? (await this.models.getAdminSettings()).providers
      : []
    const modelBindings = Object.fromEntries((settings.enabled ? settings.local_model_ids : []).map((id) => {
      const channel = providers.find((provider) =>
        provider.models.some((model) => model.kind === "chat" && model.id === id),
      )
      if (!channel?.base_url || !channel.api_key_configured) {
        throw new AppError("VALIDATION_ERROR")
      }
      return [id, sensitiveDataModelBinding(channel.id, channel.base_url)]
    }))
    const approvals = new Map(reviewed_models?.map(model => [model.id, sensitiveDataModelBinding(model.channel, model.url)]))
    const review: string[] = []
    const stored = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('linksense-system-settings', 0))`
      const row = await tx.systemSetting.findUnique({
        where: { id: systemSettingsId },
        select: { settingsJson: true },
      })
      const raw = objectSettings(row?.settingsJson)
      const current = this.decode(raw)
      if (current.revision !== expected_revision) throw new AppError("CONFLICT")
      for (const [id, binding] of Object.entries(modelBindings)) {
        const approved = approvals.get(id)
        if (approved && approved !== binding) throw new AppError("CONFLICT")
        if (!approved && current.local_model_ids.includes(id) && current.modelBindings[id] !== binding) {
          // Editing a different setting must never approve a moved inference service.
          modelBindings[id] = current.modelBindings[id] ?? ""
          review.push(id)
        }
      }
      const next: StoredSensitiveDataSettings = {
        ...settings,
        detection_prompt: detection_prompt === undefined ? current.detection_prompt : detection_prompt,
        revision: current.revision + 1,
        decisionApiKey: decision_api_key ?? (settings.decision_endpoint === current.decision_endpoint &&
          settings.decision_model_id === current.decision_model_id ? current.decisionApiKey : null),
        policy: settings.policy ?? current.policy ?? defaultProtectionPolicy,
        modelBindings: settings.enabled ? modelBindings : current.modelBindings,
      }
      const settingsJson = {
        ...raw,
        [settingsKey]: encryptJson(next, this.config.credentialMasterKey, this.config.credentialKeyId, encryptionContext),
      }
      await tx.systemSetting.upsert({
        where: { id: systemSettingsId },
        create: { id: systemSettingsId, settingsJson, updatedBy: actorId },
        update: { settingsJson, updatedBy: actorId },
      })
      const policy = next.policy ?? defaultProtectionPolicy
      const permissions = policy.local_disclosure ?? defaultLocalDisclosure
      await tx.auditLog.create({
        data: {
          actorId,
          action: "sensitive_data_settings_updated",
          targetType: "system_settings",
          targetId: systemSettingsId,
          result: "success",
          metadataJson: {
            enabled: next.enabled, revision: next.revision, mode: policy.mode,
            ...(policy.mode === "local" ? {
              local_search_allowed: permissions.search, local_share_allowed: permissions.share,
            } : {
              inspection: next.inspection, outbound: policy.outbound,
              word_count: policy.words.length, custom_rule_count: policy.custom_rules?.length ?? 0,
            }),
          },
          ipAddress: audit.ipAddress ?? null,
          userAgent: audit.userAgent ?? null,
        },
      })
      return next
    })
    return { ...projectSettings(stored), ...(review.length && { review_model_ids: review }) }
  }

  private decode(raw: Prisma.JsonObject): StoredSensitiveDataSettings {
    if (raw[settingsKey] === undefined) return defaults
    return storedSettingsSchema.parse(decryptJson<unknown>(
      z.string().parse(raw[settingsKey]), this.config.credentialMasterKey,
      this.config.credentialKeyId, encryptionContext,
    ))
  }
}

function objectSettings(value: Prisma.JsonValue | undefined): Prisma.JsonObject {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {}
}

function projectSettings(stored: StoredSensitiveDataSettings): SensitiveDataSettings {
  const policy = stored.policy ?? defaultProtectionPolicy
  return {
    enabled: stored.enabled,
    policy: policy.mode === "local" && !policy.local_disclosure
      ? { ...policy, local_disclosure: defaultLocalDisclosure }
      : policy,
    revision: stored.revision,
    inspection: stored.inspection,
    local_model_ids: stored.local_model_ids,
    default_model_id: stored.default_model_id,
    decision_endpoint: stored.decision_endpoint,
    decision_model_id: stored.decision_model_id,
    detection_prompt: stored.detection_prompt,
    decision_key_configured: stored.decisionApiKey !== null,
  }
}

export function sensitiveDataModelBinding(channelId: string, baseUrl: string): string {
  return sha256(JSON.stringify([channelId, new URL(baseUrl).href]))
}
