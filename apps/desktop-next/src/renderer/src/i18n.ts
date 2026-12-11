import { supportedLocales, type Locale } from '@linksense/shared'
import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

import { enUS } from './i18n/en-US'
import { esES } from './i18n/es-ES'
import { frFR } from './i18n/fr-FR'
import { jaJP } from './i18n/ja-JP'
import { ptBR } from './i18n/pt-BR'
import {
  LANGUAGE_STORAGE_KEY,
  readLanguagePreference,
  resolveBrowserLanguage,
  resolveInitialLanguage,
} from './i18n/language'
import { zhCN } from './i18n/zh-CN'

const resources = {
  'zh-CN': { translation: zhCN },
  'en-US': { translation: enUS },
  'es-ES': { translation: esES },
  'pt-BR': { translation: ptBR },
  'fr-FR': { translation: frFR },
  'ja-JP': { translation: jaJP },
}

const storedLanguage = readLanguagePreference()
const initialLanguage = resolveInitialLanguage({
  stored: storedLanguage === 'system' ? null : storedLanguage,
  languages: typeof navigator === 'undefined' ? undefined : navigator.languages,
  language: typeof navigator === 'undefined' ? null : navigator.language,
})

void i18n.use(initReactI18next).init({
  resources,
  lng: initialLanguage,
  fallbackLng: 'zh-CN',
  supportedLngs: [...supportedLocales],
  interpolation: { escapeValue: false },
  returnNull: false,
})

i18n.on('languageChanged', (language) => {
  document.documentElement.lang = language
})
document.documentElement.lang = initialLanguage

export async function setAppLanguage(language: Locale): Promise<void> {
  localStorage.setItem(LANGUAGE_STORAGE_KEY, language)
  await i18n.changeLanguage(language)
}

export async function useSystemLanguage(): Promise<void> {
  localStorage.removeItem(LANGUAGE_STORAGE_KEY)
  const language = resolveBrowserLanguage(
    navigator.languages,
    navigator.language,
  )
  await i18n.changeLanguage(language)
}

export { i18n }
