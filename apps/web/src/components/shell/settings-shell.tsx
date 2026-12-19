import { useEffect, useMemo, useRef, useState } from "react"
import { useSearchShortcut } from "@/lib/use-search-shortcut"
import { DesignIcon } from "@/components/ui/design-icon"
import { SearchShortcut } from "@/components/ui/search-shortcut"
import {
  ArrowLeftIcon,
  BotIcon,
  ArchiveIcon,
  BrainIcon,
  ChartNoAxesCombinedIcon,
  CpuIcon,
  FileKey2Icon,
  GaugeIcon,
  HeartPulseIcon,
  LibraryBigIcon,
  LockKeyholeIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  PanelLeftIcon,
  PlugIcon,
  PuzzleIcon,
  RefreshCwIcon,
  ServerCogIcon,
  Settings2Icon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  SunMoonIcon,
  UserRoundIcon,
  UserRoundCogIcon,
  UsersRoundIcon,
  VenetianMaskIcon,
  type LucideIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom"

import { useAuth } from "@/app/auth-state"
import { isDesktopEditor } from "@/app/desktop-editor"
import { useProductName } from "@/app/product-branding"
import { PoweredByLinkSense } from "@/components/brand/powered-by-linksense"
import { ProductLogo } from "@/components/brand/product-logo"
import { PageTopBar } from "@/components/shell/page-top-bar"
import {
  resolveSettingsReturn,
  type SettingsReturnState,
} from "@/components/shell/settings-return-navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"
import { SystemUpdateNotice } from "@/features/admin/system-update-notice"
import { desktopViewportQuery } from "@/lib/responsive"
import { cn } from "@/lib/utils"

type SettingsNavigationItem = {
  to: string
  activePaths?: readonly string[]
  labelKey: string
  descriptionKey: string
  icon: LucideIcon
}

const personalSettingsItems: SettingsNavigationItem[] = [
  {
    to: "/settings/general",
    labelKey: "settings.general",
    descriptionKey: "settings.generalDescription",
    icon: SlidersHorizontalIcon,
  },
  {
    to: "/settings/profile",
    labelKey: "settings.profile",
    descriptionKey: "settings.profileDescription",
    icon: UserRoundIcon,
  },
  {
    to: "/settings/quota",
    labelKey: "personalQuota.title",
    descriptionKey: "personalQuota.description",
    icon: GaugeIcon,
  },
  {
    to: "/settings/personalization",
    labelKey: "settings.personalization",
    descriptionKey: "settings.personalizationDescription",
    icon: SparklesIcon,
  },
  {
    to: "/settings/appearance",
    labelKey: "settings.appearance",
    descriptionKey: "settings.appearanceDescription",
    icon: SunMoonIcon,
  },
  {
    to: "/settings/security",
    labelKey: "settings.security",
    descriptionKey: "settings.securityDescription",
    icon: ShieldCheckIcon,
  },
  {
    to: "/settings/mask",
    labelKey: "settings.privacyMasking",
    descriptionKey: "settings.privacyMaskingDescription",
    icon: VenetianMaskIcon,
  },
  {
    to: "/settings/sensitive-data",
    labelKey: "sensitiveData.title",
    descriptionKey: "sensitiveData.userDescription",
    icon: LockKeyholeIcon,
  },
  {
    to: "/settings/credentials",
    labelKey: "settings.credentials",
    descriptionKey: "settings.credentialsDescription",
    icon: FileKey2Icon,
  },
  {
    to: "/settings/mcp",
    labelKey: "settings.mcp",
    descriptionKey: "settings.mcpDescription",
    icon: ServerCogIcon,
  },
  {
    to: "/settings/weixin",
    labelKey: "settings.channelAccess",
    descriptionKey: "settings.channelAccessDescription",
    icon: MessagesSquareIcon,
  },
  {
    to: "/archived",
    labelKey: "nav.archived",
    descriptionKey: "settings.archivedDescription",
    icon: ArchiveIcon,
  },
  {
    to: "/settings/feedback",
    labelKey: "myFeedback.title",
    descriptionKey: "myFeedback.description",
    icon: MessageSquareTextIcon,
  },
]

const administratorItems: SettingsNavigationItem[] = [
  {
    to: "/admin/users",
    activePaths: ["/admin/groups", "/admin/users"],
    labelKey: "nav.usersAndGroups",
    descriptionKey: "settings.usersAndGroupsDescription",
    icon: UsersRoundIcon,
  },
  {
    to: "/admin/roles",
    labelKey: "nav.roles",
    descriptionKey: "settings.rolesDescription",
    icon: UserRoundCogIcon,
  },
  {
    to: "/admin/capabilities",
    labelKey: "nav.adminCapabilities",
    descriptionKey: "settings.adminCapabilitiesDescription",
    icon: PuzzleIcon,
  },
  {
    to: "/admin/connectors",
    labelKey: "adminConnections.title",
    descriptionKey: "adminConnections.description",
    icon: PlugIcon,
  },
  {
    to: "/admin/knowledge-bases",
    activePaths: ["/admin/knowledge-bases", "/admin/knowledge-sources"],
    labelKey: "nav.adminKnowledgeBases",
    descriptionKey: "settings.adminKnowledgeBasesDescription",
    icon: LibraryBigIcon,
  },
  {
    to: "/admin/organization-memory",
    labelKey: "organizationMemory.title",
    descriptionKey: "organizationMemory.adminDescription",
    icon: BrainIcon,
  },
  {
    to: "/admin/default-agent",
    labelKey: "admin.aiHarness.title",
    descriptionKey: "admin.aiHarness.description",
    icon: CpuIcon,
  },
  {
    to: "/admin/models",
    labelKey: "settings.modelSettings",
    descriptionKey: "settings.modelSettingsDescription",
    icon: BotIcon,
  },
  {
    to: "/admin/quotas",
    labelKey: "quotaManagement.title",
    descriptionKey: "quotaManagement.description",
    icon: GaugeIcon,
  },
  {
    to: "/admin/usage",
    labelKey: "nav.usage",
    descriptionKey: "settings.usageDescription",
    icon: ChartNoAxesCombinedIcon,
  },
  {
    to: "/admin/settings",
    labelKey: "settings.systemSettings",
    descriptionKey: "settings.systemSettingsDescription",
    icon: Settings2Icon,
  },
  {
    to: "/admin/sensitive-data",
    labelKey: "sensitiveData.title",
    descriptionKey: "sensitiveData.adminDescription",
    icon: LockKeyholeIcon,
  },
  {
    to: "/admin/health",
    labelKey: "settings.systemHealth",
    descriptionKey: "settings.systemHealthDescription",
    icon: HeartPulseIcon,
  },
  {
    to: "/admin/feedback",
    labelKey: "nav.feedback",
    descriptionKey: "settings.feedbackDescription",
    icon: MessageSquareTextIcon,
  },
  {
    to: "/admin/audit",
    labelKey: "nav.audit",
    descriptionKey: "settings.auditDescription",
    icon: UserRoundCogIcon,
  },
  {
    to: "/admin/system-update",
    labelKey: "settings.systemUpdate",
    descriptionKey: "settings.systemUpdateDescription",
    icon: RefreshCwIcon,
  },
]

export function SettingsShell() {
  const { t } = useTranslation()
  const productName = useProductName()
  const { user } = useAuth()
  const location = useLocation()
  const desktopEditor =
    isDesktopEditor(location.pathname) ||
    (new URLSearchParams(location.search).get("desktop_settings") === "1" &&
      personalSettingsItems.some((item) => item.to === location.pathname))
  const navigate = useNavigate()
  useEffect(() => {
    if (!desktopEditor || !isDesktopEditor(location.pathname)) return
    const select = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      const path: unknown = event.detail
      if (
        typeof path !== "string" ||
        !personalSettingsItems.some((item) => item.to === path)
      ) {
        return
      }
      event.preventDefault()
      void navigate(path + "?desktop_settings=1", { replace: true })
    }
    window.addEventListener("linksense:settings", select)
    return () => window.removeEventListener("linksense:settings", select)
  }, [desktopEditor, location.pathname, navigate])

  const [search, setSearch] = useState("")
  const [mobileOpen, setMobileOpen] = useState(false)
  const focusSearchRequestedRef = useRef(false)
  const focusSearch = () => {
    const input = Array.from(
      document.querySelectorAll<HTMLInputElement>(
        ".settings-search-field input"
      )
    ).find((element) => element.getClientRects().length > 0)
    input?.focus()
    return Boolean(input)
  }
  useSearchShortcut(() => {
    if (focusSearch()) return
    focusSearchRequestedRef.current = true
    setMobileOpen(true)
  }, !desktopEditor)
  const mobileNavigationTriggerRef = useRef<HTMLButtonElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const normalizedSearch = search.trim().toLocaleLowerCase()
  const isActiveAdmin = user?.role === "admin" && user.status === "active"
  const settingsReturnTo = resolveSettingsReturn(location.state)
  const appReturnTo = settingsReturnTo ?? "/conversations/new"
  const settingsNavigationState: SettingsReturnState | undefined =
    settingsReturnTo ? { settingsReturnTo } : undefined

  const filterItems = (items: SettingsNavigationItem[]) =>
    items.filter((item) =>
      `${t(item.labelKey)} ${t(item.descriptionKey)}`
        .toLocaleLowerCase()
        .includes(normalizedSearch)
    )
  const personalItems = useMemo(
    () => filterItems(personalSettingsItems),
    // Translation changes re-render the component through useTranslation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [normalizedSearch, t]
  )
  const adminItems = useMemo(
    () => filterItems(administratorItems),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [normalizedSearch, t]
  )

  useEffect(() => {
    if (!mobileOpen) return
    const desktopViewport = window.matchMedia(desktopViewportQuery)
    const closeOnDesktop = (event: MediaQueryListEvent) => {
      if (event.matches) setMobileOpen(false)
    }
    desktopViewport.addEventListener("change", closeOnDesktop)
    return () => desktopViewport.removeEventListener("change", closeOnDesktop)
  }, [mobileOpen])

  if (desktopEditor) {
    return (
      <div className="settings-shell settings-shell-desktop-editor">
        <div className="shell-content @container/shell-content flex min-h-0 min-w-0 flex-col">
          <main
            className="settings-main min-h-0 flex-1 [scrollbar-gutter:stable]"
            key={location.pathname}
            id="main-content"
            tabIndex={0}
          >
            <div className="settings-content">
              <Outlet />
            </div>
          </main>
        </div>
      </div>
    )
  }

  const navigation = (
    <div className="settings-navigation-body">
      <div className="settings-navigation-header">
        <div className="settings-brand-bar -mx-4 hidden h-(--conversation-top-bar-height) items-center border-b border-border px-4 md:flex">
          <ProductLogo
            productName={productName}
            className="sidebar-brand-logo min-w-0"
          />
        </div>
        <NavLink
          to={appReturnTo}
          className="settings-back-link font-normal max-md:mr-10"
        >
          <ArrowLeftIcon aria-hidden="true" />
          <span>{t("settings.backToApp", { productName })}</span>
        </NavLink>
        <div className="settings-search-field">
          <DesignIcon name="search" />
          <Input
            aria-label={t("settings.search")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("settings.search")}
            aria-keyshortcuts="Meta+K Control+K"
            className="font-normal"
          />
          <div className="pointer-events-none absolute inset-y-0 right-2 flex items-center">
            <SearchShortcut />
          </div>
        </div>
      </div>
      <div className="settings-navigation-scroll">
        <SettingsNavigationGroup
          title={t("settings.personalGroup")}
          items={personalItems}
          currentPath={location.pathname}
          navigationState={settingsNavigationState}
          onNavigate={() => setMobileOpen(false)}
        />
        {isActiveAdmin && (
          <SettingsNavigationGroup
            title={t("settings.administrationGroup")}
            items={adminItems}
            currentPath={location.pathname}
            navigationState={settingsNavigationState}
            onNavigate={() => setMobileOpen(false)}
          />
        )}
        {personalItems.length === 0 &&
          (!isActiveAdmin || adminItems.length === 0) && (
            <p className="settings-navigation-empty font-medium">
              {t("settings.noResults")}
            </p>
          )}
      </div>
    </div>
  )

  return (
    <div className="settings-shell">
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <aside
          className="settings-sidebar"
          aria-label={t("settings.navigationLabel", { productName })}
        >
          <div className="settings-mobile-header">
            <NavLink
              to={appReturnTo}
              className="settings-back-link font-normal"
            >
              <ArrowLeftIcon aria-hidden="true" />
              <ProductLogo
                productName={productName}
                className="settings-brand-logo"
              />
            </NavLink>
            <SheetTrigger
              ref={mobileNavigationTriggerRef}
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="default"
                  className="min-w-0 shrink"
                />
              }
              aria-expanded={mobileOpen}
            >
              <PanelLeftIcon data-icon="inline-start" aria-hidden="true" />
              <span className="truncate">{t("settings.navigation")}</span>
            </SheetTrigger>
          </div>
          <div className="hidden h-full md:block">{navigation}</div>
        </aside>
        <SheetContent
          side="left"
          initialFocus={() => {
            if (!focusSearchRequestedRef.current) return true
            focusSearchRequestedRef.current = false
            return document.querySelector<HTMLInputElement>(
              '[data-slot="sheet-content"] .settings-search-field input'
            )
          }}
          closeLabel={t("common.close")}
          finalFocus={() =>
            window.matchMedia(desktopViewportQuery).matches
              ? mainRef.current
              : mobileNavigationTriggerRef.current
          }
          closeButtonClassName="top-[calc(var(--app-safe-area-top)+1rem)] bg-transparent"
          className="mobile-navigation-sheet bg-[var(--app-sidebar)] p-0 pt-[var(--app-safe-area-top)] pb-[var(--app-safe-area-bottom)] pl-[var(--app-safe-area-left)] data-[side=left]:w-[min(88vw,296px)]"
        >
          <SheetHeader className="sr-only">
            <SheetTitle>
              {t("settings.navigationLabel", { productName })}
            </SheetTitle>
          </SheetHeader>
          {navigation}
        </SheetContent>
      </Sheet>
      <div className="shell-content @container/shell-content relative flex min-h-0 min-w-0 flex-col">
        <PageTopBar
          title={t(
            location.pathname.startsWith("/admin/")
              ? "settings.administrationGroup"
              : "settingsInterface.title",
            { productName }
          )}
          className="hidden md:flex"
        />
        <main
          ref={mainRef}
          className="settings-main min-h-0 flex-1 [scrollbar-gutter:stable]"
          id="main-content"
          tabIndex={0}
        >
          <div
            className={cn(
              "settings-content",
              location.pathname.startsWith("/admin/") &&
                "settings-content-administration"
            )}
          >
            {location.pathname !== "/admin/system-update" && (
              <SystemUpdateNotice />
            )}
            <Outlet />
          </div>
        </main>
        <PoweredByLinkSense className="@max-[48rem]/shell-content:static @max-[48rem]/shell-content:mr-[var(--attribution-inset)] @max-[48rem]/shell-content:mb-[var(--attribution-inset)] @max-[48rem]/shell-content:self-end" />
      </div>
    </div>
  )
}

function SettingsNavigationGroup({
  title,
  items,
  currentPath,
  navigationState,
  onNavigate,
}: {
  title: string
  items: SettingsNavigationItem[]
  currentPath: string
  navigationState?: SettingsReturnState
  onNavigate: () => void
}) {
  const { t } = useTranslation()
  if (items.length === 0) return null
  return (
    <section className="settings-navigation-group">
      <h2 className="font-normal">{title}</h2>
      <nav aria-label={title}>
        {items.map(({ to, activePaths, labelKey, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            state={navigationState}
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                "settings-navigation-link font-normal",
                (isActive || activePaths?.includes(currentPath)) &&
                  "settings-navigation-link-active"
              )
            }
          >
            <Icon strokeWidth={2} aria-hidden="true" />
            <span className="min-w-0 truncate">{t(labelKey)}</span>
          </NavLink>
        ))}
      </nav>
    </section>
  )
}
