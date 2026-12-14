export type LinkSenseSiteStatus = 'published' | 'disabled'

export interface LinkSenseSite {
  id: string
  name: string
  description: string
  slug: string
  status: LinkSenseSiteStatus
  url: string | null
  url_path: string
  conversation_id: string | null
  source_task_title: string
  file_count: number
  size_bytes: number
  published_at: string
  updated_at: string
}

export interface LinkSenseSiteListInput {
  search?: string
  status?: LinkSenseSiteStatus
  limit?: number
}

export interface LinkSenseSiteListResult {
  items: LinkSenseSite[]
  nextCursor: string | null
}
