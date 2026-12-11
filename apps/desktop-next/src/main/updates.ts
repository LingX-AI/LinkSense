import type { UpdateCheckResult } from '../shared/model-providers'

const latestReleaseUrl =
  'https://api.github.com/repos/LingX-AI/linksense/releases/latest'

function parseVersion(value: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/u.exec(value.trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return 0
  for (let index = 0; index < 3; index += 1)
    if (left[index] !== right[index]) return left[index]! - right[index]!
  return 0
}

/** Compare the running app against the latest published GitHub release. */
export async function checkForUpdate(
  currentVersion: string,
  fetchImpl: typeof fetch = fetch,
): Promise<UpdateCheckResult> {
  try {
    const response = await fetchImpl(latestReleaseUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'LinkSense-desktop',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    })
    if (!response.ok)
      return result(currentVersion, null, false, null, `GitHub returned HTTP ${response.status}`)
    const data = (await response.json()) as unknown
    if (!data || typeof data !== 'object')
      return result(currentVersion, null, false, null, 'Invalid release response')
    const record = data as Record<string, unknown>
    if (record.draft === true || record.prerelease === true)
      return result(currentVersion, null, false, null, null)
    if (typeof record.tag_name !== 'string' || typeof record.html_url !== 'string')
      return result(currentVersion, null, false, null, 'Invalid release metadata')
    const latestVersion = record.tag_name.replace(/^v/u, '')
    return result(
      currentVersion,
      latestVersion,
      compareVersions(latestVersion, currentVersion) > 0,
      record.html_url,
      null,
    )
  } catch (error) {
    return result(
      currentVersion,
      null,
      false,
      null,
      error instanceof Error ? error.message : String(error),
    )
  }
}

function result(
  currentVersion: string,
  latestVersion: string | null,
  available: boolean,
  releaseUrl: string | null,
  error: string | null,
): UpdateCheckResult {
  return { currentVersion, latestVersion, available, releaseUrl, error }
}
