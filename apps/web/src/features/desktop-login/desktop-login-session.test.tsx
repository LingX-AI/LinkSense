import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { bootstrapSchema } from "@/api/contracts"
import {
  beginLoginSession,
  getAccessToken,
  setAccessToken,
} from "@/api/session"
import { AuthProvider } from "@/app/auth-context"
import { useAuth } from "@/app/auth-state"
import { BootstrapContext } from "@/app/bootstrap-state"
import { ProtectedRoute, PublicAuthRoute } from "@/app/route-guards"
import i18n from "@/i18n"
import { DesktopSignInPage } from "./desktop-login-page"

const native = vi.hoisted(() => ({
  signIn: vi.fn(async () => undefined),
  cancel: vi.fn(async () => undefined),
  clear: vi.fn(async () => undefined),
  platform: "legacy",
}))
const server = "https://instance.example.test"
const keychainHint = /macOS.*钥匙串/u
const restoreError = "无法恢复已保存的登录状态"
vi.mock("@/adapters/desktop/mygo", () => ({
  Desktop: { signIn: native.signIn, cancelSignIn: native.cancel },
}))
vi.mock("@/adapters/desktop/desktop-adapter", async (original) => ({
  ...(await original<typeof import("@/adapters/desktop/desktop-adapter")>()),
  getDesktopServerUrl: () =>
    native.platform === "legacy" || native.platform === "web" ? null : server,
  isDesktopHost: () => native.platform !== "web",
  isMacDesktopHost: () => native.platform === "darwin",
  supportsDesktopWorkbench: () =>
    native.platform === "darwin" || native.platform === "windows",
  clearDesktopSession: native.clear,
}))

function Probe() {
  const { status } = useAuth()
  return (
    <>
      <output data-testid="auth-status">{status}</output>
      {status === "anonymous" && <DesktopSignInPage />}
    </>
  )
}

function json(data: unknown, status = 200) {
  return new Response(
    JSON.stringify(
      status === 200
        ? { success: true, data }
        : { success: false, error_code: "AUTH_SESSION_EXPIRED" }
    ),
    {
      status,
      headers: {
        "content-type": "application/json",
        "x-linksense-desktop-protocol": "1",
      },
    }
  )
}

const user = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Eli",
  email: "eli@example.com",
  role: "user",
  status: "active",
  avatar_object_key: null,
  avatar_url: null,
  preferred_locale: "zh-CN",
  language: "zh-CN",
  running_message_action: "queue",
  registration_source: "organization_invitation",
  last_login_method: "password",
  last_login_at: null,
  password_updated_at: null,
  created_at: "2026-07-01T00:00:00.000Z",
  updated_at: "2026-07-01T00:00:00.000Z",
}

function savedSession() {
  return {
    access_token: "local-workbench-fixture-token-00000000",
    access_token_expires_at: new Date(Date.now() + 3600_000).toISOString(),
    refresh_session_expires_at: new Date(Date.now() + 86400_000).toISOString(),
    user: Object.fromEntries(
      Object.entries(user).filter(
        ([key]) => !["avatar_url", "language", "registration_source"].includes(key)
      )
    ),
  }
}

function deferredResponse() {
  let resolve!: (value: Response) => void
  let reject!: (error: Error) => void
  const promise = new Promise<Response>((success, failure) => {
    resolve = success
    reject = failure
  })
  return { promise, resolve, reject }
}

function renderRestore(path = "/login") {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <BootstrapContext.Provider
        value={{
          bootstrap: bootstrapSchema.parse({ initialized: true }),
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        }}
      >
        <AuthProvider>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route element={<PublicAuthRoute />}>
                <Route path="/login" element={<h1>Login page</h1>} />
              </Route>
              <Route element={<ProtectedRoute />}>
                <Route path="/desktop/local" element={<h1>Workbench</h1>} />
              </Route>
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </BootstrapContext.Provider>
    </QueryClientProvider>
  )
}

function credentialStoreError() {
  const cause = Object.assign(
    new Error(
      `Post "${server}/api/v1/auth/refresh": DESKTOP_CREDENTIAL_STORE_UNAVAILABLE`
    ),
    { name: "CallError", method: "plugin:fetch.Fetch" }
  )
  return new TypeError(`fetch failed: ${cause.message}`, { cause })
}

beforeEach(async () => {
  beginLoginSession()
  setAccessToken(null)
  await i18n.changeLanguage("zh-CN")
  vi.clearAllMocks()
  native.platform = "legacy"
})
afterEach(() => {
  cleanup()
  setAccessToken(null)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("restoring a saved Desktop session", () => {
  it("shows the Keychain hint only while a slow native refresh is pending", async () => {
    native.platform = "darwin"
    vi.useFakeTimers()
    const refresh = deferredResponse()
    const profile = deferredResponse()
    const fetch = vi
      .fn()
      .mockReturnValueOnce(refresh.promise)
      .mockReturnValueOnce(profile.promise)
    vi.stubGlobal("fetch", fetch)

    renderRestore("/desktop/local")
    expect(screen.queryByText(keychainHint)).not.toBeInTheDocument()

    await act(() => vi.advanceTimersByTimeAsync(3_000))
    expect(fetch).toHaveBeenCalledOnce()
    expect(screen.getByRole("status")).toHaveTextContent(keychainHint)
    expect(screen.getByText(keychainHint)).toBeVisible()
    expect(screen.getByRole("status")).not.toHaveAttribute("aria-busy", "true")

    await act(async () => refresh.resolve(json(savedSession())))
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(screen.getByRole("status")).toBeVisible()
    expect(screen.queryByText(keychainHint)).not.toBeInTheDocument()

    await act(async () => profile.resolve(json(user)))
    expect(screen.getByRole("heading", { name: "Workbench" })).toBeVisible()
  })

  it("does not mention Keychain during a fast refresh or a slow profile read", async () => {
    native.platform = "darwin"
    vi.useFakeTimers()
    const profile = deferredResponse()
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(savedSession()))
      .mockReturnValueOnce(profile.promise)
    vi.stubGlobal("fetch", fetch)

    renderRestore("/desktop/local")
    await act(() => vi.advanceTimersByTimeAsync(3_000))

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(screen.getByRole("status")).toBeVisible()
    expect(screen.queryByText(keychainHint)).not.toBeInTheDocument()
    await act(async () => profile.resolve(json(user)))
    expect(screen.getByRole("heading", { name: "Workbench" })).toBeVisible()
  })

  it("shows credential guidance after a refusal and retries only on request", async () => {
    native.platform = "darwin"
    vi.useFakeTimers()
    const rejected = deferredResponse()
    const fetch = vi
      .fn()
      .mockReturnValueOnce(rejected.promise)
      .mockResolvedValueOnce(json(null, 401))
    vi.stubGlobal("fetch", fetch)

    renderRestore()
    await act(() => vi.advanceTimersByTimeAsync(3_000))
    expect(screen.getByText(keychainHint)).toBeVisible()

    await act(async () => rejected.reject(credentialStoreError()))
    expect(screen.queryByText(keychainHint)).not.toBeInTheDocument()
    expect(screen.getByRole("heading", { name: restoreError })).toBeVisible()
    expect(screen.getByRole("alert")).toHaveTextContent("系统凭据存储")
    await act(() => vi.advanceTimersByTimeAsync(8_000))
    expect(fetch).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByRole("button", { name: "重试" }))
    await act(() => vi.advanceTimersByTimeAsync(2_000))
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(screen.getByRole("heading", { name: "Login page" })).toBeVisible()
    expect(screen.queryByText(restoreError)).not.toBeInTheDocument()
  })

  it.each(["web", "windows"])(
    "does not show Keychain guidance during a slow refresh on %s",
    async (platform) => {
      native.platform = platform
      vi.useFakeTimers()
      const delayed = deferredResponse()
      vi.stubGlobal("fetch", vi.fn().mockReturnValue(delayed.promise))
      renderRestore()

      await act(() => vi.advanceTimersByTimeAsync(3_000))
      expect(screen.getByRole("status")).toBeVisible()
      expect(screen.queryByText(keychainHint)).not.toBeInTheDocument()

      await act(async () => delayed.resolve(json(null, 401)))
      expect(screen.getByRole("heading", { name: "Login page" })).toBeVisible()
    }
  )
})

describe("desktop cancellation with real auth effects", () => {
  it.each(["refresh", "current-user"])(
    "keeps the final session anonymous when cancellation races a late %s response",
    async (phase) => {
      let finish: () => void = () => {
        throw new Error("delayed response did not start")
      }
      let refreshCount = 0
      let logoutCount = 0
      let delayed = false
      const session = savedSession()
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const path = new URL(
            input instanceof Request ? input.url : String(input),
            "http://localhost"
          ).pathname
          if (path === "/api/v1/auth/logout") {
            logoutCount += 1
            return new Response(null, {
              status: 204,
              headers: { "x-linksense-desktop-protocol": "1" },
            })
          }
          if (path === "/api/v1/auth/refresh") {
            refreshCount += 1
            if (refreshCount === 1) return json(null, 401)
            if (phase === "refresh") {
              delayed = true
              return new Promise<Response>((resolve) => {
                finish = () => resolve(json(session))
              })
            }
            return json(session)
          }
          if (path === "/api/v1/me" && phase === "current-user") {
            delayed = true
            return new Promise<Response>((resolve) => {
              finish = () => resolve(json(user))
            })
          }
          throw new Error(`Unexpected auth fixture route: ${path}`)
        })
      )
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      render(
        <QueryClientProvider client={client}>
          <BootstrapContext.Provider
            value={{
              bootstrap: bootstrapSchema.parse({ initialized: true }),
              isLoading: false,
              error: null,
              refetch: vi.fn(),
            }}
          >
            <AuthProvider>
              <MemoryRouter>
                <Probe />
              </MemoryRouter>
            </AuthProvider>
          </BootstrapContext.Provider>
        </QueryClientProvider>
      )
      await userEvent.click(
        await screen.findByRole("button", { name: "在浏览器中登录" })
      )
      await waitFor(() => expect(delayed).toBe(true))
      await userEvent.click(screen.getByRole("button", { name: "取消" }))
      expect(logoutCount).toBe(0)
      finish()
      await waitFor(() => {
        expect(logoutCount).toBe(1)
        expect(screen.getByTestId("auth-status")).toHaveTextContent("anonymous")
        expect(getAccessToken()).toBeNull()
        expect(native.clear).toHaveBeenCalledOnce()
      })
      expect(
        screen.getByRole("button", { name: "在浏览器中登录" })
      ).toBeEnabled()
    }
  )
})
