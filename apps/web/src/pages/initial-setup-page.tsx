import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { ArrowLeftIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { AiHarnessKind } from "@linksense/shared"

import { ApiError, apiRequest } from "@/api/client"
import {
  initialSetupResultSchema,
  modelProviderSettingsSchema,
  type BootstrapStatus,
} from "@/api/contracts"
import { getErrorMessage } from "@/api/error-message"
import {
  getLoginSessionBoundary,
  isLoginSessionCurrent,
  type LoginSessionBoundary,
} from "@/api/session"
import { useAuth } from "@/app/auth-state"
import { bootstrapQueryKey, useBootstrap } from "@/app/bootstrap-state"
import { useProductName } from "@/app/product-branding"
import { useSignOutConfirmation } from "@/components/auth/use-sign-out-confirmation"
import { PoweredByLinkSense } from "@/components/brand/powered-by-linksense"
import { ProductLogo } from "@/components/brand/product-logo"
import { notify } from "@/components/feedback/notification"
import { ErrorState, LoadingState } from "@/components/feedback/page-state"
import { StatusBanner } from "@/components/feedback/status-banner"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import {
  aiHarnessSettingsQueryKey,
  useAgentRuntimeStatus,
  useAiHarnessSettings,
} from "@/features/admin/agent-runtime"
import { DefaultAgentSettings } from "@/features/admin/default-agent-settings"
import { ModelProviderSettingsForm } from "@/features/admin/model-provider-settings-form"
import { TelemetrySettings } from "@/features/admin/telemetry"
import { modelSettingsQueryKey } from "@/features/admin/use-model-settings"
import { LanguageSwitcher } from "@/features/onboarding/language-switcher"

export function InitialSetupPage() {
  const { t } = useTranslation()
  const productName = useProductName()
  const { user } = useAuth()
  const { bootstrap } = useBootstrap()
  const { openSignOutConfirmation, signOutDialog } = useSignOutConfirmation()
  return (
    <div className="flex h-dvh min-w-0 flex-col overflow-y-auto bg-background pt-[var(--app-safe-area-top)] pr-[var(--app-safe-area-right)] pb-[var(--app-safe-area-bottom)] pl-[var(--app-safe-area-left)]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 sm:px-8">
        <ProductLogo productName={productName} className="h-6 max-w-36" />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <LanguageSwitcher />
          <Button variant="ghost" onClick={() => openSignOutConfirmation()}>
            {t("common.signOut")}
          </Button>
        </div>
      </header>
      <main className="@container/shell-content mx-auto w-full max-w-4xl min-w-0 flex-1 px-4 py-6 sm:px-8 sm:py-10">
        {user?.role === "admin" && user.status === "active" ? (
          <div key={user.id} className="grid min-w-0 gap-6">
            {bootstrap?.telemetry_available === true && (
              <TelemetrySettings setup />
            )}
            <SetupSteps />
          </div>
        ) : (
          <StatusBanner>{t("initialize.waiting")}</StatusBanner>
        )}
      </main>
      <PoweredByLinkSense placement="page" />
      {signOutDialog}
    </div>
  )
}

function SetupSteps() {
  const { t } = useTranslation()
  const agent = useAiHarnessSettings()
  const [changingAgent, setChangingAgent] = useState(false)
  const selected = agent.data?.selected
  const configuringModel =
    selected && agent.data?.available.includes(selected) && !changingAgent
  const runtime = useAgentRuntimeStatus(!configuringModel)
  const heading = useRef<HTMLHeadingElement>(null)
  const step = configuringModel ? 3 : 2
  useEffect(() => {
    heading.current?.focus()
  }, [step])
  if (agent.isPending) return <LoadingState />
  if (agent.isError)
    return (
      <ErrorState
        message={getErrorMessage(agent.error, t)}
        onRetry={() => void agent.refetch()}
      />
    )
  return (
    <div className="grid min-w-0 gap-6">
      <header className="grid gap-2">
        <span className="text-sm font-medium text-muted-foreground">
          {t("initialize.step", { step })}
        </span>
        <h1
          ref={heading}
          tabIndex={-1}
          className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl"
        >
          {t(
            configuringModel ? "initialize.modelTitle" : "initialize.agentTitle"
          )}
        </h1>
        <p
          id="setup-description"
          className="text-sm leading-relaxed text-pretty text-muted-foreground"
        >
          {t(
            configuringModel
              ? "initialize.modelDescription"
              : "initialize.agentDescription"
          )}
        </p>
      </header>
      {configuringModel ? (
        <ModelSetup harness={selected} onBack={() => setChangingAgent(true)} />
      ) : (
        <DefaultAgentSettings
          query={agent}
          runtime={runtime.data?.current}
          descriptionId="setup-description"
          onContinue={() => setChangingAgent(false)}
        />
      )}
    </div>
  )
}

function ModelSetup({
  harness,
  onBack,
}: {
  harness: AiHarnessKind
  onBack: () => void
}) {
  const { t } = useTranslation()
  const [channelId, setChannelId] = useState("")
  const saved = useQuery({
    queryKey: modelSettingsQueryKey,
    queryFn: ({ signal }) =>
      apiRequest("/admin/model-provider-settings", {
        schema: modelProviderSettingsSchema,
        signal,
      }),
  })
  const queryClient = useQueryClient()
  const savingModel = useIsMutating({ mutationKey: modelSettingsQueryKey }) > 0
  const complete = useMutation({
    mutationFn: ({
      revision,
      boundary,
    }: {
      revision: number
      boundary: LoginSessionBoundary
    }) =>
      apiRequest("/admin/initial-setup/complete", {
        method: "POST",
        body: { harness, expected_revision: revision },
        schema: initialSetupResultSchema,
        loginSessionBoundary: boundary,
      }),
    onSuccess: async (_, { boundary }) => {
      if (!isLoginSessionCurrent(boundary)) return
      await queryClient.cancelQueries({
        queryKey: bootstrapQueryKey,
        exact: true,
      })
      if (!isLoginSessionCurrent(boundary)) return
      queryClient.setQueryData<BootstrapStatus>(
        bootstrapQueryKey,
        (current) =>
          current && {
            ...current,
            initial_setup_required: false,
            default_ai_harness_selection_required: false,
            ai_harness: harness,
          }
      )
      notify.success(t("initialize.ready"))
      await queryClient.invalidateQueries({
        queryKey: bootstrapQueryKey,
        exact: true,
      })
    },
    onError: async (error, { boundary }) => {
      if (
        !isLoginSessionCurrent(boundary) ||
        !(error instanceof ApiError) ||
        error.status !== 409
      )
        return
      await Promise.all(
        [
          bootstrapQueryKey,
          aiHarnessSettingsQueryKey,
          modelSettingsQueryKey,
        ].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey, exact: true })
        )
      )
    },
  })
  const settings = saved.data
  const hasDefault = settings?.providers.some(
    (provider) =>
      provider.api_key_configured &&
      provider.models.some(
        (model) =>
          model.kind === "chat" &&
          model.enabled &&
          model.id === settings.default_model
      )
  )
  const busy = savingModel || complete.isPending
  return (
    <div className="grid min-w-0 gap-5">
      {saved.isPending && <LoadingState />}
      {saved.isError && (
        <ErrorState
          message={getErrorMessage(saved.error, t)}
          onRetry={() => void saved.refetch()}
        />
      )}
      {settings && !saved.isError && (
        <>
          {harness === "claude" && (
            <StatusBanner>{t("admin.aiHarness.claudeModel")}</StatusBanner>
          )}
          {settings.management_enabled === false && (
            <StatusBanner variant={hasDefault ? "info" : "warning"}>
              {t(
                hasDefault
                  ? "admin.modelProvider.readOnlyNotice"
                  : "initialize.locked"
              )}
            </StatusBanner>
          )}
          <div inert={complete.isPending} className="min-w-0">
            <ModelProviderSettingsForm
              key={settings.revision}
              defaultModelOnly
              settings={settings}
              selectedChannelId={channelId}
              onSelectedChannelChange={setChannelId}
            />
          </div>
        </>
      )}
      {complete.isError &&
        complete.variables.revision === settings?.revision &&
        isLoginSessionCurrent(complete.variables.boundary) && (
          <StatusBanner variant="error">
            {getErrorMessage(complete.error, t)}
          </StatusBanner>
        )}
      <div className="flex flex-col-reverse justify-between gap-3 sm:flex-row">
        <Button
          type="button"
          variant="outline"
          className="h-auto min-h-11 whitespace-normal"
          disabled={busy}
          onClick={onBack}
        >
          <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
          {t("initialize.changeAgent")}
        </Button>
        <Button
          type="button"
          className="h-auto min-h-11 whitespace-normal"
          aria-busy={complete.isPending || undefined}
          disabled={busy || !hasDefault || saved.isError || saved.isFetching}
          onClick={() => {
            if (!settings || !hasDefault || busy) return
            complete.mutate({
              revision: settings.revision,
              boundary: getLoginSessionBoundary(),
            })
          }}
        >
          {complete.isPending && <Spinner data-icon="inline-start" />}
          {t(complete.isPending ? "initialize.testing" : "initialize.finish")}
        </Button>
      </div>
    </div>
  )
}
