import {
  BotIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  ServerIcon,
  TerminalIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"

import {
  canChangeDesktopServer,
  changeDesktopServer,
  getDesktopInstanceName,
  getDesktopServerUrl,
  openDesktopExternal,
} from "@/adapters/desktop/desktop-adapter"
import { isLoginSessionCurrent } from "@/api/session"
import { useAuth } from "@/app/auth-state"
import { useSignOutConfirmation } from "@/components/auth/use-sign-out-confirmation"
import { ErrorState, LoadingState } from "@/components/feedback/page-state"
import { notify } from "@/components/feedback/notification"
import { SettingsCard } from "@/components/settings/settings-card"
import { SettingsSectionHeader } from "@/components/settings/settings-section-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { DesktopUpdateControl } from "@/features/desktop-update/desktop-update-control"

import { useDesktopModelPreference } from "./use-desktop-model-preference"
import { useLocalCodex } from "./use-local-codex"
import { useWorkbenchLogin } from "./workbench-session"

export default function DesktopSettings() {
  const { user } = useAuth()
  const login = useWorkbenchLogin()
  return user ? (
    <ConnectionSettings key={`${user.id}:${login}`} user={user} login={login} />
  ) : null
}

function ConnectionSettings({
  user,
  login,
}: {
  user: NonNullable<ReturnType<typeof useAuth>["user"]>
  login: ReturnType<typeof useWorkbenchLogin>
}) {
  const { t } = useTranslation()
  const { openSignOutConfirmation, signOutDialog } = useSignOutConfirmation()
  const serverUrl = getDesktopServerUrl()
  const server = serverUrl ? new URL(serverUrl).origin : null
  const instanceName = getDesktopInstanceName()
  const changeServerAvailable = canChangeDesktopServer()
  const preference = useDesktopModelPreference(user.id, login)
  const { status } = useLocalCodex(user.id, login, false)
  const runtime = status.data
  const models = preference.data?.models.filter((model) => model.enabled) ?? []
  const openModelSettings = async () => {
    if (!server || !isLoginSessionCurrent(login)) return
    try {
      await openDesktopExternal(new URL("/admin/models", server).href)
    } catch {
      if (isLoginSessionCurrent(login))
        notify.error(t("desktopWorkbench.openFailed"))
    }
  }

  return (
    <div className="settings-page" data-slot="desktop-workbench-settings-page">
      <header className="settings-page-header">
        <h1 className="text-pretty">{t("desktopWorkbench.settings.title")}</h1>
      </header>
      <div className="grid min-w-0 gap-8">
        <SettingsCard
          layout="split"
          aria-labelledby="desktop-connection-settings"
          icon={<ServerIcon />}
          header={
            <SettingsSectionHeader
              id="desktop-connection-settings"
              title={t("desktopWorkbench.settings.connection")}
            />
          }
        >
          <div className="grid min-w-0 gap-4">
            <dl className="grid gap-3 wrap-anywhere">
              <div>
                <dt className="text-xs text-muted-foreground">
                  {t("desktopWorkbench.settings.instance")}
                </dt>
                <dd>{instanceName ?? t("common.notAvailable")}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">
                  {t("desktopWorkbench.settings.account")}
                </dt>
                <dd className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="min-w-0">{user.email}</span>
                  <Badge variant="secondary">
                    <span
                      className="size-1.5 rounded-full bg-success"
                      aria-hidden="true"
                    />
                    {t("desktopWorkbench.settings.signedIn")}
                  </Badge>
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">
                  {t("desktopWorkbench.settings.server")}
                </dt>
                <dd>{server ?? t("common.notAvailable")}</dd>
              </div>
            </dl>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-haspopup="dialog"
                onClick={() => openSignOutConfirmation()}
              >
                {t("common.signOut")}
              </Button>
              {changeServerAvailable && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-haspopup="dialog"
                  onClick={() => openSignOutConfirmation(changeDesktopServer)}
                >
                  {t("desktopWorkbench.settings.changeServer")}
                </Button>
              )}
            </div>
          </div>
        </SettingsCard>

        <SettingsCard
          layout="split"
          aria-labelledby="desktop-model-settings"
          icon={<BotIcon />}
          header={
            <SettingsSectionHeader
              id="desktop-model-settings"
              title={t("desktopWorkbench.settings.models")}
              description={t("desktopWorkbench.settings.modelsDescription")}
            />
          }
        >
          <div className="grid gap-3">
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={preference.isFetching}
                aria-busy={preference.isFetching || undefined}
                onClick={() => void preference.refetch()}
              >
                {preference.isFetching ? (
                  <Spinner
                    data-icon="inline-start"
                    className="motion-reduce:animate-none"
                  />
                ) : (
                  <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                )}
                {t("desktopWorkbench.settings.refreshModels")}
              </Button>
              {server && user.role === "admin" && user.status === "active" && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void openModelSettings()}
                >
                  {t("settings.modelSettings")}
                  <ExternalLinkIcon data-icon="inline-end" aria-hidden="true" />
                </Button>
              )}
            </div>
            {preference.isPending || preference.isFetching ? (
              <LoadingState />
            ) : preference.isError ? (
              <ErrorState message={t("desktopWorkbench.modelsFailed")} />
            ) : !preference.data.configured || models.length === 0 ? (
              <p role="status" className="text-sm text-muted-foreground">
                {t("desktopWorkbench.settings.noModels")}
              </p>
            ) : (
              <ul
                aria-label={t("desktopWorkbench.settings.models")}
                className="divide-y divide-divider border-t border-divider"
              >
                {models.map((model) => {
                  const selected = model.id === preference.data.selected_model
                  const effort =
                    selected && preference.data.selected_reasoning_effort
                  return (
                    <li
                      key={model.id}
                      className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2.5"
                    >
                      <div className="min-w-0 flex-1 basis-32 wrap-anywhere">
                        <span className="font-medium">
                          {model.display_name}
                        </span>
                        {effort && (
                          <dl className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                            <dt>{t("conversation.reasoningEffort")}</dt>
                            <dd>{t(`reasoningEffort.${effort}`)}</dd>
                          </dl>
                        )}
                      </div>
                      {selected && (
                        <Badge variant="secondary">
                          {t("desktopWorkbench.settings.accountModel")}
                        </Badge>
                      )}
                      {model.id === preference.data.default_model && (
                        <Badge variant="outline">
                          {t("desktopWorkbench.settings.defaultModel")}
                        </Badge>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </SettingsCard>

        <SettingsCard
          layout="split"
          aria-labelledby="desktop-codex-settings"
          icon={<TerminalIcon />}
          header={
            <SettingsSectionHeader
              id="desktop-codex-settings"
              title={t("desktopWorkbench.settings.codex")}
            />
          }
        >
          {status.isPending ? (
            <LoadingState />
          ) : runtime?.state === "ready" ? (
            <dl className="grid gap-3 wrap-anywhere">
              <div>
                <dt className="text-xs text-muted-foreground">
                  {t("desktopWorkbench.settings.version")}
                </dt>
                <dd>{runtime.version}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">
                  {t("desktopWorkbench.settings.path")}
                </dt>
                <dd className="font-mono text-xs">
                  {runtime.path ?? t("common.notAvailable")}
                </dd>
              </div>
            </dl>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {t(
                `desktopWorkbench.codexTitle.${runtime?.state ?? "unavailable"}`
              )}
            </p>
          )}
        </SettingsCard>

        <SettingsCard
          layout="split"
          aria-labelledby="desktop-update-heading"
          icon={<RefreshCwIcon />}
          header={
            <SettingsSectionHeader
              id="desktop-update-heading"
              title={t("desktopUpdate.title")}
            />
          }
        >
          <DesktopUpdateControl />
        </SettingsCard>
      </div>
      {signOutDialog}
    </div>
  )
}
