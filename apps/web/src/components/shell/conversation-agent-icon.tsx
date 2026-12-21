import type { AiHarnessKind } from "@linksense/shared"
import { useTranslation } from "react-i18next"

import { agentIdentity } from "@/lib/agent-identity"
import { cn } from "@/lib/utils"

export function ConversationAgentIcon({ harness }: { harness: AiHarnessKind }) {
  const { t } = useTranslation()
  const { name, logo, invertInDark } = agentIdentity[harness]
  const label = t("conversation.agentLabel", { agent: name })

  return (
    <img
      src={logo}
      alt={label}
      title={label}
      width={20}
      height={20}
      draggable={false}
      className={cn(
        "size-5 shrink-0 object-contain",
        invertInDark && "dark:invert"
      )}
    />
  )
}
