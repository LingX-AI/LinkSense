import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { supportedLocales, type DesktopRemoteStatus } from "@linksense/shared"

import { ApiError } from "@/api/client"
import { beginLoginSession, getLoginSessionBoundary } from "@/api/session"
import i18n from "@/i18n"

import { DesktopRemoteControl } from "./desktop-remote-control"
import DesktopRemotePage from "./desktop-remote-page"
import { desktopRemoteMessages } from "./messages"

const fake = vi.hoisted(() => ({
  api: vi.fn(),
  openExternal: vi.fn(),
  server: vi.fn(),
  get: vi.fn(),
  enable: vi.fn(),
  disable: vi.fn(),
  copy: vi.fn(),
}))

vi.mock("@/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/client")>()),
  apiRequest: fake.api,
}))
vi.mock("@/app/auth-state", () => ({
  useAuth: () => ({ user: { id: "signed-in" } }),
}))
vi.mock("@/adapters/desktop/mygo", () => ({
  Desktop: {
    getRemoteControl: fake.get,
    enableRemoteControl: fake.enable,
    disableRemoteControl: fake.disable,
  },
}))
vi.mock("@/adapters/desktop/desktop-adapter", () => ({
  getDesktopServerUrl: fake.server,
  openDesktopExternal: fake.openExternal,
}))
vi.mock("@/lib/clipboard", () => ({
  copyTextToClipboard: fake.copy,
}))
vi.mock("qrcode.react", () => ({
  QRCodeSVG: ({
    value,
    "aria-label": label,
  }: {
    value: string
    "aria-label": string
  }) => <svg role="img" aria-label={label} data-value={value} />,
}))

const connection = {
  id: "9d209db9-a35f-4c88-9c4b-407a6aa11eab",
  platform: "darwin",
  folder_name: "Reports",
} as const
const task = {
  thread_id: "6afa804f-689b-4625-8ea8-ed907d8871d5",
  turn_id: "turn-1",
  status: "running",
} as const
const connected = { connection, task: null, request: null }
let remote: DesktopRemoteStatus
let cache: QueryClient

function mount(element: React.ReactElement) {
  return render(
    <QueryClientProvider client={cache}>{element}</QueryClientProvider>
  )
}

function refetchRemote() {
  return act(async () => {
    await cache.refetchQueries({ queryKey: ["desktop-remote", "connection"] })
  })
}

beforeEach(async () => {
  vi.resetAllMocks()
  await i18n.changeLanguage("en-US")
  fake.server.mockReturnValue("https://desktop-remote.example.test")
  remote = connected
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  fake.api.mockImplementation(async (path, { method } = {}) => {
    if (path === "/desktop/remote/connection") return remote
    if (path === "/me/model-preference") {
      return {
        models: [
          {
            id: "model-1",
            display_name: "Example model",
            enabled: true,
            default_reasoning_effort: "medium",
          },
        ],
        default_model: "model-1",
      }
    }
    if (path === "/desktop/remote/commands" && method === "POST") {
      return remote
    }
    throw new Error(`Unexpected request ${path}`)
  })
})

afterEach(() => {
  cleanup()
  cache.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("Web desktop control", () => {
  it("waits for desktop opt-in before requesting a model or offering task execution", async () => {
    remote = { connection: null, task: null, request: null }
    mount(<DesktopRemotePage />)
    expect(await screen.findByText("No computer connected")).toBeVisible()
    expect(screen.queryByRole("button", { name: "Start task" })).toBeNull()
    expect(fake.api).toHaveBeenCalledTimes(1)
  })

  it("checks for a computer on demand and offers recovery after connection loss", async () => {
    remote = { connection: null, task: null, request: null }
    const user = userEvent.setup()
    mount(<DesktopRemotePage />)
    expect(await screen.findByText("No computer connected")).toBeVisible()
    const check = screen.getByRole("button", { name: "Check connection" })

    remote = connected
    await user.click(check)
    expect(await screen.findByText("Reports")).toBeVisible()
    expect(
      screen.getByRole("textbox", { name: "Task instructions" })
    ).toBeVisible()

    fake.api.mockRejectedValueOnce(new TypeError("connection lost"))
    await user.click(check)
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Desktop control is unavailable"
    )
    expect(screen.queryByRole("button", { name: "Start task" })).toBeNull()
    await user.click(check)
    expect(await screen.findByText("Reports")).toBeVisible()
  })

  it("loads status and submits tasks without static AbortSignal methods", async () => {
    vi.stubGlobal(
      "AbortSignal",
      new Proxy(AbortSignal, {
        get(target, property, receiver) {
          if (property === "any" || property === "timeout") return undefined
          return Reflect.get(target, property, receiver)
        },
      })
    )
    mount(<DesktopRemotePage />)
    const prompt = await screen.findByRole("textbox", {
      name: "Task instructions",
    })
    fireEvent.change(prompt, { target: { value: "Review the folder" } })
    const start = screen.getByRole("button", { name: "Start task" })
    await waitFor(() => expect(start).toBeEnabled())
    fireEvent.click(start)
    await waitFor(() =>
      expect(fake.api).toHaveBeenCalledWith(
        "/desktop/remote/commands",
        expect.objectContaining({
          method: "POST",
          signal: expect.any(AbortSignal),
        })
      )
    )
  })

  it("starts once and supports stopping and continuing the remote task", async () => {
    const user = userEvent.setup()
    fake.api.mockImplementation(async (path, options = {}) => {
      if (path === "/desktop/remote/connection") return remote
      if (path === "/me/model-preference") {
        return {
          default_model: "model-1",
          models: [
            { id: "model-1", display_name: "Example model", enabled: true },
          ],
        }
      }
      const { command } = options.body
      remote = {
        connection,
        task:
          command.kind === "stop" ? { ...task, status: "interrupted" } : task,
        request: { id: command.id, status: "accepted" },
      }
      return remote
    })
    mount(<DesktopRemotePage />)
    const prompt = await screen.findByRole("textbox", {
      name: "Task instructions",
    })
    await user.type(prompt, "Summarize the visible reports")
    const start = screen.getByRole("button", { name: "Start task" })
    await waitFor(() => expect(start).toBeEnabled())
    act(() => {
      start.click()
      start.click()
    })
    expect(await screen.findByText("Running on the computer")).toBeVisible()
    await user.click(screen.getByRole("button", { name: "Stop task" }))
    expect(await screen.findByText("Stopped")).toBeVisible()
    const nextPrompt = screen.getByRole("textbox", {
      name: "Task instructions",
    })
    expect(nextPrompt).toHaveValue("")
    await user.type(nextPrompt, "Make it shorter")
    await user.click(screen.getByRole("button", { name: "Continue task" }))
    await waitFor(() =>
      expect(screen.getByText("Running on the computer")).toBeVisible()
    )
    const posts = fake.api.mock.calls.filter(
      ([, options]) => options?.method === "POST"
    )
    expect(posts.map(([, options]) => options.body.command.kind)).toEqual([
      "start",
      "stop",
      "continue",
    ])
    expect(posts[1]?.[1].body.command).toMatchObject({
      thread_id: task.thread_id,
      turn_id: task.turn_id,
    })
    expect(posts[2]?.[1].body.command).toMatchObject({
      thread_id: task.thread_id,
      prompt: "Make it shorter",
    })
  })

  it("keeps the draft and does not resend after losing a submission response", async () => {
    const priorApi = fake.api.getMockImplementation()
    fake.api.mockImplementation((path, options) =>
      options.method === "POST"
        ? Promise.reject(new TypeError("disconnected"))
        : priorApi?.(path, options)
    )
    mount(<DesktopRemotePage />)
    const prompt = await screen.findByRole("textbox", {
      name: "Task instructions",
    })
    fireEvent.change(prompt, { target: { value: "Review the folder" } })
    const start = screen.getByRole("button", { name: "Start task" })
    await waitFor(() => expect(start).toBeEnabled())
    fireEvent.click(start)
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t confirm the request"
    )
    expect(prompt).toHaveValue("Review the folder")
    expect(start).toBeDisabled()
    const posts = fake.api.mock.calls.filter(
      ([, options]) => options?.method === "POST"
    )
    expect(posts).toHaveLength(1)
    const id = posts[0]?.[1].body.command.id
    remote = { connection, task, request: { id, status: "accepted" } }
    await refetchRemote()
    expect(await screen.findByText("Running on the computer")).toBeVisible()
    expect(screen.queryByText(/Couldn’t confirm the request/u)).toBeNull()
  })

  it.each(["accepted", "failed"] as const)(
    "locks commands after reload until the unknown request becomes %s",
    async (terminalStatus) => {
      const id = "3183167f-42a6-4d8d-a9f6-fe034223e49e"
      remote = { ...connected, request: { id, status: "unknown" } }
      mount(<DesktopRemotePage />)

      const alert = await screen.findByRole("alert")
      expect(alert).toHaveTextContent("Couldn’t confirm the request")
      const prompt = await screen.findByRole("textbox", {
        name: "Task instructions",
      })
      expect(prompt).toHaveAttribute("readonly")

      remote = { ...connected, request: { id, status: terminalStatus } }
      await refetchRemote()
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
      expect(prompt).not.toHaveAttribute("readonly")
      expect(
        fake.api.mock.calls.some(([, options]) => options?.method === "POST")
      ).toBe(false)
    }
  )

  it("unlocks only the checked request on its desktop connection", async () => {
    const id = "3183167f-42a6-4d8d-a9f6-fe034223e49e"
    remote = { connection, task, request: { id, status: "unknown" } }
    const user = userEvent.setup()
    mount(<DesktopRemotePage />)

    const stop = await screen.findByRole("button", { name: "Stop task" })
    expect(stop).toBeDisabled()
    await user.click(
      screen.getByRole("button", { name: "I’ve checked the computer" })
    )
    expect(stop).toBeEnabled()
    await refetchRemote()
    expect(stop).toBeEnabled()

    remote = {
      connection: { ...connection, id: "962a503d-3c09-4f94-a90b-a2d21dd38966" },
      task,
      request: { id, status: "unknown" },
    }
    await refetchRemote()
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t confirm the request"
    )
    expect(stop).toBeDisabled()
  })

  it("discards drafts at the login boundary and offers guidance for a server without remote control", async () => {
    mount(<DesktopRemotePage />)
    fireEvent.change(
      await screen.findByRole("textbox", { name: "Task instructions" }),
      {
        target: { value: "Prior account only" },
      }
    )
    act(() => beginLoginSession("sign-in"))
    expect(
      await screen.findByRole("textbox", { name: "Task instructions" })
    ).toHaveValue("")
    fake.api.mockRejectedValue(
      new ApiError({ status: 404, errorCode: "NOT_FOUND" })
    )
    await refetchRemote()
    expect(
      await screen.findByText(/Desktop control is unavailable/u)
    ).toBeVisible()
    expect(screen.queryByRole("button", { name: "Start task" })).toBeNull()
  })
})

describe("desktop remote connection", () => {
  it("checks status without enabling access, allows cancelling the picker, and revokes access", async () => {
    fake.get.mockResolvedValue({ state: "off" })
    fake.enable.mockResolvedValueOnce(null).mockImplementationOnce(async () => {
      const state = { state: "connected", folderName: "Reports" }
      fake.get.mockResolvedValue(state)
      return state
    })
    fake.disable.mockResolvedValue({ state: "off" })
    const user = userEvent.setup()
    mount(<DesktopRemoteControl login={getLoginSessionBoundary()} />)
    const trigger = screen.getByRole("button", { name: "Desktop control" })
    await waitFor(() =>
      expect(trigger).toHaveAccessibleDescription("Not connected")
    )
    expect(fake.get).toHaveBeenCalledOnce()
    expect(fake.enable).not.toHaveBeenCalled()
    await user.click(trigger)
    const connect = await screen.findByRole("button", {
      name: "Choose folder and connect",
    })
    expect(screen.queryByRole("img", { name: /QR code/u })).toBeNull()
    await user.click(connect)
    expect(
      await screen.findByRole("button", { name: "Choose folder and connect" })
    ).toBeEnabled()
    await user.click(connect)
    expect(await screen.findByText("Reports")).toBeVisible()
    expect(
      screen.getByRole("img", { name: "QR code for the Desktop control page" })
    ).toHaveAttribute(
      "data-value",
      "https://desktop-remote.example.test/desktop/remote"
    )
    expect(
      screen.getByText("https://desktop-remote.example.test/desktop/remote")
    ).toBeVisible()
    await user.click(screen.getByRole("button", { name: "Copy link" }))
    expect(fake.copy).toHaveBeenCalledWith(
      "https://desktop-remote.example.test/desktop/remote"
    )
    await user.click(screen.getByRole("button", { name: "Open in browser" }))
    expect(fake.openExternal).toHaveBeenCalledWith(
      "https://desktop-remote.example.test/desktop/remote"
    )
    fake.get.mockResolvedValue({ state: "off" })
    await user.click(screen.getByRole("button", { name: "Disconnect" }))
    expect(fake.disable).toHaveBeenCalledOnce()
    expect(
      await screen.findByRole("button", { name: "Choose folder and connect" })
    ).toBeEnabled()
    expect(screen.queryByRole("img", { name: /QR code/u })).toBeNull()
  })

  it("shows live connection status with the dialog closed and stops polling when unavailable", async () => {
    vi.useFakeTimers()
    fake.get
      .mockResolvedValueOnce({ state: "connecting", folderName: "Reports" })
      .mockResolvedValueOnce({ state: "connected", folderName: "Reports" })
      .mockResolvedValue({ state: "unavailable" })
    mount(<DesktopRemoteControl login={getLoginSessionBoundary()} />)
    const trigger = screen.getByRole("button", { name: "Desktop control" })
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
      })

    await advance(1)
    expect(trigger).toHaveAccessibleDescription("Connecting…")
    expect(screen.queryByText("Reports")).toBeNull()
    expect(screen.queryByRole("dialog")).toBeNull()
    await advance(3_001)
    expect(trigger).toHaveAccessibleDescription("Connected")
    await advance(3_001)
    expect(trigger).toHaveAccessibleDescription("Unavailable")
    await advance(15_000)
    expect(fake.get).toHaveBeenCalledTimes(3)
    expect(fake.enable).not.toHaveBeenCalled()

    fireEvent.click(trigger)
    await advance(1)
    const dialog = screen.getByRole("dialog", { name: "Desktop control" })
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Desktop control is unavailable"
    )
    expect(
      within(dialog).getByRole("button", {
        name: "Choose folder and reconnect",
      })
    ).toBeEnabled()
    expect(within(dialog).queryByRole("img", { name: /QR code/u })).toBeNull()
  })

  it("explains HTTPS when the desktop host rejects HTTP, without offering to enable it", async () => {
    fake.server.mockReturnValue("http://desktop-remote.example.test")
    fake.get.mockResolvedValue({ state: "unavailable" })
    const user = userEvent.setup()
    mount(<DesktopRemoteControl login={getLoginSessionBoundary()} />)

    await user.click(screen.getByRole("button", { name: "Desktop control" }))
    const dialog = await screen.findByRole("dialog", {
      name: "Desktop control",
    })
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Desktop control requires an HTTPS server."
    )
    expect(
      within(dialog).queryByRole("button", { name: /choose folder/u })
    ).toBeNull()
    expect(fake.enable).not.toHaveBeenCalled()
  })

  it("registers the complete set of visible messages in all supported locales", () => {
    for (const locale of supportedLocales) {
      expect(i18n.getResource(locale, "translation", "desktopRemote")).toEqual(
        desktopRemoteMessages[locale]
      )
      for (const group of ["task", "status"] as const) {
        expect(
          Object.keys(desktopRemoteMessages[locale][group]).sort()
        ).toEqual(Object.keys(desktopRemoteMessages["en-US"][group]).sort())
      }
    }
    expect(i18n.hasResourceBundle("unsupported", "translation")).toBe(false)
    expect(i18n.getFixedT("unsupported")("desktopRemote.status.off")).toBe(
      desktopRemoteMessages["zh-CN"].status.off
    )
  })
})
