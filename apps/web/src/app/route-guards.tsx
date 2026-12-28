import { useEffect, useState } from "react"
import { Navigate, Outlet, useLocation, useNavigate } from "react-router-dom"
import { useTranslation } from "react-i18next"

import { useAuth } from "@/app/auth-state"
import { useBootstrap, useKnowledgeEnabled } from "@/app/bootstrap-state"
import { rememberBrowserUseLoginReturn } from "@/app/external-login-destination"
import { hasMaintenanceAdminEntry } from "@/app/maintenance-admin-entry"
import { useProductName } from "@/app/product-branding"
import {
  AccountAccessHeading,
  AccountAccessLayout,
} from "@/components/auth/account-access-layout"
import { LoadingState } from "@/components/feedback/page-state"
import { StatusBanner } from "@/components/feedback/status-banner"
import { PageLayout } from "@/components/shell/page-layout"
import { Button } from "@/components/ui/button"
import { MaintenancePage } from "@/pages/maintenance-page"
import { MaintenanceIndicator } from "@/components/shell/maintenance-indicator"
import { MaintenanceNoticeDialog } from "@/components/shell/maintenance-notice-dialog"
import { KnowledgeUploadSessionProvider } from "@/features/knowledge-bases/knowledge-upload-session-provider"
import { ApiError } from "@/api/client"
import { getErrorMessage } from "@/api/error-message"
import { browserExtensionSettingsPath } from "@/features/browser-use/settings-path"

const maintenanceAdminAuthPaths = new Set([
  "/login",
  "/forgot-password",
  "/reset-password",
  "/auth/oidc/callback",
  "/auth/saml/callback",
  "/auth/social/callback",
])

export function BootstrapGate() {
  const { t } = useTranslation()
  const productName = useProductName()
  const { bootstrap, isLoading, error, refetch } = useBootstrap()
  const { status, user } = useAuth()
  const location = useLocation()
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
    return (
      <AccountAccessLayout>
        <div role="alert" className="grid gap-6">
          <AccountAccessHeading
            title={t("bootstrap.unavailableTitle", { productName })}
            description={
              error instanceof ApiError &&
              error.errorCode === "CLIENT_UPDATE_REQUIRED"
                ? getErrorMessage(error, t, { productName })
                : t("bootstrap.unavailableDescription", { productName })
            }
          />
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
  const [destinationUserId, setDestinationUserId] = useState(user?.id)
  if (status === "authenticated" && user?.id && destinationUserId !== user.id) {
    setDestinationUserId(user.id)
  }
  if (status === "loading") return <LoadingState fullScreen />
  if (status === "error") return <SessionRestoreError />
  if (status === "anonymous") {
    const from =
      `${location.pathname}${location.hash}` === browserExtensionSettingsPath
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
  if (
    bootstrap?.initial_setup_required &&
    location.pathname !== "/initial-setup"
  ) {
    return <Navigate to="/initial-setup" replace />
  }
  if (
    !bootstrap?.initial_setup_required &&
    location.pathname === "/initial-setup"
  ) {
    return <Navigate to="/conversations/new" replace />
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

  return (
    <AccountAccessLayout>
      <div role="alert" className="grid gap-6">
        <p className="text-sm leading-[var(--app-line-22)] text-muted-foreground">
          {t("auth.sessionRestoreFailed")}
        </p>
        <Button
          type="button"
          className="w-full"
          onClick={() => window.location.reload()}
        >
          {t("common.retry")}
        </Button>
      </div>
    </AccountAccessLayout>
  )
}

export function AdminRoute() {
  const { user } = useAuth()
  if (user?.role !== "admin" || user.status !== "active") {
    return <Navigate to="/conversations/new" replace />
  }
  return <Outlet />
}

export function AdminKnowledgeRoute() {
  const { t } = useTranslation()
  const knowledgeEnabled = useKnowledgeEnabled()
  if (knowledgeEnabled) return <Outlet />
  return (
    <PageLayout title={t("adminKnowledge.title")}>
      <StatusBanner
        variant="warning"
        title={t("knowledge.searchCapability.notInstalledTitle")}
      >
        {t("knowledge.searchCapability.notInstalledDescription")}
      </StatusBanner>
    </PageLayout>
  )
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
  const fallback = "/conversations/new"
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
