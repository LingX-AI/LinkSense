export const supportedLocales = [
  'zh-CN',
  'en-US',
  'es-ES',
  'pt-BR',
  'fr-FR',
  'ja-JP',
] as const

export type SupportedLocale = (typeof supportedLocales)[number]

export function resolveLocale(value: string): SupportedLocale {
  const language = value.trim().toLowerCase().split(/[-_]/u, 1)[0]
  switch (language) {
    case 'zh':
      return 'zh-CN'
    case 'es':
      return 'es-ES'
    case 'pt':
      return 'pt-BR'
    case 'fr':
      return 'fr-FR'
    case 'ja':
      return 'ja-JP'
    default:
      return 'en-US'
  }
}
