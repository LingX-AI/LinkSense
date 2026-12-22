import { z } from 'zod'
import type { AiHarnessKind, Conversation } from '@linksense/shared'
import type { AuthUser } from '@linksense/shared/auth'

export type RunningMessageAction = AuthUser['running_message_action']

export const LINK_SENSE_ACCOUNT_SETTINGS = {
  profile: '/settings/profile',
  quota: '/settings/quota',
  personalization: '/settings/personalization',
  security: '/settings/security',
  privacyMasking: '/settings/mask',
  sensitiveData: '/settings/sensitive-data',
  credentials: '/settings/credentials',
  mcp: '/settings/mcp',
  channels: '/settings/weixin',
  archived: '/archived',
  feedback: '/settings/feedback',
} as const

const resourceEditors = {
  applications: '/capabilities/applications/new',
  sites: '/capabilities?section=application&app_scope=sites',
  automations: '/automations',
  knowledge: '/knowledge-bases',
} as const

const editorPaths = { ...resourceEditors, ...LINK_SENSE_ACCOUNT_SETTINGS, general: '/settings/general' }

const applicationEditor = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('applicationRun'), accountScope: z.string().min(1), applicationId: z.uuid(), conversationId: z.uuid() }),
  z.strictObject({ type: z.literal('publicKnowledge'), accountScope: z.string().min(1), applicationId: z.uuid() }),
  z.strictObject({ type: z.literal('applicationCatalog'), accountScope: z.string().min(1), scope: z.enum(['owned', 'shared']) }),
])

export type LinkSenseAccountSettings = keyof typeof LINK_SENSE_ACCOUNT_SETTINGS
export type LinkSenseWebEditor = keyof typeof editorPaths | z.infer<typeof applicationEditor>

export function canOpenLinkSenseEditor(origin: string | null): boolean {
  const url = origin && URL.parse(origin)
  return !!url && (url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
}

export function isLinkSenseAccountSettings(value: unknown): value is LinkSenseAccountSettings {
  return typeof value === 'string' && Object.hasOwn(LINK_SENSE_ACCOUNT_SETTINGS, value)
}

export function linkSenseEditorPath(value: unknown, accountScope?: string): string {
  if (value === 'general') return editorPaths.general + '?desktop_settings=1'
  if (isLinkSenseAccountSettings(value)) return `${LINK_SENSE_ACCOUNT_SETTINGS[value]}?desktop_settings=1`
  if (typeof value === 'string' && Object.hasOwn(resourceEditors, value)) {
    return resourceEditors[value as keyof typeof resourceEditors]
  }
  const target = applicationEditor.safeParse(value)
  if (target.success && target.data.accountScope === accountScope) {
    const input = target.data
    switch (input.type) {
      case 'applicationRun': return `/applications/${input.applicationId}/run/${input.conversationId}`
      case 'publicKnowledge': return `/capabilities/applications/${input.applicationId}/public-knowledge`
      case 'applicationCatalog': return `/capabilities?section=application&app_scope=${input.scope}`
    }
  }
  throw new Error('Unknown LinkSense editor')
}

export interface DesktopHandoffState {
  task?: 'waiting' | 'shared'
  reauthorizationRequired?: true
  enabled: boolean
  connected: boolean
  deviceName: string | null
}

export interface LinkSenseUserSummary {
  id: string
  name: string
  email: string
  role: 'user' | 'admin'
  runningMessageAction?: RunningMessageAction
}

export interface LinkSenseBootstrapState {
  initialized: boolean
  systemName: string
  desktopCloudTasks: boolean
  aiHarness: AiHarnessKind | null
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
  ai_harness?: AiHarnessKind
  collaboration_mode?: 'default' | 'plan'
  id: string
  selected_knowledge_base_ids?: string[]
  managedApplication?: boolean
  modelLocked?: boolean
  title: string
  title_source?: Conversation['title_source']
  project_id: string | null
  execution_status: LinkSenseConversationStatus
  last_turn_status: 'running' | 'completed' | 'failed' | 'interrupted' | null
  has_unread_completion: boolean
  needs_attention?: boolean
  pinned_at?: string | null
  last_run_at: string | null
  created_at: string
  updated_at: string
}

export interface LinkSenseCloudMessage {
  id: string
  usage_type?: 'steer_current_turn'
  conversation_id: string
  turn_id: string | null
  sequence_no: number
  role: 'user' | 'assistant'
  content_text: string
  selected_capabilities?: { id: string; name: string; type: string }[]
  selected_knowledge_base_ids?: string[]
  knowledge_citations?: import('@linksense/shared').PublicKnowledgeCitation[]
  display?: unknown
  created_at: string
  updated_at: string
}

export interface LinkSenseCloudFile {
  workspacePath?: string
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

export const pastedImageLimit = 10 * 1024 * 1024
export const pastedImageExtensions = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
} as const

export function pastedImageExtension(type: string): string | undefined {
  return Object.entries(pastedImageExtensions).find(([mime]) => mime === type)?.[1]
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
  model?: string | null
  collaboration_mode?: 'default' | 'plan'
  interruptRequested?: boolean
  id: string
  conversation_id: string
  sequence_no: number
  status: 'running' | 'completed' | 'failed' | 'interrupted'
  task_kind: 'turn' | 'goal' | 'compact'
  error_code: string | null
  error_message: string | null
  started_at: string
  completed_at: string | null
  interrupted_at?: string | null
}

export interface LinkSenseCloudDetail {
  hasActiveGoal?: boolean
  goal?: import('@linksense/shared').ThreadGoal | null
  conversation: LinkSenseCloudConversation
  messages: LinkSenseCloudMessage[]
  turns: LinkSenseCloudTurn[]
  history?: import('@linksense/shared').ConversationHistoryPage
  startingTurn: {
    id: string
    inputText: string
    createdAt: string
    attachmentIds?: string[]
  } | null
  userInputRequests: import('@linksense/shared').ConversationUserInputRequest[]
  planReviews: import('@linksense/shared').ConversationPlanReview[]
  queuedMessages?: CloudQueuedMessage[]
  acceptedSubmissionKeys?: string[]
  files: LinkSenseCloudFile[]
  events: import('@linksense/shared').ConversationEvent[]
  lastEventId: string | null
  modelContextUsage?: {
    usedTokens: number
    modelContextWindow: number | null
    updatedAt: string
    model?: string
    measurementMethod?: import('@linksense/shared').UsageMeasurementMethod
    breakdown?: import('./context-usage').ContextUsage['breakdown']
  } | null
}

export interface CloudQueuedMessage {
  id: string
  text: string
  status: import('@linksense/shared').PendingRequest['status']
  attachmentCount: number
  canRecall: boolean
}

export interface CloudQueueAction {
  conversationId: string
  accountScope: string
  pendingId: string
  action: 'recall' | 'start'
}

export interface CloudRecalledMessage {
  text: string
  priorityCapabilityIds: string[]
  knowledgeBaseIds: string[]
}

export interface LinkSenseCloudConversationPage {
  items: LinkSenseCloudConversation[]
  nextCursor: string | null
  totalCount: number | null
}

export interface LinkSenseCloudSendInput {
  conversationId: string
  text: string
  accountScope: string
  priorityCapabilityIds?: string[]
  knowledgeBaseIds?: string[]
  collaborationMode?: 'default' | 'plan'
  idempotencyKey?: string
}

export interface LinkSenseCloudSteerInput {
  conversationId: string
  accountScope: string
  turnId: string
  text: string
  idempotencyKey: string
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
