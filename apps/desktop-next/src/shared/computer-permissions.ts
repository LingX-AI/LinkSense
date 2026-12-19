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
export function computerToolName(tool: PermissionDetails['tool']): string | null {
  if (!tool || typeof tool.name !== 'string') return null
  if (tool.server === 'linksense_computer') return tool.name
  const prefix = 'mcp__linksense_computer__'
  return !tool.server && tool.name.startsWith(prefix) ? tool.name.slice(prefix.length) : null
}
