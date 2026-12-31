import type {
  ComputerPermissionState,
  ComputerPermissions,
  ComputerStatus,
} from '../shared/protocol'

export const computerBundleIdentifier = 'org.linksense.desktop'

export const emptyComputerPermissions = (): ComputerPermissions => ({
  accessibility: 'unknown',
  screenRecording: 'unknown',
  automation: 'unknown',
})

function permissionState(value: unknown): ComputerPermissionState {
  if (value === 'granted') return 'granted'
  if (value === 'not_required') return 'notRequired'
  if (
    value === 'missing' ||
    value === 'denied' ||
    value === 'notGranted' ||
    value === 'not_granted'
  ) {
    return 'missing'
  }
  return 'unknown'
}

/** Parse the stable fields of the agent-desktop status envelope. */
export function parseComputerStatus(
  value: unknown,
): Omit<ComputerStatus, 'bundleIdentifier' | 'platform'> {
  if (value == null || typeof value !== 'object') {
    return {
      available: false,
      version: null,
      permissions: emptyComputerPermissions(),
      error: 'Computer runtime returned an invalid status',
    }
  }
  const envelope = value as { ok?: unknown; data?: unknown; error?: unknown }
  if (envelope.ok !== true || envelope.data == null || typeof envelope.data !== 'object') {
    return {
      available: false,
      version: null,
      permissions: emptyComputerPermissions(),
      error: typeof envelope.error === 'string' ? envelope.error : 'Computer runtime is unavailable',
    }
  }
  const data = envelope.data as {
    version?: unknown
    permissions?: Record<string, { state?: unknown } | undefined>
  }
  const permissions = data.permissions ?? {}
  return {
    available: true,
    version: typeof data.version === 'string' ? data.version : null,
    permissions: {
      accessibility: permissionState(permissions.accessibility?.state),
      screenRecording: permissionState(permissions.screen_recording?.state),
      automation: permissionState(permissions.automation?.state),
    },
  }
}
