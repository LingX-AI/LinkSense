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

export interface UserMessageSteer {
  partIndex: number
  text: string
}

/**
 * Local steering is stored on the original user message so the turn keeps its
 * user/reply pairing. Keep those guidance parts out of the primary bubble so the
 * transcript can show each sent message separately.
 */
export function splitUserMessageText(parts: readonly Part[]): {
  text: string
  steers: UserMessageSteer[]
} {
  let text = ''
  const steers: UserMessageSteer[] = []
  parts.forEach((part, partIndex) => {
    if (part.type !== 'text') return
    if (part._meta?.steer === true) {
      const steerText = part.text.startsWith('\n\n') ? part.text.slice(2) : part.text
      if (steerText.trim()) steers.push({ partIndex, text: steerText })
      return
    }
    text += part.text
  })
  return { text, steers }
}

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
  | { type: 'thought'; part: WorkStatusPart; partIndex: number }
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

export function isToolActive(part: ToolPart): boolean {
  return part.status === 'pending' || part.status === 'in_progress'
}

export function hasActiveTool(parts: Part[]): boolean {
  return parts.some((part) => part.type === 'tool_call' && isToolActive(part))
}

/**
 * A finished reply must never keep an unfinished tool shimmering forever when its terminal
 * update was dropped by the runtime. Show the part as settled according to the reply outcome.
 */
export function settleFinishedToolParts(parts: Part[], messageStatus: string): Part[] {
  if (messageStatus === 'streaming') return parts
  const settled = messageStatus === 'cancelled' ? 'cancelled'
    : messageStatus === 'error' ? 'failed' : 'completed'
  let changed = false
  const next = parts.map((part) => {
    if (part.type !== 'tool_call' || !isToolActive(part)) return part
    changed = true
    return { ...part, status: settled }
  })
  return changed ? next : parts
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

/** Latest non-empty line of live reasoning for the collapsed status preview. */
export function latestReasoningLine(text: string): string {
  const trimmed = text.trimEnd()
  const line = trimmed.slice(trimmed.lastIndexOf('\n') + 1).trim()
  return line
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

const genericToolName = /^(?:bash|shell|sh|zsh|terminal|command|execute|run_command|runcommand|read|read_file|readfile|open_file|view_file|write|write_file|writefile|create_file|edit|edit_file|editfile|update_file|patch|apply_patch|multi_edit|grep|rg|ripgrep|search|search_files|glob|find|find_files|ls|list|list_dir|listdir)$/i
const shellToolName = /^(?:bash|shell|sh|zsh|terminal|command|execute|run_command|runcommand)$/i
const writeToolName = /^(?:write|write_file|writefile|create_file)$/i
const editToolName = /^(?:edit|edit_file|editfile|update_file|patch|apply_patch|multi_edit)$/i
const readToolName = /^(?:read|read_file|readfile|open_file|view_file)$/i
const listToolName = /^(?:ls|list|list_dir|listdir)$/i
const findToolName = /^(?:glob|find|find_files)$/i
const searchToolName = /^(?:grep|rg|ripgrep|search|search_files)$/i
const mcpToolName = /^mcp__(.+?)__(.+)$/

function rawInputObject(part: ToolPart): Record<string, unknown> | null {
  const value = part.raw_input
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function inputString(input: Record<string, unknown> | null, keys: readonly string[]): string | null {
  if (!input) return null
  for (const key of keys) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

function clipLabel(value: string, limit = 48): string {
  const singleLine = value.replace(/\s+/g, ' ').trim()
  return singleLine.length > limit ? `${singleLine.slice(0, limit - 1)}…` : singleLine
}

function stripQuotes(value: string): string {
  const trimmed = value.trim()
  return trimmed.length >= 2 && ((trimmed[0] === "'" && trimmed.at(-1) === "'") || (trimmed[0] === '"' && trimmed.at(-1) === '"'))
    ? trimmed.slice(1, -1)
    : trimmed
}

function shortFileTarget(value: string): string {
  const cleaned = stripQuotes(value).replace(/^\.\//, '')
  if (!cleaned || cleaned === '.') return ''
  if (/^(?:[/\\]|[A-Za-z]:[\\/])/.test(cleaned)) {
    const parts = cleaned.split(/[\\/]+/).filter(Boolean)
    return parts.slice(-2).join('/')
  }
  return cleaned
}

function shortDirectoryTarget(value: string): string {
  const cleaned = stripQuotes(value).replace(/\/+$/, '')
  if (!cleaned || cleaned === '.') return ''
  return cleaned
    .replace(/^\/Users\/[^/]+(?=\/|$)/, '~')
    .replace(/^\/home\/[^/]+(?=\/|$)/, '~')
}

function tokenizeCommand(segment: string): string[] {
  return (segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map(stripQuotes)
}

const shellWrapper = /^(?:\/\S*\/)?(?:bash|zsh|sh|dash)\s+-[A-Za-z]*c\s+([\s\S]+)$/

function unwrapShellCommand(value: string): string {
  let text = value.trim()
  for (let depth = 0; depth < 2; depth += 1) {
    const match = shellWrapper.exec(text)
    if (!match) break
    const nested = match[1].trim()
    if (nested.length < 2 || !((nested[0] === "'" && nested.at(-1) === "'") || (nested[0] === '"' && nested.at(-1) === '"'))) break
    text = nested.slice(1, -1).replaceAll("'\\''", "'")
  }
  return text
}

function singlePathOperand(tokens: string[], valuelessFlags: RegExp): string {
  const operands = tokens.slice(1).filter(token => !valuelessFlags.test(token))
  return operands.length === 1 && !operands[0].startsWith('-') ? operands[0] : ''
}

function summarizeCommand(command: string, t: TFunction): string | null {
  // Shell syntax beyond a simple command can change the effects of any verb.
  const segment = unwrapShellCommand(command).replace(/^cd\s+(?:--\s+)?[\w./~-]+\s*&&\s*/, '')
  if (/[|;&<>\r\n$()\\\x60]/u.test(segment)) return null
  const tokens = tokenizeCommand(segment)
  if (!tokens.length) return null
  const base = (tokens[0].split(/[\\/]/).pop() ?? '').toLowerCase()

  if (base === 'git') {
    const subcommand = tokens[1]
    if (tokens.some(token => /^(?:--output(?:=|$)|--ext-diff$)/u.test(token))) return null
    if (subcommand === 'status') return t('chat.toolSteps.checkedGitStatus')
    if (subcommand === 'log' || (subcommand === 'reflog' && (tokens.length === 2 || tokens[2] === 'show'))) {
      return t('chat.toolSteps.reviewedCommits')
    }
    if (subcommand === 'diff' || subcommand === 'show') return t('chat.toolSteps.reviewedChanges')
    return null
  }
  if (base === 'pwd') return t('chat.toolSteps.checkedWorkingDirectory')
  if (base === 'ls' || base === 'dir') {
    const display = shortDirectoryTarget(singlePathOperand(tokens, /^-[aAFlhRt1]+$/u))
    return display ? t('chat.toolSteps.listedIn', { target: display }) : t('chat.toolSteps.listed')
  }
  if (base === 'find') {
    const options = tokens.slice(2)
    if (tokens[1]?.startsWith('-') || options.length % 2 ||
        options.some((token, index) => index % 2 === 0 && !['-name', '-iname', '-type', '-maxdepth', '-mindepth'].includes(token))) return null
    const nameIndex = tokens.findIndex((token) => token === '-name' || token === '-iname')
    return nameIndex >= 0
      ? t('chat.toolSteps.foundMatching', { pattern: clipLabel(tokens[nameIndex + 1], 32) })
      : t('chat.toolSteps.found')
  }
  if (['grep', 'egrep', 'fgrep', 'rg'].includes(base)) {
    return tokens.some(token => /^--(?:pre|hostname-bin)(?:=|$)/u.test(token)) ? null : t('chat.toolSteps.searchedFiles')
  }
  const readOnlySed = base === 'sed' && tokens.length === 4 && tokens[1] === '-n' && /^\d+(?:,\d+)?p$/u.test(tokens[2])
  if (['cat', 'head', 'tail', 'wc', 'nl'].includes(base) || readOnlySed) {
    const target = readOnlySed ? tokens[3] : singlePathOperand(tokens, base === 'cat' ? /^-[bensTuv]+$/u : /^$/u)
    const display = shortFileTarget(target)
    return display ? t('chat.toolSteps.read', { target: display }) : t('chat.toolSteps.readFiles')
  }
  if (['npm', 'pnpm', 'yarn', 'bun', 'cargo', 'go'].includes(base)) {
    const args = tokens.slice(1)
    if (base === 'pnpm' && args[0] === '--filter') args.splice(0, 2)
    if (args[0] === 'run') args.shift()
    if (args[0] === 'test') return t('chat.toolSteps.ranTests')
    if (args[0] === 'build') return t('chat.toolSteps.builtProject')
    if (['check', 'lint', 'typecheck', 'vet', 'clippy'].includes(args[0])) return t('chat.toolSteps.ranChecks')
  }
  if (['pytest', 'vitest', 'jest', 'mocha'].includes(base)) return t('chat.toolSteps.ranTests')
  if (['node', 'python', 'python3', 'tsx', 'ts-node', 'ruby', 'perl', 'php'].includes(base)) {
    if (base.startsWith('python') && tokens[1] === '-m' && ['pytest', 'unittest'].includes(tokens[2])) return t('chat.toolSteps.ranTests')
    const script = tokens[1] && /^[\w./-]+\.[\w]+$/u.test(tokens[1]) ? shortFileTarget(tokens[1]) : ''
    return script ? t('chat.toolSteps.ranScript', { target: script }) : t('chat.toolSteps.ranScriptPlain')
  }
  if (['uname', 'sw_vers', 'df', 'du', 'ps', 'lsof', 'free', 'nproc', 'whoami', 'id', 'uptime', 'vm_stat'].includes(base)) {
    return t('chat.toolSteps.inspectedSystem')
  }
  if (['which', 'printenv'].includes(base) || (base === 'command' && tokens[1] === '-v')) return t('chat.toolSteps.inspectedEnvironment')
  if (['mkdir', 'rmdir', 'rm', 'cp', 'mv', 'touch', 'ln', 'chmod', 'chown'].includes(base)) return t('chat.toolSteps.changedFiles')
  return null
}

function shellCommand(part: ToolPart): string | null {
  const title = part.title.trim()
  if (toolActivityKind(part) !== 'execute' && !shellToolName.test(title)) return null
  if (typeof part.raw_input === 'string' && part.raw_input.trim()) return part.raw_input.trim()
  const command = inputString(rawInputObject(part), ['command', 'cmd'])
  if (command) return command
  if (shellWrapper.test(title) ||
      /^(?:(?:git|npm|pnpm|yarn|bun|cat|find|ls|sed|rg|curl|wget|echo|printf|rm)\s|pwd$|\.\/)/u.test(title) ||
      /(?:^|[\s"';&|])[A-Za-z_]\w*=/u.test(title) ||
      /^[a-z0-9_.-]+\s+--?\w/u.test(title)) return title
  return null
}

function redactShellCommand(command: string): string {
  return command
    .replace(/(\bset[ \t]+"?[A-Za-z_]\w*=)([^"&|;\r\n]*)/giu,
      (_match, prefix: string, value: string) => prefix + '[redacted]' + (/[ \t]+$/u.exec(value)?.[0] ?? ''))
    .replace(/(^|[\s"';&|])([A-Za-z_][A-Za-z0-9_]*=)(?:\\?"[^"]*\\?"|\\?'[^']*\\?'|(?:\\[^\r\n]|[^\s"';&|\\])+)/gu, '$1$2[redacted]')
    .replace(/((?:^|[\s"';&|])--(?:api[-_]?key|access[-_]?token|token|secret|pass(?:word|wd)|authorization|cookie)(?:=|[ \t]+)|\b(?:Bearer|Basic)[ \t]+)(?:\\?"[^"]*\\?"|\\?'[^']*\\?'|[^\s"';&|]+)/giu, '$1[redacted]')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/giu, '$1[redacted]@')
    .replace(/([?&](?:token|pass(?:word|wd)|secret|api[_-]?key)=)[^&#\s"']+/giu, '$1[redacted]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/gu, '[redacted]')
}

/** A readable, localized description of one tool step for the work timeline. */
export function toolStepSummary(part: ToolPart, t: TFunction): string {
  const rawTitle = part.title.trim()
  const input = rawInputObject(part)
  const kind = toolActivityKind(part)
  if (kind === 'compaction') return contextCompactionLabel(part, t)
  const mcp = mcpToolName.exec(rawTitle)
  if (mcp) {
    const tool = mcp[2].replace(/[_-]+/g, ' ').trim()
    return t('chat.toolSteps.usedTool', { tool: tool || mcp[2] })
  }
  const command = toolStepCommand(part)
  if (command) return summarizeCommand(command, t) ?? t('chat.toolSteps.ranShell')
  if (rawTitle && !genericToolName.test(rawTitle)) return rawTitle
  if (kind === 'execute' || shellToolName.test(rawTitle)) return t('chat.toolSteps.ranShell')
  const lowerTitle = rawTitle.toLowerCase()
  const target = inputString(input, ['file_path', 'path', 'filePath', 'target_file', 'filename'])
  if (writeToolName.test(lowerTitle)) {
    const shown = target ? shortFileTarget(target) : ''
    return shown ? t('chat.toolSteps.wrote', { target: shown }) : t('chat.toolSteps.wroteFile')
  }
  if (editToolName.test(lowerTitle)) {
    const shown = target ? shortFileTarget(target) : ''
    return shown ? t('chat.toolSteps.edited', { target: shown }) : t('chat.toolSteps.editedFile')
  }
  if (listToolName.test(lowerTitle)) {
    const shown = target ? shortDirectoryTarget(target) : ''
    return shown ? t('chat.toolSteps.listedIn', { target: shown }) : t('chat.toolSteps.listed')
  }
  if (findToolName.test(lowerTitle)) {
    const pattern = inputString(input, ['pattern', 'glob', 'query'])
    return pattern ? t('chat.toolSteps.foundMatching', { pattern: clipLabel(pattern, 32) }) : t('chat.toolSteps.found')
  }
  if (searchToolName.test(lowerTitle) || kind === 'search') {
    const pattern = inputString(input, ['pattern', 'query', 'regex'])
    return pattern ? t('chat.toolSteps.searchedFor', { query: clipLabel(pattern, 40) }) : t('chat.toolSteps.searchedFiles')
  }
  if (readToolName.test(lowerTitle) || kind === 'read') {
    const shown = target ? shortFileTarget(target) : ''
    return shown ? t('chat.toolSteps.read', { target: shown }) : t('chat.toolSteps.readFile')
  }
  return rawTitle || t('chat.message.toolFallback')
}

/** Redacted shell command for the disclosure, including published command previews. */
export function toolStepCommand(part: ToolPart): string | null {
  const command = shellCommand(part)
  return command ? redactShellCommand(command) : null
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
  if (activeTool && title && title !== activeTool.id) {
    if (mcpToolName.test(title)) return toolStepSummary(activeTool, t)
    const command = toolStepCommand(activeTool)
    if (command) return summarizeCommand(command, t) ?? describeToolGroup(tools, t)
    if (toolActivityKind(activeTool) !== 'execute') {
      return genericToolName.test(title) ? toolStepSummary(activeTool, t) : title
    }
  }
  return describeToolGroup(tools, t)
}

/**
 * Build the disclosure in transport order. Codex groups only adjacent, groupable tool
 * events; prose, reasoning summaries, errors, and compaction markers are boundaries.
 */
export function buildWorkTimeline(parts: Part[], t: TFunction, options?: { includeThoughts?: boolean }): WorkTimelineEntry[] {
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
    // Reasoning stays out of the Normal timeline; Thinking and Verbose views opt in.
    if (part.type === 'thought') {
      if (options?.includeThoughts && part.text.trim()) {
        entries.push({ type: 'thought', part, partIndex })
      }
      return
    }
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

/** A closed example protects its contents. An unfinished fence only owns the tail of a live stream. */
export function* markdownParagraphStarts(text: string, source: 'stream' | 'draft'): Generator<number> {
  yield 0
  const pending: number[] | undefined = source === 'draft' ? [] : undefined
  let fence: string | null = null
  let offset = 0
  for (const line of text.split(/(?<=\n)/)) {
    const trimmed = line.trimStart()
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      if (fence == null) fence = marker
      else if (marker.startsWith(fence) && !trimmed.slice(marker.length).trim()) {
        fence = null
        if (pending) pending.length = 0
      }
    }
    offset += line.length
    if (/^\s*$/.test(line) && line.includes('\n')) {
      if (fence == null) yield offset
      else pending?.push(offset)
    }
  }
  if (pending) yield* pending
}

/** Keep completed Markdown blocks stable; the unfinished tail is the only hot render region. */
export function splitStableStreamingText(text: string): { stable: string; tail: string } {
  let stableEnd = 0
  for (const start of markdownParagraphStarts(text, 'stream')) stableEnd = start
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
  // Event parts are stored metadata and never render as transcript content.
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

  // A late reasoning summary can land after answer text has already been emitted. Text
  // produced after the last tool call is still part of the reply and must not be folded
  // away behind the work disclosure just because a thought trails it.
  const lastToolIndex = parts.findLastIndex((part) => part.type === 'tool_call')
  const answerStart = parts.findIndex((part, index) => part.type === 'text' && index > lastToolIndex)
  if (answerStart >= 0 && answerStart <= lastWorkIndex) {
    return {
      workParts: parts.filter((part, index) =>
        part.type === 'thought' || (part.type !== 'error' && index < answerStart)),
      visibleParts: parts.filter((part, index) =>
        part.type === 'error' || (index >= answerStart && part.type !== 'thought')),
    }
  }

  return {
    workParts: parts.slice(0, lastWorkIndex + 1).filter(part => part.type !== 'error'),
    visibleParts: parts.filter((part, index) => index > lastWorkIndex || part.type === 'error'),
  }
}
