import { act, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import {
  defaultPrivacyMaskingSettings,
  defaultSensitiveDataPreference,
} from "@linksense/shared"
import { describe, expect, it } from "vitest"

import i18n, { setAppLanguage } from "@/i18n"
import {
  chooseSelectOption,
  installApiMock,
  json,
  renderApp,
  setupApplicationTests,
} from "./fixture"

describe("LinkSense desktop editor", () => {
  setupApplicationTests()

  it.each([
    ["/settings/sensitive-data", true],
    ["/settings/sensitive-data", false],
    ["/settings/mask", true],
    ["/settings/mask", false],
  ] as const)(
    "opens %s under the organization policy (enabled: %s)",
    async (path, enabled) => {
      const route = path + "?desktop_settings=1"
      window.history.replaceState(null, "", route)
      window.sessionStorage.setItem("linksense.desktopEditor", "1")
      const { fetchMock } = installApiMock()
      const fallback = fetchMock.getMockImplementation()
      if (!fallback) throw new Error("Missing API fixture")
      fetchMock.mockImplementation(async (input, init) => {
        const { pathname } = new URL(String(input), window.location.origin)
        if (pathname === "/api/v1/me/sensitive-data") {
          return json({
            success: true,
            data: {
              enabled,
              local_models: [],
              system_default_model_id: null,
              preference: defaultSensitiveDataPreference,
            },
          })
        }
        if (pathname === "/api/v1/me/privacy-masking-settings") {
          return json({
            success: true,
            data: { revision: 1, settings: defaultPrivacyMaskingSettings },
          })
        }
        return fallback(input, init)
      })
      renderApp(route)
      expect(
        await screen.findByRole("heading", {
          level: 1,
          name: i18n.t("sensitiveData.title"),
        })
      ).toBeVisible()
      if (enabled) {
        if (path === "/settings/sensitive-data") {
          await userEvent.setup().click(
            await screen.findByRole("tab", {
              name: i18n.t("settings.privacyMaskingSectionSettings"),
            })
          )
        }
        expect(
          await screen.findByRole("switch", {
            name: i18n.t("settings.privacyMaskingEnabled"),
          })
        ).toBeVisible()
      } else {
        expect(
          await screen.findByText(i18n.t("sensitiveData.disabled"))
        ).toBeVisible()
        expect(
          fetchMock.mock.calls.some(([input]) =>
            String(input).includes("/me/privacy-masking-settings")
          )
        ).toBe(false)
      }
    }
  )

  it("asks before leaving a modified security form and keeps the input on cancel", async () => {
    const route = "/settings/security?desktop_settings=1"
    window.history.replaceState(null, "", route)
    window.sessionStorage.setItem("linksense.desktopEditor", "1")
    const { requests } = installApiMock()
    const interaction = userEvent.setup()
    renderApp(route)
    const field = await screen.findByLabelText(/^当前密码\s*\*?$/u)
    const leave = () =>
      window.dispatchEvent(
        new Event("linksense:settings:leave", { cancelable: true })
      )
    const decisions: unknown[] = []
    const record = (event: Event) => {
      if (event instanceof CustomEvent) decisions.push(event.detail)
    }
    window.addEventListener("linksense:settings:decision", record)
    try {
      expect(leave()).toBe(true)
      await interaction.type(field, "x")
      await act(async () => expect(leave()).toBe(false))
      await interaction.click(
        await screen.findByRole("button", { name: "留在此页" })
      )
      expect(field).toHaveValue("x")
      expect(decisions).toEqual([false])
      await act(async () => expect(leave()).toBe(false))
      await interaction.click(
        await screen.findByRole("button", { name: "放弃修改" })
      )
      expect(decisions).toEqual([false, true])
      expect(
        requests.some(({ path }) => path === "/api/v1/auth/change-password")
      ).toBe(false)
    } finally {
      window.removeEventListener("linksense:settings:decision", record)
    }
  })

  it("keeps a plugin credential editor open on cancel without submitting its form", async () => {
    const route = "/settings/credentials?desktop_settings=1"
    window.history.replaceState(null, "", route)
    window.sessionStorage.setItem("linksense.desktopEditor", "1")
    const { requests } = installApiMock()
    const interaction = userEvent.setup()
    renderApp(route)
    await interaction.click(
      await screen.findByRole("button", { name: "新增凭据" })
    )
    const field = screen.getByRole("textbox", { name: "名称" })
    await interaction.type(field, "draft")
    await act(async () => {
      expect(
        window.dispatchEvent(
          new Event("linksense:settings:leave", { cancelable: true })
        )
      ).toBe(false)
    })
    await interaction.click(
      await screen.findByRole("button", { name: "留在此页" })
    )
    expect(field).toHaveValue("draft")
    expect(screen.getByRole("dialog", { name: "新增凭据" })).toBeVisible()
    expect(
      requests.some(
        ({ path, method }) =>
          path === "/api/v1/credentials" && method === "POST"
      )
    ).toBe(false)
  })

  it("loads just the resource, keeping its editor dialog and its own queries", async () => {
    window.sessionStorage.setItem("linksense.desktopEditor", "1")
    const { requests } = installApiMock()
    const interaction = userEvent.setup()
    renderApp("/automations")

    const create = await screen.findByRole("button", { name: "新建自动化" })
    expect(screen.getByRole("main")).toContainElement(create)
    expect(document.querySelector("#app-sidebar")).toBeNull()
    expect(document.querySelector(".mobile-shell-trigger")).toBeNull()
    expect(document.querySelector(".desktop-sidebar-trigger")).toBeNull()
    expect(document.querySelector(".sidebar-resize-handle")).toBeNull()
    expect(screen.queryByRole("contentinfo")).not.toBeInTheDocument()
    await waitFor(() => {
      expect(requests.some(({ path }) => path === "/api/v1/automations")).toBe(
        true
      )
    })
    for (const path of [
      "/api/v1/projects",
      "/api/v1/conversations",
      "/api/v1/automations/completion-notifications",
      "/api/v1/me/model-preference",
    ]) {
      expect(
        requests.some((request) => request.path === path),
        path
      ).toBe(false)
    }

    await interaction.click(create)
    expect(
      await screen.findByRole("dialog", { name: "新建自动化" })
    ).toBeVisible()
    await waitFor(() => {
      expect(
        requests.some(({ path }) => path === "/api/v1/me/model-preference")
      ).toBe(true)
    })
  })

  it.each([
    ["/automations?desktop_settings=1", "0"],
    ["/capabilities?section=application&app_scope=sites", null],
    ["/conversations/new", "1"],
    ["/knowledge-bases/unknown/not-a-route", "1"],
  ])("keeps Web navigation outside editor mode on %s", async (path, marker) => {
    if (marker) window.sessionStorage.setItem("linksense.desktopEditor", marker)
    installApiMock()
    renderApp(path)
    expect(
      await screen.findByRole("complementary", { name: "LinkSense 导航" })
    ).toBeVisible()
    expect(document.querySelector(".mobile-shell-trigger")).toBeInTheDocument()
  })

  it("keeps the launch language during profile refresh and respects a later explicit language change", async () => {
    const route = "/settings/general?desktop_settings=1"
    window.history.replaceState(null, "", route)
    window.sessionStorage.setItem("linksense.desktopEditor", "1")
    window.localStorage.setItem("linksense.language", "en-US")
    const { requests } = installApiMock({ initialLanguage: "zh-CN" })
    renderApp(route)

    await screen.findByRole("heading", { name: "General" })
    expect(window.localStorage.getItem("linksense.language")).toBe("en-US")
    const writes = () =>
      requests.filter(
        ({ path, method }) => path === "/api/v1/me" && method === "PATCH"
      )
    expect(writes()).toHaveLength(0)

    await chooseSelectOption(userEvent.setup(), "Interface language", "日本語")
    await waitFor(() => expect(document.documentElement.lang).toBe("ja-JP"))
    await act(async () => setAppLanguage("zh-CN"))
    expect(document.documentElement.lang).toBe("ja-JP")
    expect(window.localStorage.getItem("linksense.language")).toBe("ja-JP")
    expect(writes()).toHaveLength(1)
    expect(writes()[0]?.body).toEqual({ preferred_locale: "ja-JP" })
  })

  it("restores the account language on ordinary Web resource pages", async () => {
    window.history.replaceState(null, "", "/automations")
    window.localStorage.setItem("linksense.language", "en-US")
    installApiMock({ initialLanguage: "zh-CN" })
    renderApp("/automations")
    expect(
      await screen.findByRole("button", { name: "新建自动化" })
    ).toBeVisible()
    expect(window.localStorage.getItem("linksense.language")).toBe("zh-CN")
  })
})
