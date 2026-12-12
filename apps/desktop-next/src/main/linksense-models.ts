import { modelPreferenceSchema } from '@linksense/shared'
import { z } from 'zod'

import type { LinkSenseServerModel } from '../shared/model-providers'
import type { LinkSenseAuthClient } from './linksense-auth.ts'
import { ensureOk, LinkSenseHttpError } from './linksense-http.ts'

const envelopeSchema = z.object({ data: z.unknown() }).passthrough()

/** The signed-in server's selected model for cloud tasks. */
export class LinkSenseModelsClient {
  private readonly auth: LinkSenseAuthClient

  constructor(auth: LinkSenseAuthClient) {
    this.auth = auth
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
      models: preference.models
        .filter((candidate) => candidate.enabled)
        .map((candidate) => ({
          id: candidate.id,
          name: candidate.display_name,
        })),
      selectedReasoningEffort: preference.selected_reasoning_effort,
    }
  }
}
