/** Plain text from harness/tool result payloads (Pi content blocks, Claude stdout/file, legacy JSON). */

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function contentBlockText(block: unknown): string | null {
  if (typeof block === 'string') return block
  const entry = record(block)
  if (!entry) return null
  if (typeof entry.text === 'string') return entry.text
  const resource = record(entry.resource)
  if (resource && typeof resource.text === 'string') return resource.text
  if (typeof entry.content === 'string') return entry.content
  return null
}

function contentText(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return null
  return value
    .map(contentBlockText)
    .filter((text): text is string => text !== null)
    .join('\n')
}

function envelopeText(value: unknown): string | null {
  if (Array.isArray(value)) return contentText(value)
  const entry = record(value)
  if (!entry) return null
  if (Array.isArray(entry.content)) return contentText(entry.content) ?? ''
  if (typeof entry.stdout === 'string' || typeof entry.stderr === 'string') {
    const pieces = [entry.stdout, entry.stderr]
      .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
      .map((part) => part.replace(/\n+$/, ''))
    return pieces.join('\n')
  }
  const file = record(entry.file)
  if (file && typeof file.content === 'string') return file.content
  if (entry.type === 'text' && typeof entry.text === 'string') return entry.text
  if (typeof entry.output === 'string') return entry.output
  return null
}

function looksLikeEnvelope(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => {
      const entry = record(item)
      return entry !== null && typeof entry.type === 'string' && typeof entry.text === 'string'
    })
  }
  const entry = record(value)
  if (!entry) return false
  if (Array.isArray(entry.content)) return true
  if (typeof entry.stdout === 'string' || typeof entry.stderr === 'string') return true
  const file = record(entry.file)
  if (file && typeof file.content === 'string') return true
  return entry.type === 'text' && typeof entry.text === 'string'
}

function parsedEnvelope(value: string): unknown {
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return looksLikeEnvelope(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/** Convert a stored or raw tool result into readable text without losing plain command output. */
export function toolOutputText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') {
    const parsed = parsedEnvelope(value)
    if (parsed === undefined) return value
    return envelopeText(parsed) ?? value
  }
  const text = envelopeText(value)
  if (text !== null) return text
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value, null, 2) ?? ''
  } catch {
    return ''
  }
}
