import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { FileCodeIcon, FileDiff, FileIcon, FileImageIcon, FileSpreadsheetIcon, FileTextIcon, Globe, MessagesSquare, XIcon } from 'lucide-react'
import { filePreviewKind } from './filePreviewPresentation'
import { previewTabKey, tabRevealOffset, tabWheelOffset } from './previewNavigation'
import { Button, IconButton } from '@/components/ui/button'
import { motion } from 'motion/react'
import { motionTransition } from '@/lib/motion'

export function PreviewFileIcon({ name, size = 16 }: { name: string; size?: number }) {
  const dot = name.lastIndexOf('.')
  const kind = filePreviewKind(dot < 0 ? '' : name.slice(dot + 1), true, true)
  const Icon = kind === 'spreadsheet' ? FileSpreadsheetIcon
    : kind === 'image' ? FileImageIcon
    : kind === 'html' ? FileCodeIcon
    : kind === 'source' ? FileIcon
    : FileTextIcon
  return <Icon aria-hidden="true" size={size} className="preview-file-icon" data-format={kind} />
}

export interface PreviewTab {
  key: string
  label: string
  kind?: 'changes' | 'side-chat' | 'browser'
}

interface Props {
  id: string
  label: string
  tabs: PreviewTab[]
  activeKey: string
  manual?: boolean
  onSelect: (key: string) => void
  onClose: (key: string) => void
}

export function PreviewTabs({ id, label, tabs, activeKey, manual = false, onSelect, onClose }: Props) {
  const { t } = useTranslation()
  const listRef = useRef<HTMLDivElement>(null)
  const focusActive = useRef(false)
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const focusKey = manual && tabs.some(tab => tab.key === focusedKey) ? focusedKey : activeKey

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const active = list.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
    if (!active) return
    const reveal = () => {
      const focused = list.querySelector<HTMLButtonElement>('[role="tab"]:focus')
      // Keep the close control visible too. Only this tab strip may scroll.
      const tab = (focused ?? active).parentElement
      if (!tab || list.scrollWidth <= list.clientWidth) return
      const offset = tabRevealOffset(
        list.getBoundingClientRect(), tab.getBoundingClientRect(), !!list.querySelector('.workbench-tab-close:focus'),
      )
      if (offset) list.scrollLeft += offset
    }
    if (focusActive.current) {
      active.focus({ preventScroll: true })
      focusActive.current = false
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(list)
    if (active.parentElement) observer.observe(active.parentElement)
    list.addEventListener('focusin', reveal)
    return () => {
      list.removeEventListener('focusin', reveal)
      observer.disconnect()
    }
  }, [activeKey, tabs.length])

  const close = (tab: PreviewTab) => {
    focusActive.current = true
    onClose(tab.key)
  }

  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    const index = buttons.findIndex(button => button === event.target)
    const action = previewTabKey(event.key, index, tabs.length, manual)
    if (!action) return
    event.preventDefault()
    if (action.type === 'close') return close(tabs[index])
    buttons[action.index].focus({ preventScroll: true })
    if (action.type === 'select') onSelect(tabs[action.index].key)
  }

  return (
    <div
      className="workbench-tabbar flex flex-1 min-w-0 self-stretch items-center gap-1 px-2 overflow-x-auto overflow-y-hidden [overscroll-behavior-inline:contain] [scroll-padding-inline:8px] [scrollbar-width:thin]"
      ref={listRef}
      role="tablist"
      aria-label={label}
      onKeyDown={navigate}
      onBlur={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setFocusedKey(null)
      }}
      onWheel={event => {
        const list = event.currentTarget
        if (list.scrollWidth > list.clientWidth) list.scrollLeft += tabWheelOffset(event, list.clientWidth)
      }}
    >
      {tabs.map((tab, index) => {
        const selected = activeKey === tab.key
        return (
          <div className={`workbench-tab relative isolate min-w-0 max-w-[min(210px,100%)] flex-[0_0_auto] min-h-8 flex items-center pr-[3px] rounded-[var(--r-sm)] text-muted text-[13px] leading-5${selected ? ' is-active' : ''}`} key={tab.key}>
            {selected && <motion.span
              layoutId={`${id}-active-tab`}
              className="workbench-tab-indicator absolute inset-0 -z-10 rounded-[var(--r-sm)] bg-[var(--bg-selected)]"
              transition={motionTransition.fast}
              aria-hidden="true"
            />}
            <Button bare
              type="button"
              className="workbench-tab-select relative z-[1] min-w-0 flex-1 self-stretch flex items-center gap-1.5 py-0 pl-[9px] pr-1 rounded-[7px] text-left"
              role="tab"
              id={`${id}-tab-${index}`}
              aria-controls={selected ? `${id}-panel` : undefined}
              aria-selected={selected}
              aria-keyshortcuts="Delete"
              tabIndex={tab.key === focusKey ? 0 : -1}
              onFocus={() => { if (manual) setFocusedKey(tab.key) }}
              onClick={() => onSelect(tab.key)}
            >
              {tab.kind === 'changes' ? <FileDiff size={15} aria-hidden="true" />
                : tab.kind === 'side-chat' ? <MessagesSquare size={15} aria-hidden="true" />
                  : tab.kind === 'browser' ? <Globe size={15} aria-hidden="true" />
                    : <PreviewFileIcon name={tab.label} size={15} />}
              <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{tab.label}</span>
            </Button>
            <IconButton bare
              type="button"
              className="workbench-tab-close relative z-[1] w-6 h-6 flex-none inline-flex items-center justify-center rounded-md text-[inherit] opacity-0 hover:not-disabled:bg-[color-mix(in_srgb,var(--text)_7%,transparent)] hover:not-disabled:text-ink"
              tabIndex={-1}
              onClick={() => close(tab)}
              aria-label={t('workbench.closeTab', { name: tab.label })}
            >
              <XIcon size={14} />
            </IconButton>
          </div>
        )
      })}
    </div>
  )
}
