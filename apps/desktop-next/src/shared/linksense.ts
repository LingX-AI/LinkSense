export const LINK_SENSE_WEB_EDITORS = ['applications', 'sites', 'automations', 'knowledge'] as const
export type LinkSenseWebEditor = typeof LINK_SENSE_WEB_EDITORS[number]

export interface DesktopHandoffState {
  enabled: boolean
  connected: boolean
  deviceName: string | null
}

export interface LinkSenseUserSummary {
  id: string
  name: string
  email: string
  role: 'user' | 'admin'
}

export interface LinkSenseBootstrapState {
  initialized: boolean
  systemName: string
  desktopCloudTasks: boolean
  aiHarness: string | null
  availableAiHarnesses: string[]
  selectionRequired: boolean
}

export interface LinkSenseConnectionState {
  origin: string | null
  instance: {
    id: string
    displayName: string
    minimumDesktopVersion: string
  } | null
  user: LinkSenseUserSummary | null
  signedIn: boolean
  bootstrap: LinkSenseBootstrapState | null
}

export type LinkSenseConversationStatus =
  | 'idle'
  | 'running'
  | 'pending'
  | 'completed'
  | 'failed'
  | 'interrupted'

export interface LinkSenseCloudConversation {
  id: string
  title: string
  project_id: string | null
  execution_status: LinkSenseConversationStatus
  last_turn_status: 'running' | 'completed' | 'failed' | 'interrupted' | null
  has_unread_completion: boolean
  needs_attention?: boolean
  last_run_at: string | null
  created_at: string
  updated_at: string
}

export interface LinkSenseCloudMessage {
  id: string
  conversation_id: string
  turn_id: string | null
  sequence_no: number
  role: 'user' | 'assistant'
  content_text: string
  created_at: string
  updated_at: string
}

export interface LinkSenseCloudFile {
  id: string
  conversation_id: string
  turn_id: string | null
  kind: 'attachment' | 'artifact' | 'image_preview'
  source: 'user_upload' | 'interactive_application_upload' | 'agent_generated' | 'system_generated'
  status: 'staged' | 'pending' | 'bound' | 'registered'
  filename: string
  mime_type: string | null
  size_bytes: number
  downloadable: boolean
  created_at: string
  updated_at: string
}

export interface LinkSenseCloudPickedFile {
  path: string
  name: string
  size: number
  mimeType: string | null
}

export interface LinkSenseCloudFileReference {
  conversationId: string
  fileId: string
  kind: 'attachment' | 'artifact'
  filename: string
  mimeType: string | null
  sizeBytes: number
  downloadable: boolean
}

export interface LinkSenseCloudTurn {
  id: string
  conversation_id: string
  sequence_no: number
  status: 'running' | 'completed' | 'failed' | 'interrupted'
  task_kind: 'turn' | 'goal' | 'compact'
  error_code: string | null
  error_message: string | null
  started_at: string
  completed_at: string | null
}

export interface LinkSenseCloudDetail {
  conversation: LinkSenseCloudConversation
  messages: LinkSenseCloudMessage[]
  turns: LinkSenseCloudTurn[]
  startingTurn: {
    id: string
    inputText: string
    createdAt: string
  } | null
  userInputRequests: import('@linksense/shared').ConversationUserInputRequest[]
  planReviews: import('@linksense/shared').ConversationPlanReview[]
  files: LinkSenseCloudFile[]
  events: import('@linksense/shared').ConversationEvent[]
  lastEventId: string | null
}

export interface LinkSenseCloudConversationPage {
  items: LinkSenseCloudConversation[]
  nextCursor: string | null
  totalCount: number | null
}

export interface LinkSenseCloudSendInput {
  conversationId: string
  text: string
  collaborationMode?: 'default' | 'plan'
  idempotencyKey?: string
}

export interface LinkSenseCloudSendReceipt {
  turnId: string
  status: 'starting' | 'running'
}

export interface LinkSenseCloudPlanReviewInput {
  conversationId: string
  reviewId: string
  action: 'implement' | 'revise' | 'skip' | 'exit'
  feedback?: string
  idempotencyKey?: string
}

export interface LinkSenseCloudStreamState {
  conversationId: string
  state: 'connected' | 'reconnecting' | 'stopped'
  error: string | null
}

export interface LinkSenseCloudEventMessage {
  conversationId: string
  event: import('@linksense/shared').ConversationEvent
}
