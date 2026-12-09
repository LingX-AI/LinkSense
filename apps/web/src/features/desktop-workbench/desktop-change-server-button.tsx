import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { changeDesktopServer } from "@/adapters/desktop/desktop-adapter"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

export function DesktopChangeServerButton({
  compact = false,
  reconnect = false,
}: {
  compact?: boolean
  reconnect?: boolean
}) {
  const { t } = useTranslation()
  const [state, setState] = useState<"idle" | "opening" | "failed">("idle")
  const inFlight = useRef(false)
  const opening = state === "opening"

  async function openConnectionWindow(): Promise<void> {
    if (inFlight.current) return
    inFlight.current = true
    setState("opening")
    try {
      await changeDesktopServer()
      setState("idle")
    } catch {
      setState("failed")
    } finally {
      inFlight.current = false
    }
  }

  return (
    <div className="min-w-0 max-w-full">
      <Button
        type="button"
        data-slot="desktop-change-server"
        size={compact ? "sm" : "xl"}
        variant={compact ? "ghost" : "default"}
        className={cn(
          "h-auto max-w-full wrap-anywhere whitespace-normal aria-disabled:opacity-50",
          compact ? "min-h-7 py-1" : "min-h-11 py-2.5"
        )}
        disabled={opening}
        focusableWhenDisabled
        aria-busy={opening || undefined}
        onClick={() => void openConnectionWindow()}
      >
        {opening && (
          <Spinner data-icon="inline-start" className="motion-reduce:animate-none" />
        )}
        {t(
          reconnect
            ? "desktopWorkbench.serverRecovery.reconnect"
            : "desktopWorkbench.settings.changeServer"
        )}
      </Button>
      <span role="status" className="sr-only">
        {opening ? t("desktopWorkbench.settings.changeServerOpening") : ""}
      </span>
      {state === "failed" && (
        <p role="alert" className="mt-2 text-sm wrap-anywhere text-destructive-text">
          {t("desktopWorkbench.settings.changeServerOpenFailed")}
        </p>
      )}
    </div>
  )
}
