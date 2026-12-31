import type { Message } from '../../shared/protocol.ts'

export type SendFailureKind = 'rejected' | 'unknown'

const REMOTE_METHOD = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?([\s\S]*)$/u

/**
 * Tell an explicit RPC rejection apart from an uncertain delivery.
 *
 * Core errors arrive flattened as `<message> (code <n>)` and main-process
 * guards throw plain messages; those requests were refused before the turn
 * was accepted, so retrying is safe. A dropped IPC reply, a closed channel,
 * or `core exited (...)` while a request was in flight leaves the outcome
 * unknown: the turn may already be persisted, so callers must reconcile with
 * history instead of auto-resending.
 */
export function classifySendFailure(error: unknown): SendFailureKind {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  const message = raw.replace(/^Error:\s*/u, '')
  const match = message.match(REMOTE_METHOD)
  if (!match) return 'unknown'
  const inner = match[1].trim()
  if (/\(code -?\d+\)\s*$/u.test(inner)) return 'rejected'
  if (/^core exited\b/iu.test(inner)) return 'unknown'
  if (/^core (?:is not running|input is not writable|session changed)\b/iu.test(inner)) return 'rejected'
  return 'rejected'
}

/** Stable description of a user turn's payload for history reconciliation. */
export function userPartsSignature(parts: Message['parts']): string {
  const text = parts.filter(part => part.type === 'text').map(part => part.text).join('\n')
  const files = parts.filter(part => part.type === 'file').map(part => part.path).sort()
  const images = parts.filter(part => part.type === 'image').map(part => `${part.mime_type}:${part.data.length}`).sort()
  return JSON.stringify({ text, files, images })
}

/**
 * Find a user turn that landed on disk even though the send reply was lost.
 * Only messages the renderer had not seen before the send are considered.
 */
export function findDeliveredUserMessage(
  history: readonly Message[],
  knownIds: ReadonlySet<string>,
  parts: Message['parts'],
): Message | null {
  const signature = userPartsSignature(parts)
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index]
    if (message.role !== 'user' || knownIds.has(message.id)) continue
    if (userPartsSignature(message.parts) === signature) return message
  }
  return null
}