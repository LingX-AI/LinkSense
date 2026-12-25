import { localeSchema } from '@linksense/shared'
import { z } from 'zod'
import type { ComputerStatus, PermissionDetails } from './protocol'

export const computerGuideRequest = z.strictObject({
  id: z.uuid(),
  permission: z.enum(['accessibility', 'screenRecording']),
  locale: localeSchema,
})
export type ComputerGuideRequest = z.infer<typeof computerGuideRequest>
export type ComputerPermissionTarget = ComputerGuideRequest['permission']

/** OS readiness never substitutes for the task's one-shot approval. */
export function computerPermissionReady(status: ComputerStatus | null, target: ComputerPermissionTarget): boolean {
  if (!status?.available) return false
  const state = status.permissions[target]
  return state === 'granted' ||
    (status.platform === 'win32' && target === 'screenRecording' && state === 'notRequired')
}

/** Codex identifies the server separately. Claude includes it in the MCP tool name. */
const computerReadTools = new Set([
  'desktop_snapshot',
  'desktop_find',
  'desktop_get',
  'desktop_is',
])
const computerInteractTools = new Set([
  'desktop_click',
  'desktop_type',
  'desktop_press',
  'desktop_focus_window',
  'desktop_select',
  'desktop_set_value',
  'desktop_scroll',
])

export function computerCategory(tool: string) {
  if (tool === 'desktop_screenshot') return 'capture'
  if (computerReadTools.has(tool)) return 'read'
  if (computerInteractTools.has(tool)) return 'interact'
  return 'other'
}

/** The OS permission a Computer Use tool needs before the one-shot task grant can run it. */
export function requiredComputerPermission(
  tool: string,
  input: Record<string, unknown> = {},
): ComputerPermissionTarget | null {
  const category = computerCategory(tool)
  if (category === 'capture') return 'screenRecording'
  if (category === 'read' || category === 'interact') return 'accessibility'
  if (tool === 'desktop_wait') {
    // Waiting for a duration or an application to launch needs no UI tree.
    if (input.element || input.menu || input.menu_closed || input.surface || input.text || input.notification)
      return 'accessibility'
  }
  return null
}

export function computerToolName(tool: PermissionDetails['tool']): string | null {
  if (!tool || typeof tool.name !== 'string') return null
  if (tool.server === 'linksense_computer') return tool.name
  const prefix = 'mcp__linksense_computer__'
  return !tool.server && tool.name.startsWith(prefix) ? tool.name.slice(prefix.length) : null
}
