import { useTranslation } from 'react-i18next'
import type { ThemePreference } from '../../shared/protocol'
import { SunMoonIcon } from 'lucide-react'
import { SettingsSection } from './SettingsSection'

const themes = ['system', 'light', 'dark'] as const

interface Props {
  theme: ThemePreference
  onThemeChange: (theme: ThemePreference) => void
}

export function AppearanceSettings({ theme, onThemeChange }: Props) {
  const { t } = useTranslation()
  return (
    <SettingsSection
      id="settings-appearance-heading"
      title={t('appearance.theme')}
      description={t('appearance.themeDescription')}
      icon={SunMoonIcon}
    >
      <fieldset className="settings-card settings-themes">
        <legend className="sr-only">{t('appearance.themeAria')}</legend>
        {themes.map(choice => (
          <label className="settings-theme-option" key={choice}>
            <input
              type="radio"
              className="sr-only"
              name="linksense-theme"
              value={choice}
              checked={theme === choice}
              onChange={() => onThemeChange(choice)}
            />
            <span className="settings-theme-choice">
              <span className="settings-theme-preview" aria-hidden="true">
                {(choice === 'system' ? ['light', 'dark'] : [choice]).map(preview => (
                  <span className="settings-theme-window" data-preview-theme={preview} key={preview}>
                    <span className="settings-theme-rail" />
                    <span className="settings-theme-content"><i /><i /></span>
                  </span>
                ))}
              </span>
              <span className="settings-theme-caption">
                <span>{t(`appearance.${choice}`)}</span>
                <span className="settings-theme-radio" aria-hidden="true" />
              </span>
            </span>
          </label>
        ))}
      </fieldset>
    </SettingsSection>
  )
}
