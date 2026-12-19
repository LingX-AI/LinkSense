import type { TFunction } from 'i18next'

import { localToolKind, type Part } from '../../shared/protocol.ts'

export interface AssistantPartPresentation {
  workParts: Part[]
  visibleParts: Part[]
}

export type ToolPart = Extract<Part, { type: 'tool_call' }>
export type WorkNarrativePart = Extract<
  Part,
  { type: 'text' } | { type: 'error' }
>
export type WorkStatusPart = Extract<Part, { type: 'thought' }>

export type ToolActivityKind =
  | 'read'
  | 'search'
  | 'view'
  | 'edit'
  | 'load'
  | 'execute'
  | 'compaction'
  | 'other'

export interface WorkActivity {
  kind: ToolActivityKind
  tools: ToolPart[]
  label: string
}

export type WorkTimelineEntry =
  | { type: 'narrative'; part: WorkNarrativePart; partIndex: number }
  | { type: 'activity'; activity: WorkActivity; partIndex: number }

export function isContextCompaction(part: Part): boolean {
  return (
    part.type === 'tool_call' &&
    part._meta != null &&
    Object.prototype.hasOwnProperty.call(part._meta, 'contextCompaction')
  )
}

export function contextCompactionLabel(part: ToolPart, t: TFunction): string {
  return part.status === 'pending' || part.status === 'in_progress'
    ? t('chat.activity.compaction.active')
    : t('chat.activity.compaction.done')
}

export function shouldExposeToolOutput(part: ToolPart): boolean {
  return !isContextCompaction(part) && Boolean(part.output)
}

export function isToolActive(part: ToolPart): boolean {
  return part.status === 'pending' || part.status === 'in_progress'
}

export function hasActiveTool(parts: Part[]): boolean {
  return parts.some((part) => part.type === 'tool_call' && isToolActive(part))
}

/** Only the newest live tool owns the activity treatment, even if older statuses arrive late. */
export function latestActiveToolId(parts: Part[]): string | null {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]
    if (part.type === 'tool_call' && isToolActive(part)) return part.id
  }
  return null
}

/**
 * Keep the most recent tool visually live while the agent consumes its result. A newer
 * thought, commentary, or error takes ownership immediately; event parts are display-only
 * metadata and do not end the activity.
 */
export function latestLiveToolId(parts: Part[], streaming: boolean): string | null {
  if (!streaming) return null
  const activeToolId = latestActiveToolId(parts)
  if (activeToolId) return activeToolId
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]
    if (part.type === 'event' || part.type === 'image' || part.type === 'file') continue
    return part.type === 'tool_call' ? part.id : null
  }
  return null
}

/** Codex Desktop surfaces only the current reasoning summary as transient activity text. */
export function latestLiveReasoning(parts: Part[], streaming: boolean): WorkStatusPart | null {
  if (!streaming) return null
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]
    if (part.type === 'event' || part.type === 'image' || part.type === 'file') continue
    return part.type === 'thought' && part.text.trim() ? part : null
  }
  return null
}

export function toolActivityKind(part: ToolPart): ToolActivityKind {
  if (isContextCompaction(part)) return 'compaction'
  const kind = part.kind.toLowerCase()
  const title = part.title.trim().toLowerCase()
  if (kind === 'execute' || kind === 'edit' || kind === 'read' || kind === 'search') return kind
  if (kind === 'other') {
    const native = localToolKind(title)
    if (native !== 'other') return native
  }
  if (kind.includes('search') || /^(search|find|grep|rg)\b/.test(title)) return 'search'
  if (kind.includes('image') || /^(view|inspect).*(image|screenshot)/.test(title)) return 'view'
  if (kind.includes('read') || /^(read|open)\b/.test(title)) return 'read'
  if (kind.includes('edit') || /^(edit|write|create|patch|update)\b/.test(title)) return 'edit'
  if (kind.includes('load') || /^load(ed|ing)?\b/.test(title)) return 'load'
  return 'other'
}

function activityPhrase(
  kind: ToolActivityKind,
  count: number,
  active: boolean,
  t: TFunction,
): string {
  const state = active ? 'active' : 'done'
  switch (kind) {
    case 'read':
      return t(`chat.activity.read.${state}`, { count })
    case 'search':
      return active
        ? t('chat.activity.search.active')
        : t('chat.activity.search.done', { count })
    case 'view':
      return t(`chat.activity.view.${state}`, { count })
    case 'edit':
      return t(`chat.activity.edit.${state}`, { count })
    case 'load':
      return t(`chat.activity.load.${state}`, { count })
    case 'execute':
      return t(`chat.activity.execute.${state}`, { count })
    case 'compaction':
      return t('chat.activity.compaction.done')
    case 'other':
      return t(`chat.activity.other.${state}`, { count })
  }
}

export function describeToolGroup(tools: ToolPart[], t: TFunction): string {
  const order: ToolActivityKind[] = []
  const counts = new Map<ToolActivityKind, number>()
  for (const tool of tools) {
    const kind = toolActivityKind(tool)
    if (!counts.has(kind)) order.push(kind)
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  return order
    .map((kind, index) => {
      const matchingTools = tools.filter((tool) => toolActivityKind(tool) === kind)
      const active = matchingTools.some(isToolActive)
      const phrase = activityPhrase(kind, counts.get(kind) ?? 0, active, t)
      return index === 0 ? phrase : phrase[0].toLowerCase() + phrase.slice(1)
    })
    .join(t('chat.activity.separator'))
}

/** Prefer semantic ACP titles, but keep raw shell commands inside the disclosure. */
export function liveActivityLabel(
  tools: ToolPart[],
  activeToolId: string | null,
  t: TFunction,
): string {
  const activeTool = tools.find((tool) => tool.id === activeToolId)
  const title = activeTool?.title.trim()
  return activeTool && toolActivityKind(activeTool) !== 'execute' && title && title !== activeTool.id
    ? title
    : describeToolGroup(tools, t)
}

/**
 * Build the disclosure in transport order. Codex groups only adjacent, groupable tool
 * events; prose, reasoning summaries, errors, and compaction markers are boundaries.
 */
export function buildWorkTimeline(parts: Part[], t: TFunction): WorkTimelineEntry[] {
  const entries: WorkTimelineEntry[] = []
  let pendingTools: ToolPart[] = []
  let pendingIndex = -1

  const flushTools = () => {
    if (pendingTools.length === 0) return
    entries.push({
      type: 'activity',
      activity: {
        kind: toolActivityKind(pendingTools[0]),
        tools: pendingTools,
        label: describeToolGroup(pendingTools, t),
      },
      partIndex: pendingIndex,
    })
    pendingTools = []
    pendingIndex = -1
  }

  parts.forEach((part, partIndex) => {
    if (part.type === 'tool_call' && !isContextCompaction(part)) {
      if (pendingTools.length === 0) pendingIndex = partIndex
      pendingTools.push(part)
      return
    }
    // Stored-only event parts are not rows and must not split adjacent tools.
    if (part.type === 'event') return

    flushTools()
    if (part.type === 'tool_call') {
      entries.push({
        type: 'activity',
        activity: {
          kind: 'compaction',
          tools: [part],
          label: contextCompactionLabel(part, t),
        },
        partIndex,
      })
      return
    }
    // Reasoning summaries are transient status, not durable activity rows.
    if (part.type === 'thought') return
    if (part.type === 'text' || part.type === 'error') {
      entries.push({ type: 'narrative', part, partIndex })
    }
  })
  flushTools()
  return entries
}

/** Reveal bursty provider deltas over a few frames without falling far behind. */
export function streamingRevealStep(current: string, target: string): string {
  if (!target.startsWith(current)) return target
  const remaining = target.length - current.length
  if (remaining <= 2) return target
  // Bound the visible backlog, including when restoring a partially streamed response.
  if (remaining > 1024) return target
  const step = Math.max(4, Math.ceil(remaining * 0.6))
  let end = Math.min(target.length, current.length + step)
  const previous = target.charCodeAt(end - 1)
  const next = target.charCodeAt(end)
  if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end += 1
  return target.slice(0, end)
}

/** A live Part can already contain many batched IPC deltas on its first React commit. */
export function initialStreamingText(text: string, live: boolean): string {
  return live ? '' : text
}

/** React Strict Mode replays effects; release the handle as well as cancelling the frame. */
export function cancelStreamingFrame(
  frame: { current: number | null },
  cancelFrame: (id: number) => void,
): void {
  if (frame.current !== null) cancelFrame(frame.current)
  frame.current = null
}

/** Keep completed Markdown blocks stable; the unfinished tail is the only hot render region. */
export function splitStableStreamingText(text: string): { stable: string; tail: string } {
  let fence: string | null = null
  let offset = 0
  let stableEnd = 0
  for (const line of text.split(/(?<=\n)/)) {
    const trimmed = line.trimStart()
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      if (fence == null) fence = marker
      else if (marker.startsWith(fence) && !trimmed.slice(marker.length).trim()) fence = null
    }
    offset += line.length
    if (fence == null && /^\s*$/.test(line) && line.includes('\n')) stableEnd = offset
  }
  return { stable: text.slice(0, stableEnd), tail: text.slice(stableEnd) }
}

export function formatWorkDuration(durationMs: number, t: TFunction): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000))
  if (totalSeconds < 1) return t('chat.duration.lessThanSecond')
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes === 0) return t('chat.duration.seconds', { seconds })
  return seconds === 0
    ? t('chat.duration.minutes', { minutes })
    : t('chat.duration.minutesSeconds', { minutes, seconds })
}

export function summarizeWorkDetails(
  durationMs: number | null | undefined,
  streaming: boolean,
  t: TFunction,
): string {
  if (durationMs == null) {
    return streaming ? t('chat.work.working') : t('chat.work.worked')
  }
  return streaming
    ? t('chat.work.workingFor', {
        duration: formatWorkDuration(durationMs, t),
      })
    : t('chat.work.workedFor', {
        duration: formatWorkDuration(durationMs, t),
      })
}

export function shouldShowWorkStatus(workParts: Part[], streaming: boolean): boolean {
  return streaming || workParts.length > 0
}

/** "Thinking…" is a brief empty-state fallback, never a sibling of real activity. */
export function shouldShowThinking(parts: Part[], streaming: boolean): boolean {
  if (!streaming) return false
  return !parts.some((part) => {
    if (part.type === 'text' || part.type === 'thought') return Boolean(part.text.trim())
    return part.type === 'tool_call' || part.type === 'error'
  })
}

export function textPhase(part: Part): string | null {
  if (part.type !== 'text' || part._meta == null) return null
  const codex = part._meta.codex
  if (typeof codex !== 'object' || codex == null || Array.isArray(codex)) return null
  const phase = (codex as Record<string, unknown>).phase
  return typeof phase === 'string' ? phase : null
}

/** Use provider phase metadata when available; otherwise retain the legacy live fallback. */
export function partitionAssistantParts(
  allParts: Part[],
  streaming: boolean,
): AssistantPartPresentation {
  // Event parts (plan, usage, commands, …) are stored but not presented yet; they must not
  // count as visible content or end the Thinking state.
  const parts = allParts.filter((part) => part.type !== 'event')
  const finalAnswerIndex = parts.findIndex((part) => textPhase(part) === 'final_answer')
  if (finalAnswerIndex >= 0) {
    return {
      workParts: parts.slice(0, finalAnswerIndex).filter(part => part.type !== 'error'),
      visibleParts: parts.filter((part, index) =>
        part.type === 'error' || (index >= finalAnswerIndex && part.type !== 'thought')),
    }
  }
  if (streaming) {
    // Codex labels its prose phases. Keep commentary and activities in one live,
    // chronological disclosure until the final-answer phase begins.
    if (parts.some((part) => textPhase(part) != null)) {
      return { workParts: parts, visibleParts: [] }
    }

    // Legacy providers do not identify final-answer text. Keep only their latest thought,
    // then fold everything through the last work item into the same live disclosure. Text
    // arriving after that item is the best available signal that the final answer started.
    const legacyParts = parts.filter(
      (part, index) => part.type !== 'thought' || index === parts.length - 1,
    )
    const lastWorkIndex = legacyParts.findLastIndex(
      (part) => part.type === 'tool_call' || part.type === 'thought' || part.type === 'error',
    )
    if (lastWorkIndex < 0) return { workParts: [], visibleParts: legacyParts }
    return {
      workParts: legacyParts.slice(0, lastWorkIndex + 1),
      visibleParts: legacyParts.slice(lastWorkIndex + 1),
    }
  }

  const lastWorkIndex = parts.findLastIndex(
    (part) => part.type === 'tool_call' || part.type === 'thought',
  )
  if (lastWorkIndex < 0) return { workParts: [], visibleParts: parts }

  return {
    workParts: parts.slice(0, lastWorkIndex + 1).filter(part => part.type !== 'error'),
    visibleParts: parts.filter((part, index) => index > lastWorkIndex || part.type === 'error'),
  }
}
