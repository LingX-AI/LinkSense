import { conversationSchema } from '@linksense/shared'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { IconSidebarToggle } from './icons'
import { IconButton } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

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
    <div className="titlebar-navigation flex flex-none items-center gap-px" role="group" aria-label={t('nav.navigation')}>
      <IconButton
        type="button"
        className="titlebar-history-button w-7 h-7"
        disabled={!navigation.canGoBack}
        onClick={navigation.onBack}
        aria-label={t('nav.back')}
      >
        <ChevronLeft size={18} aria-hidden="true" />
      </IconButton>
      <IconButton
        type="button"
        className="titlebar-history-button w-7 h-7"
        disabled={!navigation.canGoForward}
        onClick={navigation.onForward}
        aria-label={t('nav.forward')}
      >
        <ChevronRight size={18} aria-hidden="true" />
      </IconButton>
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
    <IconButton
      type="button"
      className="sidebar-toggle no-drag"
      onClick={onClose}
      aria-label={t('nav.closeSidebar')}
      tabIndex={open ? 0 : -1}
    >
      <IconSidebarToggle open size={17} />
    </IconButton>
  )
  return (
    <div className={`titlebar sidebar-titlebar h-[var(--titlebar)] flex-none flex items-center gap-2 px-[13px] [-webkit-app-region:drag] ${isMac ? ' with-traffic-lights' : ''}`}>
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
    <header className={`titlebar main-titlebar h-[var(--titlebar)] flex-none flex items-center gap-[10px] [-webkit-app-region:drag] pr-[14px] pl-[18px] border-b border-edge bg-[var(--workspace-bg)] ${!sidebarOpen && isMac ? ' with-traffic-lights' : ''}`}>
      {!sidebarOpen && (
        <IconButton
          type="button"
          className="sidebar-toggle no-drag"
          onClick={onOpenSidebar}
          aria-label={t('nav.openSidebar')}
        >
          <IconSidebarToggle open={false} size={17} />
        </IconButton>
      )}
      {navigation && !sidebarOpen && <TitlebarNavigationButtons navigation={navigation} />}
      <div className={`main-title min-w-0 max-w-full flex items-center px-2 py-1 -mx-2 -my-1 rounded-lg text-[13px] font-semibold whitespace-nowrap ${editing ? ' is-editing' : ''}`}
        role={pageHeading ? 'heading' : undefined} aria-level={pageHeading ? 1 : undefined}>
        {editing ? (
          <span className="main-title-edit flex min-w-0 max-w-full items-center">
            <Input
              bare
              ref={input}
              className="main-title-input w-auto min-w-[1ch] max-w-full h-auto p-0 border-0 rounded-none outline-0 appearance-none bg-transparent shadow-none text-inherit caret-[var(--text)] [font:inherit] [field-sizing:content]"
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
          <IconButton bare type="button" className="main-title-rename no-drag block flex-[0_1_auto] min-w-0 max-w-full p-0 overflow-hidden text-ellipsis whitespace-nowrap text-left [font:inherit] rounded-[5px] cursor-text select-text"
            aria-label={title}
            aria-keyshortcuts="F2"
            aria-description={t('nav.renameChat')}
            onClick={startRename}
            onKeyDown={event => {
              if (event.key !== 'F2') return
              event.preventDefault()
              startRename()
            }}>
            {title}
          </IconButton>
        ) : title}
      </div>
      {mode}
      {actions && <div className="desktop-titlebar-actions flex flex-none items-center gap-1 ms-auto">{actions}</div>}
    </header>
  )
}
