import { knowledgeBaseSchema, knowledgeSearchCapabilitySchema } from '@linksense/shared'
import { z } from 'zod'

import type {
  LinkSenseKnowledgeBase,
  LinkSenseKnowledgeListInput,
  LinkSenseKnowledgeListResult,
} from '../shared/knowledge'
import type { LinkSenseAuthClient } from './linksense-auth.ts'
import { ensureOk, LinkSenseHttpError } from './linksense-http.ts'

const envelopeSchema = z.object({ data: z.unknown() }).passthrough()
const knowledgePageSchema = z
  .object({
    items: z.array(knowledgeBaseSchema),
    next_cursor: z.uuid().nullable(),
  })
  .passthrough()

function projectKnowledgeBase(
  value: z.infer<typeof knowledgeBaseSchema>,
): LinkSenseKnowledgeBase {
  return {
    id: value.id,
    name: value.name,
    description: value.description,
    source_type: value.source_type,
    lifecycle_status: value.lifecycle_status,
    availability_status: value.availability_status,
    owner: {
      id: value.owner.id,
      name: value.owner.name,
    },
    is_owner: value.is_owner,
    access_sources: value.access_sources.map((source) => ({
      type: source.type,
      ...(source.name === undefined ? {} : { name: source.name }),
    })),
    document_count: value.document_count,
    ready_document_count: value.ready_document_count,
    storage_used_bytes: value.storage_used_bytes,
    storage_quota_bytes: value.storage_quota_bytes,
    permissions: {
      view_content: value.permissions.view_content,
      archive: value.permissions.archive,
      restore: value.permissions.restore,
      delete: value.permissions.delete,
    },
    archived_at: value.archived_at,
    updated_at: value.updated_at,
  }
}

/** LinkSense knowledge bases visible to the signed-in desktop user. */
export class LinkSenseKnowledgeClient {
  private readonly auth: LinkSenseAuthClient

  constructor(auth: LinkSenseAuthClient) {
    this.auth = auth
  }

  async list(
    input: LinkSenseKnowledgeListInput = {},
  ): Promise<LinkSenseKnowledgeListResult> {
    const query = new URLSearchParams()
    if (input.scope) query.set('scope', input.scope)
    if (input.lifecycleStatus && input.lifecycleStatus !== 'all') {
      query.set('lifecycle_status', input.lifecycleStatus)
    }
    if (input.search?.trim()) query.set('search', input.search.trim())
    if (input.limit) query.set('limit', String(input.limit))
    if (input.cursor) query.set('cursor', z.uuid().parse(input.cursor))
    const suffix = query.size > 0 ? `?${query.toString()}` : ''
    let body: unknown
    try {
      body = await ensureOk(
        await this.auth.authorizedRequest(`/api/v1/knowledge-bases${suffix}`, {
          signal: AbortSignal.timeout(15_000),
        }),
      )
    } catch (error) {
      if (error instanceof LinkSenseHttpError && error.status === 404) {
        return { items: [], nextCursor: null, available: false }
      }
      throw error
    }
    const page = knowledgePageSchema.parse(envelopeSchema.parse(body).data)
    return {
      items: page.items.map(projectKnowledgeBase),
      nextCursor: page.next_cursor ?? null,
      available: true,
    }
  }

  async get(id: string): Promise<LinkSenseKnowledgeBase> {
    const body = await ensureOk(await this.auth.authorizedRequest(
      `/api/v1/knowledge-bases/${z.uuid().parse(id)}`,
      { signal: AbortSignal.timeout(15_000) },
    ))
    const item = knowledgeBaseSchema.parse(envelopeSchema.parse(body).data)
    if (item.id !== id) throw new Error('Mismatched knowledge base')
    return projectKnowledgeBase(item)
  }

  async searchAvailable(): Promise<boolean> {
    const response = await this.auth.authorizedRequest('/api/v1/knowledge-bases/search-capability', {
      signal: AbortSignal.timeout(15_000),
    })
    if (response.status === 404) {
      await response.body?.cancel()
      return false
    }
    const body = await ensureOk(response)
    return knowledgeSearchCapabilitySchema.parse(envelopeSchema.parse(body).data).status === 'available'
  }

  async archive(id: string): Promise<void> {
    await ensureOk(
      await this.auth.authorizedRequest(
        `/api/v1/knowledge-bases/${encodeURIComponent(id)}/archive`,
        { method: 'POST' },
      ),
    )
  }

  async restore(id: string): Promise<void> {
    await ensureOk(
      await this.auth.authorizedRequest(
        `/api/v1/knowledge-bases/${encodeURIComponent(id)}/restore`,
        { method: 'POST' },
      ),
    )
  }

  async remove(id: string): Promise<void> {
    await ensureOk(
      await this.auth.authorizedRequest(
        `/api/v1/knowledge-bases/${encodeURIComponent(id)}`,
        {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        },
      ),
    )
  }
}
