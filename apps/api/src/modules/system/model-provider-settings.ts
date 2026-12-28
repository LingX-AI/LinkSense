import { assertExecutionPrincipalActive, lockExecutionPrincipal } from "../../lib/execution-principal.js";
import { createHash } from "node:crypto"

import {
  alternativeHarnessReasoningProfile,
  deleteModelProviderSchema,
  deleteModelProviderModelSchema,
  genericModelReasoningProfile,
  isConversationModel,
  managedPricedModelSchema,
  managedModelSchema,
  modelContextWindowSchema,
  modelIdentifierSchema,
  modelTokenPricingSchema,
  modelProviderBaseUrlSchema,
  modelProviderIdentifierSchema,
  modelProviderNameSchema,
  modelProviderProtocolModeSchema,
  modelServiceProviderSchema,
  modelProviderSettingsSchema,
  modelProviderPresets,
  modelProviderProbeInputSchema,
  detectModelProviderProtocolInputSchema,
  type DetectModelProviderProtocolInput,
  type DetectModelProviderProtocolResult,
  testModelProviderConnectionInputSchema,
  reasoningEffortSchema,
  reasoningEffortValues,
  updateModelAvailabilitySchema,
  updateModelPreferenceSchema,
  updateModelProviderSettingsSchema,
  type AiHarnessKind,
  type ManagedModel,
  type ManagedConversationModel,
  type ManagedModelKind,
  type ManagedPricedModel,
  type MemoryExtractionRuntime,
  type ModelReasoningProfile,
  type DeleteModelProvider,
  type DeleteModelProviderModel,
  type ModelPreference,
  type ModelProviderProtocolMode,
  type ModelProviderSettings,
  type ModelTokenPricing,
  type PrivacyMaskingRuntime,
  type ReasoningEffort,
  type UpdateModelAvailability,
  type UpdateModelPreference,
  type UpdateModelProviderSettings,
  type ModelProviderProbeInput,
  type ModelServiceProvider,
  type TestModelProviderConnectionInput,
  type DiscoverModelProviderResult,
  type DesktopModelPurpose,
  type TestModelProviderConnectionResult,
} from "@linksense/shared"
import { z } from "zod"

import type { AppConfig } from "../../config.js"
import type { PrismaClient } from "../../generated/prisma/client.js"
import { decryptJson, encryptJson } from "../../lib/crypto.js"
import { AppError } from "../../lib/errors.js"
import type { AuditContext } from "../audit/service.js"
import { createModelProviderProbeClient, createBoundedModelProviderFetch, type ModelProviderProbeClient, type ResolvedProviderProbe } from "./model-provider-probe.js"
import { defaultModelCatalog } from "./model-catalog.js"

const SYSTEM_SETTINGS_ID = "00000000-0000-4000-8000-000000000001"
const ENCRYPTED_SETTINGS_KEY = "model_provider_settings_encrypted"
const ENCRYPTION_KEY_ID_KEY = "model_provider_settings_key_id"
const ENCRYPTION_CONTEXT = "linksense:model-provider-settings:v1"
const LEGACY_KNOWLEDGE_SETTINGS_KEY = "knowledge_model_settings_encrypted"
const LEGACY_KNOWLEDGE_KEY_ID_KEY = "knowledge_model_settings_key_id"
const LEGACY_KNOWLEDGE_CONTEXT = "linksense:knowledge-model-settings:v1"
const LEGACY_IMAGE_SETTINGS_KEY = "image_understanding_settings_encrypted"
const LEGACY_IMAGE_KEY_ID_KEY = "image_understanding_settings_key_id"
const LEGACY_IMAGE_CONTEXT = "linksense:image-understanding-settings:v1"
const MODEL_METADATA_REQUEST_TIMEOUT_MS = 3_000

const openAiCompatibleModelListSchema = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1),
      max_model_len: modelContextWindowSchema.nullable().optional(),
      context_window: modelContextWindowSchema.nullable().optional(),
      context_length: modelContextWindowSchema.nullable().optional(),
      max_context_length: modelContextWindowSchema.nullable().optional(),
    })
  ),
})

type ParsedModelProviderSettingsUpdate = z.infer<
  typeof updateModelProviderSettingsSchema
>
type ParsedManagedModelProviderUpdate =
  ParsedModelProviderSettingsUpdate["providers"][number]

export interface ModelProviderMetadataClient {
  readContextWindows(input: {
    baseUrl: string
    apiKey: string
  }): Promise<ReadonlyMap<string, number>>
  readCatalogOutputLimits?(input: {
    provider: ModelServiceProvider
    models: readonly { id: string; display_name: string }[]
  }): Promise<ReadonlyMap<string, number>>
  readCatalogContextWindows?(input: {
    provider: ModelServiceProvider
    models: readonly { id: string; display_name: string }[]
  }): Promise<ReadonlyMap<string, number>>
  readCatalogReasoningProfiles?(input: {
    provider: ModelServiceProvider
    models: readonly { id: string; display_name: string }[]
  }): Promise<ReadonlyMap<string, ModelReasoningProfile>>
}

const legacyKnowledgeSettingsSchema = z.object({
  revision: z.number().int().positive(),
  embedding: z.object({
    baseUrl: modelProviderBaseUrlSchema,
    apiKey: z.string().min(1).max(16_384).nullable(),
    model: modelIdentifierSchema,
    pricing: z.object({ input_price_per_million: z.string() }).optional(),
  }),
  rerank: z.object({
    enabled: z.boolean(),
    baseUrl: modelProviderBaseUrlSchema.nullable(),
    apiKey: z.string().min(1).max(16_384).nullable(),
    model: modelIdentifierSchema.nullable(),
    pricing: z.object({ input_price_per_million: z.string() }).optional(),
  }),
})

const legacyImageSettingsSchema = z.object({
  revision: z.number().int().positive(),
  enabled: z.boolean(),
  provider: z
    .enum([
      "openai",
      "azure_openai",
      "anthropic",
      "google",
      "google_vertex",
      "alibaba",
      "deepseek",
      "openrouter",
      "openai_compatible",
    ])
    .nullable(),
  baseUrl: z.string().max(2_048).nullable(),
  apiKey: z.string().min(1).max(16_384).nullable(),
  model: modelIdentifierSchema.nullable(),
  project: z.string().trim().min(1).max(240).nullable(),
  location: z.string().trim().min(1).max(120).nullable(),
})

const legacyManagedPricedModelSchema = z.strictObject({
  ...managedModelSchema.shape,
  ...modelTokenPricingSchema.shape,
})

const legacyV6ProviderFields = {
  provider: modelServiceProviderSchema,
  provider_project: z.string().trim().min(1).max(240).nullable(),
  provider_location: z.string().trim().min(1).max(120).nullable(),
} as const

const legacyV6ModelIdentity = {
  id: modelIdentifierSchema,
  display_name: z.string().trim().min(1).max(120),
  enabled: z.boolean(),
  ...legacyV6ProviderFields,
  input_price_per_million:
    modelTokenPricingSchema.shape.input_price_per_million,
} as const

const legacyV6ManagedModelSchema = z.union([
  z.strictObject({
    ...legacyV6ModelIdentity,
    kind: z.literal("chat"),
    cached_input_price_per_million:
      modelTokenPricingSchema.shape.cached_input_price_per_million,
    output_price_per_million:
      modelTokenPricingSchema.shape.output_price_per_million,
    supports_image_input: z.boolean(),
    supported_reasoning_efforts: z.array(reasoningEffortSchema).min(1),
    default_reasoning_effort: reasoningEffortSchema,
  }),
  z.strictObject({
    ...legacyV6ModelIdentity,
    kind: z.literal("embedding"),
  }),
  z.strictObject({
    ...legacyV6ModelIdentity,
    kind: z.literal("reranker"),
  }),
])

const storedModelProviderSettingsV1Schema = z.strictObject({
  version: z.literal(1),
  revision: z.number().int().positive(),
  baseUrl: modelProviderBaseUrlSchema,
  apiKey: z.string().min(1).max(16_384),
  models: z.array(managedModelSchema).min(1).max(100),
  defaultModel: z.string().min(1).max(240),
})

const storedModelProviderSettingsV2Schema = z.strictObject({
  version: z.literal(2),
  revision: z.number().int().positive(),
  baseUrl: modelProviderBaseUrlSchema,
  protocolMode: modelProviderProtocolModeSchema,
  apiKey: z.string().min(1).max(16_384),
  models: z.array(managedModelSchema).min(1).max(100),
  defaultModel: z.string().min(1).max(240),
})

const storedModelProviderV3Schema = z.strictObject({
  id: modelProviderIdentifierSchema,
  baseUrl: modelProviderBaseUrlSchema,
  protocolMode: modelProviderProtocolModeSchema,
  apiKey: z.string().min(1).max(16_384),
  models: z.array(managedModelSchema).min(1).max(100),
})

const storedModelProviderSettingsV3Schema = z.strictObject({
  version: z.literal(3),
  revision: z.number().int().positive(),
  providers: z.array(storedModelProviderV3Schema).min(1).max(20),
  defaultModel: z.string().min(1).max(240),
})

const storedModelProviderV4Schema = z.strictObject({
  id: modelProviderIdentifierSchema,
  name: modelProviderNameSchema.nullable(),
  baseUrl: modelProviderBaseUrlSchema,
  protocolMode: modelProviderProtocolModeSchema,
  apiKey: z.string().min(1).max(16_384),
  models: z.array(managedModelSchema).min(1).max(100),
})

const storedModelProviderSettingsV4Schema = z.strictObject({
  version: z.literal(4),
  revision: z.number().int().positive(),
  providers: z.array(storedModelProviderV4Schema).min(1).max(20),
  defaultModel: z.string().min(1).max(240),
})

const storedModelProviderV5Schema = z.strictObject({
  id: modelProviderIdentifierSchema,
  name: modelProviderNameSchema.nullable(),
  baseUrl: modelProviderBaseUrlSchema,
  protocolMode: modelProviderProtocolModeSchema,
  apiKey: z.string().min(1).max(16_384),
  models: z.array(legacyManagedPricedModelSchema).min(1).max(100),
})

const storedModelProviderSettingsV5Schema = z.strictObject({
  version: z.literal(5),
  revision: z.number().int().positive(),
  providers: z.array(storedModelProviderV5Schema).min(1).max(20),
  defaultModel: z.string().min(1).max(240),
})

const storedModelProviderV6Schema = z.strictObject({
  id: modelProviderIdentifierSchema,
  name: modelProviderNameSchema.nullable(),
  baseUrl: modelProviderBaseUrlSchema,
  protocolMode: modelProviderProtocolModeSchema,
  apiKey: z.string().min(1).max(16_384).nullable(),
  models: z.array(legacyV6ManagedModelSchema).min(1).max(100),
})

const storedModelProviderSettingsV6Schema = z.strictObject({
  version: z.literal(6),
  revision: z.number().int().positive(),
  providers: z.array(storedModelProviderV6Schema).min(1).max(20),
  defaultModel: modelIdentifierSchema.nullable(),
})

const storedModelProviderSchema = z.strictObject({
  id: modelProviderIdentifierSchema,
  name: modelProviderNameSchema.nullable(),
  provider: modelServiceProviderSchema,
  providerProject: z.string().trim().min(1).max(240).nullable(),
  providerLocation: z.string().trim().min(1).max(120).nullable(),
  baseUrl: modelProviderBaseUrlSchema,
  protocolMode: modelProviderProtocolModeSchema,
  apiKey: z.string().min(1).max(16_384).nullable(),
  testModelId: modelIdentifierSchema.nullable().optional(),
  models: z.array(managedPricedModelSchema).max(100),
})

const storedModelProviderSettingsV7Schema = z.strictObject({
  version: z.literal(7),
  revision: z.number().int().positive(),
  providers: z.array(storedModelProviderSchema).min(1).max(20),
  defaultModel: modelIdentifierSchema.nullable(),
})

const storedModelProviderSettingsV8Schema = z.strictObject({
  version: z.literal(8),
  revision: z.number().int().positive(),
  providers: z.array(storedModelProviderSchema).min(1).max(20),
  defaultModel: modelIdentifierSchema.nullable(),
  titleModel: modelIdentifierSchema.nullable(),
})

const storedModelProviderSettingsSchema = z.object({
  version: z.literal(9),
  memoryExtractionModel: modelIdentifierSchema.nullable().default(null),
  revision: z.number().int().positive(),
  providers: z.array(storedModelProviderSchema).min(1).max(20),
  defaultModel: modelIdentifierSchema.nullable(),
  titleModel: modelIdentifierSchema.nullable(),
})

type StoredModelProviderSettings = z.infer<
  typeof storedModelProviderSettingsSchema
>

export type ResolvedModelRuntime = {
  model: string
  reasoningEffort: ReasoningEffort
  provider: {
    revision: number
    baseUrl: string
    protocolMode: ModelProviderProtocolMode
    apiKey: string
    pricing?: ModelTokenPricing
    modelContextWindow?: number
    maxOutputTokens?: number
    modelAutoCompactTokenLimit?: number
    /** An absent declaration preserves the model's previous image behavior. */
    supportsImageInput?: boolean
    memoryExtraction?: MemoryExtractionRuntime
    privacyMasking?: PrivacyMaskingRuntime
  }
}

export type ResolvedModelTransitionRuntime = Omit<
  ResolvedModelRuntime,
  "reasoningEffort"
>

export type ResolvedManagedModelRuntime = {
  revision: number
  model: ManagedPricedModel
  channel: {
    id: string
    name: string | null
    provider: z.infer<typeof modelServiceProviderSchema>
    providerProject: string | null
    providerLocation: string | null
    baseUrl: string
    protocolMode: ModelProviderProtocolMode
    apiKey?: string
  }
}

export interface ManagedModelRuntimeSettingsReader {
  resolveManagedModel(
    modelId: string,
    expectedKind?: ManagedModelKind
  ): Promise<ResolvedManagedModelRuntime>
}

export interface TaskTitleModelSettingsReader {
  resolveTaskTitleModel(conversationId?: string): Promise<ResolvedTaskTitleModelRuntime | null>
}

export type ResolvedTaskTitleModelRuntime = ResolvedManagedModelRuntime & { trustedLocal?: true }

export interface ManagedModelReferenceReader {
  getReferencedModelIds(): Promise<ReadonlySet<string>>
}

export type ModelSelectionSource = "requested" | "persisted"

export interface ModelRuntimeSettingsReader {
  resolveRuntime(
    userId: string,
    conversationId?: string,
    alternativeHarness?: AiHarnessKind,
  ): Promise<ResolvedModelRuntime>
  resolveRuntimeForSelection(
    model: string,
    reasoningEffort: ReasoningEffort,
    source?: ModelSelectionSource,
    alternativeHarness?: AiHarnessKind,
  ): Promise<ResolvedModelRuntime>
  resolveModelTransitionRuntime(
    model: string
  ): Promise<ResolvedModelTransitionRuntime>
}

export class ModelProviderSettingsService
  implements
    ModelRuntimeSettingsReader,
    ManagedModelRuntimeSettingsReader,
    TaskTitleModelSettingsReader
{
  private readonly referenceReaders: ManagedModelReferenceReader[] = []

  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: AppConfig,
    private readonly modelMetadataClient: ModelProviderMetadataClient =
      defaultModelProviderMetadataClient,
    private readonly probeClient: ModelProviderProbeClient = createModelProviderProbeClient(),
  ) {}

  registerReferenceReader(reader: ManagedModelReferenceReader): void {
    this.referenceReaders.push(reader)
  }

  async getAdminSettings(): Promise<ModelProviderSettings> {
    const stored = await this.readStoredSettings()
    return projectAdminSettings(stored)
  }

  async discover(rawInput: ModelProviderProbeInput): Promise<DiscoverModelProviderResult> {
    this.assertProbeManagementEnabled()
    const input = modelProviderProbeInputSchema.parse(rawInput)
    const result = await this.probeClient.discover(await this.resolveProbeCredentials(input))
    if (result.status !== "supported") return result
    const missing = result.models.filter((model) => model.context_window === null)
    const catalogContextWindows = await this.readCatalogContextWindows(input.provider, missing)
    if (catalogContextWindows.size === 0) return result
    return {
      ...result,
      models: result.models.map((model) =>
        model.context_window === null
          ? {
              ...model,
              context_window: catalogContextWindows.get(model.id) ?? null,
            }
          : model
      ),
    }
  }

  async testConnection(rawInput: TestModelProviderConnectionInput): Promise<TestModelProviderConnectionResult> {
    this.assertProbeManagementEnabled()
    const input = testModelProviderConnectionInputSchema.parse(rawInput)
    const channel = await this.resolveProbeCredentials(input)
    return this.probeClient.testConnection({ ...channel, model_id: input.model_id, kind: input.kind })
  }

  async testInitialSetupModel(
    settings: Record<string, unknown>,
    expectedRevision: number,
    harness: AiHarnessKind,
  ): Promise<void> {
    // A locked deployment may already have a configured default. Accept no
    // endpoint, credentials or test-model override from the setup request.
    const stored = readStoredSettings(settings, this.config.credentialMasterKey, this.config.credentialKeyId)
    if (!stored?.defaultModel) {
      throw new AppError(this.config.adminModelManagementEnabled ? "MODEL_PROVIDER_NOT_CONFIGURED" : "MODEL_MANAGEMENT_DISABLED")
    }
    if (stored.revision !== expectedRevision) throw new AppError("CONFLICT")
    const runtime = findManagedRuntime(stored, stored.defaultModel, "chat")
    if (!runtime?.model.enabled || runtime.model.kind !== "chat" ||
        !alternativeHarnessReasoningProfile(runtime.model, harness)) {
      throw new AppError("MODEL_SELECTION_INVALID")
    }
    const { channel, model } = runtime
    if (!channel.apiKey) throw new AppError("MODEL_PROVIDER_CREDENTIAL_REQUIRED")
    const result = await this.probeClient.testConnection({
      provider: channel.provider,
      provider_project: channel.providerProject,
      provider_location: channel.providerLocation,
      protocol_mode: channel.protocolMode,
      discovery_protocol: modelProviderPresets[channel.provider].discovery_protocol,
      api_key: channel.apiKey,
      base_url: channel.baseUrl,
      model_id: model.id,
      kind: model.kind,
    })
    if (result.status !== "success" || result.model_id !== model.id) {
      throw new AppError("MODEL_PROVIDER_CONNECTION_FAILED")
    }
  }

  async detectProtocol(rawInput: DetectModelProviderProtocolInput, signal?: AbortSignal): Promise<DetectModelProviderProtocolResult> {
    this.assertProbeManagementEnabled()
    const input = detectModelProviderProtocolInputSchema.parse(rawInput)
    const channel = await this.resolveProbeCredentials(input)
    return this.probeClient.detectProtocol({ ...channel, ...(input.model_id ? { model_id: input.model_id } : {}) }, signal)
  }

  private assertProbeManagementEnabled(): void {
    if (!this.config.adminModelManagementEnabled) throw new AppError("MODEL_MANAGEMENT_DISABLED")
  }

  private async resolveProbeCredentials(input: z.infer<typeof modelProviderProbeInputSchema>): Promise<ResolvedProviderProbe> {
    let apiKey = input.api_key
    if (!apiKey && input.channel_id) {
      // Use the read-only decoder: discovery must not migrate or persist settings.
      const stored = await this.readStoredSettingsForMetadata()
      const channel = stored?.providers.find((provider) => provider.id === input.channel_id)
      if (channel && matchesProviderCredentialTarget(channel, input)) {
        apiKey = channel.apiKey ?? undefined
      }
    }
    if (!apiKey) throw new AppError("MODEL_PROVIDER_CREDENTIAL_REQUIRED")
    return {
      provider: input.provider,
      base_url: input.base_url,
      protocol_mode: input.protocol_mode,
      provider_project: input.provider_project,
      provider_location: input.provider_location,
      discovery_protocol: input.discovery_protocol,
      api_key: apiKey,
    }
  }

  async update(
    actorId: string,
    rawInput: UpdateModelProviderSettings,
    context: AuditContext
  ): Promise<ModelProviderSettings> {
    const input = updateModelProviderSettingsSchema.parse(rawInput)
    const currentForMetadata = await this.readStoredSettingsForMetadata()
    const enrichedProviders = await this.enrichProvidersWithCapabilities(
      input.providers,
      currentForMetadata
    )
    const stored = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended('linksense-system-settings', 0))
      `
      const row = await tx.systemSetting.findUnique({
        where: { id: SYSTEM_SETTINGS_ID },
        select: { settingsJson: true },
      })
      const currentRaw = asObject(row?.settingsJson)
      const current = readStoredSettings(
        currentRaw,
        this.config.credentialMasterKey,
        this.config.credentialKeyId
      )
      const currentRevision = current?.revision ?? 0
      if (currentRevision !== input.expected_revision) {
        throw new AppError("CONFLICT")
      }
      const replacedApiKeyCount = input.providers.filter(
        (provider) => provider.api_key !== undefined
      ).length
      const nextTitleModel =
        input.title_model !== undefined
          ? input.title_model
          : current?.titleModel ?? input.default_model

      const nextMemoryExtractionModel =
        input.memory_extraction_model !== undefined
          ? input.memory_extraction_model
          : current?.memoryExtractionModel ?? null
      if (
        nextMemoryExtractionModel !== null &&
        !input.providers.some((provider) =>
          provider.models.some(
            (model) => model.kind === "chat" && model.id === nextMemoryExtractionModel
          )
        )
      ) {
        throw new AppError("MODEL_IN_USE_BY_SYSTEM_SETTING")
      }
      const next = storedModelProviderSettingsSchema.parse({
        version: 9,
        memoryExtractionModel: nextMemoryExtractionModel,
        revision: currentRevision + 1,
        providers: enrichedProviders.map((provider) => {
          const currentProvider = current?.providers.find(
            (candidate) => candidate.id === provider.id
          )
          assertSafeStoredCredentialReuse(currentProvider, provider)
          const apiKey = provider.api_key ?? currentProvider?.apiKey
          if (
            !apiKey &&
            provider.models.some(
              (model) =>
                (model.kind === "chat" && model.enabled) ||
                model.id === nextTitleModel ||
                model.id === nextMemoryExtractionModel
            )
          ) {
            throw new AppError("VALIDATION_ERROR")
          }
          return {
            id: provider.id,
            name: provider.name ?? currentProvider?.name ?? null,
            provider: provider.provider,
            providerProject: provider.provider_project,
            providerLocation: provider.provider_location,
            baseUrl: provider.base_url,
            protocolMode:
              provider.protocol_mode ??
              currentProvider?.protocolMode ??
              "native_responses",
            apiKey: apiKey ?? null,
            testModelId: provider.test_model_id === undefined
              ? currentProvider?.testModelId
              : provider.test_model_id,
            models: provider.models,
          }
        }),
        defaultModel: input.default_model,
        titleModel: nextTitleModel,
      })
      assertValidStoredSettings(next)
      const encrypted = encryptJson(
        next,
        this.config.credentialMasterKey,
        this.config.credentialKeyId,
        ENCRYPTION_CONTEXT
      )
      const settingsJson = {
        ...currentRaw,
        [ENCRYPTED_SETTINGS_KEY]: encrypted,
        [ENCRYPTION_KEY_ID_KEY]: this.config.credentialKeyId,
      }
      await tx.systemSetting.upsert({
        where: { id: SYSTEM_SETTINGS_ID },
        create: {
          id: SYSTEM_SETTINGS_ID,
          settingsJson,
          updatedBy: actorId,
        },
        update: { settingsJson, updatedBy: actorId },
      })
      await tx.auditLog.create({
        data: {
          actorId,
          action: "model_provider_settings_updated",
          targetType: "model_provider",
          targetId: "link-sense",
          result: "success",
          metadataJson: {
            revision: next.revision,
            default_model: next.defaultModel,
            title_model: next.titleModel,
            memory_extraction_model: next.memoryExtractionModel,
            provider_count: next.providers.length,
            model_count: allModels(next).length,
            enabled_model_count: allModels(next).filter(
              (model) => model.enabled
            ).length,
            api_key_replaced: replacedApiKeyCount > 0,
            api_key_replaced_count: replacedApiKeyCount,
          },
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
        },
      })
      return next
    })
    return projectAdminSettings(stored)
  }

  async updateModelAvailability(
    actorId: string,
    rawInput: UpdateModelAvailability,
    context: AuditContext
  ): Promise<ModelProviderSettings> {
    const input = updateModelAvailabilitySchema.parse(rawInput)
    const stored = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended('linksense-system-settings', 0))
      `
      const row = await tx.systemSetting.findUnique({
        where: { id: SYSTEM_SETTINGS_ID },
        select: { settingsJson: true },
      })
      const currentRaw = asObject(row?.settingsJson)
      const current = readStoredSettings(
        currentRaw,
        this.config.credentialMasterKey,
        this.config.credentialKeyId
      )
      if (!current) throw new AppError("MODEL_PROVIDER_NOT_CONFIGURED")
      if (current.revision !== input.expected_revision) {
        throw new AppError("CONFLICT")
      }

      const currentModel = allModels(current).find(
        (model) => model.id === input.model_id
      )
      if (!currentModel) throw new AppError("MODEL_SELECTION_INVALID")
      if (currentModel.kind !== "chat") {
        throw new AppError("MODEL_SELECTION_INVALID")
      }
      if (currentModel.enabled === input.enabled) return current
      if (
        !input.enabled &&
        conversationModels(current).filter((model) => model.enabled).length ===
          1
      ) {
        throw new AppError("LAST_ENABLED_MODEL_REQUIRED")
      }
      const providers = current.providers.map((provider) => ({
        ...provider,
        models: provider.models.map((model) =>
          model.id === input.model_id
            ? { ...model, enabled: input.enabled }
            : model
        ),
      }))
      const enabledChatModels = providers
        .flatMap((provider) => provider.models)
        .filter(
          (model): model is ManagedConversationModel =>
            model.kind === "chat" && model.enabled
        )
      const next = storedModelProviderSettingsSchema.parse({
        ...current,
        revision: current.revision + 1,
        providers,
        defaultModel:
          current.defaultModel === input.model_id && !input.enabled
            ? (enabledChatModels[0]?.id ?? null)
            : current.defaultModel,
        titleModel: current.titleModel,
      })
      assertValidStoredSettings(next)

      const encrypted = encryptJson(
        next,
        this.config.credentialMasterKey,
        this.config.credentialKeyId,
        ENCRYPTION_CONTEXT
      )
      const settingsJson = {
        ...currentRaw,
        [ENCRYPTED_SETTINGS_KEY]: encrypted,
        [ENCRYPTION_KEY_ID_KEY]: this.config.credentialKeyId,
      }
      await tx.systemSetting.upsert({
        where: { id: SYSTEM_SETTINGS_ID },
        create: {
          id: SYSTEM_SETTINGS_ID,
          settingsJson,
          updatedBy: actorId,
        },
        update: { settingsJson, updatedBy: actorId },
      })
      await tx.auditLog.create({
        data: {
          actorId,
          action: "model_provider_model_availability_updated",
          targetType: "model_provider",
          targetId: "link-sense",
          result: "success",
          metadataJson: {
            revision: next.revision,
            provider_count: next.providers.length,
            model_count: allModels(next).length,
            enabled_model_count: allModels(next).filter(
              (model) => model.enabled
            ).length,
            model_enabled: input.enabled,
            api_key_replaced: false,
            api_key_replaced_count: 0,
          },
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
        },
      })
      return next
    })
    return projectAdminSettings(stored)
  }

  async deleteModel(
    actorId: string,
    rawInput: DeleteModelProviderModel,
    context: AuditContext
  ): Promise<ModelProviderSettings> {
    const input = deleteModelProviderModelSchema.parse(rawInput)
    const stored = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended('linksense-system-settings', 0))
      `
      const row = await tx.systemSetting.findUnique({
        where: { id: SYSTEM_SETTINGS_ID },
        select: { settingsJson: true },
      })
      const currentRaw = asObject(row?.settingsJson)
      const current = readStoredSettings(
        currentRaw,
        this.config.credentialMasterKey,
        this.config.credentialKeyId
      )
      if (!current) throw new AppError("MODEL_PROVIDER_NOT_CONFIGURED")
      if (current.revision !== input.expected_revision) {
        throw new AppError("CONFLICT")
      }

      const provider = current.providers.find((candidate) =>
        candidate.models.some((model) => model.id === input.model_id)
      )
      const model = provider?.models.find(
        (candidate) => candidate.id === input.model_id
      )
      if (!provider || !model) throw new AppError("MODEL_SELECTION_INVALID")
      if (provider.models.length === 1) {
        throw new AppError("VALIDATION_ERROR")
      }
      if (
        model.kind === "chat" &&
        model.enabled &&
        conversationModels(current).filter((candidate) => candidate.enabled)
          .length === 1
      ) {
        throw new AppError("LAST_ENABLED_MODEL_REQUIRED")
      }
      if (
        current.titleModel === input.model_id ||
        current.memoryExtractionModel === input.model_id ||
        (await this.isModelReferenced(input.model_id))
      ) {
        throw new AppError("MODEL_IN_USE_BY_SYSTEM_SETTING")
      }

      const providers = current.providers.map((candidate) =>
        candidate.id === provider.id
          ? {
              ...candidate,
              models: candidate.models.filter(
                (candidateModel) => candidateModel.id !== input.model_id
              ),
            }
          : candidate
      )
      const enabledChatModels = providers
        .flatMap((candidate) => candidate.models)
        .filter(
          (candidate): candidate is ManagedConversationModel =>
            candidate.kind === "chat" && candidate.enabled
        )
      const next = storedModelProviderSettingsSchema.parse({
        ...current,
        revision: current.revision + 1,
        providers,
        defaultModel:
          current.defaultModel === input.model_id
            ? (enabledChatModels[0]?.id ?? null)
            : current.defaultModel,
        titleModel: current.titleModel,
      })
      assertValidStoredSettings(next)

      const encrypted = encryptJson(
        next,
        this.config.credentialMasterKey,
        this.config.credentialKeyId,
        ENCRYPTION_CONTEXT
      )
      const settingsJson = {
        ...currentRaw,
        [ENCRYPTED_SETTINGS_KEY]: encrypted,
        [ENCRYPTION_KEY_ID_KEY]: this.config.credentialKeyId,
      }
      await tx.systemSetting.upsert({
        where: { id: SYSTEM_SETTINGS_ID },
        create: {
          id: SYSTEM_SETTINGS_ID,
          settingsJson,
          updatedBy: actorId,
        },
        update: { settingsJson, updatedBy: actorId },
      })
      await tx.auditLog.create({
        data: {
          actorId,
          action: "model_provider_model_deleted",
          targetType: "model_provider_model",
          targetId: input.model_id,
          result: "success",
          metadataJson: {
            revision: next.revision,
            provider_id: provider.id,
            provider_count: next.providers.length,
            model_count: allModels(next).length,
            enabled_model_count: allModels(next).filter(
              (candidate) => candidate.enabled
            ).length,
            default_model: next.defaultModel,
            api_key_replaced: false,
            api_key_replaced_count: 0,
          },
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
        },
      })
      return next
    })
    return projectAdminSettings(stored)
  }

  async deleteProvider(
    actorId: string,
    rawInput: DeleteModelProvider,
    context: AuditContext
  ): Promise<ModelProviderSettings> {
    const input = deleteModelProviderSchema.parse(rawInput)
    const stored = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended('linksense-system-settings', 0))
      `
      const row = await tx.systemSetting.findUnique({
        where: { id: SYSTEM_SETTINGS_ID },
        select: { settingsJson: true },
      })
      const currentRaw = asObject(row?.settingsJson)
      const current = readStoredSettings(
        currentRaw,
        this.config.credentialMasterKey,
        this.config.credentialKeyId
      )
      if (!current) throw new AppError("MODEL_PROVIDER_NOT_CONFIGURED")
      if (current.revision !== input.expected_revision) {
        throw new AppError("CONFLICT")
      }

      const provider = current.providers.find(
        (candidate) => candidate.id === input.provider_id
      )
      if (!provider) throw new AppError("MODEL_SELECTION_INVALID")
      if (current.providers.length === 1) {
        throw new AppError("VALIDATION_ERROR")
      }

      const providers = current.providers.filter(
        (candidate) => candidate.id !== provider.id
      )
      const remainingModels = providers.flatMap((candidate) => candidate.models)
      const enabledChatModels = remainingModels.filter(
        (model): model is ManagedConversationModel =>
          model.kind === "chat" && model.enabled
      )
      if (
        (remainingModels.length > 0 &&
          !remainingModels.some((model) => model.enabled)) ||
        (provider.models.some(
          (model) => model.kind === "chat" && model.enabled
        ) &&
          enabledChatModels.length === 0)
      ) {
        throw new AppError("LAST_ENABLED_MODEL_REQUIRED")
      }
      if (
        provider.models.some(
          (model) => model.id === current.titleModel || model.id === current.memoryExtractionModel
        ) ||
        (await this.isAnyModelReferenced(
          provider.models.map((model) => model.id)
        ))
      ) {
        throw new AppError("MODEL_IN_USE_BY_SYSTEM_SETTING")
      }

      const next = storedModelProviderSettingsSchema.parse({
        ...current,
        revision: current.revision + 1,
        providers,
        defaultModel: provider.models.some(
          (model) => model.id === current.defaultModel
        )
          ? (enabledChatModels[0]?.id ?? null)
          : current.defaultModel,
        titleModel: current.titleModel,
      })
      assertValidStoredSettings(next)

      const encrypted = encryptJson(
        next,
        this.config.credentialMasterKey,
        this.config.credentialKeyId,
        ENCRYPTION_CONTEXT
      )
      const settingsJson = {
        ...currentRaw,
        [ENCRYPTED_SETTINGS_KEY]: encrypted,
        [ENCRYPTION_KEY_ID_KEY]: this.config.credentialKeyId,
      }
      await tx.systemSetting.upsert({
        where: { id: SYSTEM_SETTINGS_ID },
        create: {
          id: SYSTEM_SETTINGS_ID,
          settingsJson,
          updatedBy: actorId,
        },
        update: { settingsJson, updatedBy: actorId },
      })
      await tx.auditLog.create({
        data: {
          actorId,
          action: "model_provider_deleted",
          targetType: "model_provider",
          targetId: provider.id,
          result: "success",
          metadataJson: {
            revision: next.revision,
            deleted_model_count: provider.models.length,
            provider_count: next.providers.length,
            model_count: allModels(next).length,
            enabled_model_count: allModels(next).filter(
              (model) => model.enabled
            ).length,
            default_model: next.defaultModel,
            api_key_replaced: false,
            api_key_replaced_count: 0,
          },
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
        },
      })
      return next
    })
    return projectAdminSettings(stored)
  }

  async getPreference(
    userId: string,
    conversationId?: string
  ): Promise<ModelPreference> {
    const [stored, source] = await Promise.all([
      this.readStoredSettings(),
      this.readPreferenceSource(userId, conversationId),
    ])
    if (!source.user) throw new AppError("AUTH_REQUIRED")
    if (conversationId && !source.conversation) {
      throw new AppError("CONVERSATION_NOT_FOUND")
    }
    if (!stored || stored.defaultModel === null) return unconfiguredPreference()
    const effective = await this.withCatalogCapabilities(stored)
    const selection = resolveSelection(
      effective,
      source.conversation?.preferredModel ??
        source.latestTurn?.model ??
        source.user.preferredModel,
      source.user.preferredReasoningEffort
    )
    return {
      configured: true,
      models: conversationModels(effective)
        .filter((model) => model.enabled)
        .map(projectSelectableModel),
      default_model: stored.defaultModel,
      selected_model: selection.model,
      selected_reasoning_effort: selection.reasoningEffort,
    }
  }

  async updatePreference(
    userId: string,
    rawInput: UpdateModelPreference,
    context: AuditContext,
    conversationId?: string
  ): Promise<ModelPreference> {
    const input = updateModelPreferenceSchema.parse(rawInput)
    const settings = await this.readStoredSettings()
    const effective = settings ? await this.withCatalogCapabilities(settings) : null
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended('linksense-system-settings', 0))
      `
      await lockExecutionPrincipal(tx, userId)
      if (conversationId) {
        await tx.$queryRaw`
          SELECT id
          FROM conversations
          WHERE id = ${conversationId}::uuid AND owner_id = ${userId}::uuid
          FOR UPDATE
        `
      }
      const [row, user, conversation] = await Promise.all([
        tx.systemSetting.findUnique({
          where: { id: SYSTEM_SETTINGS_ID },
          select: { settingsJson: true },
        }),
        tx.user.findFirst({
          where: { id: userId, status: "active" },
          select: { id: true },
        }),
        conversationId
          ? tx.conversation.findFirst({
              where: { id: conversationId, ownerId: userId },
              select: { id: true },
            })
          : Promise.resolve(null),
      ])
      if (!user) await assertExecutionPrincipalActive(tx, userId)
      if (conversationId && !conversation) {
        throw new AppError("CONVERSATION_NOT_FOUND")
      }
      const storedRaw = readStoredSettings(
        asObject(row?.settingsJson),
        this.config.credentialMasterKey,
        this.config.credentialKeyId
      )
      if (!storedRaw) throw new AppError("MODEL_PROVIDER_NOT_CONFIGURED")
      if (!effective || effective.revision !== storedRaw.revision) {
        throw new AppError("CONFLICT")
      }
      const stored = effective
      resolveSelectedReasoningEffort(
        stored,
        input.selected_model,
        input.selected_reasoning_effort
      )
      const preferences = { preferredModel: input.selected_model, preferredReasoningEffort: input.selected_reasoning_effort }
      if (user) await tx.user.update({ where: { id: userId }, data: preferences })
      else await tx.applicationExternalSession.update({ where: { runtimePrincipalId: userId }, data: preferences })
      if (conversationId) {
        await tx.conversation.update({
          where: { id: conversationId },
          data: { preferredModel: input.selected_model },
        })
      }
      await tx.auditLog.create({
        data: {
          actorId: userId,
          action: conversationId
            ? "conversation_model_preference_updated"
            : "model_preference_updated",
          targetType: conversationId ? "conversation" : "user",
          targetId: conversationId ?? userId,
          result: "success",
          metadataJson: {
            model: input.selected_model,
            reasoning_effort: input.selected_reasoning_effort,
            ...(conversationId ? { conversation_id: conversationId } : {}),
          },
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
        },
      })
      return {
        configured: true,
        models: conversationModels(stored)
          .filter((model) => model.enabled)
          .map(projectSelectableModel),
        default_model: stored.defaultModel,
        selected_model: input.selected_model,
        selected_reasoning_effort: input.selected_reasoning_effort,
      }
    })
  }

  async resolveRuntime(
    userId: string,
    conversationId?: string,
    alternativeHarness?: AiHarnessKind,
  ): Promise<ResolvedModelRuntime> {
    const [stored, source] = await Promise.all([
      this.readStoredSettings("runtime"),
      this.readPreferenceSource(userId, conversationId),
    ])
    if (!source.user) throw new AppError("USER_DISABLED")
    if (conversationId && !source.conversation) {
      throw new AppError("CONVERSATION_NOT_FOUND")
    }
    if (!stored || stored.defaultModel === null) {
      throw new AppError("MODEL_PROVIDER_NOT_CONFIGURED")
    }
    const effective = await this.withCatalogCapabilities(stored)
    const selection = resolveSelection(
      effective,
      source.conversation?.preferredModel ??
        source.latestTurn?.model ??
        source.user.preferredModel,
      source.user.preferredReasoningEffort,
      alternativeHarness,
    )
    return projectRuntime(effective, selection.model, selection.reasoningEffort)
  }

  async resolveRuntimeForSelection(
    model: string,
    reasoningEffort: ReasoningEffort,
    source: ModelSelectionSource = "requested",
    alternativeHarness?: AiHarnessKind,
  ): Promise<ResolvedModelRuntime> {
    const stored = await this.readStoredSettings("runtime")
    if (!stored) throw new AppError("MODEL_PROVIDER_NOT_CONFIGURED")
    const effective = await this.withCatalogCapabilities(stored)
    const effort = resolveSelectedReasoningEffort(effective, model, reasoningEffort, source, alternativeHarness)
    return projectRuntime(effective, model, effort)
  }

  async resolveModelTransitionRuntime(
    model: string
  ): Promise<ResolvedModelTransitionRuntime> {
    const stored = await this.readStoredSettings("runtime")
    if (!stored) throw new AppError("MODEL_PROVIDER_NOT_CONFIGURED")
    return projectModelTransitionRuntime(
      await this.withCatalogCapabilities(stored),
      model
    )
  }

  async resolveManagedModel(
    modelId: string,
    expectedKind?: ManagedModelKind
  ): Promise<ResolvedManagedModelRuntime> {
    const stored = await this.readStoredSettings("runtime")
    if (!stored) throw new AppError("MODEL_PROVIDER_NOT_CONFIGURED")
    const runtime = findManagedRuntime(
      await this.withCatalogCapabilities(stored),
      modelId,
      expectedKind
    )
    if (!runtime) throw new AppError("MODEL_SELECTION_INVALID")
    return runtime
  }

  async resolveManagedModels(
    modelIds: readonly string[],
    expectedKind: ManagedModelKind,
  ): Promise<ResolvedManagedModelRuntime[]> {
    const stored = await this.readStoredSettings("runtime")
    if (!stored) return []
    return modelIds.flatMap((id) => {
      const runtime = findManagedRuntime(stored, id, expectedKind)
      return runtime ? [runtime] : []
    })
  }

  async resolveDesktopLocalModelGrant(modelId: string): Promise<{
    revision: number
    protocolMode: ModelProviderProtocolMode
  }> {
    const stored = await this.readStoredSettings()
    if (!stored) throw new AppError("MODEL_PROVIDER_NOT_CONFIGURED")
    const resolved = findManagedRuntime(stored, modelId, "chat")
    if (!resolved?.model.enabled || !resolved.channel.apiKey) {
      throw new AppError("MODEL_SELECTION_INVALID")
    }
    return {
      revision: stored.revision,
      protocolMode: resolved.channel.protocolMode,
    }
  }

  async resolveDesktopProxyProvider(input: {
    model: string
    revision: number
    protocolMode: ModelProviderProtocolMode
    purpose: DesktopModelPurpose
  }): Promise<{
    baseUrl: string
    apiKey: string
    supportsImageInput: boolean
    provider: ModelServiceProvider
    pricing: ModelTokenPricing
  }> {
    const stored = await this.readStoredSettings()
    if (!stored || stored.revision !== input.revision) {
      throw new AppError("MODEL_SELECTION_INVALID")
    }
    const resolved = findManagedRuntime(stored, input.model, "chat")
    if (!resolved) throw new AppError("MODEL_SELECTION_INVALID")
    const { channel, model } = resolved
    if (
      !channel.apiKey ||
      channel.protocolMode !== input.protocolMode ||
      (input.purpose === "primary" && !model.enabled) ||
      (input.purpose === "memory_extraction" &&
        stored.memoryExtractionModel !== null &&
        stored.memoryExtractionModel !== input.model)
    ) {
      throw new AppError("MODEL_SELECTION_INVALID")
    }
    if (model.kind !== "chat") throw new AppError("MODEL_SELECTION_INVALID")
    return {
      baseUrl: channel.baseUrl,
      apiKey: channel.apiKey,
      supportsImageInput: model.supports_image_input === true,
      provider: channel.provider,
      pricing: {
        input_price_per_million: model.input_price_per_million,
        cached_input_price_per_million: model.cached_input_price_per_million,
        output_price_per_million: model.output_price_per_million,
      },
    }
  }

  async resolveTaskTitleModel(): Promise<ResolvedManagedModelRuntime | null> {
    const stored = await this.readStoredSettings("runtime")
    if (!stored?.titleModel) return null
    const runtime = findManagedRuntime(
      await this.withCatalogCapabilities(stored),
      stored.titleModel,
      "chat"
    )
    if (!runtime) throw new AppError("MODEL_SELECTION_INVALID")
    return runtime
  }

  private async readStoredSettingsForMetadata(): Promise<StoredModelProviderSettings | null> {
    const row = await this.prisma.systemSetting.findUnique({
      where: { id: SYSTEM_SETTINGS_ID },
      select: { settingsJson: true },
    })
    return readStoredSettings(
      asObject(row?.settingsJson),
      this.config.credentialMasterKey,
      this.config.credentialKeyId
    )
  }

  private async enrichProvidersWithCapabilities(
    providers: ParsedManagedModelProviderUpdate[],
    current: StoredModelProviderSettings | null
  ): Promise<ParsedManagedModelProviderUpdate[]> {
    for (const provider of providers) {
      assertSafeStoredCredentialReuse(current?.providers.find((candidate) => candidate.id === provider.id), provider)
    }
    return await Promise.all(
      providers.map(async (provider) => {
        const currentProvider = current?.providers.find(
          (candidate) => candidate.id === provider.id
        )
        const apiKey = provider.api_key ?? currentProvider?.apiKey ?? null
        const needsContextWindow = provider.models.some(
          (model) => model.kind === "chat" && model.context_window === null
        )
        const probedContextWindows =
          apiKey && needsContextWindow
            ? await this.modelMetadataClient
                .readContextWindows({
                  baseUrl: provider.base_url,
                  apiKey,
                })
                .catch(() => new Map<string, number>())
            : new Map<string, number>()
        const catalogContextWindows = await this.readCatalogContextWindows(
          provider.provider,
          provider.models.filter(
            (model) =>
              model.kind === "chat" &&
              model.context_window === null &&
              !probedContextWindows.has(model.id)
          )
        )
        const catalogReasoningProfiles =
          await this.readCatalogReasoningProfiles(
            provider.provider,
            provider.models.filter(
              (model) =>
                model.kind === "chat" && usesGenericReasoningProfile(model)
            )
          )
        return {
          ...provider,
          models: provider.models.map((model) => {
            if (model.kind !== "chat") return model
            const currentModel = currentProvider?.models.find(
              (candidate): candidate is ManagedConversationModel =>
                candidate.kind === "chat" && candidate.id === model.id
            )
            const contextWindow =
              model.context_window === null
                ? probedContextWindows.get(model.id) ??
                  currentModel?.context_window ??
                  catalogContextWindows.get(model.id) ??
                  null
                : model.context_window
            const profile = usesGenericReasoningProfile(model)
              ? catalogReasoningProfiles.get(model.id)
              : undefined
            return {
              ...model,
              context_window: contextWindow,
              ...(profile
                ? {
                    supported_reasoning_efforts: [
                      ...profile.supported_reasoning_efforts,
                    ],
                    default_reasoning_effort:
                      profile.default_reasoning_effort,
                  }
                : {}),
            }
          }),
        }
      })
    )
  }

  private async readCatalogOutputLimits(
    provider: ModelServiceProvider,
    models: readonly { id: string; display_name: string }[]
  ): Promise<ReadonlyMap<string, number>> {
    if (!models.length || !this.modelMetadataClient.readCatalogOutputLimits) return new Map()
    try {
      return await this.modelMetadataClient.readCatalogOutputLimits({
        provider, models: models.map(({ id, display_name }) => ({ id, display_name })),
      })
    } catch {
      return new Map()
    }
  }

  private async readCatalogContextWindows(
    provider: ModelServiceProvider,
    models: readonly { id: string; display_name: string }[]
  ): Promise<ReadonlyMap<string, number>> {
    const read = this.modelMetadataClient.readCatalogContextWindows
    if (!read || models.length === 0) return new Map()
    try {
      return await read({
        provider,
        models: models.map(({ id, display_name }) => ({ id, display_name })),
      })
    } catch {
      return new Map()
    }
  }

  private async readCatalogReasoningProfiles(
    provider: ModelServiceProvider,
    models: readonly { id: string; display_name: string }[]
  ): Promise<ReadonlyMap<string, ModelReasoningProfile>> {
    const read = this.modelMetadataClient.readCatalogReasoningProfiles
    if (!read || models.length === 0) return new Map()
    try {
      return await read({
        provider,
        models: models.map(({ id, display_name }) => ({ id, display_name })),
      })
    } catch {
      return new Map()
    }
  }

  /**
   * Settings saved before catalog discovery keep a null window or the generic
   * reasoning profile, which makes Codex fall back to its own defaults and
   * compact long-context models early. Fill them in memory for runtime
   * resolution without rewriting admin settings.
   */
  private async withCatalogCapabilities(
    stored: StoredModelProviderSettings
  ): Promise<StoredModelProviderSettings> {
    const canReadContext = Boolean(
      this.modelMetadataClient.readCatalogContextWindows
    )
    const canReadReasoning = Boolean(
      this.modelMetadataClient.readCatalogReasoningProfiles
    )
    const canReadOutput = Boolean(this.modelMetadataClient.readCatalogOutputLimits)
    if (!canReadContext && !canReadReasoning && !canReadOutput) return stored
    let filled = false
    const providers = await Promise.all(
      stored.providers.map(async (provider) => {
        const chatModels = provider.models.filter(
          (model): model is ManagedConversationModel => model.kind === "chat"
        )
        const missingContext = canReadContext
          ? chatModels.filter((model) => model.context_window === null)
          : []
        const genericProfiles = canReadReasoning
          ? chatModels.filter((model) => usesGenericReasoningProfile(model))
          : []
        if (!canReadOutput && missingContext.length === 0 && genericProfiles.length === 0) {
          return provider
        }
        const [limits, windows, profiles] = await Promise.all([
          this.readCatalogOutputLimits(provider.provider, chatModels),
          this.readCatalogContextWindows(provider.provider, missingContext),
          this.readCatalogReasoningProfiles(
            provider.provider,
            genericProfiles
          ),
        ])
        if (windows.size === 0 && profiles.size === 0 && limits.size === 0) return provider
        filled = true
        return {
          ...provider,
          models: provider.models.map((model) => {
            if (model.kind !== "chat") return model
            const profile = profiles.get(model.id)
            const limit = limits.get(model.id)
            return {
              ...model,
              ...(limit ? { max_output_tokens: Math.min(limit, model.max_output_tokens ?? limit) } : {}),
              ...(model.context_window === null && windows.has(model.id)
                ? { context_window: windows.get(model.id) ?? null }
                : {}),
              ...(profile && usesGenericReasoningProfile(model)
                ? {
                    supported_reasoning_efforts: [
                      ...profile.supported_reasoning_efforts,
                    ],
                    default_reasoning_effort:
                      profile.default_reasoning_effort,
                  }
                : {}),
            }
          }),
        }
      })
    )
    return filled ? { ...stored, providers } : stored
  }

  private async readStoredSettings(purpose: "settings" | "runtime" = "settings"): Promise<StoredModelProviderSettings | null> {
    const row = await this.prisma.systemSetting.findUnique({
      where: { id: SYSTEM_SETTINGS_ID },
      select: { settingsJson: true, updatedBy: true },
    })
    const settingsJson = asObject(row?.settingsJson)
    if (purpose === "runtime" && settingsJson.initial_setup_required === true) {
      throw new AppError("MODEL_PROVIDER_NOT_CONFIGURED")
    }
    const stored = readStoredSettings(
      settingsJson,
      this.config.credentialMasterKey,
      this.config.credentialKeyId
    )
    const migration = mergeLegacyModelDefinitions(
      stored,
      settingsJson,
      this.config.credentialMasterKey,
      this.config.credentialKeyId
    )
    if (migration.changed) {
      await this.persistMigratedSettings(row?.updatedBy ?? null)
    }
    return migration.settings
  }

  private async persistMigratedSettings(
    updatedBy: string | null
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended('linksense-system-settings', 0))
      `
      const row = await tx.systemSetting.findUnique({
        where: { id: SYSTEM_SETTINGS_ID },
        select: { settingsJson: true, updatedBy: true },
      })
      const settingsJson = asObject(row?.settingsJson)
      const latest = readStoredSettings(
        settingsJson,
        this.config.credentialMasterKey,
        this.config.credentialKeyId
      )
      const migration = mergeLegacyModelDefinitions(
        latest,
        settingsJson,
        this.config.credentialMasterKey,
        this.config.credentialKeyId
      )
      if (!migration.changed || !migration.settings) return
      const encrypted = encryptJson(
        migration.settings,
        this.config.credentialMasterKey,
        this.config.credentialKeyId,
        ENCRYPTION_CONTEXT
      )
      const nextSettingsJson = {
        ...settingsJson,
        [ENCRYPTED_SETTINGS_KEY]: encrypted,
        [ENCRYPTION_KEY_ID_KEY]: this.config.credentialKeyId,
      }
      await tx.systemSetting.upsert({
        where: { id: SYSTEM_SETTINGS_ID },
        create: {
          id: SYSTEM_SETTINGS_ID,
          settingsJson: nextSettingsJson,
          updatedBy,
        },
        update: {
          settingsJson: nextSettingsJson,
          updatedBy: row?.updatedBy ?? updatedBy,
        },
      })
    })
  }

  private async isModelReferenced(modelId: string): Promise<boolean> {
    return this.isAnyModelReferenced([modelId])
  }

  private async isAnyModelReferenced(
    modelIds: readonly string[]
  ): Promise<boolean> {
    const references = await Promise.all(
      this.referenceReaders.map((reader) => reader.getReferencedModelIds())
    )
    return references.some((referencedModelIds) =>
      modelIds.some((modelId) => referencedModelIds.has(modelId))
    )
  }

  private async readPreferenceSource(userId: string, conversationId?: string) {
    const [user, conversation, latestTurn] = await Promise.all([
      this.prisma.user.findFirst({
        where: { id: userId, status: "active" },
        select: {
          preferredModel: true,
          preferredReasoningEffort: true,
        },
      }),
      conversationId
        ? this.prisma.conversation.findFirst({
            where: { id: conversationId, ownerId: userId },
            select: { preferredModel: true },
          })
        : Promise.resolve(null),
      conversationId
        ? this.prisma.conversationTurn.findFirst({
            where: { conversationId, model: { not: null } },
            orderBy: { sequenceNo: "desc" },
            select: { model: true },
          })
        : Promise.resolve(null),
    ])
    const preferences = user ?? await this.prisma.applicationExternalSession.findFirst({ where: {
      runtimePrincipalId: userId, status: "active", absoluteExpiresAt: { gt: new Date() },
    }, select: { preferredModel: true, preferredReasoningEffort: true } });
    return { user: preferences, conversation, latestTurn }
  }
}

// Both the model revision and credentials are covered by this envelope.
export function sameModelSettings(before: Record<string, unknown>, after: Record<string, unknown>): boolean {
  return before[ENCRYPTED_SETTINGS_KEY] === after[ENCRYPTED_SETTINGS_KEY] &&
    before[ENCRYPTION_KEY_ID_KEY] === after[ENCRYPTION_KEY_ID_KEY]
}

function readStoredSettings(
  raw: Record<string, unknown>,
  masterKey: string,
  expectedKeyId: string
): StoredModelProviderSettings | null {
  const encrypted = raw[ENCRYPTED_SETTINGS_KEY]
  const keyId = raw[ENCRYPTION_KEY_ID_KEY]
  if (encrypted === undefined && keyId === undefined) return null
  if (typeof encrypted !== "string" || typeof keyId !== "string") {
    throw new Error("model provider settings envelope is incomplete")
  }
  if (keyId !== expectedKeyId) {
    throw new Error("model provider settings encryption key mismatch")
  }
  const decrypted = decryptJson<unknown>(
    encrypted,
    masterKey,
    expectedKeyId,
    ENCRYPTION_CONTEXT
  )
  const current = storedModelProviderSettingsSchema.safeParse(decrypted)
  const stored = current.success
    ? current.data
    : migrateStoredModelProviderSettings(decrypted)
  assertValidStoredSettings(stored)
  return stored
}

function migrateStoredModelProviderSettings(
  value: unknown
): StoredModelProviderSettings {
  const version8 = storedModelProviderSettingsV8Schema.safeParse(value)
  if (version8.success) {
    return storedModelProviderSettingsSchema.parse({
      ...version8.data,
      version: 9,
    })
  }

  const version7 = storedModelProviderSettingsV7Schema.safeParse(value)
  if (version7.success) {
    return storedModelProviderSettingsSchema.parse({
      ...version7.data,
      version: 9,
      titleModel: version7.data.defaultModel,
    })
  }

  const version6 = storedModelProviderSettingsV6Schema.safeParse(value)
  if (version6.success) {
    return migrateVersion6Settings(version6.data)
  }

  const version5 = storedModelProviderSettingsV5Schema.safeParse(value)
  if (version5.success) {
    return storedModelProviderSettingsSchema.parse({
      version: 9,
      revision: version5.data.revision,
      providers: version5.data.providers.map((provider) => ({
        ...provider,
        provider: "openai_compatible",
        providerProject: null,
        providerLocation: null,
        models: provider.models.map(migrateLegacyChatModel),
      })),
      defaultModel: version5.data.defaultModel,
      titleModel: version5.data.defaultModel,
    })
  }

  const version4 = storedModelProviderSettingsV4Schema.safeParse(value)
  if (version4.success) {
    return storedModelProviderSettingsSchema.parse({
      version: 9,
      revision: version4.data.revision,
      providers: version4.data.providers.map((provider) => ({
        ...provider,
        provider: "openai_compatible",
        providerProject: null,
        providerLocation: null,
        models: provider.models.map(migrateLegacyChatModel),
      })),
      defaultModel: version4.data.defaultModel,
      titleModel: version4.data.defaultModel,
    })
  }

  const version3 = storedModelProviderSettingsV3Schema.safeParse(value)
  if (version3.success) {
    return storedModelProviderSettingsSchema.parse({
      version: 9,
      revision: version3.data.revision,
      providers: version3.data.providers.map((provider) => ({
        ...provider,
        name: null,
        provider: "openai_compatible",
        providerProject: null,
        providerLocation: null,
        models: provider.models.map(migrateLegacyChatModel),
      })),
      defaultModel: version3.data.defaultModel,
      titleModel: version3.data.defaultModel,
    })
  }

  const version2 = storedModelProviderSettingsV2Schema.safeParse(value)
  const legacy = version2.success
    ? version2.data
    : storedModelProviderSettingsV1Schema.parse(value)
  return storedModelProviderSettingsSchema.parse({
    version: 9,
    revision: legacy.revision,
    providers: [
      {
        id: "provider-1",
        name: null,
        provider: "openai_compatible",
        providerProject: null,
        providerLocation: null,
        baseUrl: legacy.baseUrl,
        protocolMode: version2.success
          ? version2.data.protocolMode
          : "native_responses",
        apiKey: legacy.apiKey,
        models: legacy.models.map(migrateLegacyChatModel),
      },
    ],
    defaultModel: legacy.defaultModel,
    titleModel: legacy.defaultModel,
  })
}

function migrateVersion6Settings(
  legacy: z.infer<typeof storedModelProviderSettingsV6Schema>
): StoredModelProviderSettings {
  const providers = legacy.providers.flatMap((channel) => {
    const groups = new Map<
      string,
      {
        provider: z.infer<typeof modelServiceProviderSchema>
        providerProject: string | null
        providerLocation: string | null
        models: ManagedPricedModel[]
      }
    >()
    for (const legacyModel of channel.models) {
      const {
        provider,
        provider_project: providerProject,
        provider_location: providerLocation,
        ...model
      } = legacyModel
      const key = JSON.stringify([provider, providerProject, providerLocation])
      const group = groups.get(key) ?? {
        provider,
        providerProject,
        providerLocation,
        models: [],
      }
      group.models.push(managedPricedModelSchema.parse(model))
      groups.set(key, group)
    }
    return [...groups.entries()].map(([key, group], index) => ({
      id: index === 0 ? channel.id : legacyV6SplitChannelId(channel.id, key),
      name:
        index === 0
          ? channel.name
          : channel.name
            ? `${channel.name} (${group.provider})`.slice(0, 120)
            : null,
      provider: group.provider,
      providerProject: group.providerProject,
      providerLocation: group.providerLocation,
      baseUrl: channel.baseUrl,
      protocolMode: channel.protocolMode,
      apiKey: channel.apiKey,
      models: group.models,
    }))
  })
  return storedModelProviderSettingsSchema.parse({
    version: 9,
    revision: legacy.revision,
    providers,
    defaultModel: legacy.defaultModel,
    titleModel: legacy.defaultModel,
  })
}

const defaultModelProviderMetadataClient: ModelProviderMetadataClient = {
  async readCatalogOutputLimits(input) {
    return defaultModelCatalog.resolveOutputLimits(input.provider, input.models)
  },
  async readCatalogContextWindows(input) {
    return defaultModelCatalog.resolveContextWindows(
      input.provider,
      input.models
    )
  },
  async readCatalogReasoningProfiles(input) {
    return defaultModelCatalog.resolveReasoningProfiles(
      input.provider,
      input.models
    )
  },
  async readContextWindows(input) {
    try {
      const signal = AbortSignal.timeout(MODEL_METADATA_REQUEST_TIMEOUT_MS)
      const response = await createBoundedModelProviderFetch(input.baseUrl, fetch, signal)(modelListUrl(input.baseUrl), {
        method: "GET",
        headers: {
          authorization: `Bearer ${input.apiKey}`,
          accept: "application/json",
        },
        signal,
      })
      if (!response.ok) return new Map()
      return parseOpenAiCompatibleModelContextWindows(await response.json())
    } catch {
      return new Map()
    }
  },
}

export function parseOpenAiCompatibleModelContextWindows(
  payload: unknown
): ReadonlyMap<string, number> {
  const parsed = openAiCompatibleModelListSchema.safeParse(payload)
  if (!parsed.success) return new Map()
  const windows = new Map<string, number>()
  for (const model of parsed.data.data) {
    const contextWindow = [
      model.max_model_len,
      model.context_window,
      model.context_length,
      model.max_context_length,
    ].find((value): value is number => value !== undefined && value !== null)
    if (contextWindow !== undefined) windows.set(model.id, contextWindow)
  }
  return windows
}

function modelListUrl(baseUrl: string): URL {
  return new URL("models", `${baseUrl.replace(/\/+$/u, "")}/`)
}

function matchesProviderCredentialTarget(
  current: z.infer<typeof storedModelProviderSchema>,
  draft: Pick<z.infer<typeof modelProviderProbeInputSchema>, "provider" | "base_url" | "provider_project" | "provider_location">,
): boolean {
  return current.provider === draft.provider &&
    new URL(current.baseUrl).href === new URL(draft.base_url).href &&
    current.providerProject === draft.provider_project &&
    current.providerLocation === draft.provider_location
}

function assertSafeStoredCredentialReuse(
  current: z.infer<typeof storedModelProviderSchema> | undefined,
  draft: ParsedManagedModelProviderUpdate,
): void {
  if (current?.apiKey && draft.api_key === undefined && !matchesProviderCredentialTarget(current, draft)) {
    throw new AppError("MODEL_PROVIDER_CREDENTIAL_REQUIRED")
  }
}

function legacyV6SplitChannelId(
  channelId: string,
  providerKey: string
): string {
  const digest = createHash("sha256")
    .update(`${channelId}\u0000${providerKey}`)
    .digest("hex")
    .slice(0, 16)
  return `migrated-v6-${digest}`
}

function assertValidStoredSettings(
  settings: StoredModelProviderSettings
): void {
  const parsed = updateModelProviderSettingsSchema.safeParse({
    expected_revision: settings.revision - 1,
    providers: settings.providers.map((provider) => ({
      id: provider.id,
      ...(provider.name ? { name: provider.name } : {}),
      provider: provider.provider,
      provider_project: provider.providerProject,
      provider_location: provider.providerLocation,
      base_url: provider.baseUrl,
      protocol_mode: provider.protocolMode,
      ...(provider.apiKey ? { api_key: provider.apiKey } : {}),
      test_model_id: provider.testModelId,
      models: provider.models,
    })),
    default_model: settings.defaultModel,
    title_model: settings.titleModel,
    memory_extraction_model: settings.memoryExtractionModel,
  })
  if (!parsed.success)
    throw new Error("stored model provider settings are invalid")
}

function projectAdminSettings(
  stored: StoredModelProviderSettings | null
): ModelProviderSettings {
  return modelProviderSettingsSchema.parse(
    stored
      ? {
          configured: true,
          revision: stored.revision,
          providers: stored.providers.map((provider) => ({
            id: provider.id,
            name: provider.name,
            provider: provider.provider,
            provider_project: provider.providerProject,
            provider_location: provider.providerLocation,
            base_url: provider.baseUrl,
            protocol_mode: provider.protocolMode,
            api_key_configured: provider.apiKey !== null,
            test_model_id: provider.testModelId,
            models: provider.models,
          })),
          default_model: stored.defaultModel,
          title_model: stored.titleModel,
          memory_extraction_model: stored.memoryExtractionModel,
        }
      : {
          configured: false,
          revision: 0,
          providers: [],
          default_model: null,
          title_model: null,
        }
  )
}

function unconfiguredPreference(): ModelPreference {
  return {
    configured: false,
    models: [],
    default_model: null,
    selected_model: null,
    selected_reasoning_effort: null,
  }
}

function resolveSelection(
  stored: StoredModelProviderSettings,
  preferredModel: string | null,
  preferredReasoningEffort: string | null,
  alternativeHarness?: AiHarnessKind,
): { model: string; reasoningEffort: ReasoningEffort } {
  const models = conversationModels(stored)
  const selected =
    models.find((model) => model.enabled && model.id === preferredModel) ??
    models.find((model) => model.enabled && model.id === stored.defaultModel)
  if (!selected) throw new Error("configured default model is unavailable")
  const parsedEffort = reasoningEffortSchema.safeParse(preferredReasoningEffort)
  const profile = alternativeHarness ? alternativeHarnessReasoningProfile(selected, alternativeHarness) : selected
  if (!profile) {
    const fallback = models.find((model) => model.enabled && model.id === stored.defaultModel)
    const fallbackProfile = fallback && alternativeHarnessReasoningProfile(fallback, alternativeHarness)
    if (!fallback || !fallbackProfile) throw new AppError("MODEL_SELECTION_INVALID")
    return { model: fallback.id, reasoningEffort: fallbackProfile.default_reasoning_effort }
  }
  const reasoningEffort =
    parsedEffort.success &&
    profile.supported_reasoning_efforts.includes(parsedEffort.data)
      ? parsedEffort.data
      : profile.default_reasoning_effort
  return { model: selected.id, reasoningEffort }
}

function resolveSelectedReasoningEffort(
  stored: StoredModelProviderSettings,
  modelId: string,
  reasoningEffort: ReasoningEffort,
  source: ModelSelectionSource = "requested",
  alternativeHarness?: AiHarnessKind,
): ReasoningEffort {
  const model = conversationModels(stored).find(
    (candidate) => candidate.enabled && candidate.id === modelId
  )
  const profile = model && (alternativeHarness ? alternativeHarnessReasoningProfile(model, alternativeHarness) : model)
  if (profile?.supported_reasoning_efforts.includes(reasoningEffort)) return reasoningEffort
  if (model && profile && (
    model.supported_reasoning_efforts.includes(reasoningEffort) ||
    (source === "persisted" && reasoningEffortSchema.safeParse(reasoningEffort).success)
  )) {
    return profile.default_reasoning_effort
  }
  throw new AppError("MODEL_SELECTION_INVALID")
}

function usesGenericReasoningProfile(
  model: ManagedConversationModel
): boolean {
  return (
    model.default_reasoning_effort ===
      genericModelReasoningProfile.default_reasoning_effort &&
    model.supported_reasoning_efforts.length ===
      genericModelReasoningProfile.supported_reasoning_efforts.length &&
    genericModelReasoningProfile.supported_reasoning_efforts.every(
      (effort, index) => model.supported_reasoning_efforts[index] === effort
    )
  )
}

function projectRuntime(
  stored: StoredModelProviderSettings,
  model: string,
  reasoningEffort: ReasoningEffort
): ResolvedModelRuntime {
  const provider = stored.providers.find((candidate) =>
    candidate.models.some(
      (managedModel) =>
        managedModel.kind === "chat" &&
        managedModel.enabled &&
        managedModel.id === model
    )
  )
  if (!provider || !provider.apiKey) {
    throw new Error("selected model provider is unavailable")
  }
  const selectedModel = provider.models.find(
    (managedModel) =>
      managedModel.kind === "chat" &&
      managedModel.enabled &&
      managedModel.id === model
  )
  if (!selectedModel || selectedModel.kind !== "chat") {
    throw new Error("selected model pricing is unavailable")
  }
  return {
    model,
    reasoningEffort,
    provider: {
      memoryExtraction: projectMemoryExtractionRuntime(stored, model),
      revision: stored.revision,
      baseUrl: provider.baseUrl,
      protocolMode: provider.protocolMode,
      apiKey: provider.apiKey,
      pricing: {
        input_price_per_million: selectedModel.input_price_per_million,
        cached_input_price_per_million:
          selectedModel.cached_input_price_per_million,
        output_price_per_million: selectedModel.output_price_per_million,
      },
      ...(selectedModel.supports_image_input === undefined
        ? {}
        : { supportsImageInput: selectedModel.supports_image_input }),
      ...(selectedModel.max_output_tokens ? { maxOutputTokens: selectedModel.max_output_tokens } : {}),
      ...(selectedModel.context_window === null
        ? {}
        : { modelContextWindow: selectedModel.context_window }),
    },
  }
}

function projectMemoryExtractionRuntime(
  stored: StoredModelProviderSettings,
  taskModel: string
): MemoryExtractionRuntime {
  const resolved = findManagedRuntime(
    stored,
    stored.memoryExtractionModel ?? taskModel,
    "chat"
  )
  if (!resolved || resolved.model.kind !== "chat" || !resolved.channel.apiKey) {
    throw new AppError("MODEL_SELECTION_INVALID")
  }
  const model = resolved.model
  const reasoningEffort = reasoningEffortValues.find((effort) =>
    model.supported_reasoning_efforts.includes(effort)
  )
  if (!reasoningEffort) throw new AppError("MODEL_SELECTION_INVALID")
  return {
    model: model.id,
    reasoningEffort,
    baseUrl: resolved.channel.baseUrl,
    protocolMode: resolved.channel.protocolMode,
    apiKey: resolved.channel.apiKey,
    ...(model.supports_image_input === undefined
      ? {}
      : { supportsImageInput: model.supports_image_input }),
    pricing: {
      input_price_per_million: model.input_price_per_million,
      cached_input_price_per_million: model.cached_input_price_per_million,
      output_price_per_million: model.output_price_per_million,
    },
  }
}

function projectModelTransitionRuntime(
  stored: StoredModelProviderSettings,
  model: string
): ResolvedModelTransitionRuntime {
  const provider = stored.providers.find((candidate) =>
    candidate.models.some(
      (managedModel) => managedModel.kind === "chat" && managedModel.id === model
    )
  )
  const selectedModel = provider?.models.find(
    (managedModel) => managedModel.kind === "chat" && managedModel.id === model
  )
  if (!provider?.apiKey || !selectedModel || selectedModel.kind !== "chat") {
    throw new AppError("MODEL_SELECTION_INVALID")
  }
  return {
    model,
    provider: {
      revision: stored.revision,
      baseUrl: provider.baseUrl,
      protocolMode: provider.protocolMode,
      apiKey: provider.apiKey,
      pricing: {
        input_price_per_million: selectedModel.input_price_per_million,
        cached_input_price_per_million:
          selectedModel.cached_input_price_per_million,
        output_price_per_million: selectedModel.output_price_per_million,
      },
      ...(selectedModel.supports_image_input === undefined
        ? {}
        : { supportsImageInput: selectedModel.supports_image_input }),
      ...(selectedModel.max_output_tokens ? { maxOutputTokens: selectedModel.max_output_tokens } : {}),
      ...(selectedModel.context_window === null
        ? {}
        : { modelContextWindow: selectedModel.context_window }),
    },
  }
}

function allModels(stored: StoredModelProviderSettings): ManagedPricedModel[] {
  return stored.providers.flatMap((provider) => provider.models)
}

function findManagedRuntime(
  stored: StoredModelProviderSettings,
  modelId: string,
  expectedKind?: ManagedModelKind
): ResolvedManagedModelRuntime | null {
  const channel = stored.providers.find((provider) =>
    provider.models.some((model) => model.id === modelId)
  )
  const model = channel?.models.find((candidate) => candidate.id === modelId)
  if (!channel || !model || (expectedKind && model.kind !== expectedKind)) {
    return null
  }
  return {
    revision: stored.revision,
    model,
    channel: {
      id: channel.id,
      name: channel.name,
      provider: channel.provider,
      providerProject: channel.providerProject,
      providerLocation: channel.providerLocation,
      baseUrl: channel.baseUrl,
      protocolMode: channel.protocolMode,
      ...(channel.apiKey ? { apiKey: channel.apiKey } : {}),
    },
  }
}

function conversationModels(
  stored: StoredModelProviderSettings
): ManagedConversationModel[] {
  return allModels(stored).filter(isConversationModel)
}

function migrateLegacyChatModel(
  model: ManagedModel & Partial<z.infer<typeof modelTokenPricingSchema>>
): ManagedConversationModel {
  return {
    ...model,
    kind: "chat",
    context_window: null,
    input_price_per_million: model.input_price_per_million ?? "0",
    cached_input_price_per_million: model.cached_input_price_per_million ?? "0",
    output_price_per_million: model.output_price_per_million ?? "0",
  }
}

function projectSelectableModel(model: ManagedConversationModel): ManagedModel {
  return {
    id: model.id,
    display_name: model.display_name,
    enabled: model.enabled,
    context_window: model.context_window,
    supports_image_input: model.supports_image_input,
    supported_reasoning_efforts: model.supported_reasoning_efforts,
    default_reasoning_effort: model.default_reasoning_effort,
  }
}

function mergeLegacyModelDefinitions(
  stored: StoredModelProviderSettings | null,
  settingsJson: Record<string, unknown>,
  masterKey: string,
  expectedKeyId: string
): { settings: StoredModelProviderSettings | null; changed: boolean } {
  const knowledge = readLegacyEnvelope(
    settingsJson,
    LEGACY_KNOWLEDGE_SETTINGS_KEY,
    LEGACY_KNOWLEDGE_KEY_ID_KEY,
    LEGACY_KNOWLEDGE_CONTEXT,
    legacyKnowledgeSettingsSchema,
    masterKey,
    expectedKeyId
  )
  const image = readLegacyEnvelope(
    settingsJson,
    LEGACY_IMAGE_SETTINGS_KEY,
    LEGACY_IMAGE_KEY_ID_KEY,
    LEGACY_IMAGE_CONTEXT,
    legacyImageSettingsSchema,
    masterKey,
    expectedKeyId
  )
  if (!knowledge && !image) return { settings: stored, changed: false }

  const providers =
    stored?.providers.map((provider) => ({
      ...provider,
      models: [...provider.models],
    })) ?? []
  const modelIds = new Set(
    providers.flatMap((provider) => provider.models.map((model) => model.id))
  )
  let defaultModel = stored?.defaultModel ?? null
  let titleModel = stored?.titleModel ?? defaultModel
  let changed = false

  const addChannel = (input: {
    purpose: string
    provider: z.infer<typeof modelServiceProviderSchema>
    providerProject?: string | null
    providerLocation?: string | null
    baseUrl: string
    apiKey: string | null
    model: ManagedPricedModel
  }) => {
    if (modelIds.has(input.model.id)) return
    const id = legacyChannelId(input.purpose, input.model.id, input.baseUrl)
    if (providers.some((provider) => provider.id === id)) return
    providers.push({
      id,
      name: null,
      provider: input.provider,
      providerProject: input.providerProject ?? null,
      providerLocation: input.providerLocation ?? null,
      baseUrl: input.baseUrl,
      protocolMode: "native_responses",
      apiKey: input.apiKey,
      models: [input.model],
    })
    modelIds.add(input.model.id)
    if (input.model.kind === "chat" && input.model.enabled && !defaultModel) {
      defaultModel = input.model.id
      titleModel = input.model.id
    }
    changed = true
  }

  if (knowledge) {
    addChannel({
      purpose: "embedding",
      provider: "openai_compatible",
      baseUrl: knowledge.embedding.baseUrl,
      apiKey: knowledge.embedding.apiKey,
      model: {
        id: knowledge.embedding.model,
        display_name: knowledge.embedding.model,
        enabled: true,
        kind: "embedding",
        input_price_per_million:
          knowledge.embedding.pricing?.input_price_per_million ?? "0",
      },
    })
    if (knowledge.rerank.baseUrl && knowledge.rerank.model) {
      addChannel({
        purpose: "reranker",
        provider: "openai_compatible",
        baseUrl: knowledge.rerank.baseUrl,
        apiKey: knowledge.rerank.apiKey,
        model: {
          id: knowledge.rerank.model,
          display_name: knowledge.rerank.model,
          enabled: true,
          kind: "reranker",
          input_price_per_million:
            knowledge.rerank.pricing?.input_price_per_million ?? "0",
        },
      })
    }
  }

  if (
    image?.provider &&
    image.model &&
    image.apiKey &&
    (image.provider !== "google_vertex" ||
      (image.project !== null && image.location !== null))
  ) {
    const baseUrl = image.baseUrl ?? defaultProviderBaseUrl(image.provider)
    if (baseUrl) {
      addChannel({
        purpose: "image",
        provider: image.provider,
        providerProject: image.project,
        providerLocation: image.location,
        baseUrl,
        apiKey: image.apiKey,
        model: {
          id: image.model,
          display_name: image.model,
          enabled: true,
          kind: "chat",
          input_price_per_million: "0",
          cached_input_price_per_million: "0",
          output_price_per_million: "0",
          supports_image_input: true,
          context_window: null,
          supported_reasoning_efforts: [
            ...genericModelReasoningProfile.supported_reasoning_efforts,
          ],
          default_reasoning_effort:
            genericModelReasoningProfile.default_reasoning_effort,
        },
      })
    }
  }

  if (!changed) return { settings: stored, changed: false }
  const settings = storedModelProviderSettingsSchema.parse({
    version: 9,
    revision: (stored?.revision ?? 0) + 1,
    providers,
    defaultModel,
    titleModel,
    memoryExtractionModel: stored?.memoryExtractionModel ?? null,
  })
  assertValidStoredSettings(settings)
  return { settings, changed: true }
}

function readLegacyEnvelope<T>(
  settingsJson: Record<string, unknown>,
  encryptedKey: string,
  keyIdKey: string,
  context: string,
  schema: z.ZodType<T>,
  masterKey: string,
  expectedKeyId: string
): T | null {
  const encrypted = settingsJson[encryptedKey]
  if (
    typeof encrypted !== "string" ||
    settingsJson[keyIdKey] !== expectedKeyId
  ) {
    return null
  }
  try {
    return schema.parse(
      decryptJson<unknown>(encrypted, masterKey, expectedKeyId, context)
    )
  } catch {
    return null
  }
}

function legacyChannelId(
  purpose: string,
  model: string,
  baseUrl: string
): string {
  const digest = createHash("sha256")
    .update(`${purpose}\u0000${model}\u0000${baseUrl}`)
    .digest("hex")
    .slice(0, 12)
  return `migrated-${purpose}-${digest}`
}

function defaultProviderBaseUrl(
  provider: Exclude<z.infer<typeof legacyImageSettingsSchema>["provider"], null>
): string | null {
  switch (provider) {
    case "openai":
      return "https://api.openai.com/v1"
    case "anthropic":
      return "https://api.anthropic.com/v1"
    case "google":
      return "https://generativelanguage.googleapis.com/v1beta"
    case "google_vertex":
      return "https://aiplatform.googleapis.com/v1"
    case "alibaba":
      return "https://dashscope.aliyuncs.com/compatible-mode/v1"
    case "deepseek":
      return "https://api.deepseek.com/v1"
    case "openrouter":
      return "https://openrouter.ai/api/v1"
    case "azure_openai":
    case "openai_compatible":
      return null
  }
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
