import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  BotIcon,
  ExternalLinkIcon,
  MonitorIcon,
  RefreshCwIcon,
  SearchIcon,
  ServerIcon,
  SunMoonIcon,
  TerminalIcon,
} from "lucide-react"
import { useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import type { ReasoningEffort } from "@linksense/shared"

import {
  canChangeDesktopServer,
  getDesktopInstanceName,
  getDesktopServerUrl,
  openDesktopExternal,
} from "@/adapters/desktop/desktop-adapter"
import { apiRequest } from "@/api/client"
import { modelPreferenceSchema } from "@/api/contracts"
import { isLoginSessionCurrent } from "@/api/session"
import { useAuth } from "@/app/auth-state"
import { useBootstrap } from "@/app/bootstrap-state"
import { normalizeThemePreference, themePreferences } from "@/app/theme"
import { useTheme } from "@/app/theme-state"
import { useSignOutConfirmation } from "@/components/auth/use-sign-out-confirmation"
import { LoadingState } from "@/components/feedback/page-state"
import { notify } from "@/components/feedback/notification"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { ConversationModelSelector } from "@/features/conversations/conversation-model-selector"
import { DesktopRemoteControl } from "@/features/desktop-remote/desktop-remote-control"
import { DesktopUpdateControl } from "@/features/desktop-update/desktop-update-control"
import { cn } from "@/lib/utils"

import { DesktopChangeServerButton } from "./desktop-change-server-button"
import {
  desktopModelPreferenceKey,
  useDesktopModelPreference,
} from "./use-desktop-model-preference"
import { useLocalCodexStatus } from "./use-local-codex"
import { forWorkbenchLogin, useWorkbenchLogin } from "./workbench-session"

const sections = {
  connection: {
    icon: ServerIcon,
    label: "desktopWorkbench.settings.connection",
    keywords: [
      "desktopWorkbench.settings.account",
      "desktopWorkbench.settings.instance",
      "desktopWorkbench.settings.server",
      "desktopWorkbench.settings.changeServer",
      "common.signOut",
    ],
  },
  models: {
    icon: BotIcon,
    label: "desktopWorkbench.settings.models",
    keywords: [
      "desktopWorkbench.settings.defaultTaskModel",
      "conversation.reasoningEffort",
      "desktopWorkbench.settings.refreshModels",
    ],
  },
  remote: {
    icon: MonitorIcon,
    label: "desktopRemote.title",
    keywords: ["desktopRemote.enable", "desktopRemote.phoneInstructions"],
  },
  codex: {
    icon: TerminalIcon,
    label: "desktopWorkbench.settings.codex",
    keywords: [
      "desktopWorkbench.settings.version",
      "desktopWorkbench.chooseCodex",
      "desktopWorkbench.settings.path",
    ],
  },
  appearance: {
    icon: SunMoonIcon,
    label: "settings.appearance",
    keywords: ["settings.theme", "settings.themeDark", "settings.themeLight"],
  },
  updates: {
    icon: RefreshCwIcon,
    label: "desktopUpdate.title",
    keywords: ["desktopUpdate.check", "desktopUpdate.channel"],
  },
} as const

type Section = keyof typeof sections
type Session = {
  user: NonNullable<ReturnType<typeof useAuth>["user"]>
  login: ReturnType<typeof useWorkbenchLogin>
}

const sectionIds = Object.keys(sections) as Section[]

export default function DesktopSettings({
  navigationKey,
  requested,
  onClose,
}: {
  navigationKey: number
  requested: Section
  onClose: () => void
}) {
  const { user } = useAuth()
  const login = useWorkbenchLogin()
  return user ? (
    <SettingsDialog
      key={`${user.id}:${login}`}
      user={user}
      login={login}
      navigationKey={navigationKey}
      requested={requested}
      onClose={onClose}
    />
  ) : null
}

function SettingsDialog({
  user,
  login,
  navigationKey,
  requested,
  onClose,
}: Session & {
  navigationKey: number
  requested: Section
  onClose: () => void
}) {
  const { t } = useTranslation()
  const search = useRef<HTMLInputElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const [navigation, setNavigation] = useState({
    key: navigationKey,
    section: requested,
    filter: "",
  })
  if (navigation.key !== navigationKey) {
    setNavigation({ key: navigationKey, section: requested, filter: "" })
  }
  const filter = navigation.filter.trim().toLocaleLowerCase()
  const matching = sectionIds.filter((id) => {
    const { label, keywords } = sections[id]
    return (
      !filter ||
      [label, ...keywords].some((key) =>
        t(key).toLocaleLowerCase().includes(filter)
      )
    )
  })
  const section = matching.includes(navigation.section)
    ? navigation.section
    : matching[0]
  const selectSection = (id: Section) =>
    setNavigation({
      key: navigationKey,
      section: id,
      filter: navigation.filter,
    })

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        initialFocus={requested === "connection" ? search : heading}
        closeLabel={t("common.close")}
        className="top-[calc(50%+var(--mygo-titlebar-height,0px)/2)] flex h-136 max-h-[calc(100dvh-var(--mygo-titlebar-height,0px)-2rem)] flex-col gap-0 overflow-hidden bg-(--app-canvas) p-0 sm:max-w-[min(52rem,calc(100%-2rem))] [&>button[data-slot=dialog-close]]:size-8"
        onKeyDown={(event) => {
          if (
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            event.altKey ||
            event.shiftKey ||
            !(event.metaKey || event.ctrlKey) ||
            event.key.toLowerCase() !== "k"
          )
            return
          if (
            !(event.target instanceof Node) ||
            !event.currentTarget.contains(event.target)
          )
            return
          event.preventDefault()
          search.current?.focus()
        }}
      >
        <div
          data-slot="desktop-workbench-settings-page"
          className="flex min-h-0 flex-1 flex-col"
        >
          <header className="flex min-h-14 shrink-0 items-center border-b border-divider px-5 pe-14">
            <DialogTitle
              render={<h1 />}
              className="text-lg font-medium wrap-anywhere"
            >
              {t("desktopWorkbench.settings.title")}
            </DialogTitle>
          </header>
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] sm:grid-cols-[12rem_minmax(0,1fr)] sm:grid-rows-[minmax(0,1fr)]">
            <nav
              aria-label={t("settings.navigation")}
              className="flex min-h-0 min-w-0 flex-col gap-3 border-b border-divider bg-(--app-workbench-sidebar) p-3 sm:border-e sm:border-b-0"
            >
              <InputGroup>
                <InputGroupAddon>
                  <SearchIcon aria-hidden="true" />
                </InputGroupAddon>
                <InputGroupInput
                  ref={search}
                  type="search"
                  maxLength={128}
                  aria-label={t("settings.search")}
                  placeholder={t("settings.search")}
                  aria-keyshortcuts="Meta+K Control+K"
                  value={navigation.filter}
                  onChange={(event) =>
                    setNavigation({
                      ...navigation,
                      filter: event.currentTarget.value,
                    })
                  }
                  onKeyDown={(event) => {
                    if (
                      event.key !== "Enter" ||
                      event.nativeEvent.isComposing ||
                      !section
                    )
                      return
                    event.preventDefault()
                    heading.current?.focus({ preventScroll: true })
                  }}
                />
              </InputGroup>
              <div className="flex min-h-0 min-w-0 flex-wrap content-start gap-1 overflow-y-auto p-0.5 sm:flex-col sm:flex-nowrap">
                {matching.map((id) => {
                  const { icon: Icon, label } = sections[id]
                  return (
                    <Button
                      key={id}
                      type="button"
                      variant="ghost"
                      aria-current={section === id ? "true" : undefined}
                      data-settings-section={id}
                      className={cn(
                        "h-auto min-h-9 max-w-full justify-start gap-2 px-2.5 py-1.5 text-start text-sm font-normal wrap-anywhere whitespace-normal motion-reduce:transition-none sm:w-full",
                        section === id &&
                          "bg-(--app-workbench-selected) text-foreground forced-colors:border-[Highlight]"
                      )}
                      onClick={() => selectSection(id)}
                    >
                      <Icon
                        aria-hidden="true"
                        className="text-muted-foreground"
                      />
                      {t(label)}
                    </Button>
                  )
                })}
              </div>
            </nav>
            <div
              key={section ?? "empty"}
              data-slot="desktop-settings-content"
              className="min-h-0 min-w-0 overflow-y-auto overscroll-contain p-4 sm:p-5"
            >
              {section ? (
                <section
                  aria-labelledby={
                    section === "updates"
                      ? "desktop-update-heading"
                      : "desktop-settings-section-heading"
                  }
                  className="grid min-w-0 gap-4"
                >
                  <h2
                    ref={heading}
                    tabIndex={-1}
                    id={
                      section === "updates"
                        ? "desktop-update-heading"
                        : "desktop-settings-section-heading"
                    }
                    className="text-lg font-medium outline-offset-4 focus-visible:outline-ring"
                  >
                    {t(sections[section].label)}
                  </h2>
                  {section === "connection" && (
                    <ConnectionSettings user={user} />
                  )}
                  {section === "models" && (
                    <ModelSettings user={user} login={login} />
                  )}
                  {section === "remote" && (
                    <div className="grid justify-items-start gap-4 rounded-xl border border-divider bg-card p-4">
                      <p className="text-pretty text-muted-foreground">
                        {t("desktopRemote.desktopSetup")}
                      </p>
                      <DesktopRemoteControl login={login} />
                    </div>
                  )}
                  {section === "codex" && (
                    <CodexSettings user={user} login={login} />
                  )}
                  {section === "appearance" && <AppearanceSettings />}
                  {section === "updates" && (
                    <div className="rounded-xl border border-divider bg-card p-4">
                      <DesktopUpdateControl />
                    </div>
                  )}
                </section>
              ) : (
                <p className="py-2 text-muted-foreground" role="status">
                  {t("settings.noResults")}
                </p>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function SettingsRows({ children }: { children: ReactNode }) {
  return (
    <dl className="min-w-0 divide-y divide-divider rounded-xl border border-divider bg-card px-4">
      {children}
    </dl>
  )
}

function SettingsRow({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <div className="flex min-h-14 min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
      <dt className="min-w-0 font-medium wrap-anywhere">{label}</dt>
      <dd className="flex max-w-full min-w-0 flex-wrap items-center gap-2 wrap-anywhere text-muted-foreground [&>button]:h-auto [&>button]:min-h-7 [&>button]:max-w-full [&>button]:py-1 [&>button]:whitespace-normal">
        {children}
      </dd>
    </div>
  )
}

function ConnectionSettings({ user }: Pick<Session, "user">) {
  const { t } = useTranslation()
  const { openSignOutConfirmation, signOutDialog } = useSignOutConfirmation()
  const server = getDesktopServerUrl()
  return (
    <>
      <SettingsRows>
        <SettingsRow label={t("desktopWorkbench.settings.account")}>
          <span className="min-w-0 select-text">{user.email}</span>
          <Badge variant="secondary">
            {t("desktopWorkbench.settings.signedIn")}
          </Badge>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-haspopup="dialog"
            onClick={() => openSignOutConfirmation()}
          >
            {t("common.signOut")}
          </Button>
        </SettingsRow>
        <SettingsRow label={t("desktopWorkbench.settings.instance")}>
          {getDesktopInstanceName() ?? t("common.notAvailable")}
        </SettingsRow>
        <SettingsRow label={t("desktopWorkbench.settings.server")}>
          <bdi className="min-w-0 select-text" dir="ltr">
            {server ? new URL(server).origin : t("common.notAvailable")}
          </bdi>
          {canChangeDesktopServer() && <DesktopChangeServerButton compact />}
        </SettingsRow>
      </SettingsRows>
      {signOutDialog}
    </>
  )
}

function ModelSettings({ user, login }: Session) {
  const { t } = useTranslation()
  const { bootstrap } = useBootstrap()
  const cache = useQueryClient()
  const server = getDesktopServerUrl()
  const preference = useDesktopModelPreference(user.id, login)
  const models = preference.data?.models.filter((model) => model.enabled) ?? []
  const saving = useRef(false)
  const save = useMutation({
    mutationFn: ({
      model,
      effort,
    }: {
      model: string
      effort: ReasoningEffort
    }) =>
      forWorkbenchLogin(login, () =>
        apiRequest("/me/model-preference", {
          method: "PUT",
          body: { selected_model: model, selected_reasoning_effort: effort },
          schema: modelPreferenceSchema,
          loginSessionBoundary: login,
        })
      ),
    onSuccess: async (data) => {
      if (!isLoginSessionCurrent(login)) return
      cache.setQueryData(desktopModelPreferenceKey(user.id, login), data)
      await cache.invalidateQueries({
        queryKey: ["me", "model-preference", "new"],
        exact: true,
      })
    },
  })
  async function chooseDefault(model: string, effort: ReasoningEffort) {
    if (
      saving.current ||
      preference.isFetching ||
      !isLoginSessionCurrent(login)
    )
      return
    saving.current = true
    try {
      await save.mutateAsync({ model, effort })
    } catch {
      if (isLoginSessionCurrent(login))
        notify.error(t("desktopWorkbench.settings.modelSaveFailed"))
    } finally {
      saving.current = false
    }
  }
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
    <>
      <p className="text-pretty text-muted-foreground">
        {t("desktopWorkbench.settings.modelsDescription")}
      </p>
      <div className="flex min-w-0 flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={preference.isFetching || save.isPending}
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
      {preference.isFetching || preference.isPending ? (
        <LoadingState />
      ) : preference.isError ? (
        <p role="alert" className="text-destructive-text">
          {t("desktopWorkbench.modelsFailed")}
        </p>
      ) : !preference.data?.configured || models.length === 0 ? (
        <p role="status" className="text-muted-foreground">
          {t("desktopWorkbench.settings.noModels")}
        </p>
      ) : (
        <>
          {bootstrap?.desktop_cloud_tasks === true &&
            models.some(
              (model) => model.id === preference.data.selected_model
            ) &&
            preference.data.selected_reasoning_effort && (
              <SettingsRows>
                <SettingsRow
                  label={t("desktopWorkbench.settings.defaultTaskModel")}
                >
                  <ConversationModelSelector
                    preference={{ ...preference.data, models }}
                    pending={save.isPending || preference.isFetching}
                    onChange={(model, effort) =>
                      void chooseDefault(model, effort)
                    }
                  />
                </SettingsRow>
              </SettingsRows>
            )}
          <ul
            aria-label={t("desktopWorkbench.settings.models")}
            className="min-w-0 divide-y divide-divider rounded-xl border border-divider bg-card px-4"
          >
            {models.map((model) => {
              const selected = model.id === preference.data.selected_model
              const effort =
                selected && preference.data.selected_reasoning_effort
              return (
                <li
                  key={model.id}
                  className="flex min-h-12 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-2.5"
                >
                  <div className="min-w-0 flex-1 basis-32 wrap-anywhere">
                    <span className="font-medium">{model.display_name}</span>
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
        </>
      )}
    </>
  )
}

function CodexSettings({ user, login }: Session) {
  const { t } = useTranslation()
  const { status, checking, reviseStatus } = useLocalCodexStatus(
    user.id,
    login,
    false
  )
  const runtime = status.data
  const busy = checking || status.isFetching
  return (
    <>
      {runtime?.state === "ready" ? (
        <SettingsRows>
          <SettingsRow label={t("desktopWorkbench.settings.version")}>
            <span className="tabular-nums">{runtime.version}</span>
          </SettingsRow>
          <SettingsRow label={t("desktopWorkbench.settings.path")}>
            <span className="min-w-0 font-mono text-xs select-text">
              {runtime.path ?? t("common.notAvailable")}
            </span>
          </SettingsRow>
        </SettingsRows>
      ) : status.isPending ? (
        <LoadingState />
      ) : (
        <p role="status" className="text-muted-foreground">
          {t(`desktopWorkbench.codexTitle.${runtime?.state ?? "unavailable"}`)}
        </p>
      )}
      <div className="flex min-w-0 flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={() => void reviseStatus(false)}
        >
          {busy && (
            <Spinner
              data-icon="inline-start"
              className="motion-reduce:animate-none"
            />
          )}
          {t("desktopWorkbench.recheckCodex")}
        </Button>
        {(runtime?.state === "missing" || runtime?.state === "outdated") && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void reviseStatus(true)}
          >
            {t("desktopWorkbench.chooseCodex")}
          </Button>
        )}
      </div>
    </>
  )
}

function AppearanceSettings() {
  const { t } = useTranslation()
  const { theme, setTheme } = useTheme()
  const themes = {
    system: t("settings.themeSystem"),
    light: t("settings.themeLight"),
    dark: t("settings.themeDark"),
  }
  return (
    <SettingsRows>
      <SettingsRow label={t("settings.theme")}>
        <Select
          value={theme}
          onValueChange={(value) => {
            const preference = normalizeThemePreference(value)
            if (preference) setTheme(preference)
          }}
        >
          <SelectTrigger aria-label={t("settings.theme")}>
            <SelectValue>{themes[theme]}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {themePreferences.map((option) => (
                <SelectItem key={option} value={option}>
                  {themes[option]}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </SettingsRow>
    </SettingsRows>
  )
}
