import type { TFunction } from 'i18next'

export function devServerText(t: TFunction, key: string, fallback: string): string {
  const canonical = `chat.devServer.${key}`
  const value = t(canonical, { defaultValue: '' })
  if (value !== canonical && value.trim()) return value
  const legacy = `chat.composer.devServer.${key}`
  const legacyValue = t(legacy, { defaultValue: fallback })
  return legacyValue === legacy || !legacyValue.trim() ? fallback : legacyValue
}
