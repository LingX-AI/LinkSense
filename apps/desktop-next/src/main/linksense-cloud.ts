import { workspacePath } from '../shared/project-mentions.ts'
import {
  conversationEventSchema,
  conversationFileSchema,
  conversationHistoryPageSchema,
  conversationMessageSchema,
  conversationPlanReviewSchema,
  conversationSchema,
  conversationSessionStatsSchema,
  conversationStartingTurnSchema,
  conversationTurnSchema,
  conversationUserInputRequestSchema,
  conversationUserInputResponseSchema,
  DEFAULT_AI_HARNESS,
  CONVERSATION_TURN_ACTIVE,
  threadGoalSchema,
  knowledgeBaseIdsSchema,
  modelIdentifierSchema,
  pendingRequestSchema,
  priorityCapabilityIdsSchema,
  sideChatSchema,
  sideChatSelectionSchema,
  usageMeasurementMethodSchema,
  type ConversationUserInputResponse,
  type ConversationEvent,
  type ConversationSessionStats,
} from '@linksense/shared'
import { randomUUID } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { failureText, safeFailureText } from '../shared/failure-message.ts'
import { readProviderError } from './model-providers.ts'
import { contextBreakdownSchema } from '../shared/context-usage.ts'
import { sideChatReplyLimit, type SideChatRequest } from '../shared/side-chat.ts'

import {
  pastedImageExtension,
  pastedImageLimit,
  type CloudRecalledMessage,
  type LinkSenseCloudConversation,
  type LinkSenseCloudConversationPage,
  type LinkSenseCloudDetail,
  type LinkSenseCloudFile,
  type LinkSenseCloudMessage,
  type LinkSenseCloudSendInput,
  type LinkSenseCloudSendReceipt,
  type LinkSenseCloudStreamState,
  type LinkSenseCloudTurn,
} from '../shared/linksense.ts'
import {
  LinkSenseAuthClient,
  linkSenseAccountScope,
  LinkSenseSessionExpiredError,
} from './linksense-auth.ts'

const JSON_LIMIT = 16 * 1024 * 1024
// Durable harness starts and steers can wait up to the API runner wait limit
// (60s) while a Worker cold-starts or resumes. Keep the client budget above
// that so an accepted operation is not reported as failed early.
export const CLOUD_TURN_OPERATION_TIMEOUT_MS = 75_000
const SSE_LIMIT = 4 * 1024 * 1024
const SIDE_CHAT_FILE_LIMIT = 200 * 1024 * 1024
const UUID = z.uuid()
const renameTitleSchema = z.string().trim().pipe(conversationSchema.shape.title)
const deltaPayload = z.object({ delta: z.string().optional() })
const sideStreamPayload = deltaPayload.extend({
  source: z.string().optional(), method: z.string().optional(), role: z.string().optional(), params: deltaPayload.optional(),
})

const envelopeSchema = z.object({ data: z.unknown() }).passthrough()

const conversationPageSchema = z
  .object({
    items: z.array(conversationSchema),
    next_cursor: z.string().min(1).max(320).nullable().optional(),
    total_count: z.number().int().nonnegative().optional(),
  })
  .passthrough()

const conversationDetailSchema = z
  .object({
    conversation: conversationSchema,
    goal: threadGoalSchema.nullish(),
    messages: z.array(conversationMessageSchema).default([]),
    turns: z.array(conversationTurnSchema).default([]),
    history: conversationHistoryPageSchema.optional().catch(undefined),
    starting_turn: conversationStartingTurnSchema.nullable().optional(),
    user_input_requests: z.array(conversationUserInputRequestSchema).default([]),
    plan_reviews: z.array(conversationPlanReviewSchema).default([]),
    pending_requests: z.array(pendingRequestSchema).default([]),
    files: z.array(conversationFileSchema).default([]),
    events: z.array(conversationEventSchema).default([]),
    model_context_usage: z.object({
      used_tokens: z.int().nonnegative(),
      model_context_window: z.int().nonnegative().nullable(),
      updated_at: z.iso.datetime({ offset: true }),
      model: modelIdentifierSchema.optional().catch(undefined),
      measurement_method: usageMeasurementMethodSchema.optional().catch(undefined),
      input_tokens: z.int().nonnegative().optional().catch(undefined),
      cached_input_tokens: z.int().nonnegative().optional().catch(undefined),
      output_tokens: z.int().nonnegative().optional().catch(undefined),
      reasoning_output_tokens: z.int().nonnegative().optional().catch(undefined),
    }).nullish().catch(null),
    last_event_id: z.string().min(1).max(160).optional(),
  })
  .passthrough()

const sendReceiptSchema = z.strictObject({
  turn_id: z.string().uuid(),
  accepted: z.literal(true),
  status: z.enum(['starting', 'running']),
})

const submissionFields = {
  conversationId: UUID,
  accountScope: z.string().min(1),
  text: z.string().trim().min(1).max(1_000_000),
}
export const cloudSendInputSchema = z.strictObject({
  ...submissionFields,
  // Empty text is valid for staged file-only submissions. Steering still requires text.
  text: z.string().trim().max(1_000_000),
  collaborationMode: z.enum(['default', 'plan']).optional(),
  idempotencyKey: z.string().trim().min(1).max(120).optional(),
  priorityCapabilityIds: priorityCapabilityIdsSchema.optional(),
  knowledgeBaseIds: knowledgeBaseIdsSchema.optional(),
})
const steerInputSchema = z.strictObject({
  ...submissionFields,
  turnId: UUID,
  idempotencyKey: UUID,
})
const steerReceiptSchema = z.strictObject({ turn_id: UUID, accepted: z.literal(true) })
const queueActionSchema = z.strictObject({
  conversationId: UUID,
  accountScope: z.string().min(1),
  pendingId: UUID,
  action: z.enum(['recall', 'start']),
})
const recallReceiptSchema = z.strictObject({
  pending_request_id: UUID,
  input_text: z.string(),
  priority_capability_ids: priorityCapabilityIdsSchema,
  knowledge_base_ids: knowledgeBaseIdsSchema,
})

type CloudInput = {
  cursor?: string
  search?: string
  limit?: number
}

function projectConversation(
  value: z.infer<typeof conversationSchema>,
): LinkSenseCloudConversation {
  return {
    id: value.id,
    ai_harness: value.ai_harness ?? DEFAULT_AI_HARNESS,
    collaboration_mode: value.collaboration_mode,
    title: value.title,
    title_source: value.title_source,
    project_id: value.project_id,
    selected_knowledge_base_ids: value.selected_knowledge_base_ids,
    managedApplication: value.application?.kind === 'standard',
    // Preference replies don't describe the application's model policy.
    modelLocked: value.application !== null || value.archive_status !== 'active',
    execution_status: value.execution_status,
    last_turn_status: value.last_turn_status,
    has_unread_completion: value.has_unread_completion,
    needs_attention: value.needs_attention,
    pinned_at: value.pinned_at,
    last_run_at: value.last_run_at,
    created_at: value.created_at,
    updated_at: value.updated_at,
  }
}

function projectMessage(
  value: z.infer<typeof conversationMessageSchema>,
): LinkSenseCloudMessage {
  return {
    id: value.id,
    conversation_id: value.conversation_id,
    turn_id: value.turn_id,
    sequence_no: value.sequence_no,
    role: value.role,
    usage_type: value.usage_type,
    content_text: value.content_text,
    selected_capabilities: value.selected_capabilities,
    selected_knowledge_base_ids: value.selected_knowledge_base_ids,
    knowledge_citations: value.knowledge_citations,
    display: value.display,
    created_at: value.created_at,
    updated_at: value.updated_at,
  }
}

function projectTurn(
  value: z.infer<typeof conversationTurnSchema>,
): LinkSenseCloudTurn {
  return {
    id: value.id,
    conversation_id: value.conversation_id,
    sequence_no: value.sequence_no,
    status: value.status,
    task_kind: value.task_kind,
    model: value.model,
    collaboration_mode: value.collaboration_mode,
    interruptRequested: value.interrupt_requested_at !== null,
    error_code: value.error_code,
    error_message: value.error_message,
    started_at: value.started_at,
    completed_at: value.completed_at,
    interrupted_at: value.interrupted_at,
  }
}

function projectFile(
  value: z.infer<typeof conversationFileSchema>,
): LinkSenseCloudFile {
  return {
    workspacePath: workspacePath(value.workspace_relative_path),
    id: value.id,
    conversation_id: value.conversation_id,
    turn_id: value.turn_id,
    kind: value.kind,
    source: value.source,
    status: value.status,
    filename: value.filename,
    mime_type: value.mime_type,
    size_bytes: value.size_bytes,
    downloadable: value.downloadable,
    created_at: value.created_at,
    updated_at: value.updated_at,
  }
}

async function readJson(response: Response): Promise<unknown> {
  const contentLength = Number(response.headers.get('content-length') ?? '0')
  if (Number.isFinite(contentLength) && contentLength > JSON_LIMIT) {
    throw new Error('LinkSense response is too large')
  }
  const text = await response.text()
  if (Buffer.byteLength(text, 'utf8') > JSON_LIMIT) {
    throw new Error('LinkSense response is too large')
  }
  if (!text) throw new Error('LinkSense returned an empty response')
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('LinkSense returned invalid JSON')
  }
}

const activeTurnConflictSchema = z.object({
  error_code: z.literal('CONFLICT'),
  params: z.object({ reason_code: z.literal(CONVERSATION_TURN_ACTIVE) }),
})

function errorMessage(status: number, payload: unknown): string {
  const code = payload && typeof payload === 'object' && 'error_code' in payload && typeof payload.error_code === 'string'
    ? safeFailureText(payload.error_code) : ''
  const message = safeFailureText(failureText(payload))
  if (code) return code + ': ' + (message && message !== code ? message : 'HTTP ' + status)
  return message || 'LinkSense request failed (HTTP ' + status + ')'
}

async function readError(response: Response): Promise<unknown> {
  return readProviderError(response, AbortSignal.timeout(CLOUD_TURN_OPERATION_TIMEOUT_MS))
}

export function parseFrame(frame: string): {
  id?: string
  event?: string
  data?: string
  retry?: number
} | null {
  const parsed: {
    id?: string
    event?: string
    data?: string
    retry?: number
  } = {}
  const data: string[] = []
  for (const line of frame.split(/\r?\n/u)) {
    if (!line || line.startsWith(':')) continue
    const separator = line.indexOf(':')
    const field = separator === -1 ? line : line.slice(0, separator)
    let value = separator === -1 ? '' : line.slice(separator + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') data.push(value)
    if (field === 'event') parsed.event = value
    if (field === 'id' && !value.includes('\u0000')) parsed.id = value
    if (field === 'retry' && /^\d+$/u.test(value)) parsed.retry = Number(value)
  }
  if (data.length) parsed.data = data.join('\n')
  return Object.keys(parsed).length ? parsed : null
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

export class LinkSenseCloudClient {
  private readonly auth: LinkSenseAuthClient

  constructor(auth: LinkSenseAuthClient) {
    this.auth = auth
  }

  async list(input: CloudInput = {}): Promise<LinkSenseCloudConversationPage> {
    const query = new URLSearchParams()
    if (input.cursor) query.set('cursor', input.cursor)
    if (input.search) query.set('search', input.search.slice(0, 240))
    if (input.limit) query.set('limit', String(Math.max(1, Math.min(100, input.limit))))
    const path = `/api/v1/conversations${query.size ? `?${query}` : ''}`
    const response = await this.auth.authorizedRequest(path)
    if (!response.ok) throw new Error(errorMessage(response.status, await readError(response)))
    const page = conversationPageSchema.parse(
      envelopeSchema.parse(await readJson(response)).data,
    )
    return {
      items: page.items.map(projectConversation),
      nextCursor: page.next_cursor ?? null,
      totalCount: page.total_count ?? null,
    }
  }

  async create(scope?: string): Promise<LinkSenseCloudConversation> {
    const response = await this.auth.authorizedRequest('/api/v1/conversations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collaboration_mode: 'default' }),
      signal: AbortSignal.timeout(30_000),
    }, scope)
    if (response.status !== 201) {
      throw new Error(errorMessage(response.status, await readError(response)))
    }
    const value = conversationSchema.parse(
      envelopeSchema.parse(await readJson(response)).data,
    )
    return projectConversation(value)
  }

  async markRead(conversationId: unknown, accountScope: unknown): Promise<boolean> {
    const id = UUID.parse(conversationId)
    const scope = z.string().min(1).parse(accountScope)
    const response = await this.auth.authorizedRequest('/api/v1/conversations/' + id, {
      method: 'PATCH',
      signal: AbortSignal.timeout(10_000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ completion_read: true }),
    }, scope)
    if (!response.ok) throw new Error(errorMessage(response.status, await readError(response)))
    const task = conversationSchema.parse(envelopeSchema.parse(await readJson(response)).data)
    if (task.id !== id) throw new Error('Invalid completion acknowledgment')
    return task.has_unread_completion
  }

  async rename(conversationId: unknown, title: unknown, accountScope: unknown): Promise<LinkSenseCloudConversation> {
    const id = UUID.parse(conversationId)
    const name = renameTitleSchema.parse(title)
    const scope = z.string().min(1).parse(accountScope)
    const response = await this.auth.authorizedRequest(`/api/v1/conversations/${id}`, {
      method: 'PATCH',
      signal: AbortSignal.timeout(10_000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: name }),
    }, scope)
    if (!response.ok) throw new Error(errorMessage(response.status, await readError(response)))
    const task = conversationSchema.parse(envelopeSchema.parse(await readJson(response)).data)
    if (task.id !== id) throw new Error('Invalid conversation rename response')
    return projectConversation(task)
  }

  async setPinned(conversationId: unknown, pinned: unknown, accountScope: unknown): Promise<LinkSenseCloudConversation> {
    const id = UUID.parse(conversationId)
    const value = z.boolean().parse(pinned)
    const scope = z.string().min(1).parse(accountScope)
    const response = await this.auth.authorizedRequest(`/api/v1/conversations/${id}`, {
      method: 'PATCH',
      signal: AbortSignal.timeout(10_000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pinned: value }),
    }, scope)
    if (!response.ok) throw new Error(errorMessage(response.status, await readError(response)))
    const task = conversationSchema.parse(envelopeSchema.parse(await readJson(response)).data)
    if (task.id !== id) throw new Error('Invalid conversation pin response')
    return projectConversation(task)
  }

  async get(conversationId: string, scope?: string, signal?: AbortSignal, historyWindow?: { aroundTurn?: number }): Promise<LinkSenseCloudDetail> {
    const detail = await this.readConversationDetail(conversationId, scope, signal, historyWindow?.aroundTurn)
    const id = detail.conversation.id
    const usage = detail.model_context_usage
    const breakdown = usage && contextBreakdownSchema.safeParse({
      inputTokens: usage.input_tokens,
      ...(usage.cached_input_tokens !== undefined && { cachedInputTokens: usage.cached_input_tokens }),
      outputTokens: usage.output_tokens,
      ...(usage.reasoning_output_tokens !== undefined && { reasoningOutputTokens: usage.reasoning_output_tokens }),
    }).data
    const attachmentsByRequest = new Map<string, number>()
    for (const file of detail.files) {
      if (file.pending_request_id && file.status === 'pending' && file.kind === 'attachment') {
        const id = file.pending_request_id
        attachmentsByRequest.set(id, (attachmentsByRequest.get(id) ?? 0) + 1)
      }
    }
    return {
      conversation: projectConversation(detail.conversation),
      hasActiveGoal: !!detail.goal && detail.goal.status !== 'complete',
      goal: detail.goal ?? null,
      messages: detail.messages.map(projectMessage),
      turns: detail.turns.map(projectTurn),
      ...(historyWindow && detail.history ? { history: detail.history } : {}),
      startingTurn: detail.starting_turn
        ? {
            id: detail.starting_turn.turn_id,
            inputText: detail.starting_turn.input_text,
            createdAt: detail.starting_turn.created_at,
            attachmentIds: detail.starting_turn.attachments.map(file => file.id),
          }
        : null,
      userInputRequests: detail.user_input_requests,
      planReviews: detail.plan_reviews,
      queuedMessages: [...detail.pending_requests].sort((a, b) => a.queue_no - b.queue_no).map(request => ({
        id: request.id,
        text: request.display ? '' : request.input_text,
        status: request.status,
        attachmentCount: attachmentsByRequest.get(request.id) ?? 0,
        canRecall: !request.display && request.status !== 'steering',
      })),
      acceptedSubmissionKeys: [
        detail.starting_turn?.idempotency_key,
        ...detail.turns.filter(turn => turn.conversation_id === id).map(turn => turn.idempotency_key),
        ...detail.pending_requests.filter(request => request.conversation_id === id).map(request => request.idempotency_key),
      ].filter((key): key is string => typeof key === 'string'),
      files: detail.files.map(projectFile),
      events: detail.events,
      modelContextUsage: usage ? {
        usedTokens: usage.used_tokens,
        modelContextWindow: usage.model_context_window || null,
        updatedAt: usage.updated_at,
        ...(usage.model && { model: usage.model }),
        ...(usage.measurement_method && { measurementMethod: usage.measurement_method }),
        ...(breakdown && { breakdown }),
      } : null,
      lastEventId: detail.last_event_id ?? null,
    }
  }

  private async readConversationDetail(
    conversationId: string, scope?: string, signal?: AbortSignal, aroundTurn?: number,
  ): Promise<z.infer<typeof conversationDetailSchema>> {
    const id = UUID.parse(conversationId)
    const query = aroundTurn === undefined ? '' : `?around_turn=${aroundTurn}`
    const response = await this.auth.authorizedRequest(`/api/v1/conversations/${id}${query}`, { signal }, scope)
    if (!response.ok) throw new Error(errorMessage(response.status, await readError(response)))
    const detail = conversationDetailSchema.parse(envelopeSchema.parse(await readJson(response)).data)
    if (detail.conversation.id !== id) throw new Error('Invalid conversation detail')
    return detail
  }

  async exportHistory(conversationId: string, accountScope: string): Promise<LinkSenseCloudDetail> {
    const scope = z.string().min(1).parse(accountScope)
    const signal = AbortSignal.timeout(60_000)
    const latest = await this.get(conversationId, scope, signal, {})
    const history = latest.history
    if (!history || latest.turns.length !== history.index.length || latest.turns.some((turn, i) =>
      turn.id !== history.index[i].turn_id || turn.sequence_no !== history.index[i].sequence_no)) {
      throw new Error('Cloud conversation history index is unavailable')
    }
    const turnIds = new Set(history.index.map(row => row.turn_id))
    const remaining = new Set(turnIds)
    const messages: LinkSenseCloudMessage[] = []
    const events = new Map<string, ConversationEvent>()
    const files = new Map<string, LinkSenseCloudFile>()
    const add = (page: LinkSenseCloudDetail) => {
      if (scope !== linkSenseAccountScope(this.auth.status())) throw new LinkSenseSessionExpiredError()
      const pageIds = new Set(page.history?.turn_ids.filter(id => remaining.delete(id)))
      for (const message of page.messages) {
        if (message.conversation_id === conversationId && message.turn_id && pageIds.has(message.turn_id)) messages.push(message)
      }
      for (const event of page.events) {
        if (event.conversation_id === conversationId && (!event.turn_id || pageIds.has(event.turn_id)) && !events.has(event.id)) {
          events.set(event.id, event)
        }
      }
      for (const file of page.files) {
        if (file.conversation_id === conversationId && file.turn_id && turnIds.has(file.turn_id) && !files.has(file.id)) {
          files.set(file.id, file)
        }
      }
    }
    add(latest)
    for (const entry of history.index) {
      if (!remaining.has(entry.turn_id)) continue
      const page = await this.get(conversationId, scope, signal, { aroundTurn: entry.sequence_no })
      const window = page.history
      // Appended turns belong to a later export. A replaced prefix cannot be merged into this one.
      if (!window || window.scope_id !== history.scope_id || !window.turn_ids.includes(entry.turn_id) ||
          history.index.some((row, i) => row.turn_id !== window.index[i]?.turn_id || row.sequence_no !== window.index[i]?.sequence_no)) {
        throw new Error('Cloud conversation history changed during export')
      }
      add(page)
    }
    return {
      ...latest,
      history: { ...history, turn_ids: [...turnIds] },
      messages: messages.sort((a, b) => a.sequence_no - b.sequence_no),
      files: [...files.values()],
      events: [...events.values()].sort((a, b) => a.sequence_no - b.sequence_no),
    }
  }

  async sessionStats(conversationId: string, accountScope: string): Promise<ConversationSessionStats | null> {
    const id = UUID.parse(conversationId)
    const response = await this.auth.authorizedRequest(`/api/v1/conversations/${id}/session-stats`, {}, accountScope)
    if (response.status === 404) return null
    if (!response.ok) throw new Error(errorMessage(response.status, await readError(response)))
    return conversationSessionStatsSchema.parse(envelopeSchema.parse(await readJson(response)).data)
  }

  async askSideChat(input: Extract<SideChatRequest, { location: 'cloud' }>, signal: AbortSignal, report: (text: string) => void) {
    const { taskId, source, accountScope, question, requestId, attachments = [] } = input
    const selection = sideChatSelectionSchema.parse({
      source_message_id: source.messageId, selection_text: source.text, include_recent_messages: true,
    })
    const opened = await this.auth.authorizedRequest(`/api/v1/conversations/${taskId}/side-chat`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(selection), signal,
    }, accountScope)
    if (!opened.ok) throw new Error(errorMessage(opened.status, await readError(opened)))
    const side = sideChatSchema.parse(envelopeSchema.parse(await readJson(opened)).data)
    if (side.parent_conversation_id !== taskId || side.reference.source_conversation_id !== taskId ||
        side.reference.source_message_id !== source.messageId ||
        side.reference.selection_text !== selection.selection_text) throw new Error('SIDE_CHAT_WRONG_SOURCE')
    const childId = side.conversation_id
    for (const attachment of attachments) {
      if (attachment.type === 'file') {
        if (!path.isAbsolute(attachment.path)) throw new Error('SIDE_CHAT_ATTACHMENT_INVALID')
        const name = path.basename(attachment.path)
        if (!name || name === '.' || name === '..' || /[\u0000-\u001f\u007f]/u.test(name)) {
          throw new Error('SIDE_CHAT_ATTACHMENT_INVALID')
        }
        const info = await stat(attachment.path)
        if (!info.isFile() || info.size <= 0 || info.size > SIDE_CHAT_FILE_LIMIT) {
          throw new Error('SIDE_CHAT_ATTACHMENT_INVALID')
        }
        await this.uploadAttachment(
          childId,
          name,
          await openAsBlob(attachment.path),
          accountScope,
          signal,
        )
        continue
      }
      const extension = pastedImageExtension(attachment.mime_type)
      const bytes = Uint8Array.from(Buffer.from(attachment.data, 'base64'))
      if (!extension || bytes.length === 0 || bytes.length > pastedImageLimit) {
        throw new Error('SIDE_CHAT_ATTACHMENT_INVALID')
      }
      await this.uploadAttachment(
        childId,
        `image-${randomUUID().slice(0, 8)}.${extension}`,
        new Blob([bytes], { type: attachment.mime_type }),
        accountScope,
        signal,
      )
    }
    const requestText = (question || attachments.map(attachment => attachment.name).join(', ')).slice(0, 20_000)
    if (!requestText) throw new Error('SIDE_CHAT_EMPTY')
    signal.throwIfAborted()
    let acceptedTurnId: string | undefined
    try {
      const submitted = await this.auth.authorizedRequest(`/api/v1/conversations/${childId}/turns`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal,
        body: JSON.stringify({
          idempotency_key: requestId,
          message_display: { kind: 'conversation_reference', reference_id: side.reference.id, request: requestText },
        }),
      }, accountScope)
      if (submitted.status !== 202) throw new Error(errorMessage(submitted.status, await readError(submitted)))
      const { turn_id: turnId } = sendReceiptSchema.parse(envelopeSchema.parse(await readJson(submitted)).data)
      acceptedTurnId = turnId
      const reply = (detail: LinkSenseCloudDetail) => detail.messages.filter(message => message.turn_id === turnId && message.role === 'assistant')
        .map(message => message.content_text).join('\n\n').slice(0, sideChatReplyLimit)
      const terminal = (detail: LinkSenseCloudDetail) => detail.turns.find(turn => turn.id === turnId && turn.status !== 'running')
      let detail = await this.get(childId, accountScope, signal)
      if (!terminal(detail)) {
        let text = reply(detail)
        if (text) report(text)
        const finished = new AbortController()
        await this.stream(childId, detail.lastEventId, AbortSignal.any([signal, finished.signal]), event => {
          if (event.turn_id !== turnId) return
          const parsed = sideStreamPayload.safeParse(event.payload)
          const payload = parsed.success ? parsed.data : undefined
          if (event.event_type === 'conversation.completed' || event.event_type === 'conversation.error' ||
              event.event_type === 'conversation.interrupted' ||
              (payload?.source === 'codex_app_server' && payload.method === 'turn/completed')) {
            finished.abort()
            return
          }
          const delta = event.event_type === 'conversation.message.delta' && payload?.role === 'assistant'
            ? payload.delta
            : payload?.source === 'codex_app_server' && payload.method === 'item/agentMessage/delta'
              ? payload.params?.delta : undefined
          if (delta && text.length < sideChatReplyLimit) {
            text = (text + delta).slice(0, sideChatReplyLimit)
            report(text)
          }
        }, () => {}, accountScope)
        signal.throwIfAborted()
        detail = await this.get(childId, accountScope, signal)
      }
      const outcome = terminal(detail)
      if (outcome?.status !== 'completed') throw new Error(outcome?.error_message || outcome?.error_code || 'SIDE_CHAT_REPLY_FAILED')
      const text = reply(detail).trim()
      if (!text) throw new Error('SIDE_CHAT_EMPTY_REPLY')
      return text
    } finally {
      if (signal.aborted) {
        const cleanupSignal = AbortSignal.timeout(5_000)
        try {
          let turnToInterrupt = acceptedTurnId
          if (!turnToInterrupt) {
            // The server can accept the turn before the client receives its ID.
            const detail = await this.readConversationDetail(childId, accountScope, cleanupSignal)
            const turn = detail.turns.find(item => item.conversation_id === childId && item.idempotency_key === requestId)
            if (turn?.status === 'running') turnToInterrupt = turn.id
            else if (!turn && detail.starting_turn?.idempotency_key === requestId)
              turnToInterrupt = detail.starting_turn.turn_id
          }
          if (turnToInterrupt) await this.interrupt(childId, turnToInterrupt, accountScope, cleanupSignal)
        } catch {
          // The request's original failure takes precedence over best-effort cleanup.
        }
      }
    }
  }

  async send(
    conversationId: string,
    text: string,
    options: Partial<Omit<LinkSenseCloudSendInput, 'conversationId' | 'text'>> = {},
  ): Promise<LinkSenseCloudSendReceipt> {
    const id = UUID.parse(conversationId)
    const response = await this.auth.authorizedRequest(
      `/api/v1/conversations/${id}/turns`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          input_text: text,
          priority_capability_ids: priorityCapabilityIdsSchema.parse(options.priorityCapabilityIds ?? []),
          knowledge_base_ids: knowledgeBaseIdsSchema.parse(options.knowledgeBaseIds ?? []),
          collaboration_mode: options.collaborationMode ?? 'default',
          ...(options.idempotencyKey
            ? { idempotency_key: options.idempotencyKey }
            : {}),
        }),
        signal: AbortSignal.timeout(CLOUD_TURN_OPERATION_TIMEOUT_MS),
      },
      options.accountScope,
    )
    if (response.status !== 202) {
      const body = await readError(response)
      const message = errorMessage(response.status, body)
      const activeTurn = response.status === 409 && activeTurnConflictSchema.safeParse(body).success
      throw new Error(activeTurn ? CONVERSATION_TURN_ACTIVE + ': ' + message : message)
    }
    const receipt = sendReceiptSchema.parse(
      envelopeSchema.parse(await readJson(response)).data,
    )
    return { turnId: receipt.turn_id, status: receipt.status }
  }

  async steer(input: unknown): Promise<void> {
    const { conversationId, turnId, accountScope, text, idempotencyKey } = steerInputSchema.parse(input)
    const response = await this.auth.authorizedRequest(
      `/api/v1/conversations/${conversationId}/turns/${turnId}/steer`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, idempotency_key: idempotencyKey }),
        signal: AbortSignal.timeout(CLOUD_TURN_OPERATION_TIMEOUT_MS),
      },
      accountScope,
    )
    if (!response.ok) throw new Error(errorMessage(response.status, await readError(response)))
    const receipt = steerReceiptSchema.parse(envelopeSchema.parse(await readJson(response)).data)
    if (receipt.turn_id !== turnId) throw new Error('Mismatched cloud turn receipt')
  }

  async queue(input: unknown): Promise<void> {
    const { conversationId, accountScope, text, collaborationMode, idempotencyKey, priorityCapabilityIds, knowledgeBaseIds } =
      cloudSendInputSchema.parse(input)
    const response = await this.auth.authorizedRequest(
      `/api/v1/conversations/${conversationId}/pending-requests`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          input_text: text,
          collaboration_mode: collaborationMode ?? 'default',
          priority_capability_ids: priorityCapabilityIds ?? [],
          knowledge_base_ids: knowledgeBaseIds ?? [],
          idempotency_key: idempotencyKey,
        }),
        signal: AbortSignal.timeout(30_000),
      },
      accountScope,
    )
    if (response.status !== 201) throw new Error(errorMessage(response.status, await readError(response)))
    const receipt = pendingRequestSchema.parse(envelopeSchema.parse(await readJson(response)).data)
    if (receipt.conversation_id !== conversationId) throw new Error('Mismatched cloud queue receipt')
  }

  async queueAction(input: unknown): Promise<CloudRecalledMessage | null> {
    const { conversationId, accountScope, pendingId, action } = queueActionSchema.parse(input)
    const path = action === 'recall' ? 'restore-input' : 'start'
    const response = await this.auth.authorizedRequest(
      `/api/v1/conversations/${conversationId}/pending-requests/${pendingId}/${path}`,
      { method: 'POST', signal: AbortSignal.timeout(CLOUD_TURN_OPERATION_TIMEOUT_MS) },
      accountScope,
    )
    if (!response.ok) throw new Error(errorMessage(response.status, await readError(response)))
    if (action === 'start') return null
    const receipt = recallReceiptSchema.parse(envelopeSchema.parse(await readJson(response)).data)
    if (receipt.pending_request_id !== pendingId) throw new Error('Mismatched cloud queue receipt')
    return {
      text: receipt.input_text,
      priorityCapabilityIds: receipt.priority_capability_ids,
      knowledgeBaseIds: receipt.knowledge_base_ids,
    }
  }

  async uploadAttachment(
    conversationId: string,
    filename: string,
    data: Blob,
    scope?: string,
    signal?: AbortSignal,
  ): Promise<LinkSenseCloudFile> {
    const id = UUID.parse(conversationId)
    const form = new FormData()
    form.append('file', data, filename)
    const response = await this.auth.authorizedRequest(
      `/api/v1/conversations/${id}/attachments`,
      { method: 'POST', body: form, signal }, scope,
    )
    if (response.status !== 201) {
      throw new Error(errorMessage(response.status, await readError(response)))
    }
    return projectFile(
      conversationFileSchema.parse(
        envelopeSchema.parse(await readJson(response)).data,
      ),
    )
  }

  async deleteAttachment(
    conversationId: string,
    fileId: string,
    scope?: string,
  ): Promise<void> {
    const conversation = UUID.parse(conversationId)
    const file = UUID.parse(fileId)
    const response = await this.auth.authorizedRequest(
      `/api/v1/conversations/${conversation}/attachments/${file}`,
      { method: 'DELETE', signal: AbortSignal.timeout(15_000) },
      scope,
    )
    if (response.status !== 204) {
      throw new Error(errorMessage(response.status, await readError(response)))
    }
  }

  async fileContent(
    conversationId: string,
    fileId: string,
    kind: 'attachment' | 'artifact',
  ): Promise<Response> {
    const conversation = UUID.parse(conversationId)
    const file = UUID.parse(fileId)
    return this.auth.authorizedRequest(
      kind === 'attachment'
        ? `/api/v1/conversations/${conversation}/attachments/${file}/content`
        : `/api/v1/conversations/${conversation}/files/${file}/content`,
    )
  }

  async fileDownload(
    conversationId: string,
    fileId: string,
    kind: 'attachment' | 'artifact',
  ): Promise<Response> {
    const conversation = UUID.parse(conversationId)
    const file = UUID.parse(fileId)
    return this.auth.authorizedRequest(
      kind === 'attachment'
        ? `/api/v1/conversations/${conversation}/attachments/${file}/content`
        : `/api/v1/conversations/${conversation}/files/${file}/download`,
    )
  }

  async interrupt(conversationId: string, turnId: string, scope?: string, signal?: AbortSignal): Promise<void> {
    const conversation = UUID.parse(conversationId)
    const turn = UUID.parse(turnId)
    const response = await this.auth.authorizedRequest(
      `/api/v1/conversations/${conversation}/turns/${turn}/interrupt`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        signal,
      }, scope,
    )
    if (response.status !== 202) {
      throw new Error(errorMessage(response.status, await readError(response)))
    }
  }

  async respondToUserInput(
    conversationId: string,
    requestId: string,
    response: ConversationUserInputResponse,
  ): Promise<void> {
    const conversation = UUID.parse(conversationId)
    const request = UUID.parse(requestId)
    const body = conversationUserInputResponseSchema.parse(response)
    const result = await this.auth.authorizedRequest(
      `/api/v1/conversations/${conversation}/user-input-requests/${request}/respond`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    )
    if (!result.ok) {
      throw new Error(errorMessage(result.status, await readError(result)))
    }
  }

  async reviewPlan(input: {
    conversationId: string
    reviewId: string
    action: 'implement' | 'revise' | 'skip' | 'exit'
    feedback?: string
    idempotencyKey?: string
  }): Promise<void> {
    const conversation = UUID.parse(input.conversationId)
    const review = UUID.parse(input.reviewId)
    let body: Record<string, unknown>
    if (input.action === 'implement' || input.action === 'revise') {
      if (!input.idempotencyKey || input.idempotencyKey.length > 120) {
        throw new Error('Plan review idempotency key is required')
      }
      if (input.action === 'revise') {
        const feedback = input.feedback?.trim() ?? ''
        if (!feedback || feedback.length > 1_000_000) {
          throw new Error('Plan revision feedback is required')
        }
        body = {
          action: input.action,
          feedback,
          idempotency_key: input.idempotencyKey,
        }
      } else {
        body = {
          action: input.action,
          idempotency_key: input.idempotencyKey,
        }
      }
    } else {
      body = { action: input.action }
    }
    const result = await this.auth.authorizedRequest(
      `/api/v1/conversations/${conversation}/plan-reviews/${review}/actions`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    )
    if (!result.ok) {
      throw new Error(errorMessage(result.status, await readError(result)))
    }
  }

  async stream(
    conversationId: string,
    initialEventId: string | null,
    signal: AbortSignal,
    onEvent: (event: ConversationEvent) => void,
    onState: (state: LinkSenseCloudStreamState['state'], error: string | null) => void,
    scope?: string,
  ): Promise<void> {
    const id = UUID.parse(conversationId)
    let lastEventId = initialEventId ?? ''
    let reconnectDelay = 1_000
    while (!signal.aborted) {
      try {
        const headers = new Headers({ accept: 'text/event-stream' })
        if (lastEventId) headers.set('Last-Event-ID', lastEventId)
        const query = lastEventId
          ? `?last_event_id=${encodeURIComponent(lastEventId)}`
          : ''
        const response = await this.auth.authorizedRequest(
          `/api/v1/conversations/${id}/events${query}`,
          { headers, signal }, scope,
        )
        if ([401, 403, 404].includes(response.status)) {
          onState('stopped', errorMessage(response.status, await readError(response)))
          return
        }
        if (!response.ok || !response.body) {
          throw new Error(
            errorMessage(
              response.status,
              await readError(response),
            ),
          )
        }
        onState('connected', null)
        reconnectDelay = 1_000
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        try {
          while (!signal.aborted) {
            const chunk = await reader.read()
            if (chunk.done) break
            buffer += decoder.decode(chunk.value, { stream: true })
            const frames = buffer.split(/\r?\n\r?\n/u)
            buffer = frames.pop() ?? ''
            if (buffer.length > SSE_LIMIT) {
              await reader.cancel()
              throw new Error('LinkSense event frame is too large')
            }
            for (const rawFrame of frames) {
              if (rawFrame.length > SSE_LIMIT) {
                throw new Error('LinkSense event frame is too large')
              }
              const frame = parseFrame(rawFrame)
              if (!frame?.data) continue
              let payload: unknown
              try {
                payload = JSON.parse(frame.data)
              } catch {
                continue
              }
              const parsed = conversationEventSchema.safeParse(payload)
              if (!parsed.success || parsed.data.conversation_id !== id) continue
              if (frame.id !== undefined && frame.id !== parsed.data.sse_event_id) {
                continue
              }
              if (parsed.data.sse_event_id === lastEventId) continue
              lastEventId = parsed.data.sse_event_id
              onEvent(parsed.data)
            }
          }
        } finally {
          await reader.cancel().catch(() => undefined)
        }
      } catch (error) {
        if (signal.aborted) break
        if (error instanceof LinkSenseSessionExpiredError) throw error
        if (!(error instanceof DOMException && error.name === 'AbortError')) {
          onState('reconnecting', error instanceof Error ? error.message : String(error))
        }
      }
      try {
        await wait(reconnectDelay, signal)
      } catch {
        break
      }
      reconnectDelay = Math.min(reconnectDelay * 2, 15_000)
    }
    if (!signal.aborted) onState('stopped', null)
  }
}
