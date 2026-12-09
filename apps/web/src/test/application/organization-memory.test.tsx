import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createMemoryRouter, RouterProvider } from "react-router-dom"
import { describe, expect, it } from "vitest"

import App from "@/App"
import { AppProviders } from "@/app/providers"

import {
  installApiMock,
  json,
  renderApp,
  setupApplicationTests,
} from "./fixture"

describe("organization memory navigation", () => {
  setupApplicationTests()

  it("places organization memory alongside personal memory in member settings", async () => {
    const { fetchMock } = installApiMock({ userOverride: { role: "user" } })
    const defaultFetch = fetchMock.getMockImplementation()
    if (!defaultFetch) throw new Error("Application API mock is missing")
    fetchMock.mockImplementation(async (input, init) => {
      const { pathname } = new URL(String(input), window.location.origin)
      if (pathname === "/api/v1/organization-memory") {
        return json({ success: true, data: { enabled: false, entries: [] } })
      }
      return defaultFetch(input, init)
    })

    const user = userEvent.setup()
    const router = createMemoryRouter(
      [
        {
          path: "*",
          element: (
            <AppProviders>
              <App />
            </AppProviders>
          ),
        },
      ],
      { initialEntries: ["/conversations/c1"] }
    )
    render(<RouterProvider router={router} />)
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })
    expect(
      within(sidebar).queryByRole("link", { name: "组织记忆" })
    ).not.toBeInTheDocument()
    await user.click(within(sidebar).getByRole("button", { name: "林晓" }))
    await user.click(await screen.findByRole("menuitem", { name: "设置" }))
    const settingsSidebar = await screen.findByRole("complementary", {
      name: "LinkSense 设置导航",
    })
    await user.click(
      within(settingsSidebar).getByRole("link", { name: "个性化" })
    )
    expect(
      await screen.findByRole("region", { name: "个人记忆" })
    ).toBeVisible()
    const organizationMemory = await screen.findByRole("region", {
      name: "组织记忆",
    })
    expect(
      await within(organizationMemory).findByText("组织记忆已停用")
    ).toBeVisible()
    expect(
      within(organizationMemory).getByRole("tab", { name: "我的更新请求" })
    ).toBeVisible()
  })

  it("places the administration entry in administrator settings", async () => {
    const { fetchMock } = installApiMock()
    const defaultFetch = fetchMock.getMockImplementation()
    if (!defaultFetch) throw new Error("Application API mock is missing")
    fetchMock.mockImplementation(async (input, init) => {
      const { pathname } = new URL(String(input), window.location.origin)
      if (pathname === "/api/v1/admin/organization-memory") {
        return json({
          success: true,
          data: { enabled: false, entries: [], deletable_entry_ids: [] },
        })
      }
      return defaultFetch(input, init)
    })

    renderApp("/admin/organization-memory")
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 设置导航",
    })
    expect(
      within(sidebar).getByRole("link", { name: "组织记忆" })
    ).toHaveAttribute("aria-current", "page")
    expect(
      await screen.findByRole("switch", { name: "启用组织记忆" })
    ).toBeVisible()
    expect(await screen.findByText("还没有已生效的记忆")).toBeVisible()
  })

  it("keeps ordinary members out of the administration route", async () => {
    const { fetchMock } = installApiMock({ userOverride: { role: "user" } })
    renderApp("/admin/organization-memory")
    expect(
      await screen.findByRole("complementary", { name: "LinkSense 导航" })
    ).toBeVisible()
    expect(
      screen.queryByRole("switch", { name: "启用组织记忆" })
    ).not.toBeInTheDocument()
    expect(
      fetchMock.mock.calls.some(
        ([input]) =>
          new URL(String(input), window.location.origin).pathname ===
          "/api/v1/admin/organization-memory"
      )
    ).toBe(false)
  })
})
