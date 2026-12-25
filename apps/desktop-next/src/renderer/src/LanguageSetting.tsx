import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { desktopLocales, type DesktopLocale } from '../../shared/locale'
import { setAppLanguage, useSystemLanguage } from './i18n'
import { SettingsSelect } from './SettingsSection'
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
    const language = value as DesktopLocale
    await setAppLanguage(language)
    setPreference(language)
  }

  return (
    <SettingsSelect
      className="settings-language-select"
      aria-labelledby="settings-language-heading"
      aria-describedby="settings-language-heading-description"
      value={preference}
      options={[
        { value: 'system', label: t('appearance.systemLanguage') },
        ...desktopLocales.map(locale => ({ value: locale, label: languageNames[locale] })),
      ]}
      onChange={value => void change(value)}
    />
  )
}