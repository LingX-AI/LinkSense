import { useTranslation } from 'react-i18next'
import type { ThemePreference } from '../../shared/protocol'
import { SettingsSection } from './SettingsSection'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'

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
    >
      <RadioGroup name="linksense-theme" value={theme} onValueChange={next => onThemeChange(next as ThemePreference)} aria-label={t('appearance.themeAria')} className="settings-card settings-themes">
        {themes.map(choice => (
          <label className="settings-theme-option" key={choice}>
            <RadioGroupItem value={choice} className="sr-only" />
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
      </RadioGroup>
    </SettingsSection>
  )
}
