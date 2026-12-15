import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { IconSidebarToggle } from './icons'

const isMac = navigator.platform.startsWith('Mac')

export function SidebarTitlebar({ open, onClose, children }: { open: boolean; onClose: () => void; children?: ReactNode }) {
  const { t } = useTranslation()
  return (
    <div className={`titlebar sidebar-titlebar${isMac ? ' with-traffic-lights' : ''}`}>
      {children}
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
  workspace?: ReactNode
  mode?: ReactNode
  actions?: ReactNode
}

export function DesktopTitlebar({ title, sidebarOpen, onOpenSidebar, workspace, mode, actions }: Props) {
  const { t } = useTranslation()
  return (
    <header className={`titlebar main-titlebar${!sidebarOpen && isMac ? ' with-traffic-lights' : ''}`}>
      {!sidebarOpen && workspace}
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
      <div className="main-title" title={title}>{title}</div>
      {mode}
      {actions && <div className="desktop-titlebar-actions">{actions}</div>}
    </header>
  )
}
