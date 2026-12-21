import type { Part } from './protocol.ts'

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every(key => keys.includes(key))
}

function contentText(blocks: unknown[]): string | null {
  const texts: string[] = []
  for (const block of blocks) {
    const entry = record(block)
    if (entry?.type !== 'text' || typeof entry.text !== 'string' ||
        !hasOnlyKeys(entry, ['type', 'text', 'annotations', '_meta'])) return null
    texts.push(entry.text)
  }
  return texts.join('\n')
}

function envelopeText(value: unknown): string | null {
  if (Array.isArray(value)) return value.length ? contentText(value) : null
  const entry = record(value)
  if (!entry) return null
  if (Array.isArray(entry.content) && hasOnlyKeys(entry, ['content', 'details', 'isError', '_meta']) &&
      (entry.content.length || 'details' in entry || 'isError' in entry)) {
    return contentText(entry.content)
  }
  if (typeof entry.stdout === 'string' && typeof entry.stderr === 'string' &&
      hasOnlyKeys(entry, ['stdout', 'stderr', 'exitCode', 'interrupted'])) {
    return [entry.stdout, entry.stderr].filter(part => part.trim()).map(part => part.replace(/\n+$/, '')).join('\n')
  }
  const file = record(entry.file)
  if (entry.type === 'text' && file && typeof file.filePath === 'string' && typeof file.content === 'string' &&
      hasOnlyKeys(entry, ['type', 'file']) && hasOnlyKeys(file, ['filePath', 'content', 'numLines', 'startLine', 'totalLines'])) {
    return file.content
  }
  return entry.type === 'text' && typeof entry.text === 'string' && hasOnlyKeys(entry, ['type', 'text'])
    ? entry.text : null
}

/** Extract confirmed result envelopes once. A string is already tool output. */
export function toolOutputText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  const text = envelopeText(value)
  if (text !== null) return text
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value, null, 2) ?? ''
  } catch {
    return ''
  }
}

/** Old harness records may contain serialized envelopes. ACP content already yields plain text. */
export function storedToolOutputText(part: Extract<Part, { type: 'tool_call' }>): string {
  const output = part.output ?? ''
  if (part._meta?.toolOutputFormat === 'text' || part.content?.length || !/^\s*[{[]/u.test(output)) return output
  try {
    return envelopeText(JSON.parse(output)) ?? output
  } catch {
    return output
  }
}
