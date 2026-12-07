import { CloudOffIcon } from "lucide-react"
import { lazy, useEffect, useLayoutEffect, useState } from "react"
import { Navigate, Outlet, useLocation, useNavigate } from "react-router-dom"
import { useTranslation } from "react-i18next"

import {
  isDesktopHost,
  isMacDesktopHost,
  scopeDesktopNotificationNavigation,
  subscribeDesktopLaunchNavigation,
  subscribeDesktopNavigation,
  supportsDesktopWorkbench,
  updateDesktopLaunchContext,
} from "@/adapters/desktop/desktop-adapter"
import { type User, type BootstrapStatus } from "@/api/contracts"
import { useAuth, type AuthContextValue } from "@/app/auth-state"
import { useBootstrap } from "@/app/bootstrap-state"
import { rememberBrowserUseLoginReturn } from "@/app/external-login-destination"
import { hasMaintenanceAdminEntry } from "@/app/maintenance-admin-entry"
import { useProductName } from "@/app/product-branding"
import {
  AccountAccessHeading,
  AccountAccessLayout,
} from "@/components/auth/account-access-layout"
import { ProductLogo } from "@/components/brand/product-logo"
import { LoadingState } from "@/components/feedback/page-state"
import { Button } from "@/components/ui/button"
import { MaintenancePage } from "@/pages/maintenance-page"
import { MaintenanceIndicator } from "@/components/shell/maintenance-indicator"
import { MaintenanceNoticeDialog } from "@/components/shell/maintenance-notice-dialog"
import { KnowledgeUploadSessionProvider } from "@/features/knowledge-bases/knowledge-upload-session-provider"
import { ApiError, isRetryableApiError } from "@/api/client"
import { getErrorMessage } from "@/api/error-message"
import { browserExtensionSettingsPath } from "@/features/browser-use/settings-path"
import { desktopLoginReturn } from "@/features/desktop-login/return-destination"
import {
  desktopLocalPath,
  desktopSettingsPath,
} from "@/features/desktop-workbench/paths"

const DesktopOfflineFallback = lazy(
  () => import("@/features/desktop-workbench/offline-fallback")
)

const maintenanceAdminAuthPaths = new Set([
  "/login",
  "/forgot-password",
  "/reset-password",
  "/auth/oidc/callback",
  "/auth/saml/callback",
  "/auth/social/callback",
])

// These locations may redirect as soon as auth/bootstrap settles. Let their
// own navigation commit before consuming a launch link so it cannot be
// overwritten, while stable signed-in public pages remain eligible.
const desktopLaunchRedirectPaths = new Set([
  "/",
  "/initialize",
  "/login",
  "/register",
  "/register/activate",
  "/auth/oidc/callback",
  "/auth/saml/callback",
  "/auth/social/callback",
])

// Deep links can originate on public pages, but their protected destination
// must wait for auth, bootstrap and redirects. ProtectedRoute separately
// scopes notification clicks.
function useDesktopLaunchNavigation({
  status,
  user,
  bootstrap,
  pathname,
  search,
  hash,
}: {
  status: AuthContextValue["status"]
  user: User | null
  bootstrap: BootstrapStatus | undefined
  pathname: string
  search: string
  hash: string
}): void {
  const navigate = useNavigate()
  const ownerId = user?.id ?? null
  const ready =
    status === "authenticated" &&
    user !== null &&
    bootstrap?.initialized === true &&
    !(bootstrap.maintenance?.active && user.role !== "admin") &&
    !desktopLaunchRedirectPaths.has(pathname)

  useEffect(() => {
    updateDesktopLaunchContext({
      authenticated: status === "authenticated",
      ownerId,
      ready,
      pathname,
      search,
      hash,
    })
    // A notification buffered on a public page can first route after the
    // destination commits under ProtectedRoute, even if auth did not change.
  }, [ownerId, ready, status, pathname, search, hash])

  useEffect(
    () =>
      subscribeDesktopLaunchNavigation((path) => {
        void Promise.resolve(navigate(path)).catch(() => {
          console.error("DESKTOP_NAVIGATION_UNAVAILABLE")
        })
      }),
    [navigate]
  )
}

export function BootstrapGate() {
  const { t } = useTranslation()
  const productName = useProductName()
  const { bootstrap, isLoading, error, refetch } = useBootstrap()
  const { status, user, desktopOfflineSuppressed } = useAuth()
  const location = useLocation()
  useDesktopLaunchNavigation({
    status,
    user,
    bootstrap,
    pathname: location.pathname,
    search: location.search,
    hash: location.hash,
  })
  const content = (
    <>
      <Outlet />
      <MaintenanceNoticeDialog />
    </>
  )

  if (isLoading) return <LoadingState fullScreen />
  // A failed background check must not unmount an already initialized page.
  // TanStack Query retains the last successful status while polling recovers.
  if (!bootstrap) {
    const title = t("bootstrap.unavailableTitle", { productName })
    const message =
      error instanceof ApiError && error.errorCode === "DESKTOP_UPDATE_REQUIRED"
        ? getErrorMessage(error, t, { productName })
        : t("bootstrap.unavailableDescription", { productName })

    if (isDesktopHost()) {
      const fallback = (
        <PublicFailureScreen
          title={title}
          message={message}
          onRetry={refetch}
        />
      )
      return supportsDesktopWorkbench() &&
        !desktopOfflineSuppressed &&
        isRetryableApiError(error) ? (
        <DesktopOfflineFallback onRetry={refetch} fallback={fallback} />
      ) : (
        fallback
      )
    }

    return (
      <AccountAccessLayout>
        <div role="alert" className="grid gap-6">
          <AccountAccessHeading title={title} description={message} />
          <Button type="button" className="w-full" onClick={refetch}>
            {t("common.retry")}
          </Button>
        </div>
      </AccountAccessLayout>
    )
  }

  if (!bootstrap.initialized && location.pathname !== "/initialize") {
    return <Navigate to="/initialize" replace />
  }
  if (bootstrap.initialized && location.pathname === "/initialize") {
    return <Navigate to="/conversations/new" replace />
  }
  if (bootstrap.maintenance?.active) {
    const isAdmin = status === "authenticated" && user?.role === "admin"
    const isAdminEntryRoute =
      maintenanceAdminAuthPaths.has(location.pathname) &&
      hasMaintenanceAdminEntry()

    if (isAdmin || isAdminEntryRoute) return content
    if (status === "loading") return <LoadingState fullScreen />
    return <MaintenancePage maintenance={bootstrap.maintenance} />
  }
  return content
}

export function ProtectedRoute() {
  const { status, user } = useAuth()
  const { bootstrap } = useBootstrap()
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    if (status !== "authenticated") return
    // Menu actions stay live-only: they are delivered only while their
    // protected route owns the listener. Deep links use the stable
    // BootstrapGate subscription so signed-in public pages can consume them.
    return subscribeDesktopNavigation((path) => {
      const workbench = supportsDesktopWorkbench()
      const destination =
        workbench && path === "/conversations/new" ? desktopLocalPath : path
      if (destination === location.pathname) return
      const settingsReturnTo =
        workbench &&
        location.pathname.startsWith("/desktop/workbench/") &&
        (path === "/settings/general" || path === desktopSettingsPath)
          ? `${location.pathname}${location.search}${location.hash}`
          : undefined
      void Promise.resolve(
        navigate(
          destination,
          settingsReturnTo ? { state: { settingsReturnTo } } : undefined
        )
      ).catch(() => {
        console.error("DESKTOP_NAVIGATION_UNAVAILABLE")
      })
    })
  }, [status, navigate, location.pathname, location.search, location.hash])
  useLayoutEffect(() => {
    // Let the index redirect settle before consuming an app-launch click.
    if (status !== "authenticated" || !user || location.pathname === "/") return
    return scopeDesktopNotificationNavigation(
      user.id,
      location.pathname,
      location.search,
      location.hash
    )
  }, [status, user, location.pathname, location.search, location.hash])
  const [destinationUserId, setDestinationUserId] = useState(user?.id)
  if (status === "authenticated" && user?.id && destinationUserId !== user.id) {
    setDestinationUserId(user.id)
  }
  if (status === "loading") return <LoadingState fullScreen />
  if (status === "error") return <SessionRestoreError />
  if (status === "anonymous") {
    const from =
      supportsDesktopWorkbench() &&
      location.pathname.startsWith("/desktop/workbench/")
        ? `${location.pathname}${location.search}${location.hash}`
        : `${location.pathname}${location.hash}` ===
            browserExtensionSettingsPath
          ? browserExtensionSettingsPath
          : location.pathname
    return (
      <Navigate
        to="/login"
        replace
        state={{ from, fromUserId: destinationUserId }}
      />
    )
  }
  if (bootstrap?.maintenance?.active && user?.role !== "admin") {
    return <MaintenancePage maintenance={bootstrap.maintenance} />
  }
  return (
    <KnowledgeUploadSessionProvider key={user?.id}>
      <Outlet />
      <MaintenanceIndicator />
    </KnowledgeUploadSessionProvider>
  )
}

export function PublicAuthRoute() {
  const { status } = useAuth()
  const location = useLocation()

  useEffect(() => {
    if (
      location.pathname !== "/login" ||
      (status !== "anonymous" && status !== "authenticated")
    )
      return
    rememberBrowserUseLoginReturn(
      status === "anonymous" ? location.state : null
    )
  }, [location.pathname, location.state, status])

  if (status === "loading") return <LoadingState fullScreen />
  if (status === "error") return <SessionRestoreError />
  if (status === "authenticated") {
    return <AuthenticatedRedirect state={location.state} />
  }
  return <Outlet />
}

function SessionRestoreError() {
  const { t } = useTranslation()
  const productName = useProductName()
  const { retryRestore, canRestoreLocalHistory, desktopOfflineSuppressed } =
    useAuth()

  // Only the Mac host keeps a pending launch intent in this document. Web,
  // Windows, and an unresolved platform retain the reload fallback.
  const onRetry =
    retryRestore && isMacDesktopHost()
      ? retryRestore
      : () => window.location.reload()

  if (isDesktopHost()) {
    const fallback = (
      <PublicFailureScreen
        title={t("bootstrap.unavailableTitle", { productName })}
        message={t("auth.sessionRestoreFailed")}
        onRetry={onRetry}
      />
    )
    return supportsDesktopWorkbench() &&
      canRestoreLocalHistory &&
      !desktopOfflineSuppressed ? (
      <DesktopOfflineFallback onRetry={onRetry} fallback={fallback} />
    ) : (
      fallback
    )
  }

  return (
    <AccountAccessLayout>
      <div role="alert" className="grid gap-6">
        <p className="text-sm leading-[var(--app-line-22)] text-muted-foreground">
          {t("auth.sessionRestoreFailed")}
        </p>
        <Button type="button" className="w-full" onClick={onRetry}>
          {t("common.retry")}
        </Button>
      </div>
    </AccountAccessLayout>
  )
}

// Full-screen failure page for states reached before the app shell exists,
// mirroring the maintenance screen's centered, branded layout.
function PublicFailureScreen({
  title,
  message,
  onRetry,
}: {
  title: string
  message: string
  onRetry: () => void
}) {
  const { t } = useTranslation()
  const productName = useProductName()

  return (
    <main
      data-slot="public-failure-screen"
      className="flex h-svh flex-col overflow-y-auto bg-[var(--app-canvas)] px-5 py-10"
    >
      <section className="my-auto w-full max-w-md shrink-0 self-center px-2 py-8 text-center sm:px-8">
        <ProductLogo
          productName={productName}
          className="maintenance-brand-logo"
        />
        <div
          aria-hidden="true"
          className="mx-auto mt-8 flex size-12 items-center justify-center rounded-full bg-destructive/10 text-destructive-text"
        >
          <CloudOffIcon className="size-6" />
        </div>
        <h1 className="mt-4 text-xl font-semibold tracking-tight wrap-anywhere">
          {title}
        </h1>
        <p
          className="mt-2.5 text-sm leading-6 wrap-anywhere text-muted-foreground"
          role="alert"
        >
          {message}
        </p>
        <Button type="button" className="mt-6 min-w-24" onClick={onRetry}>
          {t("common.retry")}
        </Button>
      </section>
    </main>
  )
}

export function AdminRoute() {
  const { user } = useAuth()
  if (user?.role !== "admin" || user.status !== "active") {
    return <Navigate to="/conversations/new" replace />
  }
  return <Outlet />
}

function AuthenticatedRedirect({ state }: { state: unknown }) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const destination = resolveAuthenticatedDestination(state, user?.id)

  useEffect(() => {
    navigate(destination, { replace: true })
  }, [destination, navigate])

  return <LoadingState fullScreen />
}

function resolveAuthenticatedDestination(
  state: unknown,
  userId: string | undefined
): string {
  const fallback =
    desktopLoginReturn() ??
    (supportsDesktopWorkbench() ? desktopLocalPath : "/conversations/new")
  if (
    typeof state !== "object" ||
    state === null ||
    !("from" in state) ||
    typeof state.from !== "string" ||
    !state.from.startsWith("/") ||
    state.from.startsWith("//")
  ) {
    return fallback
  }

  // A saved task address belongs to the account that was viewing it.
  if (
    "fromUserId" in state &&
    state.fromUserId !== undefined &&
    state.fromUserId !== userId
  ) {
    return fallback
  }
  const source = new URL(window.location.href)
  const destination = new URL(state.from, source)
  if (
    destination.protocol !== source.protocol ||
    destination.host !== source.host ||
    destination.pathname.startsWith("/api/") ||
    [
      "/login",
      "/initialize",
      "/forgot-password",
      "/reset-password",
      "/auth/oidc/callback",
      "/auth/saml/callback",
      "/auth/social/callback",
      "/register",
      "/register/activate",
    ].includes(destination.pathname)
  ) {
    return fallback
  }
  return `${destination.pathname}${destination.search}${destination.hash}`
}
