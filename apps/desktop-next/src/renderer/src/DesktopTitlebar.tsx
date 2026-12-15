import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { IconSidebarToggle } from './icons'

const isMac = navigator.platform.startsWith('Mac')

export function SidebarTitlebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  return (
    <div className={`titlebar sidebar-titlebar${isMac ? ' with-traffic-lights' : ''}`}>
      <button
        type="button"
        className="icon-btn no-drag"
        onClick={onClose}
        aria-label={t('nav.closeSidebar')}
        title={t('nav.closeSidebar')}
        tabIndex={open ? 0 : -1}
      >
        <IconSidebarToggle open size={17} />
      </button>
    </div>
  )
}

interface Props {
  title: string
  sidebarOpen: boolean
  onOpenSidebar: () => void
  onRename?: () => void
  mode?: ReactNode
  actions?: ReactNode
}

export function DesktopTitlebar({ title, sidebarOpen, onOpenSidebar, onRename, mode, actions }: Props) {
  const { t } = useTranslation()
  return (
    <header className={`titlebar main-titlebar${!sidebarOpen && isMac ? ' with-traffic-lights' : ''}`}>
      {!sidebarOpen && (
        <button
          type="button"
          className="icon-btn no-drag"
          onClick={onOpenSidebar}
          aria-label={t('nav.openSidebar')}
          title={t('nav.openSidebar')}
        >
          <IconSidebarToggle open={false} size={17} />
        </button>
      )}
      <div className="main-title" title={title}>
        {onRename ? (
          <button type="button" className="main-title-rename" aria-haspopup="dialog" aria-keyshortcuts="F2"
            aria-description={t('nav.renameChat')}
            onClick={onRename}
            onKeyDown={event => {
              if (event.key !== 'F2') return
              event.preventDefault()
              onRename()
            }}>
            {title}
          </button>
        ) : title}
      </div>
      {mode}
      {actions && <div className="desktop-titlebar-actions">{actions}</div>}
    </header>
  )
}
