import { localRuntimeError } from './modelPresentation.ts'

/**
 * Strip Electron IPC / core RPC implementation details before an error reaches
 * the UI, without hiding the actionable message underneath.
 */
export function cleanErrorMessage(raw: string): string {
  return raw
    .replace(/^Error:\s*/, '')
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
    .replace(/\s*\(code -?\d+\)\s*$/, '')
}

export function userErrorMessage(err: unknown, t: (key: string) => string): string {
  const raw = err instanceof Error ? err.message : String(err)
  const message = cleanErrorMessage(raw)
  if (/auto mode disabled by settings/i.test(message)) {
    return t('chat.autoModeDisabled')
  }
  return localRuntimeError(message, t)
}