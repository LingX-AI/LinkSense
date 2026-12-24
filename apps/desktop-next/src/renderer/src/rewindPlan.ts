/**
 * Lossless conversation branching ("Rewind / Fork").
 *
 * Unlike `git reset` or destructive undo, branching only copies plain-text
 * conversation turns into a brand-new local task via `task.import_history`.
 * The original task and every file on disk remain untouched.
 */
import type { Message } from '../../shared/protocol'

export type RewindMode = 'before' | 'after'

export const IMPORT_TITLE_MAX = 240
export const IMPORT_MAX_MESSAGES = 2_000
export const IMPORT_MAX_TEXT_CHARS = 200_000
export const IMPORT_MAX_TOTAL_CHARS = 2_000_000

export const LOCAL_KNOWN_AGENTS: ReadonlySet<string> = new Set(['claude', 'codex', 'dsh', 'pi', 'ai-sdk'])

export interface RewindTurnOption {
  key: string
  messageId: string
  userIndex: number
  promptText: string
  preview: string
  createdAt: string
  remainingAfterUser: number
}

export interface ImportedHistoryEntry {
  role: 'user' | 'assistant'
  text: string
  created_at?: string
}

export interface RewindBranchPlan {
  mode: RewindMode
  targetMessageId: string
  prefillText: string
  messages: ImportedHistoryEntry[]
}

export function plainMessageText(message: Message): string {
  const text = message.parts
    .map(part => (part.type === 'text' ? part.text : ''))
    .filter(Boolean)
    .join('\n\n')
    .trim()
  return text.length > IMPORT_MAX_TEXT_CHARS ? text.slice(0, IMPORT_MAX_TEXT_CHARS).trim() : text
}

export function listRewindOptions(messages: readonly Message[]): RewindTurnOption[] {
  const users = messages.filter(message => message.role === 'user')
  const options: RewindTurnOption[] = []
  for (let index = 0; index < users.length; index++) {
    const message = users[index]
    const promptText = plainMessageText(message)
    if (!promptText) continue
    const firstLine = promptText.split('\n').find(line => line.trim())?.trim() ?? promptText
    options.push({
      key: message.id,
      messageId: message.id,
      userIndex: index + 1,
      promptText,
      preview: firstLine.length > 160 ? `${firstLine.slice(0, 157)}…` : firstLine,
      createdAt: message.created_at,
      remainingAfterUser: users.length - index - 1,
    })
  }
  return options
}

/** User message IDs that have at least one non-empty plain-text message before them. */
export function priorHistoryMessageIds(messages: readonly Message[]): Set<string> {
  const ids = new Set<string>()
  let nonEmptyBefore = 0
  for (const message of messages) {
    if (message.role === 'user' && nonEmptyBefore > 0) ids.add(message.id)
    if ((message.role === 'user' || message.role === 'assistant') && plainMessageText(message)) {
      nonEmptyBefore++
    }
  }
  return ids
}

function rfc3339(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
}

function toEntries(turns: readonly Message[]): ImportedHistoryEntry[] {
  const all: ImportedHistoryEntry[] = []
  for (const message of turns) {
    if (message.role !== 'user' && message.role !== 'assistant') continue
    const text = plainMessageText(message)
    if (!text) continue
    const created_at = rfc3339(message.created_at)
    all.push({ role: message.role, text, ...(created_at ? { created_at } : {}) })
  }
  // Core limits: ≤ 2,000 messages, ≤ 200k chars each, ≤ 2M chars total.
  // When trimming is needed, drop the oldest turns so recent context stays intact.
  let start = Math.max(0, all.length - IMPORT_MAX_MESSAGES)
  let total = 0
  for (let index = start; index < all.length; index++) total += all[index].text.length
  while (start < all.length - 1 && total > IMPORT_MAX_TOTAL_CHARS) {
    total -= all[start].text.length
    start++
  }
  const sliced = all.slice(start)
  // Guard the extreme single-window case where even keeping the tail exceeds budget.
  let budget = 0
  const kept: ImportedHistoryEntry[] = []
  for (let index = sliced.length - 1; index >= 0; index--) {
    const entry = sliced[index]
    const remaining = IMPORT_MAX_TOTAL_CHARS - budget
    if (remaining <= 0) break
    const text = entry.text.length > remaining ? entry.text.slice(entry.text.length - remaining).trim() : entry.text
    if (text) {
      kept.unshift({ ...entry, text })
      budget += text.length
    }
  }
  return kept
}

export function buildRewindPlan(
  messages: readonly Message[],
  targetMessageId: string,
  mode: RewindMode,
): RewindBranchPlan | null {
  const targetIndex = messages.findIndex(message => message.id === targetMessageId && message.role === 'user')
  if (targetIndex < 0) return null
  const target = messages[targetIndex]
  const prefillText = plainMessageText(target)
  if (!prefillText) return null

  let turns: readonly Message[]
  if (mode === 'before') {
    turns = messages.slice(0, targetIndex)
  } else {
    const nextUserOffset = messages.slice(targetIndex + 1).findIndex(message => message.role === 'user')
    const end = nextUserOffset === -1 ? messages.length : targetIndex + 1 + nextUserOffset
    turns = messages.slice(0, end)
  }
  return {
    mode,
    targetMessageId,
    prefillText: mode === 'before' ? prefillText : '',
    messages: toEntries(turns),
  }
}

/** Copy the full conversation into a new task without changing the source chat. */
export function buildForkEntries(messages: readonly Message[]): ImportedHistoryEntry[] {
  return toEntries(messages)
}

export function branchTaskTitle(
  sourceTitle: string | null | undefined,
  promptText: string,
  suffix: string,
  fallback: string,
): string {
  const source = (promptText.split('\n').find(line => line.trim()) || sourceTitle || fallback).trim()
  const base = (source || fallback).slice(0, 205).trim()
  return `${base} · ${suffix}`.slice(0, IMPORT_TITLE_MAX).trim()
}

export function branchAgentFor(
  taskAgent: string | null | undefined,
  fallbackAgent: string | null | undefined,
): string {
  if (taskAgent && LOCAL_KNOWN_AGENTS.has(taskAgent)) return taskAgent
  if (fallbackAgent && LOCAL_KNOWN_AGENTS.has(fallbackAgent)) return fallbackAgent
  return 'ai-sdk'
}

type ModelSourceReply = {
  provider_id?: string
  model_id?: string
}

/**
 * `task.import_history` only copies transcript rows; per-task provider/model live in
 * `agent_config`. Copy the source conversation's active model source onto the branch
 * before selecting it so users do not hit "choose a model" on every new branch.
 */
export async function inheritBranchModelSource(
  requestRpc: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  sourceTaskId: string,
  newTaskId: string,
  agent: string,
): Promise<boolean> {
  try {
    const source = await requestRpc('agent.model_source', {
      task_id: sourceTaskId,
      agent,
    }) as ModelSourceReply | null
    if (!source?.provider_id || !source?.model_id) return false
    await requestRpc('agent.select_model_source', {
      task_id: newTaskId,
      agent,
      provider_id: source.provider_id,
      model_id: source.model_id,
    })
    return true
  } catch {
    return false
  }
}
