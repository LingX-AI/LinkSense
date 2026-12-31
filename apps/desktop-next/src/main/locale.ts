import { desktopLocales, type DesktopLocale } from '../shared/locale.ts'

export const supportedLocales = desktopLocales

export type SupportedLocale = DesktopLocale

export function resolveLocale(value: string): SupportedLocale {
  const language = value.trim().toLowerCase().split(/[-_]/u, 1)[0]
  return language === 'zh' ? 'zh-CN' : 'en-US'
}