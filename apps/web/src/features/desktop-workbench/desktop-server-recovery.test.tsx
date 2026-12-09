import { supportedLocales } from "@linksense/shared"
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import {
  canChangeDesktopServer,
  initializeDesktopHost,
} from "@/adapters/desktop/desktop-adapter"
import {
  ApiError,
  DESKTOP_CREDENTIAL_STORE_UNAVAILABLE,
  DESKTOP_SERVER_PROFILE_INVALID,
} from "@/api/client"
import { bootstrapSchema } from "@/api/contracts"
import { AuthContext } from "@/app/auth-state"
import { BootstrapContext } from "@/app/bootstrap-state"
import { BootstrapGate, PublicAuthRoute } from "@/app/route-guards"
import i18n from "@/i18n"

const native = vi.hoisted(() => ({ changeServer: vi.fn() }))
const origin = "https://fixed.example.test"

vi.mock("mygo-runtime", () => ({ isMyGo: () => true }))
vi.mock("@/adapters/desktop/mygo", () => ({
  Desktop: {
    info: () => ({
      bridgeVersion: 1,
      serverUrl: origin,
      platform: "darwin",
      version: "1.0.0",
      desktopWorkbench: true,
    }),
    notificationsSupported: () => false,
    changeServer: native.changeServer,
  },
  events: { desktopNavigate: { on: () => () => undefined } },
}))

const bootstrap = bootstrapSchema.parse({ initialized: true })

beforeEach(async () => {
  native.changeServer.mockReset().mockResolvedValue(undefined)
  await initializeDesktopHost()
  await i18n.changeLanguage("en-US")
})

afterEach(cleanup)

function renderRecovery(
  reason: "bootstrap" | "restore" | "outage" | "credential-store"
) {
  const restoring = reason === "restore"
  const unavailable = reason === "outage"
  const errorCode = unavailable
    ? "NETWORK_UNAVAILABLE"
    : reason === "credential-store"
      ? DESKTOP_CREDENTIAL_STORE_UNAVAILABLE
      : DESKTOP_SERVER_PROFILE_INVALID
  const retry = vi.fn()
  render(
    <BootstrapContext.Provider
      value={{
        bootstrap: unavailable ? undefined : bootstrap,
        isLoading: false,
        error: restoring
          ? null
          : new ApiError({
              status: unavailable ? 0 : 409,
              errorCode,
            }),
        refetch: retry,
      }}
    >
      <AuthContext.Provider
        value={{
          status: restoring ? "error" : "anonymous",
          user: null,
          acceptSession: vi.fn(),
          refreshUser: vi.fn(),
          signOut: vi.fn(),
          retryRestore: retry,
          desktopRestoreErrorCode: restoring
            ? DESKTOP_SERVER_PROFILE_INVALID
            : undefined,
          desktopOfflineSuppressed: true,
        }}
      >
        <MemoryRouter initialEntries={["/login"]}>
          <Routes>
            <Route element={<BootstrapGate />}>
              <Route element={<PublicAuthRoute />}>
                <Route path="/login" element={<p>Sign-in fixture</p>} />
              </Route>
            </Route>
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </BootstrapContext.Provider>
  )
  return retry
}

it.each(["bootstrap", "restore"] as const)(
  "offers reconfirmation at the fixed address after instance rejection during %s",
  async (reason) => {
    const user = userEvent.setup()
    renderRecovery(reason)

    expect(canChangeDesktopServer()).toBe(false)
    expect(screen.getByRole("alert")).toHaveTextContent(
      i18n.t("desktopWorkbench.serverRecovery.fixedProfileInvalid")
    )
    expect(screen.getByText(origin)).toBeVisible()
    expect(screen.queryByRole("button", { name: "Change server address" })).toBeNull()
    expect(native.changeServer).not.toHaveBeenCalled()
    await user.click(screen.getByRole("button", { name: "Confirm server connection" }))
    expect(native.changeServer).toHaveBeenCalledExactlyOnceWith()
  }
)

it("offers only retry when the fixed address is temporarily unreachable", async () => {
  const user = userEvent.setup()
  const retry = renderRecovery("outage")

  expect(screen.queryByRole("button", { name: "Confirm server connection" })).toBeNull()
  expect(screen.queryByText(origin)).toBeNull()
  await user.click(screen.getByRole("button", { name: "Retry" }))
  expect(retry).toHaveBeenCalledOnce()
  expect(native.changeServer).not.toHaveBeenCalled()
})

it("shows the storage failure even when bootstrap has cached data", async () => {
  const user = userEvent.setup()
  const retry = renderRecovery("credential-store")

  expect(screen.queryByText("Sign-in fixture")).not.toBeInTheDocument()
  expect(screen.getByRole("alert")).toHaveTextContent(
    i18n.t("desktopLogin.credentialRestoreFailedDescription")
  )
  await user.click(screen.getByRole("button", { name: "Retry" }))
  expect(retry).toHaveBeenCalledOnce()
})

it("provides distinct recovery instructions and actions in every locale", async () => {
  for (const key of [
    "desktopWorkbench.serverRecovery.fixedProfileInvalid",
    "desktopWorkbench.serverRecovery.reconnect",
  ]) {
    const translations = supportedLocales.map((locale) =>
      i18n.getResource(locale, "translation", key)
    )
    for (const translation of translations) expect(translation).toEqual(expect.any(String))
    expect(new Set(translations).size).toBe(supportedLocales.length)
    await i18n.changeLanguage("xx")
    expect(i18n.t(key)).toBe(i18n.getResource("zh-CN", "translation", key))
  }
})
