import { supportedLocales, type Locale } from '@linksense/shared'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { setAppLanguage, useSystemLanguage } from './i18n'
import {
  languageNames,
  readLanguagePreference,
} from './i18n/language'

export function LanguageSetting() {
  const { t } = useTranslation()
  const [preference, setPreference] = useState(() => readLanguagePreference())

  const change = async (value: string) => {
    if (value === 'system') {
      await useSystemLanguage()
      setPreference('system')
      return
    }
    const language = value as Locale
    await setAppLanguage(language)
    setPreference(language)
  }

  return (
    <div className="settings-row">
      <div className="settings-copy">
        <strong>{t('appearance.language')}</strong>
        <span>{t('appearance.languageDescription')}</span>
      </div>
      <select
        className="settings-text-input model-provider-select"
        aria-label={t('appearance.languageAria')}
        value={preference}
        onChange={(event) => void change(event.target.value)}
      >
        <option value="system">{t('appearance.systemLanguage')}</option>
        {supportedLocales.map((locale) => (
          <option key={locale} value={locale}>
            {languageNames[locale]}
          </option>
        ))}
      </select>
    </div>
  )
}
