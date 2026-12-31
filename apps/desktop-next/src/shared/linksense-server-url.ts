import { hasProtocol, parseURL } from 'ufo'

function isLocalOrIpLiteral(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/gu, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  if (host.includes(':')) return true
  return /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host)
}

/** Accept a user-friendly server address and reduce it to a canonical HTTP(S) origin. */
export function normalizeLinkSenseServerUrl(value: string): string | null {
  const input = value.trim()
  if (!input || /[\u0000-\u001f\u007f]/u.test(input)) return null
  if (input.startsWith('/') && !input.startsWith('//')) return null

  const explicit = hasProtocol(input, { strict: true })
  const protocolRelative = input.startsWith('//')
  const parsed = parseURL(explicit || protocolRelative ? input : `http://${input}`)
  if (parsed.auth || !parsed.host) return null
  if (explicit && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null

  let host: URL
  try {
    host = new URL(`${explicit ? parsed.protocol : 'http:'}//${parsed.host}`)
  } catch {
    return null
  }
  if (!host.hostname || host.username || host.password) return null
  if (explicit) return host.origin

  const scheme = host.port === '443'
    ? 'https:'
    : host.port || isLocalOrIpLiteral(host.hostname) ? 'http:' : 'https:'
  return new URL(`${scheme}//${parsed.host}`).origin
}
