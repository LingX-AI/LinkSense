import {
  lazy,
  Profiler,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react"
import {
  LogOutIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import {
  Link,
  Navigate,
  useBlocker,
  useNavigate,
  useParams,
} from "react-router-dom"

import { isWindowsDesktopHost } from "@/adapters/desktop/desktop-adapter"
import type { LoginSessionBoundary } from "@/api/session"
import { useAuth } from "@/app/auth-state"
import { useBootstrap } from "@/app/bootstrap-state"
import { z } from "zod"

import { LoadingState } from "@/components/feedback/page-state"
import { useSignOutConfirmation } from "@/components/auth/use-sign-out-confirmation"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DesktopRemoteControl } from "@/features/desktop-remote/desktop-remote-control"
import { useSearchShortcut } from "@/lib/use-search-shortcut"
import { cn } from "@/lib/utils"

import { LocalArtifactDiscardDialog } from "./local-artifact-discard-dialog"
import { localFileLabel } from "./local-file-label"
import { LocalHistory, LocalWorkbench } from "./local-workbench"
import type { LocalCodexPendingSubmission } from "./local-codex-bridge"
import {
  recordDesktopInteractive,
  recordDesktopRendererCommit,
} from "./desktop-performance"
import { desktopCloudPath, desktopLocalPath } from "./paths"
import { DesktopExecutionPicker } from "./execution-picker"
import { useLocalCodex } from "./use-local-codex"
import { WorkbenchPane } from "./workbench-parts"
import { useDesktopTaskSession, useWorkbenchLogin } from "./workbench-session"

const CloudHistory = lazy(() =>
  import("./cloud-history").then((module) => ({ default: module.CloudHistory }))
)
const CloudTask = lazy(() => import("./cloud-task"))

export default function DesktopWorkbench({
  settingsOpen,
  onOpenSettings,
}: {
  settingsOpen: boolean
  onOpenSettings: () => void
}) {
  const { user } = useAuth()
  const login = useWorkbenchLogin()
  const { bootstrap } = useBootstrap()
  const { pane, selection, conversationId } = useParams()
  const cloud = conversationId !== undefined
  if (pane !== "local" && !cloud) {
    return <Navigate to={desktopLocalPath} replace />
  }
  if (
    cloud &&
    conversationId !== "new" &&
    !z.uuid().safeParse(conversationId).success
  ) {
    return <Navigate to={desktopCloudPath} replace />
  }
  if (!user) return null
  return (
    <SignedInWorkbench
      key={`${user.id}:${login}`}
      ownerId={user.id}
      login={login}
      cloud={cloud}
      cloudAvailable={bootstrap?.desktop_cloud_tasks === true}
      settingsOpen={settingsOpen}
      onOpenSettings={onOpenSettings}
      selection={cloud && conversationId !== "new" ? conversationId : selection}
    />
  )
}

export function SignedInWorkbench({
  ownerId,
  login,
  selection,
  cloud = false,
  cloudAvailable = false,
  settingsOpen = false,
  onOpenSettings,
  offlineRetry,
}: {
  ownerId: string
  login: LoginSessionBoundary
  selection: string | undefined
  cloud?: boolean
  cloudAvailable?: boolean
  settingsOpen?: boolean
  onOpenSettings?: () => void
  offlineRetry?: () => void
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const readOnly = offlineRetry !== undefined
  const codex = useLocalCodex(ownerId, login, readOnly, !cloud)
  const newTaskPath = cloud ? desktopCloudPath : desktopLocalPath
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const {
    drafts,
    setDrafts,
    submissions,
    setSubmissions,
    artifactEditorState,
    artifactRecovery,
    discardArtifactEdit,
  } = useDesktopTaskSession()
  const routeBlocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      artifactEditorState !== "clean" &&
      currentLocation.pathname !== nextLocation.pathname
  )
  const routeConfirmation = routeBlocker.state === "blocked" ? routeBlocker : undefined
  useEffect(() => {
    if (artifactEditorState === "clean") routeConfirmation?.reset()
  }, [artifactEditorState, routeConfirmation])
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
  const [search, setSearch] = useState<{ scope: string; value: string } | null>(
    null
  )
  const searchTrigger = useRef<HTMLButtonElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const searchScope = cloud ? "cloud" : "local"
  if (search && search.scope !== searchScope) setSearch(null)
  const searchValue = search?.value ?? ""
  const searchText = searchValue.trim()
  const searchLabel = t("desktopWorkbench.searchTasks")
  const draftKey = selection ?? "new"
  const updateDraft = useCallback(
    (value: string) =>
      setDrafts((current) => {
        if (value) return { ...current, [draftKey]: value }
        if (!(draftKey in current)) return current
        const next = { ...current }
        delete next[draftKey]
        return next
      }),
    [draftKey, setDrafts]
  )
  const retainUncertainSubmission = useCallback(
    (submission: LocalCodexPendingSubmission) => {
      setSubmissions((current) => ({
        ...current,
        [draftKey]: submission,
      }))
    },
    [draftKey, setSubmissions]
  )
  const clearSubmission = useCallback(() => {
    setSubmissions((current) => {
      if (!(draftKey in current)) return current
      const next = { ...current }
      delete next[draftKey]
      return next
    })
  }, [draftKey, setSubmissions])
  const bindSearchInput = useCallback((node: HTMLInputElement | null) => {
    searchInput.current = node
    node?.focus()
  }, [])
  const openSearch = () => {
    setSidebarCollapsed(false)
    if (search === null) setSearch({ scope: searchScope, value: "" })
    else searchInput.current?.focus()
  }
  const closeSearch = () => {
    setSearch(null)
    searchTrigger.current?.focus()
  }
  useSearchShortcut(openSearch, !settingsOpen)
  useEffect(() => {
    recordDesktopInteractive()
  }, [])
  useEffect(() => {
    if (settingsOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      const modifier = event.metaKey || event.ctrlKey
      if (
        modifier &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "n" &&
        !readOnly
      ) {
        event.preventDefault()
        void navigate(newTaskPath)
        return
      }
      if (event.key !== "F6" || !isWindowsDesktopHost()) return
      const sidebar = document.querySelector<HTMLElement>(
        '[data-slot="desktop-workbench-history"]'
      )
      const main = document.getElementById("desktop-workbench-main")
      if (!main) return
      event.preventDefault()
      const active = document.activeElement
      const next =
        sidebar &&
        !sidebarCollapsed &&
        (event.shiftKey
          ? !sidebar.contains(active)
          : main.contains(active) || active === main)
          ? sidebar
          : main
      next.focus({ preventScroll: true })
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [navigate, newTaskPath, readOnly, settingsOpen, sidebarCollapsed])
  const footer = (
    <div className="flex min-w-0 items-center justify-between gap-1">
      {!readOnly && onOpenSettings && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-9 min-w-0 flex-1 justify-start gap-2 rounded-lg font-normal text-(--app-sidebar-action) hover:bg-(--app-workbench-hover)"
          data-slot="desktop-workbench-settings"
          aria-label={t("common.settings")}
          aria-haspopup="dialog"
          title={t("common.settings")}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true })
            onOpenSettings()
          }}
        >
          <SettingsIcon data-icon="inline-start" aria-hidden="true" />
          <span className="truncate">{t("common.settings")}</span>
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        data-slot="desktop-workbench-sign-out"
        aria-label={t("common.signOut")}
        title={t("common.signOut")}
        onClick={() => openSignOutConfirmation()}
      >
        <LogOutIcon aria-hidden="true" />
      </Button>
    </div>
  )

  return (
    <Profiler id="desktop-workbench" onRender={recordDesktopRendererCommit}>
      <div
        data-slot="desktop-workbench"
        data-pane={searchScope}
        className="flex h-dvh min-h-0 flex-col overflow-hidden bg-(--app-canvas) font-interface text-sm text-foreground"
      >
        <a
          href="#desktop-workbench-main"
          className="sr-only focus:not-sr-only focus:fixed focus:start-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-(--app-composer) focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:shadow-lg focus:outline-2 focus:outline-ring"
        >
          {t("desktopWorkbench.skipToMain")}
        </a>
        <WorkbenchPane
          sidebarCollapsed={sidebarCollapsed}
          footer={footer}
          titlebar={
            <div
              className={cn(
                "flex min-w-0 flex-1 items-center justify-end gap-2.5"
              )}
            >
              {!readOnly && sidebarCollapsed && (
                <DesktopRemoteControl login={login} active={!settingsOpen} />
              )}
              <div className="flex items-center gap-0.5">
                <Button
                  ref={searchTrigger}
                  variant="ghost"
                  size="icon-sm"
                  data-slot="desktop-workbench-search"
                  aria-label={t("common.search")}
                  aria-expanded={search !== null}
                  aria-controls={
                    search !== null ? "desktop-workbench-filter" : undefined
                  }
                  aria-keyshortcuts="Meta+K Control+K"
                  title={t("common.search")}
                  onClick={search === null ? openSearch : closeSearch}
                >
                  <SearchIcon aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  data-slot="desktop-workbench-toggle-sidebar"
                  aria-controls="desktop-workbench-sidebar"
                  aria-expanded={!sidebarCollapsed}
                  aria-label={t(
                    sidebarCollapsed
                      ? "nav.expandSidebar"
                      : "nav.collapseSidebar"
                  )}
                  title={t(
                    sidebarCollapsed
                      ? "nav.expandSidebar"
                      : "nav.collapseSidebar"
                  )}
                  onClick={() => {
                    setSidebarCollapsed(!sidebarCollapsed)
                    setSearch(null)
                  }}
                >
                  {sidebarCollapsed ? (
                    <PanelLeftOpenIcon aria-hidden="true" />
                  ) : (
                    <PanelLeftCloseIcon aria-hidden="true" />
                  )}
                </Button>
              </div>
            </div>
          }
          navigation={
            <div className="flex shrink-0 flex-col gap-2 px-3 pt-2 pb-3">
              {!readOnly && (
                <Link
                  to={newTaskPath}
                  aria-current={selection ? undefined : "page"}
                  aria-keyshortcuts="Meta+N Control+N"
                  className={cn(
                    buttonVariants({ variant: "outline" }),
                    "h-10 w-full justify-start gap-2.5 rounded-xl border-(--app-workbench-composer-border) bg-(--app-composer) px-3 font-medium shadow-[var(--app-workbench-primary-shadow)] hover:bg-(--app-workbench-hover)"
                  )}
                >
                  <PlusIcon data-icon="inline-start" aria-hidden="true" />
                  {t("desktopWorkbench.newLocalTask")}
                </Link>
              )}
              {!readOnly && (
                <nav
                  aria-label={t("desktopWorkbench.executionLocation")}
                  className="grid grid-cols-2 gap-0.5 rounded-lg bg-(--app-workbench-context-surface) p-0.5"
                >
                  {[
                    { to: desktopLocalPath, label: "device", current: !cloud },
                    { to: desktopCloudPath, label: "cloud", current: cloud },
                  ].map(({ to, label, current }) => (
                    <Link
                      key={label}
                      to={to}
                      aria-current={current ? "true" : undefined}
                      className={cn(
                        buttonVariants({ variant: "ghost", size: "sm" }),
                        "h-auto min-h-8 min-w-0 rounded-md px-1 text-center text-xs leading-tight whitespace-normal motion-reduce:transition-none",
                        current &&
                          "bg-(--app-composer) shadow-xs hover:bg-(--app-composer)"
                      )}
                    >
                      {t(`desktopWorkbench.${label}`)}
                    </Link>
                  ))}
                </nav>
              )}
              {!readOnly && !sidebarCollapsed && (
                <DesktopRemoteControl
                  login={login}
                  sidebar
                  active={!settingsOpen}
                />
              )}
              {search !== null && (
                <div
                  id="desktop-workbench-filter"
                  role="search"
                  aria-label={t(
                    cloud
                      ? "desktopWorkbench.cloudHistory"
                      : "desktopWorkbench.localHistory"
                  )}
                  className="flex min-w-0 items-center gap-1 rounded-xl border border-(--app-workbench-composer-border) bg-(--app-composer) p-1 shadow-[var(--app-workbench-primary-shadow)]"
                  onKeyDown={(event) => {
                    if (
                      event.key === "Escape" &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault()
                      closeSearch()
                    }
                  }}
                >
                  <Input
                    ref={bindSearchInput}
                    type="search"
                    aria-label={searchLabel}
                    placeholder={t("common.search")}
                    maxLength={512}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={searchValue}
                    onChange={(event) =>
                      setSearch({
                        scope: searchScope,
                        value: event.target.value,
                      })
                    }
                    className="h-8 min-w-0 border-0 bg-transparent text-sm shadow-none"
                  />
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("common.close")}
                    onClick={closeSearch}
                  >
                    <XIcon aria-hidden="true" />
                  </Button>
                </div>
              )}
            </div>
          }
          sidebar={
            cloud ? (
              cloudAvailable && (
                <Suspense fallback={<LoadingState />}>
                  <CloudHistory login={login} filter={searchText} />
                </Suspense>
              )
            ) : (
              <LocalHistory
                codex={codex}
                filter={searchText}
                selectedThreadId={selection}
              />
            )
          }
        >
          {offlineRetry && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border bg-muted px-4 py-2">
              <p role="status" className="text-xs text-muted-foreground">
                {t("desktopWorkbench.offlineHistory")}
              </p>
              <Button size="sm" variant="outline" onClick={offlineRetry}>
                {t("common.retry")}
              </Button>
            </div>
          )}
          {cloud ? (
            <Suspense fallback={<LoadingState fill />}>
              <CloudTask
                key={login}
                conversationId={selection}
                available={cloudAvailable}
                login={login}
              />
            </Suspense>
          ) : (
            <LocalWorkbench
              threadId={selection}
              codex={codex}
              login={login}
              readOnly={readOnly}
              settingsOpen={settingsOpen}
              executionPicker={
                !readOnly && !selection ? (
                  <DesktopExecutionPicker cloud={false} />
                ) : undefined
              }
              draft={readOnly ? "" : (drafts[draftKey] ?? "")}
              onDraftChange={updateDraft}
              submission={readOnly ? undefined : submissions[draftKey]}
              onSubmissionUncertain={retainUncertainSubmission}
              onSubmissionResolved={clearSubmission}
            />
          )}
        </WorkbenchPane>
        {signOutDialog}
        {routeConfirmation && (
          <LocalArtifactDiscardDialog
            name={localFileLabel(artifactRecovery.get()?.path ?? "")}
            open
            saving={artifactEditorState === "saving"}
            onCancel={routeConfirmation.reset}
            onDiscard={() => {
              discardArtifactEdit()
              routeConfirmation.proceed()
            }}
          />
        )}
      </div>
    </Profiler>
  )
}
