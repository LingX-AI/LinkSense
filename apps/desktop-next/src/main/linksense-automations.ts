import { randomUUID } from 'node:crypto'

import { automationListSchema } from '@linksense/shared'
import { z } from 'zod'

import type {
  LinkSenseAutomation,
  LinkSenseAutomationListResult,
  LinkSenseAutomationStatus,
} from '../shared/automations'
import type { LinkSenseAuthClient } from './linksense-auth.ts'
import { ensureOk } from './linksense-http.ts'

const envelopeSchema = z.object({ data: z.unknown() }).passthrough()

function projectAutomation(
  value: z.infer<typeof automationListSchema>['items'][number],
): LinkSenseAutomation {
  return {
    id: value.id,
    title: value.title,
    status: value.status,
    conversation: {
      id: value.conversation.id,
      title: value.conversation.title,
    },
    schedule: value.schedule,
    next_run_at: value.next_run_at,
    expires_on: value.expires_on,
    last_run_at: value.last_run_at,
    last_run_status: value.last_run_status,
    last_error_code: value.last_error_code,
    created_at: value.created_at,
    updated_at: value.updated_at,
  }
}

/** LinkSense scheduled automations owned by the signed-in desktop user. */
export class LinkSenseAutomationsClient {
  private readonly auth: LinkSenseAuthClient

  constructor(auth: LinkSenseAuthClient) {
    this.auth = auth
  }

  async list(): Promise<LinkSenseAutomationListResult> {
    const body = await ensureOk(
      await this.auth.authorizedRequest('/api/v1/automations'),
    )
    const result = automationListSchema.parse(envelopeSchema.parse(body).data)
    return { items: result.items.map(projectAutomation) }
  }

  async setStatus(id: string, status: LinkSenseAutomationStatus): Promise<void> {
    await ensureOk(
      await this.auth.authorizedRequest(
        `/api/v1/automations/${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status }),
        },
      ),
    )
  }

  async runNow(id: string): Promise<void> {
    await ensureOk(
      await this.auth.authorizedRequest(
        `/api/v1/automations/${encodeURIComponent(id)}/run`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ request_id: randomUUID() }),
        },
      ),
    )
  }

  async remove(id: string): Promise<void> {
    await ensureOk(
      await this.auth.authorizedRequest(
        `/api/v1/automations/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      ),
    )
  }
}
