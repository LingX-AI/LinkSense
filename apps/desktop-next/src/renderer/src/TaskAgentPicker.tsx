import { Bot, ChevronRight, Pi, Settings2, Sparkles, SquareTerminal, Waves, type LucideIcon } from 'lucide-react'
import { useRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { Agent, AgentId } from '../../shared/protocol'
import { Menu, type MenuEntry } from './Menu'

const agentIcons: Record<AgentId, LucideIcon> = {
  codex: SquareTerminal,
  claude: Sparkles,
  dsh: Waves,
  pi: Pi,
}

function AgentGlyph({ id }: { id: AgentId }) {
  const Icon = agentIcons[id]
  return <span className="task-agent-glyph" aria-hidden="true"><Icon size={15} /></span>
}

export function TaskAgentPicker({ agents, selected, preferredName, disabled, inputRef, onChoose, onSetup, onManage }: {
  agents: Agent[]
  selected: AgentId | null
  preferredName?: string
  disabled: boolean
  inputRef: RefObject<HTMLTextAreaElement | null>
  onChoose: (id: AgentId) => void
  onSetup: (id: AgentId) => void
  onManage: () => void
}) {
  const { t } = useTranslation()
  const choosing = useRef(false)
  const title = t('runtimeSetup.choose')
  const TriggerIcon = selected ? agentIcons[selected] : Bot
  const available = agents.filter(agent => agent.available)
  const setupRows = agents.flatMap((agent): MenuEntry[] => {
    const runtime = agent.runtime
    if (agent.available || !runtime) return []
    const installed = runtime.source === 'system' || runtime.source === 'managed'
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
  if (entries.length) entries.push({ separator: 'manage' })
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
      trigger={<><TriggerIcon size={15} aria-hidden="true" /><span className="pill-label">{preferredName ?? title}</span></>}
      entries={entries}
      onOpenChange={open => { if (open) choosing.current = false }}
      finalFocus={() => choosing.current ? inputRef.current ?? true : true}
    />
  )
}
