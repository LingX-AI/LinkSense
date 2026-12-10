import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  BotIcon,
  ExternalLinkIcon,
  MonitorIcon,
  RefreshCwIcon,
  SearchIcon,
  ServerIcon,
  SettingsIcon,
  SunMoonIcon,
  TerminalIcon,
} from "lucide-react"
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import type { ReasoningEffort } from "@linksense/shared"

import {
  canChangeDesktopServer,
  getDesktopInstanceName,
  getDesktopServerUrl,
  isMacDesktopHost,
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
import {
  Combobox,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { InputGroupAddon } from "@/components/ui/input-group"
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
import type { ComposerSendShortcut } from "@/lib/composer-send-shortcut"
import { cn } from "@/lib/utils"

import { DesktopChangeServerButton } from "./desktop-change-server-button"
import {
  desktopModelPreferenceKey,
  useDesktopModelPreference,
} from "./use-desktop-model-preference"
import { useLocalCodexStatus } from "./use-local-codex"
import {
  forWorkbenchLogin,
  useDesktopTaskSession,
  useWorkbenchLogin,
} from "./workbench-session"

const sections = {
  general: {
    icon: SettingsIcon,
    label: "settings.general",
    keywords: ["desktopWorkbench.settings.sendShortcut"],
  },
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

const searchTargets: Partial<Record<string, string>> = {
  "common.signOut": "desktopWorkbench.settings.account",
  "desktopWorkbench.settings.changeServer": "desktopWorkbench.settings.server",
  "conversation.reasoningEffort": "desktopWorkbench.settings.defaultTaskModel",
  "desktopRemote.enable": "desktopRemote.title",
  "desktopRemote.phoneInstructions": "desktopRemote.title",
  "settings.themeDark": "settings.theme",
  "settings.themeLight": "settings.theme",
}

type SettingsResult = {
  section: Section
  key: string
  label: string
  category: string
}

type SettingsNavigation = {
  key: number
  section: Section
  filter: string
  result: SettingsResult | null
}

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
  const content = useRef<HTMLDivElement>(null)
  const [navigation, setNavigation] = useState<SettingsNavigation>({
    key: navigationKey,
    section: requested,
    filter: "",
    result: null,
  })
  if (navigation.key !== navigationKey) {
    setNavigation({
      key: navigationKey,
      section: requested,
      filter: "",
      result: null,
    })
  }
  const { section, result } = navigation
  const headingId =
    section === "updates"
      ? "desktop-update-heading"
      : "desktop-settings-section-heading"
  const query = navigation.filter.trim().toLocaleLowerCase()
  const clearSearch = () => {
    setNavigation((current) =>
      current.filter ? { ...current, filter: "" } : current
    )
  }
  const results = query
    ? sectionIds.flatMap((id) => {
        const { label, keywords } = sections[id]
        return [label, ...keywords].flatMap((key): SettingsResult[] => {
          if (
            key === "desktopWorkbench.settings.changeServer" &&
            !canChangeDesktopServer()
          )
            return []
          const text = t(key)
          return text.toLocaleLowerCase().includes(query)
            ? [{ section: id, key, label: text, category: t(label) }]
            : []
        })
      })
    : []
  useLayoutEffect(() => {
    if (!result) return
    const setting = content.current?.querySelector<HTMLElement>(
      `[data-setting="${searchTargets[result.key] ?? result.key}"]`
    )
    const target = setting?.matches("button:enabled")
      ? setting
      : (setting?.querySelector<HTMLElement>("button:enabled") ??
        (setting?.hasAttribute("tabindex") ? setting : heading.current))
    target?.focus()
  }, [result])

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        initialFocus={requested === "updates" ? heading : search}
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
          className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] sm:grid-cols-[minmax(12rem,27%)_minmax(0,1fr)] sm:grid-rows-[minmax(0,1fr)]"
        >
          <DialogTitle render={<h1 />} className="sr-only">
            {t("desktopWorkbench.settings.title")}
          </DialogTitle>
          <nav
            aria-label={t("settings.navigation")}
            className="flex min-h-0 min-w-0 flex-col gap-3 border-b border-divider bg-(--app-workbench-sidebar) px-3 pt-3 pb-2 sm:border-e sm:border-b-0"
          >
            <div className="relative">
              <Combobox<SettingsResult>
                inline
                items={results}
                filter={null}
                open={Boolean(query)}
                openOnInputClick={false}
                value={null}
                itemToStringLabel={(item) => item.label}
                itemToStringValue={(item) => `${item.section}:${item.key}`}
                inputValue={navigation.filter}
                onInputValueChange={(value, details) => {
                  if (
                    details.reason === "input-change" ||
                    details.reason === "input-clear"
                  ) {
                    setNavigation((current) => ({ ...current, filter: value }))
                  }
                }}
                onOpenChange={(open) => {
                  if (!open) clearSearch()
                }}
                onValueChange={(item) => {
                  if (item)
                    setNavigation({
                      key: navigationKey,
                      section: item.section,
                      filter: "",
                      result: item,
                    })
                }}
              >
                <ComboboxInput
                  ref={search}
                  type="search"
                  maxLength={128}
                  showTrigger={false}
                  aria-expanded={Boolean(query)}
                  aria-label={t("settings.search")}
                  placeholder={t("settings.search")}
                  aria-keyshortcuts="Meta+K Control+K"
                  className="me-10 w-auto sm:me-0"
                  onBlur={clearSearch}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      (event.nativeEvent.isComposing || event.keyCode === 229)
                    ) {
                      event.preventBaseUIHandler()
                    }
                    if (event.key === "Escape" && query) {
                      event.preventBaseUIHandler()
                      event.preventDefault()
                      event.stopPropagation()
                      clearSearch()
                    }
                  }}
                >
                  <InputGroupAddon>
                    <SearchIcon aria-hidden="true" />
                  </InputGroupAddon>
                </ComboboxInput>
                {query && (
                  <div className="absolute inset-x-0 top-full z-10 mt-1 rounded-lg border border-border bg-popover text-popover-foreground shadow-lg">
                    {results.length === 0 && (
                      <p
                        className="p-3 text-sm text-muted-foreground"
                        role="status"
                      >
                        {t("settings.noResults")}
                      </p>
                    )}
                    <ComboboxList
                      aria-label={t("settings.search")}
                      className="max-h-[min(18rem,50dvh)]"
                    >
                      {(item: SettingsResult) => (
                        <ComboboxItem
                          key={`${item.section}:${item.key}`}
                          value={item}
                          className="min-h-10"
                        >
                          <span className="flex min-w-0 flex-col">
                            <span>{item.label}</span>
                            {item.label !== item.category && (
                              <span className="text-xs text-muted-foreground">
                                {item.category}
                              </span>
                            )}
                          </span>
                        </ComboboxItem>
                      )}
                    </ComboboxList>
                  </div>
                )}
              </Combobox>
            </div>
            <div className="flex min-h-0 min-w-0 flex-wrap content-start gap-1 overflow-y-auto p-0.5 sm:flex-col sm:flex-nowrap">
              {sectionIds.map((id) => {
                const { icon: Icon, label } = sections[id]
                return (
                  <Button
                    key={id}
                    type="button"
                    variant="ghost"
                    aria-current={section === id ? "true" : undefined}
                    data-settings-section={id}
                    className={cn(
                      "h-auto min-h-10 max-w-full justify-start gap-2 px-2.5 py-1.5 text-start text-sm font-normal wrap-anywhere whitespace-normal motion-reduce:transition-none sm:w-full",
                      section === id &&
                        "bg-(--app-workbench-selected) text-foreground forced-colors:border-[Highlight]"
                    )}
                    onClick={() =>
                      setNavigation({
                        key: navigationKey,
                        section: id,
                        filter: "",
                        result: null,
                      })
                    }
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
          <section
            aria-labelledby={headingId}
            className="flex min-h-0 min-w-0 flex-col"
          >
            <h2
              ref={heading}
              tabIndex={-1}
              id={headingId}
              className="min-h-14 shrink-0 content-center border-b border-divider px-14 py-2 text-center text-lg font-medium wrap-anywhere focus-visible:outline-ring sm:py-3"
            >
              {t(sections[section].label)}
            </h2>
            <div
              key={section}
              ref={content}
              data-slot="desktop-settings-content"
              className="grid min-h-0 min-w-0 flex-1 content-start gap-4 overflow-y-auto overscroll-contain p-4 sm:p-5"
            >
              {section === "general" && <GeneralSettings />}
              {section === "connection" && <ConnectionSettings user={user} />}
              {section === "models" && (
                <ModelSettings user={user} login={login} />
              )}
              {section === "remote" && (
                <div
                  data-setting="desktopRemote.title"
                  className="grid min-w-0 justify-items-start gap-4 rounded-xl border border-divider bg-card p-4"
                >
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
                <div className="min-w-0 rounded-xl border border-divider bg-card p-4">
                  <DesktopUpdateControl />
                </div>
              )}
            </div>
          </section>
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
  setting,
}: {
  label: string
  children: ReactNode
  setting?: string
}) {
  return (
    <div
      data-setting={setting}
      tabIndex={setting ? -1 : undefined}
      className="flex min-h-14 min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 focus-visible:outline-ring"
    >
      <dt className="min-w-0 font-medium wrap-anywhere">{label}</dt>
      <dd className="flex max-w-full min-w-0 flex-wrap items-center gap-2 wrap-anywhere text-muted-foreground [&>button]:h-auto [&>button]:min-h-7 [&>button]:max-w-full [&>button]:py-1 [&>button]:whitespace-normal">
        {children}
      </dd>
    </div>
  )
}

function GeneralSettings() {
  const { t } = useTranslation()
  const { sendShortcut, setSendShortcut } = useDesktopTaskSession()
  const descriptionId = useId()
  const label = t("desktopWorkbench.settings.sendShortcut")
  const modifierKey = isMacDesktopHost() ? "⌘" : "Ctrl"
  const labels: Record<ComposerSendShortcut | "default", string> = {
    default: t("desktopWorkbench.settings.sendShortcutDefault"),
    enter: t("desktopWorkbench.settings.sendOnEnter"),
    "modifier-enter": t("desktopWorkbench.settings.sendOnModifierEnter", {
      key: modifierKey,
    }),
  }

  return (
    <div className="grid min-w-0 gap-2">
      <SettingsRows>
        <SettingsRow
          label={label}
          setting="desktopWorkbench.settings.sendShortcut"
        >
          <Select
            value={sendShortcut ?? "default"}
            onValueChange={(value) => {
              if (value === "enter" || value === "modifier-enter")
                setSendShortcut(value)
              else if (value === "default") setSendShortcut(null)
            }}
          >
            <SelectTrigger
              aria-label={label}
              aria-describedby={descriptionId}
              className="min-w-40"
            >
              <SelectValue>{labels[sendShortcut ?? "default"]}</SelectValue>
            </SelectTrigger>
            <SelectContent align="end">
              <SelectGroup>
                <SelectItem value="default">{labels.default}</SelectItem>
                <SelectItem value="enter">{labels.enter}</SelectItem>
                <SelectItem value="modifier-enter">
                  {labels["modifier-enter"]}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsRows>
      <p id={descriptionId} className="px-1 text-pretty text-muted-foreground">
        {sendShortcut === null
          ? t("desktopWorkbench.settings.sendShortcutDefaultDescription", {
              key: modifierKey,
            })
          : t(
              sendShortcut === "enter"
                ? "desktopWorkbench.settings.sendNewlineWithShift"
                : "desktopWorkbench.settings.sendNewlineWithEnter"
            )}
      </p>
    </div>
  )
}

function ConnectionSettings({ user }: Pick<Session, "user">) {
  const { t } = useTranslation()
  const { artifactEditorState } = useDesktopTaskSession()
  const { openSignOutConfirmation, signOutDialog } = useSignOutConfirmation({
    blocked: artifactEditorState === "saving",
    destructiveNotice:
      artifactEditorState === "clean"
        ? undefined
        : t(
            artifactEditorState === "saving"
              ? "desktopWorkbench.editor.savingBeforeLeaving"
              : "desktopWorkbench.editor.signOutDiscard"
          ),
  })
  const server = getDesktopServerUrl()
  return (
    <>
      <SettingsRows>
        <SettingsRow
          label={t("desktopWorkbench.settings.account")}
          setting="desktopWorkbench.settings.account"
        >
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
        <SettingsRow
          label={t("desktopWorkbench.settings.instance")}
          setting="desktopWorkbench.settings.instance"
        >
          {getDesktopInstanceName() ?? t("common.notAvailable")}
        </SettingsRow>
        <SettingsRow
          label={t("desktopWorkbench.settings.server")}
          setting="desktopWorkbench.settings.server"
        >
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
          data-setting="desktopWorkbench.settings.refreshModels"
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
                  setting="desktopWorkbench.settings.defaultTaskModel"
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
          <SettingsRow
            label={t("desktopWorkbench.settings.version")}
            setting="desktopWorkbench.settings.version"
          >
            <span className="tabular-nums">{runtime.version}</span>
          </SettingsRow>
          <SettingsRow
            label={t("desktopWorkbench.settings.path")}
            setting="desktopWorkbench.settings.path"
          >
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
            data-setting="desktopWorkbench.chooseCodex"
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
      <SettingsRow label={t("settings.theme")} setting="settings.theme">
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
