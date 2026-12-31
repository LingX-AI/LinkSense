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

const maxFailureDepth = 4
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

/** Keep the reason, never a serialized request, stack trace or credential. */
export function safeFailureText(text: string, ...secrets: string[]): string {
  // An SDK message can itself contain another serialized error and its request.
  const envelope = /\{\s*"/u
  let start = text.search(envelope)
  for (let depth = 0; start >= 0 && depth < maxFailureDepth; depth++) {
    const end = text.lastIndexOf('}') + 1
    try {
      const payload: unknown = JSON.parse(text.slice(start, end))
      text = text.slice(0, start) + failureText(payload) + text.slice(end)
      start = text.search(envelope)
    } catch {
      break
    }
  }
  // Never expose a truncated or excessively nested payload.
  if (start >= 0) text = text.slice(0, start)
  for (const secret of secrets) if (secret) text = text.replaceAll(secret, '[redacted]')
  return text
    .replace(/\b(Bearer|Basic)[ \t]+[^\s"',;]+/giu, '$1 [redacted]')
    .replace(/(\b(?:authorization|cookie|set-cookie)["']?[ \t]*[:=][ \t]*)[^\r\n]*/giu, '$1[redacted]')
    .replace(/(\b(?:x-api-key|api[ _-]?key|access[_-]?token|refresh[_-]?token|token|password|secret|signature)["']?[ \t]*[:=][ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&]+)/giu, '$1[redacted]')
    .replace(/([?&](?:key|sig|auth|credential)=)[^&\s]+/giu, '$1[redacted]')
    .replace(/\bsk-[a-z0-9_-]{8,}/giu, '[redacted]')
    .replace(/(https?:\/\/)[^/\s@]+@/giu, '$1[redacted]@')
    .split(/\r?\n[ \t]+at[ \t]+/u, 1)[0]
    .trim().slice(0, FAILURE_DETAIL_LIMIT)
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** Error envelopes are shared by native providers and SDKs. Only read diagnostic fields. */
export function failureText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  const top = record(value)
  const nested = top.error ?? record(top.response).error
  const error = record(nested)
  for (const field of [error.message, error.detail, error.reason, top.message, top.detail, top.reason, nested, error.code, top.code, top.error_code]) {
    if (typeof field === 'string' && field.trim()) return field.trim()
  }
  return ''
}

/** Classify recovery separately from what the user sees, including errors in old transcripts. */
export function providerFailureCode(detail: string, status?: number) {
  // Legacy SDK messages may only have a status in the text. Ignore record IDs and line numbers.
  const http = status?.toString() ?? detail.match(/\b(?:HTTP(?:\/[\d.]+)?|status(?: code)?|API error|request rejected)[\s:(]+(\d{3})\b/iu)?.[1] ?? detail
  if (http === '401' || http === '403') return 'MODEL_PROVIDER_AUTHENTICATION_FAILED'
  if (http === '402' || http === '429') return 'MODEL_PROVIDER_RATE_LIMITED'
  if (/^(?:401\s+unauthorized|403\s+forbidden)\b|^(?:unauthorized|forbidden)(?:$|:)/iu.test(detail)
    || /\b(?:authentication_error|invalid_api_key|model_provider_authentication_failed)\b|(?:invalid|incorrect) api key|the model provider denied access/iu.test(detail))
    return 'MODEL_PROVIDER_AUTHENTICATION_FAILED'
  if (/rate[ _-]?limit|too many requests|usage limit|insufficient_quota|quota[ _-]exceeded|overloaded_error|server[ _-]is[ _-]overloaded/iu.test(detail))
    return 'MODEL_PROVIDER_RATE_LIMITED'
}

/** Turn an unknown thrown value into a readable upstream detail with cause messages. */
export function describeFailureCause(error: unknown, ...secrets: string[]): string {
  const parts = new Set<string>()
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current != null && !seen.has(current) && seen.size < maxFailureDepth) {
    seen.add(current)
    const message = safeFailureText(failureText(current) || (current instanceof Error ? current.name : ''), ...secrets)
    if (message) parts.add(message)
    current = record(current).cause
  }
  return [...parts].join('\nCaused by: ').slice(0, FAILURE_DETAIL_LIMIT)
}
