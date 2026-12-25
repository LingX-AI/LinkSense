import type { Message } from '../../shared/protocol'

/** Current reply plus older replies replaced by Regenerate, in chronological order. */
export function messageVersions(message: Message): Message[] {
  return message.revisions?.length ? [...message.revisions, message] : [message]
}

/** Snapshot the active reply for optimistic paging while keeping nested lists flat. */
export function archivedMessageVersion(message: Message): Message {
  const { revisions: _revisions, ...snapshot } = message
  return snapshot
}
