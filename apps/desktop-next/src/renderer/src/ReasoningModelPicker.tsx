import { Popover } from '@base-ui/react/popover'
import { Slider } from '@base-ui/react/slider'
import { Check, ChevronDown, RotateCcw, Search, Settings2, Zap } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentConfigSelectOption } from '../../shared/protocol'
import { filterModels, visibleModelChoices } from './modelPresentation'
import { SettingsSelect } from './SettingsSection'

const modelPageSize = 40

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
  status?: string
  onRetry?: () => void
  onManage?: () => void
  scopeHint?: string
}

function EffortSlider({ stops, current, disabled, reset }: {
  stops: Effort[]
  current: number
  disabled: boolean
  reset?: Effort
}) {
  const { t } = useTranslation()
  const [preview, setPreview] = useState<number | null>(null)
  const [previous, setPrevious] = useState({ current, disabled })
  const thumb = useRef<HTMLInputElement>(null)
  const keyboardCommit = useRef(false)
  // Base UI blurs the range while a preference save disables it. Keep arrow
  // navigation working after the save unless the user moved to another control.
  useLayoutEffect(() => {
    if (disabled || !keyboardCommit.current) return
    keyboardCommit.current = false
    const active = document.activeElement
    if (active === document.body || active === thumb.current?.closest('[role=dialog]')) {
      thumb.current?.focus({ preventScroll: true })
    }
  }, [current, disabled])
  // Retain the released thumb while the server saves. Restore the authoritative value on failure.
  if (current !== previous.current || disabled !== previous.disabled) {
    setPrevious({ current, disabled })
    if (!disabled) setPreview(null)
  }
  const index = preview !== null && stops[preview] ? preview : current
  return (
    <div className="mp-effort">
      <div className="mp-effort-heading">
        <span>{t('chat.model.effort')}</span>
        <strong>{stops[index].name}</strong>
        {reset && (
          <button type="button" disabled={disabled || stops[current] === reset}
            title={t('chat.model.reset')} aria-label={t('chat.model.reset')} onClick={reset.select}>
            <RotateCcw size={14} />
          </button>
        )}
      </div>
      <Slider.Root value={index} min={0} max={stops.length - 1} step={1}
        thumbAlignment="edge" disabled={disabled}
        onValueChange={setPreview}
        onValueCommitted={(next, details) => {
          if (disabled || next === current || !stops[next]) return setPreview(null)
          keyboardCommit.current = details.reason === 'keyboard'
          stops[next].select()
        }}>
        <Slider.Control className="effort" onPointerDown={event => {
          // Base UI also listens to touchstart. Starting twice loses a tap's commit.
          if (event.pointerType === 'touch') event.preventBaseUIHandler()
        }}>
          <Slider.Track className="effort-track">
            <Slider.Indicator className="effort-fill" />
          </Slider.Track>
          <span className="effort-stops" aria-hidden="true">
            {stops.map((stop, i) => <span key={stop.value} className={i <= index ? 'is-reached' : ''} />)}
          </span>
          <Slider.Thumb inputRef={thumb} className="effort-thumb" aria-label={t('chat.model.effort')}
            aria-valuetext={stops[index].name} />
        </Slider.Control>
      </Slider.Root>
    </div>
  )
}

/** Both runtimes use the same one-level picker. Only advertised controls are rendered. */
export function ReasoningModelPicker({
  label, choices, selected, onSelect, disabled, efforts = [], effort, defaultEffort,
  fast, status, onManage, onRetry, scopeHint,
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
  const action = t(canChooseEffort ? 'chat.model.choose' : 'chat.model.pick')
  const filtered = useMemo(() => open ? filterModels(choices, query) : [], [choices, open, query])
  const visible = visibleModelChoices(filtered, selected, limit)
  function describe(choice: AgentConfigSelectOption) {
    if (choice.disabled_reason) return choice.disabled_reason
    const details = [choice.description]
    if (choice.contextWindow) details.push(t('chat.model.context', { size: numbers.format(choice.contextWindow) }))
    if (choice.maxOutputTokens) details.push(t('modelCapabilities.output', { size: numbers.format(choice.maxOutputTokens) }))
    if (choice.supportsImageInput !== undefined) {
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
    <div className="menu model-picker">
      <Popover.Root open={open} onOpenChange={toggle} onOpenChangeComplete={shown => {
        if (shown) active.current?.scrollIntoView({ block: 'nearest' })
      }}>
        <Popover.Trigger disabled={disabled} className="pill pill-model"
          aria-keyshortcuts={canChooseEffort
            ? 'Meta+Shift+I Control+Shift+I Meta+Shift+E Control+Shift+E'
            : 'Meta+Shift+I Control+Shift+I'}
          data-tooltip={action}
          aria-label={t('chat.model.triggerAria', {
            model: label,
            effort: level ? t('chat.model.effortSuffix', { effort: level }) : '',
            fast: fast ? t(fast.enabled ? 'chat.model.fastOnSuffix' : 'chat.model.fastOffSuffix') : '',
          })}>
          {fast?.enabled && <Zap size={14} aria-hidden="true" />}
          <span className="pill-label">{label}</span>
          {level && <span className="mp-level">{level}</span>}
          <ChevronDown size={14} className="pill-chevron" aria-hidden="true" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side="top" align="end" sideOffset={8} collisionPadding={10}
            collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}
            className="menu-position">
            <Popover.Popup className="popover mp" ref={popup} initialFocus={type => type === 'touch' ? popup.current :
              search.current ?? (active.current?.disabled ? null : active.current) ?? true}>
              <Popover.Title className="popover-section">{t('chat.model.label')}</Popover.Title>
              {choices.length > 6 && (
                <label className="project-search">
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
                <div className="mp-model-list" role="group" aria-label={t('chat.model.label')} ref={list} onKeyDown={move}>
                  {visible.map(choice => {
                    const checked = selected === choice.value
                    const description = describe(choice)
                    return (
                      <button key={choice.value} type="button" className="popover-item" aria-pressed={checked}
                        data-model-limits={choice.contextWindow || choice.maxOutputTokens ? '' : undefined}
                        ref={checked ? active : undefined} disabled={disabled || choice.disabled}
                        title={choice.name === choice.value ? undefined : choice.value}
                        onClick={() => choose(choice)}>
                        <span className="popover-item-body">
                          <span className="popover-item-label">{choice.name}</span>
                          {description && <span className="popover-item-desc">{description}</span>}
                        </span>
                        {checked && <Check size={16} className="popover-item-check" aria-hidden="true" />}
                      </button>
                    )
                  })}
                  {filtered.length > visible.length && (
                    <button type="button" className="popover-item mp-more" onClick={() => setLimit(limit + modelPageSize)}>
                      {t('providerCatalog.more', { total: filtered.length - visible.length })}
                    </button>
                  )}
                  {!filtered.length && <div className="mp-note" role="status">{t('chat.model.empty')}</div>}
                </div>
              )}
              {status && <div role="status" className="mp-note">{status}
                {onRetry && <button type="button" onClick={onRetry}>{t('cloud.list.retry')}</button>}
              </div>}
              {current < 0 && canChooseEffort && (
                <label className="mp-effort mp-effort-heading">
                  {t('chat.model.effort')}
                  <SettingsSelect value={effort ?? ''} disabled={disabled}
                    onChange={event => efforts.find(item => item.value === event.currentTarget.value)?.select()}>
                    <option disabled value={effort ?? ''}>
                      {t(effort ? 'chat.model.notAvailable' : 'chat.model.levels.providerDefault')}
                    </option>
                    {efforts.map(item => <option key={item.value} value={item.value}>{item.name}</option>)}
                  </SettingsSelect>
                </label>
              )}
              {efforts.length > 1 && current >= 0 && (
                <EffortSlider key={selected} current={current} stops={efforts} disabled={disabled}
                  reset={efforts.find(stop => stop.value === defaultEffort)} />
              )}
              {fast && (
                <button type="button" role="switch" aria-checked={fast.enabled} className="popover-item mp-fast"
                  disabled={disabled} onClick={fast.toggle} title={t('chat.model.fastDescription')}>
                  <Zap size={15} />{t('chat.model.fast')}<span aria-hidden="true" />
                </button>
              )}
              {onManage && (
                <>
                  <div className="popover-separator" />
                  <button type="button" className="popover-item mp-manage"
                    onClick={() => { toggle(false); onManage() }}>
                    <Settings2 size={15} />{t('chat.model.manage')}
                  </button>
                </>
              )}
              {scopeHint && <div className="mp-note mp-scope">{scopeHint}</div>}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}
