import {
  DESKTOP_INSTANCE_DESCRIPTOR_PATH,
  desktopInstanceDescriptorSchema,
  type DesktopInstanceDescriptor,
} from '@linksense/shared/desktop-device'

const DESCRIPTOR_TIMEOUT_MS = 10_000
const DESCRIPTOR_MAX_BYTES = 64 * 1024

export interface LinkSenseInstance {
  origin: string
  insecure: boolean
  descriptor: DesktopInstanceDescriptor
}

function numericVersion(value: string): number[] | null {
  if (!/^\d+\.\d+\.\d+$/u.test(value)) return null
  return value.split('.').map(part => Number(part))
}

function versionAtLeast(current: string, minimum: string): boolean {
  const currentParts = numericVersion(current)
  const minimumParts = numericVersion(minimum)
  if (!currentParts || !minimumParts) return false
  for (let index = 0; index < 3; index += 1) {
    if (currentParts[index] !== minimumParts[index]) {
      return currentParts[index]! > minimumParts[index]!
    }
  }
  return true
}

export function normalizeLinkSenseOrigin(input: string): URL {
  const value = input.trim()
  if (!value) throw new Error('Enter a LinkSense server URL')

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Enter a valid HTTP or HTTPS URL')
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('LinkSense server URL must use HTTP or HTTPS')
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('LinkSense server URL cannot include credentials, a query, or a fragment')
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new Error('LinkSense server URL must be an origin without a path')
  }

  return new URL(url.origin)
}

export async function inspectLinkSenseInstance(
  input: string,
  fetcher: typeof fetch = fetch,
  appVersion?: string,
): Promise<LinkSenseInstance> {
  const origin = normalizeLinkSenseOrigin(input)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), DESCRIPTOR_TIMEOUT_MS)

  try {
    const response = await fetcher(new URL(DESKTOP_INSTANCE_DESCRIPTOR_PATH, origin), {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: controller.signal,
    })
    if (!response.ok) {
      throw new Error(`LinkSense instance check failed (HTTP ${response.status})`)
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.toLowerCase().startsWith('application/json')) {
      throw new Error('LinkSense instance check returned a non-JSON response')
    }
    const body = await response.text()
    if (Buffer.byteLength(body, 'utf8') > DESCRIPTOR_MAX_BYTES) {
      throw new Error('LinkSense instance descriptor is too large')
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      throw new Error('LinkSense instance descriptor is not valid JSON')
    }

    const descriptor = desktopInstanceDescriptorSchema.parse(parsed)
    if (appVersion && !versionAtLeast(appVersion, descriptor.minimum_desktop_version)) {
      throw new Error(
        `LinkSense requires desktop ${descriptor.minimum_desktop_version} or newer (current ${appVersion})`,
      )
    }
    return {
      origin: origin.origin,
      insecure: origin.protocol === 'http:',
      descriptor,
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('LinkSense instance check timed out')
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}
