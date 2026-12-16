import type { TFunction } from 'i18next'
import { computerToolName, type ComputerPermissionTarget } from '../../shared/computer-permissions.ts'

import type {
  PermissionDetails,
  PermissionOption,
  PermissionRequest,
} from '../../shared/protocol.ts'

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const computerRead = new Set([
  'desktop_snapshot',
  'desktop_find',
  'desktop_get',
  'desktop_is',
])
const computerInteract = new Set([
  'desktop_click',
  'desktop_type',
  'desktop_press',
  'desktop_focus_window',
  'desktop_select',
  'desktop_set_value',
  'desktop_scroll',
])

function computerCategory(tool: string) {
  if (tool === 'desktop_screenshot') return 'capture'
  if (computerRead.has(tool)) return 'read'
  if (computerInteract.has(tool)) return 'interact'
  return 'other'
}

function requiredComputerPermission(details: PermissionDetails): ComputerPermissionTarget | null {
  const name = details.kind === 'tool' && computerToolName(details.tool)
  if (!name) return null
  const category = computerCategory(name)
  if (category === 'capture') return 'screenRecording'
  if (category === 'read' || category === 'interact') return 'accessibility'
  if (name === 'desktop_wait') {
    // Waiting for a duration or an application to launch needs no UI tree.
    const input = object(details.input)
    if (input.element || input.menu || input.menu_closed || input.surface || input.text || input.notification)
      return 'accessibility'
  }
  return null
}

function browserCategory(tool: string) {
  if (tool === 'open_in_app_browser') return 'open'
  if (tool === 'browser_navigate' || tool === 'browser_navigate_back') return 'navigate'
  if (['browser_snapshot', 'browser_find', 'browser_take_screenshot'].includes(tool)) return 'read'
  if (['browser_click', 'browser_type', 'browser_press_key', 'browser_fill_form',
    'browser_select_option', 'browser_hover', 'browser_evaluate'].includes(tool))
    return 'interact'
  return 'other'
}

const basename = (path: string) => path.split(/[\\/]/).pop() || path

function titleFor(
  request: PermissionRequest,
  details: PermissionDetails,
  t: TFunction,
) {
  if (request.presentation !== 'linksense' || !request.details)
    return request.title || t('permission.title.operation')
  switch (details.kind) {
    case 'network':
      return details.target
        ? t('permission.title.network', { target: details.target })
        : t('permission.title.operation')
    case 'files':
      if (details.files.length === 1)
        return t('permission.title.file', {
          name: basename(details.files[0].path),
        })
      if (details.files.length > 1)
        return t('permission.title.files', { count: details.files.length })
      return t('permission.title.fileChanges')
    case 'command':
      return details.operation === 'writeStdin'
        ? t('permission.title.commandInput')
        : t('permission.title.command')
    case 'permissions':
      return details.reason || t('permission.title.permissions')
    case 'tool': {
      const computer = computerToolName(details.tool)
      if (computer) return t(`permission.title.computer.${computerCategory(computer)}`)
      if (details.tool?.server === 'linksense_browser')
        return t(`permission.title.browser.${browserCategory(details.tool.name)}`)
      if (details.tool?.server)
        return t('permission.title.toolRun', {
          server: details.tool.server,
          tool: details.tool.name,
        })
      if (details.tool) return t('permission.title.tool', { tool: details.tool.name })
      return t('permission.title.operation')
    }
    default:
      return t('permission.title.operation')
  }
}

function reasonFor(
  request: PermissionRequest,
  details: PermissionDetails,
  t: TFunction,
) {
  if (request.presentation !== 'linksense' || !request.details) return details.reason
  if (details.kind !== 'tool' || !details.tool) return details.reason
  const computer = computerToolName(details.tool)
  if (computer) return t(`permission.reason.computer.${computerCategory(computer)}`)
  if (details.tool.server === 'linksense_browser')
    return t(`permission.reason.browser.${browserCategory(details.tool.name)}`)
  return details.tool.server ? t('permission.reason.tool') : undefined
}

function presentOption(
  option: PermissionOption,
  request: PermissionRequest,
  details: PermissionDetails,
  t: TFunction,
) {
  const meta = object(option._meta)
  if (request.presentation !== 'linksense' || !request.details) {
    return {
      id: option.id,
      kind: option.kind,
      label: option.label,
      ...(typeof meta.description === 'string'
        ? { description: meta.description }
        : {}),
      disabled: option.kind === 'unsupported',
    }
  }
  switch (option.kind) {
    case 'allow_once':
      return {
        id: option.id,
        kind: option.kind,
        label:
          details.kind === 'permissions'
            ? t('permission.option.allowMessage')
            : t('permission.option.allowOnce'),
        disabled: false,
      }
    case 'allow_session':
      return {
        id: option.id,
        kind: option.kind,
        label: t('permission.option.allowSession'),
        description:
          details.kind === 'files'
            ? t('permission.option.allowSessionFiles')
            : t('permission.option.allowSessionRequests'),
        disabled: false,
      }
    case 'reject_once':
      return {
        id: option.id,
        kind: option.kind,
        label:
          details.kind === 'permissions' || request.agent === 'claude'
            ? t('permission.option.decline')
            : t('permission.option.reject'),
        disabled: false,
      }
    case 'cancel':
      return {
        id: option.id,
        kind: option.kind,
        label:
          details.kind === 'tool'
            ? t('permission.option.decline')
            : t('permission.option.cancelTurn'),
        disabled: false,
      }
    case 'allow_always': {
      const execpolicy = meta.execpolicy
      if (
        Array.isArray(execpolicy) &&
        execpolicy.length > 0 &&
        execpolicy.every((value) => typeof value === 'string')
      )
        return {
          id: option.id,
          kind: option.kind,
          label: t('permission.option.execpolicy', {
            prefix: execpolicy.join(' '),
          }),
          description: t('permission.option.execpolicyDescription'),
          disabled: false,
        }
      const network = object(meta.network)
      if (
        typeof network.host === 'string' &&
        (network.action === 'allow' || network.action === 'deny')
      )
        return {
          id: option.id,
          kind: option.kind,
          label: t(
            network.action === 'allow'
              ? 'permission.option.networkAllow'
              : 'permission.option.networkDeny',
            { host: network.host },
          ),
          disabled: false,
        }
      return {
        id: option.id,
        kind: option.kind,
        label: option.label,
        disabled: false,
      }
    }
    case 'reject_always': {
      const network = object(meta.network)
      if (
        typeof network.host === 'string' &&
        (network.action === 'allow' || network.action === 'deny')
      )
        return {
          id: option.id,
          kind: option.kind,
          label: t('permission.option.networkDeny', { host: network.host }),
          disabled: false,
        }
      return {
        id: option.id,
        kind: option.kind,
        label: option.label,
        disabled: false,
      }
    }
    case 'unsupported':
      return {
        id: option.id,
        kind: option.kind,
        label: t('permission.option.unsupported'),
        disabled: true,
      }
    default:
      return {
        id: option.id,
        kind: option.kind,
        label: option.label,
        disabled: false,
      }
  }
}

/** The fallback consumes ACP fields, not provider tool names or Markdown guesses. */
export function permissionPresentation(request: PermissionRequest, t: TFunction) {
  const tool = object(request.tool_call)
  const files: PermissionDetails['files'] = []
  if (Array.isArray(tool.content)) {
    for (const entry of tool.content) {
      const block = object(entry)
      if (block.type === 'diff' && typeof block.path === 'string') {
        files.push({
          path: block.path,
          ...(typeof block.oldText === 'string' ? { before: block.oldText } : {}),
          ...(typeof block.newText === 'string' ? { after: block.newText } : {}),
        })
      }
    }
  }
  if (Array.isArray(tool.locations)) {
    for (const location of tool.locations) {
      const { path } = object(location)
      if (typeof path === 'string' && !files.some((file) => file.path === path))
        files.push({ path })
    }
  }
  const input = tool.rawInput ?? tool.raw_input
  const details: PermissionDetails =
    request.details ?? { kind: files.length ? 'files' : 'tool', files, input }
  const cancel = request.options.find((option) => option.kind === 'cancel')
  const options = request.options
    .filter((option) => option.kind !== 'cancel')
    .map((option) => presentOption(option, request, details, t))
  const category =
    details.kind === 'files'
      ? t('permission.category.files')
      : details.kind === 'command'
        ? t('permission.category.command')
        : details.kind === 'network'
          ? t('permission.category.network')
          : t('permission.category.permission')
  return {
    details,
    computerPermission: requiredComputerPermission(details),
    title: titleFor(request, details, t),
    reason: reasonFor(request, details, t),
    category,
    options,
    cancelOptionId: cancel?.id ?? null,
    cancelLabel:
      request.presentation === 'linksense' && request.details
        ? details.kind === 'tool'
          ? t('permission.option.decline')
          : t('permission.option.cancelTurn')
        : (cancel?.label ?? t('common.cancel')),
    initialOptionId:
      options.find((option) => option.kind === 'allow_once')?.id ?? null,
  }
}

interface ApprovalDiffRun {
  offset: number
  kind: 'addition' | 'deletion' | 'context'
  text: string
}

/** Keep the patch byte-for-byte intact without creating one DOM element per line. */
export function approvalDiffRuns(diff: string): ApprovalDiffRun[] {
  const runs: ApprovalDiffRun[] = []
  let offset = 0
  while (offset < diff.length) {
    const kind = diff[offset] === '+' ? 'addition' : diff[offset] === '-' ? 'deletion' : 'context'
    const previous = runs.at(-1)
    if (previous?.kind !== kind) {
      if (previous) previous.text = diff.slice(previous.offset, offset)
      runs.push({ kind, offset, text: '' })
    }
    const newline = diff.indexOf('\n', offset)
    offset = newline < 0 ? diff.length : newline + 1
  }
  const last = runs.at(-1)
  if (last) last.text = diff.slice(last.offset)
  return runs
}
