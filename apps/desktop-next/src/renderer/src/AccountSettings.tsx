import { useTranslation } from 'react-i18next'
import type { LinkSenseAccountSettings, LinkSenseConnectionState } from '../../shared/linksense'
import { settingsIcons } from './settingsCatalog'
import { ConnectionPrompt } from './LinkSenseManagementPage'
import { InlineEditor } from './InlineEditor'
import { cloudAccount } from './useCloudHistory'

interface Props {
  target: LinkSenseAccountSettings
  connection: LinkSenseConnectionState | null
  onConnect(): void
}

export function AccountSettings({ target, connection, onConnect }: Props) {
  const { t } = useTranslation()
  const scope = cloudAccount(connection)
  if (!scope) return (
    <ConnectionPrompt icon={settingsIcons[target]} description={t('settings.editor.signIn')} onConnect={onConnect} />
  )

  return <InlineEditor key={scope} target={target} accountScope={scope} />
}
