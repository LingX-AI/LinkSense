import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query"
import dayjs from "dayjs"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
  type RenderOptions,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import App from "@/App"
import { initializeDesktopHost } from "@/adapters/desktop/desktop-adapter"
import { bootstrapSchema, userSchema } from "@/api/contracts"
import { beginLoginSession, setAccessToken } from "@/api/session"
import { AuthProvider } from "@/app/auth-context"
import { AuthContext, type AuthContextValue } from "@/app/auth-state"
import { BootstrapProvider } from "@/app/bootstrap-context"
import { BootstrapContext } from "@/app/bootstrap-state"
import i18n from "@/i18n"

import {
  desktopCloudPath,
  desktopLocalPath,
  desktopSettingsPath,
} from "./paths"

const native = vi.hoisted(() => ({
  present: true,
  hostInfo: vi.fn(),
  request: vi.fn(),
  openExternal: vi.fn(),
  save: vi.fn(),
  recheck: vi.fn(),
  choose: vi.fn(),
  status: vi.fn(),
  computerStatus: vi.fn(),
  computerStatusOptions: vi.fn(),
  stopComputer: vi.fn(),
  checkComputerPermission: vi.fn(),
  restoreLocal: vi.fn(),
  clearMacSession: vi.fn(),
  workspace: vi.fn(),
  threads: vi.fn(),
  thread: vi.fn(),
  history: vi.fn(),
  approvals: vi.fn(),
  respond: vi.fn(),
  start: vi.fn(),
  continue: vi.fn(),
  interrupt: vi.fn(),
  preview: vi.fn(),
  reveal: vi.fn(),
  listen: vi.fn(),
  navigate: undefined as ((path: string) => void) | undefined,
}))

vi.mock("mygo-runtime", () => ({
  isMyGo: () => native.present,
  onWindowActive: () => () => undefined,
}))
vi.mock("@mygo-plugins/fetch", () => ({ fetch: native.request }))
vi.mock("@/adapters/desktop/mygo", () => ({
  Desktop: {
    info: native.hostInfo,
    notificationsSupported: () => false,
    openExternal: native.openExternal,
    saveCloudWorkbenchArtifact: native.save,
    checkLocalCodex: native.recheck,
    chooseLocalCodex: native.choose,
    localCodexStatus: native.status,
    localCodexComputerStatus: {
      with: (options: { signal: AbortSignal }) => {
        native.computerStatusOptions(options)
        return native.computerStatus
      },
    },
    stopLocalCodexComputerUse: native.stopComputer,
    checkComputerPermission: { with: () => native.checkComputerPermission },
    restoreLocalCodexAccount: native.restoreLocal,
    clearMacSession: native.clearMacSession,
    pickLocalWorkspace: native.workspace,
    listLocalCodexThreads: native.threads,
    readLocalCodexThread: native.thread,
    readLocalCodexHistory: native.history,
    listLocalCodexApprovals: { with: () => native.approvals },
    respondLocalCodexApproval: native.respond,
    startLocalCodexTask: native.start,
    continueLocalCodexTask: native.continue,
    interruptLocalCodexTurn: native.interrupt,
    readLocalCodexArtifact: { with: () => native.preview },
    revealLocalCodexArtifact: native.reveal,
    getUpdateState: () => Promise.resolve({ state: "idle" }),
  },
  events: {
    desktopNotificationClick: { on: vi.fn() },
    desktopNavigate: {
      on: (listener: (path: string) => void) => {
        native.navigate = listener
      },
    },
    desktopUpdateChanged: { on: () => () => undefined },
    desktopLocalCodex: { on: native.listen },
  },
}))

vi.mock("@/components/shell/app-shell", async () => {
  const { Outlet } = await import("react-router-dom")
  return {
    AppShell: () => (
      <>
        <p>Existing Web shell</p>
        <Outlet />
      </>
    ),
  }
})
vi.mock("@/features/applications/application-page-loaders", () => ({
  loadConversationWorkspace: async () => ({
    default: () => <p>Existing conversation page</p>,
  }),
  loadInteractiveApplicationPage: async () => ({
    default: () => <p>Existing app run</p>,
  }),
}))
vi.mock("@/components/media/archive-preview/archive-preview", () => {
  throw new Error("Cloud archive viewer chunk failed to load")
})

const owner = "00000000-0000-4000-8000-000000000001"
const otherOwner = "00000000-0000-4000-8000-000000000002"
const cloudId = "20000000-0000-4000-8000-000000000001"
const serverLocalId = "20000000-0000-4000-8000-000000000002"
const unknownTargetId = "20000000-0000-4000-8000-000000000003"
const appId = "30000000-0000-4000-8000-000000000001"
const fileId = "40000000-0000-4000-8000-000000000001"
const localId = "50000000-0000-4000-8000-000000000001"
const runtimeId = "local-runtime-1"
const minimumVersion = "0.172.0"
const ready = {
  state: "ready",
  runtimeId,
  minimumVersion,
  version: minimumVersion,
}
const localThread = {
  id: localId,
  title: "Local fixture title",
  cwd: "/fixture/workspace",
  updatedAt: 1,
  status: "idle",
}
const turn = { id: "fixture-turn-1", status: "inProgress", items: [] }
const artifact = {
  id: fileId,
  name: "fixture.txt",
  kind: "artifact",
  mime_type: "text/plain",
  download_available: true,
}
const htmlArtifact = {
  ...artifact,
  id: "40000000-0000-4000-8000-000000000002",
  name: "fixture.html",
  mime_type: "text/html",
}
const imageArtifact = {
  ...artifact,
  id: "40000000-0000-4000-8000-000000000003",
  name: "fixture.png",
  mime_type: "image/png",
}
const archiveArtifact = {
  ...artifact,
  id: "40000000-0000-4000-8000-000000000004",
  name: "fixture.zip",
  mime_type: "application/zip",
}
const eventPath = `/api/v1/conversations/${cloudId}/events`
const modelPreference = {
  configured: true,
  default_model: "fixture-model",
  selected_model: "fixture-model",
  selected_reasoning_effort: "low",
  models: [
    {
      id: "fixture-model",
      display_name: "Configured cloud model",
      enabled: true,
      default_reasoning_effort: "low",
      supported_reasoning_efforts: ["low", "high"],
    },
  ],
}

const cloudDetails = (executionTarget: "cloud" | "local" = "cloud") => ({
  ...conversation(cloudId, "Cloud fixture", executionTarget),
  application: { id: appId, name: "Fixture application", kind: "interactive" },
  files: [artifact],
  last_event_id: `${cloudId}:8`,
  history: {
    scope_id: "older-turn",
    turn_ids: ["latest-turn"],
    index: [
      {
        turn_id: "older-turn",
        sequence_no: 1,
        message_id: "old",
        created_at: "2026-12-01T00:00:00Z",
        has_content: true,
      },
      {
        turn_id: "latest-turn",
        sequence_no: 2,
        message_id: "new",
        created_at: "2026-12-01T00:01:00Z",
        has_content: true,
      },
    ],
  },
  messages: [
    {
      id: "new",
      role: "assistant",
      content: "Latest cloud message",
      sequence_no: 2,
    },
  ],
})

function conversation(
  id: string,
  title: string,
  executionTarget?: "cloud" | "local"
) {
  return {
    id,
    title,
    project_id: null,
    updated_at: "2026-12-01T00:00:00Z",
    execution_target: executionTarget,
  }
}

function response(data: unknown) {
  return Response.json(
    { success: true, data },
    { headers: { "x-linksense-desktop-protocol": "1" } }
  )
}

function deferred() {
  let resolve: (value: unknown) => void = () => {
    throw new Error("Deferred promise was not initialized")
  }
  const promise = new Promise<unknown>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function createCloudStream(signal?: AbortSignal | null) {
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller
      signal?.addEventListener("abort", () => controller.close(), {
        once: true,
      })
    },
  })
  return {
    response: new Response(stream, {
      headers: {
        "content-type": "text/event-stream",
        "x-linksense-desktop-protocol": "1",
      },
    }),
    emit(sequence: number, eventType: string, payload: unknown) {
      if (!streamController)
        throw new Error("Cloud fixture stream did not start")
      const event = {
        id: `60000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
        conversation_id: cloudId,
        turn_id: null,
        sequence_no: sequence,
        event_type: eventType,
        visibility: "user_visible",
        payload,
        sse_event_id: `${cloudId}:${sequence}`,
        created_at: "2026-12-01T00:02:00Z",
      }
      streamController.enqueue(
        new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)
      )
    },
  }
}

function routeRequest(
  resolve: (target: URL) => unknown,
  intercept?: (
    target: URL,
    request?: RequestInit
  ) => Response | Promise<Response> | undefined
) {
  native.request.mockImplementation(
    async (input: RequestInfo, init?: RequestInit) => {
      const target = new URL(String(input), "https://fixture.example")
      const intercepted = intercept?.(target, init)
      if (intercepted) return intercepted
      if ((init?.method ?? "GET") !== "GET") throw new Error("Unexpected write")
      if (target.pathname === eventPath)
        return createCloudStream(init?.signal).response
      if (
        target.pathname ===
        `/api/v1/conversations/${cloudId}/files/${fileId}/content`
      ) {
        return new Response("Cloud artifact preview", {
          headers: {
            "x-linksense-desktop-protocol": "1",
            "content-type": "text/plain",
          },
        })
      }
      if (target.pathname === "/api/v1/me/model-preference")
        return response(modelPreference)
      return response(await resolve(target))
    }
  )
}

const title = (key: string, options?: { name: string }) =>
  i18n.t(`desktopWorkbench.${key}`, options)

function Location() {
  const location = useLocation()
  return (
    <output data-testid="location">
      {location.pathname}
      {location.search}
    </output>
  )
}

const activeBootstrap = bootstrapSchema.parse({ initialized: true })
const fixtureUser = {
  name: "Verified fixture user",
  email: "fixture@example.test",
  role: "user",
  status: "active",
  registration_source: "organization_invitation",
} as const

function renderApp(
  initialPath: string,
  options?: Pick<RenderOptions, "onCaughtError">
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  })
  const signOut = vi.fn()
  const tree = (userId: string, status: AuthContextValue["status"]) => (
    <QueryClientProvider client={client}>
      <BootstrapContext.Provider
        value={{
          bootstrap: activeBootstrap,
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        }}
      >
        <AuthContext.Provider
          value={{
            status,
            user:
              status === "authenticated"
                ? userSchema.parse({
                    ...fixtureUser,
                    id: userId,
                  })
                : null,
            acceptSession: vi.fn(),
            refreshUser: vi.fn(),
            signOut,
          }}
        >
          <MemoryRouter initialEntries={[initialPath]}>
            <Location />
            <App />
          </MemoryRouter>
        </AuthContext.Provider>
      </BootstrapContext.Provider>
    </QueryClientProvider>
  )
  const view = render(tree(owner, "authenticated"), options)
  return {
    ...view,
    signOut,
    switchAccount: () => view.rerender(tree(otherOwner, "authenticated")),
  }
}

let receive: ((event: unknown) => void) | undefined
function broadcast(
  event: unknown,
  eventOwner = owner,
  eventRuntime = runtimeId
) {
  act(() => receive?.({ ownerId: eventOwner, runtimeId: eventRuntime, event }))
}

function mockTranscriptLayout() {
  const observers = new Map<Element, () => void>()
  const OriginalObserver = window.ResizeObserver
  window.ResizeObserver = class extends OriginalObserver {
    private readonly callback: ResizeObserverCallback
    private readonly targets = new Set<Element>()

    constructor(callback: ResizeObserverCallback) {
      super(callback)
      this.callback = callback
    }

    observe(target: Element, options?: ResizeObserverOptions) {
      super.observe(target, options)
      this.targets.add(target)
      observers.set(target, () => this.callback([], this))
    }

    disconnect() {
      super.disconnect()
      for (const target of this.targets) observers.delete(target)
      this.targets.clear()
    }
  }

  return {
    restore: () => {
      window.ResizeObserver = OriginalObserver
    },
    bind: (viewport: HTMLElement, height: number, contentHeight: number) => {
      const content = viewport.firstElementChild
      if (!content) throw new Error("Transcript content is missing")
      let scrollTop = 0
      const clampScrollTop = (top: number) =>
        Math.max(0, Math.min(top, contentHeight - height))
      Object.defineProperties(viewport, {
        clientHeight: { get: () => height },
        scrollHeight: { get: () => Math.max(height, contentHeight) },
        scrollTo: {
          value: ({ top }: ScrollToOptions) => {
            if (top !== undefined) scrollTop = clampScrollTop(top)
          },
        },
        scrollTop: {
          get: () => scrollTop,
          set: (top: number) => {
            scrollTop = clampScrollTop(top)
          },
        },
      })
      const resize = (target: Element) => {
        act(() => {
          scrollTop = clampScrollTop(scrollTop)
          observers.get(target)?.()
        })
      }
      return {
        resizeViewport: (nextHeight: number) => {
          height = nextHeight
          resize(viewport)
        },
        resizeContent: (nextHeight: number) => {
          contentHeight = nextHeight
          resize(content)
        },
        scroll: (top: number) => {
          viewport.scrollTop = top
          fireEvent.scroll(viewport)
        },
      }
    },
  }
}

beforeEach(async () => {
  vi.resetAllMocks()
  await i18n.changeLanguage("en-US")
  native.present = true
  native.hostInfo.mockResolvedValue({
    bridgeVersion: 1,
    serverUrl: "https://fixture.example",
    platform: "darwin",
    version: "1.0.0",
    desktopWorkbench: true,
    macSignOut: true,
  })
  native.listen.mockImplementation((listener: (event: unknown) => void) => {
    receive = listener
    return () => {
      if (receive === listener) receive = undefined
    }
  })
  native.recheck.mockResolvedValue({ state: "missing", minimumVersion })
  native.computerStatus.mockResolvedValue({ state: "idle" })
  native.save.mockResolvedValue(null)
  routeRequest(() => ({ items: [], next_cursor: null }))
  beginLoginSession("sign-in")
  await initializeDesktopHost()
})

afterEach(() => {
  cleanup()
})

describe("macOS desktop workbench", () => {
  it("presents workbench navigation and fills the composer from a starter task", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [] })
    renderApp(desktopLocalPath)

    const starters = await screen.findByRole("region", {
      name: title("starterTitle"),
    })
    expect(
      screen.getByRole("link", { name: title("skipToMain") })
    ).toHaveAttribute("href", "#desktop-workbench-main")
    expect(document.getElementById("desktop-workbench-main")).toHaveAttribute(
      "tabindex",
      "-1"
    )
    expect(
      document.querySelector('[data-slot="desktop-workbench-brand"]')
    ).toBeNull()
    expect(
      document.querySelector('[data-slot="desktop-workbench-brand-copy"]')
    ).toBeNull()
    expect(screen.getByRole("link", { name: title("local") })).toHaveAttribute(
      "aria-current",
      "location"
    )
    expect(
      screen.getByRole("link", { name: title("cloud") })
    ).not.toHaveAttribute("aria-current")
    const starter = within(starters).getByRole("button", {
      name: new RegExp(title("starters.organizeFiles.title"), "u"),
    })
    await userEvent.click(starter)
    expect(
      screen.getByRole("textbox", {
        name: i18n.t("conversation.messageInput"),
      })
    ).toHaveValue(title("starters.organizeFiles.prompt"))
    expect(native.start).not.toHaveBeenCalled()
  })

  it("keeps the cloud home read-only and opens the Web app explicitly", async () => {
    renderApp(desktopCloudPath)
    expect(
      await screen.findByRole("heading", { name: title("cloudHomeTitle") })
    ).toBeVisible()
    expect(screen.queryByRole("textbox")).toBeNull()
    await userEvent.click(
      screen.getByRole("button", { name: title("openWebApp") })
    )
    expect(native.openExternal).toHaveBeenCalledWith(
      "https://fixture.example/conversations/new"
    )
  })

  it("keeps live output visible after a late history error and leaves Retry accessible", async () => {
    const pending = deferred()
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    native.history
      .mockImplementationOnce(() =>
        pending.promise.then(() => {
          throw new Error("Fixture history read failed")
        })
      )
      .mockResolvedValue({ turns: [] })
    native.approvals.mockResolvedValue([])
    const layout = mockTranscriptLayout()
    try {
      renderApp(`${desktopLocalPath}/${localId}`)
      const transcript = await screen.findByRole("region", {
        name: localThread.title,
      })
      const geometry = layout.bind(transcript, 83, 82)
      broadcast({
        kind: "assistantDelta",
        threadId: localId,
        turnId: turn.id,
        itemId: "live-answer",
        delta: "Output received while history is pending",
      })
      expect(
        within(transcript).getByText("Output received while history is pending")
      ).toBeVisible()
      expect(transcript.scrollTop).toBe(0)

      await act(async () => pending.resolve(null))
      const retry = await within(transcript).findByRole("button", {
        name: i18n.t("common.retry"),
      })
      geometry.resizeContent(150)
      expect(transcript.scrollTop).toBe(67)

      transcript.focus()
      await userEvent.tab()
      expect(retry).toHaveFocus()
      await userEvent.keyboard("{Enter}")
      await waitFor(() => expect(retry).not.toBeInTheDocument())
      geometry.resizeContent(82)
      expect(transcript.scrollTop).toBe(0)
      expect(native.history).toHaveBeenCalledTimes(2)
    } finally {
      layout.restore()
    }
  })

  it("keeps the latest output visible when approval reduces the viewport and the approval can be answered by keyboard", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    native.history.mockResolvedValue({ turns: [turn] })
    native.approvals.mockResolvedValue([])
    native.respond.mockResolvedValue(undefined)
    const layout = mockTranscriptLayout()
    try {
      renderApp(`${desktopLocalPath}/${localId}`)
      const transcript = await screen.findByRole("region", {
        name: localThread.title,
      })
      const geometry = layout.bind(transcript, 200, 197)
      broadcast({
        kind: "assistantDelta",
        threadId: localId,
        turnId: turn.id,
        itemId: "live-answer",
        delta: "Output received before approval",
      })
      await waitFor(() => expect(native.approvals).toHaveBeenCalled())
      const approval = {
        id: "fixture-approval",
        threadId: localId,
        turnId: turn.id,
        itemId: "fixture-command",
        kind: "command",
        command: "pwd",
      }
      native.approvals.mockResolvedValueOnce([approval])
      broadcast({
        kind: "approvalRequested",
        threadId: localId,
        turnId: turn.id,
        approval,
      })
      const panel = await screen.findByRole("region", {
        name: i18n.t("statuses.pendingApproval"),
      })
      geometry.resizeViewport(110)
      expect(transcript.scrollTop).toBe(87)
      expect(transcript).not.toContainElement(panel)

      within(panel)
        .getByRole("group", { name: title("commandApproval") })
        .focus()
      await userEvent.tab()
      expect(
        within(panel).getByRole("button", { name: title("deny") })
      ).toHaveFocus()
      await userEvent.tab()
      expect(
        within(panel).getByRole("button", { name: title("allowOnce") })
      ).toHaveFocus()
      await userEvent.keyboard("{Enter}")
      await waitFor(() => expect(panel).not.toBeInTheDocument())
      expect(native.respond).toHaveBeenCalledExactlyOnceWith(
        localId,
        approval.id,
        true
      )
    } finally {
      layout.restore()
    }
  })

  it("follows the latest output on viewport resize until the reader scrolls up", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    native.history.mockResolvedValue({ turns: [turn] })
    native.approvals.mockResolvedValue([])
    const layout = mockTranscriptLayout()
    try {
      renderApp(`${desktopLocalPath}/${localId}`)
      const transcript = await screen.findByRole("region", {
        name: localThread.title,
      })
      const geometry = layout.bind(transcript, 200, 197)
      const delta = {
        kind: "assistantDelta",
        threadId: localId,
        turnId: turn.id,
        itemId: "live-answer",
        delta: "Live output",
      }
      broadcast(delta)
      expect(within(transcript).getByText(delta.delta)).toBeVisible()

      geometry.resizeViewport(110)
      expect(transcript.scrollTop).toBe(87)
      fireEvent.wheel(transcript, { deltaY: -20 })
      geometry.scroll(67)
      geometry.resizeViewport(83)
      expect(transcript.scrollTop).toBe(67)

      broadcast({ ...delta, delta: " keeps streaming" })
      geometry.resizeContent(247)
      expect(
        within(transcript).getByText("Live output keeps streaming")
      ).toBeVisible()
      expect(transcript.scrollTop).toBe(67)

      fireEvent.wheel(transcript, { deltaY: 97 })
      geometry.scroll(164)
      geometry.resizeContent(257)
      expect(transcript.scrollTop).toBe(174)

      fireEvent.wheel(transcript, { deltaY: -110 })
      geometry.scroll(64)
      const latest = screen.getByRole("button", {
        name: i18n.t("conversation.scrollToBottom"),
      })
      latest.focus()
      await userEvent.keyboard("{Enter}")
      expect(latest).not.toBeInTheDocument()
      expect(transcript).toHaveFocus()
      expect(transcript.scrollTop).toBe(174)
      geometry.resizeContent(280)
      expect(transcript.scrollTop).toBe(197)
    } finally {
      layout.restore()
    }
  })

  it("follows live output when late history is inserted and leaves the reader on the older page they requested", async () => {
    const pending = deferred()
    const olderTurn = (text: string) => ({
      id: text,
      status: "completed",
      items: [{ id: "saved-answer", kind: "assistant", text }],
    })
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    native.history
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValue({ turns: [olderTurn("Older page answer")] })
    native.approvals.mockResolvedValue([])
    const layout = mockTranscriptLayout()
    try {
      renderApp(`${desktopLocalPath}/${localId}`)
      const transcript = await screen.findByRole("region", {
        name: localThread.title,
      })
      const geometry = layout.bind(transcript, 83, 82)
      const delta = {
        kind: "assistantDelta",
        threadId: localId,
        turnId: turn.id,
        itemId: "live-answer",
        delta: "Latest answer",
      }
      broadcast(delta)
      expect(within(transcript).getByText(delta.delta)).toBeVisible()

      await act(async () =>
        pending.resolve({
          turns: [olderTurn("Delayed history answer")],
          nextCursor: "older-page",
        })
      )
      expect(
        await within(transcript).findByText("Delayed history answer")
      ).toBeVisible()
      const loadMore = within(transcript).getByRole("button", {
        name: i18n.t("common.loadMore"),
      })
      geometry.resizeContent(220)
      expect(transcript.scrollTop).toBe(137)

      fireEvent.wheel(transcript, { deltaY: -137 })
      geometry.scroll(0)
      transcript.focus()
      await userEvent.tab()
      expect(loadMore).toHaveFocus()
      await userEvent.keyboard("{Enter}")
      expect(
        await within(transcript).findByText("Older page answer")
      ).toBeVisible()
      geometry.resizeContent(290)
      broadcast({ ...delta, delta: " is still streaming" })
      geometry.resizeContent(310)
      expect(transcript.scrollTop).toBe(0)
      expect(native.history.mock.calls).toEqual([
        [localId, ""],
        [localId, "older-page"],
      ])
    } finally {
      layout.restore()
    }
  })

  it("shows desktop connection status, model reasoning effort, and Codex details and confirms sign-out", async () => {
    const installed = { ...ready, path: "/fixture/bin/codex" }
    native.recheck.mockResolvedValue(installed)
    native.status.mockResolvedValue(installed)
    native.threads.mockResolvedValue({ threads: [] })
    const { signOut } = renderApp(desktopLocalPath)

    await userEvent.click(
      await screen.findByRole("link", { name: i18n.t("common.settings") })
    )
    expect(
      await screen.findByRole("heading", { name: "Desktop settings" })
    ).toBeVisible()
    expect(screen.getByTestId("location")).toHaveTextContent(
      desktopSettingsPath
    )
    expect(screen.getByText(fixtureUser.email)).toBeVisible()
    expect(screen.getByText(title("settings.signedIn"))).toBeVisible()
    expect(screen.getByText("https://fixture.example")).toBeVisible()
    expect(await screen.findByText("/fixture/bin/codex")).toBeVisible()
    expect(await screen.findByText("Configured cloud model")).toBeVisible()
    expect(screen.getByText(title("settings.accountModel"))).toBeVisible()
    expect(screen.getByText(title("settings.defaultModel"))).toBeVisible()
    expect(
      screen.getByText(i18n.t("conversation.reasoningEffort"))
    ).toBeVisible()
    expect(screen.getByText(i18n.t("reasoningEffort.low"))).toBeVisible()
    expect(
      screen.queryByRole("button", { name: i18n.t("settings.modelSettings") })
    ).toBeNull()

    const signOutButton = screen.getByRole("button", {
      name: i18n.t("common.signOut"),
    })
    await userEvent.click(signOutButton)
    const dialog = await screen.findByRole("dialog", {
      name: i18n.t("auth.signOutTitle"),
    })
    expect(signOut).not.toHaveBeenCalled()
    await userEvent.click(
      within(dialog).getByRole("button", { name: i18n.t("common.signOut") })
    )
    expect(signOut).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it("refreshes the model directory and scopes late results to the signed-in account", async () => {
    const pending = deferred()
    let signal: AbortSignal | null | undefined
    const empty = {
      configured: false,
      models: [],
      default_model: null,
      selected_model: null,
      selected_reasoning_effort: null,
    }
    const oldModel = {
      ...modelPreference.models[0],
      display_name: "Old account only",
    }
    const newModel = {
      ...modelPreference.models[0],
      display_name: "Current account only",
    }
    const accountPreference = (model: typeof oldModel) =>
      response({ ...modelPreference, models: [model] })
    let requestCount = 0
    routeRequest(
      () => ({ items: [], next_cursor: null }),
      (target, request) => {
        if (target.pathname !== "/api/v1/me/model-preference") return
        requestCount++
        if (requestCount === 1) return response(modelPreference)
        if (requestCount === 2) return response(empty)
        if (requestCount === 3) throw new Error("DESKTOP_API_UNAVAILABLE")
        if (requestCount === 4) {
          signal = request?.signal
          return pending.promise.then(() => accountPreference(oldModel))
        }
        return accountPreference(newModel)
      }
    )
    const view = renderApp(desktopSettingsPath)
    expect(await screen.findByText("Configured cloud model")).toBeVisible()
    const refresh = screen.getByRole("button", {
      name: title("settings.refreshModels"),
    })
    await userEvent.click(refresh)
    expect(await screen.findByText(title("settings.noModels"))).toBeVisible()
    await userEvent.click(refresh)
    expect(await screen.findByText(title("modelsFailed"))).toBeVisible()
    expect(screen.getByText(fixtureUser.email)).toBeVisible()

    await userEvent.click(refresh)
    await waitFor(() => expect(requestCount).toBe(4))
    expect(refresh).toHaveAttribute("aria-disabled", "true")
    expect(screen.getByText(i18n.t("common.loading"))).toBeVisible()
    act(() => {
      beginLoginSession("sign-in")
      view.switchAccount()
    })
    expect(await screen.findByText("Current account only")).toBeVisible()
    expect(signal?.aborted).toBe(true)
    await act(async () => pending.resolve(null))
    expect(screen.queryByText("Old account only")).toBeNull()
    expect(requestCount).toBe(5)
  })

  it("keeps the draft and requires a model choice when the native thread model is disabled", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, model: "disabled-model" })
    native.history.mockResolvedValue({ turns: [] })
    native.continue.mockResolvedValue(turn)
    renderApp(`${desktopLocalPath}/${localId}`)

    const form = await screen.findByRole("form", {
      name: i18n.t("conversation.messageInput"),
    })
    const composer = within(form)
    const input = composer.getByRole("textbox")
    const send = composer.getByRole("button", {
      name: i18n.t("conversation.send"),
    })
    fireEvent.change(input, { target: { value: "Keep my draft" } })
    expect(
      await screen.findByText("Choose another model to continue this task.")
    ).toBeVisible()
    expect(send).toBeDisabled()
    fireEvent.submit(form)
    expect(native.continue).not.toHaveBeenCalled()

    await userEvent.click(
      composer.getByRole("combobox", {
        name: i18n.t("conversation.modelSelector"),
      })
    )
    await userEvent.click(
      await screen.findByRole("option", { name: "Configured cloud model" })
    )
    expect(input).toHaveValue("Keep my draft")
    await userEvent.click(send)
    expect(native.continue).toHaveBeenCalledExactlyOnceWith(
      localId,
      "fixture-model",
      "low",
      "Keep my draft"
    )
  })

  it("blocks a disabled explicit choice on refresh and keeps the draft until a model is reselected", async () => {
    const pending = deferred()
    const defaultModel = modelPreference.models[0]
    const alternate = {
      ...defaultModel,
      id: "alternate-model",
      display_name: "Alternate model",
    }
    let refresh = false
    routeRequest(
      () => ({ items: [], next_cursor: null }),
      (target) =>
        target.pathname === "/api/v1/me/model-preference"
          ? refresh
            ? pending.promise.then(() => response(modelPreference))
            : response({
                ...modelPreference,
                models: [defaultModel, alternate],
              })
          : undefined
    )
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, model: "previous-model" })
    native.history.mockResolvedValue({ turns: [] })
    native.continue.mockResolvedValue(turn)
    renderApp(`${desktopLocalPath}/${localId}`)

    const composer = within(
      await screen.findByRole("form", {
        name: i18n.t("conversation.messageInput"),
      })
    )
    const field = composer.getByRole("textbox")
    const send = composer.getByRole("button", {
      name: i18n.t("conversation.send"),
    })
    await userEvent.click(
      await composer.findByRole("combobox", {
        name: i18n.t("conversation.modelSelector"),
      })
    )
    await userEvent.click(
      await screen.findByRole("option", { name: alternate.display_name })
    )
    expect(await composer.findByText(alternate.display_name)).toBeVisible()
    fireEvent.change(field, { target: { value: "Unsent follow-up" } })
    expect(send).toBeEnabled()

    refresh = true
    await userEvent.click(
      composer.getByRole("button", { name: title("settings.refreshModels") })
    )
    expect(send).toBeDisabled()
    expect(field).toHaveValue("Unsent follow-up")
    await act(async () => pending.resolve(null))
    expect(await composer.findByText(title("modelUnavailable"))).toBeVisible()
    expect(send).toBeDisabled()
    expect(native.continue).not.toHaveBeenCalled()
    await userEvent.click(
      composer.getByRole("combobox", {
        name: i18n.t("conversation.modelSelector"),
      })
    )
    await userEvent.click(
      await screen.findByRole("option", { name: defaultModel.display_name })
    )
    await userEvent.click(send)
    expect(native.continue).toHaveBeenCalledExactlyOnceWith(
      localId,
      defaultModel.id,
      "low",
      "Unsent follow-up"
    )
  })

  it("reveals the local file by keyboard in the focused Markdown preview and restores focus on Escape", async () => {
    const path = "/fixture/workspace/result.md"
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({
      turns: [
        {
          ...turn,
          status: "completed",
          items: [
            {
              id: "result",
              kind: "fileChange",
              status: "completed",
              paths: [path],
            },
          ],
        },
      ],
    })
    native.preview.mockResolvedValue({
      name: "result.md",
      text: "# Local report\n\n![Remote image](https://example.test/pixel)",
    })
    native.reveal.mockResolvedValue(undefined)
    renderApp(`${desktopLocalPath}/${localId}`)

    const changes = await screen.findByRole("button", {
      name: i18n.t("conversation.taskOverview.changes"),
    })
    const files = screen.getByRole("region", { name: title("localFiles") })
    expect(changes).toHaveAttribute("aria-controls", files.id)
    expect(native.preview).not.toHaveBeenCalled()
    changes.focus()
    await userEvent.keyboard("{Enter}")
    expect(within(files).getByRole("heading")).toHaveFocus()

    const trigger = within(files).getByRole("button", {
      name: title("previewFile", { name: "result.md" }),
    })
    await userEvent.tab()
    expect(trigger).toHaveFocus()
    expect(native.preview).not.toHaveBeenCalled()
    await userEvent.keyboard("{Enter}")
    const dialog = await screen.findByRole("dialog", { name: "result.md" })
    expect(
      await within(dialog).findByRole("heading", { name: "Local report" })
    ).toBeVisible()
    expect(within(dialog).queryByRole("img")).toBeNull()
    expect(native.preview).toHaveBeenCalledExactlyOnceWith(localId, path)
    expect(native.reveal).not.toHaveBeenCalled()
    const close = within(dialog).getByRole("button", {
      name: i18n.t("common.close"),
    })
    await waitFor(() => expect(close).toHaveFocus())
    await userEvent.tab({ shift: true })
    const reveal = within(dialog).getByRole("button", {
      name: i18n.t("taskArtifacts.showInFinder"),
    })
    expect(reveal).toHaveFocus()
    await userEvent.keyboard("{Enter}")
    expect(native.reveal).toHaveBeenCalledExactlyOnceWith(localId, path)
    expect(reveal).toHaveFocus()
    await userEvent.keyboard("{Escape}")
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull()
      expect(trigger).toHaveFocus()
    })
  })

  it("keeps the composer usable beside a wide local preview and handles a missing file", async () => {
    const path = "/fixture/workspace/result.txt"
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({
      turns: [
        {
          ...turn,
          status: "completed",
          items: [
            {
              id: "result",
              kind: "fileChange",
              status: "completed",
              paths: [path],
            },
          ],
        },
      ],
    })
    native.preview.mockRejectedValue(
      new Error("DESKTOP_CODEX_ARTIFACT_UNAVAILABLE")
    )
    native.reveal.mockResolvedValue(undefined)
    renderApp(`${desktopLocalPath}/${localId}`)
    const trigger = await screen.findByRole("button", {
      name: title("previewFile", { name: "result.txt" }),
    })
    const viewport = trigger.closest('[data-slot="desktop-local-task"]')
    if (!viewport) throw new Error("Task workspace was not rendered")
    vi.spyOn(viewport, "clientWidth", "get").mockReturnValue(980)
    expect(native.preview).not.toHaveBeenCalled()
    const composer = screen.getByRole("textbox", {
      name: i18n.t("conversation.messageInput"),
    })
    await userEvent.click(trigger)
    const preview = await screen.findByRole("complementary", {
      name: "result.txt",
    })
    expect(
      await within(preview).findByText(title("localPreviewFailed"))
    ).toBeVisible()
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(composer).toBeEnabled()
    await userEvent.type(composer, "Continue while preview is open")

    native.preview.mockResolvedValue({
      name: "result.txt",
      text: "Recovered file",
    })
    await userEvent.click(
      within(preview).getByRole("button", { name: i18n.t("common.retry") })
    )
    expect(await within(preview).findByText("Recovered file")).toBeVisible()
    const reveal = within(preview).getByRole("button", {
      name: i18n.t("taskArtifacts.showInFinder"),
    })
    await userEvent.click(reveal)
    expect(reveal).toHaveFocus()
    expect(native.reveal).toHaveBeenCalledExactlyOnceWith(localId, path)
    await userEvent.keyboard("{Escape}")
    expect(trigger).toHaveFocus()
    expect(composer).toHaveValue("Continue while preview is open")
    await userEvent.click(
      screen.getByRole("button", { name: i18n.t("taskArtifacts.showInFinder") })
    )
    expect(native.reveal.mock.calls).toEqual([
      [localId, path],
      [localId, path],
    ])
    expect(native.preview.mock.calls).toEqual([
      [localId, path],
      [localId, path],
    ])
  })

  it("keeps the same file and close focus when resizing an open local preview in either direction", async () => {
    const path = "/fixture/workspace/result.txt"
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({
      turns: [
        {
          ...turn,
          status: "completed",
          items: [
            {
              id: "result",
              kind: "fileChange",
              status: "completed",
              paths: [path],
            },
          ],
        },
      ],
    })
    native.preview.mockResolvedValue({
      name: "result.txt",
      text: "Local result",
    })
    let resize: ((width: number) => void) | undefined
    const OriginalObserver = window.ResizeObserver
    window.ResizeObserver = class extends OriginalObserver {
      private readonly callback: ResizeObserverCallback

      constructor(callback: ResizeObserverCallback) {
        super(callback)
        this.callback = callback
      }

      observe(target: Element, options?: ResizeObserverOptions) {
        super.observe(target, options)
        if (!target.matches('[data-slot="desktop-local-task"]')) return
        resize = (inlineSize) => {
          const box = { inlineSize, blockSize: 500 }
          this.callback(
            [
              {
                target,
                contentRect: new DOMRectReadOnly(
                  0,
                  0,
                  inlineSize,
                  box.blockSize
                ),
                contentBoxSize: [box],
                borderBoxSize: [box],
                devicePixelContentBoxSize: [box],
              },
            ],
            this
          )
        }
      }
    }
    try {
      renderApp(`${desktopLocalPath}/${localId}`)
      const trigger = await screen.findByRole("button", {
        name: title("previewFile", { name: "result.txt" }),
      })
      await userEvent.click(trigger)
      const focused = await screen.findByRole("dialog", { name: "result.txt" })
      expect(await within(focused).findByText("Local result")).toBeVisible()
      if (!resize) throw new Error("No observer for the preview viewport")
      const resizePreview = resize
      const closeLabel = { name: i18n.t("common.close") }
      await waitFor(() =>
        expect(within(focused).getByRole("button", closeLabel)).toHaveFocus()
      )

      act(() => resizePreview(1000))
      const docked = await screen.findByRole("complementary", {
        name: "result.txt",
      })
      expect(screen.queryByRole("dialog")).toBeNull()
      expect(within(docked).getByRole("button", closeLabel)).toHaveFocus()
      expect(within(docked).getByText("Local result")).toBeVisible()

      act(() => resizePreview(750))
      const dialog = await screen.findByRole("dialog", { name: "result.txt" })
      await waitFor(() =>
        expect(within(dialog).getByRole("button", closeLabel)).toHaveFocus()
      )
      expect(within(dialog).getByText("Local result")).toBeVisible()
      expect(native.preview).toHaveBeenCalledExactlyOnceWith(localId, path)
      expect(native.reveal).not.toHaveBeenCalled()
      await userEvent.keyboard("{Escape}")
      await waitFor(() => expect(trigger).toHaveFocus())
    } finally {
      window.ResizeObserver = OriginalObserver
    }
  })

  it.each(["granted", "denied", "expired", "sign-out"] as const)(
    "applies a native read-only grant on offline startup (%s)",
    async (outcome) => {
      setAccessToken(null)
      const client = new QueryClient()
      const reconnect = deferred()
      const savedArtifact = "/fixture/workspace/result.txt"
      onlineManager.setOnline(false)
      native.restoreLocal.mockResolvedValue(
        outcome === "denied"
          ? null
          : {
              ownerId: owner,
              expiresAt: dayjs()
                .add(outcome === "expired" ? -1 : 1, "minute")
                .toISOString(),
            }
      )
      native.clearMacSession.mockImplementation(async () => {
        native.restoreLocal.mockResolvedValue(null)
      })
      const granted = outcome === "granted" || outcome === "sign-out"
      const recordedMessage = "A turn saved by the local app-server"
      const requests: string[] = []
      let reachable = false
      native.recheck.mockResolvedValue(ready)
      native.status.mockResolvedValue(ready)
      native.threads.mockResolvedValue({ threads: [localThread] })
      native.thread.mockResolvedValue(localThread)
      native.history.mockResolvedValue({
        turns: [
          {
            id: "saved-turn",
            status: "completed",
            items: [
              { id: "saved-item", kind: "assistant", text: recordedMessage },
              {
                id: "saved-artifact",
                kind: "fileChange",
                status: "completed",
                paths: [savedArtifact],
              },
            ],
          },
        ],
      })
      native.approvals.mockResolvedValue([])
      native.preview.mockResolvedValue({
        name: "result.txt",
        text: "Offline artifact",
      })
      native.request.mockImplementation(async (input: RequestInfo) => {
        const path = new URL(String(input)).pathname
        requests.push(path)
        if (!reachable) throw new Error("DESKTOP_API_UNAVAILABLE")
        switch (path) {
          case "/api/v1/system/bootstrap":
            return response({ initialized: true })
          case "/api/v1/auth/refresh": {
            await reconnect.promise
            const { name, email, role, status } = fixtureUser
            return response({
              access_token: "synthetic-desktop-access-token".repeat(2),
              access_token_expires_at: "2099-01-01T00:00:00.000Z",
              refresh_session_expires_at: "2099-02-01T00:00:00.000Z",
              user: {
                id: owner,
                name,
                email,
                role,
                status,
                avatar_object_key: null,
                preferred_locale: "en-US",
                running_message_action: "queue",
                last_login_at: null,
                last_login_method: null,
                password_updated_at: null,
                created_at: "2026-12-01T00:00:00.000Z",
                updated_at: "2026-12-01T00:00:00.000Z",
              },
            })
          }
          case "/api/v1/me":
            return response({ ...fixtureUser, id: owner })
          case "/api/v1/me/model-preference":
            return response(modelPreference)
          default:
            throw new Error(`Unexpected request ${path}`)
        }
      })
      const view = render(
        <QueryClientProvider client={client}>
          <BootstrapProvider>
            <AuthProvider>
              <MemoryRouter initialEntries={[`${desktopLocalPath}/${localId}`]}>
                <Location />
                <App />
              </MemoryRouter>
            </AuthProvider>
          </BootstrapProvider>
        </QueryClientProvider>
      )
      try {
        if (granted) {
          expect(await screen.findByText(recordedMessage)).toBeVisible()
          expect(screen.getByText(title("offlineHistory"))).toBeVisible()
          expect(
            screen.queryByRole("textbox", {
              name: i18n.t("conversation.messageInput"),
            })
          ).toBeNull()
          expect(
            screen.queryByRole("link", { name: title("cloud") })
          ).toBeNull()
          expect(
            screen.queryByRole("link", { name: i18n.t("common.settings") })
          ).toBeNull()
          expect(
            screen.queryByRole("link", { name: title("newLocalTask") })
          ).toBeNull()
          expect(native.approvals).not.toHaveBeenCalled()
          expect(native.computerStatus).not.toHaveBeenCalled()
          expect(native.start).not.toHaveBeenCalled()
          fireEvent.click(
            screen.getByRole("button", {
              name: title("previewFile", { name: "result.txt" }),
            })
          )
          expect(await screen.findByText("Offline artifact")).toBeVisible()
          expect(native.preview).toHaveBeenCalledExactlyOnceWith(
            localId,
            savedArtifact
          )
          fireEvent.click(
            within(screen.getByRole("dialog")).getByRole("button", {
              name: i18n.t("common.close"),
            })
          )
        } else {
          expect(await screen.findByRole("alert")).toHaveTextContent(
            i18n.t("bootstrap.unavailableDescription", {
              productName: "LinkSense",
            })
          )
          expect(native.recheck).not.toHaveBeenCalled()
          expect(native.history).not.toHaveBeenCalled()
          expect(screen.queryByText(recordedMessage)).toBeNull()
        }
        expect(native.restoreLocal).toHaveBeenCalledExactlyOnceWith()
        expect(new Set(requests)).toEqual(new Set(["/api/v1/system/bootstrap"]))
        if (outcome === "sign-out") {
          fireEvent.click(
            screen.getByRole("button", { name: i18n.t("common.signOut") })
          )
          fireEvent.click(
            within(
              screen.getByRole("dialog", { name: i18n.t("auth.signOutTitle") })
            ).getByRole("button", {
              name: i18n.t("common.signOut"),
            })
          )
          await waitFor(() =>
            expect(screen.getByTestId("location")).toHaveTextContent("/login")
          )
          expect(native.clearMacSession).toHaveBeenCalledExactlyOnceWith({})
          expect(requests).not.toContain("/api/v1/auth/logout")
          expect(screen.queryByText(recordedMessage)).toBeNull()
          return
        }

        reachable = true
        fireEvent.click(
          screen.getByRole("button", { name: i18n.t("common.retry") })
        )
        await waitFor(() =>
          expect(requests.at(-1)).toBe("/api/v1/auth/refresh")
        )
        expect(
          screen.queryByRole("textbox", {
            name: i18n.t("conversation.messageInput"),
          })
        ).toBeNull()
        await act(async () => reconnect.resolve(null))
        expect(await screen.findByText(recordedMessage)).toBeVisible()
        expect(requests).toContain("/api/v1/me")
        expect(
          await screen.findByRole("textbox", {
            name: i18n.t("conversation.messageInput"),
          })
        ).toBeVisible()
        expect(screen.queryByText(title("offlineHistory"))).toBeNull()
        expect(native.history).toHaveBeenCalledTimes(granted ? 2 : 1)
      } finally {
        view.unmount()
        client.clear()
        onlineManager.setOnline(true)
        setAccessToken(null)
      }
    }
  )

  it.each([
    [`${desktopLocalPath}/${localId}`, "h1", () => localThread.title],
    [desktopCloudPath, "p", () => title("noCloudConversations")],
    ["/settings/general", "h1", () => i18n.t("settings.general")],
  ])(
    "opens a new local task via the native menu from %s",
    async (path, selector, currentView) => {
      native.recheck.mockResolvedValue(ready)
      native.status.mockResolvedValue(ready)
      native.threads.mockResolvedValue({ threads: [localThread] })
      native.thread.mockResolvedValue(localThread)
      native.history.mockResolvedValue({ turns: [] })
      native.approvals.mockResolvedValue([])
      renderApp(path)
      expect(await screen.findByText(currentView(), { selector })).toBeVisible()
      expect(screen.getByTestId("location").textContent).toBe(path)
      expect(native.navigate).toBeTypeOf("function")

      act(() => native.navigate?.("/conversations/new"))

      expect(
        await screen.findByRole("button", { name: title("chooseWorkspace") })
      ).toBeVisible()
      expect(screen.getByTestId("location").textContent).toBe(desktopLocalPath)
      expect(native.start).not.toHaveBeenCalled()
    }
  )

  it.each(["web", "windows", "older macOS host"])(
    "uses the existing conversation routes on %s",
    async (host) => {
      if (host === "web") native.present = false
      else {
        native.hostInfo.mockResolvedValue({
          bridgeVersion: 1,
          serverUrl: "https://fixture.example",
          platform: host === "windows" ? "windows" : "darwin",
          version: "1.0.0",
          ...(host === "windows" ? { desktopWorkbench: true } : {}),
        })
        await initializeDesktopHost()
      }
      const view = renderApp("/conversations/new")
      expect(
        await screen.findByText("Existing conversation page")
      ).toBeVisible()
      expect(
        view.container.querySelector('[data-slot="desktop-workbench"]')
      ).toBeNull()
      expect(native.recheck).not.toHaveBeenCalled()
    }
  )

  it("shows installation and upgrade states while the Cloud pane stays available", async () => {
    const view = renderApp("/conversations/new")
    expect(await screen.findByText(title("codexTitle.missing"))).toBeVisible()
    expect(screen.getByTestId("location")).toHaveTextContent(desktopLocalPath)
    fireEvent.click(screen.getByRole("button", { name: title("installCodex") }))
    await waitFor(() =>
      expect(native.openExternal).toHaveBeenCalledWith(
        expect.stringContaining("/codex/cli")
      )
    )
    native.recheck.mockResolvedValue({
      state: "outdated",
      minimumVersion,
      version: "0.171.0",
    })
    fireEvent.click(screen.getByRole("button", { name: title("recheckCodex") }))
    expect(await screen.findByText(title("codexTitle.outdated"))).toBeVisible()
    expect(screen.getByText(/0\.171\.0.*0\.172\.0/u)).toBeVisible()
    fireEvent.click(screen.getByRole("link", { name: title("cloud") }))
    expect(await screen.findByText(title("noCloudConversations"))).toBeVisible()
    expect(
      view.container.querySelector(
        '[data-slot="desktop-workbench-codex-setup"]'
      )
    ).toBeNull()
    expect(native.recheck).toHaveBeenCalledTimes(2)
  })

  it("reopens the sidebar with the search shortcut and filters only the current source", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.approvals.mockResolvedValue([])
    routeRequest(() => ({
      items: [conversation(cloudId, "Cloud fixture", "cloud")],
    }))
    renderApp(desktopLocalPath)
    expect(
      await screen.findByRole("link", { name: localThread.title })
    ).toBeVisible()
    const sidebar = screen.getByRole("complementary")
    expect(
      within(sidebar).getByRole("link", { name: title("newLocalTask") })
    ).toHaveAttribute("aria-current", "page")
    expect(
      within(sidebar).getByRole("link", { name: title("local") })
    ).toHaveAttribute("aria-current", "location")
    expect(
      within(sidebar).getByRole("link", { name: i18n.t("common.settings") })
    ).toBeVisible()

    fireEvent.click(
      screen.getByRole("button", { name: i18n.t("nav.collapseSidebar") })
    )
    expect(screen.queryByRole("complementary")).toBeNull()
    const expand = screen.getByRole("button", {
      name: i18n.t("nav.expandSidebar"),
    })
    expect(expand).toHaveAttribute("aria-expanded", "false")
    fireEvent.click(expand)
    expect(screen.getByRole("link", { name: localThread.title })).toBeVisible()

    fireEvent.click(
      screen.getByRole("button", { name: i18n.t("nav.collapseSidebar") })
    )
    const requestsBeforeSearch = native.request.mock.calls.length
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const search = screen.getByRole("searchbox", {
      name: title("filterLoadedChats"),
    })
    expect(search).toHaveFocus()
    expect(sidebar).toContainElement(search)
    fireEvent.change(search, { target: { value: "local FIXTURE" } })
    expect(screen.getByRole("link", { name: localThread.title })).toBeVisible()
    fireEvent.change(search, { target: { value: "private search phrase" } })
    expect(screen.queryByRole("link", { name: localThread.title })).toBeNull()
    expect(screen.getByText(title("noFilterMatches"))).toBeVisible()
    expect(native.request).toHaveBeenCalledTimes(requestsBeforeSearch)
    fireEvent.keyDown(search, { key: "Escape" })
    const trigger = screen.getByRole("button", {
      name: i18n.t("common.search"),
    })
    expect(trigger).toHaveFocus()
    expect(screen.queryByRole("searchbox")).toBeNull()

    fireEvent.click(trigger)
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "private search phrase" },
    })
    fireEvent.click(screen.getByRole("link", { name: title("cloud") }))
    expect(
      await screen.findByRole("link", { name: "Cloud fixture" })
    ).toBeVisible()
    expect(
      within(sidebar).getByRole("link", { name: title("cloud") })
    ).toHaveAttribute("aria-current", "location")
    expect(
      within(sidebar).queryByRole("link", { name: title("newLocalTask") })
    ).toBeNull()
    expect(screen.queryByRole("searchbox")).toBeNull()
    expect(
      native.request.mock.calls.every(
        ([url]) => !String(url).includes("search=")
      )
    ).toBe(true)
  })

  it("searches cloud history before pagination, debounces typing, and restores the current list when cleared", async () => {
    const result = deferred()
    const cloudRequests: URL[] = []
    const searchPhrase = "Q4 account plan"
    routeRequest((url) => {
      cloudRequests.push(url)
      if (url.pathname === `/api/v1/conversations/${cloudId}`)
        return cloudDetails()
      if (url.searchParams.get("archived") === "true")
        return { items: [conversation(cloudId, "Archived cloud", "cloud")] }
      switch (url.searchParams.get("search")) {
        case searchPhrase:
          return result.promise
        case "unavailable":
          throw new Error("Synthetic search failure")
        case "no matches":
          return { items: [] }
        default:
          return {
            items: [conversation(cloudId, "First page", "cloud")],
            next_cursor: "more-unfiltered",
          }
      }
    })
    renderApp(`${desktopCloudPath}/${cloudId}`)
    const sidebar = within(await screen.findByRole("complementary"))
    expect(
      await sidebar.findByRole("link", { name: "First page" })
    ).toBeVisible()
    expect(await screen.findByText("Latest cloud message")).toBeVisible()
    expect(cloudRequests).toHaveLength(2)
    expect(
      cloudRequests.map((url) => url.searchParams.get("execution_target"))
    ).toEqual(["cloud", "cloud"])
    fireEvent.click(
      screen.getByRole("button", { name: i18n.t("common.search") })
    )
    const search = screen.getByRole("searchbox")

    vi.useFakeTimers()
    try {
      const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
      const change = (value: string) =>
        fireEvent.change(search, { target: { value } })
      change("Q4")
      await advance(200)
      change(`  ${searchPhrase}  `)
      await advance(299)
      expect(cloudRequests).toHaveLength(2)
      expect(sidebar.getByRole("status")).toHaveAttribute("aria-busy", "true")
      expect(sidebar.queryByRole("link", { name: "First page" })).toBeNull()
      expect(
        sidebar.queryByRole("button", { name: i18n.t("common.loadMore") })
      ).toBeNull()
      await advance(1)
      expect(cloudRequests).toHaveLength(3)
      expect(Object.fromEntries(cloudRequests[2].searchParams)).toEqual({
        archived: "false",
        execution_target: "cloud",
        limit: "30",
        search: searchPhrase,
      })
      await act(async () =>
        result.resolve({
          items: [
            conversation(unknownTargetId, "Match in an older message", "cloud"),
            conversation(serverLocalId, "Legacy local match", "local"),
          ],
        })
      )
      await advance(10)
      expect(
        sidebar.getByRole("link", { name: "Match in an older message" })
      ).toBeVisible()
      expect(sidebar.queryByText("Legacy local match")).toBeNull()
      change("no matches")
      await advance(300)
      expect(cloudRequests).toHaveLength(4)
      await advance(10)
      expect(sidebar.getByRole("status")).toHaveTextContent(
        i18n.t("conversation.searchEmpty")
      )
      change("unavailable")
      await advance(300)
      expect(cloudRequests).toHaveLength(5)
      await advance(10)
      expect(sidebar.getByRole("alert")).toHaveTextContent(
        title("cloudLoadFailed")
      )
      expect(
        sidebar.getByRole("button", { name: i18n.t("common.retry") })
      ).toBeEnabled()
      change("")
      expect(sidebar.getByRole("link", { name: "First page" })).toBeVisible()
      expect(sidebar.queryByRole("alert")).toBeNull()
      await advance(310)
      expect(cloudRequests).toHaveLength(5)

      change("Q4")
      fireEvent.click(
        sidebar.getByRole("link", { name: i18n.t("nav.archived") })
      )
      await advance(300)
      expect(cloudRequests).toHaveLength(6)
      await advance(10)
      expect(
        sidebar.getByRole("link", { name: "Archived cloud" })
      ).toBeVisible()
      expect(screen.queryByRole("searchbox")).toBeNull()
      expect(cloudRequests).toHaveLength(6)
      expect(Object.fromEntries(cloudRequests[5].searchParams)).toEqual({
        archived: "true",
        execution_target: "cloud",
        limit: "30",
      })
      expect(native.recheck).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(["cloud", "local"] as const)(
    "only links an automation notification to a verified cloud chat (%s)",
    async (target) => {
      routeRequest((url) => {
        if (url.pathname === "/api/v1/automations/completion-notifications") {
          return {
            latest_unread: {
              conversation_id: cloudId,
              completed_at: "2026-12-01T00:00:00Z",
            },
          }
        }
        if (url.pathname === `/api/v1/conversations/${cloudId}`) {
          return { ...cloudDetails(target), archived: true }
        }
        return { items: [] }
      })
      renderApp(desktopLocalPath)
      const label = i18n.t("nav.automationNotifications")
      fireEvent.click(await screen.findByRole("button", { name: label }))
      const notifications = await screen.findByRole("dialog", { name: label })
      if (target === "local") {
        expect(
          await within(notifications).findByText(
            i18n.t("nav.automationNotificationsEmpty")
          )
        ).toBeVisible()
        expect(within(notifications).queryByRole("link")).toBeNull()
      } else {
        const link = await within(notifications).findByRole("link", {
          name: "Cloud fixture",
        })
        expect(link).toHaveAttribute(
          "href",
          `${desktopCloudPath}/${cloudId}?archived=true`
        )
        fireEvent.click(link)
        expect(await screen.findByText("Latest cloud message")).toBeVisible()
        await waitFor(() =>
          expect(screen.queryByRole("dialog", { name: label })).toBeNull()
        )
      }
      expect(
        native.request.mock.calls.every(
          ([, init]) => (init?.method ?? "GET") === "GET"
        )
      ).toBe(true)
    }
  )

  it("keeps keyboard focus on the preview close button while the renderer loads and returns it on Escape", async () => {
    const renderer = deferred()
    vi.doMock(
      import("@/features/conversations/conversation-office-preview"),
      async (loadRenderer) => {
        await renderer.promise
        return loadRenderer()
      }
    )
    try {
      routeRequest((url) =>
        url.pathname === `/api/v1/conversations/${cloudId}`
          ? cloudDetails()
          : { items: [] }
      )
      const user = userEvent.setup()
      renderApp(`${desktopCloudPath}/${cloudId}`)
      const opener = await screen.findByRole("button", {
        name: title("previewFile", { name: artifact.name }),
      })
      opener.focus()
      await user.keyboard("{Enter}")
      const dialog = await screen.findByRole("dialog", { name: artifact.name })
      expect(
        within(dialog).getByText(i18n.t("officePreview.loading"))
      ).toBeVisible()
      const close = within(dialog).getByRole("button", {
        name: i18n.t("officePreview.close"),
      })
      await waitFor(() => expect(close).toHaveFocus())
      await act(async () => renderer.resolve(undefined))
      expect(
        await within(dialog).findByText("Cloud artifact preview")
      ).toBeVisible()
      expect(
        within(dialog).getByRole("button", {
          name: i18n.t("officePreview.close"),
        })
      ).toBe(close)
      expect(close).toHaveFocus()
      await user.keyboard("{Escape}")
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull()
        expect(opener).toHaveFocus()
      })
    } finally {
      renderer.resolve(undefined)
      vi.doUnmock("@/features/conversations/conversation-office-preview")
    }
  })

  it("keeps Save As and Close available when a cloud file viewer fails to load", async () => {
    routeRequest((url) =>
      url.pathname === `/api/v1/conversations/${cloudId}`
        ? { ...cloudDetails(), files: [archiveArtifact] }
        : { items: [] }
    )
    const onCaughtError = vi.fn()
    renderApp(`${desktopCloudPath}/${cloudId}`, { onCaughtError })
    const opener = await screen.findByRole("button", {
      name: title("previewFile", { name: archiveArtifact.name }),
    })
    fireEvent.click(opener)
    const dialog = await screen.findByRole("dialog", {
      name: archiveArtifact.name,
    })
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      i18n.t("filePreview.contentUnavailable")
    )
    expect(onCaughtError).toHaveBeenCalledWith(
      expect.objectContaining({
        cause: expect.objectContaining({
          message: "Cloud archive viewer chunk failed to load",
        }),
      }),
      expect.any(Object)
    )
    fireEvent.click(
      within(dialog).getByRole("button", { name: title("saveAs") })
    )
    await waitFor(() =>
      expect(native.save).toHaveBeenCalledExactlyOnceWith(
        cloudId,
        archiveArtifact.id,
        archiveArtifact.name
      )
    )
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: i18n.t("officePreview.close"),
      })
    )
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull()
      expect(opener).toHaveFocus()
    })
    expect(screen.getByText("Latest cloud message")).toBeVisible()
  })

  it.each([
    ["artifacts", [imageArtifact]],
    ["openInWeb", []],
  ] as const)(
    "moves focus to %s when a cloud refresh removes the currently previewed file",
    async (fallbackControl, remainingFiles) => {
      const openStream = vi.fn(createCloudStream)
      let snapshot = { ...cloudDetails(), files: [artifact, ...remainingFiles] }
      routeRequest(
        (url) =>
          url.pathname === `/api/v1/conversations/${cloudId}`
            ? snapshot
            : { items: [] },
        (url, init) =>
          url.pathname === eventPath
            ? openStream(init?.signal).response
            : undefined
      )
      renderApp(`${desktopCloudPath}/${cloudId}`)
      const opener = await screen.findByRole("button", {
        name: title("previewFile", { name: artifact.name }),
      })
      opener.focus()
      await userEvent.keyboard("{Enter}")
      const dialog = await screen.findByRole("dialog", { name: artifact.name })
      expect(
        await within(dialog).findByText("Cloud artifact preview")
      ).toBeVisible()
      const close = within(dialog).getByRole("button", {
        name: i18n.t("officePreview.close"),
      })
      await waitFor(() => {
        expect(close).toHaveFocus()
        expect(openStream).toHaveBeenCalledOnce()
      })

      snapshot = {
        ...snapshot,
        files: [...remainingFiles],
        last_event_id: `${cloudId}:9`,
      }
      const [stream] = openStream.mock.results
      if (stream?.type !== "return")
        throw new Error("Cloud stream did not open")
      act(() =>
        stream.value.emit(9, "conversation.status.changed", {
          schema_version: 1,
          turn_id: null,
          turn_status: null,
          conversation_execution_status: "running",
        })
      )

      await waitFor(() => {
        expect(dialog).not.toBeInTheDocument()
        expect(opener).not.toBeInTheDocument()
        expect(screen.queryByText("Cloud artifact preview")).toBeNull()
        expect(
          screen.getByRole("button", { name: title(fallbackControl) })
        ).toHaveFocus()
      })
    }
  )

  it("opens an interactive cloud task without Codex, saves by file ID, and rejects a non-cloud history page", async () => {
    routeRequest((url) => {
      if (url.pathname === `/api/v1/conversations/${cloudId}`) {
        return url.searchParams.has("around_turn")
          ? {
              ...cloudDetails("local"),
              title: "Older legacy metadata",
              messages: [
                {
                  id: "old",
                  role: "assistant",
                  content: "Legacy private message",
                },
              ],
            }
          : cloudDetails()
      }
      if (url.searchParams.get("archived") === "true") {
        return {
          items: [conversation(cloudId, "Archived cloud fixture", "cloud")],
        }
      }
      if (url.searchParams.has("cursor")) {
        return {
          items: [
            conversation(serverLocalId, "Paged legacy local", "local"),
            conversation(cloudId, "Cloud fixture", "cloud"),
          ],
        }
      }
      return {
        items: [
          conversation(serverLocalId, "Legacy local", "local"),
          conversation(unknownTargetId, "Missing source"),
        ],
        next_cursor: "next-page",
      }
    })

    renderApp(`/applications/${appId}/run/${cloudId}`)
    expect(await screen.findByText("Latest cloud message")).toBeVisible()
    expect(screen.getByTestId("location")).toHaveTextContent(
      `${desktopCloudPath}/${cloudId}`
    )
    expect(screen.queryByRole("textbox")).toBeNull()
    expect(screen.queryByText("Legacy local")).toBeNull()
    expect(screen.queryByText("Missing source")).toBeNull()
    expect(native.recheck).not.toHaveBeenCalled()
    fireEvent.click(
      within(screen.getByRole("complementary")).getByRole("button", {
        name: i18n.t("common.loadMore"),
      })
    )
    expect(
      await screen.findByRole("link", { name: "Cloud fixture" })
    ).toBeVisible()
    expect(screen.queryByText("Paged legacy local")).toBeNull()

    fireEvent.click(screen.getByRole("button", { name: title("openInWeb") }))
    await waitFor(() =>
      expect(native.openExternal).toHaveBeenCalledWith(
        `https://fixture.example/applications/${appId}/run/${cloudId}`
      )
    )
    const artifactEntry = screen.getByRole("button", {
      name: title("artifacts"),
    })
    const artifactRegion = screen.getByRole("region", {
      name: title("artifacts"),
    })
    const artifactHeading = within(artifactRegion).getByRole("heading")
    expect(artifactEntry).toHaveAttribute("aria-controls", artifactRegion.id)
    fireEvent.click(artifactEntry)
    expect(artifactHeading.scrollIntoView).toHaveBeenCalledWith({
      behavior: "instant",
      block: "start",
    })
    expect(artifactHeading).toHaveFocus()
    const previewButton = within(artifactRegion).getByRole("button", {
      name: title("previewFile", { name: artifact.name }),
    })
    fireEvent.click(previewButton)
    const dialog = await screen.findByRole("dialog", { name: artifact.name })
    expect(
      await within(dialog).findByText("Cloud artifact preview")
    ).toBeVisible()
    const contentRequest = native.request.mock.calls
      .map(([url]) => new URL(String(url)))
      .find((url) => url.pathname.endsWith(`/files/${fileId}/content`))
    expect(contentRequest?.searchParams.get("execution_target")).toBe("cloud")
    expect(
      within(dialog).queryByRole("button", {
        name: i18n.t("officePreview.downloadNamed", { name: artifact.name }),
      })
    ).toBeNull()
    fireEvent.click(
      within(dialog).getByRole("button", { name: title("saveAs") })
    )
    await waitFor(() =>
      expect(native.save).toHaveBeenCalledWith(cloudId, fileId, artifact.name)
    )
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: title("saveAs") })
      ).toBeEnabled()
    )
    expect(within(dialog).queryByRole("alert")).toBeNull()
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: i18n.t("officePreview.close"),
      })
    )
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull()
      expect(previewButton).toHaveFocus()
    })
    fireEvent.click(
      within(screen.getByRole("main")).getByRole("button", {
        name: i18n.t("common.loadMore"),
      })
    )
    expect(await screen.findByText(title("cloudUnavailable"))).toBeVisible()
    expect(screen.queryByText("Latest cloud message")).toBeNull()
    expect(screen.queryByText("Legacy private message")).toBeNull()
    expect(
      screen.queryByRole("button", { name: title("openInWeb") })
    ).toBeNull()
    fireEvent.click(screen.getByRole("link", { name: i18n.t("nav.archived") }))
    expect(
      await screen.findByRole("link", { name: "Archived cloud fixture" })
    ).toHaveAttribute("href", `${desktopCloudPath}/${cloudId}?archived=true`)
  })

  it("does not display or enable downloads for a server-stored legacy Local record", async () => {
    routeRequest((url) =>
      url.pathname === `/api/v1/conversations/${cloudId}`
        ? cloudDetails("local")
        : { items: [] }
    )
    renderApp(`/conversations/${cloudId}`)
    expect(await screen.findByText(title("cloudUnavailable"))).toBeVisible()
    expect(screen.queryByText("Latest cloud message")).toBeNull()
    expect(
      screen.queryByRole("button", { name: title("openInWeb") })
    ).toBeNull()
    expect(native.recheck).not.toHaveBeenCalled()
    expect(
      native.request.mock.calls.some(
        ([url]) => new URL(String(url)).pathname === eventPath
      )
    ).toBe(false)
  })

  it("resumes only after fresh Cloud detail, then refreshes persisted messages, artifacts, and status while the stream stays open", async () => {
    const firstDetail = deferred()
    const detailPath = `/api/v1/conversations/${cloudId}`
    const streams: Array<{
      url: URL
      init?: RequestInit
      stream: ReturnType<typeof createCloudStream>
    }> = []
    let detailReads = 0
    const initial = { ...cloudDetails(), execution_status: "idle" }
    let snapshot = initial
    routeRequest(
      (url) => {
        if (url.pathname === detailPath) {
          detailReads += 1
          return detailReads === 1 ? firstDetail.promise : snapshot
        }
        return { items: [snapshot] }
      },
      (url, init) => {
        if (url.pathname !== eventPath) return
        const stream = createCloudStream(init?.signal)
        streams.push({ url, init, stream })
        return stream.response
      }
    )
    renderApp(`${desktopCloudPath}/${cloudId}`)
    await waitFor(() => expect(detailReads).toBe(1))
    expect(streams).toHaveLength(0)
    await act(async () => firstDetail.resolve(initial))
    expect(await screen.findByText("Latest cloud message")).toBeVisible()
    await waitFor(() => expect(streams).toHaveLength(1))
    const [active] = streams
    expect(active.url.searchParams.get("execution_target")).toBe("cloud")
    expect(active.url.searchParams.get("last_event_id")).toBe(`${cloudId}:8`)
    expect(new Headers(active.init?.headers).get("Last-Event-ID")).toBe(
      `${cloudId}:8`
    )
    snapshot = {
      ...snapshot,
      title: "Updated cloud chat",
      execution_status: "running",
      last_event_id: `${cloudId}:9`,
    }
    act(() =>
      active.stream.emit(9, "conversation.status.changed", {
        schema_version: 1,
        turn_id: null,
        turn_status: null,
        conversation_execution_status: "running",
      })
    )
    expect(await screen.findByText(i18n.t("statuses.running"))).toBeVisible()
    expect(
      await screen.findByRole("link", { name: "Updated cloud chat" })
    ).toBeVisible()

    const newMessageId = "70000000-0000-4000-8000-000000000001"
    snapshot = {
      ...snapshot,
      last_event_id: `${cloudId}:10`,
      messages: [
        ...snapshot.messages,
        {
          id: newMessageId,
          role: "assistant",
          content: "A persisted cloud reply",
          sequence_no: 3,
        },
      ],
    }
    act(() =>
      active.stream.emit(10, "item/completed", {
        schema_version: 2,
        source: "codex_app_server",
        method: "item/completed",
        params: {
          threadId: "thread-fixture",
          turnId: "turn-fixture",
          item: {
            type: "agentMessage",
            id: "native-message",
            text: "Reply",
            phase: "final_answer",
          },
        },
        local: { message_id: newMessageId },
      })
    )
    expect(await screen.findByText("A persisted cloud reply")).toBeVisible()

    snapshot = {
      ...snapshot,
      last_event_id: `${cloudId}:11`,
      files: [artifact, imageArtifact],
    }
    act(() =>
      active.stream.emit(11, "conversation.artifact.created", {
        schema_version: 1,
        file_id: imageArtifact.id,
        display_name: imageArtifact.name,
        mime_type: imageArtifact.mime_type,
        size_bytes: 64,
      })
    )
    expect(await screen.findByText(imageArtifact.name)).toBeVisible()
    expect(detailReads).toBe(4)
    expect(active.init?.signal?.aborted).toBe(false)

    fireEvent.click(screen.getByRole("link", { name: title("local") }))
    await waitFor(() => expect(active.init?.signal?.aborted).toBe(true))
    fireEvent.click(screen.getByRole("link", { name: title("cloud") }))
    fireEvent.click(
      await screen.findByRole("link", { name: "Updated cloud chat" })
    )
    await waitFor(() => expect(streams).toHaveLength(2))
    expect(detailReads).toBe(5)
    expect(streams[1].url.searchParams.get("last_event_id")).toBe(
      `${cloudId}:11`
    )
  })

  it("hides a previously verified Cloud chat when the live endpoint denies access", async () => {
    const denial = deferred()
    let streamSignal: AbortSignal | null | undefined
    routeRequest(
      (url) =>
        url.pathname === `/api/v1/conversations/${cloudId}`
          ? cloudDetails()
          : { items: [] },
      (url, init) => {
        if (url.pathname !== eventPath) return
        streamSignal = init?.signal
        return denial.promise.then(
          () =>
            new Response(null, {
              status: 404,
              headers: { "x-linksense-desktop-protocol": "1" },
            })
        )
      }
    )
    renderApp(`${desktopCloudPath}/${cloudId}`)
    expect(await screen.findByText("Latest cloud message")).toBeVisible()
    await waitFor(() => expect(streamSignal?.aborted).toBe(false))
    await act(async () => denial.resolve(null))
    expect(await screen.findByText(title("cloudUnavailable"))).toBeVisible()
    expect(screen.queryByText("Latest cloud message")).toBeNull()
    expect(
      screen.queryByRole("button", { name: title("openInWeb") })
    ).toBeNull()
    expect(streamSignal?.aborted).toBe(true)
  })

  it("scopes media preview and HTML open and renewal, and cancels transport on close and account replacement", async () => {
    const previewLinks: Array<{ url: URL; init?: RequestInit }> = []
    const htmlRequests: typeof previewLinks = []
    const pendingImage = deferred()
    let currentSse: AbortSignal | null | undefined
    const sessionId = "a".repeat(64)
    routeRequest(
      (url) =>
        url.pathname === `/api/v1/conversations/${cloudId}`
          ? { ...cloudDetails(), files: [htmlArtifact, imageArtifact] }
          : { items: [] },
      (url, init) => {
        if (url.pathname === eventPath) {
          currentSse = init?.signal
          return createCloudStream(currentSse).response
        }
        if (url.pathname.endsWith(`/${imageArtifact.id}/preview`)) {
          previewLinks.push({ url, init })
          return pendingImage.promise.then(() =>
            response({
              url: "https://fixture.example/preview-image.png",
              expires_at: dayjs().add(15, "minute").toISOString(),
            })
          )
        }
        if (!url.pathname.endsWith(`/${htmlArtifact.id}/html-preview`)) return
        htmlRequests.push({ url, init })
        return response({
          session_id: sessionId,
          entry_url: `/html-preview/${sessionId}/index.html`,
          html: "<h1>Cloud HTML fixture</h1>",
          expires_at: dayjs()
            .add(htmlRequests.length === 1 ? 2 : 15, "minute")
            .toISOString(),
          missing_resources: [],
        })
      }
    )
    const view = renderApp(`${desktopCloudPath}/${cloudId}`)
    const preview = (name: string) =>
      screen.findByRole("button", { name: title("previewFile", { name }) })
    fireEvent.click(await preview(imageArtifact.name))
    await waitFor(() => expect(previewLinks).toHaveLength(1))
    expect(previewLinks[0].url.searchParams.get("execution_target")).toBe(
      "cloud"
    )
    expect(previewLinks[0].init?.method).toBe("POST")
    const dialog = await screen.findByRole("dialog", {
      name: imageArtifact.name,
    })
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: i18n.t("officePreview.close"),
      })
    )
    await waitFor(() =>
      expect(previewLinks[0].init?.signal?.aborted).toBe(true)
    )
    await act(async () => pendingImage.resolve(null))

    fireEvent.click(await preview(htmlArtifact.name))
    await waitFor(() => expect(htmlRequests).toHaveLength(2), {
      timeout: 2_500,
    })
    expect(
      htmlRequests.map(({ url, init }) => [
        url.searchParams.get("execution_target"),
        init?.method,
        JSON.parse(String(init?.body)),
      ])
    ).toEqual([
      ["cloud", "POST", {}],
      ["cloud", "POST", { session_id: sessionId }],
    ])
    const outgoing = currentSse
    act(() => {
      beginLoginSession("sign-in")
      view.switchAccount()
    })
    await waitFor(() => {
      expect(outgoing?.aborted).toBe(true)
      expect(htmlRequests[1].init?.signal?.aborted).toBe(true)
      expect(screen.queryByRole("dialog")).toBeNull()
    })
  })

  it("requires a native window choice and per-action decisions, then stops Computer Use without interrupting the turn", async () => {
    const picker = deferred()
    const stopping = deferred()
    const windowName = "Fixture editor — sample.txt"
    const target = {
      state: "active",
      target: windowName,
      turnId: turn.id,
      expiresAt: dayjs().add(5, "minute").toISOString(),
    }
    let pendingApprovals: unknown[] = []
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    native.history.mockResolvedValue({ turns: [turn] })
    native.approvals.mockImplementation(async () => pendingApprovals)
    native.respond
      .mockReturnValueOnce(picker.promise)
      .mockResolvedValue(undefined)
    native.stopComputer.mockReturnValue(stopping.promise)
    renderApp(`${desktopLocalPath}/${localId}`)
    await waitFor(() =>
      expect(native.computerStatus).toHaveBeenCalledExactlyOnceWith(localId)
    )

    const observe = {
      id: "observe",
      threadId: localId,
      turnId: turn.id,
      itemId: "observe-item",
      kind: "computerObserve",
    }
    const request = (approval: typeof observe) => {
      pendingApprovals = [approval]
      broadcast({
        kind: "approvalRequested",
        threadId: approval.threadId,
        turnId: approval.turnId,
        approval,
      })
    }
    const statusChanged = (computer: unknown) =>
      broadcast({
        kind: "computerStatus",
        threadId: localId,
        turnId: turn.id,
        computer,
      })

    request(observe)
    expect(
      await screen.findByText(title("computer.observeDisclosure"))
    ).toBeVisible()
    expect(native.respond).not.toHaveBeenCalled()
    const observeCard = screen.getByRole("region", {
      name: title("computer.observeApproval"),
    })
    const select = within(observeCard).getByRole("button", {
      name: i18n.t("desktopComputerUse.selectAction"),
    })
    fireEvent.click(select)
    fireEvent.click(select)
    expect(select).toBeDisabled()
    expect(native.respond).toHaveBeenCalledExactlyOnceWith(
      localId,
      observe.id,
      true
    )
    const selecting = { state: "selecting", turnId: turn.id }
    native.computerStatus.mockResolvedValue(selecting)
    statusChanged(selecting)
    expect(
      await screen.findByRole("button", { name: title("computer.stop") })
    ).toBeEnabled()
    expect(
      screen.getByText(i18n.t("desktopComputerUse.selecting"))
    ).toBeVisible()
    pendingApprovals = []
    native.computerStatus.mockResolvedValue(target)
    statusChanged(target)
    await act(async () => picker.resolve(undefined))
    expect(
      await screen.findByText(
        i18n.t("desktopWorkbench.computer.active", { window: windowName })
      )
    ).toBeVisible()
    await waitFor(() => expect(observeCard).not.toBeInTheDocument())
    const user = userEvent.setup()
    const windowLabel = i18n.t("desktopWorkbench.computer.window", {
      window: windowName,
    })
    const windowDetails = screen.getByRole("button", { name: windowLabel })
    windowDetails.focus()
    await user.keyboard("{Enter}")
    expect(
      await screen.findByRole("dialog", { name: windowLabel })
    ).toBeVisible()
    await user.keyboard("{Escape}")
    await waitFor(() => expect(windowDetails).toHaveFocus())

    const reobserve = {
      ...observe,
      id: "reobserve",
      itemId: "reobserve-item",
      target: windowName,
    }
    request(reobserve)
    const currentObservation = await screen.findByRole("region", {
      name: title("computer.observeApproval"),
    })
    expect(
      within(currentObservation).getByText(
        i18n.t("desktopWorkbench.computer.window", { window: windowName })
      )
    ).toBeVisible()
    expect(
      within(currentObservation).queryByRole("button", {
        name: i18n.t("desktopComputerUse.selectAction"),
      })
    ).toBeNull()
    pendingApprovals = []
    fireEvent.click(
      within(currentObservation).getByRole("button", {
        name: title("allowOnce"),
      })
    )
    await waitFor(() =>
      expect(native.respond).toHaveBeenLastCalledWith(
        localId,
        reobserve.id,
        true
      )
    )

    const click = {
      ...observe,
      id: "click",
      itemId: "click-item",
      kind: "computerClick",
      target: windowName,
      ref: "@sample:e1",
    }
    request(click)
    const clickCard = await screen.findByRole("region", {
      name: i18n.t("desktopComputerUse.approvalClickQuestion"),
    })
    expect(
      within(clickCard).getByText(
        i18n.t("desktopWorkbench.computer.element", { ref: click.ref })
      )
    ).toBeVisible()
    pendingApprovals = []
    fireEvent.click(
      within(clickCard).getByRole("button", { name: title("deny") })
    )
    await waitFor(() =>
      expect(native.respond).toHaveBeenLastCalledWith(localId, click.id, false)
    )

    const type = {
      ...click,
      id: "type",
      itemId: "type-item",
      kind: "computerType",
      text: "    literal <note> text\n",
    }
    request(type)
    const content = await screen.findByRole("figure", {
      name: title("computer.inputText"),
    })
    expect(content.querySelector("pre")?.textContent).toBe(type.text)
    pendingApprovals = []
    fireEvent.click(screen.getByRole("button", { name: title("allowOnce") }))
    await waitFor(() =>
      expect(native.respond).toHaveBeenLastCalledWith(localId, type.id, true)
    )

    const stop = screen.getByRole("button", { name: title("computer.stop") })
    fireEvent.click(stop)
    fireEvent.click(stop)
    expect(stop).toBeDisabled()
    expect(native.stopComputer).toHaveBeenCalledExactlyOnceWith(
      localId,
      turn.id
    )
    const stopped = { state: "stopped", turnId: turn.id }
    native.computerStatus.mockResolvedValue(stopped)
    statusChanged(stopped)
    await act(async () => stopping.resolve(undefined))
    expect(
      await screen.findByText(i18n.t("desktopComputerUse.descriptionStopped"))
    ).toBeVisible()
    expect(native.interrupt).not.toHaveBeenCalled()
    expect(
      screen.getByRole("button", { name: i18n.t("conversation.stop") })
    ).toBeEnabled()
  })

  it("shows an explicit Computer Use unavailable state", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    native.history.mockResolvedValue({ turns: [turn] })
    native.computerStatus.mockResolvedValue({
      state: "error",
      error: "COMPUTER_UNAVAILABLE",
    })
    renderApp(`${desktopLocalPath}/${localId}`)
    expect(
      await screen.findByText(title("computerUseUnavailable"))
    ).toBeVisible()
    expect(
      screen.queryByRole("button", { name: title("computer.stop") })
    ).toBeNull()
  })

  it("opens Accessibility guidance only on request and discards late Computer Use status and approvals from another scope", async () => {
    const olderTurn = { ...turn, id: "previous-turn", status: "completed" }
    const delayedStatus = deferred()
    const windowName = "A window from an earlier turn"
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    native.history.mockResolvedValue({ turns: [turn, olderTurn] })
    native.approvals.mockResolvedValue([])
    const permissionMissing = {
      state: "error",
      turnId: turn.id,
      error: "COMPUTER_PERMISSION_REQUIRED",
    }
    native.computerStatus
      .mockReturnValueOnce(delayedStatus.promise)
      .mockResolvedValue(permissionMissing)
    native.checkComputerPermission.mockResolvedValue({
      kind: "accessibility",
      status: "notGranted",
      reason: "checked",
    })
    const view = renderApp(`${desktopLocalPath}/${localId}`)
    await waitFor(() =>
      expect(native.computerStatus).toHaveBeenCalledExactlyOnceWith(localId)
    )
    const event = {
      kind: "computerStatus",
      threadId: localId,
      turnId: turn.id,
      computer: permissionMissing,
    }
    broadcast(event, otherOwner)
    broadcast(event, owner, "obsolete")
    broadcast({ ...event, turnId: olderTurn.id })
    broadcast({
      ...event,
      turnId: olderTurn.id,
      computer: { ...permissionMissing, turnId: olderTurn.id },
    })
    expect(native.computerStatus).toHaveBeenCalledTimes(1)
    broadcast(event)
    const permission = i18n.t("desktopComputerPermissions.accessibility")
    const guide = i18n.t("desktopComputerPermissions.title", { permission })
    const configure = await screen.findByRole("button", { name: guide })
    expect(native.checkComputerPermission).not.toHaveBeenCalled()
    expect(native.computerStatusOptions.mock.calls[0]?.[0].signal.aborted).toBe(
      true
    )
    await act(async () =>
      delayedStatus.resolve({
        state: "active",
        turnId: olderTurn.id,
        target: windowName,
        expiresAt: dayjs().add(5, "minute").toISOString(),
      })
    )
    expect(screen.queryByText(windowName, { exact: false })).toBeNull()
    expect(configure).toBeVisible()
    configure.focus()
    fireEvent.click(configure)
    const dialog = await screen.findByRole("dialog", { name: guide })
    await waitFor(() =>
      expect(native.checkComputerPermission).toHaveBeenCalledExactlyOnceWith(
        "accessibility"
      )
    )
    fireEvent.keyDown(dialog, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await waitFor(() => expect(configure).toHaveFocus())

    const staleApproval = {
      id: "stale-computer",
      threadId: localId,
      turnId: olderTurn.id,
      itemId: "stale-type",
      kind: "computerType",
      target: windowName,
      ref: "@sample:e1",
      text: "Must not appear",
    }
    const priorApprovalReads = native.approvals.mock.calls.length
    broadcast({
      kind: "approvalRequested",
      threadId: localId,
      turnId: staleApproval.turnId,
      approval: staleApproval,
    })
    expect(native.approvals).toHaveBeenCalledTimes(priorApprovalReads)
    native.approvals.mockResolvedValue([staleApproval])
    broadcast({
      kind: "approvalResolved",
      threadId: localId,
      turnId: turn.id,
      approvalId: "already-answered",
    })
    await waitFor(() =>
      expect(native.approvals).toHaveBeenCalledTimes(priorApprovalReads + 1)
    )
    expect(screen.queryByText(staleApproval.text)).toBeNull()
    expect(
      screen.queryByRole("button", { name: title("allowOnce") })
    ).toBeNull()

    const accountStatus = deferred()
    native.computerStatus
      .mockReturnValueOnce(accountStatus.promise)
      .mockResolvedValue({ state: "idle" })
    broadcast(event)
    await waitFor(() => expect(native.computerStatus).toHaveBeenCalledTimes(3))
    act(() => {
      beginLoginSession("sign-in")
      view.switchAccount()
    })
    expect(native.computerStatusOptions.mock.calls[2]?.[0].signal.aborted).toBe(
      true
    )
    await act(async () =>
      accountStatus.resolve({
        state: "active",
        turnId: turn.id,
        target: windowName,
        expiresAt: dayjs().add(5, "minute").toISOString(),
      })
    )
    expect(screen.queryByText(windowName, { exact: false })).toBeNull()
    expect(screen.queryByRole("button", { name: guide })).toBeNull()
    expect(native.respond).not.toHaveBeenCalled()
  })

  it("explains picker cancellation and expiration and removes controls when a new turn starts", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    native.history.mockResolvedValue({ turns: [turn] })
    native.approvals.mockResolvedValue([])
    const canceled = {
      state: "error",
      turnId: turn.id,
      error: "COMPUTER_CANCELED",
    }
    native.computerStatus.mockResolvedValue(canceled)
    renderApp(`${desktopLocalPath}/${localId}`)
    expect(
      await screen.findByText(title("computer.pickerCanceled"))
    ).toBeVisible()
    const expired = { ...canceled, error: "COMPUTER_GRANT_EXPIRED" }
    native.computerStatus.mockResolvedValue(expired)
    broadcast({
      kind: "computerStatus",
      threadId: localId,
      turnId: turn.id,
      computer: expired,
    })
    const expiredMessage = i18n.t("desktopComputerUse.descriptionExpired")
    expect(await screen.findByText(expiredMessage)).toBeVisible()
    expect(
      screen.queryByRole("button", { name: title("computer.stop") })
    ).toBeNull()
    expect(native.checkComputerPermission).not.toHaveBeenCalled()

    native.computerStatus.mockResolvedValue({ state: "idle" })
    native.history.mockResolvedValue({
      turns: [{ ...turn, status: "completed" }],
    })
    broadcast({
      kind: "turnCompleted",
      threadId: localId,
      turnId: turn.id,
      turn: { ...turn, status: "completed" },
    })
    const next = { ...turn, id: "next-turn" }
    broadcast({
      kind: "turnStarted",
      threadId: localId,
      turnId: next.id,
      turn: next,
    })
    await waitFor(() => expect(screen.queryByText(expiredMessage)).toBeNull())
    expect(native.stopComputer).not.toHaveBeenCalled()
    expect(native.interrupt).not.toHaveBeenCalled()
  })

  it("describes local execution and the fixed confirmation policy without starting a task", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [] })
    renderApp(desktopLocalPath)

    const composer = within(
      await screen.findByRole("form", {
        name: i18n.t("conversation.messageInput"),
      })
    )
    const policyLabel = title("approvalPolicyLabel")
    const policyDescription = title("approvalPolicyDescription")
    expect(composer.getByText(title("local"))).toBeVisible()
    expect(screen.getByText(title("localInferenceNotice"))).toBeVisible()
    expect(screen.queryByText(policyDescription)).not.toBeInTheDocument()
    const input = composer.getByRole("textbox")
    fireEvent.change(input, { target: { value: "Keep this draft" } })
    const trigger = composer.getByRole("button", { name: policyLabel })
    expect(trigger).toHaveAttribute("type", "button")
    trigger.focus()
    await userEvent.keyboard("{Enter}")
    const dialog = await screen.findByRole("dialog", { name: policyLabel })
    expect(within(dialog).getByText(policyDescription)).toBeVisible()
    expect(within(dialog).queryByRole("radio")).not.toBeInTheDocument()

    await userEvent.keyboard("{Escape}")
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(trigger).toHaveFocus()
    expect(input).toHaveValue("Keep this draft")
    expect(native.start).not.toHaveBeenCalled()
    expect(native.approvals).not.toHaveBeenCalled()
  })

  it("formats a completed local reply without fetching images or turning its links into controls", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({
      turns: [
        {
          ...turn,
          status: "completed",
          items: [
            { id: "request", kind: "user", text: "**Draft**" },
            {
              id: "result",
              kind: "assistant",
              text: "## Summary\n\n- [Source](https://example.test)\n\n![Remote image](https://example.test/pixel)",
            },
          ],
        },
      ],
    })
    renderApp(`${desktopLocalPath}/${localId}`)
    const reply = within(
      await screen.findByRole("article", {
        name: title("role.assistant"),
      })
    )
    expect(await reply.findByRole("heading", { name: "Summary" })).toBeVisible()
    expect(reply.getByRole("listitem")).toHaveTextContent("Source")
    expect(reply.queryByRole("link")).toBeNull()
    expect(reply.queryByRole("img")).toBeNull()
    expect(
      screen.getByRole("article", { name: title("role.user") })
    ).toHaveTextContent("**Draft**")
  })

  it("runs and interrupts one native turn, rejects foreign notifications, and fences a stale account reply", async () => {
    const earlierList = deferred()
    const earlierDetail = deferred()
    const untitledThread = { ...localThread, title: "" }
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.workspace.mockResolvedValue({
      id: "fixture-workspace",
      name: "fixture folder",
    })
    native.threads.mockReturnValueOnce(earlierList.promise)
    native.thread.mockReturnValueOnce(earlierDetail.promise)
    native.history.mockRejectedValue(
      new Error("list_turns is not supported yet")
    )
    native.approvals.mockResolvedValue([])
    const started = deferred()
    native.start.mockReturnValue(started.promise)
    const view = renderApp("/")
    const input = await screen.findByRole("textbox", {
      name: i18n.t("conversation.messageInput"),
    })
    const composer = within(
      screen.getByRole("form", { name: i18n.t("conversation.messageInput") })
    )
    expect(composer.getByRole("textbox")).toBe(input)
    expect(await composer.findByText("Configured cloud model")).toBeVisible()
    expect(
      screen.queryByRole("button", { name: title("chooseCodex") })
    ).toBeNull()
    fireEvent.change(input, { target: { value: "Local fixture prompt" } })
    expect(
      composer.getByRole("button", { name: i18n.t("conversation.send") })
    ).toBeDisabled()
    fireEvent.click(
      composer.getByRole("button", { name: title("chooseWorkspace") })
    )
    expect(
      await composer.findByRole("button", { name: "fixture folder" })
    ).toBeVisible()
    const send = composer.getByRole("button", {
      name: i18n.t("conversation.send"),
    })
    fireEvent.click(send)
    fireEvent.click(send)
    expect(native.start).toHaveBeenCalledExactlyOnceWith(
      "fixture-workspace",
      "fixture-model",
      "low",
      "Local fixture prompt"
    )
    await act(async () => started.resolve({ thread: untitledThread, turn }))
    await waitFor(() =>
      expect(screen.getByTestId("location")).toHaveTextContent(
        `${desktopLocalPath}/${localId}`
      )
    )
    await waitFor(() => expect(native.thread).toHaveBeenCalledTimes(1))
    expect(native.threads).toHaveBeenCalledExactlyOnceWith("")
    expect(
      screen.getByRole("heading", { name: i18n.t("conversation.untitled") })
    ).toBeVisible()
    expect(screen.queryByRole("link", { name: localThread.title })).toBeNull()
    const recordedPrompt = {
      kind: "itemCompleted",
      threadId: localId,
      turnId: turn.id,
      item: { id: "first-prompt", kind: "user", text: "Local fixture prompt" },
    }
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    await act(async () => {
      broadcast(recordedPrompt, otherOwner)
      broadcast(recordedPrompt, owner, "obsolete")
    })
    expect(native.threads).toHaveBeenCalledTimes(1)
    expect(native.thread).toHaveBeenCalledTimes(1)
    broadcast(recordedPrompt)
    expect(
      await screen.findByRole("link", { name: localThread.title })
    ).toHaveAttribute("aria-current", "page")
    expect(
      await screen.findByRole("heading", { name: localThread.title })
    ).toBeVisible()
    await act(async () => {
      earlierList.resolve({ threads: [] })
      earlierDetail.resolve(untitledThread)
    })
    expect(screen.getByRole("link", { name: localThread.title })).toBeVisible()
    expect(
      screen.getByRole("heading", { name: localThread.title })
    ).toBeVisible()
    expect(screen.getByText(i18n.t("statuses.running"))).toBeVisible()
    expect(screen.getByText(recordedPrompt.item.text)).toBeVisible()
    expect(native.threads).toHaveBeenCalledTimes(2)
    expect(native.thread).toHaveBeenCalledTimes(2)
    expect(native.history).not.toHaveBeenCalled()
    expect(screen.queryByText(title("localLoadFailed"))).toBeNull()

    const delta = {
      kind: "assistantDelta",
      threadId: localId,
      turnId: turn.id,
      itemId: "fixture-text",
      delta: "Local streamed response",
    }
    broadcast({ ...delta, delta: "Other owner" }, otherOwner)
    broadcast({ ...delta, delta: "Older runtime" }, owner, "obsolete")
    broadcast(delta)
    expect(await screen.findByText(delta.delta)).toBeVisible()
    expect(screen.queryByText(/Other owner|Older runtime/u)).toBeNull()

    const approval = {
      id: "fixture-approval",
      threadId: localId,
      turnId: turn.id,
      itemId: "fixture-command",
      kind: "command",
      command: "pwd",
    }
    native.approvals.mockResolvedValueOnce([approval]).mockResolvedValue([])
    broadcast({
      kind: "approvalRequested",
      threadId: localId,
      turnId: turn.id,
      approval,
    })
    const approvalPanel = await screen.findByRole("region", {
      name: i18n.t("statuses.pendingApproval"),
    })
    expect(within(approvalPanel).getByText("pwd")).toBeVisible()
    expect(
      approvalPanel.closest('[data-slot="desktop-local-transcript"]')
    ).toBeNull()
    const allow = within(approvalPanel).getByRole("button", {
      name: title("allowOnce"),
    })
    fireEvent.click(allow)
    fireEvent.click(allow)
    await waitFor(() => expect(screen.queryByText("pwd")).toBeNull())
    expect(native.respond).toHaveBeenCalledExactlyOnceWith(
      localId,
      approval.id,
      true
    )

    const stop = screen.getByRole("button", {
      name: i18n.t("conversation.stop"),
    })
    fireEvent.click(stop)
    fireEvent.click(stop)
    expect(native.interrupt).toHaveBeenCalledExactlyOnceWith(localId, turn.id)
    const finalTitle = "Updated local fixture title"
    native.threads.mockResolvedValue({
      threads: [{ ...localThread, title: finalTitle }],
    })
    native.thread.mockResolvedValue({ ...localThread, title: finalTitle })
    native.history.mockResolvedValue({ turns: [] })
    broadcast({
      kind: "turnCompleted",
      threadId: localId,
      turnId: turn.id,
      turn: { ...turn, status: "interrupted" },
    })
    expect(
      await screen.findByText(title("turnStatus.interrupted"))
    ).toBeVisible()
    await waitFor(() =>
      expect(native.history).toHaveBeenCalledWith(localId, "")
    )
    expect(screen.queryByText(title("localLoadFailed"))).toBeNull()
    expect(await screen.findByRole("link", { name: finalTitle })).toBeVisible()
    expect(
      await screen.findByRole("heading", { name: finalTitle })
    ).toBeVisible()
    expect(
      native.request.mock.calls.map(([url]) => new URL(String(url)).pathname)
    ).toEqual(["/api/v1/me/model-preference"])

    const listReadsAfterCompletion = native.threads.mock.calls.length
    const detailReadsAfterCompletion = native.thread.mock.calls.length
    const followup = { ...turn, id: "followup-turn" }
    const followupPrompt = "Local fixture follow-up"
    native.continue.mockResolvedValue(followup)
    fireEvent.change(
      screen.getByRole("textbox", {
        name: i18n.t("conversation.messageInput"),
      }),
      { target: { value: followupPrompt } }
    )
    fireEvent.click(
      screen.getByRole("button", { name: i18n.t("conversation.send") })
    )
    expect(native.continue).toHaveBeenCalledExactlyOnceWith(
      localId,
      "fixture-model",
      "low",
      followupPrompt
    )
    await waitFor(() =>
      expect(native.thread).toHaveBeenCalledTimes(
        detailReadsAfterCompletion + 1
      )
    )
    expect(native.threads).toHaveBeenCalledTimes(listReadsAfterCompletion)
    broadcast({
      ...recordedPrompt,
      turnId: followup.id,
      item: {
        ...recordedPrompt.item,
        id: "followup-prompt",
        text: followupPrompt,
      },
    })
    await waitFor(() =>
      expect(native.threads).toHaveBeenCalledTimes(listReadsAfterCompletion + 1)
    )
    expect(native.thread).toHaveBeenCalledTimes(detailReadsAfterCompletion + 1)

    const delayedRead = deferred()
    const priorReads = native.history.mock.calls.length
    native.history
      .mockReturnValueOnce(delayedRead.promise)
      .mockResolvedValue({ turns: [] })
    broadcast({
      kind: "turnCompleted",
      threadId: localId,
      turnId: followup.id,
      turn: { ...followup, status: "completed" },
    })
    await waitFor(() =>
      expect(native.history).toHaveBeenCalledTimes(priorReads + 1)
    )
    act(() => {
      beginLoginSession("sign-in")
      view.switchAccount()
    })
    await act(async () =>
      delayedRead.resolve({
        turns: [
          {
            id: "old",
            status: "completed",
            items: [
              {
                id: "old-item",
                kind: "assistant",
                text: "Outgoing account data",
              },
            ],
          },
        ],
      })
    )
    expect(
      screen.queryByText(/Outgoing account data|Local streamed response/u)
    ).toBeNull()
  })
})
