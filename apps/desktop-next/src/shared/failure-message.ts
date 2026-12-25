/** Maximum length of upstream error detail kept in a transcript error message. */
export const FAILURE_DETAIL_LIMIT = 4000

/** Attach concrete upstream details to a stable error code without losing the code. */
export function failureWithDetail(code: string, detail?: unknown): string {
  const text = (typeof detail === 'string'
    ? detail
    : detail == null ? '' : String(detail)
  ).trim().slice(0, FAILURE_DETAIL_LIMIT)
  if (!text || text === code) return code
  if (text.startsWith(code + '\n')) return text
  return `${code}\n${text}`
}

const codePattern = /^[A-Z][A-Z0-9_]{2,}$/

/** Split messages written as `CODE\\ndetail` (or legacy `CODE: detail`) for display and diagnosis. */
export function splitFailureMessage(message: string): { code: string | null; detail: string } {
  const raw = message.trim()
  const explicit = raw.match(/^([A-Z][A-Z0-9_]{2,})(?::|\n)\s*([\s\S]*)$/)
  if (explicit) {
    const detail = explicit[2].trim()
    return { code: explicit[1], detail: detail === explicit[1] ? '' : detail }
  }
  if (codePattern.test(raw)) return { code: raw, detail: '' }
  return { code: null, detail: raw }
}

/** Turn an unknown thrown value into a readable upstream detail with cause messages. */
export function describeFailureCause(error: unknown): string {
  const parts: string[] = []
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current != null && !seen.has(current) && parts.length < 4) {
    seen.add(current)
    if (current instanceof Error) {
      const message = current.message?.trim()
      if (message) parts.push(message)
      else if (current.name) parts.push(current.name)
      current = current.cause
    } else if (typeof current === 'string') {
      const text = current.trim()
      if (text) parts.push(text)
      break
    } else {
      try { parts.push(JSON.stringify(current)) } catch { parts.push(String(current)) }
      break
    }
  }
  return [...new Set(parts)].join('\nCaused by: ').slice(0, FAILURE_DETAIL_LIMIT)
}
