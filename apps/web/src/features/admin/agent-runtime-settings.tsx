import {
  AI_HARNESS_KINDS,
  type AgentRuntimeRelease,
  type AgentRuntimeStatus,
  type AgentRuntimeVersion,
} from "@linksense/shared"
import {
  CalendarClockIcon,
  ChevronDownIcon,
  Clock3Icon,
  CpuIcon,
  DownloadIcon,
  RefreshCwIcon,
} from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"

import { getErrorMessage } from "@/api/error-message"
import { ConfirmDialog } from "@/components/feedback/confirm-dialog"
import { StatusBanner } from "@/components/feedback/status-banner"
import { SettingsCard } from "@/components/settings/settings-card"
import { SettingsSectionHeader } from "@/components/settings/settings-section-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { normalizeLanguage } from "@/i18n"
import { formatDateTime } from "@/i18n/date"
import { agentIdentity } from "@/lib/agent-identity"
import { cn } from "@/lib/utils"
import {
  runtimeBusy,
  useAgentRuntimeAction,
  type useAgentRuntimeStatus,
} from "./agent-runtime"

export function AgentRuntimeSettings({
  query,
}: {
  query: ReturnType<typeof useAgentRuntimeStatus>
}) {
  const { t } = useTranslation()
  return (
    <SettingsCard
      aria-labelledby="agent-runtime"
      header={
        <SettingsSectionHeader
          id="agent-runtime"
          title={t("admin.agentRuntime.title")}
          description={t("admin.agentRuntime.description")}
        />
      }
    >
      {query.isPending && (
        <div
          role="status"
          className="flex items-center gap-2 text-muted-foreground"
        >
          <Spinner className="motion-reduce:animate-none" />
          {t("common.pageLoading")}
        </div>
      )}
      {query.isError && (
        <StatusBanner
          variant="error"
          actions={
            <Button
              type="button"
              variant="outline"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {t("common.retry")}
            </Button>
          }
        >
          {getErrorMessage(query.error, t)}
        </StatusBanner>
      )}
      {query.data && (
        <RuntimeOverview status={query.data} stale={query.isError} />
      )}
    </SettingsCard>
  )
}

function RuntimeOverview({
  status,
  stale,
}: {
  status: AgentRuntimeStatus
  stale: boolean
}) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
  const { current, latest, previous, history, supported } = status
  const { run, pending, error } = useAgentRuntimeAction()
  const busy = runtimeBusy(status)
  const disabled = stale || pending || busy
  return (
    <div className="@container/agent-runtime grid min-w-0 gap-4">
      <div className="grid min-w-0 gap-4 rounded-lg border border-border bg-muted/30 p-4 @min-[42rem]/agent-runtime:grid-cols-[minmax(0,1fr)_auto] @min-[42rem]/agent-runtime:items-center">
        <div className="flex min-w-0 items-start gap-3">
          <span
            aria-hidden="true"
            className="grid size-10 shrink-0 place-items-center rounded-md bg-accent text-primary"
          >
            <CpuIcon className="size-5" />
          </span>
          <div className="grid min-w-0 gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                {t("systemUpdate.currentVersion")}
              </span>
              {supported &&
                !busy &&
                !status.error &&
                !stale &&
                status.checked_at && (
                  <Badge variant={latest ? "success" : "secondary"}>
                    {t(
                      latest
                        ? "systemUpdate.status.update_available"
                        : "systemUpdate.status.up_to_date"
                    )}
                  </Badge>
                )}
            </div>
            <dl className="flex min-w-0 flex-wrap items-baseline gap-x-5 gap-y-1 tabular-nums">
              <dd className="text-2xl leading-8 font-semibold tracking-tight wrap-anywhere">
                {current.version}
              </dd>
              {supported && latest && (
                <div className="flex min-w-0 items-baseline gap-1.5 text-sm">
                  <dt className="text-muted-foreground">
                    {t("admin.agentRuntime.available")}
                  </dt>
                  <dd className="font-medium wrap-anywhere">
                    {latest.version}
                  </dd>
                </div>
              )}
            </dl>
            {supported && (
              <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                <Clock3Icon aria-hidden="true" className="size-3.5 shrink-0" />
                <span>{t("systemUpdate.checkedAt")}</span>
                <span className="font-medium text-foreground">
                  {status.checked_at
                    ? formatDateTime(status.checked_at, language)
                    : t("admin.agentRuntime.neverChecked")}
                </span>
              </p>
            )}
          </div>
        </div>
        {supported && (
          <div className="flex min-w-0 flex-wrap gap-2 @min-[42rem]/agent-runtime:justify-end">
            <Button
              type="button"
              variant="outline"
              className="max-sm:flex-1"
              disabled={disabled}
              onClick={() => run({ action: "check" })}
            >
              <RefreshCwIcon aria-hidden="true" data-icon="inline-start" />
              {t("systemUpdate.checkNow")}
            </Button>
            {latest && (
              <Button
                type="button"
                className="h-auto min-h-9 max-w-full py-2 whitespace-normal max-sm:flex-1"
                disabled={disabled}
                onClick={() =>
                  run({ action: "install", version: latest.version })
                }
              >
                {t("admin.agentRuntime.install")}
              </Button>
            )}
          </div>
        )}
      </div>

      {error && (
        <StatusBanner variant="error">{getErrorMessage(error, t)}</StatusBanner>
      )}
      {status.error && !stale && (
        <StatusBanner variant="error">
          {t(`admin.agentRuntime.errors.${status.error}`)}
        </StatusBanner>
      )}
      {busy && !stale && (
        <div
          role="status"
          className="flex gap-2 rounded-lg bg-muted/60 p-3 text-sm tabular-nums"
        >
          <Spinner className="mt-0.5 shrink-0 motion-reduce:animate-none" />
          <div>
            <p className="font-medium">
              {t(`admin.agentRuntime.phase.${status.phase}`, {
                version: status.target?.version ?? current.version,
                remaining: status.remaining_workers,
              })}
            </p>
            {status.phase !== "checking" && (
              <p className="text-muted-foreground">
                {t("admin.agentRuntime.background")}
              </p>
            )}
          </div>
        </div>
      )}
      {!supported ? (
        <p className="text-sm text-muted-foreground">
          {t("admin.agentRuntime.readOnly")}
        </p>
      ) : (
        <>
          {latest && <ReleaseChanges current={current} latest={latest} />}
          <div className="grid min-w-0 gap-2 border-t pt-4 @min-[40rem]/agent-runtime:grid-cols-2">
            <Label
              className={cn(
                "min-h-14 min-w-0 items-center justify-between gap-4 rounded-lg border border-border bg-background px-4 py-3 leading-5 transition-colors duration-150 motion-reduce:transition-none",
                !disabled && "hover:border-input-hover",
                disabled && "opacity-60"
              )}
            >
              <span className="flex min-w-0 items-center gap-3">
                <span
                  aria-hidden="true"
                  className="grid size-8 shrink-0 place-items-center rounded-md bg-accent text-primary"
                >
                  <CalendarClockIcon className="size-4" />
                </span>
                <span className="min-w-0 font-medium text-pretty">
                  {t("admin.agentRuntime.autoCheck")}
                </span>
              </span>
              <Switch
                checked={status.auto_check}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  run({
                    action: "preferences",
                    auto_check: checked,
                    auto_install: checked && status.auto_install,
                  })
                }
              />
            </Label>
            <Label
              className={cn(
                "min-h-14 min-w-0 items-center justify-between gap-4 rounded-lg border border-border bg-background px-4 py-3 leading-5 transition-colors duration-150 motion-reduce:transition-none",
                !disabled && "hover:border-input-hover",
                (disabled || !status.auto_check) && "opacity-60"
              )}
            >
              <span className="flex min-w-0 items-center gap-3">
                <span
                  aria-hidden="true"
                  className="grid size-8 shrink-0 place-items-center rounded-md bg-accent text-primary"
                >
                  <DownloadIcon className="size-4" />
                </span>
                <span className="min-w-0 font-medium text-pretty">
                  {t("admin.agentRuntime.autoInstall")}
                </span>
              </span>
              <Switch
                checked={status.auto_install}
                disabled={disabled || !status.auto_check}
                onCheckedChange={(checked) =>
                  run({
                    action: "preferences",
                    auto_check: status.auto_check,
                    auto_install: checked,
                  })
                }
              />
            </Label>
          </div>
        </>
      )}
      {(history.length > 0 || (supported && previous)) && (
        <RuntimeHistory
          key={previous?.version}
          history={history}
          previous={supported ? previous : null}
          disabled={disabled}
          rollback={(version) => run({ action: "rollback", version })}
        />
      )}
    </div>
  )
}

function RuntimeHistory({
  history,
  previous,
  disabled,
  rollback,
}: {
  history: AgentRuntimeStatus["history"]
  previous: AgentRuntimeVersion | null
  disabled: boolean
  rollback: (version: string) => void
}) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
  const [confirming, setConfirming] = useState(false)
  return (
    <>
      <Collapsible className="grid min-w-0 gap-2 border-t pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {history.length > 0 && (
            <CollapsibleTrigger
              render={
                <Button type="button" variant="ghost" className="-ms-2 px-2" />
              }
            >
              {t("admin.agentRuntime.history")}
              <ChevronDownIcon
                aria-hidden="true"
                className="transition-transform group-aria-expanded/button:rotate-180 motion-reduce:transition-none"
              />
            </CollapsibleTrigger>
          )}
          {previous && (
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              className="h-auto min-h-9 max-w-full py-2 whitespace-normal"
              onClick={() => setConfirming(true)}
            >
              {t("admin.agentRuntime.rollback", {
                version: previous.version,
              })}
            </Button>
          )}
        </div>
        {history.length > 0 && (
          <CollapsibleContent>
            <ol className="divide-y text-sm tabular-nums">
              {history.map((item) => (
                <li
                  key={`${item.at}-${item.version}-${item.action}`}
                  className="flex flex-wrap justify-between gap-2 py-2"
                >
                  {t(`admin.agentRuntime.historyAction.${item.action}`, {
                    version: item.version,
                  })}
                  <time dateTime={item.at} className="text-muted-foreground">
                    {formatDateTime(item.at, language)}
                  </time>
                </li>
              ))}
            </ol>
          </CollapsibleContent>
        )}
      </Collapsible>
      {previous && !disabled && (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={t("admin.agentRuntime.rollback", {
            version: previous.version,
          })}
          description={t("admin.agentRuntime.confirmRollback")}
          confirmLabel={t("admin.agentRuntime.confirm")}
          onConfirm={() => {
            setConfirming(false)
            if (!disabled) rollback(previous.version)
          }}
        />
      )}
    </>
  )
}

function ReleaseChanges({
  current,
  latest,
}: {
  current: AgentRuntimeVersion
  latest: AgentRuntimeRelease
}) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
  const from = current.components
  const to = latest.components
  const rows = [
    ...AI_HARNESS_KINDS.map((kind) => [
      agentIdentity[kind].name,
      from.runtimes[kind],
      to.runtimes[kind],
    ]),
    ["Vercel Harness", from.specification, to.specification],
    ["@ai-sdk/harness-ai-sdk", from.adapters["ai-sdk"], to.adapters["ai-sdk"]],
    ["@ai-sdk/harness-codex", from.adapters.codex, to.adapters.codex],
    ["@ai-sdk/harness-pi", from.adapters.pi, to.adapters.pi],
    ["@ai-sdk/harness-acp", from.adapters.dsh, to.adapters.dsh],
    ["@ai-sdk/harness-claude-code", from.adapters.claude, to.adapters.claude],
    ["AG-UI", from.agUi, to.agUi],
  ].filter(([, before, after]) => before !== after)
  return (
    <Collapsible className="min-w-0" key={latest.version}>
      <CollapsibleTrigger
        render={
          <Button
            type="button"
            variant="link"
            className="h-auto min-h-9 max-w-full px-0 whitespace-normal"
          />
        }
      >
        {t("systemUpdate.notice.action")}
        <ChevronDownIcon
          aria-hidden="true"
          className="transition-transform group-aria-expanded/button:rotate-180 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="grid min-w-0 gap-3 pt-2 text-sm">
        <p className="text-muted-foreground">
          {t("admin.agentRuntime.published", {
            date: formatDateTime(latest.published_at, language),
          })}
        </p>
        {latest.notes && (
          <p className="max-h-64 overflow-auto wrap-anywhere whitespace-pre-wrap">
            {latest.notes}
          </p>
        )}
        {rows.length > 0 && (
          <Table className="table-fixed wrap-anywhere tabular-nums [&_td]:whitespace-normal [&_th]:px-2 [&_th]:whitespace-normal">
            <TableHeader>
              <TableRow>
                <TableHead scope="col" className="w-2/5">
                  {t("admin.agentRuntime.component")}
                </TableHead>
                <TableHead scope="col">
                  {t("systemUpdate.currentVersion")}
                </TableHead>
                <TableHead scope="col">
                  {t("admin.agentRuntime.available")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(([name, before, after]) => (
                <TableRow key={name}>
                  <TableHead
                    scope="row"
                    translate="no"
                    className="py-2 text-sm font-medium text-foreground"
                  >
                    {name}
                  </TableHead>
                  <TableCell className="text-muted-foreground">
                    {before ?? "—"}
                  </TableCell>
                  <TableCell>{after ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
