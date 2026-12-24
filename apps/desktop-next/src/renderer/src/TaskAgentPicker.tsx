import { Bot, ChevronRight, Settings2 } from 'lucide-react'
import { useRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { Agent, AgentId } from '../../shared/protocol'
import { AgentIcon } from './AgentIcon'
import { COMPOSER_PILL_COLLAPSE_CLASS, COMPOSER_PILL_HIDE_CLASS, Menu, PILL_CLASS, PILL_LABEL_CLASS, type MenuEntry } from './Menu'
import { cn } from '@/lib/utils'


const TASK_AGENT_POPOVER_CLASS = 'w-[min(272px,var(--available-width,calc(100vw-16px)))] rounded-xl [&_.popover-section]:px-2 [&_.popover-section]:py-1 [&_.popover-section]:text-muted [&_.popover-section]:text-[11px] [&_.popover-section]:leading-[15px] [&_[role^=menuitem]]:min-h-9 [&_[role^=menuitem]]:gap-2 [&_[role^=menuitem]]:px-2 [&_[role^=menuitem]]:py-1 [&_[role^=menuitem]_.popover-item-icon]:flex-[0_0_26px] [&_[role^=menuitem]_.popover-item-icon]:justify-center [&_[role^=menuitem]_.popover-item-label]:font-[550] [&_[role^=menuitem]_.popover-item-label]:leading-[17px] [&_[role^=menuitem]_.popover-item-label]:whitespace-normal [&_[role^=menuitem]_.popover-item-label]:[overflow-wrap:anywhere] [&_[role^=menuitem]_.popover-item-desc]:text-muted [&_[role^=menuitem]_.popover-item-desc]:text-xs [&_[role^=menuitem]_.popover-item-desc]:leading-[15px] [&_.popover-separator]:mx-[5px] [&_.popover-separator]:my-1 [&_[aria-checked=true]_.task-agent-glyph]:bg-elevated [&_[aria-checked=true]_.task-agent-glyph]:text-brand'
const TASK_AGENT_GLYPH_CLASS = 'task-agent-glyph grid w-[26px] h-[26px] place-items-center rounded-[7px] bg-hover [&_img]:block [&_img]:w-[18px] [&_img]:h-[18px] [&_img]:object-contain [&_img[data-agent=pi]]:w-3.5 [&_img[data-agent=pi]]:h-3.5'
const TASK_AGENT_LOGO_CLASS = 'task-agent-trigger-logo flex-none block w-4 h-4 object-contain data-[agent=pi]:w-3.5 data-[agent=pi]:h-3.5'
const TASK_AGENT_ACTION_CLASS = 'task-agent-action flex-none text-subtle'

function AgentGlyph({ id }: { id: AgentId }) {
  return <span className={TASK_AGENT_GLYPH_CLASS} aria-hidden="true">
    <AgentIcon agent={id} size={18} />
  </span>
}

export function TaskAgentPicker({ agents, selected, preferredName, disabled, inputRef, onChoose, onSetup, onManage }: {
  agents: Agent[]
  selected: AgentId | null
  preferredName?: string
  disabled: boolean
  inputRef: RefObject<HTMLElement | null>
  onChoose: (id: AgentId) => void
  onSetup: (id: AgentId) => void
  onManage: () => void
}) {
  const { t } = useTranslation()
  const choosing = useRef(false)
  const title = t('runtimeSetup.choose')
  const available = agents.filter(agent => agent.available)
  const setupRows = agents.flatMap((agent): MenuEntry[] => {
    const runtime = agent.runtime
    if (agent.available || !runtime) return []
    const installed = runtime.source === 'builtin' || runtime.source === 'system' || runtime.source === 'managed'
    return [{
      id: agent.id,
      label: agent.name,
      description: t(installed ? 'common.enable' : runtime.downloadBytes ? 'runtimeSetup.download' : 'settings.localProviders.setupGuide'),
      icon: <AgentGlyph id={agent.id} />,
      endIcon: <ChevronRight size={14} className={TASK_AGENT_ACTION_CLASS} aria-hidden="true" />,
      onSelect: () => onSetup(agent.id),
    }]
  })

  const entries: MenuEntry[] = []
  if (available.length) {
    entries.push({ section: title }, ...available.map(agent => ({
      id: agent.id,
      label: agent.name,
      icon: <AgentGlyph id={agent.id} />,
      checked: agent.id === selected,
      onSelect: () => {
        choosing.current = true
        onChoose(agent.id)
      },
    })))
  }
  if (setupRows.length) {
    if (available.length) entries.push({ separator: 'setup' })
    entries.push({ section: t('runtimeSetup.setupRequired') }, ...setupRows)
  }
  if (entries.length) entries.push({ separator: 'before-manage' })
  entries.push({
    id: 'manage',
    label: t('start.manageAgents'),
    icon: <Settings2 size={16} aria-hidden="true" />,
    endIcon: <ChevronRight size={14} className={TASK_AGENT_ACTION_CLASS} aria-hidden="true" />,
    onSelect: onManage,
  })

  return (
    <Menu
      className="task-agent-picker"
      popoverClassName={TASK_AGENT_POPOVER_CLASS}
      side="bottom"
      disabled={disabled}
      triggerClassName={cn(PILL_CLASS, COMPOSER_PILL_COLLAPSE_CLASS)}
      ariaLabel={preferredName ? t('start.chooseAgent', { name: preferredName }) : title}
      trigger={<>
        {selected
          ? <AgentIcon agent={selected} className={TASK_AGENT_LOGO_CLASS} />
          : <Bot size={15} aria-hidden="true" />}
        <span className={cn(PILL_LABEL_CLASS, COMPOSER_PILL_HIDE_CLASS)}>{preferredName ?? title}</span>
      </>}
      entries={entries}
      onOpenChange={open => { if (open) choosing.current = false }}
      finalFocus={() => choosing.current ? inputRef.current ?? true : true}
    />
  )
}
