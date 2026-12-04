import { useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronDownIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { ErrorState } from "@/components/feedback/page-state"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import { DesktopComputerPermissionGuide } from "@/features/desktop-computer-permissions/desktop-computer-permission-guide"
import { cn } from "@/lib/utils"

import { localCodex, type LocalCodexTurn } from "./local-codex-bridge"
import { localTurnKey, type LocalCodexWorkbench } from "./use-local-codex"

function computerErrorMessage(error: string) {
  switch (error) {
    case "COMPUTER_GRANT_EXPIRED":
      return "desktopComputerUse.descriptionExpired"
    case "COMPUTER_CANCELED":
      return "desktopWorkbench.computer.pickerCanceled"
    case "COMPUTER_TARGET_CHANGED":
      return "desktopComputerUse.errorTargetChanged"
    case "COMPUTER_TIMEOUT":
      return "desktopComputerUse.errorTimeout"
    case "COMPUTER_UNAVAILABLE":
      return "desktopWorkbench.computerUseUnavailable"
    case "DEVICE_BUSY":
      return "desktopComputerUse.errorBusy"
    default:
      return "desktopComputerUse.errorFailed"
  }
}

export function LocalComputerStatus({
  threadId,
  threadKey,
  turn,
  codex,
}: {
  threadId: string
  threadKey: readonly unknown[]
  turn: LocalCodexTurn
  codex: LocalCodexWorkbench
}) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const stopping = useRef(false)
  const [stopPending, setStopPending] = useState(false)
  const [stopFailed, setStopFailed] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const queryKey = [...localTurnKey(threadKey, turn.id), "computer"]
  const status = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      codex.inRuntime(() => localCodex.computerStatus(threadId, signal)),
    gcTime: 0,
    networkMode: "always",
    refetchOnWindowFocus: false,
    retry: false,
  })
  const state = status.data
  const current =
    state?.state === "error" && !state.turnId
      ? state
      : state?.state !== "idle" && state?.turnId === turn.id
        ? state
        : undefined
  const canStop =
    turn.status === "inProgress" &&
    (current?.state === "active" || current?.state === "selecting")
  const windowLabel =
    canStop && !stopPending && current.state === "active"
      ? t("desktopWorkbench.computer.window", { window: current.target })
      : undefined
  const needsPermission =
    current?.state === "error" &&
    current.error === "COMPUTER_PERMISSION_REQUIRED"
  const permission = t("desktopComputerPermissions.accessibility")
  let message: string | undefined
  if (stopPending && turn.status === "inProgress") {
    message = t("desktopComputerUse.descriptionRetiring")
  } else if (current?.state === "error") {
    message = needsPermission
      ? t("desktopComputerPermissions.statusNotGranted", { permission })
      : t(computerErrorMessage(current.error))
  } else if (current?.state === "stopped") {
    message = t("desktopComputerUse.descriptionStopped")
  } else if (status.isError && turn.status === "inProgress") {
    message = t("desktopComputerUse.errorInvalidResponse")
  } else if (canStop && current.state === "active") {
    message = t("desktopWorkbench.computer.active", { window: current.target })
  } else if (canStop) {
    message = t("desktopComputerUse.selecting")
  }

  const stop = async () => {
    if (!canStop || stopping.current) return
    stopping.current = true
    setStopPending(true)
    setStopFailed(false)
    try {
      await codex.inRuntime(() => localCodex.stopComputerUse(threadId, turn.id))
      await cache.cancelQueries({ queryKey, exact: true })
      await cache.invalidateQueries({ queryKey, exact: true })
    } catch {
      setStopFailed(true)
    } finally {
      stopping.current = false
      setStopPending(false)
    }
  }

  if (!message) return null

  return (
    <section
      data-slot="desktop-local-computer"
      data-state={current?.state}
      className={cn(
        "grid gap-2 rounded-xl border border-border bg-card px-3 py-2",
        windowLabel && "[@media(max-height:42rem)]:py-1"
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-32 flex-1 items-center gap-1">
          <p
            role="status"
            className={cn(
              "min-w-0 text-sm wrap-anywhere",
              windowLabel && "[@media(max-height:42rem)]:truncate"
            )}
          >
            {message}
          </p>
          {windowLabel && (
            <Popover>
              <PopoverTrigger
                render={<Button variant="ghost" size="icon-xs" />}
                data-action="show-computer-window"
                aria-label={windowLabel}
              >
                <ChevronDownIcon aria-hidden="true" />
              </PopoverTrigger>
              <PopoverContent
                align="end"
                tabIndex={0}
                className="max-h-24 max-w-(--available-width) overflow-auto overscroll-contain rounded-xl p-3 wrap-anywhere focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:animate-none"
              >
                <PopoverTitle className="text-sm font-normal">
                  {windowLabel}
                </PopoverTitle>
              </PopoverContent>
            </Popover>
          )}
        </div>
        {canStop && (
          <Button
            type="button"
            data-action="stop-computer-use"
            variant="outline"
            size="sm"
            disabled={stopPending}
            onClick={() => void stop()}
          >
            {t("desktopWorkbench.computer.stop")}
          </Button>
        )}
        {status.isError && turn.status === "inProgress" && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={status.isFetching || stopPending}
            onClick={() => void status.refetch()}
          >
            {t("common.retry")}
          </Button>
        )}
        {needsPermission && (
          <Button
            type="button"
            aria-haspopup="dialog"
            variant="outline"
            size="sm"
            onClick={() => setGuideOpen(true)}
          >
            {t("desktopComputerPermissions.title", { permission })}
          </Button>
        )}
      </div>
      {stopFailed && canStop && (
        <ErrorState message={t("desktopWorkbench.computer.stopFailed")} />
      )}
      {needsPermission && (
        <DesktopComputerPermissionGuide
          kind="accessibility"
          open={guideOpen}
          onOpenChange={setGuideOpen}
        />
      )}
    </section>
  )
}
