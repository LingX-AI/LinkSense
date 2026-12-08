import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { expect, it, vi } from "vitest"
import { browserExtensionRequest } from "@/features/browser-use/bridge"
import { installApiMock, renderApp, setupApplicationTests } from "./fixture"

vi.mock("@/features/browser-use/bridge", () => ({
  browserExtensionRequest: vi.fn(),
}))
vi.mock("@/features/browser-use/browser-support", () => ({
  browserUseBrowser: () => "chrome",
}))
setupApplicationTests()

it("offers setup when the local browser tool reports not connected in the latest turn", async () => {
  vi.mocked(browserExtensionRequest).mockResolvedValue({ detected: false })
  installApiMock({
    conversationOverride: {
      messages: [
        {
          id: "runtime-request",
          role: "user",
          content: "打开我登录的后台",
          turn_id: "turn-runtime",
        },
      ],
      turns: [{ id: "turn-runtime", status: "completed" }],
      running_turn: null,
      events: [
        {
          id: "event-runtime",
          type: "item/completed",
          turn_id: "turn-runtime",
          created_at: "2026-12-08T00:00:00.000Z",
          sequence_no: 1,
          payload: {
            schema_version: 2,
            source: "codex_app_server",
            method: "item/completed",
            params: {
              threadId: "thread-1",
              turnId: "turn-runtime",
              item: {
                type: "mcpToolCall",
                id: "browser-call",
                server: "linksense_core",
                tool: "browser_use",
                status: "failed",
                browserUseFailureCode: "BROWSER_USE_NOT_CONNECTED",
              },
            },
          },
        },
      ],
    },
  })
  renderApp("/conversations/c1")
  expect(await screen.findByRole("link", { name: "前往安装" })).toBeVisible()
})

it("opens Browser Use settings from a browser request, focuses and scrolls to the section, then returns to the same chat", async () => {
  vi.mocked(browserExtensionRequest).mockResolvedValue({ detected: false })
  const { requests } = installApiMock({
    conversationOverride: {
      messages: [
        {
          id: "browser-request",
          role: "user",
          content: "用我的浏览器打开公司 OA",
          selected_capabilities: [
            {
              id: "builtin:capability:linksense-local-browser",
              name: "linksense-local-browser",
              type: "skill",
            },
          ],
        },
      ],
    },
  })
  renderApp("/conversations/c1")
  const link = await screen.findByRole("link", { name: "前往安装" })
  await userEvent.click(link)
  const section = await screen.findByRole("region", {
    name: "Browser Use",
  })
  expect(section).toHaveFocus()
  expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({
    block: "start",
    behavior: "instant",
  })
  expect(screen.getByRole("link", { name: "返回 LinkSense" })).toHaveAttribute(
    "href",
    "/conversations/c1"
  )
  await userEvent.click(screen.getByRole("link", { name: "返回 LinkSense" }))
  await screen.findByRole("heading", { name: "活动风险评估" })
  await waitFor(() =>
    expect(
      screen.queryByRole("link", { name: "前往安装" })
    ).not.toBeInTheDocument()
  )
  expect(
    requests.some(
      (request) => request.method === "POST" && request.path.endsWith("/turns")
    )
  ).toBe(false)
})
