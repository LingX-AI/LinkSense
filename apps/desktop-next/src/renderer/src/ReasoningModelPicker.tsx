import { Menu as Dropdown } from '@base-ui/react/menu'
import { Popover } from '@base-ui/react/popover'
import { Brain, Check, ChevronDown, ChevronRight, Gauge, Search, Settings2, Zap } from 'lucide-react'
import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentConfigSelectOption } from '../../shared/protocol'
import { filterModels, visibleModelChoices } from './modelPresentation'
import { PILL_CHEVRON_CLASS, PILL_LABEL_CLASS, POPOVER_ITEM_BODY_CLASS, POPOVER_ITEM_CHECK_CLASS, POPOVER_SECTION_CLASS } from './Menu'

const modelPageSize = 40

const MODEL_PILL_CLASS = 'pill pill-model inline-flex items-center gap-1.5 max-w-full h-8 px-2.5 border border-[var(--desktop-group-edge)] rounded-[10px] text-xs font-normal text-ink whitespace-nowrap disabled:opacity-55 [&_svg]:flex-none'
const MP_LEVEL_CLASS = 'mp-level flex-none max-w-[45%] overflow-hidden text-ellipsis py-px px-1.5 rounded-md bg-[color-mix(in_srgb,var(--text-secondary)_10%,transparent)] text-[11px] leading-[17px] font-medium text-muted'
const POPOVER_ITEM_BASE = 'popover-item w-full flex items-center text-left leading-[18px] hover:not-disabled:bg-hover focus-visible:not-disabled:bg-hover focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--ls-selection-border)] focus-visible:outline-offset-[-1px] disabled:opacity-50 data-[highlighted]:bg-hover'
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
  scopeHint?: string
}

function shortcutIndex(event: KeyboardEvent) {
  return !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey &&
    !event.nativeEvent.isComposing && /^[1-9]$/.test(event.key)
    ? Number(event.key) - 1 : -1
}

function EffortMenu({ choices, effort, level, defaultEffort, disabled, onChoose }: {
  choices: Effort[]
  effort?: string
  level?: string
  defaultEffort?: string
  disabled: boolean
  onChoose: (choice: Effort) => void
}) {
  const { t } = useTranslation()
  const label = t('chat.model.effort')
  return (
    <Dropdown.Root modal={false}>
      <Dropdown.Trigger openOnHover closeDelay={140} disabled={disabled} className={`${MP_SMALL_ITEM_CLASS} mp-effort-trigger [&>svg]:flex-none [&>svg]:text-muted`}
        aria-label={label} onKeyDown={event => {
          if (event.key !== 'ArrowRight' || event.currentTarget.ariaExpanded === 'true') return
          event.preventDefault()
          event.currentTarget.click()
        }}>
        <Gauge size={15} aria-hidden="true" />
        <span className={POPOVER_ITEM_BODY_CLASS}>{label}</span>
        {level && <span className="mp-effort-current max-w-[44%] overflow-hidden text-ellipsis whitespace-nowrap text-[11px] text-muted">{level}</span>}
        <ChevronRight size={14} aria-hidden="true" />
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Positioner side="right" align="start" sideOffset={5} collisionPadding={10}
          collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'end' }} className="menu-position">
          <Dropdown.Popup aria-label={label} className="popover mp-effort-menu w-[min(224px,var(--available-width))] p-[5px] rounded-xl overflow-auto" data-browser-occluder="" onKeyDown={event => {
            const choice = choices[shortcutIndex(event)]
            if (!disabled && choice) {
              event.preventDefault()
              onChoose(choice)
            }
          }}>
            <Dropdown.RadioGroup value={effort ?? null}>
              {choices.map(choice => (
                <Dropdown.RadioItem key={choice.value} value={choice.value} label={choice.name}
                  render={<button type="button" />} nativeButton className={MP_EFFORT_ITEM_CLASS}
                  disabled={disabled} onClick={() => onChoose(choice)}>
                  <span className={MP_EFFORT_LABEL_CLASS}>{choice.name}</span>
                  {choice.value !== '' && choice.value === defaultEffort && (
                    <span className="mp-effort-default text-[11px] text-muted">{t('chat.model.levels.providerDefault')}</span>
                  )}
                  <Dropdown.RadioItemIndicator className={POPOVER_ITEM_CHECK_CLASS}>
                    <Check size={15} aria-hidden="true" />
                  </Dropdown.RadioItemIndicator>
                </Dropdown.RadioItem>
              ))}
            </Dropdown.RadioGroup>
          </Dropdown.Popup>
        </Dropdown.Positioner>
      </Dropdown.Portal>
    </Dropdown.Root>
  )
}

/** Both runtimes render the options their model source advertises. */
export function ReasoningModelPicker({
  label, choices, selected, onSelect, disabled, efforts = [], effort, defaultEffort,
  fast, fastDisabled, status, onManage, onRetry, scopeHint,
}: Props) {
  const { t, i18n } = useTranslation()
  const [limit, setLimit] = useState(modelPageSize)
  const numbers = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language])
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
  const hasTextOnlyModel = open && choices.some(choice => choice.supportsImageInput === false)
  function describe(choice: AgentConfigSelectOption) {
    if (choice.disabled_reason) return choice.disabled_reason
    const details = [choice.description]
    if (choice.contextWindow) details.push(t('chat.model.context', { size: numbers.format(choice.contextWindow) }))
    if (choice.maxOutputTokens) details.push(t('modelCapabilities.output', { size: numbers.format(choice.maxOutputTokens) }))
    if (hasTextOnlyModel && choice.supportsImageInput !== undefined) {
      details.push(t(choice.supportsImageInput ? 'modelCapabilities.images' : 'modelCapabilities.noImages'))
    }
    return details.filter(Boolean).join(' · ')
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
    <div className="menu model-picker flex justify-end max-w-[min(264px,100%)]">
      <Popover.Root open={open} onOpenChange={toggle} onOpenChangeComplete={shown => {
        if (shown) active.current?.scrollIntoView({ block: 'nearest' })
      }}>
        <Popover.Trigger disabled={disabled} className={MODEL_PILL_CLASS}
          aria-keyshortcuts={canChooseEffort
            ? 'Meta+Shift+I Control+Shift+I Meta+Shift+E Control+Shift+E'
            : 'Meta+Shift+I Control+Shift+I'}
          aria-label={t('chat.model.triggerAria', {
            model: label,
            effort: level ? t('chat.model.effortSuffix', { effort: level }) : '',
            fast: fast ? t(fast.enabled ? 'chat.model.fastOnSuffix' : 'chat.model.fastOffSuffix') : '',
          })}>
          <Brain size={15} className="pill-model-icon" aria-hidden="true" />
          {fast?.enabled && <Zap size={14} className="pill-model-fast" aria-hidden="true" />}
          <span className={PILL_LABEL_CLASS}>{label}</span>
          {level && <span className={MP_LEVEL_CLASS}>{level}</span>}
          <ChevronDown size={14} className={PILL_CHEVRON_CLASS} aria-hidden="true" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side="top" align="end" sideOffset={8} collisionPadding={10}
            collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}
            className="menu-position">
            <Popover.Popup className="popover mp flex flex-col w-[min(264px,var(--available-width))] p-[5px] rounded-xl [&>:not(.mp-model-list)]:shrink-0" data-browser-occluder="" ref={popup} initialFocus={type => type === 'touch' ? popup.current :
              search.current ?? (active.current?.disabled ? null : active.current) ?? true} onKeyDown={event => {
                if ((event.target as HTMLElement).closest('input, textarea, [role=menu]')) return
                const choice = visible.filter(item => !item.disabled)[shortcutIndex(event)]
                if (choice) {
                  event.preventDefault()
                  choose(choice)
                }
              }}>
              <Popover.Title className={POPOVER_SECTION_CLASS}>{t('chat.model.label')}</Popover.Title>
              {choices.length > 6 && (
                <label className="project-search h-8 mx-0.5 mt-0 mb-1 px-2 gap-[7px] border border-[var(--desktop-group-edge)] rounded-lg bg-[color-mix(in_srgb,var(--bg-elevated)_72%,transparent)] transition-[border-color,background-color,box-shadow] duration-150 [&_input]:text-[12px]">
                  <Search size={15} />
                  <input type="search" ref={search} value={query} placeholder={t('chat.model.search')}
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
                <div className="mp-model-list min-h-9 max-h-[min(250px,34vh)] overflow-y-auto [overscroll-behavior:contain]" role="group" aria-label={t('chat.model.label')} ref={list} onKeyDown={move}>
                  {visible.map(choice => {
                    const checked = selected === choice.value
                    const description = describe(choice)
                    return (
                      <button key={choice.value} type="button" className={MP_ITEM_CLASS} aria-pressed={checked}
                        data-model-limits={choice.contextWindow || choice.maxOutputTokens ? '' : undefined}
                        ref={checked ? active : undefined} disabled={disabled || choice.disabled}
                        onClick={() => choose(choice)}>
                        <span className={POPOVER_ITEM_BODY_CLASS}>
                          <span className={MP_LABEL_CLASS}>{choice.name}</span>
                          {description && <span className={MP_DESC_CLASS}>{description}</span>}
                        </span>
                        {checked && <Check size={16} className={POPOVER_ITEM_CHECK_CLASS} aria-hidden="true" />}
                      </button>
                    )
                  })}
                  {filtered.length > visible.length && (
                    <button type="button" className={`${MP_ITEM_CLASS} mp-more text-[var(--ls-primary)] justify-center`} onClick={() => setLimit(limit + modelPageSize)}>
                      {t('providerCatalog.more', { total: filtered.length - visible.length })}
                    </button>
                  )}
                  {!filtered.length && <div className={MP_NOTE_CLASS} role="status">{t('chat.model.empty')}</div>}
                </div>
              )}
              {status && <div role="status" className={MP_NOTE_CLASS}>{status}
                {onRetry && <button type="button" onClick={onRetry}>{t('cloud.list.retry')}</button>}
              </div>}
              {canChooseEffort && <>
                <div className={MP_SEPARATOR_CLASS} />
                <EffortMenu choices={efforts} effort={effort} level={level} defaultEffort={defaultEffort}
                  disabled={disabled} onChoose={choice => {
                    if (disabled) return
                    toggle(false)
                    if (choice.value !== effort) choice.select()
                  }} />
              </>}
              {fast && (
                <button type="button" role="switch" aria-checked={fast.enabled} className={`${MP_ITEM_CLASS} mp-fast`}
                  disabled={disabled || fastDisabled} onClick={fast.toggle}>
                  <Zap size={15} />{t('chat.model.fast')}<span aria-hidden="true" />
                </button>
              )}
              {onManage && (
                <>
                  <div className={MP_SEPARATOR_CLASS} />
                  <button type="button" className={`${MP_SMALL_ITEM_CLASS} mp-manage text-muted`}
                    onClick={() => { toggle(false); onManage() }}>
                    <Settings2 size={15} />{t('chat.model.manage')}
                  </button>
                </>
              )}
              {scopeHint && <div className={`${MP_NOTE_CLASS} mp-scope [text-wrap:pretty]`}>{scopeHint}</div>}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}
