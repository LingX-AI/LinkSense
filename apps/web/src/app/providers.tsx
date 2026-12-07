import { useEffect, useState, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

import { installQueryFocusTracking } from "@/app/query-focus"

import { AuthProvider } from "@/app/auth-context"
import { BootstrapProvider } from "@/app/bootstrap-context"
import { ThemeProvider } from "@/app/theme-context"
import { NotificationCenter } from "@/components/feedback/notification-toast"
import { TooltipProvider } from "@/components/ui/tooltip"
import { BrowserNotificationCenter } from "@/features/browser-notifications/browser-notification-center"
import { BrowserNotificationPrompt } from "@/features/browser-notifications/browser-notification-prompt"
import { ApiError } from "@/api/client"
import { CreditQuotaRefreshCenter } from "@/features/usage/credit-quota-refresh-center"
import { BrowserExtensionConnection } from "@/features/browser-use/browser-extension-connection"
import { DesktopUpdateNotice } from "@/components/shell/desktop-update-notice"
import { supportsDesktopWorkbench } from "@/adapters/desktop/desktop-adapter"

export function AppProviders({ children }: { children: ReactNode }) {
  const desktopWorkbench = supportsDesktopWorkbench()
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            refetchOnWindowFocus: true,
            retry: (count, error) =>
              count < 1 &&
              !(
                error instanceof ApiError &&
                ["CLIENT_UPDATE_REQUIRED", "DESKTOP_UPDATE_REQUIRED"].includes(
                  error.errorCode
                )
              ),
          },
          mutations: { retry: false },
        },
      })
  )
  useEffect(() => installQueryFocusTracking(), [])

  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <BootstrapProvider>
          <AuthProvider>
            <TooltipProvider>
              {!desktopWorkbench && (
                <>
                  <CreditQuotaRefreshCenter />
                  <BrowserNotificationCenter />
                  <BrowserExtensionConnection />
                </>
              )}
              <DesktopUpdateNotice />
              {children}
              {!desktopWorkbench && <BrowserNotificationPrompt />}
            </TooltipProvider>
          </AuthProvider>
        </BootstrapProvider>
      </QueryClientProvider>
      <NotificationCenter />
    </ThemeProvider>
  )
}
