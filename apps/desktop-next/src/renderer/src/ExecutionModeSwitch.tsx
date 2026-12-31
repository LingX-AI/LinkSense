import { Cloud, Monitor } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { COMPOSER_PILL_COLLAPSE_CLASS, COMPOSER_PILL_HIDE_CLASS, Menu, PILL_CLASS, PILL_LABEL_CLASS } from './Menu'
import { cn } from '@/lib/utils'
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
      className="task-location-picker flex-none"
      ariaLabel={t('mode.label') + ' · ' + t(`mode.${location}`)}
      disabled={disabled}
      triggerClassName={cn(PILL_CLASS, COMPOSER_PILL_COLLAPSE_CLASS)}
      popoverClassName="w-[min(280px,var(--available-width))] [&_[role^=menuitem]]:min-h-12"
      trigger={<><LocationIcon location={location} /><span className={cn(PILL_LABEL_CLASS, COMPOSER_PILL_HIDE_CLASS)}>{t(`mode.${location}`)}</span></>}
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
