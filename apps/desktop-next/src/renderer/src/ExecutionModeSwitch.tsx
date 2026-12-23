import { Cloud, Monitor } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Menu, PILL_LABEL_CLASS } from './Menu'
import type { ExecutionLocation } from './taskStart'

export function LocationIcon({ location }: { location: ExecutionLocation }) {
  return location === 'local' ? <Monitor size={15} aria-hidden="true" /> : <Cloud size={16} aria-hidden="true" />
}

interface Props {
  location: ExecutionLocation
  onChange: () => void
  disabled?: boolean
}

export function TaskLocationPicker({ location, onChange, disabled }: Props) {
  const { t } = useTranslation()
  return (
    <Menu
      className="task-location-picker"
      ariaLabel={t('mode.label') + ' · ' + t(`mode.${location}`)}
      disabled={disabled}
      trigger={<><LocationIcon location={location} /><span className={PILL_LABEL_CLASS}>{t(`mode.${location}`)}</span></>}
      entries={(['local', 'cloud'] as const).map(id => ({
        id,
        icon: <LocationIcon location={id} />,
        label: t(`mode.${id}`),
        description: t(`start.${id}Detail`),
        checked: location === id,
        onSelect: location === id ? undefined : onChange,
      }))}
    />
  )
}
