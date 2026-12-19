import {
  modelPreferenceSchema, reasoningEffortValues, updateModelPreferenceSchema,
  type ModelPreference, type UpdateModelPreference,
} from '@linksense/shared'
import { z } from 'zod'

import type { LinkSenseCloudModelResult, LinkSenseCloudModelTarget, LinkSenseServerModel } from '../shared/model-providers'
import { linkSenseAccountScope, LinkSenseSessionExpiredError, type LinkSenseAuthClient } from './linksense-auth.ts'
import { ensureOk, LinkSenseHttpError } from './linksense-http.ts'

const envelopeSchema = z.object({ data: z.unknown() }).passthrough()
const targetSchema = z.strictObject({
  accountScope: z.string().min(1),
  conversationId: z.uuid().nullable(),
})
const updateSchema = targetSchema.extend({ selection: updateModelPreferenceSchema })
const cloudReply = z.object({ data: modelPreferenceSchema })
type ModelSession = Pick<LinkSenseAuthClient, 'status' | 'authorizedRequest'>

function availableModels(value: ModelPreference): ModelPreference['models'] {
  return value.configured ? value.models
    .filter(model => model.enabled && model.supported_reasoning_efforts.includes(model.default_reasoning_effort))
    .map(model => ({
      ...model,
      supported_reasoning_efforts: reasoningEffortValues.filter(effort => model.supported_reasoning_efforts.includes(effort)),
    })) : []
}

/** Project the same model capabilities at login and after a cloud preference update. */
export function serverModelChoices(preference: ModelPreference): LinkSenseServerModel['models'] {
  const selected = preference.selected_model ?? preference.default_model
  const effort = preference.selected_reasoning_effort
  return availableModels(preference).map(model => ({
    id: model.id,
    name: model.display_name,
    ...(model.context_window === null ? {} : { contextWindow: model.context_window }),
    ...(model.supports_image_input === undefined ? {} : { supportsImageInput: model.supports_image_input }),
    supported_reasoning_efforts: model.supported_reasoning_efforts,
    default_reasoning_effort: model.default_reasoning_effort,
    ...(model.id === selected && effort && model.supported_reasoning_efforts.includes(effort)
      ? { selected_reasoning_effort: effort } : {}),
  }))
}

function cloudOptions(value: ModelPreference): ModelPreference {
  const models = availableModels(value)
  const selected = models.find(model => model.id === value.selected_model)
  const effort = value.selected_reasoning_effort
  const configured = !!selected && !!effort && selected.supported_reasoning_efforts.includes(effort)
  return {
    configured, models,
    default_model: models.some(model => model.id === value.default_model) ? value.default_model : null,
    selected_model: configured ? value.selected_model : null,
    selected_reasoning_effort: configured ? effort : null,
  }
}

/** The signed-in server's selected model for cloud tasks. */
export class LinkSenseModelsClient {
  private readonly auth: ModelSession
  private readonly writes = new Map<string, Promise<LinkSenseCloudModelResult>>()

  constructor(auth: ModelSession) {
    this.auth = auth
  }

  async cloudPreference(value: unknown): Promise<LinkSenseCloudModelResult> {
    const parsed = targetSchema.safeParse(value)
    if (!parsed.success) return { ok: false, error: 'failed' }
    // A conversation PUT also updates the account default and reasoning effort.
    // Opening another task during that write must not race the previous values.
    const pending = this.writes.get(parsed.data.accountScope)
    if (pending) await pending
    return this.request(parsed.data)
  }

  async setCloudPreference(value: unknown): Promise<LinkSenseCloudModelResult> {
    const parsed = updateSchema.safeParse(value)
    if (!parsed.success) return { ok: false, error: 'failed' }
    const { accountScope, selection } = parsed.data
    if (this.writes.has(accountScope)) return { ok: false, error: 'failed' }
    const write = this.request(parsed.data, selection)
    this.writes.set(accountScope, write)
    try {
      return await write
    } finally {
      this.writes.delete(accountScope)
    }
  }

  private async request(
    target: LinkSenseCloudModelTarget,
    selection?: UpdateModelPreference,
  ): Promise<LinkSenseCloudModelResult> {
    const { accountScope, conversationId } = target
    const current = () => linkSenseAccountScope(this.auth.status()) === accountScope
    if (!current()) return { ok: false, error: 'denied' }
    const path = conversationId === null
      ? '/api/v1/me/model-preference'
      : `/api/v1/conversations/${conversationId}/model-preference`
    try {
      const response = await this.auth.authorizedRequest(path, {
        signal: AbortSignal.timeout(15_000),
        ...(selection ? {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(selection),
        } : {}),
      }, accountScope)
      if (!response.ok || !current()) {
        void response.body?.cancel().catch(() => undefined)
        const denied = !current() || [401, 403, 404].includes(response.status)
        return { ok: false, error: denied ? 'denied' : 'failed' }
      }
      const parsed = cloudReply.safeParse(await response.json())
      if (!current()) return { ok: false, error: 'denied' }
      if (!parsed.success) return { ok: false, error: 'failed' }
      const preference = cloudOptions(parsed.data.data)
      if (selection && (preference.selected_model !== selection.selected_model ||
          preference.selected_reasoning_effort !== selection.selected_reasoning_effort)) {
        return { ok: false, error: 'failed' }
      }
      return { ok: true, preference }
    } catch (error) {
      // Broadcast a real expiry, never stop a new account's stream for an old request.
      if (error instanceof LinkSenseSessionExpiredError && !this.auth.status().signedIn) throw error
      return { ok: false, error: current() ? 'failed' : 'denied' }
    }
  }

  async preference(): Promise<LinkSenseServerModel> {
    let body: unknown
    try {
      body = await ensureOk(
        await this.auth.authorizedRequest('/api/v1/me/model-preference'),
      )
    } catch (error) {
      if (error instanceof LinkSenseHttpError && error.status === 404) {
        return {
          configured: false,
          model: null,
          models: [],
          selectedReasoningEffort: null,
        }
      }
      throw error
    }
    const preference = modelPreferenceSchema.parse(
      envelopeSchema.parse(body).data,
    )
    const model = preference.selected_model ?? preference.default_model
    return {
      configured: preference.configured && model !== null,
      model,
      models: serverModelChoices(preference),
      selectedReasoningEffort: preference.selected_reasoning_effort,
    }
  }
}
