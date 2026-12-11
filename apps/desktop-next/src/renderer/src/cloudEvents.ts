import type {
  ConversationEvent,
  ConversationPlanReview,
  ConversationUserInputRequest,
} from '@linksense/shared'

import type { Message } from '../../shared/protocol'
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
  messages: Message[]
  busy: boolean
  title: string | null
  status: LinkSenseConversationStatus | null
  activeTurnId: string | null
  error: string | null
  userInputRequests: ConversationUserInputRequest[]
  planReviews: ConversationPlanReview[]
}

type EventRecord = {
  event_type: string
  turn_id?: string | null
  payload?: unknown
}

function messageFromCloud(
  message: LinkSenseCloudMessage,
  files: LinkSenseCloudFile[],
): Message {
  const attachments =
    message.role === 'user'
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
    agent: 'codex',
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
  const files = detail.files ?? []
  const finalAssistantByTurn = new Map<string, string>()
  for (const message of detail.messages) {
    if (message.role === 'assistant' && message.turn_id) {
      finalAssistantByTurn.set(message.turn_id, message.id)
    }
  }
  return {
    messages: detail.messages.map((message) => {
      const messageFiles =
        message.role === 'assistant' &&
        message.turn_id &&
        finalAssistantByTurn.get(message.turn_id) === message.id
          ? files
          : files.filter(file => file.kind === 'attachment')
      return messageFromCloud(message, messageFiles)
    }),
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
    error:
      [...detail.turns]
        .reverse()
        .find(turn => turn.status === 'failed')?.error_message ?? null,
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
  const textIndex = parts.findLastIndex(part => part.type === 'text')
  if (textIndex === -1) {
    parts.push({ type: 'text', text: delta })
  } else {
    const part = parts[textIndex]
    if (part.type === 'text') {
      parts[textIndex] = { ...part, text: part.text + delta }
    }
  }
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
    agent: 'codex',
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

function appendTool(
  transcript: CloudTranscript,
  payload: Record<string, unknown>,
  completed: boolean,
): CloudTranscript {
  const itemId = typeof payload.item_id === 'string' ? payload.item_id : null
  if (!itemId) return transcript
  const action =
    typeof payload.capability_name === 'string'
      ? payload.capability_name
      : typeof payload.action === 'string'
        ? payload.action
        : ''
  const summary = typeof payload.safe_summary === 'string' ? payload.safe_summary : ''
  const current = transcript.messages
  const index = streamingAssistant(current)
  if (index < 0) return transcript
  const message = current[index]
  const parts = message.parts.slice()
  const toolIndex = parts.findIndex(
    part => part.type === 'tool_call' && part.id === itemId,
  )
  if (toolIndex >= 0) {
    const part = parts[toolIndex]
    if (part.type === 'tool_call') {
      parts[toolIndex] = {
        ...part,
        status: completed ? 'completed' : part.status,
        output: summary || part.output,
      }
    }
  } else {
    parts.push({
      type: 'tool_call',
      id: itemId,
      title: action,
      kind: typeof payload.action === 'string' ? payload.action : 'tool',
      status: completed ? 'completed' : 'running',
      output: summary,
    })
  }
  const messages = current.slice()
  messages[index] = { ...message, parts }
  return { ...transcript, messages }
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
    return appendTool(
      transcript,
      payload,
      eventType === 'conversation.tool.completed',
    )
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
