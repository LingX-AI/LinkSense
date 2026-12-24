import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Switch } from '@/components/ui/switch'
import { Separator } from '@/components/ui/separator'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, POPOVER_SURFACE_CLASS, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Brain, Check, ChevronDown, ChevronRight, Gauge, Search, Settings2, Zap } from 'lucide-react'
import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentConfigSelectOption } from '../../shared/protocol'
import { filterModels, visibleModelChoices } from './modelPresentation'
import { PILL_CHEVRON_CLASS, PILL_LABEL_CLASS, POPOVER_ITEM_BODY_CLASS, POPOVER_ITEM_CHECK_CLASS, POPOVER_SECTION_CLASS } from './Menu'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { motion } from 'motion/react'
import { motionTransition } from '@/lib/motion'

const modelPageSize = 40

const MODEL_PILL_CLASS = 'group pill-model inline-flex items-center gap-1 max-w-full h-6 min-h-6 px-1.5 border border-[var(--desktop-group-edge)] rounded-lg text-xs font-normal text-ink whitespace-nowrap disabled:opacity-55 motion-safe:transition-[background-color,border-color,color] motion-safe:duration-[140ms] [&_svg]:flex-none hover:not-disabled:bg-selected hover:not-disabled:border-transparent data-[popup-open]:bg-selected data-[popup-open]:border-transparent [@container_composer-area_(max-width:700px)]:w-6 [@container_composer-area_(max-width:700px)]:gap-0 [@container_composer-area_(max-width:700px)]:px-0 [@container_composer-area_(max-width:700px)]:justify-center'
const MP_LEVEL_CLASS = 'mp-level flex-none max-w-[45%] overflow-hidden text-ellipsis px-1 py-0 rounded-md bg-[color-mix(in_srgb,var(--text-secondary)_10%,transparent)] text-[10.5px] leading-4 font-medium text-muted motion-safe:transition-[background-color,color] motion-safe:duration-[140ms] group-data-[popup-open]:bg-elevated group-data-[popup-open]:text-accent [@container_composer-area_(max-width:700px)]:hidden'
const POPOVER_ITEM_BASE = 'w-full flex items-center text-left leading-[18px] hover:not-disabled:bg-hover focus-visible:not-disabled:bg-hover focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--ls-selection-border)] focus-visible:outline-offset-[-1px] disabled:opacity-50 data-[highlighted]:bg-hover [&[aria-pressed=true]]:bg-selected [&[aria-checked=true]]:bg-selected'
const MP_ITEM_CLASS = `${POPOVER_ITEM_BASE} min-h-[34px] gap-[7px] px-2 py-1.5 rounded-[7px] text-[12px]`
const MP_SMALL_ITEM_CLASS = `${POPOVER_ITEM_BASE} min-h-[28px] gap-[7px] px-2 py-[3px] rounded-[7px] text-[12px]`
const MP_EFFORT_ITEM_CLASS = `${POPOVER_ITEM_BASE} min-h-[30px] gap-[7px] px-2 py-1 rounded-[7px] text-[12px]`
const MP_SEPARATOR_CLASS = 'popover-separator h-px mx-1 my-[3px] bg-divider'
const MP_LABEL_CLASS = 'popover-item-label font-medium whitespace-normal [overflow-wrap:anywhere] overflow-hidden text-ellipsis'
const MP_EFFORT_LABEL_CLASS = `${MP_LABEL_CLASS} flex-1`
const MP_DESC_CLASS = 'popover-item-desc text-xs text-muted overflow-hidden text-ellipsis [text-wrap:pretty] [overflow-wrap:anywhere]'
const MP_NOTE_CLASS = 'mp-note flex items-center justify-between gap-1.5 py-1.5 px-[9px] text-[12px] leading-normal text-muted [&_button]:text-accent'

interface Effort {
  value: string
  name: string
  select: () => void
}

interface Props {
  label: string
  choices: AgentConfigSelectOption[]
  selected?: string
  disabled: boolean
  onSelect: (value: string) => void
  efforts?: Effort[]
  effort?: string
  defaultEffort?: string
  fast?: { enabled: boolean; toggle: () => void }
  fastDisabled?: boolean
  status?: string
  onRetry?: () => void
  onManage?: () => void
}

function shortcutIndex(event: KeyboardEvent) {
  return !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey &&
    !event.nativeEvent.isComposing && /^[1-9]$/.test(event.key)
    ? Number(event.key) - 1 : -1
}

function EffortMenu({ choices, effort, level, defaultEffort, disabled, onChoose, boundary }: {
  choices: Effort[]
  effort?: string
  level?: string
  defaultEffort?: string
  disabled: boolean
  onChoose: (choice: Effort) => void
  boundary?: HTMLElement
}) {
  const { t } = useTranslation()
  const label = t('chat.model.effort')
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger openOnHover closeDelay={140} disabled={disabled} className={`${MP_SMALL_ITEM_CLASS} mp-effort-trigger data-[popup-open]:bg-selected [&>svg]:flex-none [&>svg]:text-muted`}
        aria-label={label} onKeyDown={event => {
          if (event.key !== 'ArrowRight' || event.currentTarget.ariaExpanded === 'true') return
          event.preventDefault()
          event.currentTarget.click()
        }}>
        <Gauge size={15} aria-hidden="true" />
        <span className={POPOVER_ITEM_BODY_CLASS}>{label}</span>
        {level && <span className="mp-effort-current max-w-[44%] overflow-hidden text-ellipsis whitespace-nowrap text-[11px] text-muted">{level}</span>}
        <ChevronRight size={14} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        bare
        side="right"
        align="start"
        sideOffset={5}
        collisionPadding={10}
        collisionBoundary={boundary}
        collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'end' }}
        aria-label={label}
        className={cn(POPOVER_SURFACE_CLASS, 'mp-effort-menu w-[min(224px,var(--available-width))] p-[5px] rounded-xl overflow-auto')}
        onKeyDown={event => {
          const choice = choices[shortcutIndex(event)]
          if (!disabled && choice) {
            event.preventDefault()
            onChoose(choice)
          }
        }}
      >
        <DropdownMenuRadioGroup value={effort ?? null}>
          {choices.map(choice => (
            <DropdownMenuRadioItem bare key={choice.value} value={choice.value} label={choice.name}
              render={<button type="button" />} nativeButton className={MP_EFFORT_ITEM_CLASS}
              indicatorClassName={POPOVER_ITEM_CHECK_CLASS}
              disabled={disabled} onClick={() => onChoose(choice)}>
              <span className={MP_EFFORT_LABEL_CLASS}>{choice.name}</span>
              {choice.value !== '' && choice.value === defaultEffort && (
                <span className="mp-effort-default text-[11px] text-muted">{t('chat.model.levels.providerDefault')}</span>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Both runtimes render the options their model source advertises. */
export function ReasoningModelPicker({
  label, choices, selected, onSelect, disabled, efforts = [], effort, defaultEffort,
  fast, fastDisabled, status, onManage, onRetry,
}: Props) {
  const { t, i18n } = useTranslation()
  const [limit, setLimit] = useState(modelPageSize)
  const compact = useMemo(
    () => new Intl.NumberFormat(i18n.language, { notation: 'compact', maximumFractionDigits: 1 }),
    [i18n.language],
  )
  const root = useRef<HTMLDivElement>(null)
  const boundary = root.current?.closest<HTMLElement>('.chat-workspace') ?? undefined
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const popup = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const active = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const current = efforts.findIndex(stop => stop.value === effort)
  const level = efforts[current]?.name
  const canChooseEffort = efforts.length > 1 || (current < 0 && efforts.length > 0)
  const filtered = useMemo(() => open ? filterModels(choices, query) : [], [choices, open, query])
  const visible = visibleModelChoices(filtered, selected, limit)
  function title(choice: AgentConfigSelectOption) {
    return [choice.name, choice.description].filter(Boolean).join(' · ')
  }
  function describe(choice: AgentConfigSelectOption) {
    if (choice.disabled_reason) return choice.disabled_reason
    return choice.contextWindow
      ? t('chat.model.context', { size: compact.format(choice.contextWindow) })
      : ''
  }
  const toggle = (next: boolean) => {
    setOpen(next)
    if (!next) {
      setQuery('')
      setLimit(modelPageSize)
    }
  }
  const move = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || !list.current) return
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    const rows = [...list.current.querySelectorAll<HTMLButtonElement>('button:enabled')]
    if (!rows.length) return
    event.preventDefault()
    const i = rows.findIndex(row => row === document.activeElement)
    const target = i < 0 ? step > 0 ? 0 : rows.length - 1 : (i + step + rows.length) % rows.length
    rows[target].focus()
  }
  const choose = (choice: AgentConfigSelectOption) => {
    if (disabled || choice.disabled) return
    toggle(false)
    if (choice.value !== selected) onSelect(choice.value)
  }
  return (
    <div ref={root} className="model-picker relative flex flex-[0_1_auto] min-w-0 items-center justify-end max-w-[min(220px,38cqi)] [@container_composer-area_(max-width:700px)]:flex-none">
      <Popover open={open} onOpenChange={toggle} onOpenChangeComplete={shown => {
        if (shown) active.current?.scrollIntoView({ block: 'nearest' })
      }}>
        <PopoverTrigger disabled={disabled} className={MODEL_PILL_CLASS}
          aria-keyshortcuts={canChooseEffort
            ? 'Meta+Shift+I Control+Shift+I Meta+Shift+E Control+Shift+E'
            : 'Meta+Shift+I Control+Shift+I'}
          aria-label={t('chat.model.triggerAria', {
            model: label,
            effort: level ? t('chat.model.effortSuffix', { effort: level }) : '',
            fast: fast ? t(fast.enabled ? 'chat.model.fastOnSuffix' : 'chat.model.fastOffSuffix') : '',
          })}>
          <Brain size={15} className="pill-model-icon hidden [@container_composer-area_(max-width:700px)]:block" aria-hidden="true" />
          {fast?.enabled && <Zap size={14} className="pill-model-fast [@container_composer-area_(max-width:700px)]:hidden" aria-hidden="true" />}
          <span className={cn(PILL_LABEL_CLASS, '[@container_composer-area_(max-width:700px)]:hidden')}>{label}</span>
          {level && <span className={MP_LEVEL_CLASS}>{level}</span>}
          <ChevronDown size={14} className={cn(PILL_CHEVRON_CLASS, '[@container_composer-area_(max-width:700px)]:hidden')} aria-hidden="true" />
        </PopoverTrigger>
        <PopoverContent side="top" align="end" sideOffset={8} collisionPadding={10}
          collisionBoundary={boundary}
          collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}
          className="mp flex flex-col w-[min(264px,var(--available-width))] p-[5px] rounded-xl [&>:not(.mp-model-list)]:shrink-0" ref={popup} initialFocus={type => type === 'touch' ? popup.current :
            search.current ?? (active.current?.disabled ? null : active.current) ?? true} onKeyDown={event => {
                if ((event.target as HTMLElement).closest('input, textarea, [role=menu]')) return
                const choice = visible.filter(item => !item.disabled)[shortcutIndex(event)]
                if (choice) {
                  event.preventDefault()
                  choose(choice)
                }
              }}>
              <PopoverTitle className={POPOVER_SECTION_CLASS}>{t('chat.model.label')}</PopoverTitle>
              {choices.length > 6 && (
                <label className="project-search h-8 mx-0.5 mt-0 mb-1 px-2 gap-[7px] border border-[var(--desktop-group-edge)] rounded-lg bg-[color-mix(in_srgb,var(--bg-elevated)_72%,transparent)] transition-[border-color,background-color,box-shadow] duration-150 hover:border-[color-mix(in_srgb,var(--text-tertiary)_45%,var(--desktop-group-edge))] focus-within:border-[color-mix(in_srgb,var(--brand)_62%,var(--desktop-group-edge))] focus-within:bg-elevated focus-within:shadow-[0_0_0_2px_color-mix(in_srgb,var(--brand)_14%,transparent)] [&_input]:text-[12px]">
                  <Search size={15} />
                  <Input bare type="search" ref={search} value={query} placeholder={t('chat.model.search')}
                    aria-label={t('chat.model.search')} onChange={event => {
                      setQuery(event.currentTarget.value)
                      setLimit(modelPageSize)
                      list.current?.scrollTo(0, 0)
                    }}
                    onKeyDown={event => {
                      move(event)
                      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                      event.preventDefault()
                      const first = filtered.find(choice => !choice.disabled)
                      if (first) choose(first)
                    }} />
                </label>
              )}
              {choices.length > 0 && (
                <div className="mp-model-list scroll-fade-y min-h-9 max-h-[min(250px,34vh)] overflow-y-auto [overscroll-behavior:contain]" role="group" aria-label={t('chat.model.label')} ref={list} onKeyDown={move}>
                  {visible.map(choice => {
                    const checked = selected === choice.value
                    const description = describe(choice)
                    return (
                      <Button bare key={choice.value} type="button" className={MP_ITEM_CLASS} aria-pressed={checked}
                        ref={checked ? active : undefined} disabled={disabled || choice.disabled}
                        onClick={() => choose(choice)}>
                        <span className={POPOVER_ITEM_BODY_CLASS}>
                          <span className={MP_LABEL_CLASS}>{title(choice)}</span>
                          {description && <span className={MP_DESC_CLASS}>{description}</span>}
                        </span>
                        {checked && <motion.span className="inline-flex items-center" initial={{ opacity: 0, scale: 0.75 }}
                          animate={{ opacity: 1, scale: 1 }} transition={motionTransition.fast}>
                          <Check size={16} className={POPOVER_ITEM_CHECK_CLASS} aria-hidden="true" />
                        </motion.span>}
                      </Button>
                    )
                  })}
                  {filtered.length > visible.length && (
                    <Button bare type="button" className={`${MP_ITEM_CLASS} mp-more text-[var(--ls-primary)] justify-center`} onClick={() => setLimit(limit + modelPageSize)}>
                      {t('providerCatalog.more', { total: filtered.length - visible.length })}
                    </Button>
                  )}
                  {!filtered.length && <div className={MP_NOTE_CLASS} role="status">{t('chat.model.empty')}</div>}
                </div>
              )}
              {status && <div role="status" className={MP_NOTE_CLASS}>{status}
                {onRetry && <Button bare type="button" onClick={onRetry}>{t('cloud.list.retry')}</Button>}
              </div>}
              {canChooseEffort && <>
                <Separator className={MP_SEPARATOR_CLASS} />
                <EffortMenu choices={efforts} effort={effort} level={level} defaultEffort={defaultEffort}
                  boundary={boundary} disabled={disabled} onChoose={choice => {
                    if (disabled) return
                    toggle(false)
                    if (choice.value !== effort) choice.select()
                  }} />
              </>}
              {fast && (
                <label className={MP_ITEM_CLASS}>
                  <Zap size={15} aria-hidden="true" />{t('chat.model.fast')}
                  <Switch aria-label={t('chat.model.fast')} checked={fast.enabled} className="ml-auto"
                    disabled={disabled || fastDisabled} onCheckedChange={fast.toggle} />
                </label>
              )}
              {onManage && (
                <>
                  <Separator className={MP_SEPARATOR_CLASS} />
                  <Button bare type="button" className={`${MP_SMALL_ITEM_CLASS} mp-manage text-muted`}
                    onClick={() => { toggle(false); onManage() }}>
                    <Settings2 size={15} />{t('chat.model.manage')}
                  </Button>
                </>
              )}
        </PopoverContent>
      </Popover>
    </div>
  )
}
