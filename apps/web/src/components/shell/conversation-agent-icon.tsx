import type { AiHarnessKind } from "@linksense/shared"
import { useTranslation } from "react-i18next"

import { agentIdentity } from "@/lib/agent-identity"
import { cn } from "@/lib/utils"

export function ConversationAgentIcon({ harness }: { harness: AiHarnessKind }) {
  const { t } = useTranslation()
  const { name, logo, invertInDark } = agentIdentity[harness]

  return (
    <img
      src={logo}
      alt={t("conversation.agentLabel", { agent: name })}
      width={20}
      height={20}
      draggable={false}
      className={cn(
        "me-0.5 size-5 shrink-0 object-contain",
        invertInDark && "dark:invert"
      )}
    />
  )
}
