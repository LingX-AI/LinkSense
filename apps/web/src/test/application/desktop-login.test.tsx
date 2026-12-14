import { desktopLoginRedirectUri, supportedLocales } from "@linksense/shared"
import { act, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { beginLoginSession } from "@/api/session"
import i18n from "@/i18n"
import { installApiMock, renderApp, setupApplicationTests } from "./fixture"

const request = {
  redirect_uri: desktopLoginRedirectUri,
  state: "s".repeat(43),
  code_challenge: "c".repeat(43),
  code_challenge_method: "S256",
}
const destination = "/desktop/authorize?" + new URLSearchParams(request)

function prepareBrowser(signedIn = true) {
  const replace = vi.fn()
  vi.stubGlobal("location", {
    origin: window.location.origin,
    href: window.location.href,
    replace,
  })
  const { fetchMock } = installApiMock({ refreshFails: !signedIn })
  const fallback = fetchMock.getMockImplementation()
  if (!fallback) throw new Error("Missing API fixture")
  const authorize = vi.fn<(init?: RequestInit) => Promise<Response>>(async () =>
    Response.json({ success: true, data: { code: "a".repeat(43) } })
  )
  fetchMock.mockImplementation((url, init) =>
    new URL(String(url), window.location.origin).pathname ===
    "/api/v1/auth/desktop/authorize"
      ? authorize(init)
      : fallback(url, init)
  )
  return { authorize, replace }
}

describe("Desktop sign-in route", () => {
  setupApplicationTests()

  it("keeps the PKCE request through password sign-in and requires explicit approval", async () => {
    const { authorize, replace } = prepareBrowser(false)
    renderApp(destination)
    const interaction = userEvent.setup()
    await interaction.type(
      await screen.findByRole("textbox", { name: "邮箱" }),
      "person@example.com"
    )
    await interaction.type(screen.getByLabelText(/^密码\s*\*?$/u), "Password1!")
    await interaction.click(screen.getByRole("button", { name: "登录" }))
    const confirm = await screen.findByRole("button", { name: "允许登录" })
    expect(screen.getByText("lin@example.com")).toBeVisible()
    expect(screen.getByText(window.location.origin)).toBeVisible()
    expect(authorize).not.toHaveBeenCalled()
    await interaction.click(confirm)
    await waitFor(() => expect(replace).toHaveBeenCalledOnce())
    expect(authorize).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ method: "POST", body: JSON.stringify(request) })
    )
    const callback = new URL(replace.mock.calls[0][0])
    expect(callback.href.split("?")[0]).toBe(desktopLoginRedirectUri)
    expect(Object.fromEntries(callback.searchParams)).toEqual({
      state: request.state,
      code: "a".repeat(43),
    })
    expect(
      await screen.findByRole("link", { name: "返回桌面应用" })
    ).toHaveAttribute("referrerpolicy", "no-referrer")
  })

  it("can cancel without requesting a code or exposing session credentials", async () => {
    const { authorize, replace } = prepareBrowser()
    renderApp(destination)
    await userEvent.click(await screen.findByRole("button", { name: "取消" }))
    expect(authorize).not.toHaveBeenCalled()
    expect(replace).toHaveBeenCalledExactlyOnceWith(
      desktopLoginRedirectUri + "?error=access_denied&state=" + request.state
    )
    expect(screen.getByText("已取消桌面登录。")).toBeVisible()
  })

  it("rejects ambiguous requests before authentication or authorization", async () => {
    const { authorize, replace } = prepareBrowser(false)
    renderApp(destination + "&state=extra")
    expect(await screen.findByRole("alert")).toHaveTextContent("登录请求无效")
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument()
    expect(authorize).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
  })

  it("discards an outstanding authorization if the browser login changes", async () => {
    const { authorize, replace } = prepareBrowser()
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => {
      finish = resolve
    })
    authorize.mockReturnValueOnce(pending)
    renderApp(destination)
    const confirm = await screen.findByRole("button", { name: "允许登录" })
    await userEvent.click(confirm)
    expect(confirm).toBeDisabled()
    expect(authorize).toHaveBeenCalledOnce()
    await act(async () => {
      beginLoginSession("sign-in")
      finish(Response.json({ success: true, data: { code: "c".repeat(43) } }))
      await pending
    })
    expect(replace).not.toHaveBeenCalled()
    expect(screen.getByRole("button", { name: "允许登录" })).toBeEnabled()
  })

  it("rejects an invalid authorization response and retries only after another click", async () => {
    const { authorize, replace } = prepareBrowser()
    authorize.mockResolvedValueOnce(
      Response.json({ success: true, data: { code: "invalid" } })
    )
    renderApp(destination)
    await userEvent.click(
      await screen.findByRole("button", { name: "允许登录" })
    )
    expect(await screen.findByRole("alert")).toBeVisible()
    expect(replace).not.toHaveBeenCalled()
    expect(authorize).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole("button", { name: "重试" }))
    await waitFor(() => expect(replace).toHaveBeenCalledOnce())
    expect(authorize).toHaveBeenCalledTimes(2)
  })

  it.each(supportedLocales)(
    "provides desktop authorization copy in %s",
    (locale) => {
      const fallback = i18n.getResource("zh-CN", "translation", "desktopLogin")
      const copy = i18n.getResource(locale, "translation", "desktopLogin")
      expect(Object.keys(copy).sort()).toEqual(Object.keys(fallback).sort())
      for (const key of Object.keys(fallback)) {
        expect(copy[key].trim()).not.toBe("")
        expect(i18n.t(`desktopLogin.${key}`, { lng: "de-DE" })).toBe(
          fallback[key]
        )
      }
    }
  )
})
