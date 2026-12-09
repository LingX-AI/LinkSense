import { useId, useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { CopyIcon, ExternalLinkIcon, MonitorIcon } from "lucide-react"
import { QRCodeSVG } from "qrcode.react"
import { useTranslation } from "react-i18next"
import { z } from "zod"

import {
  getDesktopServerUrl,
  openDesktopExternal,
} from "@/adapters/desktop/desktop-adapter"
import { Desktop } from "@/adapters/desktop/mygo"
import { isLoginSessionCurrent, type LoginSessionBoundary } from "@/api/session"
import { notify } from "@/components/feedback/notification"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { forWorkbenchLogin } from "@/features/desktop-workbench/workbench-session"
import { copyTextToClipboard } from "@/lib/clipboard"
import { cn } from "@/lib/utils"

import { desktopRemotePath } from "./paths"

const controlSchema = z.strictObject({
  state: z.enum(["off", "connecting", "connected", "unavailable"]),
  folderName: z.string().max(240).optional(),
})

export function DesktopRemoteControl({
  login,
  sidebar = false,
  active = true,
}: {
  login: LoginSessionBoundary
  sidebar?: boolean
  active?: boolean
}) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const id = useId()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const changing = useRef(false)
  const server = getDesktopServerUrl()
  const queryKey = ["desktop-remote-control", login] as const
  const control = useQuery({
    queryKey,
    enabled: active && !busy,
    queryFn: () =>
      forWorkbenchLogin(login, async () =>
        controlSchema.parse(await Desktop.getRemoteControl())
      ),
    refetchInterval: (query) =>
      query.state.status === "success" &&
      (query.state.data?.state === "connected" ||
        query.state.data?.state === "connecting")
        ? 3_000
        : false,
    staleTime: 0,
    networkMode: "always",
    retry: false,
  })
  const lastState = control.data?.state
  const state = control.isError ? "unavailable" : lastState
  const connected = state === "connected"
  const disconnect = lastState === "connected" || lastState === "connecting"
  const unavailable = state === "unavailable"
  const needsHttps = lastState === "unavailable" && server?.startsWith("http:")
  const statusLabel = state ? t(`desktopRemote.status.${state}`) : undefined
  const webUrl =
    connected && server ? new URL(desktopRemotePath, server).href : null

  async function changeConnection() {
    if (changing.current || !isLoginSessionCurrent(login)) return
    changing.current = true
    setBusy(true)
    setFailed(false)
    try {
      await cache.cancelQueries({ queryKey, exact: true })
      const result = await forWorkbenchLogin(login, async () => {
        if (disconnect)
          return controlSchema.parse(await Desktop.disableRemoteControl())
        return controlSchema
          .nullable()
          .parse(await Desktop.enableRemoteControl())
      })
      if (result) cache.setQueryData(queryKey, result)
    } catch {
      if (isLoginSessionCurrent(login)) setFailed(true)
    } finally {
      changing.current = false
      setBusy(false)
    }
  }

  async function openBrowser() {
    try {
      if (webUrl && isLoginSessionCurrent(login)) {
        await openDesktopExternal(webUrl)
      }
    } catch {
      if (isLoginSessionCurrent(login))
        notify.error(t("desktopWorkbench.openFailed"))
    }
  }

  async function copyLink() {
    if (!webUrl || !isLoginSessionCurrent(login)) return
    try {
      await copyTextToClipboard(webUrl)
      if (isLoginSessionCurrent(login)) notify.success(t("common.copied"))
    } catch {
      if (isLoginSessionCurrent(login)) notify.error(t("webSites.copyFailed"))
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setFailed(false)
          if (!busy) void control.refetch({ cancelRefetch: false })
        }
        setOpen(next)
      }}
    >
      <DialogTrigger
        render={
          <Button
            variant={sidebar ? "ghost" : "outline"}
            size="sm"
            className={cn(
              "max-w-full min-w-0 gap-2 motion-reduce:transition-none",
              sidebar &&
                "h-auto min-h-12 w-full justify-start py-1.5 text-(--app-sidebar-action) hover:bg-(--app-workbench-hover)"
            )}
            aria-label={t("desktopRemote.title")}
            aria-describedby={statusLabel ? `${id}-status` : undefined}
          />
        }
      >
        <MonitorIcon aria-hidden="true" data-icon="inline-start" />
        <span
          className={cn(
            "min-w-0",
            sidebar ? "grid text-left" : "inline-flex items-center gap-2"
          )}
        >
          <span className="truncate">{t("desktopRemote.title")}</span>
          {statusLabel && (
            <span
              id={`${id}-status`}
              className={cn(
                "truncate text-xs font-normal",
                connected ? "text-foreground" : "text-muted-foreground",
                !sidebar && "border-s border-border ps-2"
              )}
            >
              {statusLabel}
            </span>
          )}
        </span>
      </DialogTrigger>
      <DialogContent
        closeLabel={t("common.close")}
        className="max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle className="pe-8">{t("desktopRemote.title")}</DialogTitle>
          <DialogDescription>
            {t("desktopRemote.desktopSetup")}
          </DialogDescription>
        </DialogHeader>
        {control.isPending && !busy && (
          <Spinner
            aria-label={t("common.loading")}
            className="motion-reduce:animate-none"
          />
        )}
        {(failed || unavailable) && (
          <p role="alert" className="text-sm text-destructive-text">
            {t(
              needsHttps
                ? "desktopRemote.httpsRequired"
                : "desktopRemote.desktopUnavailable"
            )}
          </p>
        )}
        {state && (
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
            <Badge variant={connected ? "secondary" : "outline"} role="status">
              {statusLabel}
            </Badge>
            {!unavailable && control.data?.folderName && (
              <dl className="flex min-w-0 gap-1.5 text-sm">
                <dt className="text-muted-foreground">
                  {t("desktopRemote.folder")}
                </dt>
                <dd className="wrap-anywhere">{control.data.folderName}</dd>
              </dl>
            )}
          </div>
        )}
        {open && webUrl && (
          <figure className="grid min-w-0 justify-items-center gap-2 rounded-xl border border-border bg-card p-3">
            <QRCodeSVG
              value={webUrl}
              size={128}
              marginSize={4}
              className="h-auto max-w-full rounded-md bg-white forced-color-adjust-none"
              role="img"
              aria-label={t("desktopRemote.phoneQr")}
            />
            <figcaption className="grid min-w-0 gap-2 text-center text-sm text-muted-foreground">
              <span>{t("desktopRemote.phoneInstructions")}</span>
              <span className="text-xs wrap-anywhere select-text">
                {webUrl}
              </span>
            </figcaption>
          </figure>
        )}
        <DialogFooter className="flex-wrap gap-2 max-sm:flex-col">
          {control.isError && (
            <Button
              variant="outline"
              disabled={control.isFetching || busy}
              aria-busy={control.isFetching || undefined}
              focusableWhenDisabled
              onClick={() => void control.refetch({ cancelRefetch: false })}
            >
              {t("common.retry")}
            </Button>
          )}
          {webUrl && (
            <>
              <Button variant="outline" onClick={() => void copyLink()}>
                <CopyIcon aria-hidden="true" data-icon="inline-start" />
                {t("conversation.share.copyLink")}
              </Button>
              <Button variant="outline" onClick={() => void openBrowser()}>
                {t("desktopRemote.openWeb")}
                <ExternalLinkIcon aria-hidden="true" data-icon="inline-end" />
              </Button>
            </>
          )}
          {(disconnect || (state && !control.isError && !needsHttps)) && (
            <Button
              type="button"
              variant={disconnect ? "outline" : "default"}
              className="h-auto min-h-9 max-w-full py-2 whitespace-normal"
              disabled={busy}
              focusableWhenDisabled
              onClick={() => void changeConnection()}
              aria-busy={busy || undefined}
            >
              {busy && (
                <Spinner
                  data-icon="inline-start"
                  className="motion-reduce:animate-none"
                />
              )}
              {t(
                disconnect
                  ? "desktopRemote.disconnect"
                  : unavailable
                    ? "desktopRemote.reconnect"
                    : "desktopRemote.enable"
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
