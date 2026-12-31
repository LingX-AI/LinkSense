import {
  desktopLoginCodeSchema,
  desktopLoginRedirectUri,
  type DesktopLoginAuthorizeInput,
} from "@linksense/shared"
import { useMutation } from "@tanstack/react-query"
import { useState, useSyncExternalStore } from "react"
import { useTranslation } from "react-i18next"
import { Navigate, useLocation } from "react-router-dom"

import { apiRequest } from "@/api/client"
import { getLoginSessionBoundary, subscribeToLoginSession } from "@/api/session"
import { useAuth } from "@/app/auth-state"
import {
  AccountAccessHeading,
  AccountAccessLayout,
} from "@/components/auth/account-access-layout"
import { LoadingState } from "@/components/feedback/page-state"
import { StatusBanner } from "@/components/feedback/status-banner"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { readDesktopLoginRequest } from "./request"

export function DesktopAuthorizePage() {
  const { t } = useTranslation()
  const { status, user, retryRestore } = useAuth()
  const loginSessionBoundary = useSyncExternalStore(
    subscribeToLoginSession,
    getLoginSessionBoundary,
    getLoginSessionBoundary
  )
  const { pathname, search, hash } = useLocation()
  const from = pathname + search + hash
  const request = readDesktopLoginRequest(from)
  if (status === "loading") return <LoadingState fullScreen />
  if (request && status === "anonymous") {
    return <Navigate to="/login" replace state={{ from }} />
  }

  return (
    <AccountAccessLayout>
      <meta name="referrer" content="no-referrer" />
      <AccountAccessHeading
        title={t("desktopLogin.title")}
        description={t("desktopLogin.description")}
      />
      {!request ? (
        <StatusBanner variant="error">{t("desktopLogin.invalid")}</StatusBanner>
      ) : status !== "authenticated" || !user ? (
        <StatusBanner
          variant="error"
          actions={<Button onClick={retryRestore}>{t("common.retry")}</Button>}
        >
          {t("auth.sessionRestoreFailed")}
        </StatusBanner>
      ) : (
        <DesktopConfirmation
          key={`${loginSessionBoundary}:${user.id}:${search}`}
          email={user.email}
          request={request}
          loginSessionBoundary={loginSessionBoundary}
        />
      )}
    </AccountAccessLayout>
  )
}

function DesktopConfirmation({
  email,
  request,
  loginSessionBoundary,
}: {
  email: string
  request: DesktopLoginAuthorizeInput
  loginSessionBoundary: number
}) {
  const { t } = useTranslation()
  const [callback, setCallback] = useState<{
    href: string
    cancelled: boolean
  } | null>(null)
  const authorize = useMutation({
    retry: false,
    gcTime: 0,
    networkMode: "always",
    mutationFn: () =>
      apiRequest("/auth/desktop/authorize", {
        method: "POST",
        body: request,
        schema: desktopLoginCodeSchema,
        signal: AbortSignal.timeout(15_000),
        loginSessionBoundary,
      }),
  })

  function returnToDesktop(code: string | null) {
    const url = new URL(desktopLoginRedirectUri)
    if (code) url.searchParams.set("code", code)
    else url.searchParams.set("error", "access_denied")
    url.searchParams.set("state", request.state)
    setCallback({ href: url.href, cancelled: !code })
    try {
      window.location.replace(url.href)
    } catch {
      // Browsers may require an explicit click to open an external app.
    }
  }

  if (callback) {
    return (
      <>
        <StatusBanner variant={callback.cancelled ? "info" : "success"}>
          {t(
            callback.cancelled
              ? "desktopLogin.cancelled"
              : "desktopLogin.confirmed"
          )}
        </StatusBanner>
        <a
          className="public-link"
          href={callback.href}
          referrerPolicy="no-referrer"
        >
          {t("desktopLogin.returnToApp")}
        </a>
      </>
    )
  }
  return (
    <>
      <dl className="grid gap-3 rounded-xl border bg-card p-4 text-sm wrap-anywhere">
        <div>
          <dt className="text-muted-foreground">{t("desktopLogin.account")}</dt>
          <dd className="font-medium">{email}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t("desktopLogin.server")}</dt>
          <dd className="font-medium">{window.location.origin}</dd>
        </div>
      </dl>
      {authorize.isError && (
        <StatusBanner variant="error">{t("desktopLogin.failed")}</StatusBanner>
      )}
      <div className="flex flex-wrap justify-end gap-3">
        <Button
          variant="secondary"
          disabled={authorize.isPending}
          onClick={() => returnToDesktop(null)}
        >
          {t("common.cancel")}
        </Button>
        <Button
          disabled={authorize.isPending}
          aria-busy={authorize.isPending}
          onClick={() =>
            authorize.mutate(undefined, {
              // Per-call callbacks are detached when the account or request changes.
              onSuccess: ({ code }) => returnToDesktop(code),
            })
          }
        >
          {authorize.isPending && <Spinner data-icon="inline-start" />}
          {t(authorize.isError ? "common.retry" : "desktopLogin.confirm")}
        </Button>
      </div>
    </>
  )
}
