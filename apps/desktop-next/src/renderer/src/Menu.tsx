import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { POPOVER_SURFACE_CLASS } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'
import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import { IconButton } from '@/components/ui/button'

/** Composer context pill (project, execution location, agent, permission, model). */
export const PILL_CLASS = 'inline-flex items-center gap-1 max-w-full h-6 min-h-6 px-1.5 rounded-full text-xs font-[450] text-muted whitespace-nowrap hover:not-disabled:text-ink hover:not-disabled:bg-[color-mix(in_srgb,var(--text)_5%,transparent)] data-[popup-open]:text-ink data-[popup-open]:bg-[color-mix(in_srgb,var(--text)_5%,transparent)] disabled:opacity-55 [&_svg]:flex-none'
/** Collapse a composer location pill to a 24px icon when the composer container is narrow. */
export const COMPOSER_PILL_COLLAPSE_CLASS = '[@container_composer-area_(max-width:480px)]:w-6 [@container_composer-area_(max-width:480px)]:gap-0 [@container_composer-area_(max-width:480px)]:px-0 [@container_composer-area_(max-width:480px)]:justify-center'
/** Hide a label or chevron inside a collapsed composer location pill. */
export const COMPOSER_PILL_HIDE_CLASS = '[@container_composer-area_(max-width:480px)]:hidden'
export const PILL_LABEL_CLASS = 'pill-label min-w-0 truncate'
export const PILL_CHEVRON_CLASS = 'pill-chevron text-muted group-data-[popup-open]:rotate-180'
export const POPOVER_ITEM_CLASS = 'min-h-[34px] w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[var(--r-sm)] text-left text-[13px] leading-[18px] hover:not-disabled:bg-hover focus-visible:not-disabled:bg-hover focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--ls-selection-border)] focus-visible:outline-offset-[-1px] disabled:opacity-50 data-[highlighted]:bg-hover [&[aria-pressed=true]:not(.mp-fast)]:bg-selected [&[aria-checked=true]:not(.mp-fast)]:bg-selected [&[aria-pressed=true]:not(.mp-fast):hover]:bg-selected [&[aria-checked=true]:not(.mp-fast):hover]:bg-selected [&.is-danger]:text-danger [&.is-danger:hover:not(:disabled)]:bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] [&.is-danger_.popover-item-icon]:text-current'
export const POPOVER_ITEM_ICON_CLASS = 'popover-item-icon inline-flex text-muted'
export const POPOVER_ITEM_BODY_CLASS = 'popover-item-body flex-1 min-w-0 flex flex-col gap-0.5'
export const POPOVER_ITEM_LABEL_CLASS = 'popover-item-label overflow-hidden text-ellipsis whitespace-nowrap leading-[1.35]'
export const POPOVER_ITEM_DESC_CLASS = 'popover-item-desc text-xs text-subtle overflow-hidden text-ellipsis [overflow-wrap:anywhere] leading-[1.4]'
export const POPOVER_ITEM_CHECK_CLASS = 'popover-item-check flex-none text-brand'
export const POPOVER_SECTION_CLASS = 'popover-section m-0 px-2 pt-1.5 pb-1 text-[11px] leading-4 font-semibold tracking-[0.01em] text-subtle'
export const POPOVER_SEPARATOR_CLASS = 'popover-separator h-px mx-1 my-1 bg-divider'

export const COMPACT_POPOVER_CLASS = 'w-max min-w-[176px] max-w-[260px] p-1.5 rounded-xl border-0 text-ink bg-[var(--compact-menu-bg)] shadow-[var(--compact-menu-shadow),0_0_0_1px_var(--compact-menu-border)]'
const COMPACT_SEPARATOR_CLASS = 'popover-separator h-px mx-1.5 my-1 bg-[var(--compact-menu-separator)]'
const COMPACT_ICON_CLASS = 'popover-item-icon inline-flex items-center justify-center flex-none w-4 h-4 text-muted [&>svg]:w-3.5 [&>svg]:h-3.5'
const COMPACT_ITEM_CLASS = 'w-full flex items-center min-h-[32px] gap-2.5 px-2 py-1.5 rounded-[8px] text-left text-[13px] leading-[18px] font-[450] text-ink transition-colors duration-75 hover:not-disabled:bg-[var(--compact-menu-hover)] focus-visible:outline-none focus-visible:bg-[var(--compact-menu-hover)] disabled:opacity-45 data-[highlighted]:bg-[var(--compact-menu-hover)] [&[aria-pressed=true]:not(.mp-fast)]:bg-selected [&[aria-checked=true]:not(.mp-fast)]:bg-selected [&[aria-pressed=true]:not(.mp-fast):hover]:bg-selected [&[aria-checked=true]:not(.mp-fast):hover]:bg-selected [&.is-danger]:text-ink [&.is-danger:hover:not(:disabled)]:text-danger [&.is-danger:hover:not(:disabled)]:bg-[color-mix(in_srgb,var(--danger)_9%,transparent)] [&.is-danger:focus-visible]:text-danger [&.is-danger:focus-visible]:bg-[color-mix(in_srgb,var(--danger)_9%,transparent)] [&.is-danger:hover:not(:disabled)_.popover-item-icon]:text-danger'

export interface MenuItem {
  id: string
  label: string
  description?: string
  icon?: ReactNode
  endIcon?: ReactNode
  checked?: boolean
  disabled?: boolean
  danger?: boolean
  onSelect?: () => void
  /** Entries of a nested submenu opened on hover, click, or ArrowRight. */
  submenu?: MenuEntry[]
}

export type MenuEntry = MenuItem | { section: string } | { separator: string }

export function menuEntryKey(entry: MenuEntry): string {
  if ('separator' in entry) return `separator:${entry.separator}`
  if ('section' in entry) return `section:${entry.section}`
  return `item:${entry.id}`
}

/** Close a popover on outside click or Escape while it is open. */
export function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      close()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [ref, open, close])
}

interface Props {
  /** Contents of the trigger pill. */
  trigger: ReactNode
  entries: MenuEntry[]
  /** Which edge of the trigger the popover aligns to. */
  align?: 'start' | 'end'
  /** Popover opens above the trigger (composer) or below it (elsewhere). */
  side?: 'top' | 'bottom'
  className?: string
  popoverClassName?: string
  /** Class for the trigger button; defaults to a pill. */
  triggerClassName?: string
  disabled?: boolean
  ariaLabel?: string
  ariaKeyShortcuts?: string
  /** Hide the chevron (icon-only triggers). */
  plain?: boolean
  /** Put each item's description on the same line as its label. */
  inlineDesc?: boolean
  /** Use the denser menu treatment for short action lists. */
  compact?: boolean
  finalFocus?: ComponentProps<typeof DropdownMenuContent>['finalFocus']
  onOpenChange?: (open: boolean) => void
}

function MenuContents({ entry, compact, inlineDesc }: { entry: MenuItem; compact?: boolean; inlineDesc?: boolean }) {
  return (
    <>
      {entry.icon && <span className={compact ? COMPACT_ICON_CLASS : POPOVER_ITEM_ICON_CLASS}>{entry.icon}</span>}
      <span className={cn(POPOVER_ITEM_BODY_CLASS, inlineDesc && 'flex-row items-baseline gap-2')}>
        <span className={POPOVER_ITEM_LABEL_CLASS}>{entry.label}</span>
        {entry.description && <span className={cn(POPOVER_ITEM_DESC_CLASS, inlineDesc && 'text-[length:var(--desktop-ui-size)]')}>{entry.description}</span>}
      </span>
      {entry.endIcon && <span className="popover-item-end inline-flex items-center text-subtle [&>svg]:w-3.5 [&>svg]:h-3.5">{entry.endIcon}</span>}
      {entry.checked ? <Check size={14} aria-hidden="true" className={POPOVER_ITEM_CHECK_CLASS} /> : null}
    </>
  )
}

interface MenuSurfaceProps {
  entries: MenuEntry[]
  className?: string
  inlineDesc?: boolean
  compact?: boolean
  style?: CSSProperties
  surfaceRef?: RefObject<HTMLDivElement | null>
  autoFocus?: boolean
  triggerTag?: string
  onSelect?: () => void
}

export function MenuSurface({
  entries,
  className,
  inlineDesc,
  compact,
  style,
  surfaceRef,
  autoFocus,
  triggerTag,
  onSelect,
}: MenuSurfaceProps) {
  useEffect(() => {
    if (!autoFocus) return
    surfaceRef?.current?.querySelector<HTMLButtonElement>('[role^=menuitem]:not(:disabled)')?.focus()
  }, [autoFocus, surfaceRef])

  return (
    <div
      ref={surfaceRef}
      className={cn(POPOVER_SURFACE_CLASS, compact && COMPACT_POPOVER_CLASS, className)}
      data-browser-occluder=""
      data-trigger={triggerTag}
      data-slot="menu-surface"
      role="menu"
      style={style}
    >
      {entries.map(entry => {
        if ('separator' in entry)
          return <Separator key={menuEntryKey(entry)} className={compact ? COMPACT_SEPARATOR_CLASS : POPOVER_SEPARATOR_CLASS} />
        if ('section' in entry)
          return (
            <div key={menuEntryKey(entry)} className={POPOVER_SECTION_CLASS}>
              {entry.section}
            </div>
          )
        return (
          <IconButton bare
            key={menuEntryKey(entry)}
            type="button"
            role={entry.checked === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={entry.checked === undefined ? undefined : entry.checked}
            data-slot="menu-item"
            className={`${compact ? COMPACT_ITEM_CLASS : POPOVER_ITEM_CLASS}${entry.checked ? ' checked' : ''}${entry.danger ? ' is-danger' : ''}`}
            disabled={entry.disabled}
            onClick={() => {
              onSelect?.()
              entry.onSelect?.()
            }}
          >
            <MenuContents entry={entry} compact={compact} inlineDesc={inlineDesc} />
          </IconButton>
        )
      })}
    </div>
  )
}

interface ContextMenuProps {
  entries: MenuEntry[]
  x: number
  y: number
  className?: string
  compact?: boolean
  autoFocus?: boolean
  onClose: () => void
}

/** A menu surface positioned at the pointer and kept inside the viewport. */
export function ContextMenu({
  entries,
  x,
  y,
  className,
  compact,
  autoFocus,
  onClose,
}: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: x, top: y })
  useDismiss(ref, true, onClose)

  useLayoutEffect(() => {
    const rect = ref.current?.getBoundingClientRect()
    if (!rect) return
    const gutter = 8
    setPosition({
      left: Math.max(gutter, Math.min(x, window.innerWidth - rect.width - gutter)),
      top: Math.max(gutter, Math.min(y, window.innerHeight - rect.height - gutter)),
    })
  }, [x, y])

  useEffect(() => {
    const dismiss = () => onClose()
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', dismiss, true)
    return () => {
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', dismiss, true)
    }
  }, [onClose])

  return createPortal(
    <MenuSurface
      entries={entries}
      compact={compact}
      className={cn('fixed z-[120]', className)}
      style={position}
      surfaceRef={ref}
      autoFocus={autoFocus}
      onSelect={onClose}
    />,
    document.body,
  )
}

function MenuEntryItems({ entries, compact, inlineDesc }: { entries: MenuEntry[]; compact?: boolean; inlineDesc?: boolean }) {
  return <>
    {entries.map(entry => {
      if ('separator' in entry) return <DropdownMenuSeparator bare
        key={menuEntryKey(entry)}
        className={compact ? COMPACT_SEPARATOR_CLASS : POPOVER_SEPARATOR_CLASS} />
      if ('section' in entry) return <div key={menuEntryKey(entry)} className={POPOVER_SECTION_CLASS}>
        {entry.section}
      </div>
      if (entry.submenu?.length) return (
        <DropdownMenuSub key={menuEntryKey(entry)}>
          <DropdownMenuSubTrigger
            bare
            showChevron={false}
            render={<button type="button" />}
            nativeButton
            label={entry.label}
            disabled={entry.disabled}
            className={`${compact ? COMPACT_ITEM_CLASS : POPOVER_ITEM_CLASS}${entry.checked ? ' checked' : ''}${entry.danger ? ' is-danger' : ''} data-[popup-open]:bg-[var(--compact-menu-hover)]`}
          >
            <MenuContents
              entry={{ ...entry, endIcon: entry.endIcon ?? <ChevronRight size={14} className="flex-none text-subtle" aria-hidden="true" /> }}
              compact={compact}
              inlineDesc={inlineDesc}
            />
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent
            bare
            side="right"
            align="start"
            sideOffset={4}
            collisionPadding={8}
            className={cn(POPOVER_SURFACE_CLASS, compact && COMPACT_POPOVER_CLASS)}
          >
            <MenuEntryItems entries={entry.submenu} compact={compact} inlineDesc={inlineDesc} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )
      return (
        <DropdownMenuItem bare key={menuEntryKey(entry)} render={<button type="button" />} nativeButton
          role={entry.checked === undefined ? 'menuitem' : 'menuitemradio'}
          aria-checked={entry.checked} label={entry.label}
          className={`${compact ? COMPACT_ITEM_CLASS : POPOVER_ITEM_CLASS}${entry.checked ? ' checked' : ''}${entry.danger ? ' is-danger' : ''}`}
          disabled={entry.disabled} onClick={entry.onSelect}>
          <MenuContents entry={entry} compact={compact} inlineDesc={inlineDesc} />
        </DropdownMenuItem>
      )
    })}
  </>
}

export function Menu({
  trigger,
  entries,
  align = 'start',
  side = 'top',
  className,
  popoverClassName,
  triggerClassName = PILL_CLASS,
  disabled,
  ariaLabel,
  ariaKeyShortcuts,
  plain,
  inlineDesc,
  compact,
  finalFocus,
  onOpenChange,
}: Props) {
  const triggerTag = className?.trim().split(/\s+/)[0]
  return (
    <div className={cn('relative flex-none min-w-0', className)}>
      <DropdownMenu modal={false} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger
          className={cn('group', triggerClassName)} aria-label={ariaLabel} aria-keyshortcuts={ariaKeyShortcuts} disabled={disabled}
        >
          {trigger}
          {!plain && <ChevronDown size={14} className={PILL_CHEVRON_CLASS} aria-hidden="true" />}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          bare
          align={align}
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className={cn(POPOVER_SURFACE_CLASS, compact && COMPACT_POPOVER_CLASS, popoverClassName)}
          data-trigger={triggerTag}
          finalFocus={finalFocus}
        >
          <MenuEntryItems entries={entries} compact={compact} inlineDesc={inlineDesc} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}