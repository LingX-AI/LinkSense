import { webSitePageSchema, webSiteSchema } from '@linksense/shared'
import { z } from 'zod'

import type {
  LinkSenseSite,
  LinkSenseSiteListInput,
  LinkSenseSiteListResult,
  LinkSenseSiteStatus,
} from '../shared/sites'
import type { LinkSenseAuthClient } from './linksense-auth.ts'
import { ensureOk } from './linksense-http.ts'

const envelopeSchema = z.object({ data: z.unknown() }).passthrough()

function projectSite(value: z.infer<typeof webSiteSchema>): LinkSenseSite {
  return {
    id: value.id,
    name: value.name,
    description: value.description,
    slug: value.slug,
    status: value.status,
    url: value.url ?? null,
    url_path: value.url_path,
    conversation_id: value.conversation_id,
    source_task_title: value.source_task_title,
    file_count: value.file_count,
    size_bytes: value.size_bytes,
    published_at: value.published_at,
    updated_at: value.updated_at,
  }
}

/** LinkSense Web sites owned by the signed-in desktop user. */
export class LinkSenseSitesClient {
  private readonly auth: LinkSenseAuthClient

  constructor(auth: LinkSenseAuthClient) {
    this.auth = auth
  }

  async list(input: LinkSenseSiteListInput = {}): Promise<LinkSenseSiteListResult> {
    const query = new URLSearchParams()
    if (input.search?.trim()) query.set('search', input.search.trim())
    if (input.status) query.set('status', input.status)
    if (input.limit) query.set('limit', String(input.limit))
    const suffix = query.size > 0 ? `?${query.toString()}` : ''
    const body = await ensureOk(
      await this.auth.authorizedRequest(`/api/v1/web-sites${suffix}`),
    )
    const page = webSitePageSchema.parse(envelopeSchema.parse(body).data)
    return {
      items: page.items.map(projectSite),
      nextCursor: page.next_cursor ?? null,
    }
  }

  async setStatus(id: string, status: LinkSenseSiteStatus): Promise<void> {
    await ensureOk(
      await this.auth.authorizedRequest(
        `/api/v1/web-sites/${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status }),
        },
      ),
    )
  }

  async remove(id: string): Promise<void> {
    await ensureOk(
      await this.auth.authorizedRequest(
        `/api/v1/web-sites/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      ),
    )
  }
}
