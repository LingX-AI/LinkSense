import { useTranslation } from 'react-i18next'

export type ExecutionMode = 'local' | 'cloud'

interface Props {
  mode: ExecutionMode
  onChange: (mode: ExecutionMode) => void
  tabIndex?: number
  disabled?: boolean
}

/** One product, two execution backends: local native agents and LinkSense Cloud tasks. */
export function ExecutionModeSwitch({
  mode,
  onChange,
  tabIndex,
  disabled = false,
}: Props) {
  const { t } = useTranslation()
  return (
    <div
      className="execution-mode-switch"
      role="group"
      aria-label={t('mode.label')}
    >
      <button
        type="button"
        className={mode === 'local' ? 'is-active' : ''}
        aria-pressed={mode === 'local'}
        tabIndex={tabIndex}
        disabled={disabled}
        onClick={() => onChange('local')}
      >
        {t('mode.local')}
      </button>
      <button
        type="button"
        className={mode === 'cloud' ? 'is-active' : ''}
        aria-pressed={mode === 'cloud'}
        tabIndex={tabIndex}
        disabled={disabled}
        onClick={() => onChange('cloud')}
      >
        {t('mode.cloud')}
      </button>
    </div>
  )
}
