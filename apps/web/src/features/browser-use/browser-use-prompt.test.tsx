import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { I18nextProvider } from "react-i18next"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import i18n, { supportedLanguages } from "@/i18n"
import { browserExtensionRequest } from "./bridge"
import { browserExtensionConnectionKey } from "./extension-state"
import { BrowserUsePrompt } from "./browser-use-prompt"
import { browserUseMessages } from "./messages"
import { browserUseBrowser } from "./browser-support"

vi.mock("./bridge", () => ({ browserExtensionRequest: vi.fn() }))
vi.mock("./browser-support", () => ({
  browserUseBrowser: vi.fn(() => "chrome"),
}))
beforeEach(async () => {
  vi.resetAllMocks()
  vi.mocked(browserUseBrowser).mockReturnValue("chrome")
  sessionStorage.clear()
  await i18n.changeLanguage("zh-CN")
  vi.mocked(browserExtensionRequest).mockResolvedValue({ detected: false })
})
afterEach(cleanup)

type Messages = Parameters<typeof BrowserUsePrompt>[0]["messages"]
const selectedBrowserUse = {
  id: "builtin:capability:linksense-local-browser",
  name: "linksense-local-browser",
  type: "skill" as const,
}
const browserRequest: Messages = [
  {
    id: "message-1",
    role: "user",
    content: "用我的浏览器打开公司 OA 后台",
    selected_capabilities: [selectedBrowserUse],
  },
]
const ordinaryRequest: Messages = [
  {
    id: "message-ordinary",
    role: "user",
    content: "google 搜搜看看 guygubaby",
  },
]

function Destination() {
  const location = useLocation()
  return (
    <output>
      {JSON.stringify({ hash: location.hash, state: location.state })}
    </output>
  )
}

function show({
  messages = browserRequest,
  userId = "user-1",
  extension = { detected: false } as Awaited<
    ReturnType<typeof browserExtensionRequest>
  > | null,
  live = extension ?? { detected: false },
  runtimeSetupRequired = false,
}: {
  messages?: Messages
  userId?: string
  extension?: Awaited<ReturnType<typeof browserExtensionRequest>> | null
  live?: Awaited<ReturnType<typeof browserExtensionRequest>>
  runtimeSetupRequired?: boolean
} = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(browserExtensionConnectionKey(userId), extension)
  vi.mocked(browserExtensionRequest).mockResolvedValue(live)
  const tree = (nextMessages: Messages) => (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/conversations/task-1?view=chat"]}>
          <Routes>
            <Route
              path="/conversations/:id"
              element={
                <>
                  <input aria-label="Draft" autoFocus />
                  <BrowserUsePrompt
                    userId={userId}
                    messages={nextMessages}
                    runtimeSetupRequired={runtimeSetupRequired}
                  />
                </>
              }
            />
            <Route path="/settings/general" element={<Destination />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>
  )
  const view = render(tree(messages))
  return {
    client,
    ...view,
    updateMessages: (next: Messages) => view.rerender(tree(next)),
  }
}

it("never checks the extension in an unsupported browser even when the message selected Browser Use", () => {
  vi.mocked(browserUseBrowser).mockReturnValue(null)
  show()
  expect(browserExtensionRequest).not.toHaveBeenCalled()
  expect(screen.queryByText("Browser Use")).not.toBeInTheDocument()
})

it("does not check without a manual selection or runtime failure", async () => {
  show({ messages: ordinaryRequest })
  expect(browserExtensionRequest).not.toHaveBeenCalled()
  expect(screen.queryByText("Browser Use")).not.toBeInTheDocument()
})

it("does not check an unsent or optimistic message", () => {
  show({
    messages: [{ ...browserRequest[0], delivery_status: "sending" }],
  })
  expect(browserExtensionRequest).not.toHaveBeenCalled()
  cleanup()
  show({
    messages: [{ ...browserRequest[0], id: "optimistic-1" }],
  })
  expect(browserExtensionRequest).not.toHaveBeenCalled()
})

it("offers installation for a manually selected Browser Use skill without an API request", async () => {
  show()
  expect(await screen.findByRole("link", { name: "前往安装" })).toBeVisible()
  expect(browserExtensionRequest).toHaveBeenCalledExactlyOnceWith(
    "detect",
    undefined,
    { owner_id: "user-1", signal: expect.any(AbortSignal) }
  )
  expect(
    screen.getByText(browserUseMessages["zh-CN"].setupMissing)
  ).toBeVisible()
})

it("triggers for a manually selected Browser Use skill even without text", async () => {
  show({
    messages: [{ ...browserRequest[0], content: "" }],
  })
  expect(await screen.findByRole("link", { name: "前往安装" })).toBeVisible()
})

it("triggers on a runtime not-connected outcome for the latest turn", async () => {
  show({ messages: ordinaryRequest, runtimeSetupRequired: true })
  expect(await screen.findByRole("link", { name: "前往安装" })).toBeVisible()
})

it("hides the guide when the live check finds a connected browser", async () => {
  const { client } = show({
    extension: { detected: true, pairing_mode: "connected" },
  })
  await waitFor(() =>
    expect(
      client.getQueryData(browserExtensionConnectionKey("user-1"))
    ).toEqual({ detected: true, pairing_mode: "connected" })
  )
  expect(browserExtensionRequest).not.toHaveBeenCalled()
  expect(screen.queryByText("Browser Use")).not.toBeInTheDocument()
})

it("uses a fresh detect and hides when the browser is already connected", async () => {
  const { client } = show({
    extension: { detected: false },
    live: { detected: true, pairing_mode: "connected" },
  })
  await waitFor(() =>
    expect(
      client.getQueryData(browserExtensionConnectionKey("user-1"))
    ).toEqual({ detected: true, pairing_mode: "connected" })
  )
  expect(screen.queryByText("Browser Use")).not.toBeInTheDocument()
})

it.each(["pending", "blocked", "reconnecting"] as const)(
  "offers connection for a browser in %s state",
  async (pairing_mode) => {
    show({
      extension: { detected: true, pairing_mode },
    })
    expect(await screen.findByRole("link", { name: "前往连接" })).toBeVisible()
    expect(
      screen.getByText(browserUseMessages["zh-CN"].setupDisconnected)
    ).toBeVisible()
  }
)

it("offers installation without stealing composer focus and links directly to settings with a return path", async () => {
  show()
  const link = await screen.findByRole("link", { name: "前往安装" })
  expect(link).toHaveAttribute("href", "/settings/general#browser-extension")
  expect(screen.getByRole("textbox", { name: "Draft" })).toHaveFocus()
  expect(
    screen.getByText(browserUseMessages["zh-CN"].setupMissing)
  ).toBeVisible()
  await userEvent.click(link)
  expect(screen.getByRole("status")).toHaveTextContent(
    '"hash":"#browser-extension"'
  )
  expect(screen.getByRole("status")).toHaveTextContent(
    '"settingsReturnTo":"/conversations/task-1?view=chat"'
  )
})

it("does not re-check on assistant streaming, extension polling or refocus; each selected message checks once", async () => {
  const { client, updateMessages } = show()
  await screen.findByRole("link", { name: "前往安装" })
  for (let index = 0; index < 4; index++) {
    updateMessages([
      ...browserRequest,
      {
        id: "reply",
        role: "assistant",
        content: "Searching".repeat(index + 1),
      },
    ])
    act(() =>
      client.setQueryData(browserExtensionConnectionKey("user-1"), {
        detected: false,
      })
    )
  }
  act(() => window.dispatchEvent(new Event("focus")))
  expect(browserExtensionRequest).toHaveBeenCalledTimes(1)
  vi.mocked(browserExtensionRequest).mockResolvedValue({ detected: false })
  updateMessages([
    ...browserRequest,
    {
      id: "next-request",
      role: "user",
      content: "用我的 Chrome 打开我登录的后台",
      selected_capabilities: [selectedBrowserUse],
    },
  ])
  await waitFor(() => expect(browserExtensionRequest).toHaveBeenCalledTimes(2))
  expect(await screen.findByRole("link", { name: "前往安装" })).toBeVisible()
})

it("silently skips a failed detection without repeated requests or error UI", async () => {
  vi.mocked(browserExtensionRequest).mockRejectedValue(new Error("unavailable"))
  show()
  await waitFor(() => expect(browserExtensionRequest).toHaveBeenCalledTimes(1))
  act(() => window.dispatchEvent(new Event("focus")))
  expect(browserExtensionRequest).toHaveBeenCalledTimes(1)
  expect(screen.queryByText("Browser Use")).not.toBeInTheDocument()
  expect(screen.queryByRole("alert")).not.toBeInTheDocument()
})

it("remembers dismissal for this account and browser session and stops checks", async () => {
  const page = show()
  await userEvent.click(await screen.findByRole("button", { name: "暂不需要" }))
  expect(screen.queryByText("Browser Use")).not.toBeInTheDocument()
  page.unmount()
  const reopened = show()
  expect(browserExtensionRequest).toHaveBeenCalledTimes(1)
  expect(screen.queryByText("Browser Use")).not.toBeInTheDocument()
  reopened.unmount()
  show({ userId: "user-2" })
  expect(await screen.findByRole("link", { name: "前往安装" })).toBeVisible()
  expect(browserExtensionRequest).toHaveBeenCalledTimes(2)
})

it("keeps a reopenable trigger after clicking the composer", async () => {
  show()
  await screen.findByRole("link", { name: "前往安装" })
  await userEvent.click(screen.getByRole("textbox", { name: "Draft" }))
  await waitFor(() =>
    expect(
      screen.queryByRole("link", { name: "前往安装" })
    ).not.toBeInTheDocument()
  )
  const trigger = screen.getByRole("button", { name: "Browser Use" })
  expect(trigger).toHaveAttribute("aria-expanded", "false")
  await userEvent.click(trigger)
  expect(await screen.findByRole("link", { name: "前往安装" })).toBeVisible()
})

it("ignores legacy dismissal flags that also recorded accidental outside clicks", async () => {
  sessionStorage.setItem(
    "linksense.browser-use.prompt-dismissed:user-1",
    "true"
  )
  show()
  expect(await screen.findByRole("link", { name: "前往安装" })).toBeVisible()
  expect(browserExtensionRequest).toHaveBeenCalledTimes(1)
})

it("collapses with Escape while the composer retains focus and the trigger remains available", async () => {
  show()
  await screen.findByRole("link", { name: "前往安装" })
  await userEvent.keyboard("{Escape}")
  await waitFor(() =>
    expect(
      screen.queryByRole("link", { name: "前往安装" })
    ).not.toBeInTheDocument()
  )
  expect(screen.getByRole("button", { name: "Browser Use" })).toHaveAttribute(
    "aria-expanded",
    "false"
  )
  expect(screen.getByRole("textbox", { name: "Draft" })).toHaveFocus()
})

it.each([...supportedLanguages, "de-DE"])(
  "renders the contextual guide in %s with Chinese fallback",
  async (language) => {
    await i18n.changeLanguage(language)
    const messages =
      browserUseMessages[
        supportedLanguages.find((locale) => locale === language) ?? "zh-CN"
      ]
    show()
    expect(
      await screen.findByRole("link", { name: messages.setupInstall })
    ).toBeVisible()
    expect(screen.getByText(messages.setupTitle)).toBeVisible()
    expect(screen.getByText(messages.setupMissing)).toBeVisible()
  }
)
