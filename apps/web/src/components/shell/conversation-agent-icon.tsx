import type { AiHarnessKind } from "@linksense/shared"
import { useTranslation } from "react-i18next"

import { agentIdentity } from "@/lib/agent-identity"

export function ConversationAgentIcon({ harness }: { harness: AiHarnessKind }) {
  const { t } = useTranslation()
  const { name, logo } = agentIdentity[harness]

  return (
    <img
      src={logo}
      alt={t("conversation.agentLabel", { agent: name })}
      width={12}
      height={12}
      draggable={false}
      className="me-0.5 size-3 shrink-0 object-contain"
    />
  )
}
