import { Bot, ChevronRight, Settings2 } from 'lucide-react'
import { useRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { Agent, AgentId } from '../../shared/protocol'
import { AgentIcon } from './AgentIcon'
import { Menu, PILL_LABEL_CLASS, type MenuEntry } from './Menu'

function AgentGlyph({ id }: { id: AgentId }) {
  return <span className="task-agent-glyph" aria-hidden="true">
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
      endIcon: <ChevronRight size={14} className="task-agent-action" aria-hidden="true" />,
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
    endIcon: <ChevronRight size={14} className="task-agent-action" aria-hidden="true" />,
    onSelect: onManage,
  })

  return (
    <Menu
      className="task-agent-picker"
      side="bottom"
      disabled={disabled}
      ariaLabel={preferredName ? t('start.chooseAgent', { name: preferredName }) : title}
      trigger={<>
        {selected
          ? <AgentIcon agent={selected} className="task-agent-trigger-logo" />
          : <Bot size={15} aria-hidden="true" />}
        <span className={PILL_LABEL_CLASS}>{preferredName ?? title}</span>
      </>}
      entries={entries}
      onOpenChange={open => { if (open) choosing.current = false }}
      finalFocus={() => choosing.current ? inputRef.current ?? true : true}
    />
  )
}
