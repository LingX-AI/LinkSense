import { AI_HARNESS_KINDS, type AiHarnessKind } from "@linksense/shared"
import { CheckIcon } from "lucide-react"

import { agentIdentity } from "@/lib/agent-identity"
import { cn } from "@/lib/utils"

export function AgentUpgradeArtwork({ current }: { current: AiHarnessKind }) {
  return (
    <div className="pointer-events-none relative isolate flex justify-center overflow-hidden bg-linear-to-b from-accent to-popover px-4 pt-16 sm:pt-14">
      <div
        aria-hidden="true"
        className="absolute inset-0 -z-10 flex items-center justify-center mask-b-from-40% mask-b-to-100%"
      >
        <div className="absolute size-96 rounded-full border border-primary/10 bg-primary/4" />
        <div className="absolute size-64 rounded-full border border-primary/10 bg-primary/4" />
        <div className="absolute size-36 rounded-full border border-primary/10 bg-primary/4" />
      </div>
      <ul
        className="grid w-full max-w-[30rem] grid-cols-4 gap-2 text-center text-xs leading-4 font-medium text-balance sm:text-sm"
        translate="no"
      >
        {AI_HARNESS_KINDS.map((kind) => (
          <li key={kind} className="flex min-w-0 flex-col items-center gap-3 wrap-anywhere">
            <span
              className={cn(
                "relative grid size-11 place-items-center rounded-xl bg-background shadow-lg ring-1 shadow-primary/10 ring-border sm:size-18 sm:rounded-[1.25rem]",
                kind === "codex" && "-rotate-6",
                kind === "claude" && "rotate-6",
                (kind === "pi" || kind === "dsh") && "-translate-y-2",
                current === kind && "ring-2 ring-primary"
              )}
            >
              <img
                alt=""
                src={agentIdentity[kind].logo}
                width={40}
                height={40}
                className={cn(
                  "size-7 object-contain sm:size-11",
                  agentIdentity[kind].invertInDark && "dark:invert"
                )}
              />
              {current === kind && (
                <span className="absolute -right-1.5 -bottom-1.5 grid size-5 place-items-center rounded-full bg-primary-action text-primary-foreground ring-2 ring-background sm:size-6">
                  <CheckIcon
                    className="size-3.5"
                    strokeWidth={3}
                    aria-hidden="true"
                  />
                </span>
              )}
            </span>
            {agentIdentity[kind].name}
          </li>
        ))}
      </ul>
    </div>
  )
}
