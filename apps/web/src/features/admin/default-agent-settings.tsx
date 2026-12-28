import {
  AI_HARNESS_KINDS,
  aiHarnessCapabilities,
  aiHarnessKindSchema,
  aiHarnessSettingsSchema,
  selectAiHarnessSchema,
  type AgentPackagePreparingProgress,
  type AgentRuntimeVersion,
  type AiHarnessKind,
  type AiHarnessSettings,
} from "@linksense/shared"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { CheckIcon, DownloadIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { ApiError, apiRequest } from "@/api/client"
import type { BootstrapStatus } from "@/api/contracts"
import { getErrorMessage } from "@/api/error-message"
import {
  getLoginSessionBoundary,
  isLoginSessionCurrent,
  type LoginSessionBoundary,
} from "@/api/session"
import { bootstrapQueryKey, useBootstrap } from "@/app/bootstrap-state"
import { ErrorState, LoadingState } from "@/components/feedback/page-state"
import { notify } from "@/components/feedback/notification"
import { StatusBanner } from "@/components/feedback/status-banner"
import { SettingsCard } from "@/components/settings/settings-card"
import { PageLayout } from "@/components/shell/page-layout"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { FieldLegend, FieldSet } from "@/components/ui/field"
import { Progress } from "@/components/ui/progress"
import {
  RadioGroup,
  RadioGroupItem,
  RadioGroupOption,
} from "@/components/ui/radio-group"
import { Spinner } from "@/components/ui/spinner"
import { agentIdentity } from "@/lib/agent-identity"
import { cn } from "@/lib/utils"
import { normalizeLanguage } from "@/i18n"
import { formatFileSize } from "@/i18n/date"
import {
  aiHarnessSettingsPath as settingsPath,
  aiHarnessSettingsQueryKey as settingsQueryKey,
  AgentPackageError,
  prepareAgentPackage,
  useAgentRuntimeStatus,
  useAiHarnessSettings,
} from "./agent-runtime"
import { AgentRuntimeSettings } from "./agent-runtime-settings"

const settingsDescriptionId = "default-agent-settings-description"

export function DefaultAgentSettingsPage() {
  const { t } = useTranslation()
  const runtime = useAgentRuntimeStatus()
  const { bootstrap } = useBootstrap()
  const effective = bootstrap?.ai_harness
  const selectionRequired = bootstrap?.default_ai_harness_selection_required
  // Bootstrap identifies the default before the Runner has verified the choices.
  const query = useAiHarnessSettings(
    effective && selectionRequired !== undefined
      ? {
          effective,
          selected:
            selectionRequired || bootstrap?.default_ai_harness_inherited
              ? null
              : effective,
          selection_required: selectionRequired,
          available: [],
        }
      : undefined
  )
  return (
    <PageLayout
      title={t("admin.aiHarness.title")}
      description={t("admin.aiHarness.description")}
      descriptionId={settingsDescriptionId}
    >
      <div className="grid min-w-0 gap-6">
        <DefaultAgentSettings query={query} runtime={runtime.data?.current} />
        <AgentRuntimeSettings query={runtime} />
      </div>
    </PageLayout>
  )
}

export function DefaultAgentSettings({
  query,
  runtime,
  onContinue,
  descriptionId = settingsDescriptionId,
}: {
  query: ReturnType<typeof useAiHarnessSettings>
  runtime: AgentRuntimeVersion | undefined
  onContinue?: () => void
  descriptionId?: string
}) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
  const queryClient = useQueryClient()
  const [choice, setChoice] = useState<AiHarnessKind | null>(null)
  const [downloadProgress, setDownloadProgress] =
    useState<AgentPackagePreparingProgress | null>(null)
  const preparation = useRef<AbortController | null>(null)
  useEffect(() => () => preparation.current?.abort(), [])
  const downloadMutation = useMutation({
    mutationFn: async ({
      harness,
      loginSessionBoundary,
    }: {
      harness: AiHarnessKind
      loginSessionBoundary: LoginSessionBoundary
    }) => {
      setDownloadProgress(null)
      const controller = new AbortController()
      preparation.current = controller
      try {
        await prepareAgentPackage(
          harness,
          loginSessionBoundary,
          controller.signal,
          setDownloadProgress
        )
        controller.signal.throwIfAborted()
      } finally {
        preparation.current = null
      }
    },
    onSuccess: async (_, { loginSessionBoundary }) => {
      if (!isLoginSessionCurrent(loginSessionBoundary)) return
      await queryClient.cancelQueries({
        queryKey: settingsQueryKey,
        exact: true,
      })
      if (isLoginSessionCurrent(loginSessionBoundary))
        await queryClient.invalidateQueries({
          queryKey: settingsQueryKey,
          exact: true,
        })
      setDownloadProgress(null)
    },
    onError: () => {
      setDownloadProgress(null)
    },
  })
  const mutation = useMutation({
    mutationFn: ({
      harness,
      loginSessionBoundary,
    }: {
      harness: AiHarnessKind
      loginSessionBoundary: LoginSessionBoundary
    }) =>
      apiRequest(settingsPath, {
        method: "PUT",
        body: selectAiHarnessSchema.parse({ harness }),
        schema: aiHarnessSettingsSchema,
        loginSessionBoundary,
      }),
    onSuccess: async (settings, { loginSessionBoundary }) => {
      if (!isLoginSessionCurrent(loginSessionBoundary)) return
      await Promise.all([
        queryClient.cancelQueries({ queryKey: settingsQueryKey, exact: true }),
        queryClient.cancelQueries({ queryKey: bootstrapQueryKey, exact: true }),
      ])
      if (!isLoginSessionCurrent(loginSessionBoundary)) return
      // PUT probes only the saved Agent. Keep the other choices from discovery.
      queryClient.setQueryData<AiHarnessSettings>(settingsQueryKey, (current) =>
        current
          ? {
              ...settings,
              available: [
                ...new Set([...current.available, settings.effective]),
              ],
              downloadable: current.downloadable?.filter(
                (kind) => kind !== settings.effective
              ),
            }
          : settings
      )
      queryClient.setQueryData<BootstrapStatus>(bootstrapQueryKey, (current) =>
        current
          ? {
              ...current,
              ai_harness: settings.effective,
              default_ai_harness_inherited: false,
              default_ai_harness_selection_required:
                settings.selection_required,
            }
          : current
      )
      if (onContinue) onContinue()
      else
        notify.success(t("admin.aiHarness.saved"), {
          id: "default-agent-saved",
        })
      await queryClient.invalidateQueries({
        queryKey: bootstrapQueryKey,
        exact: true,
      })
    },
    onError: async (error, { loginSessionBoundary }) => {
      if (!isLoginSessionCurrent(loginSessionBoundary)) return
      // Another administrator may have saved while this form was open.
      if (
        !(error instanceof ApiError) ||
        (error.status !== 409 && error.status !== 503)
      )
        return
      if (!onContinue) setChoice(null)
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: settingsQueryKey,
          exact: true,
        }),
        queryClient.invalidateQueries({
          queryKey: bootstrapQueryKey,
          exact: true,
        }),
      ])
    },
  })

  const settings = query.data
  const checkingAvailability = query.isPlaceholderData
  const selected = choice ?? settings?.selected
  const downloadable = settings?.downloadable ?? []
  const needsDownload = Boolean(selected && downloadable.includes(selected))
  const busy = mutation.isPending || downloadMutation.isPending
  const editingDisabled = busy || checkingAvailability
  const canSave =
    settings &&
    selected &&
    settings.available.includes(selected) &&
    (onContinue || selected !== settings.selected)
  const activeDownloadProgress = downloadMutation.isPending
    ? downloadProgress
    : null
  const totalBytes = activeDownloadProgress?.total_bytes ?? null
  const downloadedBytes = activeDownloadProgress?.downloaded_bytes ?? 0
  const bytesPerSecond = activeDownloadProgress?.bytes_per_second ?? 0
  const progressValue =
    totalBytes && totalBytes > 0
      ? Math.min(100, Math.floor((downloadedBytes / totalBytes) * 100))
      : null
  const progressHeading =
    selected && activeDownloadProgress?.phase === "verifying"
      ? t("admin.aiHarness.verifying", {
          harness: agentIdentity[selected].name,
        })
      : selected && activeDownloadProgress?.phase === "downloading"
        ? t("admin.aiHarness.downloading", {
            harness: agentIdentity[selected].name,
          })
        : t("initialize.preparing")

  return (
    <SettingsCard>
      {query.isPending && <LoadingState />}
      {query.isError && (
        <ErrorState
          message={getErrorMessage(query.error, t)}
          onRetry={() => void query.refetch()}
        />
      )}
      {settings && (
        <>
          {(downloadMutation.isError || mutation.isError) && (
            <StatusBanner variant="error">
              {downloadMutation.error instanceof AgentPackageError
                ? t(
                    `admin.agentRuntime.errors.${downloadMutation.error.reason}`
                  )
                : getErrorMessage(downloadMutation.error ?? mutation.error, t)}
            </StatusBanner>
          )}
          {!onContinue && settings.selection_required && (
            <StatusBanner variant="warning">
              {t("admin.aiHarness.selectionRequired")}
            </StatusBanner>
          )}
          {!onContinue &&
            !settings.selection_required &&
            settings.selected === null &&
            (settings.available.length > 0 || downloadable.length > 0) && (
              <StatusBanner>
                {t("admin.aiHarness.upgradeNotice", {
                  current: agentIdentity[settings.effective].name,
                })}
              </StatusBanner>
            )}
          {!checkingAvailability &&
            settings.available.length === 0 &&
            downloadable.length === 0 && (
              <StatusBanner variant="warning">
                {t("admin.aiHarness.noneAvailable")}
              </StatusBanner>
            )}
          {!query.isError && (
            <form
              aria-label={t("admin.aiHarness.title")}
              className="grid min-w-0 gap-4"
              onSubmit={(event) => {
                event.preventDefault()
                if (editingDisabled || !selected) return
                if (needsDownload) {
                  downloadMutation.reset()
                  downloadMutation.mutate({
                    harness: selected,
                    loginSessionBoundary: getLoginSessionBoundary(),
                  })
                  return
                }
                if (!canSave) return
                if (selected === settings.selected) return onContinue?.()
                mutation.mutate({
                  harness: selected,
                  loginSessionBoundary: getLoginSessionBoundary(),
                })
              }}
            >
              <FieldSet className="@container/agent-picker min-w-0">
                <FieldLegend
                  id="default-agent-choices"
                  variant="label"
                  required
                  className={
                    settings.selection_required && !onContinue
                      ? "text-destructive"
                      : undefined
                  }
                >
                  {t("admin.aiHarness.choose")}
                </FieldLegend>
                <RadioGroup
                  name="harness"
                  aria-labelledby="default-agent-choices"
                  aria-describedby={descriptionId}
                  required
                  value={choice ?? settings.selected}
                  disabled={editingDisabled}
                  aria-busy={checkingAvailability || undefined}
                  className="grid gap-3 @min-[28rem]/agent-picker:grid-cols-2 @min-[54rem]/agent-picker:grid-cols-5"
                  onValueChange={(value: unknown) => {
                    const parsed = aiHarnessKindSchema.safeParse(value)
                    if (parsed.success) {
                      setChoice(parsed.data)
                      mutation.reset()
                    }
                  }}
                >
                  {AI_HARNESS_KINDS.map((harness) => {
                    const id = `default-agent-${harness}`
                    const version = runtime?.components.runtimes[harness]
                    const unavailable =
                      !checkingAvailability &&
                      !settings.available.includes(harness) &&
                      !downloadable.includes(harness)
                    const downloadRequired = downloadable.includes(harness)
                    const current =
                      !settings.selection_required &&
                      settings.effective === harness
                    const descriptionId = `${id}-description`
                    const versionId = `${id}-version`
                    const currentId = `${id}-current`
                    return (
                      <RadioGroupOption
                        key={harness}
                        htmlFor={id}
                        className="relative min-w-0 flex-col items-start p-3 hover:border-input-hover has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/40 has-[[aria-checked=true]]:border-primary has-[[aria-checked=true]]:bg-accent/50 motion-reduce:transition-none @min-[42rem]/agent-picker:gap-3 @min-[42rem]/agent-picker:p-4"
                      >
                        <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-background @min-[42rem]/agent-picker:size-10">
                          <img
                            src={agentIdentity[harness].logo}
                            alt=""
                            width={24}
                            height={24}
                            className={cn(
                              "size-6 object-contain",
                              agentIdentity[harness].invertInDark &&
                                "dark:invert"
                            )}
                          />
                        </span>
                        <RadioGroupItem
                          id={id}
                          value={harness}
                          disabled={unavailable}
                          aria-labelledby={`${id}-name`}
                          aria-describedby={[
                            version && versionId,
                            descriptionId,
                            current && currentId,
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          className="absolute end-3 top-3 size-5 border-input-hover bg-transparent @min-[42rem]/agent-picker:end-4 @min-[42rem]/agent-picker:top-4 data-checked:border-primary"
                        >
                          <CheckIcon
                            aria-hidden="true"
                            className="size-3.5"
                            strokeWidth={3}
                          />
                        </RadioGroupItem>
                        <span className="grid min-w-0 gap-1.5">
                          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                            <span
                              id={`${id}-name`}
                              className="text-base leading-5 font-semibold"
                              translate="no"
                            >
                              {agentIdentity[harness].name}
                            </span>
                            {version && (
                              <span
                                id={versionId}
                                translate="no"
                                className="text-xs font-normal wrap-anywhere text-muted-foreground tabular-nums"
                              >
                                {version}
                              </span>
                            )}
                          </span>
                          <span
                            id={descriptionId}
                            className="leading-5 font-normal text-pretty text-muted-foreground"
                          >
                            {t(
                              unavailable
                                ? "admin.aiHarness.unavailable"
                                : aiHarnessCapabilities(harness).nativeAppServer
                                  ? "admin.aiHarness.fullFeatures"
                                  : harness === "claude"
                                    ? "admin.aiHarness.claudeTasks"
                                    : "admin.aiHarness.textTasks"
                            )}
                          </span>
                        </span>
                        {(current || downloadRequired) && (
                          <div className="mt-auto flex flex-wrap items-center gap-2">
                            {current && (
                              <Badge
                                id={currentId}
                                variant="secondary"
                                className="h-auto leading-4 whitespace-normal"
                              >
                                {t("admin.aiHarness.current")}
                              </Badge>
                            )}
                            {downloadRequired && (
                              <Badge
                                variant="outline"
                                className="gap-1 bg-background text-muted-foreground"
                              >
                                <DownloadIcon aria-hidden="true" />
                                {t("admin.aiHarness.notInstalled")}
                              </Badge>
                            )}
                          </div>
                        )}
                      </RadioGroupOption>
                    )
                  })}
                </RadioGroup>
              </FieldSet>
              {checkingAvailability && (
                <p role="status" className="text-sm text-muted-foreground">
                  {t("common.loading")}
                </p>
              )}
              {selected === "claude" && (
                <p role="status" className="text-sm text-pretty text-muted-foreground">
                  {t("admin.aiHarness.claudeModel")}
                </p>
              )}
              {needsDownload && (
                <p role="status" className="text-sm text-muted-foreground">
                  {t("admin.aiHarness.downloadNotice")}
                </p>
              )}
              {downloadMutation.isPending && selected && (
                <div
                  role="status"
                  className="grid gap-2 rounded-lg border border-border bg-muted/30 p-3"
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="text-sm font-medium text-pretty">
                      {progressHeading}
                    </p>
                    {progressValue !== null && (
                      <span className="shrink-0 text-sm font-medium text-muted-foreground tabular-nums">
                        {progressValue}%
                      </span>
                    )}
                  </div>
                  <Progress
                    value={progressValue}
                    aria-label={progressHeading}
                  />
                  {totalBytes !== null && (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
                      <span>
                        {formatFileSize(downloadedBytes, language)} /{" "}
                        {formatFileSize(totalBytes, language)}
                      </span>
                      {activeDownloadProgress?.phase === "downloading" &&
                        bytesPerSecond > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              {formatFileSize(bytesPerSecond, language)}/s
                            </span>
                          </>
                        )}
                    </div>
                  )}
                </div>
              )}
              <div className="flex min-w-0 justify-end">
                <Button
                  type="submit"
                  className={
                    onContinue
                      ? "h-auto min-h-11 whitespace-normal max-sm:w-full"
                      : undefined
                  }
                  disabled={
                    !selected || editingDisabled || (!needsDownload && !canSave)
                  }
                  aria-busy={busy || undefined}
                >
                  {busy ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    needsDownload && (
                      <DownloadIcon
                        aria-hidden="true"
                        data-icon="inline-start"
                      />
                    )
                  )}
                  {t(
                    downloadMutation.isPending
                      ? "initialize.preparing"
                      : mutation.isPending
                        ? "common.saving"
                        : needsDownload
                          ? "admin.aiHarness.download"
                          : onContinue
                            ? "initialize.configureModel"
                            : "admin.aiHarness.save"
                  )}
                </Button>
              </div>
            </form>
          )}
        </>
      )}
    </SettingsCard>
  )
}
