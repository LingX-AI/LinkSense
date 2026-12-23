import type { DesktopLocale } from '../../../shared/locale.ts'

export const LANGUAGE_STORAGE_KEY = 'linksense.language'

export const languageNames: Record<DesktopLocale, string> = {
  'zh-CN': '简体中文',
  'en-US': 'English',
}

export function normalizeLanguage(
  value: string | null | undefined,
): DesktopLocale | null {
  if (!value) return null
  const normalized = value.toLowerCase()
  if (normalized.startsWith('zh')) return 'zh-CN'
  if (normalized.startsWith('en')) return 'en-US'
  return null
}

export function resolveBrowserLanguage(
  languages: readonly string[] | undefined,
  language: string | null | undefined,
): DesktopLocale {
  const candidates = languages?.length ? languages : language ? [language] : []
  for (const candidate of candidates) {
    const normalized = normalizeLanguage(candidate)
    if (normalized) return normalized
  }
  return 'zh-CN'
}

export function resolveInitialLanguage(input: {
  stored?: string | null
  languages?: readonly string[]
  language?: string | null
}): DesktopLocale {
  return (
    normalizeLanguage(input.stored) ??
    resolveBrowserLanguage(input.languages, input.language)
  )
}

export function readLanguagePreference(): DesktopLocale | 'system' {
  if (typeof window === 'undefined') return 'system'
  try {
    return normalizeLanguage(
      window.localStorage.getItem(LANGUAGE_STORAGE_KEY),
    ) ?? 'system'
  } catch {
    return 'system'
  }
}
