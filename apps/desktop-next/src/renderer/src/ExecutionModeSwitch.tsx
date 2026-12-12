import { useTranslation } from 'react-i18next'

type ExecutionMode = 'local' | 'cloud'

interface Props {
  mode: ExecutionMode
  onChange: (mode: ExecutionMode) => void
  disabled?: boolean
}

export function ExecutionModeSwitch({ mode, onChange, disabled = false }: Props) {
  const { t } = useTranslation()
  return (
    <select
      className="pill execution-mode-switch"
      aria-label={t('mode.label')}
      title={t('mode.label')}
      value={mode}
      disabled={disabled}
      onChange={event => onChange(event.target.value === 'cloud' ? 'cloud' : 'local')}
    >
      <option value="local">{t('mode.local')}</option>
      <option value="cloud">{t('mode.cloud')}</option>
    </select>
  )
}
