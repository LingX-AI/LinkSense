import { PencilIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'

interface Props {
  description: string
  signedIn: boolean
  onEdit(trigger: HTMLButtonElement): void
}

export function LinkSenseManagementHeading({ description, signedIn, onEdit }: Props) {
  const { t } = useTranslation()
  if (!signedIn) return null

  return (
    <header className="settings-page-header management-page-heading">
      <div>
        <p className="text-[var(--ls-muted)]">{description}</p>
      </div>
      <button type="button" className="settings-action settings-primary" onClick={event => onEdit(event.currentTarget)}>
        <PencilIcon size={16} aria-hidden="true" />
        {t('common.openLinkSenseEditor')}
      </button>
    </header>
  )
}
