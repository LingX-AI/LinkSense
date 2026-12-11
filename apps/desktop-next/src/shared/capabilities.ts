export type CapabilityType = 'plugin' | 'skill'
export type CapabilityView = 'available' | 'managed'

export interface LinkSenseCapability {
  id: string
  type: CapabilityType
  name: string
  display_name: string | null
  slug: string
  description: string | null
  is_builtin: boolean
  status: 'active' | 'disabled' | 'failed'
  logo_url: string | null
  preference_status: 'enabled' | 'disabled'
  can_delete: boolean
  created_at: string | null
  updated_at: string | null
}

export interface LinkSenseCapabilityListInput {
  view: CapabilityView
  type?: CapabilityType
  search?: string
}

export interface LinkSenseCapabilityListResult {
  items: LinkSenseCapability[]
}

export interface LinkSenseMarketplaceRelease {
  id: string
  name: string
  display_name: string | null
  description: string | null
  logo_url: string | null
  release_notes: string | null
  published_at: string | null
}

export interface LinkSenseMarketplaceItem {
  listing_id: string
  type: CapabilityType
  publisher_name: string
  release: LinkSenseMarketplaceRelease
  installed_capability_id: string | null
  update_available: boolean
  install_count: number
}

export interface LinkSenseMarketplaceListInput {
  type?: CapabilityType
  search?: string
}

export interface LinkSenseMarketplaceListResult {
  items: LinkSenseMarketplaceItem[]
}
