import { PencilIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'

interface Props {
  title: string
  description: string
  signedIn: boolean
  onEdit(trigger: HTMLButtonElement): void
}

export function LinkSenseManagementHeading({ title, description, signedIn, onEdit }: Props) {
  const { t } = useTranslation()

  return (
    <header className="settings-page-header management-page-heading">
      <div>
        <h1>{title}</h1>
        {signedIn && <p>{description}</p>}
      </div>
      {signedIn && (
        <button type="button" className="settings-action settings-primary" onClick={event => onEdit(event.currentTarget)}>
          <PencilIcon size={16} aria-hidden="true" />
          {t('common.openLinkSenseEditor')}
        </button>
      )}
    </header>
  )
}
