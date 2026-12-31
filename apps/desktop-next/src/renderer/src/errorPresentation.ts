import { describeFailureCause } from '../../shared/failure-message.ts'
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

export function userErrorMessage(err: unknown, t: (key: string) => string, guidance?: string): string {
  const reason = localRuntimeError(cleanErrorMessage(describeFailureCause(err)), t)
  return guidance && guidance !== reason ? [reason, guidance].join('\n') : reason
}
