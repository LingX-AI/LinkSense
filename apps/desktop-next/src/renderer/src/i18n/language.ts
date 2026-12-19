import { type Locale } from '@linksense/shared'

export const LANGUAGE_STORAGE_KEY = 'linksense.language'

export const languageNames: Record<Locale, string> = {
  'zh-CN': '简体中文',
  'en-US': 'English',
  'es-ES': 'Español',
  'pt-BR': 'Português (Brasil)',
  'fr-FR': 'Français',
  'ja-JP': '日本語',
}

export function normalizeLanguage(
  value: string | null | undefined,
): Locale | null {
  if (!value) return null
  const normalized = value.toLowerCase()
  if (normalized.startsWith('zh')) return 'zh-CN'
  if (normalized.startsWith('en')) return 'en-US'
  if (normalized.startsWith('es')) return 'es-ES'
  if (normalized.startsWith('pt')) return 'pt-BR'
  if (normalized.startsWith('fr')) return 'fr-FR'
  if (normalized.startsWith('ja')) return 'ja-JP'
  return null
}

export function resolveBrowserLanguage(
  languages: readonly string[] | undefined,
  language: string | null | undefined,
): Locale {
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
}): Locale {
  return (
    normalizeLanguage(input.stored) ??
    resolveBrowserLanguage(input.languages, input.language)
  )
}

export function readLanguagePreference(): Locale | 'system' {
  if (typeof window === 'undefined') return 'system'
  try {
    return normalizeLanguage(
      window.localStorage.getItem(LANGUAGE_STORAGE_KEY),
    ) ?? 'system'
  } catch {
    return 'system'
  }
}
