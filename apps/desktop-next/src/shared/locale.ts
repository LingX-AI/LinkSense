export const desktopLocales = ['zh-CN', 'en-US'] as const

export type DesktopLocale = (typeof desktopLocales)[number]
