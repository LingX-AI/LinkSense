import { useCallback, useRef, useState } from "react"
import {
  CloudIcon,
  LogOutIcon,
  MonitorIcon,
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
  NavLink,
  useLocation,
  useParams,
} from "react-router-dom"

import type { LoginSessionBoundary } from "@/api/session"
import { useAuth } from "@/app/auth-state"
import { useProductName } from "@/app/product-branding"
import { useSignOutConfirmation } from "@/components/auth/use-sign-out-confirmation"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useSearchShortcut } from "@/lib/use-search-shortcut"
import { cn } from "@/lib/utils"

import { CloudHistory, CloudWorkbench } from "./cloud-workbench"
import { LocalHistory, LocalWorkbench } from "./local-workbench"
import {
  desktopCloudPath,
  desktopLocalPath,
  desktopSettingsPath,
} from "./paths"
import { useLocalCodex } from "./use-local-codex"
import { WorkbenchNotifications } from "./workbench-notifications"
import { WorkbenchPane } from "./workbench-parts"
import { useWorkbenchLogin } from "./workbench-session"

export default function DesktopWorkbench() {
  const { user } = useAuth()
  const login = useWorkbenchLogin()
  const { pane, selection } = useParams()
  if (pane !== "local" && pane !== "cloud") {
    return <Navigate to={desktopLocalPath} replace />
  }
  if (!user) return null
  return (
    <SignedInWorkbench
      key={`${user.id}:${login}`}
      ownerId={user.id}
      login={login}
      pane={pane}
      selection={selection}
    />
  )
}

export function SignedInWorkbench({
  ownerId,
  login,
  pane,
  selection,
  offlineRetry,
}: {
  ownerId: string
  login: LoginSessionBoundary
  pane: "local" | "cloud"
  selection: string | undefined
  offlineRetry?: () => void
}) {
  const { t } = useTranslation()
  const productName = useProductName()
  const location = useLocation()
  const { openSignOutConfirmation, signOutDialog } = useSignOutConfirmation()
  const readOnly = offlineRetry !== undefined
  const codex = useLocalCodex(ownerId, login, pane === "local", readOnly)
  const archived =
    new URLSearchParams(location.search).get("archived") === "true"
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [search, setSearch] = useState<{ scope: string; value: string } | null>(
    null
  )
  const searchTrigger = useRef<HTMLButtonElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const searchScope = pane === "local" ? pane : `${pane}:${archived}`
  if (search && search.scope !== searchScope) setSearch(null)
  const searchValue = search?.value ?? ""
  const searchText = searchValue.trim()
  const searchLabel = t(
    pane === "cloud"
      ? "desktopWorkbench.searchCloudChats"
      : "desktopWorkbench.filterLoadedChats"
  )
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
  useSearchShortcut(openSearch)
  const paneLink = ({ isActive }: { isActive: boolean }) =>
    cn(
      buttonVariants({ variant: "ghost", size: "sm" }),
      "group h-10 w-full min-w-0 justify-start gap-2.5 rounded-xl px-2.5 text-start font-normal text-(--app-sidebar-action) motion-reduce:transition-none",
      isActive
        ? "bg-(--app-workbench-selected) font-medium text-foreground shadow-[var(--app-workbench-selected-shadow)] forced-colors:border-[Highlight]"
        : "hover:bg-(--app-workbench-hover)"
    )
  const cloud = pane === "cloud" && !readOnly
  const footer = (
    <div className="flex min-w-0 items-center justify-between gap-1">
      {!readOnly && (
        <Link
          to={desktopSettingsPath}
          state={{
            settingsReturnTo: `${location.pathname}${location.search}${location.hash}`,
          }}
          className={cn(
            buttonVariants({ variant: "ghost", size: "sm" }),
            "h-9 min-w-0 flex-1 justify-start gap-2 rounded-lg font-normal text-(--app-sidebar-action) hover:bg-(--app-workbench-hover)"
          )}
          data-slot="desktop-workbench-settings"
          aria-label={t("common.settings")}
          title={t("common.settings")}
        >
          <SettingsIcon data-icon="inline-start" aria-hidden="true" />
          <span className="truncate">{t("common.settings")}</span>
        </Link>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        data-slot="desktop-workbench-sign-out"
        aria-label={t("common.signOut")}
        title={t("common.signOut")}
        onClick={openSignOutConfirmation}
      >
        <LogOutIcon aria-hidden="true" />
      </Button>
    </div>
  )

  return (
    <div
      data-slot="desktop-workbench"
      data-pane={pane}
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
            <div className="flex items-center gap-0.5">
              {!readOnly && (
                <WorkbenchNotifications ownerId={ownerId} login={login} />
              )}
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
                  sidebarCollapsed ? "nav.expandSidebar" : "nav.collapseSidebar"
                )}
                title={t(
                  sidebarCollapsed ? "nav.expandSidebar" : "nav.collapseSidebar"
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
              <>
                {!cloud && (
                  <NavLink
                    to={desktopLocalPath}
                    end
                    className={cn(
                      buttonVariants({ variant: "outline" }),
                      "h-10 w-full justify-start gap-2.5 rounded-xl border-(--app-workbench-composer-border) bg-(--app-composer) px-3 font-medium shadow-[var(--app-workbench-primary-shadow)] hover:bg-(--app-workbench-hover)"
                    )}
                  >
                    <PlusIcon data-icon="inline-start" aria-hidden="true" />
                    {t("desktopWorkbench.newLocalTask")}
                  </NavLink>
                )}
                <nav
                  aria-label={t("nav.navigationLabel", { productName })}
                  className="mt-1 grid gap-1"
                >
                  <p className="px-2.5 pt-1 pb-1 text-[11px] font-medium text-muted-foreground">
                    {t("desktopWorkbench.workspaces")}
                  </p>
                  <NavLink
                    data-slot="desktop-workbench-local-link"
                    to={desktopLocalPath}
                    aria-current="location"
                    className={paneLink}
                  >
                    <span className="grid size-6 shrink-0 place-items-center rounded-lg bg-(--app-workbench-icon-surface) text-link-foreground">
                      <MonitorIcon className="size-4" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {t("desktopWorkbench.local")}
                    </span>
                  </NavLink>
                  <NavLink
                    data-slot="desktop-workbench-cloud-link"
                    to={desktopCloudPath}
                    aria-current="location"
                    className={paneLink}
                  >
                    <span className="grid size-6 shrink-0 place-items-center rounded-lg bg-(--app-workbench-icon-surface) text-link-foreground">
                      <CloudIcon className="size-4" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {t("desktopWorkbench.cloud")}
                    </span>
                  </NavLink>
                </nav>
              </>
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
                  maxLength={cloud ? 240 : undefined}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={searchValue}
                  onChange={(event) =>
                    setSearch({ scope: searchScope, value: event.target.value })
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
            <CloudHistory
              ownerId={ownerId}
              login={login}
              archived={archived}
              search={searchText}
            />
          ) : (
            <LocalHistory codex={codex} filter={searchText.toLowerCase()} />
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
          <CloudWorkbench
            conversationId={selection}
            ownerId={ownerId}
            login={login}
          />
        ) : (
          <LocalWorkbench
            threadId={selection}
            codex={codex}
            login={login}
            readOnly={readOnly}
          />
        )}
      </WorkbenchPane>
      {signOutDialog}
    </div>
  )
}
