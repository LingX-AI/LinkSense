import { useEffect, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import {
  telemetryStatusSchema,
  type TelemetryStatus,
  type UpdateTelemetry,
} from "@linksense/shared"
import { apiRequest } from "@/api/client"
import { getErrorMessage } from "@/api/error-message"
import { getLoginSessionBoundary, isLoginSessionCurrent } from "@/api/session"
import { StatusBanner } from "@/components/feedback/status-banner"
import {
  SettingsFieldGroup,
  SettingsFieldRow,
} from "@/components/forms/form-field"
import { SettingsCard } from "@/components/settings/settings-card"
import { SettingsSectionHeader } from "@/components/settings/settings-section-header"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { normalizeLanguage } from "@/i18n"
import { formatDateTime } from "@/i18n/date"
import { TelemetryDetails } from "./telemetry-details"

const queryKey = ["admin", "telemetry"] as const
const endpoint = "/admin/telemetry"
const requestTimeout = 15_000

function useTelemetry(poll = false) {
  return useQuery({
    queryKey,
    // A self-hosted API can still be reachable on the LAN while offline.
    networkMode: "always",
    refetchOnReconnect: true,
    queryFn: ({ signal }) =>
      apiRequest(endpoint, {
        schema: telemetryStatusSchema,
        signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeout)]),
      }),
    retry: false,
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return poll &&
        !query.state.error &&
        (status === "pending" || status === "failed")
        ? 30_000
        : false
    },
  })
}

function useUpdateTelemetry() {
  const client = useQueryClient()
  const boundary = getLoginSessionBoundary()
  return useMutation({
    retry: false,
    // An offline browser must not queue consent for a later session.
    networkMode: "always",
    mutationFn: (body: UpdateTelemetry) =>
      apiRequest(endpoint, {
        method: "PATCH",
        body,
        schema: telemetryStatusSchema,
        loginSessionBoundary: boundary,
        signal: AbortSignal.timeout(requestTimeout),
      }),
    onSuccess: async (next) => {
      if (!isLoginSessionCurrent(boundary)) return
      await client.cancelQueries({ queryKey })
      if (isLoginSessionCurrent(boundary)) {
        client.setQueryData<TelemetryStatus>(queryKey, (current) =>
          current && current.revision > next.revision ? current : next
        )
      }
    },
    onError: () => {
      if (isLoginSessionCurrent(boundary))
        return client.invalidateQueries({ queryKey })
    },
  })
}

export function TelemetryInvitation() {
  const { t } = useTranslation()
  const { data, isSuccess } = useTelemetry()
  const { mutate: claim, data: claimed, variables } = useUpdateTelemetry()
  const decision = useUpdateTelemetry()
  const [closed, setClosed] = useState(false)
  const requested = useRef(false)
  const decline = useRef<HTMLButtonElement>(null)

  // The server reserves the single invitation and keeps reporting off before we open it.
  useEffect(() => {
    if (
      requested.current ||
      !isSuccess ||
      !data.invite ||
      data.disabled ||
      data.enabled ||
      data.status !== "off"
    )
      return
    requested.current = true
    claim({ action: "claim", expected_revision: data.revision })
  }, [claim, data, isSuccess])

  if (
    !claimed ||
    !variables ||
    claimed.invite ||
    claimed.revision <= variables.expected_revision ||
    closed ||
    decision.isSuccess ||
    !isSuccess ||
    data.disabled ||
    data.enabled ||
    data.status !== "off" ||
    data.revision !== claimed.revision
  )
    return null

  function decide(action: "enable" | "disable") {
    if (!claimed || decision.isPending) return
    decision.mutate({ action, expected_revision: claimed.revision })
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !decision.isPending) setClosed(true)
      }}
    >
      <DialogContent
        variant="workspace"
        closeLabel={t("common.close")}
        initialFocus={decline}
        showCloseButton={!decision.isPending}
      >
        <DialogHeader>
          <DialogTitle>{t("telemetry.invitation")}</DialogTitle>
          <DialogDescription>{t("telemetry.description")}</DialogDescription>
        </DialogHeader>
        <TelemetryDetails preview={data.preview} />
        {decision.error && (
          <StatusBanner variant="error">
            {getErrorMessage(decision.error, t)}
          </StatusBanner>
        )}
        <DialogFooter>
          <Button
            ref={decline}
            variant="outline"
            disabled={decision.isPending}
            onClick={() => decide("disable")}
          >
            {decision.isPending && decision.variables.action === "disable" && (
              <Spinner aria-hidden="true" />
            )}
            {t("telemetry.decline")}
          </Button>
          <Button
            disabled={decision.isPending}
            onClick={() => decide("enable")}
          >
            {decision.isPending && decision.variables.action === "enable" && (
              <Spinner aria-hidden="true" />
            )}
            {t("telemetry.accept")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function TelemetrySettings({ setup = false }: { setup?: boolean }) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
  const query = useTelemetry(true)
  const update = useUpdateTelemetry()
  const data = query.data
  if (query.error) {
    return (
      <StatusBanner variant="error" title={t("telemetry.title")}>
        {getErrorMessage(query.error, t)}
        <Button
          variant="link"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          {t("common.retry")}
        </Button>
      </StatusBanner>
    )
  }
  if (!data)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("common.loading")}
      </p>
    )
  if (data.disabled || data.status === "disabled")
    return <StatusBanner>{t("telemetry.status.disabled")}</StatusBanner>
  if (setup && data.status === "off") {
    return update.isSuccess ? (
      <StatusBanner variant="success">{t("telemetry.status.off")}</StatusBanner>
    ) : null
  }
  const send = (action: UpdateTelemetry["action"]) => {
    if (!update.isPending)
      update.mutate({ action, expected_revision: data.revision })
  }
  const unbound = data.status === "unbound"
  const unconfirmed = data.status === "unconfirmed"
  const status = (
    <span role="status">{t(`telemetry.status.${data.status}`)}</span>
  )
  return (
    <SettingsCard
      aria-labelledby="telemetry-title"
      header={
        <SettingsSectionHeader
          id="telemetry-title"
          title={t("telemetry.title")}
          description={t("telemetry.description")}
        />
      }
    >
      {unconfirmed || unbound || setup ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 text-sm"
          aria-busy={update.isPending}
        >
          {status}
          <div className="flex max-w-full flex-wrap items-center gap-3">
            {update.isPending && <Spinner aria-hidden="true" />}
            <Button
              variant="outline"
              className="h-auto min-h-9 whitespace-normal"
              disabled={update.isPending}
              onClick={() => send(unconfirmed ? "retry_delete" : "disable")}
            >
              {t(unconfirmed ? "telemetry.retry" : "telemetry.withdraw")}
            </Button>
            {unbound && (
              <Button
                className="h-auto min-h-9 whitespace-normal"
                disabled={update.isPending}
                onClick={() => send("enable")}
              >
                {t("telemetry.reconfirm")}
              </Button>
            )}
          </div>
        </div>
      ) : (
        <SettingsFieldGroup>
          <SettingsFieldRow
            id="telemetry-participation"
            label={t("telemetry.participation")}
            hint={status}
            controlWidth="compact"
          >
            <div className="flex items-center gap-3">
              {update.isPending && <Spinner aria-hidden="true" />}
              <Switch
                id="telemetry-participation"
                checked={data.enabled}
                disabled={update.isPending}
                aria-describedby="telemetry-participation-hint"
                onCheckedChange={(enabled) =>
                  send(enabled ? "enable" : "disable")
                }
              />
            </div>
          </SettingsFieldRow>
        </SettingsFieldGroup>
      )}
      {update.error && (
        <StatusBanner variant="error">
          {getErrorMessage(update.error, t)}
        </StatusBanner>
      )}
      <dl className="flex flex-wrap justify-between gap-2 text-sm">
        <dt className="text-muted-foreground">{t("telemetry.last")}</dt>
        <dd className="tabular-nums">
          {formatDateTime(data.last_success_at, language)}
        </dd>
      </dl>
      <TelemetryDetails preview={data.preview} />
    </SettingsCard>
  )
}
