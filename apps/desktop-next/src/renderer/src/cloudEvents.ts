import { aiHarnessCapabilities, aiHarnessKindSchema, DEFAULT_AI_HARNESS, type AiHarnessKind } from '@linksense/shared'
import type {
  ConversationEvent,
  ConversationPlanReview,
  ConversationUserInputRequest,
} from '@linksense/shared'

import type { Message, Part } from '../../shared/protocol'
import type {
  LinkSenseCloudDetail,
  LinkSenseCloudFile,
  LinkSenseCloudMessage,
  LinkSenseConversationStatus,
} from '../../shared/linksense'
import { cloudFilePart } from './cloudFilePresentation.ts'

/** Stable UI sentinel; the renderer localizes it at display time. */
export const CLOUD_TASK_FAILED = 'cloud_task_failed'

export interface CloudTranscript {
  harness?: AiHarnessKind
  collaborationMode?: 'default' | 'plan'
  piSteerTurnId?: string | null
  messages: Message[]
  busy: boolean
  title: string | null
  status: LinkSenseConversationStatus | null
  activeTurnId: string | null
  error: string | null
  userInputRequests: ConversationUserInputRequest[]
  planReviews: ConversationPlanReview[]
}

export function cloudSteerTarget(transcript: CloudTranscript, harness: string | null): string | null {
  if (!transcript.busy || transcript.status !== 'running' || !transcript.activeTurnId) return null
  const agent = transcript.harness ?? aiHarnessKindSchema.safeParse(harness ?? DEFAULT_AI_HARNESS).data
  if (!agent || aiHarnessCapabilities(agent).steer !== 'native' ||
      (agent === 'pi' && transcript.piSteerTurnId !== transcript.activeTurnId) ||
      transcript.userInputRequests.some(request => request.status === 'pending' || request.status === 'answering') ||
      transcript.planReviews.some(review => review.status === 'pending' || review.status === 'preparing')) return null
  return transcript.activeTurnId
}

type EventRecord = {
  event_type: string
  turn_id?: string | null
  payload?: unknown
}

function messageFromCloud(
  message: LinkSenseCloudMessage,
  files: LinkSenseCloudFile[],
  agent: AiHarnessKind,
): Message {
  const attachments =
    message.role === 'user' && message.usage_type !== 'steer_current_turn'
      ? files.filter(
          file =>
            file.kind === 'attachment' &&
            file.turn_id !== null &&
            file.turn_id === message.turn_id,
        )
      : []
  const artifacts =
    message.role === 'assistant'
      ? files.filter(
          file =>
            file.kind === 'artifact' &&
            file.turn_id !== null &&
            file.turn_id === message.turn_id,
        )
      : []
  return {
    id: message.id,
    task_id: message.conversation_id,
    role: message.role,
    agent,
    parts: [
      ...(message.content_text
        ? [{ type: 'text' as const, text: message.content_text }]
        : []),
      ...attachments.map(file => cloudFilePart('cloud.attachment', file)),
      ...artifacts.map(file => cloudFilePart('cloud.artifact', file)),
    ],
    created_at: message.created_at,
    status: 'done',
  }
}

export function transcriptFromCloud(detail: LinkSenseCloudDetail): CloudTranscript {
  const harness = detail.conversation.ai_harness ?? DEFAULT_AI_HARNESS
  const files = detail.files ?? []
  const tools = new Map<string, Map<string, CloudTool>>()
  for (const event of detail.events ?? []) {
    if (!event.turn_id || event.visibility === 'internal_sanitized' ||
      (event.event_type !== 'conversation.tool.started' &&
      event.event_type !== 'conversation.tool.completed')) continue
    const byId = tools.get(event.turn_id) ?? new Map<string, CloudTool>()
    const tool = cloudTool(payloadRecord(event), event.event_type === 'conversation.tool.completed')
    if (tool) byId.set(tool.id, mergedTool(byId.get(tool.id), tool))
    tools.set(event.turn_id, byId)
  }
  const lastTurn = detail.turns.at(-1)
  const turns = new Map(detail.turns.map(turn => [turn.id, turn]))
  const running = lastTurn?.status === 'running' && detail.conversation.execution_status === 'running'
    ? lastTurn
    : null
  const finalAssistantByTurn = new Map<string, string>()
  for (const message of detail.messages) {
    if (message.role === 'assistant' && message.turn_id) {
      finalAssistantByTurn.set(message.turn_id, message.id)
    }
  }
  const messages = detail.messages.map(message => {
    const lastAnswer = message.role === 'assistant' && message.turn_id !== null &&
      finalAssistantByTurn.get(message.turn_id) === message.id
    const row = messageFromCloud(message, lastAnswer || message.role === 'user' ? files : [], harness)
    if (!lastAnswer || !message.turn_id) return row
    const recorded = tools.get(message.turn_id)
    if (recorded) row.parts.unshift(...recorded.values())
    const turn = turns.get(message.turn_id)
    if (turn?.status === 'interrupted') row.status = 'cancelled'
    if (turn?.status === 'failed') row.status = 'error'
    if (message.turn_id === running?.id) row.status = 'streaming'
    if (turn?.completed_at) {
      const duration = Date.parse(turn.completed_at) - Date.parse(turn.started_at)
      if (duration >= 0) row.duration_ms = duration
    }
    return row
  })
  // The stream resumes after lastEventId. Events already in the snapshot won't
  // replay when a task is reopened before the first assistant text is persisted.
  if (running && !finalAssistantByTurn.has(running.id)) {
    messages.push({
      id: 'cloud-live-' + running.id,
      task_id: detail.conversation.id,
      role: 'assistant',
      agent: harness,
      parts: Array.from(tools.get(running.id)?.values() ?? []),
      created_at: running.started_at,
      status: 'streaming',
    })
  }
  return {
    harness,
    collaborationMode: detail.conversation.collaboration_mode ?? 'default',
    // A status event alone can't identify a managed Goal, Plan or compaction.
    piSteerTurnId: harness === 'pi' && running?.task_kind === 'turn' &&
      running.collaboration_mode === 'default' && detail.conversation.collaboration_mode !== 'plan' &&
      !running.interruptRequested && !detail.hasActiveGoal && !detail.startingTurn &&
      !detail.conversation.modelLocked ? running.id : null,
    messages,
    busy:
      detail.conversation.execution_status === 'running' ||
      detail.conversation.execution_status === 'pending' ||
      detail.startingTurn !== null,
    title: detail.conversation.title,
    status: detail.conversation.execution_status,
    activeTurnId:
      detail.startingTurn?.id ??
      [...detail.turns].reverse().find(turn => turn.status === 'running')?.id ??
      null,
    error: lastTurn?.status === 'failed' && !detail.startingTurn ? lastTurn.error_message : null,
    userInputRequests: detail.userInputRequests,
    planReviews: detail.planReviews,
  }
}

function payloadRecord(event: EventRecord): Record<string, unknown> {
  return event.payload && typeof event.payload === 'object'
    ? event.payload as Record<string, unknown>
    : {}
}

function nativeEvent(event: EventRecord): {
  method: string
  params: Record<string, unknown>
  messageId: string | null
} | null {
  const payload = payloadRecord(event)
  if (payload.source !== 'codex_app_server') return null
  const params =
    payload.params && typeof payload.params === 'object'
      ? payload.params as Record<string, unknown>
      : {}
  const local =
    payload.local && typeof payload.local === 'object'
      ? payload.local as Record<string, unknown>
      : {}
  return {
    method: typeof payload.method === 'string' ? payload.method : event.event_type,
    params,
    messageId: typeof local.message_id === 'string' ? local.message_id : null,
  }
}

function streamingAssistant(messages: Message[]): number {
  return messages.findLastIndex(
    message => message.role === 'assistant' && message.status === 'streaming',
  )
}

function appendText(messages: Message[], index: number, delta: string): Message[] {
  const message = messages[index]
  if (!message || !delta) return messages
  const parts = message.parts.slice()
  // A tool is a chronological boundary: joining an earlier block hides the answer
  // in the work disclosure when the turn finishes.
  const tail = parts.at(-1)
  if (tail?.type === 'text') parts[parts.length - 1] = { ...tail, text: tail.text + delta }
  else parts.push({ type: 'text', text: delta })
  const next = messages.slice()
  next[index] = { ...message, parts }
  return next
}

function appendLiveAssistant(
  transcript: CloudTranscript,
  id: string,
  turnId: string | null,
  delta: string,
): CloudTranscript {
  const now = new Date().toISOString()
  const message: Message = {
    id,
    task_id: '',
    role: 'assistant',
    agent: transcript.harness ?? DEFAULT_AI_HARNESS,
    parts: delta ? [{ type: 'text', text: delta }] : [],
    created_at: now,
    status: 'streaming',
  }
  return {
    ...transcript,
    busy: true,
    activeTurnId: turnId ?? transcript.activeTurnId,
    messages: [...transcript.messages, message],
  }
}

function appendDelta(
  transcript: CloudTranscript,
  messageId: string | null,
  turnId: string | null,
  delta: string,
): CloudTranscript {
  const current = transcript.messages
  const direct = messageId
    ? current.findIndex(message => message.id === messageId)
    : -1
  const index = direct >= 0 ? direct : streamingAssistant(current)
  if (index < 0) {
    return appendLiveAssistant(
      transcript,
      messageId ?? `cloud-live-${turnId ?? 'turn'}`,
      turnId,
      delta,
    )
  }
  return {
    ...transcript,
    busy: true,
    activeTurnId: turnId ?? transcript.activeTurnId,
    messages: appendText(current, index, delta),
  }
}

type CloudTool = Extract<Part, { type: 'tool_call' }>

// Only the public tool summary belongs in a transcript. Never render the event payload.
function cloudTool(payload: Record<string, unknown>, completed: boolean): CloudTool | null {
  const itemId = typeof payload.item_id === 'string' ? payload.item_id : null
  if (!itemId) return null
  const action =
    typeof payload.capability_name === 'string'
      ? payload.capability_name
      : typeof payload.action === 'string'
        ? payload.action
        : ''
  const summary = typeof payload.safe_summary === 'string' ? payload.safe_summary : ''
  return {
    type: 'tool_call', id: itemId, title: action,
    kind: typeof payload.action === 'string' ? payload.action : 'tool',
    status: completed ? 'completed' : 'in_progress', output: summary,
  }
}

function mergedTool(previous: CloudTool | undefined, tool: CloudTool): CloudTool {
  if (!previous) return tool
  if (previous.status === 'completed') return previous
  return { ...tool, title: previous.title || tool.title, output: tool.output || previous.output }
}

function appendTool(transcript: CloudTranscript, tool: CloudTool, turnId: string | null): CloudTranscript {
  if (!transcript.busy || (turnId && transcript.activeTurnId && turnId !== transcript.activeTurnId)) return transcript
  const view = streamingAssistant(transcript.messages) < 0
    ? appendLiveAssistant(transcript, 'cloud-live-' + (turnId ?? 'turn'), turnId, '')
    : transcript
  const current = view.messages
  const index = streamingAssistant(current)
  const message = current[index]
  const parts = message.parts.slice()
  const toolIndex = parts.findIndex(
    part => part.type === 'tool_call' && part.id === tool.id,
  )
  if (toolIndex >= 0) {
    const part = parts[toolIndex]
    if (part.type === 'tool_call') parts[toolIndex] = mergedTool(part, tool)
  } else {
    parts.push(tool)
  }
  const messages = current.slice()
  messages[index] = { ...message, parts }
  return { ...view, messages }
}

function finishStreaming(transcript: CloudTranscript, status: Message['status']): CloudTranscript {
  const index = streamingAssistant(transcript.messages)
  if (index < 0) return transcript
  const messages = transcript.messages.slice()
  messages[index] = { ...messages[index], status }
  return { ...transcript, messages }
}

function terminalStatus(eventType: string): Message['status'] {
  if (eventType === 'conversation.interrupted') return 'cancelled'
  if (eventType === 'conversation.error') return 'error'
  return 'done'
}

export function applyCloudEvent(
  transcript: CloudTranscript,
  event: ConversationEvent,
): CloudTranscript {
  const record = event as unknown as EventRecord
  const payload = payloadRecord(record)
  const eventType = record.event_type

  if (eventType === 'conversation.message.delta') {
    return appendDelta(
      transcript,
      typeof payload.message_id === 'string' ? payload.message_id : null,
      record.turn_id ?? null,
      typeof payload.delta === 'string' ? payload.delta : '',
    )
  }

  if (eventType === 'conversation.message.completed') {
    const messageId = typeof payload.message_id === 'string' ? payload.message_id : null
    if (!messageId) return transcript
    const index = transcript.messages.findIndex(message => message.id === messageId)
    if (index < 0) return transcript
    const messages = transcript.messages.slice()
    messages[index] = { ...messages[index], status: 'done' }
    return { ...transcript, messages }
  }

  if (eventType === 'conversation.title.updated' && typeof payload.title === 'string') {
    return { ...transcript, title: payload.title }
  }

  if (eventType === 'conversation.status.changed') {
    const status =
      typeof payload.conversation_execution_status === 'string'
        ? payload.conversation_execution_status as LinkSenseConversationStatus
        : transcript.status
    const busy = status === 'running' || status === 'pending'
    return {
      ...transcript,
      status,
      busy,
      activeTurnId:
        typeof payload.turn_id === 'string'
          ? payload.turn_id
          : busy
            ? transcript.activeTurnId
            : null,
    }
  }

  if (eventType === 'conversation.tool.started' || eventType === 'conversation.tool.completed') {
    if (event.visibility === 'internal_sanitized') return transcript
    const tool = cloudTool(payload, eventType === 'conversation.tool.completed')
    return tool ? appendTool(transcript, tool, record.turn_id ?? null) : transcript
  }

  if (eventType === 'conversation.completed' ||
      eventType === 'conversation.interrupted' ||
      eventType === 'conversation.error') {
    return {
      ...finishStreaming(transcript, terminalStatus(eventType)),
      busy: false,
      activeTurnId: null,
      status:
        eventType === 'conversation.interrupted'
          ? 'interrupted'
          : eventType === 'conversation.error'
            ? 'failed'
            : 'completed',
      error:
        eventType === 'conversation.error'
          ? stringValue(payload.message_key) ??
            stringValue(payload.error_code) ??
            CLOUD_TASK_FAILED
          : transcript.error,
    }
  }

  const native = nativeEvent(record)
  if (!native) return transcript

  if (native.method === 'turn/started') {
    const turn =
      native.params.turn && typeof native.params.turn === 'object'
        ? native.params.turn as Record<string, unknown>
        : {}
    return {
      ...transcript,
      busy: true,
      status: 'running',
      activeTurnId:
        record.turn_id ?? stringValue(turn.id) ?? transcript.activeTurnId,
    }
  }

  if (native.method === 'item/agentMessage/delta' || native.method === 'item/plan/delta') {
    return appendDelta(
      transcript,
      native.messageId,
      record.turn_id ?? null,
      stringValue(native.params.delta) ?? '',
    )
  }

  if (native.method === 'item/completed') {
    const item =
      native.params.item && typeof native.params.item === 'object'
        ? native.params.item as Record<string, unknown>
        : {}
    if (item.type === 'agentMessage' || item.type === 'plan') {
      const messageId = native.messageId
      if (messageId) {
        const index = transcript.messages.findIndex(message => message.id === messageId)
        if (index >= 0) {
          const messages = transcript.messages.slice()
          messages[index] = { ...messages[index], status: 'done' }
          return { ...transcript, messages }
        }
      }
    }
    return transcript
  }

  if (native.method === 'turn/completed') {
    const turn =
      native.params.turn && typeof native.params.turn === 'object'
        ? native.params.turn as Record<string, unknown>
        : {}
    const status = stringValue(turn.status)
    return {
      ...finishStreaming(
        transcript,
        status === 'interrupted'
          ? 'cancelled'
          : status === 'failed'
            ? 'error'
            : 'done',
      ),
      busy: false,
      activeTurnId: null,
      status:
        status === 'interrupted'
          ? 'interrupted'
          : status === 'failed'
            ? 'failed'
            : 'completed',
    }
  }

  if (native.method === 'error') {
    return {
      ...transcript,
      busy: false,
      error: CLOUD_TASK_FAILED,
    }
  }

  return transcript
}

export function isCloudTerminalEvent(event: ConversationEvent): boolean {
  if (
    event.event_type === 'conversation.completed' ||
    event.event_type === 'conversation.interrupted' ||
    event.event_type === 'conversation.error'
  ) {
    return true
  }
  return nativeEvent(event as unknown as EventRecord)?.method === 'turn/completed'
}

export function isCloudAttentionEvent(event: ConversationEvent): boolean {
  return (
    event.event_type === 'conversation.user_input_request.updated' ||
    event.event_type === 'conversation.plan_review.updated' ||
    event.event_type === 'linksense/form/request'
  )
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}
