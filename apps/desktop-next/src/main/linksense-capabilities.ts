import { marketplaceCatalogItemSchema } from '@linksense/shared'
import { z } from 'zod'

import type {
  LinkSenseCapability,
  LinkSenseCapabilityListInput,
  LinkSenseCapabilityListResult,
  LinkSenseMarketplaceItem,
  LinkSenseMarketplaceListInput,
  LinkSenseMarketplaceListResult,
} from '../shared/capabilities'
import type { LinkSenseAuthClient } from './linksense-auth.ts'
import { ensureOk } from './linksense-http.ts'

const envelopeSchema = z.object({ data: z.unknown() }).passthrough()

const capabilityViewSchema = z
  .object({
    id: z.string().min(1),
    type: z.enum(['plugin', 'skill']),
    name: z.string().min(1),
    display_name: z.string().nullish(),
    slug: z.string().min(1),
    description: z.string().nullable().optional(),
    is_builtin: z.boolean().default(false),
    status: z.enum(['active', 'disabled', 'failed']),
    logo_url: z.string().nullable().optional(),
    preference_status: z.enum(['enabled', 'disabled']).default('enabled'),
    can_delete: z.boolean().default(false),
    created_at: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
  })
  .passthrough()

const capabilityListSchema = z
  .object({ items: z.array(capabilityViewSchema) })
  .passthrough()

const marketplaceListSchema = z
  .object({ items: z.array(marketplaceCatalogItemSchema) })
  .passthrough()

const preferenceResultSchema = z
  .object({
    capability_id: z.string().min(1),
    status: z.enum(['enabled', 'disabled']),
  })
  .passthrough()

function projectCapability(
  value: z.infer<typeof capabilityViewSchema>,
): LinkSenseCapability {
  return {
    id: value.id,
    type: value.type,
    name: value.name,
    display_name: value.display_name ?? null,
    slug: value.slug,
    description: value.description ?? null,
    is_builtin: value.is_builtin,
    status: value.status,
    logo_url: value.logo_url ?? null,
    preference_status: value.preference_status,
    can_delete: value.can_delete,
    created_at: value.created_at ?? null,
    updated_at: value.updated_at ?? null,
  }
}

function projectMarketplaceItem(
  value: z.infer<typeof marketplaceCatalogItemSchema>,
): LinkSenseMarketplaceItem {
  return {
    listing_id: value.listing.id,
    type: value.listing.type,
    publisher_name: value.listing.publisher_name,
    release: {
      id: value.release.id,
      name: value.release.name,
      display_name: value.release.display_name ?? null,
      description: value.release.description ?? null,
      logo_url: value.release.logo_url ?? null,
      release_notes: value.release.release_notes ?? null,
      published_at: value.release.published_at ?? null,
    },
    installed_capability_id: value.installed_capability_id ?? null,
    update_available: value.update_available,
    install_count: value.install_count,
  }
}

/** LinkSense capability center + marketplace, authorized by the desktop session. */
export class LinkSenseCapabilitiesClient {
  private readonly auth: LinkSenseAuthClient

  constructor(auth: LinkSenseAuthClient) {
    this.auth = auth
  }

  async listCapabilities(
    input: LinkSenseCapabilityListInput,
  ): Promise<LinkSenseCapabilityListResult> {
    const query = new URLSearchParams({ view: input.view })
    if (input.type) query.set('type', input.type)
    if (input.search?.trim()) query.set('search', input.search.trim())
    const body = await ensureOk(
      await this.auth.authorizedRequest(
        `/api/v1/capabilities?${query.toString()}`,
        { signal: AbortSignal.timeout(15_000) },
      ),
    )
    const data = capabilityListSchema.parse(envelopeSchema.parse(body).data)
    return { items: data.items.map(projectCapability) }
  }

  async listMarketplace(
    input: LinkSenseMarketplaceListInput = {},
  ): Promise<LinkSenseMarketplaceListResult> {
    const query = new URLSearchParams()
    if (input.type) query.set('type', input.type)
    if (input.search?.trim()) query.set('search', input.search.trim())
    const suffix = query.size > 0 ? `?${query.toString()}` : ''
    const body = await ensureOk(
      await this.auth.authorizedRequest(`/api/v1/marketplace${suffix}`),
    )
    const data = marketplaceListSchema.parse(envelopeSchema.parse(body).data)
    return { items: data.items.map(projectMarketplaceItem) }
  }

  async install(listingId: string): Promise<LinkSenseCapability> {
    const body = await ensureOk(
      await this.auth.authorizedRequest(
        `/api/v1/marketplace/${encodeURIComponent(listingId)}/install`,
        { method: 'POST' },
      ),
    )
    return projectCapability(
      capabilityViewSchema.parse(envelopeSchema.parse(body).data),
    )
  }

  async update(listingId: string): Promise<LinkSenseCapability> {
    const body = await ensureOk(
      await this.auth.authorizedRequest(
        `/api/v1/marketplace/${encodeURIComponent(listingId)}/update`,
        { method: 'POST' },
      ),
    )
    return projectCapability(
      capabilityViewSchema.parse(envelopeSchema.parse(body).data),
    )
  }

  async setPreference(capabilityId: string, enabled: boolean): Promise<void> {
    const body = await ensureOk(
      await this.auth.authorizedRequest(
        `/api/v1/capabilities/${encodeURIComponent(capabilityId)}/preference`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status: enabled ? 'enabled' : 'disabled' }),
        },
      ),
    )
    preferenceResultSchema.parse(envelopeSchema.parse(body).data)
  }

  async remove(capabilityId: string): Promise<void> {
    await ensureOk(
      await this.auth.authorizedRequest(
        `/api/v1/capabilities/${encodeURIComponent(capabilityId)}`,
        { method: 'DELETE' },
      ),
    )
  }
}
