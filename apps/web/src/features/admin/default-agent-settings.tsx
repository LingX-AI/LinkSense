import {
  AI_HARNESS_KINDS,
  aiHarnessKindSchema,
  aiHarnessSettingsSchema,
  selectAiHarnessSchema,
  type AgentRuntimeVersion,
  type AiHarnessKind,
} from "@linksense/shared"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { CheckIcon } from "lucide-react"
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
import { bootstrapQueryKey } from "@/app/bootstrap-state"
import { ErrorState, LoadingState } from "@/components/feedback/page-state"
import { notify } from "@/components/feedback/notification"
import { StatusBanner } from "@/components/feedback/status-banner"
import { SettingsCard } from "@/components/settings/settings-card"
import { PageLayout } from "@/components/shell/page-layout"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { FieldLegend, FieldSet } from "@/components/ui/field"
import {
  RadioGroup,
  RadioGroupItem,
  RadioGroupOption,
} from "@/components/ui/radio-group"
import { Spinner } from "@/components/ui/spinner"
import { agentIdentity } from "@/lib/agent-identity"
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
  const query = useAiHarnessSettings()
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
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [choice, setChoice] = useState<AiHarnessKind | null>(null)
  const preparation = useRef<AbortController | null>(null)
  useEffect(() => () => preparation.current?.abort(), [])
  const mutation = useMutation({
    mutationFn: async ({
      harness,
      loginSessionBoundary,
    }: {
      harness: AiHarnessKind
      loginSessionBoundary: LoginSessionBoundary
    }) => {
      if (query.data?.downloadable?.includes(harness)) {
        const controller = new AbortController()
        preparation.current = controller
        try {
          await prepareAgentPackage(
            harness,
            loginSessionBoundary,
            controller.signal
          )
          controller.signal.throwIfAborted()
        } finally {
          preparation.current = null
        }
      }
      return apiRequest(settingsPath, {
        method: "PUT",
        body: selectAiHarnessSchema.parse({ harness }),
        schema: aiHarnessSettingsSchema,
        loginSessionBoundary,
      })
    },
    onSuccess: async (settings, { loginSessionBoundary }) => {
      if (!isLoginSessionCurrent(loginSessionBoundary)) return
      await Promise.all([
        queryClient.cancelQueries({ queryKey: settingsQueryKey, exact: true }),
        queryClient.cancelQueries({ queryKey: bootstrapQueryKey, exact: true }),
      ])
      if (!isLoginSessionCurrent(loginSessionBoundary)) return
      queryClient.setQueryData(settingsQueryKey, settings)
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
  const selected = choice ?? settings?.selected
  const downloadable = settings?.downloadable ?? []
  const needsDownload = selected && downloadable.includes(selected)
  const canSave =
    settings &&
    selected &&
    (onContinue || needsDownload || selected !== settings.selected) &&
    (settings.available.includes(selected) || needsDownload)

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
          {mutation.isError && (
            <StatusBanner variant="error">
              {mutation.error instanceof AgentPackageError
                ? t(`admin.agentRuntime.errors.${mutation.error.reason}`)
                : getErrorMessage(mutation.error, t)}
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
          {settings.available.length === 0 && downloadable.length === 0 && (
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
                if (!canSave || mutation.isPending || !selected) return
                if (selected === settings.selected && !needsDownload)
                  return onContinue?.()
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
                  disabled={mutation.isPending}
                  className="grid gap-3 @min-[28rem]/agent-picker:grid-cols-2 @min-[54rem]/agent-picker:grid-cols-4"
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
                      !settings.available.includes(harness) &&
                      !downloadable.includes(harness)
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
                            className="size-6 object-contain"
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
                          className="absolute end-3 top-3 size-5 border-input-hover bg-transparent data-checked:border-primary @min-[42rem]/agent-picker:end-4 @min-[42rem]/agent-picker:top-4"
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
                                : harness === "codex"
                                  ? "admin.aiHarness.fullFeatures"
                                  : harness === "claude"
                                    ? "admin.aiHarness.claudeTasks"
                                    : "admin.aiHarness.textTasks"
                            )}
                          </span>
                        </span>
                        {current && (
                          <Badge
                            id={currentId}
                            variant="secondary"
                            className="mt-auto h-auto leading-4 whitespace-normal"
                          >
                            {t("admin.aiHarness.current")}
                          </Badge>
                        )}
                      </RadioGroupOption>
                    )
                  })}
                </RadioGroup>
              </FieldSet>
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
              <div className="flex min-w-0 justify-end">
                <Button
                  type="submit"
                  className={
                    onContinue
                      ? "h-auto min-h-11 whitespace-normal max-sm:w-full"
                      : undefined
                  }
                  disabled={!canSave || mutation.isPending}
                  aria-busy={mutation.isPending || undefined}
                >
                  {mutation.isPending && <Spinner data-icon="inline-start" />}
                  {t(
                    mutation.isPending
                      ? needsDownload || onContinue
                        ? "initialize.preparing"
                        : "common.saving"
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
