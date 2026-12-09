import { CloudOffIcon, KeyRoundIcon } from "lucide-react"
import {
  lazy,
  useEffect,
  useEffectEvent,
  useState,
  type ReactNode,
} from "react"
import {
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
} from "react-router-dom"
import { useTranslation } from "react-i18next"

import {
  canChangeDesktopServer,
  getDesktopServerUrl,
  isDesktopHost,
  subscribeDesktopNavigation,
  supportsDesktopWorkbench,
} from "@/adapters/desktop/desktop-adapter"
import { useAuth } from "@/app/auth-state"
import { useBootstrap } from "@/app/bootstrap-state"
import { rememberExternalLoginReturn } from "@/app/external-login-destination"
import { hasMaintenanceAdminEntry } from "@/app/maintenance-admin-entry"
import { useProductName } from "@/app/product-branding"
import {
  AccountAccessHeading,
  AccountAccessLayout,
} from "@/components/auth/account-access-layout"
import { ProductLogo } from "@/components/brand/product-logo"
import { LoadingState } from "@/components/feedback/page-state"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { MaintenancePage } from "@/pages/maintenance-page"
import { MaintenanceIndicator } from "@/components/shell/maintenance-indicator"
import { MaintenanceNoticeDialog } from "@/components/shell/maintenance-notice-dialog"
import { KnowledgeUploadSessionProvider } from "@/features/knowledge-bases/knowledge-upload-session-provider"
import {
  ApiError,
  DESKTOP_CREDENTIAL_STORE_UNAVAILABLE,
  DESKTOP_SERVER_PROFILE_INVALID,
  isRetryableApiError,
} from "@/api/client"
import { getErrorMessage } from "@/api/error-message"
import { browserExtensionSettingsPath } from "@/features/browser-use/settings-path"
import { desktopLoginReturn } from "@/features/desktop-login/return-destination"
import { DesktopChangeServerButton } from "@/features/desktop-workbench/desktop-change-server-button"
import {
  desktopLocalPath,
  desktopSettingsPath,
} from "@/features/desktop-workbench/paths"
import { cn } from "@/lib/utils"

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

export function BootstrapGate({
  handleDesktopNavigation,
}: { handleDesktopNavigation?: (path: string) => boolean } = {}) {
  const { t } = useTranslation()
  const productName = useProductName()
  const { bootstrap, isLoading, error, refetch, isRetrying } = useBootstrap()
  const { status, user, desktopOfflineSuppressed } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const navigateFromDesktop = useEffectEvent((path: string) => {
    if (handleDesktopNavigation?.(path)) return
    const workbench = supportsDesktopWorkbench()
    const destination =
      workbench && path === "/conversations/new" ? desktopLocalPath : path
    void Promise.resolve(navigate(destination)).catch(() => {
      console.error("DESKTOP_NAVIGATION_UNAVAILABLE")
    })
  })
  useEffect(
    () => subscribeDesktopNavigation((path) => navigateFromDesktop(path)),
    []
  )
  const content = (
    <>
      <Outlet />
      <MaintenanceNoticeDialog />
    </>
  )

  if (isLoading) return <LoadingState fullScreen />
  // A failed background check must not unmount an already initialized page.
  const desktopErrorCode =
    isDesktopHost() && error instanceof ApiError ? error.errorCode : undefined
  if (desktopErrorCode === DESKTOP_CREDENTIAL_STORE_UNAVAILABLE) {
    return <CredentialRestoreFailure onRetry={refetch} retrying={isRetrying} />
  }
  const updateRequired = desktopErrorCode === "DESKTOP_UPDATE_REQUIRED"
  const profileInvalid = desktopErrorCode === DESKTOP_SERVER_PROFILE_INVALID
  // Retain the last bootstrap during an outage, but fence a known incompatible instance.
  if (!bootstrap || updateRequired || profileInvalid) {
    const title = t("bootstrap.unavailableTitle", { productName })
    const message = updateRequired
      ? getErrorMessage(error, t, { productName })
      : t("bootstrap.unavailableDescription", { productName })

    if (isDesktopHost()) {
      const retryable = isRetryableApiError(error)
      const serverUnavailable =
        !updateRequired &&
        (retryable ||
          (error instanceof ApiError &&
            error.errorCode === "API_RESPONSE_INVALID"))
      const fallback = (
        <PublicFailureScreen
          title={title}
          message={message}
          onRetry={refetch}
          retrying={isRetrying}
          serverUnavailable={serverUnavailable}
          profileInvalid={profileInvalid}
        />
      )
      return supportsDesktopWorkbench() &&
        !desktopOfflineSuppressed &&
        retryable ? (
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

export function ProtectedRoute({
  desktopSettings,
}: { desktopSettings?: ReactNode } = {}) {
  const { status, user } = useAuth()
  const { bootstrap } = useBootstrap()
  const location = useLocation()
  const [destinationUserId, setDestinationUserId] = useState(user?.id)
  if (status === "authenticated" && user?.id && destinationUserId !== user.id) {
    setDestinationUserId(user.id)
  }
  if (status === "loading") return <LoadingState fullScreen />
  if (status === "error") return <SessionRestoreError />
  if (status === "anonymous") {
    const from =
      supportsDesktopWorkbench() &&
      (location.pathname === desktopSettingsPath ||
        location.pathname.startsWith("/desktop/workbench/"))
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
      {desktopSettings}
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
    if (!isDesktopHost()) {
      rememberExternalLoginReturn(
        status === "anonymous" ? location.state : null
      )
    }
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
  const {
    retryRestore,
    canRestoreLocalHistory,
    desktopOfflineSuppressed,
    desktopRestoreErrorCode,
  } = useAuth()

  const onRetry =
    retryRestore && isDesktopHost()
      ? retryRestore
      : () => window.location.reload()

  if (isDesktopHost()) {
    if (desktopRestoreErrorCode === DESKTOP_CREDENTIAL_STORE_UNAVAILABLE) {
      return <CredentialRestoreFailure onRetry={onRetry} />
    }
    const fallback = (
      <PublicFailureScreen
        title={t("bootstrap.unavailableTitle", { productName })}
        message={t(
          desktopRestoreErrorCode === "DESKTOP_UPDATE_REQUIRED"
            ? "errors.desktopUpdateRequired"
            : "auth.sessionRestoreFailed"
        )}
        onRetry={onRetry}
        serverUnavailable={canRestoreLocalHistory}
        profileInvalid={desktopRestoreErrorCode === DESKTOP_SERVER_PROFILE_INVALID}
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

function CredentialRestoreFailure({
  onRetry,
  retrying,
}: {
  onRetry: () => void
  retrying?: boolean
}) {
  const { t } = useTranslation()
  return (
    <PublicFailureScreen
      title={t("desktopLogin.credentialRestoreFailedTitle")}
      message={t("desktopLogin.credentialRestoreFailedDescription")}
      icon={KeyRoundIcon}
      onRetry={onRetry}
      retrying={retrying}
    />
  )
}

// Full-screen failure page for states reached before the app shell exists,
// mirroring the maintenance screen's centered, branded layout.
function PublicFailureScreen({
  title,
  message,
  onRetry,
  retrying = false,
  icon: Icon = CloudOffIcon,
  serverUnavailable = false,
  profileInvalid = false,
}: {
  title: string
  message: string
  onRetry: () => void
  retrying?: boolean
  icon?: typeof CloudOffIcon
  serverUnavailable?: boolean
  profileInvalid?: boolean
}) {
  const { t } = useTranslation()
  const productName = useProductName()
  const canChangeServer = canChangeDesktopServer()
  const reconnect = profileInvalid && !canChangeServer
  const serverOrigin =
    profileInvalid || (serverUnavailable && canChangeServer)
      ? getDesktopServerUrl()
      : null

  return (
    <main
      data-slot="public-failure-screen"
      className={cn(
        "flex h-svh flex-col overflow-y-auto bg-[var(--app-canvas)] px-5",
        serverOrigin ? "py-6" : "py-10"
      )}
    >
      <section
        className={cn(
          "my-auto w-full shrink-0 self-center px-2 text-center",
          serverOrigin ? "max-w-lg py-4 sm:px-6" : "max-w-md py-8 sm:px-8"
        )}
      >
        <ProductLogo
          productName={productName}
          className="maintenance-brand-logo"
        />
        <div
          aria-hidden="true"
          className={cn(
            "mx-auto flex items-center justify-center rounded-full bg-destructive/10 text-destructive-text",
            serverOrigin ? "mt-5 size-10" : "mt-8 size-12"
          )}
        >
          <Icon className="size-6" />
        </div>
        <h1 className="mt-4 text-xl font-semibold tracking-tight text-balance wrap-anywhere">
          {serverOrigin ? t("desktopWorkbench.serverRecovery.title") : title}
        </h1>
        <p
          className="mt-2.5 text-sm leading-6 text-pretty wrap-anywhere text-muted-foreground"
          role="alert"
        >
          {reconnect
            ? t("desktopWorkbench.serverRecovery.fixedProfileInvalid")
            : profileInvalid
              ? t("desktopWorkbench.serverRecovery.profileInvalid")
              : serverOrigin
                ? t("desktopWorkbench.serverRecovery.description")
                : message}
        </p>
        {serverOrigin ? (
          <>
            <dl className="mx-auto mt-4 grid w-fit max-w-full gap-1 rounded-lg border border-divider bg-card px-4 py-2.5 text-left">
              <dt className="text-xs text-muted-foreground">
                {t("desktopWorkbench.settings.server")}
              </dt>
              <dd
                data-slot="desktop-server-address"
                dir="ltr"
                className="text-sm font-medium wrap-anywhere select-text"
              >
                {serverOrigin}
              </dd>
            </dl>
            <div className="mt-5 flex flex-wrap items-start justify-center gap-2.5">
              <DesktopChangeServerButton reconnect={reconnect} />
              <Button
                type="button"
                variant="outline"
                size="xl"
                className="relative px-8 aria-disabled:opacity-60"
                disabled={retrying}
                focusableWhenDisabled
                aria-busy={retrying || undefined}
                onClick={onRetry}
              >
                {retrying && (
                  <Spinner className="absolute start-2.5 motion-reduce:animate-none" />
                )}
                {t("common.retry")}
              </Button>
            </div>
            <span role="status" className="sr-only">
              {retrying ? t("desktopWorkbench.serverRecovery.retrying") : ""}
            </span>
          </>
        ) : (
          <Button type="button" className="mt-6 min-w-24" onClick={onRetry}>
            {t("common.retry")}
          </Button>
        )}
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
