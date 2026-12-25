import type { AgentId } from '../../shared/protocol'
import aiSdkLogo from './assets/provider-logos/ai-sdk.svg?url'
import claudeLogo from './assets/provider-logos/claude.svg?url'
import codexLogo from './assets/provider-logos/codex.svg?url'
import dshLogo from './assets/provider-logos/dsh.svg?url'
import piLogo from './assets/provider-logos/pi.svg?url'

const agentLogos: Record<AgentId, string> = {
  'ai-sdk': aiSdkLogo,
  codex: codexLogo,
  claude: claudeLogo,
  dsh: dshLogo,
  pi: piLogo,
}

export function AgentIcon({ agent, size = 16, className }: {
  agent: AgentId
  size?: number
  className?: string
}) {
  return <img className={className} src={agentLogos[agent]} alt="" width={size} height={size}
    data-agent={agent} aria-hidden="true" />
}
