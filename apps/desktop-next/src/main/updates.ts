import { z } from 'zod'
import type { UpdateAsset, UpdateCheckResult } from '../shared/model-providers'

const releasesUrl = 'https://api.github.com/repos/LingX-AI/linksense/releases'
const desktopTag = 'desktop-v'
const releasePage = z.array(z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  published_at: z.iso.datetime().nullable(),
  assets: z.array(z.object({
    name: z.string(),
    state: z.string(),
    size: z.number(),
    digest: z.string().nullable().optional(),
  })),
}))

function parseVersion(value: string): number[] | null {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.exec(value)
  if (!match) return null
  const parts = match.slice(1).map(Number)
  return parts.every(Number.isSafeInteger) ? parts : null
}

export function isStableVersion(value: string): boolean {
  return parseVersion(value) !== null
}

export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return 0
  for (let index = 0; index < 3; index += 1)
    if (left[index] !== right[index]) return left[index] - right[index]
  return 0
}

function digestSha256(digest: string | null | undefined): string | null {
  if (typeof digest !== 'string') return null
  const match = /^sha256:([0-9a-f]{64})$/iu.exec(digest.trim())
  return match ? match[1].toLowerCase() : null
}

/** Build the DMG URL from our own constants, never from a URL supplied by the API. */
export function updateAssetUrl(version: string, arch: string): string {
  if (!isStableVersion(version) || !/^[a-z0-9]+$/u.test(arch)) {
    throw new Error('UPDATE_INVALID_ASSET')
  }
  return `https://github.com/LingX-AI/linksense/releases/download/${desktopTag}${version}/LinkSense-${version}-${arch}.dmg`
}

/** Desktop and Web share a repository, but have independent release versions. */
export async function checkForUpdate(
  currentVersion: string,
  fetchImpl: typeof fetch = fetch,
  target: Pick<NodeJS.Process, 'platform' | 'arch'> = process,
): Promise<UpdateCheckResult> {
  const empty = { currentVersion, latestVersion: null, available: false, releaseUrl: null, error: null }
  const windows = target.platform === 'win32' && target.arch === 'x64'
  const macArm64 = target.platform === 'darwin' && target.arch === 'arm64'
  if (!windows && !macArm64) return empty
  const failed = { ...empty, error: 'UPDATE_CHECK_FAILED' }
  if (!parseVersion(currentVersion)) return failed
  let latestVersion: string | null = null
  let latestAsset: UpdateAsset | null = null
  const signal = AbortSignal.timeout(8_000)
  try {
    // One time budget for all pages. Never follow a URL supplied in an API response.
    for (let page = 1; page <= 3; page++) {
      const response = await fetchImpl(`${releasesUrl}?per_page=100&page=${page}`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'LinkSense-desktop',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        redirect: 'error',
        signal,
      })
      if (!response.ok) return failed
      const releases = releasePage.safeParse(await response.json())
      if (!releases.success) return failed
      for (const release of releases.data) {
        if (release.draft || release.prerelease || !release.published_at || !release.tag_name.startsWith(desktopTag)) continue
        const version = release.tag_name.slice(desktopTag.length)
        if (version.startsWith('v') || !parseVersion(version)) continue
        const file = `LinkSense-${version}-${target.arch}`
        const compatible = release.assets.some(asset =>
          asset.state === 'uploaded' && asset.size > 0 &&
          (windows ? asset.name === `${file}.exe` : asset.name === `${file}.dmg` || asset.name === `${file}.zip`))
        if (!compatible || (latestVersion && compareVersions(version, latestVersion) <= 0)) continue
        const dmg = macArm64
          ? release.assets.find(asset =>
              asset.state === 'uploaded' && asset.size > 0 && asset.name === `${file}.dmg`)
          : undefined
        latestVersion = version
        latestAsset = dmg ? {
          name: dmg.name,
          size: dmg.size,
          sha256: digestSha256(dmg.digest),
        } : null
      }
      if (!response.headers.get('link')?.includes('rel="next"')) break
      if (page === 3 && !latestVersion) return failed
    }
  } catch {
    return failed
  }
  const available = latestVersion !== null && compareVersions(latestVersion, currentVersion) > 0
  return {
    currentVersion,
    latestVersion,
    available,
    releaseUrl: available ? `https://github.com/LingX-AI/linksense/releases/tag/${desktopTag}${latestVersion}` : null,
    error: null,
    ...(available && latestAsset ? { asset: latestAsset } : {}),
  }
}