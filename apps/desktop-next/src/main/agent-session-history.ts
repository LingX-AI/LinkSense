import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type {
  AgentSessionHistoryEntry,
  AgentSessionHistoryResult,
  AgentSessionHistorySource,
  ImportedTranscriptMessage,
} from '../shared/agent-session-history.ts'

const MAX_FILE_BYTES = 24 * 1024 * 1024
const MAX_FILES_PER_AGENT = 160
const MAX_ENTRIES = 200
const MAX_MESSAGES = 800
const MAX_MESSAGE_CHARS = 200_000
const MAX_TOTAL_CHARS = 2_000_000

export interface ParsedAgentSession {
  agent: AgentSessionHistorySource
  sessionId: string
  title: string
  preview: string
  cwd: string | null
  branch: string | null
  model: string | null
  messageCount: number
  updatedAt: string
  filePath: string
  resumeCommand: string
  messages: ImportedTranscriptMessage[]
}

export interface SessionHistoryRoots {
  codexSessions: string
  claudeProjects: string
}

export interface ScanSessionHistoryOptions {
  homeDir?: string
  codexHome?: string
  claudeHome?: string
  limit?: number
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function textValue(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const pieces: string[] = []
  for (const block of content) {
    if (typeof block === 'string') pieces.push(block)
    else {
      const entry = record(block)
      if (typeof entry.text === 'string' && (entry.type === 'text' || entry.type === 'input_text' || entry.type === 'output_text')) {
        pieces.push(entry.text)
      }
    }
  }
  return pieces.join('\n')
}

/** Remove injected context wrappers without discarding the user's actual prompt. */
function cleanUserText(value: string): string {
  const withoutContext = value
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, '')
    .replace(/<user_instructions>[\s\S]*?<\/user_instructions>/gi, '')
    .trim()
  return withoutContext
}

function isNoisePrompt(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return true
  return /^<(?:command-|local-command-|permissions instructions>|collaboration_mode>|turn_aborted>|environment_context>)/i.test(trimmed)
}

function compactLine(value: string, maxLength: number): string {
  const line = value.replace(/\s+/g, ' ').trim()
  return line.length <= maxLength ? line : `${line.slice(0, maxLength - 1).trimEnd()}…`
}

function previewText(value: string): string {
  const normalized = value.replace(/\n{3,}/g, '\n\n').trim()
  return normalized.length <= 280 ? normalized : `${normalized.slice(0, 279).trimEnd()}…`
}

function normalizeTimestamp(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.length <= 64 && !Number.isNaN(Date.parse(value))) {
    return new Date(value).toISOString()
  }
  return fallback
}

function validMessage(role: 'user' | 'assistant', rawText: string): { role: 'user' | 'assistant'; text: string } | null {
  const text = role === 'user' ? cleanUserText(rawText) : rawText.trim()
  if (role === 'user' && isNoisePrompt(text)) return null
  if (!text || text.length > MAX_MESSAGE_CHARS) return null
  return { role, text }
}

function titleFrom(messages: ImportedTranscriptMessage[], fallbackTitle: string): { title: string; preview: string } {
  const firstUser = messages.find(message => message.role === 'user')
  if (!firstUser) return { title: fallbackTitle, preview: '' }
  return {
    title: compactLine(firstUser.text, 96) || fallbackTitle,
    preview: previewText(firstUser.text),
  }
}

export function parseCodexRollout(raw: string, filePath: string, mtimeMs: number): ParsedAgentSession | null {
  const fallbackTime = new Date(mtimeMs).toISOString()
  const meta: Record<string, unknown> = {}
  const primary: Array<{ role: 'user' | 'assistant'; text: string; created_at: string | null }> = []
  const fallback: Array<{ role: 'user' | 'assistant'; text: string; created_at: string | null }> = []
  let lastTimestamp: string | null = null
  let model: string | null = null

  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      continue
    }
    const entry = record(value)
    const timestamp = typeof entry.timestamp === 'string' ? normalizeTimestamp(entry.timestamp, fallbackTime) : null
    if (timestamp) lastTimestamp = timestamp
    const payload = record(entry.payload)
    if (entry.type === 'session_meta') {
      for (const [key, field] of Object.entries(payload)) meta[key] = field
      continue
    }
    if (entry.type === 'turn_context' && typeof payload.model === 'string' && payload.model.trim()) {
      model = payload.model.trim()
      continue
    }
    if (entry.type === 'response_item' && payload.type === 'message') {
      const role = payload.role === 'user' || payload.role === 'assistant' ? payload.role : null
      if (!role) continue
      const message = validMessage(role, contentText(payload.content))
      if (message) primary.push({ ...message, created_at: timestamp })
      continue
    }
    if (entry.type === 'event_msg' && payload.type === 'user_message' && typeof payload.message === 'string') {
      const message = validMessage('user', payload.message)
      if (message) fallback.push({ ...message, created_at: timestamp })
    } else if (entry.type === 'event_msg' && payload.type === 'agent_message' && typeof payload.message === 'string') {
      const message = validMessage('assistant', payload.message)
      if (message) fallback.push({ ...message, created_at: timestamp })
    }
  }

  const collected = primary.some(message => message.role === 'user') ? primary : fallback
  const messages: ImportedTranscriptMessage[] = collected.slice(-MAX_MESSAGES).map(message => ({
    role: message.role,
    text: message.text,
    created_at: message.created_at,
  }))
  if (!messages.some(message => message.role === 'user')) return null

  const filename = path.basename(filePath, '.jsonl')
  const sessionMatch = filename.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)
  const sessionId = textValue(meta.id) ?? sessionMatch?.[1] ?? filename
  const cwd = textValue(meta.cwd)
  const git = record(meta.git)
  const branch = textValue(git.branch)
  const resolvedModel = model ?? textValue(meta.model) ?? textValue(meta.model_provider)
  const { title, preview } = titleFrom(messages, cwd ? path.basename(cwd) : filename)
  return {
    agent: 'codex',
    sessionId,
    title,
    preview,
    cwd,
    branch,
    model: resolvedModel,
    messageCount: messages.length,
    updatedAt: lastTimestamp ?? fallbackTime,
    filePath,
    resumeCommand: `codex resume ${sessionId}`,
    messages,
  }
}

export function parseClaudeTranscript(raw: string, filePath: string, mtimeMs: number): ParsedAgentSession | null {
  const fallbackTime = new Date(mtimeMs).toISOString()
  const messages: ImportedTranscriptMessage[] = []
  let sessionId: string | null = null
  let cwd: string | null = null
  let branch: string | null = null
  let model: string | null = null
  let summary: string | null = null
  let lastTimestamp: string | null = null

  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      continue
    }
    const entry = record(value)
    const timestamp = typeof entry.timestamp === 'string' ? normalizeTimestamp(entry.timestamp, fallbackTime) : null
    if (timestamp) lastTimestamp = timestamp
    if (typeof entry.sessionId === 'string' && entry.sessionId.trim()) sessionId = entry.sessionId.trim()
    if (typeof entry.cwd === 'string' && entry.cwd.trim()) cwd = entry.cwd.trim()
    if (typeof entry.gitBranch === 'string' && entry.gitBranch.trim()) branch = entry.gitBranch.trim()
    if (entry.type === 'summary' && typeof entry.summary === 'string' && entry.summary.trim()) summary = entry.summary.trim()
    if (entry.type !== 'user' && entry.type !== 'assistant') continue
    if (entry.isMeta === true) continue
    const message = record(entry.message)
    const role = entry.type === 'assistant' ? 'assistant' : 'user'
    const text = contentText(message.content)
    if (role === 'assistant' && typeof message.model === 'string' && message.model.trim()) model = message.model.trim()
    const valid = validMessage(role, text)
    if (!valid) continue
    messages.push({ role: valid.role, text: valid.text, created_at: timestamp })
  }

  const trimmed = messages.slice(-MAX_MESSAGES)
  if (!trimmed.some(message => message.role === 'user')) return null
  const filename = path.basename(filePath, '.jsonl')
  const resolvedSessionId = sessionId ?? filename
  const { title, preview } = titleFrom(trimmed, summary ?? (cwd ? path.basename(cwd) : filename))
  return {
    agent: 'claude',
    sessionId: resolvedSessionId,
    title,
    preview: preview || compactLine(summary ?? '', 280),
    cwd,
    branch,
    model,
    messageCount: trimmed.length,
    updatedAt: lastTimestamp ?? fallbackTime,
    filePath,
    resumeCommand: `claude --resume ${resolvedSessionId}`,
    messages: trimmed,
  }
}

function sessionRoots(options: ScanSessionHistoryOptions): SessionHistoryRoots {
  const home = options.homeDir ?? homedir()
  const codexHome = options.codexHome ?? process.env.CODEX_HOME?.trim() ?? path.join(home, '.codex')
  const claudeHome = options.claudeHome ?? process.env.CLAUDE_CONFIG_DIR?.trim() ?? path.join(home, '.claude')
  return {
    codexSessions: path.join(codexHome, 'sessions'),
    claudeProjects: path.join(claudeHome, 'projects'),
  }
}

interface CandidateFile {
  filePath: string
  mtimeMs: number
  size: number
}

async function collectJsonl(directory: string, maxDepth: number): Promise<CandidateFile[]> {
  const files: CandidateFile[] = []
  async function visit(current: string, depth: number): Promise<void> {
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const target = path.join(current, entry.name)
      if (entry.isDirectory()) {
        if (depth < maxDepth) await visit(target, depth + 1)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      if (entry.name.startsWith('agent-')) continue
      try {
        const info = await stat(target)
        files.push({ filePath: target, mtimeMs: info.mtimeMs, size: info.size })
      } catch {
        // The file may have rotated away between readdir and stat.
      }
    }
  }
  await visit(directory, 0)
  return files
}

function boundedReading(parsed: ParsedAgentSession): ParsedAgentSession | null {
  const messages: ImportedTranscriptMessage[] = []
  let total = 0
  for (const message of parsed.messages) {
    if (messages.length >= MAX_MESSAGES) break
    total += message.text.length
    if (total > MAX_TOTAL_CHARS) break
    messages.push(message)
  }
  if (!messages.some(message => message.role === 'user')) return null
  return { ...parsed, messages, messageCount: messages.length }
}

async function parseFile(agent: AgentSessionHistorySource, file: CandidateFile): Promise<ParsedAgentSession | null> {
  if (file.size <= 0 || file.size > MAX_FILE_BYTES) return null
  let raw: string
  try {
    raw = await readFile(file.filePath, 'utf8')
  } catch {
    return null
  }
  const parsed = agent === 'codex'
    ? parseCodexRollout(raw, file.filePath, file.mtimeMs)
    : parseClaudeTranscript(raw, file.filePath, file.mtimeMs)
  return parsed ? boundedReading(parsed) : null
}

function entryFrom(parsed: ParsedAgentSession): AgentSessionHistoryEntry {
  return {
    key: `${parsed.agent}:${parsed.sessionId}:${parsed.filePath}`,
    agent: parsed.agent,
    sessionId: parsed.sessionId,
    title: parsed.title,
    preview: parsed.preview,
    cwd: parsed.cwd,
    branch: parsed.branch,
    model: parsed.model,
    messageCount: parsed.messageCount,
    updatedAt: parsed.updatedAt,
    filePath: parsed.filePath,
    resumeCommand: parsed.resumeCommand,
  }
}

async function mapLimit<T, R>(items: readonly T[], limit: number, mapper: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let cursor = 0
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++
      results[index] = await mapper(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
  return results
}

export async function scanAgentSessionHistory(options: ScanSessionHistoryOptions = {}): Promise<AgentSessionHistoryResult> {
  const roots = sessionRoots(options)
  const limit = Math.max(1, Math.min(MAX_ENTRIES, options.limit ?? MAX_ENTRIES))
  const groups: Array<{ agent: AgentSessionHistorySource; root: string; depth: number }> = [
    { agent: 'codex', root: roots.codexSessions, depth: 6 },
    { agent: 'claude', root: roots.claudeProjects, depth: 2 },
  ]
  const entries: AgentSessionHistoryEntry[] = []
  let scannedFiles = 0
  let skippedFiles = 0

  for (const group of groups) {
    const files = (await collectJsonl(group.root, group.depth)).sort((a, b) => b.mtimeMs - a.mtimeMs)
    scannedFiles += files.length
    const selected = files.slice(0, MAX_FILES_PER_AGENT)
    skippedFiles += files.length - selected.length
    const parsed = await mapLimit(selected, 6, async file => parseFile(group.agent, file))
    for (let index = 0; index < parsed.length; index++) {
      const session = parsed[index]
      if (!session) {
        skippedFiles += 1
        continue
      }
      entries.push(entryFrom(session))
    }
  }

  entries.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  return { entries: entries.slice(0, limit), scannedFiles, skippedFiles }
}

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/**
 * Re-parse a session only after confirming its real path lives under the expected
 * CLI session directory. The renderer can reference a session by path, but the
 * main process never reads arbitrary files on its behalf.
 */
export async function loadSessionForImport(
  agent: AgentSessionHistorySource,
  filePath: string,
  options: ScanSessionHistoryOptions = {},
): Promise<ParsedAgentSession> {
  if (!path.isAbsolute(filePath) || path.extname(filePath) !== '.jsonl') {
    throw new Error('SESSION_HISTORY_INVALID_PATH')
  }
  const roots = sessionRoots(options)
  const root = agent === 'codex' ? roots.codexSessions : roots.claudeProjects
  let realRoot: string
  let realFile: string
  try {
    realRoot = await realpath(root)
    realFile = await realpath(filePath)
  } catch {
    throw new Error('SESSION_HISTORY_MISSING')
  }
  if (!isWithin(realRoot, realFile)) throw new Error('SESSION_HISTORY_INVALID_PATH')
  const info = await stat(realFile)
  if (!info.isFile() || info.size <= 0 || info.size > MAX_FILE_BYTES) throw new Error('SESSION_HISTORY_INVALID_FILE')
  const parsed = await parseFile(agent, { filePath: realFile, mtimeMs: info.mtimeMs, size: info.size })
  if (!parsed) throw new Error('SESSION_HISTORY_EMPTY')
  return parsed
}