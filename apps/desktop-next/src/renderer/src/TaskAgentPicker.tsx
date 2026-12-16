import { Bot, ChevronRight, Settings2 } from 'lucide-react'
import { useRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { Agent, AgentId } from '../../shared/protocol'
import { Menu, type MenuEntry } from './Menu'
import claudeLogo from './assets/provider-logos/claude.svg?url'
import codexLogo from './assets/provider-logos/codex.svg?url'
import dshLogo from './assets/provider-logos/dsh.svg?url'
import piLogo from './assets/provider-logos/pi.svg?url'

const agentLogos: Record<AgentId, string> = {
  codex: codexLogo,
  claude: claudeLogo,
  dsh: dshLogo,
  pi: piLogo,
}

function AgentGlyph({ id }: { id: AgentId }) {
  return <span className="task-agent-glyph" aria-hidden="true">
    <img src={agentLogos[id]} alt="" width={18} height={18} data-agent={id} />
  </span>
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
  const selectedLogo = selected ? agentLogos[selected] : null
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
        {selectedLogo
          ? <img className="task-agent-trigger-logo" src={selectedLogo} alt="" width={16} height={16} data-agent={selected ?? undefined} />
          : <Bot size={15} aria-hidden="true" />}
        <span className="pill-label">{preferredName ?? title}</span>
      </>}
      entries={entries}
      onOpenChange={open => { if (open) choosing.current = false }}
      finalFocus={() => choosing.current ? inputRef.current ?? true : true}
    />
  )
}
