export type LinkSenseKnowledgeScope = 'all' | 'owned' | 'shared'
export type LinkSenseKnowledgeLifecycle = 'active' | 'archived'

export interface LinkSenseKnowledgeBase {
  id: string
  name: string
  description: string | null
  source_type: string
  lifecycle_status: 'active' | 'archived' | 'deleted'
  availability_status: 'enabled' | 'disabled'
  owner: {
    id: string
    name: string
  }
  is_owner: boolean
  access_sources: Array<{
    type: 'owner' | 'direct' | 'user_group'
    name?: string
  }>
  document_count: number
  ready_document_count: number
  storage_used_bytes: number
  storage_quota_bytes: number
  permissions: {
    view_content: boolean
    archive: boolean
    restore: boolean
    delete: boolean
  }
  archived_at: string | null
  updated_at: string
}

export interface LinkSenseKnowledgeListInput {
  cursor?: string
  scope?: LinkSenseKnowledgeScope
  lifecycleStatus?: LinkSenseKnowledgeLifecycle | 'all'
  search?: string
  limit?: number
}

export interface LinkSenseKnowledgeListResult {
  items: LinkSenseKnowledgeBase[]
  nextCursor: string | null
  /** False when the signed-in instance has no knowledge service registered. */
  available: boolean
}
