import type { Message, Part } from '../../shared/protocol'

export type MessageSnapshot = ReadonlyMap<string, string>

function hash(value: string): string {
  let result = 2166136261
  for (let index = 0; index < value.length; index++) {
    result ^= value.charCodeAt(index)
    result = Math.imul(result, 16777619)
  }
  return (result >>> 0).toString(36)
}

function serialized(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return String(value)
  }
}

function partFingerprint(part: Part): string {
  switch (part.type) {
    case 'text':
    case 'thought':
      return `${part.type}:${part.text.length}:${hash(part.text)}`
    case 'tool_call':
      return [
        part.type,
        part.id,
        part.title,
        part.kind,
        part.status,
        part.output?.length ?? 0,
        hash(part.output ?? ''),
        hash(serialized(part.content)),
        hash(serialized(part.locations)),
        hash(serialized(part._meta)),
        hash(serialized(part.raw_input)),
        hash(serialized(part.raw_output)),
      ].join(':')
    case 'error':
      return `${part.type}:${part.message.length}:${hash(part.message)}`
    case 'event': {
      const data = serialized(part.data)
      return `${part.type}:${part.kind}:${data.length}:${hash(data)}`
    }
    case 'image':
      return `${part.type}:${part.mime_type}:${part.data.length}:${hash(part.data)}`
    case 'file':
      return `${part.type}:${part.path}:${part.name}`
  }
}

function messageFingerprint(message: Message): string {
  const details = [
    message.role,
    message.status,
    message.agent ?? '',
    message.stop_reason ?? '',
    message.parts.map(partFingerprint).join('|'),
    hash(serialized(message.selected_capabilities)),
    hash(serialized(message.selected_knowledge_base_ids)),
    hash(serialized(message.knowledge_citations)),
    hash(serialized(message.display)),
  ].join('\u001f')
  return hash(details)
}

export function snapshotMessages(messages: readonly Message[]): MessageSnapshot {
  return new Map(messages.map(message => [message.id, messageFingerprint(message)]))
}

/** Returns the first message that was added or changed after the saved view. */
export function findNewMessageBoundary(
  messages: readonly Message[],
  previous: MessageSnapshot | undefined,
): string | null {
  if (!previous) return null
  let changed: string | null = null
  for (const message of messages) {
    if (!previous.has(message.id)) return message.id
    if (changed === null && previous.get(message.id) !== messageFingerprint(message)) changed = message.id
  }
  return changed
}
