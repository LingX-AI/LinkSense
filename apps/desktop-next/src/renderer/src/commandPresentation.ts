import { aiHarnessCapabilities } from '@linksense/shared/ai-harness'
import { z } from 'zod'
import type { AgentId, AvailableCommand } from '../../shared/protocol'

export type DesktopCommandAction =
  | 'compact'
  | 'model'
  | 'effort'
  | 'permissions'
  | 'context'
  | 'rename'
  | 'resume'
  | 'skills'
  | 'mcp'
  | 'settings'
  | 'theme'
  | 'add-dir'
  | 'diff'
  | 'new-chat'
  | 'export'
  | 'rewind'
  | 'fork'
  | 'cloud-resource'

export interface DesktopCommand extends AvailableCommand {
  action?: DesktopCommandAction
  /** Human-facing name shown in the picker when the invocation name is synthetic. */
  label?: string
}

export interface DesktopCommandContext {
  agent: AgentId | null
  hasChat: boolean
  draft: boolean
  streaming: boolean
  hasModel: boolean
  hasEffort: boolean
  hasPermissions: boolean
  hasContext: boolean
}

const commandSchema = z.object({
  name: z.string().trim().min(1),
  description: z.string(),
  input: z.object({ hint: z.string().optional() }).optional().catch(undefined),
  argumentHint: z.string().optional().catch(undefined),
  aliases: z.array(z.unknown()).optional().catch(undefined),
})
const commandEventSchema = z.object({ availableCommands: z.array(z.unknown()) })

interface ClientCommandSpec {
  name: string
  aliases?: string[]
  description: string
  action: DesktopCommandAction
  available: (context: DesktopCommandContext) => boolean
  preferNativeDescription?: boolean
}

const clientCommands: readonly ClientCommandSpec[] = [
  {
    name: 'compact',
    description: 'commands.compact',
    action: 'compact',
    preferNativeDescription: true,
    available: context => context.hasChat && !context.draft && !context.streaming &&
      !!context.agent && aiHarnessCapabilities(context.agent).compact === 'native',
  },
  {
    name: 'model',
    description: 'commands.model',
    action: 'model',
    preferNativeDescription: true,
    available: context => context.hasModel,
  },
  {
    name: 'effort',
    description: 'commands.effort',
    action: 'effort',
    preferNativeDescription: true,
    available: context => context.hasEffort,
  },
  {
    name: 'permissions',
    description: 'commands.permissions',
    action: 'permissions',
    available: context => context.hasPermissions,
  },
  {
    name: 'context',
    description: 'commands.context',
    action: 'context',
    preferNativeDescription: true,
    available: context => context.hasContext,
  },
  {
    name: 'rename',
    description: 'commands.rename',
    action: 'rename',
    preferNativeDescription: true,
    available: context => context.hasChat && !context.draft,
  },
  {
    name: 'resume',
    description: 'commands.resume',
    action: 'resume',
    available: () => true,
  },
  {
    name: 'skills',
    description: 'commands.skills',
    action: 'skills',
    available: () => true,
  },
  {
    name: 'mcp',
    description: 'commands.mcp',
    action: 'mcp',
    preferNativeDescription: true,
    available: () => true,
  },
  {
    name: 'config',
    aliases: ['settings'],
    description: 'commands.settings',
    action: 'settings',
    available: () => true,
  },
  {
    name: 'theme',
    description: 'commands.theme',
    action: 'theme',
    available: () => true,
  },
  {
    name: 'add-dir',
    description: 'commands.addDir',
    action: 'add-dir',
    available: () => true,
  },
  {
    name: 'diff',
    description: 'commands.diff',
    action: 'diff',
    available: context => context.hasChat && !context.draft,
  },
  {
    name: 'export',
    aliases: ['export-md'],
    description: 'commands.exportMarkdown',
    action: 'export',
    available: context => context.hasChat && !context.draft,
  },
  {
    name: 'rewind',
    aliases: ['branch'],
    description: 'commands.rewind',
    action: 'rewind',
    available: context => context.hasChat && !context.draft && !context.streaming,
  },
  {
    name: 'fork',
    description: 'commands.fork',
    action: 'fork',
    available: context => context.hasChat && !context.draft && !context.streaming,
  },
  {
    name: 'clear',
    aliases: ['reset', 'new'],
    description: 'commands.newChat',
    action: 'new-chat',
    preferNativeDescription: true,
    available: context => context.hasChat && !context.draft,
  },
]

const quickPriority = [
  'compact', 'model', 'effort', 'permissions', 'context', 'rename', 'resume',
  'skills', 'mcp', 'diff', 'export', 'rewind', 'fork', 'add-dir', 'config', 'theme', 'autocompact',
] as const

const hiddenNativeCommands = new Set([
  '__remote-workflow',
  'workflow-launch-exec',
  'heapdump',
  'agents',
])

function bareCommandName(command: AvailableCommand): string {
  return command.name.replace(/^[/$]/u, '').toLowerCase()
}

function commandKey(command: AvailableCommand): string {
  const prefix = /^[/$]/u.test(command.name) ? command.name[0] : '/'
  return prefix + bareCommandName(command)
}

function mergeAliases(
  nativeAliases: readonly string[] | undefined,
  clientAliases: readonly string[] | undefined,
): string[] | undefined {
  const aliases = [...(nativeAliases ?? []), ...(clientAliases ?? [])]
    .map(alias => alias.trim())
    .filter(Boolean)
  return aliases.length ? [...new Set(aliases)] : undefined
}

/** Merge native commands with LinkSense desktop actions without inventing unsupported runtime behavior. */
export function buildDesktopCommands(
  nativeCommands: readonly AvailableCommand[],
  context: DesktopCommandContext,
  describe: (key: string) => string,
): DesktopCommand[] {
  const nativeByName = new Map<string, AvailableCommand>()
  for (const command of nativeCommands) {
    const name = bareCommandName(command)
    const key = commandKey(command)
    if (!hiddenNativeCommands.has(name) && !nativeByName.has(key)) nativeByName.set(key, command)
  }
  const clientByName = new Map(
    clientCommands
      .filter(command => command.available(context))
      .map(command => [command.name, command]),
  )
  const clientSpecsByName = new Map(clientCommands.map(command => [command.name, command]))
  const merged: DesktopCommand[] = []
  for (const spec of clientCommands) {
    if (!clientByName.has(spec.name)) continue
    const native = nativeByName.get('/' + spec.name)
    const description = spec.preferNativeDescription && native?.description
      ? native.description
      : describe(spec.description)
    const aliases = mergeAliases(native?.aliases, spec.aliases)
    merged.push({
      ...(native ?? { name: spec.name, description }),
      name: native?.name ?? spec.name,
      description,
      ...(aliases ? { aliases } : {}),
      action: spec.action,
    })
  }
  for (const [name, command] of nativeByName) {
    if (clientSpecsByName.has(name.slice(1))) continue
    merged.push(command)
  }
  return merged
}

export function commandPriority(command: AvailableCommand): number {
  const index = quickPriority.indexOf(bareCommandName(command) as (typeof quickPriority)[number])
  return index === -1 ? quickPriority.length : index
}

export function commandsFromEventData(data: unknown): AvailableCommand[] {
  const event = commandEventSchema.safeParse(data)
  if (!event.success) return []
  const seen = new Set<string>()
  return event.data.availableCommands.flatMap(candidate => {
    const result = commandSchema.safeParse(candidate)
    if (!result.success) return []
    const { name, description, input, argumentHint, aliases } = result.data
    const hint = input?.hint?.trim() || argumentHint?.trim()
    const names = aliases?.flatMap(alias => typeof alias === 'string' && alias.trim() ? [alias.trim()] : [])
    const command = { name, description, ...(hint && { input: { hint } }), ...(names?.length && { aliases: names }) }
    const key = commandName(command)
    if (seen.has(key)) return []
    seen.add(key)
    return [command]
  })
}

export function commandName(command: AvailableCommand): string {
  return /^[/$]/u.test(command.name) ? command.name : '/' + command.name
}

/** Native harness skills are advertised with `$`; everything else is a slash command. */
export function isSkillCommand(command: AvailableCommand): boolean {
  return command.name.startsWith('$')
}

/** List rows show the bare name; the composer keeps `/` and `$` for invocation. */
export function displayCommandName(command: AvailableCommand): string {
  return commandName(command).replace(/^[/$]/u, '')
}

/** A skill picked from the `/` menu completes as `/name`; `$` stays `$name`. */
export function commandDraftName(command: AvailableCommand, prefix: '/' | '$'): string {
  const name = commandName(command)
  return prefix === '/' && name.startsWith('$') ? '/' + name.slice(1) : name
}

const searchName = (name: string) => name.replace(/^[$/]/u, '').toLowerCase()
const joinName = (name: string) => name.replace(/[-_:]/gu, '')

export function filterCommands(
  commands: readonly DesktopCommand[],
  prefix: '/' | '$',
  query: string,
): { commands: readonly DesktopCommand[]; highlightFirst: boolean } {
  const available = prefix === '$' ? commands.filter(command => command.name.startsWith('$')) : commands
  if (!query) return { commands: available, highlightFirst: true }
  const term = query.toLowerCase()
  const joined = joinName(term) || term
  const matches = available.flatMap(command => {
    const name = searchName(command.name)
    const labels = command.label ? [searchName(command.label)] : []
    const aliases = command.aliases?.map(searchName) ?? []
    const names = [name, ...labels, ...aliases]
    if (name === term || labels.includes(term)) return [{ command, rank: 0 }]
    if (aliases.includes(term)) return [{ command, rank: 1 }]
    if (names.some(candidate => joinName(candidate).startsWith(joined))) return [{ command, rank: 2 }]
    if (names.some(candidate => candidate.split(/[-_:]/u).some(word => word.startsWith(term)))) {
      return [{ command, rank: 3 }]
    }
    if (names.some(candidate => candidate.includes(term))) return [{ command, rank: 4 }]
    return command.description.toLowerCase().includes(term) ? [{ command, rank: 5 }] : []
  }).sort((left, right) => left.rank - right.rank)
  return { commands: matches.map(match => match.command), highlightFirst: (matches[0]?.rank ?? Infinity) < 4 }
}

export interface CommandTrigger {
  start: number
  end: number
  prefix: '/' | '$'
  query: string
}

export function findCommandTrigger(value: string, caret: number, selectionEnd: number): CommandTrigger | null {
  if (caret !== selectionEnd || caret < 0 || caret > value.length) return null
  const before = /(^|\s)([/$])([\p{L}\p{N}_.:-]*)$/u.exec(value.slice(0, caret))
  if (!before) return null
  const [, separator, sigil, query] = before
  const suffix = /^\S*/u.exec(value.slice(caret))?.[0] ?? ''
  if (!/^[\p{L}\p{N}_.:-]*$/u.test(suffix)) return null
  return {
    start: before.index + separator.length,
    end: caret + suffix.length,
    prefix: sigil === '$' ? '$' : '/',
    query,
  }
}

export interface CommandDraftEdit {
  text: string
  caret: number
}

export function completeCommand(value: string, trigger: CommandTrigger, command: AvailableCommand): CommandDraftEdit {
  const name = commandDraftName(command, trigger.prefix)
  const after = value.slice(trigger.end)
  const head = value.slice(0, trigger.start) + name
  return /^[\t ]/u.test(after)
    ? { text: head + after, caret: head.length + 1 }
    : { text: head + ' ' + after, caret: head.length + 1 }
}

export function openCommandDraft(value: string): CommandDraftEdit {
  const caret = /^\S+/u.exec(value)?.[0].length ?? 0
  if (value[0] === '/' && findCommandTrigger(value, caret, caret)) return { text: value, caret }
  return { text: (value && !/^\s/u.test(value) ? '/ ' : '/') + value, caret: 1 }
}

export function removeCommand(value: string, trigger: CommandTrigger): CommandDraftEdit {
  const before = value.slice(0, trigger.start)
  const after = value.slice(trigger.end).replace(/^[\t ]/u, '')
  return { text: before + after, caret: before.length }
}

export function parseCommandSubmission(value: string): { name: string; argument: string } | null {
  const match = /^\s*\/([\p{L}\p{N}_.:-]+)(?:\s+([\s\S]*))?$/u.exec(value)
  if (!match) return null
  return { name: match[1], argument: match[2]?.trim() ?? '' }
}

export function findSubmittedCommand(
  commands: readonly DesktopCommand[],
  name: string,
): DesktopCommand | undefined {
  const target = name.toLowerCase()
  return commands.find(command => {
    if (command.name.startsWith('$')) return false
    const names = [bareCommandName(command), ...(command.aliases ?? []).map(alias => alias.replace(/^[/$]/u, '').toLowerCase())]
    return names.includes(target)
  })
}

export function commandInputSegments(value: string, commands: readonly AvailableCommand[]) {
  const tokens = new Set(commands.flatMap(command => [
    commandName(command),
    ...(isSkillCommand(command) ? ['/' + displayCommandName(command)] : []),
    ...(command.aliases ?? []).map(alias => commandName({ ...command, name: alias })),
  ]))
  const segments: { text: string; command: boolean; start: number }[] = []
  let start = 0
  for (const match of value.matchAll(/(^|\s)([/$]\S+)/gu)) {
    const [, separator, name] = match
    if (!tokens.has(name)) continue
    const index = match.index + separator.length
    if (start < index) segments.push({ text: value.slice(start, index), command: false, start })
    segments.push({ text: name, command: true, start: index })
    start = index + name.length
  }
  if (start < value.length) segments.push({ text: value.slice(start), command: false, start })
  return segments
}
