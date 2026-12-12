import {
  AI_HARNESS_KINDS,
  aiHarnessKindSchema,
  aiHarnessSettingsSchema,
  selectAiHarnessSchema,
  type AiHarnessKind,
} from "@linksense/shared"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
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
import { SettingsSectionHeader } from "@/components/settings/settings-section-header"
import { Button } from "@/components/ui/button"
import { FieldLegend, FieldSet } from "@/components/ui/field"
import {
  RadioGroup,
  RadioGroupItem,
  RadioGroupOption,
} from "@/components/ui/radio-group"
import { Spinner } from "@/components/ui/spinner"

const settingsPath = "/admin/ai-harness-settings"
const settingsQueryKey = ["admin", "ai-harness-settings"] as const
const settingsTitleId = "default-agent-settings-title"
const settingsDescriptionId = "default-agent-settings-description"
const harnessNames: Record<AiHarnessKind, string> = {
  codex: "Codex",
  pi: "Pi",
  dsh: "DSH",
}

export function DefaultAgentSettings() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [choice, setChoice] = useState<AiHarnessKind | null>(null)
  const query = useQuery({
    queryKey: settingsQueryKey,
    queryFn: ({ signal }) =>
      apiRequest(settingsPath, { schema: aiHarnessSettingsSchema, signal }),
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
      queryClient.setQueryData(settingsQueryKey, settings)
      queryClient.setQueryData<BootstrapStatus>(bootstrapQueryKey, (current) =>
        current
          ? {
              ...current,
              ai_harness: settings.effective,
              default_ai_harness_selection_required: settings.selection_required,
            }
          : current
      )
      notify.success(t("admin.aiHarness.saved"), { id: "default-agent-saved" })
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
      setChoice(null)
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
  const canChoose = settings !== undefined
  const canSave =
    canChoose &&
    choice !== null &&
    choice !== settings.selected &&
    settings.available.includes(choice)

  return (
    <SettingsCard
      aria-labelledby={settingsTitleId}
      header={
        <SettingsSectionHeader
          id={settingsTitleId}
          title={t("admin.aiHarness.title")}
          descriptionId={settingsDescriptionId}
          description={t("admin.aiHarness.description")}
        />
      }
    >
      {query.isPending && <LoadingState />}
      {query.isError && (
        <ErrorState
          message={getErrorMessage(query.error, t)}
          onRetry={() => void query.refetch()}
        />
      )}
      {settings && (
        <>
          <dl className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
            <dt className="text-muted-foreground">
              {t("admin.aiHarness.current")}
            </dt>
            <dd className="font-medium" translate="no">
              {harnessNames[settings.effective]}
            </dd>
          </dl>
          {mutation.isError && (
            <StatusBanner variant="error">
              {getErrorMessage(mutation.error, t)}
            </StatusBanner>
          )}
          {settings.selection_required && (
            <StatusBanner variant="warning">
              {t("admin.aiHarness.selectionRequired")}
            </StatusBanner>
          )}
          {!settings.selection_required &&
            settings.selected === null &&
            settings.available.length > 0 && (
            <StatusBanner>
              {t("admin.aiHarness.upgradeNotice", {
                current: harnessNames[settings.effective],
              })}
            </StatusBanner>
            )}
          {settings.available.length === 0 && (
            <StatusBanner variant="warning">
              {t("admin.aiHarness.noneAvailable")}
            </StatusBanner>
          )}
          {canChoose && !query.isError && (
            <form
              aria-labelledby={settingsTitleId}
              className="grid min-w-0 gap-4"
              onSubmit={(event) => {
                event.preventDefault()
                if (canSave && !mutation.isPending)
                  mutation.mutate({
                    harness: choice,
                    loginSessionBoundary: getLoginSessionBoundary(),
                  })
              }}
            >
              <FieldSet className="min-w-0">
                <FieldLegend
                  id="default-agent-choices"
                  variant="label"
                  required
                  className={
                    settings.selection_required
                      ? "text-destructive"
                      : undefined
                  }
                >
                  {t("admin.aiHarness.choose")}
                </FieldLegend>
                <RadioGroup
                  name="harness"
                  aria-labelledby="default-agent-choices"
                  aria-describedby={settingsDescriptionId}
                  required
                  value={choice ?? settings.selected}
                  disabled={mutation.isPending}
                  className="grid"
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
                    const unavailable = !settings.available.includes(harness)
                    const current = settings.selected === harness
                    return (
                      <RadioGroupOption
                        key={harness}
                        htmlFor={id}
                        className="min-h-12 min-w-0 gap-3 motion-reduce:transition-none"
                      >
                        <RadioGroupItem
                          id={id}
                          value={harness}
                          disabled={unavailable}
                          aria-labelledby={`${id}-name`}
                          aria-describedby={`${id}-description`}
                        />
                        <span className="grid min-w-0 gap-1">
                          <span id={`${id}-name`} translate="no">
                            {harnessNames[harness]}
                          </span>
                          <span
                            id={`${id}-description`}
                            className="font-normal text-pretty text-muted-foreground"
                          >
                            {unavailable
                              ? t("admin.aiHarness.unavailable")
                              : current
                                ? t("admin.aiHarness.currentChoice")
                                : t(
                                  harness === "codex"
                                    ? "admin.aiHarness.fullFeatures"
                                    : "admin.aiHarness.textTasks"
                                )}
                          </span>
                        </span>
                      </RadioGroupOption>
                    )
                  })}
                </RadioGroup>
              </FieldSet>
              <div className="flex justify-end">
                <Button
                  type="submit"
                  disabled={!canSave || mutation.isPending}
                  aria-busy={mutation.isPending || undefined}
                >
                  {mutation.isPending && <Spinner data-icon="inline-start" />}
                  {t(
                    mutation.isPending
                      ? "common.saving"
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
