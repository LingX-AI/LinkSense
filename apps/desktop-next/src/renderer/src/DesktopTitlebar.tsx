import { conversationSchema } from '@linksense/shared'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { IconSidebarToggle } from './icons'

const isMac = navigator.platform.startsWith('Mac')

export interface TitlebarNavigation {
  canGoBack: boolean
  canGoForward: boolean
  onBack: () => void
  onForward: () => void
}

function TitlebarNavigationButtons({ navigation }: { navigation: TitlebarNavigation }) {
  const { t } = useTranslation()
  return (
    <div className="titlebar-navigation" role="group" aria-label={t('nav.navigation')}>
      <button
        type="button"
        className="icon-btn titlebar-history-button"
        disabled={!navigation.canGoBack}
        onClick={navigation.onBack}
        aria-label={t('nav.back')}
        title={t('nav.back')}
      >
        <ChevronLeft size={18} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="icon-btn titlebar-history-button"
        disabled={!navigation.canGoForward}
        onClick={navigation.onForward}
        aria-label={t('nav.forward')}
        title={t('nav.forward')}
      >
        <ChevronRight size={18} aria-hidden="true" />
      </button>
    </div>
  )
}

export function SidebarTitlebar({ open, onClose, navigation }: {
  open: boolean
  onClose: () => void
  navigation?: TitlebarNavigation
}) {
  const { t } = useTranslation()
  const toggle = (
    <button
      type="button"
      className="icon-btn sidebar-toggle no-drag"
      onClick={onClose}
      aria-label={t('nav.closeSidebar')}
      title={t('nav.closeSidebar')}
      tabIndex={open ? 0 : -1}
    >
      <IconSidebarToggle open size={17} />
    </button>
  )
  return (
    <div className={`titlebar sidebar-titlebar${isMac ? ' with-traffic-lights' : ''}`}>
      {!isMac && toggle}
      {open && navigation && <TitlebarNavigationButtons navigation={navigation} />}
      {isMac && toggle}
    </div>
  )
}

interface Props {
  title: string
  pageHeading?: boolean
  sidebarOpen: boolean
  onOpenSidebar: () => void
  navigation?: TitlebarNavigation
  onRename?: (title: string) => Promise<void>
  renameKey?: string | null
  mode?: ReactNode
  actions?: ReactNode
}

export function DesktopTitlebar({ title, pageHeading, sidebarOpen, onOpenSidebar, navigation, onRename, renameKey, mode, actions }: Props) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(title)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const savingRef = useRef(false)
  const closing = useRef(false)
  const renameIdentity = useRef(renameKey)

  useEffect(() => {
    if (renameIdentity.current === renameKey) return
    renameIdentity.current = renameKey
    closing.current = true
    savingRef.current = false
    setEditing(false)
    setSaving(false)
    setFailed(false)
    setDraft(title)
  }, [renameKey, title])

  useLayoutEffect(() => {
    if (!editing) return
    const field = input.current
    if (!field) return
    field.focus({ preventScroll: true })
    field.setSelectionRange(field.value.length, field.value.length)
  }, [editing])

  const startRename = () => {
    if (!onRename || savingRef.current) return
    closing.current = false
    setDraft(title)
    setFailed(false)
    setEditing(true)
  }

  const cancelRename = () => {
    if (savingRef.current) return
    closing.current = true
    setDraft(title)
    setFailed(false)
    setEditing(false)
  }

  const commitRename = async (fromBlur = false) => {
    if (!onRename || savingRef.current || closing.current) return
    const next = draft.trim()
    if (!next) {
      if (fromBlur) cancelRename()
      return
    }
    if (next === title) {
      closing.current = true
      setDraft(title)
      setFailed(false)
      setEditing(false)
      return
    }
    savingRef.current = true
    setSaving(true)
    setFailed(false)
    try {
      await onRename(next)
      closing.current = true
      setDraft(next)
      setEditing(false)
    } catch {
      setFailed(true)
      window.requestAnimationFrame(() => input.current?.focus({ preventScroll: true }))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return (
    <header className={`titlebar main-titlebar${!sidebarOpen && isMac ? ' with-traffic-lights' : ''}`}>
      {!sidebarOpen && (
        <button
          type="button"
          className="icon-btn sidebar-toggle no-drag"
          onClick={onOpenSidebar}
          aria-label={t('nav.openSidebar')}
          title={t('nav.openSidebar')}
        >
          <IconSidebarToggle open={false} size={17} />
        </button>
      )}
      {navigation && !sidebarOpen && <TitlebarNavigationButtons navigation={navigation} />}
      <div className={`main-title${editing ? ' is-editing' : ''}`}
        role={pageHeading ? 'heading' : undefined} aria-level={pageHeading ? 1 : undefined}>
        {editing ? (
          <span className="main-title-edit">
            <input
              ref={input}
              className="main-title-input"
              aria-label={t('nav.chatName')}
              aria-invalid={failed || undefined}
              aria-busy={saving || undefined}
              value={draft}
              maxLength={conversationSchema.shape.title.maxLength ?? undefined}
              readOnly={saving}
              onChange={event => {
                setDraft(event.currentTarget.value)
                setFailed(false)
              }}
              onBlur={() => void commitRename(true)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitRename()
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  cancelRename()
                }
              }}
            />
            {failed && <span className="sr-only" role="alert">{t('nav.renameChatFailed')}</span>}
          </span>
        ) : onRename ? (
          <button type="button" className="main-title-rename no-drag"
            aria-label={title}
            aria-keyshortcuts="F2"
            aria-description={t('nav.renameChat')}
            data-tooltip={t('nav.rename')}
            onClick={startRename}
            onKeyDown={event => {
              if (event.key !== 'F2') return
              event.preventDefault()
              startRename()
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
