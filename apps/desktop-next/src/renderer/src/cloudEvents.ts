import { aiHarnessCapabilities, aiHarnessKindSchema, DEFAULT_AI_HARNESS, type AiHarnessKind } from '@linksense/shared'
import type {
  ConversationEvent,
  ConversationPlanReview,
  ConversationSessionStats,
  ConversationUserInputRequest,
} from '@linksense/shared'

import type { Message, Part } from '../../shared/protocol'
import type {
  CloudQueuedMessage,
  LinkSenseCloudConversation,
  LinkSenseCloudDetail,
  LinkSenseCloudFile,
  LinkSenseCloudMessage,
  LinkSenseCloudTurn,
  LinkSenseConversationStatus,
} from '../../shared/linksense'
import { failureText, safeFailureText } from '../../shared/failure-message.ts'
import { cloudFilePart } from './cloudFilePresentation.ts'
import { readCodexContextUsage, type ContextUsage } from './contextUsage.ts'
import { normalizeGoal, type TaskGoal } from './goalPresentation.ts'
import { preserveManualCloudTitle } from './taskStart.ts'

/** Stable UI sentinel; the renderer localizes it at display time. */
export const CLOUD_TASK_FAILED = 'cloud_task_failed'

export type CloudMessage = Message & { cloudTurnId?: string }

export function cloudOutputByTurn(outputs: ConversationSessionStats['turn_outputs']): ReadonlyMap<string, bigint> {
  const result = new Map<string, bigint>()
  for (const row of outputs ?? []) {
    result.set(row.turn_id, (result.get(row.turn_id) ?? 0n) + BigInt(row.output_tokens))
  }
  return result
}

export function cloudOutputByMessage(
  messages: readonly CloudMessage[], outputs: ReadonlyMap<string, bigint>,
): ReadonlyMap<string, bigint> | undefined {
  if (!outputs.size) return undefined
  const byTurn = new Map(outputs)
  const byMessage = new Map<string, bigint>()
  // One turn can contain multiple assistant messages. Put its total on the last reply only.
  for (let index = messages.length - 1; index >= 0 && byTurn.size; index--) {
    const message = messages[index]
    if (message.role !== 'assistant' || !message.cloudTurnId) continue
    const tokens = byTurn.get(message.cloudTurnId)
    if (tokens === undefined) continue
    byTurn.delete(message.cloudTurnId)
    byMessage.set(message.id, tokens)
  }
  return byMessage
}

type ContextUsageCursor = { sequence: number | null; observedAt: number }

export interface CloudTranscript {
  conversationId?: string
  projectId?: string | null
  turnModel?: string | null
  harness?: AiHarnessKind
  collaborationMode?: 'default' | 'plan'
  ordinarySteerTurnId?: string | null
  contextUsage?: ContextUsage | null
  contextUsageCursor?: ContextUsageCursor | null
  contextCompactedAt?: string | null
  contextCompactingTurnId?: string | null
  turns?: readonly LinkSenseCloudTurn[]
  messages: CloudMessage[]
  busy: boolean
  title: string | null
  title_source?: LinkSenseCloudConversation['title_source']
  status: LinkSenseConversationStatus | null
  activeTurnId: string | null
  error: string | null
  userInputRequests: ConversationUserInputRequest[]
  planReviews: ConversationPlanReview[]
  goal?: TaskGoal | null
  queuedMessages?: CloudQueuedMessage[]
}

export function cloudContextCompacting(transcript: CloudTranscript): boolean {
  return transcript.busy && transcript.activeTurnId !== null &&
    transcript.contextCompactingTurnId === transcript.activeTurnId
}

export function cloudSteerTarget(transcript: CloudTranscript, harness: string | null): string | null {
  if (!transcript.busy || transcript.status !== 'running' || !transcript.activeTurnId) return null
  const agent = transcript.harness ?? aiHarnessKindSchema.safeParse(harness ?? DEFAULT_AI_HARNESS).data
  if (!agent || aiHarnessCapabilities(agent).steer !== 'native' ||
      (agent !== 'codex' && transcript.ordinarySteerTurnId !== transcript.activeTurnId) ||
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
): CloudMessage {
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
    cloudTurnId: message.turn_id ?? undefined,
    role: message.role,
    agent,
    selected_capabilities: message.selected_capabilities,
    selected_knowledge_base_ids: message.selected_knowledge_base_ids,
    knowledge_citations: message.knowledge_citations,
    display: message.display,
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

export function cloudTurnDuration(turn: LinkSenseCloudTurn): number | null {
  const end = turn.completed_at ?? turn.interrupted_at
  if (!end) return null
  const duration = Date.parse(end) - Date.parse(turn.started_at)
  return duration >= 0 ? duration : null
}

function turnReply(
  message: CloudMessage,
  turn: LinkSenseCloudTurn | undefined,
  runningTurnId: string | undefined,
): CloudMessage {
  if (!turn) return message
  if (turn.id === runningTurnId) message.status = 'streaming'
  else if (turn.status === 'interrupted') message.status = 'cancelled'
  else if (turn.status === 'failed') {
    message.status = 'error'
    const reason = turn.error_message || turn.error_code
    if (reason) message.parts.push({ type: 'error', message: safeFailureText(reason) })
  }
  const duration = cloudTurnDuration(turn)
  if (duration !== null) message.duration_ms = duration
  return message
}

function cloudUsageReading(event: ConversationEvent, model?: string | null) {
  if (event.event_type !== 'thread/tokenUsage/updated' || event.visibility === 'internal_sanitized' || !event.turn_id) return null
  const contextUsage = readCodexContextUsage(event.payload.params)
  if (contextUsage === null) return null
  return {
    contextUsage: { ...contextUsage, ...(model && { model }) },
    contextUsageCursor: { sequence: event.sequence_no, observedAt: Date.parse(event.created_at) },
  }
}

function cloudCompaction(event: ConversationEvent): string | null {
  if (event.event_type !== 'item/completed' || !event.turn_id || event.visibility === 'internal_sanitized') return null
  return event.payload.params.item.type === 'contextCompaction' ? event.created_at : null
}

function isNewerContextReading(next: ContextUsageCursor, previous: ContextUsageCursor | null | undefined): boolean {
  if (!previous) return true
  if (next.sequence !== null && previous.sequence !== null) return next.sequence > previous.sequence
  return next.observedAt > previous.observedAt ||
    (next.observedAt === previous.observedAt && next.sequence !== null)
}

function sameCloudValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (typeof left !== typeof right || left === null || right === null) return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((value, index) => sameCloudValue(value, right[index]))
  }
  if (typeof left !== 'object') return false
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord).filter(key => leftRecord[key] !== undefined)
  const rightKeys = Object.keys(rightRecord).filter(key => rightRecord[key] !== undefined)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every(key => sameCloudValue(leftRecord[key], rightRecord[key]))
}

/** Keep settled rows referentially stable across detail refreshes that only changed another row. */
export function reuseCloudMessages(
  previous: readonly CloudMessage[] | undefined,
  next: readonly CloudMessage[],
): CloudMessage[] {
  if (!previous?.length) return next.slice()
  const byId = new Map(previous.map(message => [message.id, message]))
  return next.map(message => {
    const prior = byId.get(message.id)
    return prior && sameCloudValue(prior, message) ? prior : message
  })
}

export function transcriptFromCloud(detail: LinkSenseCloudDetail, previous?: CloudTranscript): CloudTranscript {
  const conversationId = detail.conversation.id
  const title = preserveManualCloudTitle(detail.conversation, previous?.conversationId === conversationId ? previous : undefined)
  const harness = detail.conversation.ai_harness ?? DEFAULT_AI_HARNESS
  const filesByTurn = new Map<string, LinkSenseCloudFile[]>()
  for (const file of detail.files ?? []) {
    if (!file.turn_id || file.conversation_id !== conversationId) continue
    const existing = filesByTurn.get(file.turn_id)
    if (existing) existing.push(file)
    else filesByTurn.set(file.turn_id, [file])
  }
  const tools = new Map<string, Map<string, CloudTool>>()
  const fileChanges = new Map<string, Map<string, CloudFileChange>>()
  const nativeParts = new Map<string, Map<string, Part>>()
  const lastTurn = detail.turns.at(-1)
  const running = lastTurn?.status === 'running' && detail.conversation.execution_status === 'running'
    ? lastTurn
    : null
  const activeTurnId = detail.startingTurn?.id ?? detail.turns.findLast(turn => turn.status === 'running')?.id ?? null
  const turns = new Map(detail.turns.map(turn => [turn.id, turn]))
  let lastContextReading: ReturnType<typeof cloudUsageReading> = null
  let goal = detail.goal !== undefined
    ? normalizeGoal(detail.goal)
    : previous?.conversationId === conversationId ? previous.goal ?? null : null
  let contextCompactedAt = previous?.conversationId === conversationId && (previous.harness ?? DEFAULT_AI_HARNESS) === harness
    ? previous.contextCompactedAt ?? null : null
  const compactingScope = running?.id === activeTurnId ? activeTurnId : null
  let contextCompactingTurnId = previous?.conversationId === conversationId &&
    (previous.harness ?? DEFAULT_AI_HARNESS) === harness &&
    previous.activeTurnId === compactingScope && previous.contextCompactingTurnId === compactingScope
    ? compactingScope : null
  for (const event of detail.events ?? []) {
    if (event.conversation_id === conversationId && event.visibility !== 'internal_sanitized' &&
        (event.event_type === 'thread/goal/updated' || event.event_type === 'thread/goal/cleared')) {
      const native = nativeEvent(event as unknown as EventRecord)
      if (native?.method === 'thread/goal/updated') goal = normalizeGoal(native.params.goal)
      else if (native?.method === 'thread/goal/cleared') goal = null
      continue
    }
    if (!event.turn_id || event.conversation_id !== conversationId ||
        event.visibility === 'internal_sanitized') continue
    if (event.event_type === 'thread/tokenUsage/updated') {
      if (harness !== 'codex' || turns.get(event.turn_id)?.conversation_id !== conversationId) continue
      const reading = cloudUsageReading(event, turns.get(event.turn_id)?.model)
      if (reading && isNewerContextReading(reading.contextUsageCursor, lastContextReading?.contextUsageCursor)) {
        lastContextReading = reading
      }
    } else if (event.event_type === 'conversation.tool.started' || event.event_type === 'conversation.tool.completed') {
      const byId = tools.get(event.turn_id) ?? new Map<string, CloudTool>()
      const tool = cloudTool(payloadRecord(event), event.event_type === 'conversation.tool.completed')
      if (tool) byId.set(tool.id, mergedTool(byId.get(tool.id), tool))
      tools.set(event.turn_id, byId)
    } else if (turns.has(event.turn_id)) {
      const native = nativeEvent(event as unknown as EventRecord)
      if (native?.method === 'turn/plan/updated') {
        const part = cloudPlanPart(native, event.turn_id)
        const id = part ? nativePartId(part) : null
        if (part && id) {
          const byId = nativeParts.get(event.turn_id) ?? new Map<string, Part>()
          byId.set(id, part)
          nativeParts.set(event.turn_id, byId)
        }
        continue
      }
      if (native && (native.method === 'item/started' || native.method === 'item/completed')) {
        const item = native.params.item && typeof native.params.item === 'object'
          ? native.params.item as Record<string, unknown>
          : null
        if (item?.type === 'contextCompaction') {
          if (harness === 'codex' && event.turn_id === compactingScope) {
            contextCompactingTurnId = native.method === 'item/started' ? event.turn_id : null
          }
          if (native.method === 'item/started') continue
        }
        if (item) {
          const part = nativeItemPart(item, native.method === 'item/completed')
          const id = part ? (nativePartId(part) ?? (typeof item.id === 'string' ? item.id : null)) : null
          if (part && id) {
            const byId = nativeParts.get(event.turn_id) ?? new Map<string, Part>()
            byId.set(id, part)
            nativeParts.set(event.turn_id, byId)
          }
        }
      }
      const at = harness === 'codex' ? cloudCompaction(event) : null
      if (at) {
        if (!contextCompactedAt || Date.parse(at) > Date.parse(contextCompactedAt)) contextCompactedAt = at
        continue
      }
      const change = reportedFileChange(event)
      if (!change) continue
      const byId = fileChanges.get(event.turn_id) ?? new Map<string, CloudFileChange>()
      byId.set(change.data.tool_call_id, change)
      fileChanges.set(event.turn_id, byId)
    }
  }
  const recordedParts = (turnId: string): Part[] => [
    ...(tools.get(turnId)?.values() ?? []),
    ...(fileChanges.get(turnId)?.values() ?? []),
    ...(nativeParts.get(turnId)?.values() ?? []),
  ]
  const finalAssistantByTurn = new Map<string, string>()
  const lastMessageByTurn = new Map<string, string>()
  for (const message of detail.messages) {
    if (!message.turn_id || message.conversation_id !== conversationId) continue
    lastMessageByTurn.set(message.turn_id, message.id)
    if (message.role === 'assistant') finalAssistantByTurn.set(message.turn_id, message.id)
  }
  // An edit can finish before the first assistant text, even if the turn is
  // stopped afterwards. Keep the changes next to that turn's prompt.
  const repliesWithoutText = new Map<string, CloudMessage>()
  const loadedTurns = new Set(detail.history?.turn_ids)
  for (const turn of detail.turns) {
    if (finalAssistantByTurn.has(turn.id)) continue
    const loaded = lastMessageByTurn.has(turn.id) || loadedTurns.has(turn.id)
    const artifacts = loaded
      ? filesByTurn.get(turn.id)?.filter(file => file.kind === 'artifact') ?? []
      : []
    const failed = loaded && turn.status === 'failed' && (turn.error_message || turn.error_code)
    if (!failed && turn.id !== running?.id && !fileChanges.has(turn.id) && !artifacts.length) continue
    repliesWithoutText.set(turn.id, turnReply({
      id: 'cloud-live-' + turn.id,
      task_id: conversationId,
      cloudTurnId: turn.id,
      role: 'assistant',
      agent: harness,
      parts: [...recordedParts(turn.id), ...artifacts.map(file => cloudFilePart('cloud.artifact', file))],
      created_at: turn.started_at,
      status: 'done',
    }, turn, running?.id))
  }
  const messages = detail.messages.flatMap(message => {
    const turnId = message.turn_id
    const lastAnswer = message.role === 'assistant' && turnId !== null &&
      finalAssistantByTurn.get(turnId) === message.id
    const files = turnId && (lastAnswer || message.role === 'user') ? filesByTurn.get(turnId) ?? [] : []
    const row = messageFromCloud(message, files, harness)
    if (!turnId) return [row]
    if (lastAnswer) {
      row.parts.unshift(...recordedParts(turnId))
      return [turnReply(row, turns.get(turnId), running?.id)]
    }
    const unanswered = repliesWithoutText.get(turnId)
    if (!unanswered || lastMessageByTurn.get(turnId) !== message.id) return [row]
    repliesWithoutText.delete(turnId)
    return [row, unanswered]
  })
  for (const unanswered of repliesWithoutText.values()) {
    messages.push(unanswered)
  }
  if (detail.history && repliesWithoutText.size > 0) {
    messages.sort((a, b) => (turns.get(a.cloudTurnId ?? '')?.sequence_no ?? 0) -
      (turns.get(b.cloudTurnId ?? '')?.sequence_no ?? 0))
  }
  const snapshot = detail.modelContextUsage
  let contextUsage: ContextUsage | null = lastContextReading?.contextUsage ?? null
  let contextUsageCursor: ContextUsageCursor | null = lastContextReading?.contextUsageCursor ?? null
  // The snapshot covers durable usage whose native event has not arrived yet
  // or has been paged out of conversation history.
  if (snapshot) {
    const observedAt = Date.parse(snapshot.updatedAt)
    if (Number.isFinite(observedAt) && (!contextUsageCursor || observedAt > contextUsageCursor.observedAt)) {
      const { model, measurementMethod, breakdown, usedTokens, modelContextWindow } = snapshot
      const request = harness !== 'codex' || model !== undefined || measurementMethod !== undefined || breakdown != null
      contextUsage = {
        usedTokens, modelContextWindow, breakdown: breakdown ?? null,
        ...(model && { model }), ...(measurementMethod && { measurementMethod }), ...(request && { request: true }),
      }
      contextUsageCursor = { sequence: null, observedAt }
    }
  }
  // An attention or terminal refresh can finish after an SSE usage update.
  if (previous?.conversationId === conversationId && (previous.harness ?? DEFAULT_AI_HARNESS) === harness &&
      previous.contextUsage && previous.contextUsageCursor &&
      (!contextUsageCursor || !isNewerContextReading(contextUsageCursor, previous.contextUsageCursor))) {
    // Details can name the settled model for a native reading that arrived before its turn.
    if (contextUsageCursor?.sequence != null && contextUsageCursor.sequence === previous.contextUsageCursor.sequence &&
        contextUsage?.model && !previous.contextUsage.model) {
      contextUsage = { ...previous.contextUsage, model: contextUsage.model }
    } else contextUsage = previous.contextUsage
    contextUsageCursor = previous.contextUsageCursor
  }
  return {
    conversationId,
    projectId: detail.conversation.project_id,
    turnModel: (running ?? lastTurn)?.model ?? null,
    harness,
    contextUsage,
    contextUsageCursor,
    contextCompactedAt,
    contextCompactingTurnId,
    turns: detail.turns,
    collaborationMode: detail.conversation.collaboration_mode ?? 'default',
    // A status event alone can't identify a managed Goal, Plan or compaction.
    ordinarySteerTurnId: running?.task_kind === 'turn' &&
      running.collaboration_mode === 'default' && detail.conversation.collaboration_mode !== 'plan' &&
      !running.interruptRequested && !detail.hasActiveGoal && !detail.startingTurn &&
      !detail.conversation.modelLocked ? running.id : null,
    messages: reuseCloudMessages(
      previous?.conversationId === conversationId && (previous.harness ?? DEFAULT_AI_HARNESS) === harness
        ? previous.messages
        : undefined,
      messages,
    ),
    busy: detail.startingTurn !== null || cloudExecutionBusy(detail.conversation.execution_status, detail.queuedMessages),
    title: title.title,
    title_source: title.title_source,
    status: detail.conversation.execution_status,
    activeTurnId,
    error: lastTurn?.status === 'failed' && !detail.startingTurn && lastTurn.error_message
      ? safeFailureText(lastTurn.error_message) : null,
    userInputRequests: detail.userInputRequests,
    planReviews: detail.planReviews,
    goal,
    ...(detail.queuedMessages ? { queuedMessages: detail.queuedMessages } : {}),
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

function nativeStatus(value: unknown, completed: boolean): string {
  if (completed) return value === 'failed' || value === 'error' ? 'failed' : 'completed'
  if (value === 'failed' || value === 'error') return 'failed'
  return 'in_progress'
}

/** Convert the public native activity projection into the desktop transcript contract. */
function nativeItemPart(item: Record<string, unknown>, completed: boolean): Part | null {
  const id = typeof item.id === 'string' ? item.id : null
  if (!id || typeof item.type !== 'string') return null
  if (item.type === 'agentMessage' || item.type === 'plan') return null
  if (item.type === 'reasoning') {
    const summary = Array.isArray(item.summary)
      ? item.summary.filter((value): value is string => typeof value === 'string').join('\n\n')
      : ''
    return summary ? { type: 'thought', text: summary } : null
  }
  if (item.type === 'subAgentActivity') {
    return {
      type: 'event',
      kind: 'agent.updated',
      data: {
        id: typeof item.agentKey === 'string' ? item.agentKey : id,
        name: typeof item.agentLabel === 'string' ? item.agentLabel : undefined,
        status: typeof item.kind === 'string' ? item.kind : undefined,
      },
    }
  }
  if (item.type === 'fileChange') return null
  let title = item.type
  let kind = 'other'
  if (item.type === 'commandExecution') {
    const command = typeof item.command === 'string' ? item.command : undefined
    return {
      type: 'tool_call', id, title: command ?? 'command', kind: 'execute',
      status: nativeStatus(item.status, completed),
      ...(command && { raw_input: { command } }),
    }
  } else if (item.type === 'webSearch') {
    kind = 'search'
    title = typeof item.query === 'string' ? item.query : 'web search'
  } else if (item.type === 'mcpToolCall') {
    const server = typeof item.server === 'string' ? item.server : 'MCP'
    const tool = typeof item.tool === 'string' ? item.tool : 'tool'
    title = `${server} · ${tool}`
  } else if (item.type === 'dynamicToolCall') {
    title = typeof item.tool === 'string' ? item.tool : 'dynamic tool'
  } else if (item.type === 'collabAgentToolCall') {
    title = typeof item.tool === 'string' ? item.tool : 'sub-agent'
  } else if (item.type === 'imageGeneration') {
    kind = 'view'
    title = 'image generation'
  } else if (item.type === 'imageView') {
    kind = 'view'
    title = typeof item.path === 'string' ? item.path : 'image'
  } else if (item.type === 'sleep') {
    title = 'sleep'
  } else if (item.type === 'contextCompaction') {
    return { type: 'tool_call', id, title: 'context compaction', kind: 'compaction', status: completed ? 'completed' : 'in_progress', _meta: { contextCompaction: true } }
  }
  return { type: 'tool_call', id, title, kind, status: nativeStatus(item.status, completed) }
}

function cloudPlanPart(
  native: { params: Record<string, unknown> },
  turnId: string | null | undefined,
): Part | null {
  if (!Array.isArray(native.params.plan)) return null
  const entries: { step: string; status: string }[] = []
  for (const item of native.params.plan.slice(0, 200)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const step = (item as Record<string, unknown>).step
    const status = (item as Record<string, unknown>).status
    if (typeof step !== 'string' || !step.trim()) continue
    entries.push({
      step: step.replace(/\s+/g, ' ').trim().slice(0, 2_000),
      status: typeof status === 'string' ? status : 'unknown',
    })
  }
  return {
    type: 'event',
    kind: 'plan',
    data: { id: `cloud-plan:${turnId ?? 'turn'}`, entries },
  }
}

function nativePartId(part: Part): string | null {
  if (part.type === 'tool_call') return part.id
  if (part.type === 'event' && (part.kind === 'agent.updated' || part.kind === 'plan') &&
      part.data && typeof part.data === 'object' && 'id' in part.data && typeof part.data.id === 'string') {
    return part.data.id
  }
  return null
}

function streamingAssistant(messages: Message[]): number {
  return messages.findLastIndex(
    message => message.role === 'assistant' && message.status === 'streaming',
  )
}

function appendText(messages: CloudMessage[], index: number, delta: string, turnId: string | null): CloudMessage[] {
  const message = messages[index]
  if (!message || !delta) return messages
  const parts = message.parts.slice()
  // A tool is a chronological boundary: joining an earlier block hides the answer
  // in the work disclosure when the turn finishes.
  const tail = parts.at(-1)
  if (tail?.type === 'text') parts[parts.length - 1] = { ...tail, text: tail.text + delta }
  else parts.push({ type: 'text', text: delta })
  const next = messages.slice()
  next[index] = { ...message, parts, cloudTurnId: message.cloudTurnId ?? turnId ?? undefined }
  return next
}

function appendLiveAssistant(
  transcript: CloudTranscript,
  id: string,
  turnId: string | null,
  delta: string,
): CloudTranscript {
  const now = new Date().toISOString()
  const message: CloudMessage = {
    id,
    task_id: transcript.conversationId ?? '',
    cloudTurnId: turnId ?? undefined,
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
    messages: appendText(current, index, delta, turnId),
  }
}

type CloudFileChange = {
  type: 'event'
  kind: 'file.change'
  data: {
    schema_version: 1
    tool_call_id: string
    files: { path: string; operation: 'add' | 'delete' | 'update' }[]
  }
}

function reportedFileChange(event: ConversationEvent): CloudFileChange | null {
  if (event.event_type !== 'item/completed' || event.visibility === 'internal_sanitized') return null
  // The validated public Codex event deliberately only provides path and operation.
  const { item } = event.payload.params
  if (item.type !== 'fileChange' || item.status !== 'completed') return null
  const files = item.changes.flatMap(change => change.path
    ? [{ path: change.path, operation: change.kind.type }]
    : [])
  return files.length ? {
    type: 'event', kind: 'file.change', data: { schema_version: 1, tool_call_id: item.id, files },
  } : null
}

function fileChangeItemId(part: Part): unknown {
  if (part.type !== 'event' || part.kind !== 'file.change') return undefined
  const data = part.data
  return data && typeof data === 'object' && 'tool_call_id' in data ? data.tool_call_id : undefined
}

function appendFileChange(transcript: CloudTranscript, event: ConversationEvent, change: CloudFileChange): CloudTranscript {
  const turnId = event.turn_id
  if (!turnId || !transcript.busy || transcript.activeTurnId !== turnId) return transcript
  const conversationId = transcript.conversationId ?? transcript.messages.findLast(message => message.task_id)?.task_id
  if (conversationId && conversationId !== event.conversation_id) return transcript
  let index = -1
  for (let at = transcript.messages.length - 1; at >= 0; at -= 1) {
    const message = transcript.messages[at]
    if (message.cloudTurnId && message.cloudTurnId !== turnId) break
    if (message.role !== 'assistant' || (!message.cloudTurnId && message.status !== 'streaming')) continue
    if (message.parts.some(part => fileChangeItemId(part) === change.data.tool_call_id)) return transcript
    if (index < 0) index = at
  }
  const view = index >= 0 ? transcript
    : appendLiveAssistant({ ...transcript, conversationId: event.conversation_id }, 'cloud-live-' + turnId, turnId, '')
  if (index < 0) index = view.messages.length - 1
  const messages = view.messages.slice()
  const message = messages[index]
  const parts = message.parts.slice()
  // Prepending metadata preserves the contiguous text block that future deltas extend.
  const afterPriorChanges = parts.findLastIndex(part => fileChangeItemId(part) !== undefined) + 1
  parts.splice(afterPriorChanges, 0, change)
  messages[index] = { ...message, task_id: event.conversation_id, cloudTurnId: turnId, parts }
  return { ...view, messages }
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
    status: !completed ? 'in_progress'
      : payload.tool_outcome === 'failed' || payload.tool_outcome === 'denied' ? payload.tool_outcome
        : 'completed',
    output: summary,
  }
}

function mergedTool(previous: CloudTool | undefined, tool: CloudTool): CloudTool {
  if (!previous) return tool
  if (previous.status !== 'in_progress' && (tool.status === 'in_progress' || tool.status === 'completed')) return previous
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

function appendNativePart(transcript: CloudTranscript, part: Part, turnId: string | null): CloudTranscript {
  if (!transcript.busy || (turnId && transcript.activeTurnId && turnId !== transcript.activeTurnId)) return transcript
  const view = streamingAssistant(transcript.messages) < 0
    ? appendLiveAssistant(transcript, 'cloud-live-' + (turnId ?? 'turn'), turnId, '')
    : transcript
  const index = streamingAssistant(view.messages)
  if (index < 0) return view
  const current = view.messages[index]
  const parts = current.parts.slice()
  const id = nativePartId(part)
  const existing = id ? parts.findIndex(candidate => nativePartId(candidate) === id) : -1
  if (existing >= 0) parts[existing] = part
  else parts.push(part)
  const messages = view.messages.slice()
  messages[index] = { ...current, parts }
  return { ...view, messages }
}

function finishStreaming(transcript: CloudTranscript, status: Message['status'], error?: string | null): CloudTranscript {
  const index = streamingAssistant(transcript.messages)
  if (index < 0) return transcript
  const messages = transcript.messages.slice()
  const message = { ...messages[index], status }
  if (status === 'error' && error && error !== CLOUD_TASK_FAILED)
    message.parts = [...message.parts, { type: 'error', message: error }]
  messages[index] = message
  return { ...transcript, messages }
}

function terminalStatus(eventType: string): Message['status'] {
  if (eventType === 'conversation.interrupted') return 'cancelled'
  if (eventType === 'conversation.error') return 'error'
  return 'done'
}

function isTerminalTurnStatus(status: unknown): status is 'completed' | 'failed' | 'interrupted' {
  return status === 'completed' || status === 'failed' || status === 'interrupted'
}

export function cloudExecutionBusy(status: LinkSenseConversationStatus, queue: CloudTranscript['queuedMessages']): boolean {
  return status === 'running' ||
    (status === 'pending' && (queue === undefined || queue[0]?.status === 'waiting_previous_turn'))
}

function finishCloudTurn(
  transcript: CloudTranscript,
  turnId: string | null | undefined,
  status: LinkSenseConversationStatus,
  messageStatus: Message['status'],
  error = transcript.error,
): CloudTranscript {
  if (turnId && transcript.activeTurnId && turnId !== transcript.activeTurnId) return transcript
  const nextStatus = status !== 'running' && transcript.queuedMessages?.[0]?.status === 'waiting_previous_turn'
    ? 'pending'
    : status
  return {
    ...finishStreaming(transcript, messageStatus, error),
    status: nextStatus,
    busy: cloudExecutionBusy(nextStatus, transcript.queuedMessages),
    activeTurnId: null,
    contextCompactingTurnId: null,
    error,
  }
}

export function applyCloudEvent(
  transcript: CloudTranscript,
  event: ConversationEvent,
): CloudTranscript {
  if (event.event_type === 'thread/tokenUsage/updated') {
    if (transcript.conversationId !== event.conversation_id ||
        (transcript.harness ?? DEFAULT_AI_HARNESS) !== 'codex') return transcript
    const reading = cloudUsageReading(event, transcript.turns?.find(turn => turn.id === event.turn_id)?.model)
    return reading && isNewerContextReading(reading.contextUsageCursor, transcript.contextUsageCursor)
      ? { ...transcript, ...reading }
      : transcript
  }
  if (event.event_type === 'item/completed' && transcript.conversationId === event.conversation_id &&
      (transcript.harness ?? DEFAULT_AI_HARNESS) === 'codex') {
    const at = cloudCompaction(event)
    if (at) {
      const next = {
        ...transcript,
        contextCompactingTurnId: transcript.contextCompactingTurnId === event.turn_id
          ? null : transcript.contextCompactingTurnId,
      }
      if (!transcript.contextCompactedAt || Date.parse(at) > Date.parse(transcript.contextCompactedAt)) {
        next.contextCompactedAt = at
      }
      return next
    }
  }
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
    if (transcript.title_source === 'manual') return transcript
    return { ...transcript, title: payload.title, title_source: 'generated' }
  }

  if (event.event_type === 'conversation.status.changed') {
    const { conversation_execution_status: status, turn_id: turnId, turn_status: turnStatus } = event.payload
    if (isTerminalTurnStatus(turnStatus)) {
      if (transcript.activeTurnId && turnId !== transcript.activeTurnId) return transcript
      return finishCloudTurn(transcript, turnId, status,
        turnStatus === 'interrupted' ? 'cancelled' : turnStatus === 'failed' ? 'error' : 'done')
    }
    const busy = cloudExecutionBusy(status, transcript.queuedMessages)
    const activeTurnId = busy ? turnId ?? transcript.activeTurnId : null
    return {
      ...transcript,
      status,
      busy,
      activeTurnId,
      error: activeTurnId && activeTurnId !== transcript.activeTurnId ? null : transcript.error,
      contextCompactingTurnId: activeTurnId === transcript.contextCompactingTurnId ? activeTurnId : null,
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
    return finishCloudTurn(transcript, record.turn_id,
      eventType === 'conversation.interrupted' ? 'interrupted' : eventType === 'conversation.error' ? 'failed' : 'completed',
      terminalStatus(eventType),
      eventType === 'conversation.error'
        ? transcript.error ?? (event.visibility === 'internal_sanitized' ? CLOUD_TASK_FAILED
          : safeFailureText(failureText(payload)) || CLOUD_TASK_FAILED)
        : transcript.error,
    )
  }

  const native = nativeEvent(record)
  if (!native) return transcript

  if (native.method === 'thread/goal/updated') {
    const goal = normalizeGoal(native.params.goal)
    return goal ? { ...transcript, goal } : transcript
  }

  if (native.method === 'thread/goal/cleared') {
    return { ...transcript, goal: null }
  }

  if (native.method === 'turn/plan/updated') {
    const part = cloudPlanPart(native, record.turn_id ?? transcript.activeTurnId)
    return part ? appendNativePart(transcript, part, record.turn_id ?? null) : transcript
  }

  if (native.method === 'turn/started') {
    const turn =
      native.params.turn && typeof native.params.turn === 'object'
        ? native.params.turn as Record<string, unknown>
        : {}
    return {
      ...transcript,
      busy: true,
      status: 'running',
      error: null,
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

  if (native.method === 'item/started') {
    const item = native.params.item && typeof native.params.item === 'object'
      ? native.params.item as Record<string, unknown>
      : null
    if (item?.type === 'contextCompaction') {
      return (transcript.harness ?? DEFAULT_AI_HARNESS) === 'codex' &&
        event.visibility !== 'internal_sanitized' && event.conversation_id === transcript.conversationId &&
        transcript.busy && event.turn_id && event.turn_id === transcript.activeTurnId
        ? { ...transcript, contextCompactingTurnId: event.turn_id }
        : transcript
    }
    const part = item ? nativeItemPart(item, false) : null
    return part ? appendNativePart(transcript, part, record.turn_id ?? null) : transcript
  }

  if (native.method === 'item/completed') {
    const item = native.params.item && typeof native.params.item === 'object'
      ? native.params.item as Record<string, unknown>
      : null
    if (item?.type === 'contextCompaction') return transcript
    const part = item ? nativeItemPart(item, true) : null
    const updated = part ? appendNativePart(transcript, part, record.turn_id ?? null) : transcript
    const change = reportedFileChange(event)
    if (change) return appendFileChange(updated, event, change)
    const completedItem = item ?? {}
    if (completedItem.type === 'agentMessage' || completedItem.type === 'plan') {
      const messageId = native.messageId
      if (messageId) {
        const index = updated.messages.findIndex(message => message.id === messageId)
        if (index >= 0) {
          const messages = updated.messages.slice()
          messages[index] = { ...messages[index], status: 'done' }
          return { ...updated, messages }
        }
      }
    }
    return updated
  }

  if (native.method === 'turn/completed') {
    const turn =
      native.params.turn && typeof native.params.turn === 'object'
        ? native.params.turn as Record<string, unknown>
        : {}
    const status = turn.status === 'interrupted' || turn.status === 'failed' ? turn.status : 'completed'
    const reason = status === 'failed' && event.visibility !== 'internal_sanitized'
      ? safeFailureText(failureText(turn.error)) : null
    return finishCloudTurn(transcript, record.turn_id, status,
      status === 'interrupted' ? 'cancelled' : status === 'failed' ? 'error' : 'done',
      reason || transcript.error)
  }

  if (native.method === 'error') {
    if (event.visibility === 'internal_sanitized' || native.params.willRetry === true ||
        (transcript.activeTurnId && record.turn_id !== transcript.activeTurnId)) return transcript
    return {
      ...transcript,
      busy: false,
      error: safeFailureText(failureText(native.params.error)) || CLOUD_TASK_FAILED,
    }
  }

  return transcript
}

/**
 * Durable harnesses can retract a streamed draft and replace it with an
 * authoritative `conversation.message.completed` row that has a new message id
 * and no inline text. Detect that case so the workspace reloads the persisted
 * message instead of keeping the stale draft.
 */
export function cloudEventNeedsAuthoritativeRefresh(
  transcript: CloudTranscript,
  event: ConversationEvent,
): boolean {
  if (transcript.conversationId && transcript.conversationId !== event.conversation_id) return false
  if (event.event_type === 'conversation.status.changed' && event.payload.turn_status === 'running' &&
      transcript.queuedMessages?.[0]?.status === 'waiting_previous_turn') return true
  if (event.event_type !== 'conversation.message.completed') return false
  const payload = payloadRecord(event as unknown as EventRecord)
  if (payload.role !== 'assistant') return false
  const messageId = typeof payload.message_id === 'string' ? payload.message_id : null
  return messageId !== null && !transcript.messages.some(message => message.id === messageId)
}

export function isCloudTerminalEvent(event: ConversationEvent): boolean {
  if (
    event.event_type === 'conversation.completed' ||
    event.event_type === 'conversation.interrupted' ||
    event.event_type === 'conversation.error'
  ) {
    return true
  }
  if (event.event_type === 'conversation.status.changed') return isTerminalTurnStatus(event.payload.turn_status)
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
