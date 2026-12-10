import { EditorView } from "@codemirror/view"
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query"
import dayjs from "dayjs"
import { Profiler } from "react"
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
import {
  createMemoryRouter,
  MemoryRouter,
  Route,
  RouterProvider,
  Routes,
  useLocation,
} from "react-router-dom"
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"
import { supportedLocales } from "@linksense/shared"

import App from "@/App"
import { initializeDesktopHost } from "@/adapters/desktop/desktop-adapter"
import {
  ApiError,
  DESKTOP_CREDENTIAL_STORE_UNAVAILABLE,
  DESKTOP_SERVER_PROFILE_INVALID,
} from "@/api/client"
import { bootstrapSchema, userSchema } from "@/api/contracts"
import { beginLoginSession, setAccessToken } from "@/api/session"
import { AuthProvider } from "@/app/auth-context"
import { AuthContext, type AuthContextValue } from "@/app/auth-state"
import { BootstrapProvider } from "@/app/bootstrap-context"
import { BootstrapContext } from "@/app/bootstrap-state"
import { BootstrapGate, PublicAuthRoute } from "@/app/route-guards"
import { ThemeProvider } from "@/app/theme-context"
import i18n from "@/i18n"

import { maxLocalImagesTotalBytes } from "./local-codex-bridge"
import { desktopWorkbenchMessages } from "./messages"
import {
  desktopCloudPath,
  desktopLocalPath,
  desktopSettingsPath,
} from "./paths"
import { desktopUpdateSettingsHref } from "@/adapters/desktop/desktop-adapter"

const native = vi.hoisted(() => ({
  present: true,
  hostInfo: vi.fn(),
  request: vi.fn(),
  openExternal: vi.fn(),
  changeServer: vi.fn(),
  recheck: vi.fn(),
  choose: vi.fn(),
  status: vi.fn(),
  computerStatus: vi.fn(),
  computerStatusOptions: vi.fn(),
  getRemoteControl: vi.fn(),
  stopComputer: vi.fn(),
  checkComputerPermission: vi.fn(),
  restoreLocal: vi.fn(),
  clearSession: vi.fn(),
  workspace: vi.fn(),
  threads: vi.fn(),
  thread: vi.fn(),
  history: vi.fn(),
  approvals: vi.fn(),
  questions: vi.fn(),
  respond: vi.fn(),
  answerQuestions: vi.fn(),
  reconcile: vi.fn(),
  start: vi.fn(),
  continue: vi.fn(),
  steer: vi.fn(),
  interrupt: vi.fn(),
  rename: vi.fn(),
  delete: vi.fn(),
  importImage: vi.fn(),
  removeImage: vi.fn(),
  review: vi.fn(),
  reportPerformance: vi.fn(),
  pickArtifact: vi.fn(),
  browseFiles: vi.fn(),
  searchFileContents: vi.fn(),
  preview: vi.fn(),
  reveal: vi.fn(),
  saveArtifact: vi.fn(),
  setArtifactEditorState: vi.fn(),
  listen: vi.fn(),
  statusListen: vi.fn(),
  navigate: undefined as ((path: string) => void) | undefined,
}))

vi.mock("mygo-runtime", () => ({
  isMyGo: () => native.present,
  onWindowActive: () => () => undefined,
}))
vi.mock("@mygo-plugins/fetch", () => ({ fetch: native.request }))
vi.mock("@/adapters/desktop/mygo", () => ({
  Desktop: {
    browseLocalCodexFiles: { with: () => native.browseFiles },
    searchLocalCodexFileContents: { with: () => native.searchFileContents },
    info: native.hostInfo,
    notificationsSupported: () => false,
    openExternal: native.openExternal,
    changeServer: native.changeServer,
    checkLocalCodex: native.recheck,
    chooseLocalCodex: native.choose,
    localCodexStatus: native.status,
    getRemoteControl: native.getRemoteControl,
    localCodexComputerStatus: {
      with: (options: { signal: AbortSignal }) => {
        native.computerStatusOptions(options)
        return native.computerStatus
      },
    },
    stopLocalCodexComputerUse: native.stopComputer,
    checkComputerPermission: { with: () => native.checkComputerPermission },
    restoreLocalCodexAccount: native.restoreLocal,
    clearSession: native.clearSession,
    pickLocalWorkspace: native.workspace,
    listLocalCodexThreads: native.threads,
    readLocalCodexThread: native.thread,
    readLocalCodexHistory: native.history,
    listLocalCodexApprovals: { with: () => native.approvals },
    listLocalCodexQuestions: { with: () => native.questions },
    respondLocalCodexApproval: native.respond,
    respondLocalCodexQuestions: native.answerQuestions,
    reconcileLocalCodexSubmission: native.reconcile,
    startLocalCodexTask: native.start,
    continueLocalCodexTask: native.continue,
    steerLocalCodexTurn: native.steer,
    interruptLocalCodexTurn: native.interrupt,
    renameLocalCodexThread: native.rename,
    deleteLocalCodexThread: native.delete,
    importLocalCodexImage: native.importImage,
    removeLocalCodexImage: native.removeImage,
    reviewLocalCodexChanges: native.review,
    reportDesktopPerformance: native.reportPerformance,
    pickLocalCodexArtifact: native.pickArtifact,
    readLocalCodexArtifact: { with: () => native.preview },
    revealLocalCodexArtifact: native.reveal,
    saveLocalCodexArtifact: native.saveArtifact,
    setLocalCodexArtifactEditorState: native.setArtifactEditorState,
    getUpdateState: () => Promise.resolve({ state: "idle" }),
  },
  events: {
    desktopNavigate: {
      on: (listener: (path: string) => void) => {
        native.navigate = listener
      },
    },
    desktopUpdateChanged: { on: () => () => undefined },
    desktopLocalCodex: { on: native.listen },
    desktopLocalCodexStatus: { on: native.statusListen },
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
const owner = "00000000-0000-4000-8000-000000000001"
const otherOwner = "00000000-0000-4000-8000-000000000002"
const localId = "50000000-0000-4000-8000-000000000001"
const runtimeId = "local-runtime-1"
const minimumVersion = "0.174.0"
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
const errorThread = {
  ...localThread,
  id: "50000000-0000-4000-8000-000000000002",
  title: "Broken task",
  status: "systemError",
}
const turn = { id: "fixture-turn-1", status: "inProgress", items: [] }
function acceptedSubmission(
  threadId: string,
  clientUserMessageId: string,
  submissionTurn = turn,
  thread?: typeof localThread
) {
  return {
    state: "accepted",
    threadId,
    clientUserMessageId,
    turn: submissionTurn,
    ...(thread ? { thread } : {}),
  }
}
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
      supports_image_input: true,
      default_reasoning_effort: "low",
      supported_reasoning_efforts: ["low", "high"],
    },
  ],
}
const localImageId = "60000000-0000-4000-8000-000000000001"

function importedImage(
  name: string,
  id = localImageId,
  mimeType: "image/png" | "image/jpeg" = "image/png"
) {
  return {
    id,
    name,
    mimeType,
    size: 4,
    width: 1,
    height: 1,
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
      if (target.pathname === "/api/v1/me/model-preference")
        return response(modelPreference)
      return response(await resolve(target))
    }
  )
}

const title = (key: string, options?: Record<string, string>) =>
  i18n.t(`desktopWorkbench.${key}`, options)

// jsdom has no text layout. CodeMirror still runs its real editor and keymaps.
beforeAll(() => {
  if (!Range.prototype.getClientRects)
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    })
})

async function findImageFileInput() {
  const controls = await screen.findAllByLabelText(title("images.add"))
  const input = controls.find(
    (control): control is HTMLInputElement =>
      control instanceof HTMLInputElement && control.type === "file"
  )
  if (!input) throw new Error("Image file input is missing")
  return input
}

async function openWorkbenchSettings() {
  await userEvent.click(
    await screen.findByRole("button", { name: i18n.t("common.settings") })
  )
  return screen.findByRole("dialog", { name: title("settings.title") })
}

function Location() {
  const location = useLocation()
  return (
    <output data-testid="location">
      {location.pathname}
      {location.search}
      {location.hash}
    </output>
  )
}

const activeBootstrap = bootstrapSchema.parse({ initialized: true })
const hostInfo = {
  bridgeVersion: 1,
  serverUrl: "https://fixture.example",
  platform: "darwin",
  version: "1.0.0",
  desktopWorkbench: true,
}
const unreachableServer = new ApiError({
  status: 0,
  errorCode: "NETWORK_UNAVAILABLE",
})
const fixtureUser = {
  name: "Verified fixture user",
  email: "fixture@example.test",
  role: "user",
  status: "active",
  registration_source: "organization_invitation",
} as const

async function configureChangeableServer(serverUrl = hostInfo.serverUrl) {
  native.hostInfo.mockResolvedValue({
    ...hostInfo,
    serverUrl,
    canChangeServer: true,
  })
  native.changeServer.mockResolvedValue(undefined)
  await initializeDesktopHost()
}

function renderStartupFailure({
  error = unreachableServer,
  desktopRestoreErrorCode,
  hasCachedBootstrap = false,
}: {
  error?: ApiError
  desktopRestoreErrorCode?: AuthContextValue["desktopRestoreErrorCode"]
  hasCachedBootstrap?: boolean
} = {}) {
  const retry = vi.fn()
  const signOut = vi.fn()
  render(
    <BootstrapContext.Provider
      value={{
        bootstrap:
          desktopRestoreErrorCode || hasCachedBootstrap
            ? activeBootstrap
            : undefined,
        error: desktopRestoreErrorCode ? null : error,
        isLoading: false,
        refetch: retry,
      }}
    >
      <AuthContext.Provider
        value={{
          status: desktopRestoreErrorCode ? "error" : "anonymous",
          user: null,
          acceptSession: vi.fn(),
          refreshUser: vi.fn(),
          retryRestore: retry,
          desktopRestoreErrorCode,
          desktopOfflineSuppressed: true,
          signOut,
        }}
      >
        <MemoryRouter initialEntries={["/login"]}>
          <Routes>
            <Route element={<BootstrapGate />}>
              <Route element={<PublicAuthRoute />}>
                <Route path="/login" element={<h1>Sign-in fixture</h1>} />
              </Route>
            </Route>
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </BootstrapContext.Provider>
  )
  return { retry, signOut }
}

function renderApp(
  initialPath: string,
  options?: Pick<RenderOptions, "onCaughtError"> & {
    onRender?: () => void
    cloudAvailable?: boolean
    previousPath?: string
  }
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  })
  const signOut = vi.fn()
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: (
          <Profiler
            id="desktop-workbench"
            onRender={() => options?.onRender?.()}
          >
            <Location />
            <ThemeProvider>
              <App />
            </ThemeProvider>
          </Profiler>
        ),
      },
    ],
    {
      initialEntries: options?.previousPath
        ? [options.previousPath, initialPath]
        : [initialPath],
    }
  )
  const tree = (userId: string, status: AuthContextValue["status"]) => (
    <QueryClientProvider client={client}>
      <BootstrapContext.Provider
        value={{
          bootstrap: options?.cloudAvailable
            ? { ...activeBootstrap, desktop_cloud_tasks: true }
            : activeBootstrap,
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
          <RouterProvider router={router} />
        </AuthContext.Provider>
      </BootstrapContext.Provider>
    </QueryClientProvider>
  )
  const view = render(
    tree(owner, "authenticated"),
    options?.onCaughtError
      ? { onCaughtError: options.onCaughtError }
      : undefined
  )
  return {
    ...view,
    client,
    signOut,
    back: () => act(async () => await router.navigate(-1)),
    switchAccount: () => view.rerender(tree(otherOwner, "authenticated")),
  }
}

let receive: ((event: unknown) => void) | undefined
let receiveStatus: ((event: unknown) => void) | undefined
function broadcast(
  event: unknown,
  eventOwner = owner,
  eventRuntime = runtimeId
) {
  act(() => receive?.({ ownerId: eventOwner, runtimeId: eventRuntime, event }))
}

function broadcastStatus(status: unknown, eventOwner = owner) {
  act(() => receiveStatus?.({ ownerId: eventOwner, status }))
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

function mockLocalTranscriptVirtualLayout() {
  const offsetHeight = vi
    .spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-turn-id") ? 100 : 600
    })
  const offsetWidth = vi
    .spyOn(HTMLElement.prototype, "offsetWidth", "get")
    .mockReturnValue(900)
  const clientHeight = vi
    .spyOn(HTMLElement.prototype, "clientHeight", "get")
    .mockReturnValue(600)
  const scrollHeight = vi
    .spyOn(HTMLElement.prototype, "scrollHeight", "get")
    .mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute("data-slot") !== "desktop-local-transcript")
        return 600
      const size = this.querySelector<HTMLElement>(
        '[data-testid="desktop-local-virtual-transcript"] > div'
      )?.style.height
      return Math.max(600, Number.parseFloat(size || "0"))
    })
  const bounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      const row = this.hasAttribute("data-turn-id")
      return DOMRect.fromRect({
        y: row
          ? Number.parseFloat(this.style.top || "0") -
            (this.closest<HTMLElement>('[data-slot="desktop-local-transcript"]')
              ?.scrollTop ?? 0)
          : 0,
        height: row ? 100 : 600,
        width: 900,
      })
    })
  const originalScrollTo = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollTo"
  )
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: function (this: HTMLElement, options: ScrollToOptions) {
      this.scrollTop = Math.max(
        0,
        Math.min(
          options.top ?? this.scrollTop,
          this.scrollHeight - this.clientHeight
        )
      )
      queueMicrotask(() => this.dispatchEvent(new Event("scroll")))
    },
  })
  return () => {
    offsetHeight.mockRestore()
    offsetWidth.mockRestore()
    clientHeight.mockRestore()
    scrollHeight.mockRestore()
    bounds.mockRestore()
    if (originalScrollTo)
      Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo)
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo")
  }
}

beforeEach(async () => {
  vi.resetAllMocks()
  await i18n.changeLanguage("en-US")
  native.present = true
  native.hostInfo.mockResolvedValue(hostInfo)
  native.listen.mockImplementation((listener: (event: unknown) => void) => {
    receive = listener
    return () => {
      if (receive === listener) receive = undefined
    }
  })
  native.statusListen.mockImplementation(
    (listener: (event: unknown) => void) => {
      receiveStatus = listener
      return () => {
        if (receiveStatus === listener) receiveStatus = undefined
      }
    }
  )
  native.recheck.mockResolvedValue({ state: "missing", minimumVersion })
  native.reportPerformance.mockResolvedValue(undefined)
  native.setArtifactEditorState.mockResolvedValue(undefined)
  native.computerStatus.mockResolvedValue({ state: "idle" })
  native.getRemoteControl.mockResolvedValue({ state: "off" })
  native.questions.mockResolvedValue([])
  native.reconcile.mockImplementation(
    async (threadId: string, clientUserMessageId: string) => ({
      state: "notFound",
      threadId,
      clientUserMessageId,
    })
  )
  routeRequest(() => ({ items: [], next_cursor: null }))
  beginLoginSession("sign-in")
  await initializeDesktopHost()
})

afterEach(() => {
  cleanup()
  localStorage.removeItem("linksense.desktop.sendShortcut")
})

describe("desktop execution location", () => {
  const cloudId = "50000000-0000-4000-8000-000000000003"
  const webOnlyId = "50000000-0000-4000-8000-000000000004"
  const firstTurnId = "90000000-0000-4000-8000-000000000001"
  const secondTurnId = "90000000-0000-4000-8000-000000000002"
  const taskPath = `/conversations/${cloudId}`
  const cloudTask = {
    id: cloudId,
    title: "Continue on either surface",
    archived: false,
    project_id: null,
    updated_at: "2026-12-01T00:00:00.000Z",
    messages: [],
  }
  const messageLabel = () => i18n.t("conversation.messageInput")
  const caseBootstrap = { cloudAvailable: true }

  beforeAll(async () => {
    // Keep Vitest's cold transform of the lazy routes outside DOM query deadlines.
    await Promise.all([
      import("./workbench"),
      import("./cloud-history"),
      import("./cloud-task"),
    ])
  })

  it("runs and stops the same cloud task, with a Web handoff for delivered documents", async () => {
    const writes: Array<{ path: string; input: unknown }> = []
    const contacted = new Set<string>()
    let created = false
    const creationResponse = deferred()
    const turns: Array<{
      id: string
      status: "running" | "interrupted" | "completed"
      idempotency_key: string
      input: string
    }> = []
    const deliveredFile = {
      id: "50000000-0000-4000-8000-000000000005",
      filename: "cloud-report.docx",
      mime_type:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      kind: "artifact",
      turn_id: secondTurnId,
      downloadable: true,
    }
    const finalReply = "The cloud report is ready"
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined
    routeRequest(
      (url) => {
        switch (url.pathname) {
          case "/api/v1/conversations":
            expect(url.searchParams.has("cursor")).toBe(false)
            return { items: created ? [cloudTask] : [], next_cursor: null }
          case `/api/v1${taskPath}`: {
            const running = turns.find((turn) => turn.status === "running")
            return {
              ...cloudTask,
              execution_status:
                running?.status ?? turns.at(-1)?.status ?? "idle",
              running_turn: running ?? null,
              turns,
              messages: [
                ...turns.map(({ id, input }) => ({
                  id: `user-${id}`,
                  role: "user",
                  content: input,
                  turn_id: id,
                  created_at: cloudTask.updated_at,
                })),
                ...(turns.at(-1)?.status === "completed"
                  ? [
                      {
                        id: "90000000-0000-4000-8000-000000000006",
                        role: "assistant",
                        phase: "final_answer",
                        content: `${finalReply}: [cloud-report.docx](artifacts/cloud-report.docx)`,
                        artifacts: [deliveredFile],
                        turn_id: secondTurnId,
                        created_at: cloudTask.updated_at,
                      },
                    ]
                  : []),
              ],
            }
          }
          case `/api/v1${taskPath}/model-preference`:
            return modelPreference
          case `/api/v1${taskPath}/sensitive-data`:
            return { status: "idle" }
          case `/api/v1${taskPath}/sources`:
            return { items: [] }
          default:
            throw new Error(`Unexpected cloud GET ${url.pathname}`)
        }
      },
      (url, init) => {
        contacted.add(url.pathname)
        if ((init?.method ?? "GET") === "GET") {
          if (url.pathname !== `/api/v1${taskPath}/events`) return
          return new Response(
            new ReadableStream<Uint8Array>({
              start: (controller) => {
                stream = controller
              },
              cancel: () => {
                stream = undefined
              },
            }),
            {
              headers: {
                "Content-Type": "text/event-stream",
                "x-linksense-desktop-protocol": "1",
              },
            }
          )
        }
        const input: unknown =
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined
        writes.push({ path: url.pathname, input })
        switch (url.pathname) {
          case "/api/v1/conversations":
            expect(created).toBe(false)
            created = true
            return creationResponse.promise.then(() => response(cloudTask))
          case `/api/v1${taskPath}/turns`: {
            expect(input).toEqual(
              expect.objectContaining({
                input_text: expect.any(String),
                idempotency_key: expect.any(String),
              })
            )
            expect(init?.body).not.toMatch(/workspace|folder/u)
            const turnId = turns.length ? secondTurnId : firstTurnId
            const body = input as {
              input_text: string
              idempotency_key: string
            }
            turns.push({
              id: turnId,
              status: "running",
              idempotency_key: body.idempotency_key,
              input: body.input_text,
            })
            return response({
              turn_id: turnId,
              accepted: true,
              status: "running",
            })
          }
          case `/api/v1${taskPath}/turns/${firstTurnId}/interrupt`: {
            const active = turns.find((turn) => turn.status === "running")
            expect(url.pathname).toBe(
              `/api/v1${taskPath}/turns/${active?.id}/interrupt`
            )
            if (active) active.status = "interrupted"
            return response({ code: "TURN_INTERRUPT_REQUESTED" })
          }
          default:
            throw new Error(`Unexpected cloud write ${url.pathname}`)
        }
      }
    )
    setAccessToken("cloud-fixture-access")
    const view = renderApp(desktopCloudPath, {
      ...caseBootstrap,
      previousPath: desktopLocalPath,
    })
    try {
      const send = async (input: HTMLElement, modifier = false) => {
        const submit = screen.getByRole("button", {
          name: i18n.t("conversation.send"),
        })
        await waitFor(() => expect(submit).toBeEnabled())
        fireEvent.keyDown(input, { key: "Enter", metaKey: modifier })
      }
      const typeAndSend = async (content: string) => {
        const input = await screen.findByRole("textbox", {
          name: messageLabel(),
        })
        fireEvent.change(input, { target: { value: content } })
        await send(input)
      }
      const stop = async () => {
        const button = await screen.findByRole("button", {
          name: i18n.t("conversation.stop"),
        })
        fireEvent.click(button)
        await waitFor(() =>
          expect(
            screen.getByRole("button", { name: i18n.t("conversation.send") })
          ).toBeVisible()
        )
      }
      await typeAndSend("Start the cloud task")
      await waitFor(() => expect(created).toBe(true))
      const settings = await openWorkbenchSettings()
      await act(async () => creationResponse.resolve(null))
      await waitFor(() => expect(turns).toHaveLength(1))
      expect(settings).toBeVisible()
      await userEvent.click(
        within(settings).getByRole("button", {
          name: i18n.t("settings.general"),
        })
      )
      await userEvent.click(
        within(settings).getByRole("combobox", {
          name: title("settings.sendShortcut"),
        })
      )
      await userEvent.click(
        await screen.findByRole("option", {
          name: i18n.t("desktopWorkbench.settings.sendOnModifierEnter", {
            key: "⌘",
          }),
        })
      )
      await userEvent.click(
        within(settings).getByRole("button", { name: i18n.t("common.close") })
      )
      await waitFor(() =>
        expect(screen.getByTestId("location").textContent).toBe(taskPath)
      )
      expect(
        await screen.findByRole("heading", { name: cloudTask.title })
      ).toBeVisible()
      await waitFor(() => expect(stream).toBeDefined())
      const streamedReply = "A live cloud response"
      const event = {
        id: "90000000-0000-4000-8000-000000000003",
        conversation_id: cloudId,
        turn_id: firstTurnId,
        sequence_no: 1,
        event_type: "conversation.message.delta",
        visibility: "user_visible",
        payload: {
          schema_version: 1,
          message_id: "90000000-0000-4000-8000-000000000004",
          delta: streamedReply,
          role: "assistant",
        },
        sse_event_id: `${cloudId}:1`,
        created_at: cloudTask.updated_at,
      }
      stream?.enqueue(
        new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)
      )
      expect(await screen.findByText(streamedReply)).toBeVisible()
      await stop()
      const continued = "Continue the cloud task"
      const editor = await screen.findByRole("textbox", {
        name: messageLabel(),
      })
      await userEvent.type(editor, `${continued}{Enter}Add a line`)
      expect(editor).toHaveValue(`${continued}\nAdd a line`)
      fireEvent.keyDown(editor, { key: "Enter", metaKey: true, repeat: true })
      expect(turns).toHaveLength(1)
      await send(editor, true)
      await waitFor(() => expect(turns).toHaveLength(2))
      expect(turns[1]?.input).toBe(`${continued}\nAdd a line`)
      await screen.findByRole("button", { name: i18n.t("conversation.stop") })
      await waitFor(() => expect(stream).toBeDefined())
      turns[1].status = "completed"
      stream?.enqueue(
        new TextEncoder().encode(
          `data: ${JSON.stringify({
            ...event,
            id: "90000000-0000-4000-8000-000000000005",
            turn_id: secondTurnId,
            sequence_no: 2,
            event_type: "turn/completed",
            payload: {
              schema_version: 2,
              source: "codex_app_server",
              method: "turn/completed",
              params: {
                threadId: "native-cloud-thread",
                turn: { id: "native-cloud-turn-2", status: "completed" },
              },
            },
            sse_event_id: `${cloudId}:2`,
          })}\n\n`
        )
      )
      expect(await screen.findByText(new RegExp(finalReply))).toBeVisible()
      await act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 0))
      })
      expect(
        screen.queryByRole("region", { name: /preview.*cloud-report\.docx/i })
      ).not.toBeInTheDocument()
      const downloadButtons = screen.getAllByRole("button", {
        name: i18n.t("conversation.downloadArtifact", {
          name: deliveredFile.filename,
        }),
      })
      for (const button of downloadButtons) expect(button).toBeEnabled()
      await userEvent.click(
        screen.getByRole("button", { name: title("openCloudInWeb") })
      )
      expect(native.openExternal).toHaveBeenCalledWith(
        new URL(taskPath, "https://fixture.example").href
      )
      expect(native.recheck).not.toHaveBeenCalled()
      expect(native.start).not.toHaveBeenCalled()
      await view.back()
      expect(screen.getByTestId("location").textContent).toBe(desktopLocalPath)
      expect(
        screen.queryByRole("dialog", { name: title("settings.title") })
      ).not.toBeInTheDocument()
      expect(writes.map(({ path }) => path)).toEqual([
        "/api/v1/conversations",
        `/api/v1${taskPath}/turns`,
        `/api/v1${taskPath}/turns/${firstTurnId}/interrupt`,
        `/api/v1${taskPath}/turns`,
      ])
      expect(
        [...contacted].every(
          (path) =>
            path === "/api/v1/me/model-preference" ||
            path === "/api/v1/conversations" ||
            [
              "",
              "/model-preference",
              "/sensitive-data",
              "/events",
              "/sources",
              "/turns",
              `/turns/${firstTurnId}/interrupt`,
            ].some((suffix) => path === `/api/v1${taskPath}${suffix}`)
        )
      ).toBe(true)
    } finally {
      view.unmount()
      view.client.clear()
      setAccessToken(null)
    }
  })

  it("switches with the keyboard, scopes drafts to the workbench login, and never writes them to Web storage", async () => {
    localStorage.clear()
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [] })
    const user = userEvent.setup()
    const view = renderApp(desktopLocalPath, caseBootstrap)
    try {
      const editor = () =>
        screen.findByRole("textbox", { name: messageLabel() })
      const button = (mode: "device" | "cloud") =>
        screen.findByRole("button", {
          name: `${title("executionLocation")} · ${title(mode)}`,
        })
      const menuItem = (mode: "device" | "cloud") =>
        screen.findByRole("menuitemradio", {
          name: new RegExp(`^${title(mode)}`, "u"),
        })
      fireEvent.change(await editor(), {
        target: { value: "The device draft" },
      })
      const localPicker = await button("device")
      localPicker.focus()
      await user.keyboard("{ArrowDown}")
      expect(await menuItem("device")).toHaveAttribute("aria-checked", "true")
      await user.keyboard("{Escape}")
      await waitFor(() => expect(localPicker).toHaveFocus())
      await user.keyboard("{ArrowDown}")
      const localOption = await menuItem("device")
      await waitFor(() => expect(localOption).toHaveFocus())
      await user.keyboard("{ArrowDown}")
      const cloudOption = await menuItem("cloud")
      await waitFor(() => expect(cloudOption).toHaveFocus())
      await user.keyboard("{Enter}")
      await waitFor(() =>
        expect(screen.getByTestId("location").textContent).toBe(
          desktopCloudPath
        )
      )
      const cloudEditor = await editor()
      expect(cloudEditor).toHaveValue("")
      fireEvent.change(cloudEditor, { target: { value: "The cloud draft" } })
      await user.click(await button("cloud"))
      await user.click(await menuItem("device"))
      expect(await editor()).toHaveValue("The device draft")
      await user.click(screen.getByRole("link", { name: title("cloud") }))
      expect(await editor()).toHaveValue("The cloud draft")
      expect(
        Object.keys(localStorage).filter((key) =>
          key.includes("conversation-draft")
        )
      ).toEqual([])
      act(() => {
        beginLoginSession("sign-in")
        view.switchAccount()
      })
      expect(await editor()).toHaveValue("")
    } finally {
      view.unmount()
      view.client.clear()
    }
  })

  it("offers the system browser for an unsupported cloud task or server while keeping local Codex available", async () => {
    routeRequest((url) => {
      if (url.pathname === `/api/v1/conversations/${webOnlyId}`)
        return {
          ...cloudTask,
          id: webOnlyId,
          application: {
            id: "example-app",
            name: "Web application",
            kind: "interactive",
          },
        }
      if (url.pathname.endsWith("/sensitive-data")) return { status: "idle" }
      return { items: [], next_cursor: null }
    })
    const supported = renderApp(`/conversations/${webOnlyId}`, caseBootstrap)
    expect(await screen.findByText(title("cloudWebOnly"))).toBeVisible()
    fireEvent.click(
      screen.getByRole("button", { name: title("openCloudInWeb") })
    )
    await waitFor(() =>
      expect(native.openExternal).toHaveBeenCalledWith(
        `https://fixture.example/applications/example-app/run/${webOnlyId}`
      )
    )
    expect(screen.queryByRole("textbox", { name: messageLabel() })).toBeNull()
    supported.unmount()
    supported.client.clear()
    native.request.mockClear()
    const legacy = renderApp(desktopCloudPath)
    expect(await screen.findByText(title("cloudUnavailable"))).toBeVisible()
    expect(native.request).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("link", { name: title("device") }))
    expect(await screen.findByText(title("codexTitle.missing"))).toBeVisible()
    legacy.unmount()
    legacy.client.clear()
  })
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
    const composer = screen.getByRole("form", {
      name: i18n.t("conversation.messageInput"),
    })
    expect(
      composer.compareDocumentPosition(starters) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.toBe(0)
    const starter = within(starters).getByRole("button", {
      name: new RegExp(title("starters.organizeFiles.title"), "u"),
    })
    const input = within(composer).getByRole("textbox", {
      name: i18n.t("conversation.messageInput"),
    })
    const build = within(starters).getByRole("button", {
      name: new RegExp(title("starters.build.title"), "u"),
    })
    await userEvent.click(starter)
    expect(input).toHaveValue(title("starters.organizeFiles.prompt"))
    expect(input).toHaveFocus()
    await userEvent.click(build)
    expect(input).toHaveValue(title("starters.build.prompt"))

    fireEvent.change(input, { target: { value: "Keep my draft" } })
    starter.focus()
    await userEvent.keyboard("{Enter}")
    expect(input).toHaveValue(
      `Keep my draft\n\n${title("starters.organizeFiles.prompt")}`
    )
    await userEvent.click(starter)
    expect(input).toHaveValue(
      `Keep my draft\n\n${title("starters.organizeFiles.prompt")}`
    )
    expect(input).toHaveFocus()
    expect(native.start).not.toHaveBeenCalled()
  })

  it("translates the desktop overview and starter guidance in all six locales", () => {
    const keys = [
      "overview.title",
      "overview.close",
      "overview.execution",
      "starterHint",
    ]
    for (const key of keys) {
      const messages = supportedLocales.map((locale) => {
        const name = `desktopWorkbench.${key}`
        const message = i18n.getResource(locale, "translation", name)
        expect(message).toEqual(expect.any(String))
        expect(i18n.getFixedT(locale)(name)).toBe(message)
        return message
      })
      expect(new Set(messages).size).toBe(supportedLocales.length)
      expect(i18n.getFixedT("xx")(`desktopWorkbench.${key}`)).toBe(
        i18n.getResource("zh-CN", "translation", `desktopWorkbench.${key}`)
      )
    }
    expect(JSON.stringify(desktopWorkbenchMessages["pt-BR"])).not.toMatch(
      /\bequipo\b/u
    )
    expect(JSON.stringify(desktopWorkbenchMessages["ja-JP"])).not.toMatch(
      /このコンピューター +[にの]/u
    )
  })

  it("imports an image from the native file picker and sends its opaque id with a new task", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [] })
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    native.approvals.mockResolvedValue([])
    native.workspace.mockResolvedValue({
      id: "fixture-workspace",
      name: "fixture folder",
    })
    native.importImage.mockResolvedValue(importedImage("shot.png"))
    native.start.mockImplementation(
      async (
        _workspaceId: string,
        _model: string,
        _effort: string,
        _prompt: string,
        clientUserMessageId: string
      ) =>
        acceptedSubmission(
          localId,
          clientUserMessageId,
          { id: "image-turn", status: "inProgress", items: [] },
          localThread
        )
    )
    renderApp(desktopLocalPath)

    const input = await findImageFileInput()
    await waitFor(() => expect(input).toBeEnabled())
    await userEvent.upload(
      input,
      new File([new Uint8Array([1, 2, 3, 4])], "shot.png", {
        type: "image/png",
      })
    )
    await waitFor(() =>
      expect(native.importImage).toHaveBeenCalledExactlyOnceWith(
        "shot.png",
        "image/png",
        expect.any(String)
      )
    )
    expect(screen.getByText("shot.png")).toBeVisible()
    expect(screen.getByText(title("images.remoteNotice"))).toBeVisible()

    await userEvent.click(
      screen.getByRole("button", { name: title("chooseWorkspace") })
    )
    await userEvent.click(
      screen.getByRole("button", { name: i18n.t("conversation.send") })
    )
    await waitFor(() =>
      expect(native.start).toHaveBeenCalledExactlyOnceWith(
        "fixture-workspace",
        "fixture-model",
        "low",
        "",
        expect.any(String),
        [localImageId],
        "on-request"
      )
    )
  })

  it("accepts dropped and pasted images, then removes an unsubmitted image from native storage", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [] })
    native.importImage.mockImplementation(
      async (name: string, mimeType: "image/png" | "image/jpeg") =>
        importedImage(
          name,
          name === "drop.png"
            ? localImageId
            : "60000000-0000-4000-8000-000000000002",
          mimeType
        )
    )
    native.removeImage.mockResolvedValue(undefined)
    renderApp(desktopLocalPath)

    const form = await screen.findByRole("form", {
      name: i18n.t("conversation.messageInput"),
    })
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: title("images.add") })
      ).toBeEnabled()
    )
    const textarea = within(form).getByRole("textbox")
    const dropped = new File([new Uint8Array([1])], "drop.png", {
      type: "image/png",
    })
    const pasted = new File([new Uint8Array([2])], "paste.png", {
      type: "image/png",
    })
    fireEvent.drop(form, {
      dataTransfer: { types: ["Files"], files: [dropped], dropEffect: "copy" },
    })
    expect(await screen.findByText("drop.png")).toBeVisible()
    fireEvent.paste(textarea, { clipboardData: { files: [pasted] } })
    expect(await screen.findByText("paste.png")).toBeVisible()
    expect(native.importImage).toHaveBeenCalledTimes(2)

    await userEvent.click(
      screen.getByRole("button", {
        name: title("images.remove", { name: "drop.png" }),
      })
    )
    expect(native.removeImage).toHaveBeenCalledExactlyOnceWith(localImageId)
    expect(screen.queryByText("drop.png")).toBeNull()
  })

  it("rejects invalid, oversized, and excessive image selections before native import", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [] })
    renderApp(desktopLocalPath)

    const input = await findImageFileInput()
    await waitFor(() => expect(input).toBeEnabled())
    fireEvent.change(input, {
      target: {
        files: [
          new File(["not an image"], "notes.txt", { type: "text/plain" }),
        ],
      },
    })
    expect(await screen.findByText(title("imageInvalid"))).toBeVisible()

    fireEvent.change(input, {
      target: {
        files: [
          new File([new Uint8Array(5 * 1024 * 1024 + 1)], "large.png", {
            type: "image/png",
          }),
        ],
      },
    })
    expect(await screen.findByText(title("imageTooLarge"))).toBeVisible()

    fireEvent.change(input, {
      target: {
        files: Array.from(
          { length: 5 },
          (_, index) =>
            new File([new Uint8Array([index])], `${index}.png`, {
              type: "image/png",
            })
        ),
      },
    })
    expect(await screen.findByText(title("imageLimit"))).toBeVisible()
    expect(native.importImage).not.toHaveBeenCalled()
  })

  it("rejects a known oversized image batch before import and uses the normalized size of a GIF", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [] })
    native.removeImage.mockResolvedValue(undefined)
    const halfBudget = maxLocalImagesTotalBytes / 2
    const nextImageID = "60000000-0000-4000-8000-000000000002"
    native.importImage
      .mockResolvedValueOnce({
        ...importedImage("first.png"),
        size: halfBudget,
      })
      .mockResolvedValueOnce({
        ...importedImage("second.gif", nextImageID),
        size: halfBudget + 1,
      })
    renderApp(desktopLocalPath)

    const input = await findImageFileInput()
    await waitFor(() => expect(input).toBeEnabled())
    const first = new File([new Uint8Array(halfBudget)], "first.png", {
      type: "image/png",
    })
    const oversizedBatch = new File(
      [new Uint8Array(halfBudget + 1)],
      "extra.png",
      { type: "image/png" }
    )
    fireEvent.change(input, { target: { files: [first, oversizedBatch] } })
    expect(await screen.findByText(title("imagesTooLarge"))).toBeVisible()
    expect(native.importImage).not.toHaveBeenCalled()

    await userEvent.upload(input, first)
    expect(await screen.findByText("first.png")).toBeVisible()
    await userEvent.upload(
      input,
      new File([new Uint8Array([1])], "second.gif", { type: "image/gif" })
    )
    expect(await screen.findByText(title("imagesTooLarge"))).toBeVisible()
    expect(native.removeImage).toHaveBeenCalledExactlyOnceWith(nextImageID)
    expect(screen.queryByText("second.gif")).not.toBeInTheDocument()
    expect(screen.getByText("first.png")).toBeVisible()
  })

  it("keeps the draft and attachments when the native submission rejects the image budget", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [] })
    native.workspace.mockResolvedValue({
      id: "fixture-workspace",
      name: "fixture folder",
    })
    native.importImage.mockResolvedValue(importedImage("fixture.png"))
    native.start.mockRejectedValue(new Error("DESKTOP_CODEX_IMAGES_TOO_LARGE"))
    renderApp(desktopLocalPath)

    const input = await findImageFileInput()
    await waitFor(() => expect(input).toBeEnabled())
    await userEvent.upload(
      input,
      new File([new Uint8Array([1])], "fixture.png", { type: "image/png" })
    )
    expect(await screen.findByText("fixture.png")).toBeVisible()
    await userEvent.click(
      screen.getByRole("button", { name: title("chooseWorkspace") })
    )
    const composer = screen.getByRole("textbox", {
      name: i18n.t("conversation.messageInput"),
    })
    await userEvent.type(composer, "Inspect the screenshot.")
    const send = screen.getByRole("button", {
      name: i18n.t("conversation.send"),
    })
    expect(send).toBeEnabled()
    await userEvent.click(send)
    expect(await screen.findByText(title("imagesTooLarge"))).toBeVisible()
    expect(composer).toHaveValue("Inspect the screenshot.")
    expect(screen.getByText("fixture.png")).toBeVisible()
    expect(native.start).toHaveBeenCalledTimes(1)
  })

  it("maps native image validation failures and fences a late import after account change", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [] })
    native.importImage
      .mockRejectedValueOnce(new Error("DESKTOP_CODEX_IMAGE_INVALID"))
      .mockRejectedValueOnce(new Error("DESKTOP_CODEX_IMAGE_DIMENSIONS"))
    const view = renderApp(desktopLocalPath)
    const input = await findImageFileInput()
    await waitFor(() => expect(input).toBeEnabled())
    await userEvent.upload(
      input,
      new File([new Uint8Array([1])], "forged.png", { type: "image/png" })
    )
    expect(await screen.findByText(title("imageInvalid"))).toBeVisible()
    await userEvent.upload(
      input,
      new File([new Uint8Array([1])], "oversized.png", { type: "image/png" })
    )
    expect(await screen.findByText(title("imageDimensions"))).toBeVisible()

    const pending = deferred()
    native.importImage.mockImplementationOnce(() => pending.promise)
    await userEvent.upload(
      input,
      new File([new Uint8Array([2])], "late.png", { type: "image/png" })
    )
    view.switchAccount()
    await act(async () => pending.resolve(importedImage("late.png")))
    expect(screen.queryByText("late.png")).toBeNull()
  })

  it("resolves attachment limits and request overflow in all six workbench locales", () => {
    const keys = [
      "imageDimensions",
      "imagesTooLarge",
      "turnError.requestTooLarge",
    ]
    const copy = Object.entries(desktopWorkbenchMessages).map(
      ([locale, messages]) => {
        const expected = [
          messages.imageDimensions,
          messages.imagesTooLarge,
          messages.turnError.requestTooLarge,
        ]
        const translate = i18n.getFixedT(locale)
        expect(keys.map((key) => translate(`desktopWorkbench.${key}`))).toEqual(
          expected
        )
        return expected
      }
    )
    for (const index of keys.keys())
      expect(new Set(copy.map((messages) => messages[index])).size).toBe(6)
  })

  it("shows Windows sandbox requirements before enabling local tasks", async () => {
    native.recheck.mockResolvedValue({
      state: "sandboxUnavailable",
      minimumVersion,
      version: minimumVersion,
    })
    renderApp(desktopLocalPath)

    expect(
      await screen.findByRole("heading", {
        name: title("codexTitle.sandboxUnavailable"),
      })
    ).toBeVisible()
    expect(
      screen.getByText(title("codexSandboxUnavailableDescription"))
    ).toBeVisible()
    expect(
      screen.queryByRole("button", { name: title("installCodex") })
    ).toBeNull()
    const descriptions = Object.entries(desktopWorkbenchMessages).map(
      ([locale, messages]) => {
        expect(
          i18n.getFixedT(locale)(
            "desktopWorkbench.codexSandboxUnavailableDescription"
          )
        ).toBe(messages.codexSandboxUnavailableDescription)
        return messages.codexSandboxUnavailableDescription
      }
    )
    expect(new Set(descriptions).size).toBe(6)
  })

  it("disables image input when the selected remote model has no image capability", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [] })
    routeRequest((target) => {
      if (target.pathname === "/api/v1/me/model-preference")
        return {
          ...modelPreference,
          models: [
            {
              ...modelPreference.models[0],
              supports_image_input: false,
            },
          ],
        }
      return { items: [], next_cursor: null }
    })
    renderApp(desktopLocalPath)

    const input = await findImageFileInput()
    expect(input).toBeDisabled()
    expect(
      screen.getByRole("button", { name: title("images.add") })
    ).toBeDisabled()
  })

  it("starts native review explicitly, renders one final finding, and keeps the task usable after failure", async () => {
    const path = "/fixture/workspace/result.ts"
    const changedTurn = {
      id: "changed-turn",
      status: "completed",
      items: [
        {
          id: "change",
          kind: "fileChange",
          status: "completed",
          paths: [path],
          changes: [{ path, kind: "update" }],
        },
      ],
    }
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [changedTurn] })
    native.approvals.mockResolvedValue([])
    native.review.mockResolvedValueOnce({
      id: "review-turn",
      status: "inProgress",
      items: [
        {
          id: "review-entered",
          kind: "review",
          status: "inProgress",
        },
      ],
    })
    renderApp(`${desktopLocalPath}/${localId}`)

    await userEvent.click(
      await screen.findByRole("button", { name: title("overview.title") })
    )
    await userEvent.click(
      screen.getByRole("button", { name: title("review.action") })
    )
    expect(native.review).toHaveBeenCalledExactlyOnceWith(
      localId,
      "fixture-model"
    )
    expect(await screen.findByText(title("review.running"))).toBeVisible()

    broadcast({
      kind: "turnCompleted",
      threadId: localId,
      turnId: "review-turn",
      turn: {
        id: "review-turn",
        status: "completed",
        items: [
          {
            id: "review-exited",
            kind: "review",
            status: "completed",
            text: "Review finding",
          },
          {
            id: "review-answer",
            kind: "assistant",
            status: "completed",
            text: "Review finding",
          },
        ],
      },
    })
    await waitFor(() =>
      expect(screen.getAllByText("Review finding")).toHaveLength(1)
    )

    native.review.mockRejectedValueOnce(new Error("review failed"))
    await userEvent.click(
      screen.getByRole("button", { name: title("review.action") })
    )
    expect(await screen.findByText(title("reviewFailed"))).toBeVisible()
    const composer = screen.getByRole("textbox", {
      name: i18n.t("conversation.messageInput"),
    })
    await userEvent.type(composer, "Continue after review failure")
    expect(composer).toHaveValue("Continue after review failure")
  })

  it("allows native review from Git dirty state before a fileChange item exists", async () => {
    const dirtyThread = { ...localThread, gitRepository: true, gitDirty: true }
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [dirtyThread] })
    native.thread.mockResolvedValue(dirtyThread)
    native.history.mockResolvedValue({ turns: [] })
    native.approvals.mockResolvedValue([])
    native.review.mockResolvedValue({
      id: "review-turn",
      status: "inProgress",
      items: [],
    })
    renderApp(`${desktopLocalPath}/${localId}`)

    await userEvent.click(
      await screen.findByRole("button", {
        name: title("overview.title"),
      })
    )
    const review = screen.getByRole("button", {
      name: title("review.action"),
    })
    await userEvent.click(review)
    expect(native.review).toHaveBeenCalledExactlyOnceWith(
      localId,
      "fixture-model"
    )
  })

  it.each(["failed", "interrupted"])(
    "stops showing review progress when native history contains a %s review without an exit item",
    async (status) => {
      native.recheck.mockResolvedValue(ready)
      native.status.mockResolvedValue(ready)
      native.thread.mockResolvedValue(localThread)
      native.history.mockResolvedValue({
        turns: [
          {
            id: "ended-review-turn",
            status,
            items: [
              { id: "review-entered", kind: "review", status: "inProgress" },
            ],
          },
        ],
      })
      renderApp(`${desktopLocalPath}/${localId}`)

      expect(
        await screen.findByText(i18n.t(`desktopWorkbench.turnStatus.${status}`))
      ).toBeVisible()
      expect(screen.queryByText(title("review.running"))).toBeNull()
      expect(
        screen.getByRole("textbox", {
          name: i18n.t("conversation.messageInput"),
        })
      ).toBeEnabled()
    }
  )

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
        await within(transcript).findByText(
          "Output received while history is pending"
        )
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

  it("batches streaming deltas, flushes before lifecycle events, falls back without animation frames, and fences stale accounts", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    native.history.mockResolvedValue({ turns: [turn] })
    native.approvals.mockResolvedValue([])
    let commits = 0
    const view = renderApp(`${desktopLocalPath}/${localId}`, {
      onRender: () => {
        commits++
      },
    })
    const transcript = await screen.findByRole("region", {
      name: localThread.title,
    })

    vi.useFakeTimers()
    const originalAnimationFrame = window.requestAnimationFrame
    const originalCancelAnimationFrame = window.cancelAnimationFrame
    try {
      commits = 0
      act(() => {
        for (let index = 0; index < 100; index++) {
          receive?.({
            ownerId: owner,
            runtimeId,
            event: {
              kind: "assistantDelta",
              threadId: localId,
              turnId: turn.id,
              itemId: "frame-answer",
              delta: "x",
            },
          })
        }
      })
      expect(commits).toBe(0)
      expect(within(transcript).queryByText("x".repeat(100))).toBeNull()
      act(() => vi.advanceTimersByTime(16))
      expect(commits).toBe(1)
      expect(within(transcript).getByText("x".repeat(100))).toBeVisible()

      commits = 0
      act(() => {
        for (let index = 0; index < 100; index++) {
          receive?.({
            ownerId: owner,
            runtimeId,
            event: {
              kind: "commandOutputDelta",
              threadId: localId,
              turnId: turn.id,
              itemId: "streaming-command",
              delta: "o",
            },
          })
        }
      })
      expect(commits).toBe(0)
      act(() => vi.advanceTimersByTime(16))
      expect(commits).toBe(1)
      expect(
        within(transcript).getByRole("button", {
          name: new RegExp(title("command"), "u"),
        })
      ).toBeVisible()

      commits = 0
      act(() => {
        for (const delta of ["A", "B"]) {
          receive?.({
            ownerId: owner,
            runtimeId,
            event: {
              kind: "assistantDelta",
              threadId: localId,
              turnId: turn.id,
              itemId: "lifecycle-answer",
              delta,
            },
          })
        }
        receive?.({
          ownerId: owner,
          runtimeId,
          event: {
            kind: "itemCompleted",
            threadId: localId,
            turnId: turn.id,
            item: {
              id: "lifecycle-answer",
              kind: "assistant",
              text: "AB",
              status: "completed",
            },
          },
        })
      })
      expect(commits).toBe(1)
      expect(within(transcript).getByText("AB")).toBeVisible()
      act(() => vi.advanceTimersByTime(100))
      expect(commits).toBe(1)

      window.requestAnimationFrame = vi.fn(() => 99)
      window.cancelAnimationFrame = vi.fn()
      commits = 0
      act(() => {
        receive?.({
          ownerId: owner,
          runtimeId,
          event: {
            kind: "assistantDelta",
            threadId: localId,
            turnId: turn.id,
            itemId: "fallback-answer",
            delta: "Background fallback",
          },
        })
      })
      expect(commits).toBe(0)
      act(() => vi.advanceTimersByTime(50))
      expect(commits).toBe(1)
      expect(within(transcript).getByText("Background fallback")).toBeVisible()

      act(() => {
        receive?.({
          ownerId: owner,
          runtimeId,
          event: {
            kind: "assistantDelta",
            threadId: localId,
            turnId: turn.id,
            itemId: "stale-answer",
            delta: "Outgoing account delta",
          },
        })
        beginLoginSession("sign-in")
        view.switchAccount()
      })
      act(() => vi.advanceTimersByTime(100))
      expect(screen.queryByText("Outgoing account delta")).toBeNull()
    } finally {
      window.requestAnimationFrame = originalAnimationFrame
      window.cancelAnimationFrame = originalCancelAnimationFrame
      vi.useRealTimers()
    }
  })

  it("bounds pending output when a paused WebView receives a burst of command deltas", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    native.history.mockResolvedValue({ turns: [turn] })
    native.approvals.mockResolvedValue([])
    renderApp(`${desktopLocalPath}/${localId}`)
    const transcript = await screen.findByRole("region", {
      name: localThread.title,
    })
    vi.useFakeTimers()
    const frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(99)
    const cancelFrame = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation(() => {})
    try {
      const early = "A".repeat(64 * 1024)
      const recent = "B".repeat(64 * 1024)
      act(() => {
        for (const delta of [early, early, early, early, recent, "\nLast line"])
          receive?.({
            ownerId: owner,
            runtimeId,
            event: {
              kind: "commandOutputDelta",
              threadId: localId,
              turnId: turn.id,
              itemId: "burst-command",
              delta,
            },
          })
      })
      const command = within(transcript).getByRole("button", {
        name: new RegExp(title("command"), "u"),
      })
      expect(command).toBeVisible()
      act(() => vi.advanceTimersByTime(50))
      fireEvent.click(command)
      const output = transcript.querySelector("pre")?.textContent
      expect(output).toBe(recent.slice("\nLast line".length) + "\nLast line")
      expect(
        within(transcript).getByText(title("commandOutputTruncated"))
      ).toBeVisible()
    } finally {
      frame.mockRestore()
      cancelFrame.mockRestore()
      vi.useRealTimers()
    }
  })

  it("applies native runtime refreshes only to the current local account", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    native.approvals.mockResolvedValue([])
    renderApp(`${desktopLocalPath}/${localId}`)

    expect(
      await screen.findByRole("heading", { name: localThread.title })
    ).toBeVisible()
    const unavailable = {
      state: "unavailable",
      minimumVersion,
      version: minimumVersion,
    }
    broadcastStatus(unavailable, otherOwner)
    expect(
      screen.getByRole("heading", { name: localThread.title })
    ).toBeVisible()

    broadcastStatus(unavailable)
    expect(
      await screen.findByRole("heading", {
        name: title("codexTitle.unavailable"),
      })
    ).toBeVisible()
  })

  it.each(["unauthorized", "requestTooLarge"])(
    "shows a stable actionable message for native turn failure %s",
    async (errorCode) => {
      native.recheck.mockResolvedValue(ready)
      native.status.mockResolvedValue(ready)
      native.threads.mockResolvedValue({ threads: [localThread] })
      native.thread.mockResolvedValue(localThread)
      native.history.mockResolvedValue({
        turns: [
          {
            id: "failed-turn",
            status: "failed",
            errorCode,
            items: [],
          },
        ],
      })
      native.approvals.mockResolvedValue([])
      renderApp(`${desktopLocalPath}/${localId}`)

      expect(
        await screen.findByText(title(`turnError.${errorCode}`))
      ).toBeVisible()
      expect(screen.queryByText(title("turnStatus.failed"))).toBeNull()
    }
  )

  it("renders native plan updates and file changes, then collapses the completed plan", async () => {
    const changedPath = "/fixture/workspace/plan-output.txt"
    const explanation = "Follow the native Codex plan."
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    native.history.mockResolvedValue({ turns: [turn] })
    native.approvals.mockResolvedValue([])
    renderApp(`${desktopLocalPath}/${localId}`)
    await screen.findByRole("region", { name: localThread.title })

    broadcast({
      kind: "planUpdated",
      threadId: localId,
      turnId: turn.id,
      plan: {
        explanation,
        steps: [
          { step: "Inspect the folder", status: "completed" },
          { step: "Write the result", status: "inProgress" },
          { step: "Verify the result", status: "pending" },
        ],
      },
    })
    const activePlan = await screen.findByRole("region", {
      name: title("plan.title"),
    })
    expect(activePlan).toHaveAttribute("data-state", "active")
    expect(within(activePlan).getByText(explanation)).toBeVisible()
    for (const status of ["completed", "inProgress", "pending"]) {
      expect(
        within(activePlan).getByText(title(`plan.status.${status}`))
      ).toBeVisible()
    }

    const overviewToggle = screen.getByRole("button", {
      name: title("overview.title"),
    })
    await userEvent.click(overviewToggle)
    const overview = await screen.findByRole("region", {
      name: title("overview.title"),
    })
    expect(
      within(overview).getByRole("progressbar", { name: title("plan.title") })
    ).toHaveAttribute("aria-valuenow", "1")
    expect(within(overview).getByText("Write the result")).toBeVisible()
    expect(within(overview).queryByText("Verify the result")).toBeNull()
    await userEvent.keyboard("{Escape}")
    expect(overviewToggle).toHaveFocus()
    expect(
      screen.queryByRole("region", { name: title("overview.title") })
    ).toBeNull()

    broadcast({
      kind: "itemCompleted",
      threadId: localId,
      turnId: turn.id,
      item: {
        id: "native-file-change",
        kind: "fileChange",
        status: "completed",
        paths: [changedPath],
        changes: [
          {
            path: changedPath,
            kind: "update",
            diff: "@@ -1 +1 @@\n-old\n+new\n",
          },
        ],
      },
    })
    const fileChanges = await screen.findByRole("button", {
      name: new RegExp(title("fileChanges"), "u"),
    })
    await userEvent.click(fileChanges)
    const fileChangeCard = fileChanges.closest<HTMLElement>(
      '[data-slot="desktop-local-file-change"]'
    )
    expect(fileChangeCard).not.toBeNull()
    expect(within(fileChangeCard!).getByText("plan-output.txt")).toBeVisible()
    expect(
      within(fileChangeCard!).getByText(title("diff.kind.update"))
    ).toBeVisible()
    expect(within(fileChangeCard!).getByText("+new")).toBeVisible()

    broadcast({
      kind: "turnCompleted",
      threadId: localId,
      turnId: turn.id,
      turn: { ...turn, status: "completed" },
    })
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: title("plan.title") })
      ).toBeNull()
    )
    const planToggle = screen.getByText(title("plan.title")).closest("button")
    expect(planToggle).not.toBeNull()
    expect(screen.queryByText(explanation)).toBeNull()
    await userEvent.click(planToggle!)
    expect(await screen.findByText(explanation)).toBeVisible()
  })

  it("shows native context usage and copies an assistant reply", async () => {
    const answer = "Copy this local answer"
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({
      turns: [
        {
          id: "completed-turn",
          status: "completed",
          items: [{ id: "answer", kind: "assistant", text: answer }],
        },
      ],
    })
    native.approvals.mockResolvedValue([])
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    })
    renderApp(`${desktopLocalPath}/${localId}`)

    await screen.findByText(answer)
    await userEvent.click(
      screen.getByRole("button", {
        name: i18n.t("conversation.copyMessage"),
      })
    )
    expect(writeText).toHaveBeenCalledExactlyOnceWith(answer)
    expect(
      screen.getByRole("button", {
        name: i18n.t("conversation.messageCopied"),
      })
    ).toBeVisible()

    broadcast({
      kind: "tokenUsageUpdated",
      threadId: localId,
      turnId: "completed-turn",
      tokenUsage: { usedTokens: 800, contextWindow: 1_000 },
    })
    expect(screen.queryByText("Context 80% · 800 / 1,000")).toBeNull()
    await userEvent.click(
      screen.getByRole("button", { name: title("overview.title") })
    )
    const overview = screen.getByRole("region", {
      name: title("overview.title"),
    })
    expect(
      await within(overview).findByText("Context 80% · 800 / 1,000")
    ).toBeVisible()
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
      expect(panel).toHaveAttribute("data-runtime-id", runtimeId)
      expect(
        within(panel).getByRole("region", { name: title("commandApproval") })
      ).toHaveAttribute("data-approval-id", approval.id)
      geometry.resizeViewport(110)
      expect(transcript.scrollTop).toBe(87)
      expect(transcript).not.toContainElement(panel)

      within(panel)
        .getByRole("group", { name: title("commandApproval") })
        .focus()
      await userEvent.tab()
      expect(
        within(panel).getByRole("button", { name: title("commandDetails") })
      ).toHaveFocus()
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
      expect(await within(transcript).findByText(delta.delta)).toBeVisible()

      geometry.resizeViewport(110)
      expect(transcript.scrollTop).toBe(87)
      fireEvent.wheel(transcript, { deltaY: -20 })
      geometry.scroll(67)
      geometry.resizeViewport(83)
      expect(transcript.scrollTop).toBe(67)

      broadcast({ ...delta, delta: " keeps streaming" })
      expect(
        await within(transcript).findByText("Live output keeps streaming")
      ).toBeVisible()
      geometry.resizeContent(247)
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
      expect(await within(transcript).findByText(delta.delta)).toBeVisible()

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
    await configureChangeableServer()
    const installed = { ...ready, path: "/fixture/bin/codex" }
    native.recheck.mockResolvedValue(installed)
    native.status.mockResolvedValue(installed)
    native.threads.mockResolvedValue({ threads: [] })
    const { signOut } = renderApp(desktopLocalPath)

    await userEvent.click(
      await screen.findByRole("button", { name: i18n.t("common.settings") })
    )
    const settings = await screen.findByRole("dialog", {
      name: "Desktop settings",
    })
    expect(settings).toBeVisible()
    expect(screen.getByTestId("location")).toHaveTextContent(desktopLocalPath)
    expect(screen.getByText(fixtureUser.email)).toBeVisible()
    expect(screen.getByText(title("settings.signedIn"))).toBeVisible()
    expect(screen.getByText("https://fixture.example")).toBeVisible()
    await userEvent.click(
      within(settings).getByRole("button", { name: title("settings.codex") })
    )
    expect(await screen.findByText("/fixture/bin/codex")).toBeVisible()
    await userEvent.click(
      within(settings).getByRole("button", { name: title("settings.models") })
    )
    const models = within(
      await within(settings).findByRole("list", {
        name: title("settings.models"),
      })
    )
    expect(models.getByText("Configured cloud model")).toBeVisible()
    expect(models.getByText(title("settings.accountModel"))).toBeVisible()
    expect(models.getByText(title("settings.defaultModel"))).toBeVisible()
    expect(
      models.getByText(i18n.t("conversation.reasoningEffort"))
    ).toBeVisible()
    expect(models.getByText(i18n.t("reasoningEffort.low"))).toBeVisible()
    expect(
      screen.queryByRole("button", { name: i18n.t("settings.modelSettings") })
    ).toBeNull()

    await userEvent.click(
      within(settings).getByRole("button", {
        name: title("settings.connection"),
      })
    )
    await userEvent.click(
      within(settings).getByRole("button", { name: "Change server address" })
    )
    expect(native.changeServer).toHaveBeenCalledExactlyOnceWith()
    expect(signOut).not.toHaveBeenCalled()
    expect(screen.getAllByRole("dialog")).toEqual([settings])
    expect(screen.getByText(fixtureUser.email)).toBeVisible()

    const signOutButton = within(settings).getByRole("button", {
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
    expect(signOut).toHaveBeenCalledExactlyOnceWith()
  })

  it("keeps the saved address and allows recovery after the native connection window fails to open", async () => {
    const origin = "http://[2001:db8::1]:8080"
    await configureChangeableServer(origin)
    const pending = deferred()
    native.changeServer.mockReturnValueOnce(
      pending.promise.then(() => {
        throw new Error("fixture bridge failure")
      })
    )
    const { retry, signOut } = renderStartupFailure()
    const interaction = userEvent.setup()
    const changeServer = screen.getByRole("button", {
      name: "Change server address",
    })

    expect(screen.getByText(origin)).toBeVisible()
    expect(screen.queryByRole("link")).toBeNull()
    await interaction.tab()
    expect(changeServer).toHaveFocus()
    await interaction.keyboard("{Enter}{Enter}")
    expect(changeServer).toHaveFocus()
    expect(changeServer).toHaveAttribute("aria-disabled", "true")
    expect(changeServer).toHaveAttribute("aria-busy", "true")
    expect(
      screen.getByText("Opening the server connection window…")
    ).toHaveAttribute("role", "status")
    expect(native.changeServer).toHaveBeenCalledExactlyOnceWith()

    await act(async () => pending.resolve(undefined))
    expect(changeServer).toHaveFocus()
    expect(changeServer).not.toHaveAttribute("aria-busy")
    expect(
      screen.getByText("Couldn’t open the server connection window. Try again.")
    ).toHaveAttribute("role", "alert")
    expect(screen.queryByText("fixture bridge failure")).toBeNull()
    expect(screen.getByText(origin)).toBeVisible()

    await interaction.keyboard("{Enter}")
    expect(native.changeServer).toHaveBeenCalledTimes(2)
    expect(
      screen.queryByText(/couldn’t open the server connection window/i)
    ).toBeNull()
    expect(retry).not.toHaveBeenCalled()
    await interaction.tab()
    expect(screen.getByRole("button", { name: "Retry" })).toHaveFocus()
    await interaction.keyboard("{Enter}")
    expect(retry).toHaveBeenCalledTimes(1)
    expect(signOut).not.toHaveBeenCalled()
    expect(native.clearSession).not.toHaveBeenCalled()
  })

  it("keeps both recovery actions and keyboard focus available during a server retry", async () => {
    await configureChangeableServer()
    const pending = deferred()
    native.restoreLocal.mockResolvedValue(null)
    native.request.mockResolvedValue(
      new Response("<!doctype html><title>Server offline</title>", {
        headers: { "Content-Type": "text/html" },
      })
    )
    const client = new QueryClient()
    const view = render(
      <QueryClientProvider client={client}>
        <BootstrapProvider>
          <AuthProvider>
            <MemoryRouter initialEntries={["/login"]}>
              <App />
            </MemoryRouter>
          </AuthProvider>
        </BootstrapProvider>
      </QueryClientProvider>
    )
    try {
      const retry = await screen.findByRole(
        "button",
        { name: "Retry" },
        {
          timeout: 3000,
        }
      )
      const change = screen.getByRole("button", {
        name: "Change server address",
      })
      const calls = native.request.mock.calls.length
      native.request.mockImplementationOnce(async () => {
        await pending.promise
        return new Response("Unavailable", { status: 503 })
      })
      const keyboard = userEvent.setup()
      retry.focus()
      await keyboard.keyboard("{Enter}{Enter}")
      expect(native.request).toHaveBeenCalledTimes(calls + 1)
      expect(retry).toHaveFocus()
      expect(retry).toHaveAttribute("aria-busy", "true")
      expect(change).toBeEnabled()
      expect(screen.getByText(hostInfo.serverUrl)).toBeVisible()
      expect(
        screen.getByText("Reconnecting to the server…")
      ).toBeInTheDocument()

      await act(async () => pending.resolve(undefined))
      await waitFor(() => expect(retry).not.toHaveAttribute("aria-busy"), {
        timeout: 3000,
      })
      expect(retry).toHaveFocus()
      expect(change).toBeVisible()
    } finally {
      view.unmount()
      client.clear()
    }
  })

  it.each([
    "fixed instance",
    "Web browser",
    "desktop update required",
    "credential store unavailable",
  ])(
    "keeps recovery specific to a changeable Desktop server (%s)",
    async (kind) => {
      if (kind !== "fixed instance") await configureChangeableServer()
      if (kind === "Web browser") native.present = false
      renderStartupFailure({
        error:
          kind === "desktop update required"
            ? new ApiError({
                status: 409,
                errorCode: "DESKTOP_UPDATE_REQUIRED",
              })
            : undefined,
        desktopRestoreErrorCode:
          kind === "credential store unavailable"
            ? DESKTOP_CREDENTIAL_STORE_UNAVAILABLE
            : undefined,
      })

      expect(screen.getByRole("button", { name: "Retry" })).toBeVisible()
      expect(
        screen.queryByRole("button", { name: "Change server address" })
      ).toBeNull()
      expect(screen.queryByText(hostInfo.serverUrl)).toBeNull()
      expect(native.changeServer).not.toHaveBeenCalled()
      if (kind === "desktop update required") {
        expect(screen.getByRole("alert")).toHaveTextContent(
          i18n.t("errors.desktopUpdateRequired")
        )
      }
      if (kind === "credential store unavailable") {
        expect(screen.getByRole("alert")).toHaveTextContent(
          i18n.t("desktopLogin.credentialRestoreFailedDescription")
        )
      }
    }
  )

  it.each(["cached bootstrap", "session restore"] as const)(
    "offers explicit reconnection after the saved instance fails verification during %s",
    async (source) => {
      await configureChangeableServer()
      renderStartupFailure(
        source === "session restore"
          ? { desktopRestoreErrorCode: DESKTOP_SERVER_PROFILE_INVALID }
          : {
              hasCachedBootstrap: true,
              error: new ApiError({
                status: 409,
                errorCode: DESKTOP_SERVER_PROFILE_INVALID,
              }),
            }
      )
      expect(screen.getByRole("alert")).toHaveTextContent(
        title("serverRecovery.profileInvalid")
      )
      expect(screen.getByText(hostInfo.serverUrl)).toBeVisible()
      await userEvent.click(
        screen.getByRole("button", { name: title("settings.changeServer") })
      )
      expect(native.changeServer).toHaveBeenCalledTimes(1)
      expect(native.restoreLocal).not.toHaveBeenCalled()
    }
  )

  it.each([
    ["zh-CN", "更换服务器地址"],
    ["en-US", "Change server address"],
    ["es-ES", "Cambiar dirección del servidor"],
    ["pt-BR", "Alterar endereço do servidor"],
    ["fr-FR", "Changer l’adresse du serveur"],
    ["ja-JP", "サーバーアドレスを変更"],
    ["xx", "更换服务器地址"],
  ])("localizes the server recovery screen in %s", async (locale, action) => {
    await configureChangeableServer()
    await i18n.changeLanguage(locale)
    renderStartupFailure()

    expect(screen.getByRole("button", { name: action })).toBeVisible()
    const keys = [
      "serverRecovery.title",
      "serverRecovery.description",
      "serverRecovery.profileInvalid",
      "serverRecovery.retrying",
      "settings.changeServer",
      "settings.changeServerOpening",
      "settings.changeServerOpenFailed",
      "settings.defaultTaskModel",
      "settings.modelSaveFailed",
    ]
    for (const key of keys) {
      const values = supportedLocales.map((language) =>
        i18n.getResource(language, "translation", `desktopWorkbench.${key}`)
      )
      expect(new Set(values).size).toBe(supportedLocales.length)
      for (const value of values) expect(value).toEqual(expect.any(String))
      expect(i18n.t(`desktopWorkbench.${key}`)).toBe(
        i18n.getResource(
          locale === "xx" ? "zh-CN" : locale,
          "translation",
          `desktopWorkbench.${key}`
        )
      )
    }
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
    await userEvent.click(
      await screen.findByRole("button", { name: title("settings.models") })
    )
    expect(await screen.findByText("Configured cloud model")).toBeVisible()
    const refresh = screen.getByRole("button", {
      name: title("settings.refreshModels"),
    })
    await userEvent.click(refresh)
    expect(await screen.findByText(title("settings.noModels"))).toBeVisible()
    await userEvent.click(refresh)
    expect(await screen.findByText(title("modelsFailed"))).toBeVisible()
    expect(
      screen.getByRole("dialog", { name: title("settings.title") })
    ).toBeVisible()

    await userEvent.click(refresh)
    await waitFor(() => expect(requestCount).toBe(4))
    expect(refresh).toBeDisabled()
    expect(refresh).toHaveAttribute("aria-busy", "true")
    expect(screen.getByText(i18n.t("common.loading"))).toBeVisible()
    act(() => {
      beginLoginSession("sign-in")
      view.switchAccount()
    })
    expect(
      screen.queryByRole("dialog", { name: title("settings.title") })
    ).not.toBeInTheDocument()
    await openWorkbenchSettings()
    await userEvent.click(
      await screen.findByRole("button", { name: title("settings.models") })
    )
    expect(await screen.findByText("Current account only")).toBeVisible()
    expect(signal?.aborted).toBe(true)
    await act(async () => pending.resolve(null))
    expect(screen.queryByText("Old account only")).toBeNull()
    expect(requestCount).toBe(5)
  })

  it.each(["same", "replacement"])(
    "scopes a saved default model to the %s login",
    async (account) => {
      const pending = deferred()
      const requests = vi.fn()
      const alternative = {
        ...modelPreference.models[0],
        id: "other-model",
        display_name: "Alternative model",
        default_reasoning_effort: "high",
        supported_reasoning_efforts: ["high"],
      }
      const preference = {
        ...modelPreference,
        models: [...modelPreference.models, alternative],
      }
      const saved = {
        ...preference,
        selected_model: alternative.id,
        selected_reasoning_effort: "high",
      }
      routeRequest(
        () => ({ items: [], next_cursor: null }),
        (target, request) => {
          if (target.pathname !== "/api/v1/me/model-preference") return
          if (request?.method !== "PUT") return response(preference)
          requests(JSON.parse(String(request.body)))
          return pending.promise.then(() => response(saved))
        }
      )
      native.recheck.mockResolvedValue(ready)
      native.status.mockResolvedValue(ready)
      native.threads.mockResolvedValue({ threads: [] })
      const view = renderApp(desktopSettingsPath, { cloudAvailable: true })
      const user = userEvent.setup()
      const settings = await screen.findByRole("dialog", {
        name: title("settings.title"),
      })
      await user.click(
        within(settings).getByRole("button", { name: title("settings.models") })
      )
      const selector = await within(settings).findByRole("button", {
        name: i18n.t("conversation.modelSelector"),
      })
      await user.click(selector)
      await user.click(
        screen.getByRole("button", { name: i18n.t("conversation.model") })
      )
      await user.click(
        await screen.findByRole("menuitemradio", {
          name: alternative.display_name,
        })
      )
      await waitFor(() =>
        expect(requests).toHaveBeenCalledExactlyOnceWith({
          selected_model: alternative.id,
          selected_reasoning_effort: "high",
        })
      )
      expect(
        within(settings).getByRole("button", {
          name: title("settings.refreshModels"),
        })
      ).toBeDisabled()

      if (account === "replacement") {
        act(() => {
          beginLoginSession("sign-in")
          view.switchAccount()
        })
      }
      await act(async () => pending.resolve(undefined))

      if (account === "same") {
        await user.click(
          within(settings).getByRole("button", { name: i18n.t("common.close") })
        )
      } else {
        expect(
          screen.queryByRole("dialog", { name: title("settings.title") })
        ).not.toBeInTheDocument()
      }
      const composerModel = await screen.findByRole("button", {
        name: i18n.t("conversation.modelSelector"),
      })
      expect(composerModel).toHaveTextContent(
        account === "same"
          ? alternative.display_name
          : preference.models[0].display_name
      )
      expect(requests).toHaveBeenCalledTimes(1)
    }
  )

  it("keeps the draft and requires a model choice when the native thread model is disabled", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, model: "disabled-model" })
    native.history.mockResolvedValue({ turns: [] })
    native.continue.mockImplementation(
      async (
        threadId: string,
        _model: string,
        _effort: string,
        _prompt: string,
        clientUserMessageId: string
      ) => acceptedSubmission(threadId, clientUserMessageId)
    )
    renderApp(`${desktopLocalPath}/${localId}`)

    const form = await screen.findByRole("form", {
      name: i18n.t("conversation.messageInput"),
    })
    const composer = within(form)
    const input = composer.getByRole("textbox")
    const send = composer.getByRole("button", {
      name: i18n.t("conversation.send"),
    })
    expect(send).toHaveAttribute(
      "aria-keyshortcuts",
      "Meta+Enter Control+Enter"
    )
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
      "Keep my draft",
      expect.any(String),
      [],
      "on-request"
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
    native.continue.mockImplementation(
      async (
        threadId: string,
        _model: string,
        _effort: string,
        _prompt: string,
        clientUserMessageId: string
      ) => acceptedSubmission(threadId, clientUserMessageId)
    )
    const view = renderApp(`${desktopLocalPath}/${localId}`)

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
    expect(
      composer.queryByRole("button", {
        name: title("settings.refreshModels"),
      })
    ).toBeNull()

    refresh = true
    let refetch: Promise<void> | undefined
    act(() => {
      refetch = view.client.refetchQueries({
        queryKey: ["me", "model-preference", "desktop-workbench"],
      })
    })
    await waitFor(() => expect(native.request).toHaveBeenCalledTimes(2))
    expect(send).toBeDisabled()
    expect(field).toHaveValue("Unsent follow-up")
    await act(async () => {
      pending.resolve(null)
      await refetch
    })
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
      "Unsent follow-up",
      expect.any(String),
      [],
      "on-request"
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
      state: "text",
      name: "result.md",
      text: "# Local report\n\n![Remote image](https://example.test/pixel)",
    })
    native.reveal.mockResolvedValue(undefined)
    renderApp(`${desktopLocalPath}/${localId}`)

    const overviewToggle = await screen.findByRole("button", {
      name: title("overview.title"),
    })
    expect(overviewToggle).toHaveAttribute("aria-expanded", "false")
    expect(native.preview).not.toHaveBeenCalled()
    overviewToggle.focus()
    await userEvent.keyboard("{Enter}")
    const overview = await screen.findByRole("region", {
      name: title("overview.title"),
    })
    expect(overviewToggle).toHaveAttribute("aria-controls", overview.id)
    expect(overviewToggle).toHaveAttribute("aria-expanded", "true")
    expect(within(overview).getByRole("heading", { level: 2 })).toHaveFocus()
    const files = within(overview).getByRole("region", {
      name: i18n.t("conversation.taskOverview.changes"),
    })
    const trigger = within(files).getByRole("button", {
      name: title("previewFile", { name: "result.md" }),
    })
    await userEvent.tab()
    expect(
      within(overview).getByRole("button", { name: title("overview.close") })
    ).toHaveFocus()
    await userEvent.tab()
    expect(
      within(files).getByRole("button", { name: title("editor.open") })
    ).toHaveFocus()
    await userEvent.tab()
    expect(
      within(files).getByRole("button", { name: title("review.action") })
    ).toHaveFocus()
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
      name: title("showInFolder"),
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

  it("opens and closes task overview even when the task has no changes", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    renderApp(`${desktopLocalPath}/${localId}`)

    const toggle = await screen.findByRole("button", {
      name: title("overview.title"),
    })
    await userEvent.click(toggle)
    const overview = await screen.findByRole("region", {
      name: title("overview.title"),
    })
    expect(
      within(overview).getByText(i18n.t("conversation.taskOverview.noChanges"))
    ).toBeVisible()
    expect(
      within(overview).queryByRole("button", { name: title("review.action") })
    ).toBeNull()
    await userEvent.click(
      within(overview).getByRole("button", { name: title("overview.close") })
    )
    expect(overview).not.toBeInTheDocument()
    expect(toggle).toHaveFocus()
  })

  it("browses the task folder by keyboard and opens an unchanged file without invoking Codex", async () => {
    native.status.mockResolvedValue(ready)
    native.recheck.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    native.browseFiles
      .mockResolvedValueOnce({
        entries: [{ path: "src", kind: "directory" }, { path: "README.md", kind: "file" }],
        truncated: false,
      })
      .mockResolvedValueOnce({
        entries: [{ path: "src/index.ts", kind: "file" }],
        truncated: false,
      })
    native.preview.mockResolvedValue({
      state: "text",
      name: "index.ts",
      relativePath: "src/index.ts",
      text: "export const value = 1",
    })
    renderApp(`${desktopLocalPath}/${localId}`)
    const user = userEvent.setup()
    const trigger = await screen.findByRole("button", { name: title("files.title") })
    expect(native.browseFiles).not.toHaveBeenCalled()
    trigger.focus()
    await user.keyboard("{Control>}p{/Control}")

    const browser = await screen.findByRole("dialog", { name: title("files.title") })
    const picker = within(browser)
    const search = picker.getByRole("combobox", { name: title("files.search") })
    await waitFor(() => expect(search).toHaveFocus())
    await picker.findByRole("option", { name: title("files.directory", { name: "src" }) })
    await user.keyboard("{Enter}")
    await picker.findByRole("option", { name: "src/index.ts" })
    expect(search).toHaveFocus()
    expect(picker.getByRole("button", { name: title("files.up") })).toBeEnabled()
    expect(native.preview).not.toHaveBeenCalled()
    await user.keyboard("{Enter}")
    const file = await screen.findByRole("dialog", { name: "index.ts" })
    expect(await within(file).findByRole("textbox", {
      name: title("editor.source", { name: "index.ts" }),
    })).toHaveTextContent("export const value = 1")
    expect(native.browseFiles.mock.calls).toEqual([
      [localId, "", ""],
      [localId, "src", ""],
    ])
    expect(native.preview).toHaveBeenCalledExactlyOnceWith(localId, "src/index.ts")
    expect(native.continue).not.toHaveBeenCalled()
    await user.keyboard("{Escape}")
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it("searches task files locally and opens the selected Markdown source line", async () => {
    native.status.mockResolvedValue(ready)
    native.recheck.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    native.browseFiles.mockResolvedValue({ entries: [], truncated: false })
    native.searchFileContents.mockResolvedValue({
      matches: [
        { path: "notes.md", line: 2, text: "search target" },
        { path: "notes.md", line: 4, text: "search target again" },
      ],
      truncated: true,
    })
    native.preview.mockResolvedValue({
      state: "text",
      name: "notes.md",
      relativePath: "notes.md",
      text: "# Notes\nsearch target\n\nsearch target again\n",
    })
    renderApp(`${desktopLocalPath}/${localId}`)
    const user = userEvent.setup()
    await user.click(await screen.findByRole("button", { name: title("files.title") }))
    const picker = within(await screen.findByRole("dialog", { name: title("files.title") }))
    await user.click(picker.getByRole("button", { name: title("files.contents") }))
    const search = picker.getByRole("combobox", { name: title("files.searchContents") })
    await user.type(search, "t")
    expect(picker.getByText(title("files.contentsHint"))).toBeVisible()
    expect(native.searchFileContents).not.toHaveBeenCalled()
    await user.type(search, "arget")
    await picker.findByRole("option", {
      name: title("files.match", { path: "notes.md", line: "4", text: "search target again" }),
    })
    expect(picker.getByText(title("files.contentsTruncated"))).toBeVisible()
    await user.keyboard("{ArrowDown}{Enter}")
    const artifact = within(await screen.findByRole("dialog", { name: "notes.md" }))
    const editor = await artifact.findByRole("textbox", {
      name: title("editor.source", { name: "notes.md" }),
    })
    await waitFor(() => expect(editor).toHaveFocus())
    const view = EditorView.findFromDOM(editor)
    if (!view) throw new Error("Expected a CodeMirror editor")
    expect(view.state.selection.main.head).toBe(view.state.doc.line(4).from)
    expect(native.searchFileContents).toHaveBeenCalledExactlyOnceWith(localId, "target")
    expect(native.continue).not.toHaveBeenCalled()
  })

  it("drops old file search results and keeps unsaved edits when canceling a file switch", async () => {
    native.status.mockResolvedValue(ready)
    native.recheck.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    const stale = deferred()
    const entry = (path: string) => ({ entries: [{ path, kind: "file" }], truncated: false })
    native.browseFiles.mockImplementation((_thread, _directory, search) => {
      if (search === "old") return stale.promise
      return Promise.resolve(entry(search ? "src/target.ts" : "source.ts"))
    })
    native.preview.mockImplementation((_thread, path: string) => Promise.resolve({
      state: "text",
      name: path.split("/").at(-1),
      relativePath: path,
      text: "original",
      editable: true,
      revision: "fixture-revision",
    }))
    renderApp(`${desktopLocalPath}/${localId}`)
    const user = userEvent.setup()
    const ensureBrowser = async () =>
      within(await screen.findByRole("dialog", { name: title("files.title") }))
    const open = async (container: Pick<typeof screen, "findByRole"> = screen) =>
      user.click(await container.findByRole("button", { name: title("files.title") }))
    await open()
    await user.click(await (await ensureBrowser()).findByRole("option", { name: "source.ts" }))
    const source = within(await screen.findByRole("dialog", { name: "source.ts" }))
    await user.click(await source.findByRole("button", { name: i18n.t("common.edit") }))
    const editor = await source.findByRole("textbox", { name: title("editor.content", { name: "source.ts" }) })
    await user.paste("draft")
    await open(source)
    const picker = await ensureBrowser()
    const search = picker.getByRole("combobox", { name: title("files.search") })
    await user.type(search, "old")
    await waitFor(() => expect(native.browseFiles).toHaveBeenCalledWith(localId, "", "old"))
    await user.clear(search)
    await user.type(search, "target")
    const target = await picker.findByRole("option", { name: "src/target.ts" })
    await act(() => stale.resolve(entry("private-stale.ts")))
    expect(picker.queryByRole("option", { name: "private-stale.ts" })).toBeNull()
    await user.click(target)

    const discard = within(await screen.findByRole("alertdialog"))
    expect(native.preview).toHaveBeenCalledTimes(1)
    await user.click(discard.getByRole("button", { name: i18n.t("settings.stayOnPage") }))
    expect(editor).toBeVisible()
    expect(editor).toHaveTextContent("draft")
    expect(native.preview).toHaveBeenCalledExactlyOnceWith(localId, "source.ts")
    await waitFor(() => expect(source.getByRole("button", { name: title("files.title") })).toHaveFocus())
  })

  it("keeps the task folder open across previews and restores keyboard focus after going up", async () => {
    native.status.mockResolvedValue(ready)
    native.recheck.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    native.browseFiles.mockImplementation((_thread, directory) =>
      Promise.resolve({
        entries: directory
          ? [{ path: "src/index.ts", kind: "file" }]
          : [{ path: "src", kind: "directory" }, { path: "README.md", kind: "file" }],
        truncated: false,
      })
    )
    native.preview.mockResolvedValue({
      state: "text",
      name: "index.ts",
      relativePath: "src/index.ts",
      text: "export const value = 1",
    })
    renderApp(`${desktopLocalPath}/${localId}`)
    const user = userEvent.setup()
    const toggle = await screen.findByRole("button", { name: title("files.explorer") })
    expect(native.browseFiles).not.toHaveBeenCalled()
    await user.click(toggle)
    const folder = () => within(screen.getByRole("region", { name: title("files.explorer") }))
    const source = await folder().findByRole("button", { name: title("files.directory", { name: "src" }) })
    expect(folder().getByRole("heading", { name: "workspace" })).toHaveFocus()
    source.focus()
    await user.keyboard("{ArrowDown}")
    expect(folder().getByRole("button", { name: "README.md" })).toHaveFocus()
    await user.keyboard("{ArrowUp}{Enter}")
    const file = await folder().findByRole("button", { name: "index.ts" })
    expect(folder().getByRole("heading", { name: "src" })).toHaveFocus()
    file.focus()
    await user.keyboard("{Enter}")
    const preview = await screen.findByRole("dialog", { name: "index.ts" })
    await within(preview).findByRole("textbox", { name: title("editor.source", { name: "index.ts" }) })
    expect(within(preview).getByRole("region", { name: title("files.explorer") })).toBeVisible()
    expect(folder().getByRole("button", { name: "index.ts" })).toHaveAttribute("aria-current", "true")
    expect(native.browseFiles.mock.calls).toEqual([[localId, "", ""], [localId, "src", ""]])

    broadcast({
      kind: "turnCompleted",
      threadId: localId,
      turnId: turn.id,
      turn: { ...turn, status: "completed" },
    })
    await waitFor(() => expect(native.thread).toHaveBeenCalledTimes(2))
    expect(native.browseFiles).toHaveBeenCalledTimes(2)
    await user.click(within(preview).getByRole("button", { name: i18n.t("common.close") }))
    await waitFor(() => expect(toggle).toHaveFocus())
    expect(folder().getByRole("heading", { name: "src" })).toBeVisible()
    await user.click(folder().getByRole("button", { name: title("files.up") }))
    await waitFor(() =>
      expect(folder().getByRole("button", { name: title("files.directory", { name: "src" }) })).toHaveFocus()
    )
    const refresh = folder().getByRole("button", { name: i18n.t("common.refresh") })
    const scans = native.browseFiles.mock.calls.length
    await user.click(refresh)
    expect(native.browseFiles).toHaveBeenCalledTimes(scans + 1)
    expect(refresh).toHaveFocus()
    await user.click(folder().getByRole("button", { name: title("files.closeBrowser") }))
    expect(screen.queryByRole("region", { name: title("files.explorer") })).toBeNull()
    expect(toggle).toHaveFocus()
    expect(native.continue).not.toHaveBeenCalled()
  })

  it("keeps a known Codex patch when reopening the file by its relative path", async () => {
    const path = `${localThread.cwd}/result.ts`
    native.status.mockResolvedValue(ready)
    native.recheck.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({
      turns: [
        {
          ...turn,
          status: "completed",
          items: [
            {
              id: "file-change",
              kind: "fileChange",
              status: "completed",
              paths: [path],
              changes: [
                { path, kind: "update", diff: "@@ -1 +1 @@\n-old\n+new" },
              ],
            },
          ],
        },
      ],
    })
    native.browseFiles.mockResolvedValue({
      entries: [{ path: "result.ts", kind: "file" }],
      truncated: false,
    })
    native.preview.mockResolvedValue({
      state: "text",
      name: "result.ts",
      relativePath: "result.ts",
      text: "new\n",
    })
    renderApp(`${desktopLocalPath}/${localId}`)
    const user = userEvent.setup()
    const fileChange = await screen.findByRole("button", {
      name: new RegExp(title("fileChanges"), "u"),
    })
    await user.click(fileChange)
    const card = fileChange.closest<HTMLElement>('[data-slot="desktop-local-file-change"]')
    if (!card) throw new Error("File change was not rendered")
    await user.click(within(card).getByRole("button", {
      name: title("editor.viewDiff", { name: "result.ts" }),
    }))
    const preview = () => within(screen.getByRole("dialog", { name: "result.ts" }))
    expect(preview().getByText("+new")).toBeVisible()
    await user.click(preview().getByRole("button", { name: i18n.t("common.close") }))
    await user.click(screen.getByRole("button", { name: title("files.explorer") }))
    const folder = within(screen.getByRole("region", { name: title("files.explorer") }))
    await user.click(await folder.findByRole("button", { name: "result.ts" }))
    expect(await preview().findByRole("textbox", {
      name: title("editor.source", { name: "result.ts" }),
    })).toBeVisible()
    expect(native.preview).toHaveBeenCalledExactlyOnceWith(localId, "result.ts")
    await user.click(preview().getByRole("tab", { name: title("editor.changes") }))
    expect(preview().getByText("+new")).toBeVisible()
    expect(preview().queryByRole("button", { name: title("files.recent") })).toBeNull()
  })

  it("returns to the Codex patch when its change is opened again in the same preview", async () => {
    const path = `${localThread.cwd}/result.ts`
    native.status.mockResolvedValue(ready)
    native.recheck.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({
      turns: [
        {
          ...turn,
          status: "completed",
          items: [
            {
              id: "file-change",
              kind: "fileChange",
              status: "completed",
              paths: [path],
              changes: [
                { path, kind: "update", diff: "@@ -1 +1 @@\n-old\n+new" },
              ],
            },
          ],
        },
      ],
    })
    native.preview.mockResolvedValue({
      state: "text",
      name: "result.ts",
      relativePath: "result.ts",
      text: "new\n",
    })
    renderApp(`${desktopLocalPath}/${localId}`)
    const user = userEvent.setup()
    const fileChange = await screen.findByRole("button", {
      name: new RegExp(title("fileChanges"), "u"),
    })
    await user.click(fileChange)
    const card = fileChange.closest<HTMLElement>('[data-slot="desktop-local-file-change"]')
    if (!card) throw new Error("File change was not rendered")
    const openPatch = () => within(card).getByRole("button", {
      name: title("editor.viewDiff", { name: "result.ts" }),
      hidden: true,
    })
    await user.click(openPatch())
    const preview = () => within(screen.getByRole("dialog", { name: "result.ts" }))
    expect(preview().getByText("+new")).toBeVisible()
    await user.click(preview().getByRole("tab", { name: title("editor.file") }))
    expect(await preview().findByRole("textbox", {
      name: title("editor.source", { name: "result.ts" }),
    })).toBeVisible()

    await user.click(openPatch())
    expect(preview().getByText("+new")).toBeVisible()
    expect(native.preview).toHaveBeenCalledTimes(1)
  })

  it("switches recently opened files by keyboard and guards a dirty editor", async () => {
    native.status.mockResolvedValue(ready)
    native.recheck.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    native.browseFiles.mockResolvedValue({
      entries: [{ path: "first.ts", kind: "file" }, { path: "second.ts", kind: "file" }],
      truncated: false,
    })
    native.preview.mockImplementation((_thread, path: string) => Promise.resolve({
      state: "text",
      name: path,
      relativePath: path,
      text: `original ${path}\n`,
      editable: true,
      revision: "fixture-revision",
    }))
    renderApp(`${desktopLocalPath}/${localId}`)
    const user = userEvent.setup()
    await user.click(await screen.findByRole("button", { name: title("files.explorer") }))
    await user.click(await screen.findByRole("button", { name: "first.ts" }))
    const first = await screen.findByRole("dialog", { name: "first.ts" })
    await within(first).findByRole("textbox", { name: title("editor.source", { name: "first.ts" }) })
    await user.click(within(first).getByRole("button", { name: "second.ts" }))
    const second = await screen.findByRole("dialog", { name: "second.ts" })
    await user.click(await within(second).findByRole("button", { name: i18n.t("common.edit") }))
    const editor = await within(second).findByRole("textbox", { name: title("editor.content", { name: "second.ts" }) })
    await user.paste("draft ")
    const switcher = within(second).getByRole("button", { name: title("files.recent") })
    switcher.focus()
    await user.keyboard("{ArrowDown}")
    expect(await screen.findByRole("menuitemradio", { name: "second.ts" })).toHaveAttribute("aria-checked", "true")
    await user.keyboard("{Home}{Enter}")
    await waitFor(() => expect(switcher).toHaveFocus())
    expect(screen.queryByRole("alertdialog")).toBeNull()
    expect(editor).toHaveTextContent("draft original second.ts")

    const switchToFirst = async () => {
      switcher.focus()
      await user.keyboard("{ArrowDown}")
      expect(await screen.findByRole("menuitemradio", { name: "second.ts" })).toHaveAttribute("aria-checked", "true")
      await user.keyboard("{End}")
      expect(screen.getByRole("menuitemradio", { name: "first.ts" })).toHaveFocus()
      await user.keyboard("{Enter}")
      return within(await screen.findByRole("alertdialog"))
    }
    const confirm = await switchToFirst()
    await user.click(confirm.getByRole("button", { name: i18n.t("settings.stayOnPage") }))
    expect(editor).toHaveTextContent("draft original second.ts")
    expect(native.preview.mock.calls).toEqual([[localId, "first.ts"], [localId, "second.ts"]])
    await waitFor(() => expect(switcher).toHaveFocus())
    const discard = await switchToFirst()
    await user.click(discard.getByRole("button", { name: i18n.t("settings.discardChanges") }))
    const reopened = await screen.findByRole("dialog", { name: "first.ts" })
    const firstEditor = await within(reopened).findByRole("textbox", { name: title("editor.source", { name: "first.ts" }) })
    expect(firstEditor).toHaveTextContent("original first.ts")
    expect(within(reopened).getByRole("button", { name: i18n.t("common.close") })).toHaveFocus()
    expect(editor).not.toBeInTheDocument()
    expect(native.saveArtifact).not.toHaveBeenCalled()
    await user.click(within(reopened).getByRole("button", { name: i18n.t("common.close") }))
    const recent = await screen.findByRole("button", { name: title("files.recent") })
    await user.click(recent)
    expect(await screen.findByRole("menuitemradio", { name: "second.ts" })).toBeVisible()
    await user.keyboard("{Escape}")

    broadcast({ kind: "runtimeClosed" })
    await waitFor(() => expect(screen.queryByRole("button", { name: title("files.recent") })).toBeNull())
    broadcastStatus({ ...ready, runtimeId: "local-runtime-2" })
    await screen.findByRole("button", { name: title("files.explorer") })
    expect(screen.queryByRole("button", { name: title("files.recent") })).toBeNull()
    expect(screen.queryByRole("region", { name: title("files.explorer") })).toBeNull()
  })

  it("translates folder browsing and recent files in all six locales", () => {
    for (const key of ["files.explorer", "files.closeBrowser", "files.recent"]) {
      const path = `desktopWorkbench.${key}`
      const translations = supportedLocales.map((locale) => {
        const resource = i18n.getResource(locale, "translation", path)
        expect(resource).toEqual(expect.any(String))
        expect(i18n.getFixedT(locale)(path)).toBe(resource)
        return resource
      })
      expect(new Set(translations).size).toBe(supportedLocales.length)
      expect(i18n.getFixedT("xx")(path)).toBe(i18n.getFixedT("zh-CN")(path))
    }
  })

  it("keeps focus and scroll outside the overview when the window crosses its docking breakpoint", async () => {
    const query = "(min-width: 1120px)"
    const originalMatchMedia = window.matchMedia
    const media = Object.assign(new EventTarget(), {
      matches: true,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })
    window.matchMedia = (value) =>
      value === query ? media : originalMatchMedia(value)
    const resize = (next: boolean) => {
      media.matches = next
      act(() => media.dispatchEvent(new Event("change")))
    }
    const layout = mockTranscriptLayout()
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    try {
      renderApp(`${desktopLocalPath}/${localId}`)
      const toggle = await screen.findByRole("button", {
        name: title("overview.title"),
      })
      const transcript = await screen.findByRole("region", {
        name: localThread.title,
      })
      const scroll = layout.bind(transcript, 250, 800)
      const composer = screen.getByRole("textbox", {
        name: i18n.t("conversation.messageInput"),
      })
      await userEvent.click(toggle)
      const docked = screen.getByRole("complementary", {
        name: title("overview.title"),
      })
      expect(within(docked).getByRole("heading", { level: 2 })).toHaveFocus()
      await userEvent.click(composer)
      await userEvent.keyboard("Unsent draft")
      scroll.scroll(150)

      resize(false)
      const inline = screen.getByRole("region", {
        name: title("overview.title"),
      })
      expect(composer).toHaveFocus()
      expect(composer).toHaveValue("Unsent draft")
      expect(transcript.scrollTop).toBe(150)

      const close = within(inline).getByRole("button", {
        name: title("overview.close"),
      })
      close.focus()
      resize(true)
      const relocated = screen.getByRole("complementary", {
        name: title("overview.title"),
      })
      expect(within(relocated).getByRole("heading", { level: 2 })).toHaveFocus()
      await userEvent.keyboard("{Escape}")
      expect(toggle).toHaveFocus()
    } finally {
      window.matchMedia = originalMatchMedia
      layout.restore()
    }
  })

  it("replaces the historical patch with the current turn's native diff and clears it for a net-zero update", async () => {
    const path = "/fixture/workspace/result.txt"
    const fileChange = {
      id: "saved-file-change",
      kind: "fileChange",
      status: "completed",
      paths: [path],
      changes: [
        { path, kind: "update", diff: "@@ -1 +1 @@\n-old\n+saved patch" },
      ],
    }
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({
      turns: [{ id: "saved-turn", status: "completed", items: [fileChange] }],
    })
    renderApp(`${desktopLocalPath}/${localId}`)
    await userEvent.click(
      await screen.findByRole("button", { name: title("overview.title") })
    )
    const overview = within(
      screen.getByRole("region", { name: title("overview.title") })
    )
    const patch = { name: title("diff.latest") }
    const historicalFile = {
      name: title("editor.viewDiff", { name: "result.txt" }),
    }
    await userEvent.click(await overview.findByRole("button", patch))
    expect(overview.getByText("+saved patch")).toBeVisible()

    broadcast({ kind: "turnStarted", threadId: localId, turnId: turn.id, turn })
    expect(overview.queryByRole("button", patch)).toBeNull()
    expect(overview.getByRole("button", historicalFile)).toBeVisible()

    broadcast({
      kind: "itemCompleted",
      threadId: localId,
      turnId: turn.id,
      item: {
        ...fileChange,
        id: "current-file-change",
        changes: [
          { path, kind: "update", diff: "@@ -1 +1 @@\n-old\n+item patch" },
        ],
      },
    })
    await userEvent.click(overview.getByRole("button", patch))
    expect(overview.getByText("+item patch")).toBeVisible()

    broadcast({
      kind: "turnDiffUpdated",
      threadId: localId,
      turnId: turn.id,
      diff: "@@ -1 +1 @@\n-old\n+native aggregate",
      truncated: true,
    })
    expect(overview.getByText("+native aggregate")).toBeVisible()
    expect(overview.getByText(title("diff.truncated"))).toBeVisible()
    expect(overview.queryByText("+item patch")).toBeNull()

    broadcast({
      kind: "turnDiffUpdated",
      threadId: localId,
      turnId: turn.id,
      diff: "",
    })
    expect(overview.queryByRole("button", patch)).toBeNull()
    expect(overview.getByRole("button", historicalFile)).toBeVisible()
  })

  it("opens the docked local task overview and hands its files to the preview", async () => {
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
              changes: [
                {
                  path,
                  kind: "update",
                    diff: "@@ -1 +1 @@\n-old\n+overview patch\n",
                    truncated: true,
                },
              ],
            },
          ],
        },
      ],
    })
    native.preview.mockResolvedValue({
      state: "text",
      name: "result.txt",
      text: "Local overview result",
    })
    const originalMatchMedia = window.matchMedia
    window.matchMedia = vi.fn((query: string) => ({
      matches: query === "(min-width: 1120px)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
    try {
      renderApp(`${desktopLocalPath}/${localId}`)
      const toggle = await screen.findByRole("button", {
        name: title("overview.title"),
      })
      expect(screen.queryByText("Workspaces")).toBeNull()
      expect(toggle).toHaveAttribute("aria-expanded", "false")
      fireEvent.click(toggle)
      const overview = await screen.findByRole("complementary", {
        name: title("overview.title"),
      })
      expect(toggle).toHaveAttribute("aria-expanded", "true")
      expect(within(overview).getByRole("heading", { level: 2 })).toHaveFocus()
      expect(
        screen.getAllByRole("button", {
          name: title("editor.viewDiff", { name: "result.txt" }),
        })
      ).toHaveLength(1)

      expect(within(overview).queryByText("+overview patch")).toBeNull()
      const diff = within(overview).getByRole("button", {
        name: title("diff.latest"),
      })
      await userEvent.click(diff)
      expect(within(overview).getByText("+overview patch")).toBeVisible()

      const viewport = overview.closest('[data-slot="desktop-local-task"]')
      if (!viewport) throw new Error("Task workspace was not rendered")
      vi.spyOn(viewport, "clientWidth", "get").mockReturnValue(1200)
      fireEvent.click(
        within(overview).getByRole("button", {
          name: title("editor.viewDiff", { name: "result.txt" }),
        })
      )
      const preview = await screen.findByRole("complementary", {
        name: "result.txt",
      })
      expect(await within(preview).findByText("+overview patch")).toBeVisible()
      expect(within(preview).getByText(title("diff.truncated"))).toBeVisible()
      expect(native.preview).not.toHaveBeenCalled()
      await userEvent.click(
        within(preview).getByRole("tab", { name: title("editor.file") })
      )
      expect(
        await within(preview).findByText("Local overview result")
      ).toBeVisible()
      expect(
        screen.queryByRole("complementary", { name: title("overview.title") })
      ).toBeNull()
      expect(native.preview).toHaveBeenCalledExactlyOnceWith(localId, path)
      await userEvent.keyboard("{Escape}")
      expect(toggle).toHaveFocus()
      expect(toggle).toHaveAttribute("aria-expanded", "false")
    } finally {
      window.matchMedia = originalMatchMedia
    }
  })

  it.each([
    {
      name: "added.txt",
      change: { path: "/fixture/workspace/added.txt", kind: "add" },
      kind: "add",
    },
    {
      name: "removed.txt",
      change: { path: "/fixture/workspace/removed.txt", kind: "delete" },
      kind: "delete",
    },
    {
      name: "after.txt",
      change: {
        path: "/fixture/workspace/before.txt",
        kind: "update",
        movePath: "/fixture/workspace/after.txt",
        diff: "\n\nMoved to: /fixture/workspace/after.txt",
      },
      kind: "move",
    },
    {
      name: "after.txt",
      change: {
        path: "/fixture/workspace/before.txt",
        kind: "update",
        movePath: "/fixture/workspace/after.txt",
        diff: "@@ -1 +1 @@\n-old\n+new\n\n\nMoved to: /fixture/workspace/after.txt",
      },
      kind: "move",
      patchLine: "+new",
    },
  ])(
    "opens the native $kind change for $name with patch line $patchLine",
    async ({ name, change, kind, patchLine }) => {
      native.recheck.mockResolvedValue(ready)
      native.status.mockResolvedValue(ready)
      native.thread.mockResolvedValue(localThread)
      native.history.mockResolvedValue({
        turns: [
          {
            ...turn,
            status: "completed",
            items: [
              {
                id: "file-change",
                kind: "fileChange",
                status: "completed",
                changes: [change],
              },
            ],
          },
        ],
      })
      renderApp(`${desktopLocalPath}/${localId}`)
      const user = userEvent.setup()
      const fileChange = await screen.findByRole("button", {
        name: new RegExp(title("fileChanges"), "u"),
      })
      await user.click(fileChange)
      const openDiff = { name: title("editor.viewDiff", { name }) }
      const card = fileChange.closest<HTMLElement>(
        '[data-slot="desktop-local-file-change"]'
      )
      if (!card) throw new Error("File change was not rendered")

      const reviewChange = async (button: HTMLElement) => {
        await user.click(button)
        const preview = await screen.findByRole("dialog", { name })
        const diff = within(preview).getByRole("tabpanel", {
          name: title("editor.changes"),
        })
        expect(within(diff).getByText(title(`diff.kind.${kind}`))).toBeVisible()
        expect(
          within(diff).getByText(patchLine ?? title("diff.noTextChanges"))
        ).toBeVisible()
        if (kind === "move") {
          expect(diff).toHaveTextContent("before.txt → after.txt")
          expect(diff).not.toHaveTextContent("Moved to:")
        }
        expect(native.preview).not.toHaveBeenCalled()
        await user.keyboard("{Escape}")
        await waitFor(() => expect(button).toHaveFocus())
      }

      await reviewChange(within(card).getByRole("button", openDiff))
      await user.click(
        screen.getByRole("button", { name: title("overview.title") })
      )
      const overview = within(
        screen.getByRole("region", { name: title("overview.title") })
      )
      await reviewChange(overview.getByRole("button", openDiff))
    }
  )

  async function openEditableFileFixture(secondPath?: string) {
    const path = "/fixture/workspace/example.ts"
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({
      turns: [{
        ...turn,
        status: "completed",
        items: [{
          id: "edited-file",
          kind: "fileChange",
          status: "completed",
          paths: secondPath ? [path, secondPath] : [path],
        }],
      }],
    })
    native.preview.mockResolvedValue({
      state: "text",
      name: "example.ts",
      text: "original\n",
      editable: true,
      revision: "original-revision",
    })
    renderApp(`${desktopLocalPath}/${localId}`)
    const user = userEvent.setup()
    const trigger = await screen.findByRole("button", {
      name: title("previewFile", { name: "example.ts" }),
    })
    await user.click(trigger)
    const preview = await screen.findByRole("dialog", { name: "example.ts" })
    const edit = await within(preview).findByRole("button", { name: i18n.t("common.edit") })
    return { path, user, trigger, preview, edit }
  }

  it("waits for native edit admission and keeps it through undo and a successful save", async () => {
    const admission = deferred()
    native.setArtifactEditorState.mockImplementation((state: string) =>
      state === "editing" && native.setArtifactEditorState.mock.calls.filter(([state]) => state === "editing").length === 1
        ? admission.promise
        : Promise.resolve()
    )
    native.saveArtifact.mockResolvedValue({ state: "saved", revision: "next-revision" })
    const { path, user, preview, edit } = await openEditableFileFixture()

    await user.click(edit)
    expect(native.setArtifactEditorState).toHaveBeenLastCalledWith("editing")
    expect(edit).toBeDisabled()
    const source = await within(preview).findByRole("textbox", {
      name: title("editor.source", { name: "example.ts" }),
    })
    expect(source).toHaveAttribute("aria-readonly", "true")
    await user.click(source)
    await user.paste("ignored")
    expect(source).toHaveTextContent("original")
    expect(source).not.toHaveTextContent("ignored")

    await act(() => admission.resolve(undefined))
    const editor = await within(preview).findByRole("textbox", {
      name: title("editor.content", { name: "example.ts" }),
    })
    await user.paste("draft\n")
    await waitFor(() => expect(native.setArtifactEditorState).toHaveBeenLastCalledWith("dirty"))
    await user.keyboard("{Control>}z{/Control}")
    await waitFor(() => expect(native.setArtifactEditorState).toHaveBeenLastCalledWith("editing"))
    expect(editor).not.toHaveTextContent("draft")
    expect(editor).toHaveAttribute("contenteditable", "true")

    await user.paste("saved\n")
    await user.click(within(preview).getByRole("button", { name: i18n.t("common.save") }))
    await waitFor(() => expect(native.setArtifactEditorState).toHaveBeenLastCalledWith("editing"))
    expect(native.saveArtifact).toHaveBeenCalledExactlyOnceWith(localId, path, "original-revision", "saved\noriginal\n")
    expect(editor).toHaveAttribute("contenteditable", "true")
    await user.click(within(preview).getByRole("button", { name: i18n.t("common.close") }))
    await waitFor(() => expect(native.setArtifactEditorState).toHaveBeenLastCalledWith("clean"))
  })

  it("retires a closed preview's late admission before admitting the next editor", async () => {
    const firstAdmission = deferred()
    const cleanup = deferred()
    const nextAdmission = deferred()
    native.setArtifactEditorState
      .mockReturnValueOnce(firstAdmission.promise)
      .mockReturnValueOnce(cleanup.promise)
      .mockReturnValueOnce(nextAdmission.promise)
    const { user, preview, edit } = await openEditableFileFixture("/fixture/workspace/next.ts")
    await user.click(edit)
    expect(native.setArtifactEditorState).toHaveBeenLastCalledWith("editing")
    await user.click(within(preview).getByRole("button", { name: i18n.t("common.close") }))
    await waitFor(() => expect(preview).not.toBeInTheDocument())

    await user.click(screen.getByRole("button", {
      name: title("previewFile", { name: "next.ts" }),
    }))
    const next = await screen.findByRole("dialog", { name: "next.ts" })
    await user.click(await within(next).findByRole("button", { name: i18n.t("common.edit") }))
    await act(() => firstAdmission.resolve(undefined))
    expect(native.setArtifactEditorState.mock.calls).toEqual([["editing"], ["clean"]])
    const source = await within(next).findByRole("textbox", {
      name: title("editor.source", { name: "next.ts" }),
    })
    expect(source).toHaveAttribute("aria-readonly", "true")

    await act(() => cleanup.resolve(undefined))
    expect(native.setArtifactEditorState.mock.calls).toEqual([["editing"], ["clean"], ["editing"]])
    expect(source).toHaveAttribute("aria-readonly", "true")
    await act(() => nextAdmission.resolve(undefined))
    const editor = await within(next).findByRole("textbox", {
      name: title("editor.content", { name: "next.ts" }),
    })
    expect(editor).toHaveAttribute("contenteditable", "true")
    await user.paste("next draft\n")
    await waitFor(() => expect(native.setArtifactEditorState).toHaveBeenLastCalledWith("dirty"))
    expect(editor).toHaveTextContent("next draft")
    expect(native.setArtifactEditorState.mock.calls.filter(([state]) => state === "clean")).toHaveLength(1)
  })

  it("keeps the editor read-only after native admission is refused and lets the user retry", async () => {
    native.setArtifactEditorState.mockImplementationOnce(async () => {
      throw new Error("DESKTOP_SIGN_OUT_REQUIRED")
    })
    const { user, preview, edit } = await openEditableFileFixture()
    await user.click(edit)
    expect(await within(preview).findByRole("alert")).toHaveTextContent(title("editor.editUnavailable"))
    expect(edit).toBeEnabled()
    expect(within(preview).getByRole("textbox", {
      name: title("editor.source", { name: "example.ts" }),
    })).toHaveAttribute("aria-readonly", "true")

    await user.click(edit)
    const editor = await within(preview).findByRole("textbox", {
      name: title("editor.content", { name: "example.ts" }),
    })
    expect(editor).toHaveAttribute("contenteditable", "true")
    expect(within(preview).queryByRole("alert")).toBeNull()
  })

  it("retires late edit admission when the login changes", async () => {
    const admission = deferred()
    native.setArtifactEditorState.mockImplementationOnce(() => admission.promise)
    const { user, preview, edit } = await openEditableFileFixture()
    await user.click(edit)
    expect(native.setArtifactEditorState).toHaveBeenLastCalledWith("editing")

    act(() => { beginLoginSession("sign-in") })
    await act(() => admission.resolve(undefined))
    await waitFor(() => expect(native.setArtifactEditorState).toHaveBeenLastCalledWith("clean"))
    expect(preview).not.toBeInTheDocument()
    expect(screen.queryByRole("textbox", { name: title("editor.content", { name: "example.ts" }) })).toBeNull()
  })

  it("keeps the editor draft and shows the disk diff when a save conflicts", async () => {
    const path = "/fixture/workspace/example.ts"
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({
      turns: [
        {
          ...turn,
          status: "completed",
          items: [
            {
              id: "edited-file",
              kind: "fileChange",
              status: "completed",
              paths: [path],
            },
          ],
        },
      ],
    })
    native.preview.mockResolvedValue({
      state: "text",
      name: "example.ts",
      text: "original\r\n",
      editable: true,
      revision: "original-revision",
    })
    const saving = deferred()
    native.saveArtifact.mockReturnValue(saving.promise)

    renderApp(`${desktopLocalPath}/${localId}`)
    const user = userEvent.setup()
    const trigger = await screen.findByRole("button", {
      name: title("previewFile", { name: "example.ts" }),
    })
    await user.click(trigger)
    const preview = await screen.findByRole("dialog", { name: "example.ts" })
    await user.click(
      await within(preview).findByRole("button", { name: i18n.t("common.edit") })
    )
    const editor = await within(preview).findByRole("textbox", {
      name: title("editor.content", { name: "example.ts" }),
    })
    await user.paste("draft\n")
    expect(editor).toHaveTextContent("draft")
    const save = within(preview).getByRole("button", {
      name: i18n.t("common.save"),
    })
    await user.dblClick(save)
    expect(native.setArtifactEditorState).toHaveBeenCalledWith("saving")
    expect(native.saveArtifact).toHaveBeenCalledExactlyOnceWith(
      localId,
      path,
      "original-revision",
      "draft\r\noriginal\r\n"
    )
    await act(() => saving.resolve({ state: "conflict" }))
    expect(within(preview).getByRole("alert")).toHaveTextContent(
      title("editor.save.conflict")
    )
    expect(save).toBeDisabled()

    native.preview.mockResolvedValue({
      state: "text",
      name: "example.ts",
      text: "external\r\n",
      editable: true,
      revision: "external-revision",
    })
    await user.click(
      within(preview).getByRole("button", { name: title("editor.compareDisk") })
    )
    const changes = within(preview).getByRole("tabpanel", {
      name: title("editor.changes"),
    })
    expect(await within(changes).findByText("-external")).toBeVisible()
    expect(within(changes).getByText("+draft")).toBeVisible()
    await user.click(
      within(preview).getByRole("tab", { name: title("editor.file") })
    )
    expect(editor).toHaveTextContent("draft")
    const reload = within(preview).getByRole("button", {
      name: title("editor.reload"),
    })
    await user.click(reload)
    let discard = await screen.findByRole("alertdialog")
    await user.click(
      within(discard).getByRole("button", { name: i18n.t("settings.stayOnPage") })
    )
    expect(editor).toHaveTextContent("draft")
    await user.click(reload)
    discard = await screen.findByRole("alertdialog")
    await user.click(
      within(discard).getByRole("button", { name: i18n.t("settings.discardChanges") })
    )
    expect(await within(preview).findByText("external")).toBeVisible()
    expect(native.saveArtifact).toHaveBeenCalledTimes(1)
  })

  it("blocks navigation while saving and permits a fresh navigation after the save", async () => {
    native.status.mockResolvedValue(ready)
    native.recheck.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    native.browseFiles.mockResolvedValue({
      entries: [{ path: "source.txt", kind: "file" }],
      truncated: false,
    })
    native.preview.mockResolvedValue({
      state: "text", name: "source.txt", text: "original", editable: true,
      revision: "original-revision",
    })
    const saving = deferred()
    native.saveArtifact.mockReturnValue(saving.promise)
    const view = renderApp(`${desktopLocalPath}/${localId}`, {
      previousPath: desktopLocalPath,
    })

    const user = userEvent.setup()
    await user.click(await screen.findByRole("button", { name: title("files.title") }))
    await user.click(await screen.findByRole("option", { name: "source.txt" }))
    let preview = within(await screen.findByRole("dialog", { name: "source.txt" }))
    await user.click(await preview.findByRole("button", { name: i18n.t("common.edit") }))
    await preview.findByRole("textbox", { name: title("editor.content", { name: "source.txt" }) })
    await user.paste("draft")
    await user.click(preview.getByRole("button", { name: i18n.t("common.save") }))
    await waitFor(() => expect(native.saveArtifact).toHaveBeenCalledTimes(1))
    await view.back()

    const confirmation = within(await screen.findByRole("alertdialog"))
    expect(confirmation.getByText(title("editor.savingBeforeLeaving"))).toBeVisible()
    expect(confirmation.getByRole("button", { name: i18n.t("settings.discardChanges") })).toBeDisabled()
    expect(screen.getByTestId("location").textContent).toBe(`${desktopLocalPath}/${localId}`)
    await act(() => saving.resolve({ state: "saved", revision: "saved-revision" }))
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
    preview = within(await screen.findByRole("dialog", { name: "source.txt" }))
    expect(preview.getByText(title("editor.save.saved"))).toBeVisible()
    expect(screen.getByTestId("location").textContent).toBe(`${desktopLocalPath}/${localId}`)

    await view.back()
    expect(screen.getByTestId("location").textContent).toBe(desktopLocalPath)
  })

  it("does not put a late file save or unsaved draft into a different login", async () => {
    native.status.mockResolvedValue(ready)
    native.recheck.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    native.browseFiles.mockResolvedValue({
      entries: [{ path: "source.txt", kind: "file" }],
      truncated: false,
    })
    native.preview.mockResolvedValue({
      state: "text", name: "source.txt", text: "original", editable: true,
      revision: "original-revision",
    })
    const saving = deferred()
    native.saveArtifact.mockReturnValue(saving.promise)
    const view = renderApp(`${desktopLocalPath}/${localId}`)
    const user = userEvent.setup()
    const openFile = async () => {
      await user.click(await screen.findByRole("button", { name: title("files.title") }))
      await user.click(await screen.findByRole("option", { name: "source.txt" }))
      return within(await screen.findByRole("dialog", { name: "source.txt" }))
    }
    const preview = await openFile()
    await user.click(await preview.findByRole("button", { name: i18n.t("common.edit") }))
    await preview.findByRole("textbox", { name: title("editor.content", { name: "source.txt" }) })
    await user.paste("previous account")
    await user.click(preview.getByRole("button", { name: i18n.t("common.save") }))
    await waitFor(() => expect(native.saveArtifact).toHaveBeenCalledTimes(1))

    native.preview.mockResolvedValue({
      state: "text", name: "source.txt", text: "new account file",
    })
    act(() => {
      beginLoginSession("sign-in")
      view.switchAccount()
    })
    await act(() => saving.resolve({ state: "saved", revision: "old-account-revision" }))
    expect(screen.queryByRole("dialog", { name: "source.txt" })).toBeNull()
    const reopened = await openFile()
    expect(await reopened.findByText("new account file")).toBeVisible()
    expect(reopened.queryByText(/previous account/u)).toBeNull()
    expect(reopened.queryByRole("status")).toBeNull()
  })

  it("keeps the reload view when a disk comparison returns after discarding the draft", async () => {
    const path = "/fixture/workspace/example.ts"
    native.status.mockResolvedValue(ready)
    native.recheck.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({
      turns: [{
        ...turn,
        status: "completed",
        items: [{ id: "edited-file", kind: "fileChange", status: "completed", paths: [path] }],
      }],
    })
    const textFile = (text: string) => ({
      state: "text",
      name: "example.ts",
      text,
      editable: true,
      revision: `${text}-revision`,
    })
    native.preview.mockResolvedValue(textFile("original"))
    native.saveArtifact.mockResolvedValue({ state: "conflict" })
    renderApp(`${desktopLocalPath}/${localId}`)
    const user = userEvent.setup()
    await user.click(await screen.findByRole("button", {
      name: title("previewFile", { name: "example.ts" }),
    }))
    const preview = within(await screen.findByRole("dialog", { name: "example.ts" }))
    await user.click(await preview.findByRole("button", { name: i18n.t("common.edit") }))
    await preview.findByRole("textbox", { name: title("editor.content", { name: "example.ts" }) })
    await user.paste("draft")
    await user.click(preview.getByRole("button", { name: i18n.t("common.save") }))
    await preview.findByRole("alert")

    const comparison = deferred()
    const reload = deferred()
    native.preview
      .mockReturnValueOnce(comparison.promise)
      .mockReturnValueOnce(reload.promise)
    await user.click(preview.getByRole("button", { name: title("editor.compareDisk") }))
    await user.click(preview.getByRole("button", { name: title("editor.reload") }))
    const confirmation = within(await screen.findByRole("alertdialog"))
    await user.click(confirmation.getByRole("button", { name: i18n.t("settings.discardChanges") }))
    await act(() => {
      comparison.resolve(textFile("old disk snapshot"))
      reload.resolve(textFile("reloaded contents"))
    })

    const file = preview.getByRole("tabpanel", { name: title("editor.file") })
    expect(await within(file).findByText("reloaded contents")).toBeVisible()
    expect(preview.queryByRole("tabpanel", { name: title("editor.changes") })).toBeNull()
    expect(native.preview).toHaveBeenCalledTimes(3)
  })

  it("finds text and jumps to a line in the file preview, then inserts the relative path without sending", async () => {
    const path = "/fixture/workspace/src/example.ts"
    native.status.mockResolvedValue(ready)
    native.recheck.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({
      turns: [{
        ...turn,
        status: "completed",
        items: [{ id: "source-file", kind: "fileChange", status: "completed", paths: [path] }],
      }],
    })
    native.preview.mockResolvedValue({
      state: "text",
      name: "example.ts",
      relativePath: "src/example.ts",
      text: "const first = 1\nconst second = 2\nconst last = second\n",
      editable: true,
      revision: "fixture-revision",
    })
    renderApp(`${desktopLocalPath}/${localId}`)
    const user = userEvent.setup()
    const composer = await screen.findByRole("textbox", {
      name: i18n.t("conversation.messageInput"),
    })
    await user.type(composer, "Explain")
    await user.click(await screen.findByRole("button", {
      name: title("previewFile", { name: "src/example.ts" }),
    }))
    const preview = await screen.findByRole("dialog", { name: "src/example.ts" })
    const editor = await within(preview).findByRole("textbox", {
      name: title("editor.source", { name: "src/example.ts" }),
    })
    expect(editor).toHaveAttribute("aria-readonly", "true")
    await user.click(within(preview).getByRole("button", { name: title("editor.find") }))
    const search = within(preview).getByRole("textbox", { name: title("editor.find") })
    expect(search).toHaveFocus()
    expect(within(preview).queryByRole("textbox", { name: title("editor.search.replaceText") })).toBeNull()
    await user.type(search, "second")
    expect(editor.querySelector(".cm-searchMatch")).toHaveTextContent("second")
    await user.keyboard("{Escape}")
    expect(preview).toBeVisible()
    expect(search).not.toBeInTheDocument()
    expect(editor).toHaveFocus()
    await user.keyboard("{Control>}f{/Control}")
    expect(within(preview).getByRole("textbox", { name: title("editor.find") })).toHaveFocus()
    await user.keyboard("{Escape}")
    await user.click(within(preview).getByRole("button", { name: title("editor.goToLine") }))
    const line = within(preview).getByRole("textbox", { name: title("editor.goToLine") })
    expect(line).toHaveFocus()
    await user.clear(line)
    await user.type(line, "3{Enter}")
    await waitFor(() => expect(line).not.toBeInTheDocument())
    expect(editor).toHaveFocus()
    expect(native.saveArtifact).not.toHaveBeenCalled()
    await user.keyboard("{Control>}{Alt>}g{/Alt}{/Control}")
    expect(within(preview).getByRole("textbox", { name: title("editor.goToLine") })).toHaveFocus()

    await user.click(within(preview).getByRole("button", { name: title("editor.insertPath") }))
    await waitFor(() => expect(preview).not.toBeInTheDocument())
    expect(composer).toHaveValue('Explain "src/example.ts" ')
    await waitFor(() => expect(composer).toHaveFocus())
    expect(native.continue).not.toHaveBeenCalled()
  })

  it("recovers the unsaved file in the same login after Codex restarts, then clears it on discard", async () => {
    const path = "/fixture/workspace/example.ts"
    native.status.mockResolvedValue(ready)
    native.recheck.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({
      turns: [{
        ...turn,
        status: "completed",
        items: [{ id: "edited-file", kind: "fileChange", status: "completed", paths: [path] }],
      }],
    })
    native.preview.mockResolvedValue({
      state: "text",
      name: "example.ts",
      text: "original\n",
      editable: true,
      revision: "original-revision",
    })
    renderApp(`${desktopLocalPath}/${localId}`)
    const user = userEvent.setup()
    await user.click(await screen.findByRole("button", {
      name: title("previewFile", { name: "example.ts" }),
    }))
    await user.click(await screen.findByRole("button", { name: i18n.t("common.edit") }))
    const editorName = title("editor.content", { name: "example.ts" })
    await screen.findByRole("textbox", { name: editorName })
    await user.paste("local draft\n")
    await waitFor(() =>
      expect(native.setArtifactEditorState).toHaveBeenLastCalledWith("dirty")
    )

    broadcast({ kind: "runtimeClosed" })
    await waitFor(() => expect(screen.queryByRole("textbox", { name: editorName })).toBeNull())
    expect(native.setArtifactEditorState).toHaveBeenLastCalledWith("dirty")
    const newTask = screen.getByRole("link", {
      name: title("newLocalTask"),
    })
    await user.click(newTask)
    const offlineConfirmation = await screen.findByRole("alertdialog")
    expect(offlineConfirmation).toHaveTextContent("example.ts")
    await user.click(
      within(offlineConfirmation).getByRole("button", {
        name: i18n.t("settings.stayOnPage"),
      })
    )
    expect(newTask).not.toHaveAttribute("aria-current", "page")

    const recoveryAdmission = deferred()
    native.setArtifactEditorState.mockReturnValueOnce(recoveryAdmission.promise)
    broadcastStatus({ ...ready, runtimeId: "local-runtime-2" })
    const restored = await screen.findByRole("textbox", { name: editorName })
    expect(restored).toHaveTextContent("local draft")
    expect(restored).toHaveAttribute("aria-readonly", "true")
    await user.click(restored)
    await user.paste("unadmitted change")
    expect(restored).not.toHaveTextContent("unadmitted change")
    await act(() => recoveryAdmission.resolve(undefined))
    await waitFor(() => expect(restored).toHaveAttribute("contenteditable", "true"))
    await user.paste("resumed edit\n")
    expect(restored).toHaveTextContent("resumed edit")
    expect(native.saveArtifact).not.toHaveBeenCalled()

    const preview = screen.getByRole("dialog", { name: "example.ts" })
    await user.click(within(preview).getByRole("button", { name: i18n.t("common.close") }))
    const confirmation = await screen.findByRole("alertdialog")
    await user.click(within(confirmation).getByRole("button", {
      name: i18n.t("settings.discardChanges"),
    }))
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "example.ts" })).toBeNull())
    await waitFor(() =>
      expect(native.setArtifactEditorState).toHaveBeenLastCalledWith("clean")
    )

    broadcast({ kind: "runtimeClosed" }, owner, "local-runtime-2")
    broadcastStatus({ ...ready, runtimeId: "local-runtime-3" })
    await screen.findByRole("button", { name: title("previewFile", { name: "example.ts" }) })
    expect(screen.queryByRole("textbox", { name: editorName })).toBeNull()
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
      state: "text",
      name: "result.txt",
      text: "Recovered file",
    })
    await userEvent.click(
      within(preview).getByRole("button", { name: i18n.t("common.retry") })
    )
    expect(await within(preview).findByText("Recovered file")).toBeVisible()
    const reveal = within(preview).getByRole("button", {
      name: title("showInFolder"),
    })
    await userEvent.click(reveal)
    expect(reveal).toHaveFocus()
    expect(native.reveal).toHaveBeenCalledExactlyOnceWith(localId, path)
    await userEvent.keyboard("{Escape}")
    expect(trigger).toHaveFocus()
    expect(composer).toHaveValue("Continue while preview is open")
    await userEvent.click(
      screen.getByRole("button", { name: title("showInFolder") })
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

  it("offers a folder action without Retry for unsupported local previews", async () => {
    const path = "/fixture/workspace/archive.zip"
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
              id: "archive",
              kind: "fileChange",
              status: "completed",
              paths: [path],
            },
          ],
        },
      ],
    })
    native.preview.mockResolvedValue({
      state: "unsupported",
      name: "archive.zip",
    })
    native.reveal.mockResolvedValue(undefined)
    renderApp(`${desktopLocalPath}/${localId}`)

    await userEvent.click(
      await screen.findByRole("button", {
        name: title("previewFile", { name: "archive.zip" }),
      })
    )
    const preview = await screen.findByRole("dialog", { name: "archive.zip" })
    expect(
      await within(preview).findByText(title("localPreviewUnsupported"))
    ).toBeVisible()
    expect(
      within(preview).queryByRole("button", { name: i18n.t("common.retry") })
    ).toBeNull()
    const revealActions = within(preview).getAllByRole("button", {
      name: title("showInFolder"),
    })
    await userEvent.click(revealActions.at(-1)!)
    expect(native.reveal).toHaveBeenCalledExactlyOnceWith(localId, path)
  })

  it.each(["preview", "diff with an unsaved edit"] as const)(
    "keeps the content and focus when resizing the local %s in either direction",
    async (mode) => {
    const reviewingDiff = mode !== "preview"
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
              ...(reviewingDiff
                ? {
                    changes: [
                      {
                        path,
                        kind: "update",
                        diff: "@@ -1 +1 @@\n-before\n+Local result",
                      },
                    ],
                  }
                : { paths: [path] }),
            },
          ],
        },
      ],
    })
    native.preview.mockResolvedValue({
      state: "text",
      name: "result.txt",
      text: "Local result",
      editable: true,
      revision: "resize-fixture-revision",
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
      const user = userEvent.setup()
      let findArtifactButton = screen.findByRole
      if (reviewingDiff) {
        const fileChange = await screen.findByRole("button", {
          name: new RegExp(title("fileChanges"), "u"),
        })
        await user.click(fileChange)
        const card = fileChange.closest<HTMLElement>(
          '[data-slot="desktop-local-file-change"]'
        )
        if (!card) throw new Error("File change was not rendered")
        findArtifactButton = within(card).findByRole
      }
      const trigger = await findArtifactButton("button", {
        name: title(reviewingDiff ? "editor.viewDiff" : "previewFile", {
          name: "result.txt",
        }),
      })
      await user.click(trigger)
      const focused = await screen.findByRole("dialog", { name: "result.txt" })
      const fileTab = { name: title("editor.file") }
      const diffTab = { name: title("editor.changes") }
      const editorLabel = { name: title("editor.content", { name: "result.txt" }) }
      const closeLabel = { name: i18n.t("common.close") }
      const expectContentAndFocus = async (pane: HTMLElement) => {
        const control = reviewingDiff
          ? within(pane).getByRole("tab", diffTab)
          : within(pane).getByRole("button", closeLabel)
        await waitFor(() => expect(control).toHaveFocus())
        if (reviewingDiff) expect(control).toHaveAttribute("aria-selected", "true")
        expect(
          await within(pane).findByText(reviewingDiff ? "+Local result" : "Local result")
        ).toBeVisible()
      }
      if (reviewingDiff) {
        expect(await within(focused).findByText("+Local result")).toBeVisible()
        await user.click(within(focused).getByRole("tab", fileTab))
        await user.click(
          await within(focused).findByRole("button", { name: i18n.t("common.edit") })
        )
        const editor = await within(focused).findByRole("textbox", editorLabel)
        await waitFor(() => expect(editor).toHaveFocus())
        await user.paste("Unsent edit ")
        expect(editor).toHaveTextContent("Unsent edit Local result")
        await user.click(within(focused).getByRole("tab", diffTab))
      }
      if (!resize) throw new Error("No observer for the preview viewport")
      const resizePreview = resize
      await expectContentAndFocus(focused)

      act(() => resizePreview(1000))
      const docked = await screen.findByRole("complementary", {
        name: "result.txt",
      })
      expect(screen.queryByRole("dialog")).toBeNull()
      await expectContentAndFocus(docked)

      act(() => resizePreview(750))
      const dialog = await screen.findByRole("dialog", { name: "result.txt" })
      await expectContentAndFocus(dialog)
      expect(native.preview).toHaveBeenCalledExactlyOnceWith(localId, path)
      expect(native.reveal).not.toHaveBeenCalled()
      if (reviewingDiff) {
        await user.click(within(dialog).getByRole("tab", fileTab))
        expect(await within(dialog).findByRole("textbox", editorLabel)).toHaveTextContent(
          "Unsent edit Local result"
        )
        await user.click(within(dialog).getByRole("button", closeLabel))
        const confirmation = await screen.findByRole("alertdialog")
        await user.click(
          within(confirmation).getByRole("button", {
            name: i18n.t("settings.discardChanges"),
          })
        )
      } else {
        await user.keyboard("{Escape}")
      }
      await waitFor(() => expect(trigger).toHaveFocus())
    } finally {
      window.ResizeObserver = OriginalObserver
    }
    }
  )

  it.each(["granted", "denied", "expired", "sign-out"] as const)(
    "applies a native read-only grant on offline startup (%s)",
    async (outcome) => {
      setAccessToken(null)
      await configureChangeableServer()
      const client = new QueryClient()
      const reconnect = deferred()
      const savedArtifact = "/fixture/workspace/result.txt"
      onlineManager.setOnline(false)
      const offlineGrant = deferred()
      native.restoreLocal.mockReturnValue(offlineGrant.promise)
      native.clearSession.mockImplementation(async () => {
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
        state: "text",
        name: "result.txt",
        text: "Offline artifact",
      })
      native.request.mockImplementation(async (input: RequestInfo) => {
        const path = new URL(String(input), "https://fixture.example").pathname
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
      const router = createMemoryRouter(
        [
          {
            path: "*",
            element: (
              <>
                <Location />
                <App />
              </>
            ),
          },
        ],
        { initialEntries: [`${desktopLocalPath}/${localId}`] }
      )
      const view = render(
        <QueryClientProvider client={client}>
          <BootstrapProvider>
            <AuthProvider>
              <RouterProvider router={router} />
            </AuthProvider>
          </BootstrapProvider>
        </QueryClientProvider>
      )
      try {
        expect(
          await screen.findByRole("button", { name: "Change server address" })
        ).toBeEnabled()
        expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled()
        await act(async () =>
          offlineGrant.resolve(
            outcome === "denied"
              ? null
              : {
                  ownerId: owner,
                  expiresAt: dayjs()
                    .add(outcome === "expired" ? -1 : 1, "minute")
                    .toISOString(),
                }
          )
        )
        if (granted) {
          expect(await screen.findByText(recordedMessage)).toBeVisible()
          expect(screen.getByText(title("offlineHistory"))).toBeVisible()
          expect(
            screen.queryByRole("button", { name: "Change server address" })
          ).toBeNull()
          expect(
            screen.queryByRole("textbox", {
              name: i18n.t("conversation.messageInput"),
            })
          ).toBeNull()
          expect(
            screen.queryByRole("link", { name: title("cloud") })
          ).toBeNull()
          expect(
            screen.queryByRole("button", { name: i18n.t("common.settings") })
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
          expect(
            screen.queryByRole("button", { name: i18n.t("common.edit") })
          ).toBeNull()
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
            "If the server address has changed, update it here."
          )
          expect(screen.getByText("https://fixture.example")).toBeVisible()
          expect(screen.queryByRole("link")).toBeNull()
          await userEvent.click(
            screen.getByRole("button", { name: "Change server address" })
          )
          expect(native.changeServer).toHaveBeenCalledExactlyOnceWith()
          expect(native.clearSession).not.toHaveBeenCalled()
          expect(screen.getByText("https://fixture.example")).toBeVisible()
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
          expect(native.clearSession).toHaveBeenCalledExactlyOnceWith()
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
    [desktopSettingsPath, "h1", () => title("settings.title")],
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
      expect(screen.getByTestId("location").textContent).toBe(
        path === desktopSettingsPath ? desktopLocalPath : path
      )
      expect(native.navigate).toBeTypeOf("function")

      act(() => native.navigate?.("/conversations/new"))

      expect(
        await screen.findByRole("button", { name: title("chooseWorkspace") })
      ).toBeVisible()
      expect(screen.getByTestId("location").textContent).toBe(desktopLocalPath)
      expect(native.start).not.toHaveBeenCalled()
    }
  )

  it("opens settings over the local task, searches sections, and restores focus and draft", async () => {
    const taskPath = `${desktopLocalPath}/${localId}`
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    native.approvals.mockResolvedValue([])
    renderApp(taskPath)
    const user = userEvent.setup()
    const input = await screen.findByRole("textbox", {
      name: i18n.t("conversation.messageInput"),
    })
    const transcript = document.querySelector(
      '[data-slot="desktop-local-transcript"]'
    )
    expect(transcript).not.toBeNull()
    await user.type(input, "Keep this draft")

    act(() => native.navigate?.(desktopSettingsPath))

    const settings = await screen.findByRole("dialog", {
      name: title("settings.title"),
    })
    expect(screen.getByTestId("location").textContent).toBe(taskPath)
    const search = within(settings).getByRole("combobox", {
      name: i18n.t("settings.search"),
    })
    await waitFor(() => expect(search).toHaveFocus())
    fireEvent.keyDown(search, { ctrlKey: true, key: "n" })
    expect(screen.getByTestId("location").textContent).toBe(taskPath)
    await user.type(search, "reasoning effort")
    expect(
      within(settings).getByRole("heading", {
        name: title("settings.connection"),
      })
    ).toBeVisible()
    expect(
      await screen.findByRole("option", {
        name: /reasoning effort/i,
      })
    ).toBeVisible()
    await user.keyboard("{ArrowDown}{Enter}")
    expect(
      await within(settings).findByRole("heading", {
        name: title("settings.models"),
      })
    ).toBeVisible()
    await waitFor(() =>
      expect(
        within(settings).getByRole("heading", {
          name: title("settings.models"),
        })
      ).toHaveFocus()
    )
    fireEvent.keyDown(document.activeElement ?? window, {
      key: "k",
      ctrlKey: true,
    })
    expect(search).toHaveFocus()
    await user.clear(search)
    await user.type(search, "no-match-for-desktop")
    expect(await screen.findByText(i18n.t("settings.noResults"))).toBeVisible()
    await user.keyboard("{Escape}")
    expect(settings).toBeVisible()
    expect(search).toHaveFocus()
    expect(search).toHaveValue("")
    await user.type(search, "account")
    expect(
      await screen.findByRole("option", { name: /^account/i })
    ).toBeVisible()
    await user.tab()
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
    expect(search).not.toHaveFocus()
    await user.type(search, "account")
    await user.click(
      within(settings).getByRole("heading", { name: title("settings.models") })
    )
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
    expect(
      within(settings).getByRole("heading", { name: title("settings.models") })
    ).toBeVisible()

    act(() => native.navigate?.(desktopUpdateSettingsHref))
    expect(
      await within(settings).findByRole("heading", {
        name: i18n.t("desktopUpdate.title"),
      })
    ).toBeVisible()
    expect(screen.getByTestId("location").textContent).toBe(taskPath)
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(screen.getByTestId("location").textContent).toBe(taskPath)
    expect(
      document.querySelector('[data-slot="desktop-local-transcript"]')
    ).toBe(transcript)
    expect(input).toHaveValue("Keep this draft")
    await waitFor(() => expect(input).toHaveFocus())
    expect(native.listen).toHaveBeenCalledTimes(1)
  })

  it.each(["accepted", "reconciled"] as const)(
    "keeps settings open while a %s local task is promoted and Back returns to the composer",
    async (receipt) => {
      native.recheck.mockResolvedValue(ready)
      native.status.mockResolvedValue(ready)
      native.threads.mockResolvedValue({ threads: [] })
      native.thread.mockResolvedValue(localThread)
      native.history.mockResolvedValue({ turns: [] })
      native.approvals.mockResolvedValue([])
      native.workspace.mockResolvedValue({ id: "folder-grant", name: "Folder" })
      const result = deferred()
      native.start.mockImplementation(
        async (
          _workspace: string,
          _model: string,
          _effort: string,
          _prompt: string,
          clientUserMessageId: string
        ) =>
          receipt === "accepted"
            ? await result.promise
            : { state: "uncertain", threadId: localId, clientUserMessageId }
      )
      native.reconcile.mockReturnValue(result.promise)
      const view = renderApp(desktopLocalPath)
      const input = await screen.findByRole("textbox", {
        name: i18n.t("conversation.messageInput"),
      })
      await userEvent.click(
        screen.getByRole("button", { name: title("chooseWorkspace") })
      )
      await userEvent.type(input, "Open this task after Settings")
      await userEvent.click(
        screen.getByRole("button", { name: i18n.t("conversation.send") })
      )
      await waitFor(() => expect(native.start).toHaveBeenCalledTimes(1))
      if (receipt === "reconciled") {
        await waitFor(() => expect(native.reconcile).toHaveBeenCalledTimes(1))
      }
      const settings = await openWorkbenchSettings()
      const messageId = native.start.mock.calls[0][4]
      await act(async () =>
        result.resolve(
          receipt === "accepted"
            ? acceptedSubmission(localId, messageId, turn, localThread)
            : {
                state: "accepted",
                threadId: localId,
                turnId: turn.id,
                clientUserMessageId: messageId,
              }
        )
      )
      expect(settings).toBeVisible()
      await userEvent.click(
        within(settings).getByRole("button", { name: i18n.t("common.close") })
      )
      expect(
        await screen.findByRole("heading", { name: localThread.title })
      ).toBeVisible()
      await view.back()
      expect(screen.getByTestId("location").textContent).toBe(desktopLocalPath)
      expect(
        screen.queryByRole("dialog", { name: title("settings.title") })
      ).not.toBeInTheDocument()
      expect(native.start).toHaveBeenCalledTimes(1)
    }
  )

  it("restores focus to the settings trigger and applies a theme on this device", async () => {
    renderApp(desktopLocalPath)
    const user = userEvent.setup()
    const trigger = await screen.findByRole("button", {
      name: i18n.t("common.settings"),
    })
    await user.click(trigger)
    const settings = await screen.findByRole("dialog", {
      name: title("settings.title"),
    })
    await user.click(
      within(settings).getByRole("button", {
        name: i18n.t("settings.appearance"),
      })
    )
    await user.click(
      within(settings).getByRole("combobox", { name: i18n.t("settings.theme") })
    )
    await user.click(
      await screen.findByRole("option", { name: i18n.t("settings.themeDark") })
    )
    expect(document.documentElement.dataset.theme).toBe("dark")
    expect(localStorage.getItem("linksense.theme")).toBe("dark")
    await user.click(
      within(settings).getByRole("button", { name: i18n.t("common.close") })
    )
    await waitFor(() => expect(trigger).toHaveFocus())
    localStorage.removeItem("linksense.theme")
  })

  it("finds the send shortcut, applies it to both task scopes, persists it and restores the defaults", async () => {
    await import("./cloud-task")
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [] })
    native.workspace.mockResolvedValue({ id: "folder-grant", name: "Folder" })
    const submission = deferred()
    native.start.mockReturnValue(submission.promise)
    const view = renderApp(desktopLocalPath, { cloudAvailable: true })
    const user = userEvent.setup()
    const settings = await openWorkbenchSettings()
    const shortcutLabel = title("settings.sendShortcut")
    const search = within(settings).getByRole("combobox", {
      name: i18n.t("settings.search"),
    })
    await user.type(search, shortcutLabel)
    await user.click(
      await screen.findByRole("option", {
        name: new RegExp(shortcutLabel, "iu"),
      })
    )
    const optionControl = await within(settings).findByRole("combobox", {
      name: shortcutLabel,
    })
    await waitFor(() => expect(optionControl).toHaveFocus())
    expect(optionControl).toHaveTextContent(
      title("settings.sendShortcutDefault")
    )
    expect(optionControl).toHaveAccessibleDescription(
      i18n.t("desktopWorkbench.settings.sendShortcutDefaultDescription", {
        key: "⌘",
      })
    )
    await user.click(optionControl)
    await user.click(
      await screen.findByRole("option", {
        name: title("settings.sendOnEnter"),
      })
    )
    expect(optionControl).toHaveAccessibleDescription(
      title("settings.sendNewlineWithShift")
    )
    await user.click(
      within(settings).getByRole("button", { name: i18n.t("common.close") })
    )

    const send = () =>
      screen.findByRole("button", { name: i18n.t("conversation.send") })
    expect(await send()).toHaveAttribute("aria-keyshortcuts", "Enter")
    await user.click(screen.getByRole("link", { name: title("cloud") }))
    await user.type(
      await screen.findByRole("textbox", {
        name: i18n.t("conversation.messageInput"),
      }),
      "Cloud draft"
    )
    expect(await send()).toHaveAttribute("aria-keyshortcuts", "Enter")
    view.unmount()

    const relaunched = renderApp(desktopLocalPath)
    const input = await screen.findByRole("textbox", {
      name: i18n.t("conversation.messageInput"),
    })
    await user.click(
      screen.getByRole("button", { name: title("chooseWorkspace") })
    )
    await screen.findByRole("button", { name: "Folder" })
    await user.type(input, "测试{Shift>}{Enter}{/Shift}第二行")
    expect(input).toHaveValue("测试\n第二行")
    fireEvent.keyDown(input, { key: "Enter", isComposing: true })
    fireEvent.keyDown(input, { key: "Enter", isComposing: false, keyCode: 229 })
    fireEvent.keyDown(input, { key: "Enter", repeat: true })
    expect(native.start).not.toHaveBeenCalled()
    await user.keyboard("{Enter}")
    expect(native.start).toHaveBeenCalledExactlyOnceWith(
      "folder-grant",
      "fixture-model",
      "low",
      "测试\n第二行",
      expect.any(String),
      [],
      "on-request"
    )
    const messageId = native.start.mock.calls[0][4]
    await act(async () =>
      submission.resolve(
        acceptedSubmission(localId, messageId, turn, localThread)
      )
    )
    relaunched.unmount()

    renderApp(desktopLocalPath, { cloudAvailable: true })
    const reopened = await openWorkbenchSettings()
    await user.click(
      within(reopened).getByRole("button", { name: i18n.t("settings.general") })
    )
    const reopenedShortcut = within(reopened).getByRole("combobox", {
      name: shortcutLabel,
    })
    expect(reopenedShortcut).toHaveTextContent(title("settings.sendOnEnter"))
    await user.click(reopenedShortcut)
    await user.click(
      await screen.findByRole("option", {
        name: title("settings.sendShortcutDefault"),
      })
    )
    await user.click(
      within(reopened).getByRole("button", { name: i18n.t("common.close") })
    )
    expect(await send()).toHaveAttribute(
      "aria-keyshortcuts",
      "Meta+Enter Control+Enter"
    )
    await user.click(screen.getByRole("link", { name: title("cloud") }))
    expect(await send()).toHaveAttribute("aria-keyshortcuts", "Enter")
  })

  it("localizes send choices and newline instructions in all six languages", () => {
    for (const key of [
      "sendShortcut",
      "sendShortcutDefault",
      "sendOnEnter",
      "sendOnModifierEnter",
      "sendShortcutDefaultDescription",
      "sendNewlineWithShift",
      "sendNewlineWithEnter",
    ] as const) {
      const translationKey = `desktopWorkbench.settings.${key}`
      const translations = supportedLocales.map((lng) => {
        expect(i18n.getResource(lng, "translation", translationKey)).toEqual(
          expect.any(String)
        )
        const text = i18n.t(translationKey, { lng, key: "Ctrl" })
        if (
          key === "sendOnModifierEnter" ||
          key === "sendShortcutDefaultDescription"
        )
          expect(text).toContain("Ctrl")
        return text
      })
      expect(new Set(translations).size).toBe(supportedLocales.length)
      expect(i18n.t(translationKey, { lng: "xx", key: "Ctrl" })).toBe(
        translations[supportedLocales.indexOf("zh-CN")]
      )
    }
  })

  it("localizes file-editing states and interpolates the filename", () => {
    for (const key of [
      "views",
      "content",
      "source",
      "markdownPreview",
      "markdownSource",
      "find",
      "goToLine",
      "insertPath",
      "search.next",
      "search.previous",
      "search.all",
      "search.matchCase",
      "search.regexp",
      "search.wholeWord",
      "search.replaceText",
      "search.replace",
      "search.replaceAll",
      "search.currentMatch",
      "search.onLine",
      "search.replacedOnLine",
      "search.replacedMatches",
      "search.go",
      "discard",
      "signOutDiscard",
      "savingBeforeLeaving",
      "editUnavailable",
      "savedDiff",
      "diskDiff",
      "save.conflict",
      "save.busy",
      "save.unavailable",
    ]) {
      const resourceKey = `desktopWorkbench.editor.${key}`
      const messages = supportedLocales.map((lng) => {
        expect(i18n.getResource(lng, "translation", resourceKey)).toEqual(
          expect.any(String)
        )
        const message = i18n.t(resourceKey, { lng, name: "draft.txt" })
        if (key === "content" || key === "discard" || key === "source")
          expect(message).toContain("draft.txt")
        if (key === "search.replacedOnLine" || key === "search.replacedMatches")
          expect(message.match(/\$/gu)).toHaveLength(1)
        return message
      })
      expect(i18n.t(resourceKey, { lng: "xx", name: "draft.txt" })).toBe(
        messages[supportedLocales.indexOf("zh-CN")]
      )
    }
  })

  it("localizes file moves and absent text diffs in all six languages", () => {
    for (const key of [
      "desktopWorkbench.diff.kind.move",
      "desktopWorkbench.diff.noTextChanges",
    ]) {
      for (const lng of supportedLocales) {
        expect(i18n.getResource(lng, "translation", key)).toEqual(
          expect.any(String)
        )
      }
      expect(i18n.t(key, { lng: "xx" })).toBe(i18n.t(key, { lng: "zh-CN" }))
    }
  })

  it("localizes task file navigation and its substitutions in all six languages", () => {
    for (const key of Object.keys(desktopWorkbenchMessages["zh-CN"].files)) {
      const resource = `desktopWorkbench.files.${key}`
      for (const lng of supportedLocales) {
        expect(i18n.getResource(lng, "translation", resource)).toEqual(expect.any(String))
        const message = i18n.t(resource, { lng, folder: "project", name: "src", path: "src/a.txt", line: 23, text: "match" })
        if (key === "description") expect(message).toContain("project")
        if (key === "directory") expect(message).toContain("src")
        if (key === "match") {
          expect(message).toContain("src/a.txt")
          expect(message).toContain("23")
          expect(message).toContain("match")
        }
      }
      expect(i18n.t(resource, { lng: "xx" })).toBe(i18n.t(resource, { lng: "zh-CN" }))
    }
  })

  it.each(["web", "older macOS host"])(
    "uses the existing conversation routes on %s",
    async (host) => {
      if (host === "web") native.present = false
      else {
        native.hostInfo.mockResolvedValue({
          bridgeVersion: 1,
          serverUrl: "https://fixture.example",
          platform: "darwin",
          version: "1.0.0",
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

  it("uses the local workbench on Windows", async () => {
    native.hostInfo.mockResolvedValue({
      bridgeVersion: 1,
      serverUrl: "https://fixture.example",
      platform: "windows",
      version: "1.0.0",
      desktopWorkbench: true,
    })
    await initializeDesktopHost()
    renderApp("/")
    expect(await screen.findByText(title("codexTitle.missing"))).toBeVisible()
    expect(screen.getByTestId("location")).toHaveTextContent(desktopLocalPath)
    expect(screen.queryByText("Existing conversation page")).toBeNull()
    const main = document.getElementById("desktop-workbench-main")
    const sidebar = document.querySelector<HTMLElement>(
      '[data-slot="desktop-workbench-history"]'
    )
    if (!main || !sidebar) throw new Error("Workbench panes are missing")
    main.focus()
    fireEvent.keyDown(window, { key: "F6" })
    expect(sidebar).toHaveFocus()
    fireEvent.keyDown(window, { key: "F6" })
    expect(main).toHaveFocus()
  })

  it("shows the selected execution context and exposes platform shortcuts", async () => {
    const contextualThread = {
      ...localThread,
      gitRepository: true,
      gitBranch: "feat/desktop-context",
      gitDirty: true,
    }
    const codexPath = "/trusted/bin/codex"
    native.recheck.mockResolvedValue({ ...ready, path: codexPath })
    native.status.mockResolvedValue({ ...ready, path: codexPath })
    native.threads.mockResolvedValue({ threads: [contextualThread] })
    native.thread.mockResolvedValue(contextualThread)
    native.history.mockResolvedValue({ turns: [] })
    native.approvals.mockResolvedValue([])
    renderApp(`${desktopLocalPath}/${localId}`)

    await userEvent.click(
      await screen.findByRole("button", { name: title("overview.title") })
    )
    const overview = await screen.findByRole("region", {
      name: title("overview.title"),
    })
    const context = within(overview).getByRole("region", {
      name: title("overview.execution"),
    })
    expect(
      await within(context).findByText(
        title("context.folder", { path: contextualThread.cwd })
      )
    ).toBeVisible()
    expect(
      within(context).getByText(
        title("context.branch", { branch: contextualThread.gitBranch })
      )
    ).toBeVisible()
    expect(within(context).getByText(title("context.dirty"))).toBeVisible()
    expect(
      within(context).getByText(
        title("context.codex", { version: minimumVersion })
      )
    ).toBeVisible()
    expect(
      within(context).getByText(
        title("context.executable", { path: codexPath })
      )
    ).toBeVisible()
    expect(
      screen.getByRole("link", { name: title("newLocalTask") })
    ).toHaveAttribute("aria-keyshortcuts", "Meta+N Control+N")

    fireEvent.keyDown(window, { key: "n", metaKey: true })
    await waitFor(() =>
      expect(screen.getByTestId("location")).toHaveTextContent(desktopLocalPath)
    )
  })

  it("shows installation and upgrade states", async () => {
    renderApp("/")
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
    expect(screen.getByText(/0\.171\.0.*0\.174\.0/u)).toBeVisible()
    expect(native.recheck).toHaveBeenCalledTimes(2)
  })

  it("keeps one labeled Desktop control entry visible with either sidebar state", async () => {
    const user = userEvent.setup()
    renderApp(desktopLocalPath)

    const desktopControl = { name: "Desktop control" }
    const sidebar = await screen.findByRole("complementary")
    const expanded = within(sidebar).getByRole("button", desktopControl)
    expect(expanded).toHaveTextContent("Desktop control")
    await waitFor(() =>
      expect(expanded).toHaveAccessibleDescription("Not connected")
    )
    await user.click(
      screen.getByRole("button", { name: i18n.t("nav.collapseSidebar") })
    )
    expect(screen.queryByRole("complementary")).toBeNull()
    const collapsed = screen.getByRole("button", desktopControl)
    expect(collapsed).toHaveTextContent("Desktop control")
    expect(collapsed).toHaveAccessibleDescription("Not connected")

    collapsed.focus()
    await user.keyboard("{Enter}")
    expect(await screen.findByRole("dialog", desktopControl)).toBeVisible()
    await user.keyboard("{Escape}")
    await waitFor(() => {
      expect(screen.queryByRole("dialog", desktopControl)).toBeNull()
      expect(collapsed).toHaveFocus()
    })
  })

  it("reopens the sidebar with the search shortcut and searches native task history", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockImplementation(
      async (_cursor: string, searchTerm: string) => ({
        threads: [localThread, errorThread].filter((thread) =>
          thread.title.toLowerCase().includes(searchTerm.toLowerCase())
        ),
      })
    )
    native.approvals.mockResolvedValue([])
    renderApp(desktopLocalPath)
    expect(
      await screen.findByRole("link", { name: localThread.title })
    ).toBeVisible()
    const sidebar = screen.getByRole("complementary")
    expect(
      within(sidebar).getByRole("link", { name: errorThread.title })
    ).toHaveAccessibleDescription(title("historyStatus.error"))
    expect(
      within(sidebar).getByRole("link", { name: title("newLocalTask") })
    ).toHaveAttribute("aria-current", "page")
    expect(
      within(sidebar).getByRole("button", { name: i18n.t("common.settings") })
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
      name: title("searchTasks"),
    })
    expect(search).toHaveFocus()
    expect(sidebar).toContainElement(search)
    fireEvent.change(search, { target: { value: "local FIXTURE" } })
    expect(
      await screen.findByRole("link", { name: localThread.title })
    ).toBeVisible()
    await waitFor(() =>
      expect(native.threads).toHaveBeenCalledWith("", "local FIXTURE")
    )
    fireEvent.change(search, { target: { value: "private search phrase" } })
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: localThread.title })).toBeNull()
    )
    expect(await screen.findByText(title("noFilterMatches"))).toBeVisible()
    expect(native.threads).toHaveBeenCalledWith("", "private search phrase")
    expect(native.request).toHaveBeenCalledTimes(requestsBeforeSearch)
    fireEvent.keyDown(search, { key: "Escape" })
    const trigger = screen.getByRole("button", {
      name: i18n.t("common.search"),
    })
    expect(trigger).toHaveFocus()
    expect(screen.queryByRole("searchbox")).toBeNull()
  })

  it("renames and deletes an idle local task through the compact row menu", async () => {
    let renamed = localThread.title
    let deleted = false
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockImplementation(async () => ({
      threads: deleted ? [] : [{ ...localThread, title: renamed }],
    }))
    native.thread.mockImplementation(async () => ({
      ...localThread,
      title: renamed,
    }))
    native.history.mockResolvedValue({ turns: [] })
    native.approvals.mockResolvedValue([])
    native.rename.mockImplementation(async (_id: string, name: string) => {
      renamed = name
    })
    native.delete.mockImplementation(async () => {
      deleted = true
    })
    renderApp(`${desktopLocalPath}/${localId}`)

    const openActions = async (titleValue: string) => {
      await userEvent.click(
        await screen.findByRole("button", {
          name: i18n.t("desktopWorkbench.taskActions", {
            title: titleValue,
          }),
        })
      )
    }
    await openActions(localThread.title)
    await userEvent.click(
      await screen.findByRole("menuitem", { name: title("renameTask") })
    )
    const renameDialog = await screen.findByRole("dialog", {
      name: title("renameTask"),
    })
    const name = within(renameDialog).getByRole("textbox", {
      name: title("taskName"),
    })
    await userEvent.clear(name)
    await userEvent.type(name, "Renamed local task")
    await userEvent.click(
      within(renameDialog).getByRole("button", {
        name: i18n.t("common.save"),
      })
    )
    expect(native.rename).toHaveBeenCalledExactlyOnceWith(
      localId,
      "Renamed local task"
    )
    expect(
      await screen.findByRole("link", { name: "Renamed local task" })
    ).toBeVisible()

    await openActions("Renamed local task")
    await userEvent.click(
      await screen.findByRole("menuitem", { name: title("deleteTask") })
    )
    const deleteDialog = await screen.findByRole("alertdialog", {
      name: title("deleteTask"),
    })
    await userEvent.click(
      within(deleteDialog).getByRole("button", {
        name: i18n.t("common.delete"),
      })
    )
    expect(native.delete).toHaveBeenCalledExactlyOnceWith(localId)
    await waitFor(() =>
      expect(screen.getByTestId("location")).toHaveTextContent(desktopLocalPath)
    )
    expect(
      screen.queryByRole("link", { name: "Renamed local task" })
    ).toBeNull()
  })

  it("keeps per-task drafts in renderer memory and sends native steering without interrupting", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    native.history.mockResolvedValue({ turns: [turn] })
    native.approvals.mockResolvedValue([])
    native.steer.mockRejectedValueOnce(new Error("not steerable"))
    renderApp(`${desktopLocalPath}/${localId}`)

    const taskComposer = await screen.findByRole("textbox", {
      name: i18n.t("conversation.messageInput"),
    })
    await userEvent.type(taskComposer, "Keep this correction")
    await userEvent.click(
      screen.getByRole("button", { name: title("sendSteer") })
    )
    expect(native.steer).toHaveBeenCalledExactlyOnceWith(
      localId,
      turn.id,
      "Keep this correction",
      expect.any(String),
      []
    )
    expect(await screen.findByText(title("steerFailed"))).toBeVisible()
    expect(taskComposer).toHaveValue("Keep this correction")

    await userEvent.click(
      screen.getByRole("link", { name: title("newLocalTask") })
    )
    const newTaskComposer = await screen.findByRole("textbox", {
      name: i18n.t("conversation.messageInput"),
    })
    expect(newTaskComposer).toHaveValue("")
    await userEvent.type(newTaskComposer, "New task draft")
    await userEvent.click(screen.getByRole("link", { name: localThread.title }))
    expect(
      await screen.findByRole("textbox", {
        name: i18n.t("conversation.messageInput"),
      })
    ).toHaveValue("Keep this correction")
    await userEvent.click(
      screen.getByRole("link", { name: title("newLocalTask") })
    )
    expect(
      await screen.findByRole("textbox", {
        name: i18n.t("conversation.messageInput"),
      })
    ).toHaveValue("New task draft")

    native.steer.mockImplementation(
      async (
        threadId: string,
        _turnId: string,
        _prompt: string,
        clientUserMessageId: string
      ) => acceptedSubmission(threadId, clientUserMessageId, undefined)
    )
    await userEvent.click(screen.getByRole("link", { name: localThread.title }))
    const retained = await screen.findByRole("textbox", {
      name: i18n.t("conversation.messageInput"),
    })
    await userEvent.click(
      screen.getByRole("button", { name: title("sendSteer") })
    )
    await waitFor(() => expect(retained).toHaveValue(""))
    expect(native.interrupt).not.toHaveBeenCalled()
  })

  it("checks an uncertain submission before clearing its draft and never resends it", async () => {
    let reconciliation: "pending" | "accepted" = "pending"
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    native.continue.mockImplementation(
      async (
        threadId: string,
        _model: string,
        _effort: string,
        _prompt: string,
        clientUserMessageId: string
      ) => ({
        state: "uncertain",
        threadId,
        clientUserMessageId,
      })
    )
    native.reconcile.mockImplementation(
      async (threadId: string, clientUserMessageId: string) => ({
        state: reconciliation,
        threadId,
        turnId: reconciliation === "accepted" ? "recovered-turn" : undefined,
        clientUserMessageId,
      })
    )
    renderApp(`${desktopLocalPath}/${localId}`)
    const input = await screen.findByRole("textbox", {
      name: i18n.t("conversation.messageInput"),
    })
    await userEvent.type(input, "Potentially accepted prompt")
    await userEvent.click(
      screen.getByRole("button", { name: i18n.t("conversation.send") })
    )
    expect(await screen.findByText(title("submitUncertain"))).toBeVisible()
    expect(input).toHaveValue("Potentially accepted prompt")
    expect(native.continue).toHaveBeenCalledTimes(1)
    const clientUserMessageId = native.continue.mock.calls[0]?.[4]
    expect(clientUserMessageId).toEqual(expect.any(String))
    await waitFor(() =>
      expect(native.reconcile).toHaveBeenCalledExactlyOnceWith(
        localId,
        clientUserMessageId
      )
    )

    reconciliation = "accepted"
    await userEvent.click(
      screen.getByRole("button", { name: title("checkSubmission") })
    )
    await waitFor(() => expect(input).toHaveValue(""))
    expect(native.reconcile).toHaveBeenCalledTimes(2)
    expect(native.continue).toHaveBeenCalledTimes(1)
  })

  it("allows a new explicit retry only after native history confirms the first submission is absent", async () => {
    let attempts = 0
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    native.continue.mockImplementation(
      async (
        threadId: string,
        _model: string,
        _effort: string,
        _prompt: string,
        clientUserMessageId: string
      ) => {
        attempts++
        return attempts === 1
          ? { state: "uncertain", threadId, clientUserMessageId }
          : acceptedSubmission(threadId, clientUserMessageId)
      }
    )
    native.reconcile.mockImplementation(
      async (threadId: string, clientUserMessageId: string) => ({
        state: "notFound",
        threadId,
        clientUserMessageId,
      })
    )
    renderApp(`${desktopLocalPath}/${localId}`)
    const input = await screen.findByRole("textbox", {
      name: i18n.t("conversation.messageInput"),
    })
    await userEvent.type(input, "Retry only after checking")
    const send = screen.getByRole("button", {
      name: i18n.t("conversation.send"),
    })
    await userEvent.click(send)
    expect(await screen.findByText(title("submitRetrySafe"))).toBeVisible()
    expect(input).toHaveValue("Retry only after checking")
    expect(send).toBeEnabled()
    expect(native.reconcile).toHaveBeenCalledTimes(1)

    await userEvent.click(send)
    await waitFor(() => expect(input).toHaveValue(""))
    expect(native.continue).toHaveBeenCalledTimes(2)
    expect(native.continue.mock.calls[0]?.[4]).not.toBe(
      native.continue.mock.calls[1]?.[4]
    )
  })

  it("rechecks an uncertain submission after the App Server exits and restarts", async () => {
    let checks = 0
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    native.continue.mockImplementation(
      async (
        threadId: string,
        _model: string,
        _effort: string,
        _prompt: string,
        clientUserMessageId: string
      ) => ({ state: "uncertain", threadId, clientUserMessageId })
    )
    native.reconcile.mockImplementation(
      async (threadId: string, clientUserMessageId: string) => ({
        state: ++checks === 1 ? "pending" : "accepted",
        threadId,
        turnId: checks > 1 ? "recovered-turn" : undefined,
        clientUserMessageId,
      })
    )
    renderApp(`${desktopLocalPath}/${localId}`)
    const input = await screen.findByRole("textbox", {
      name: i18n.t("conversation.messageInput"),
    })
    await userEvent.type(input, "Recover after App Server exit")
    await userEvent.click(
      screen.getByRole("button", { name: i18n.t("conversation.send") })
    )
    expect(await screen.findByText(title("submitUncertain"))).toBeVisible()
    expect(native.reconcile).toHaveBeenCalledTimes(1)

    broadcast({ kind: "runtimeClosed" })
    broadcastStatus({ ...ready, runtimeId: "local-runtime-2" })
    await waitFor(() => expect(native.reconcile).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(
        screen.getByRole("textbox", {
          name: i18n.t("conversation.messageInput"),
        })
      ).toHaveValue("")
    )
    expect(native.continue).toHaveBeenCalledTimes(1)
  })

  it.each(["start", "continue", "steer"] as const)(
    "retains an in-flight %s across Settings and a runtime restart before its acknowledgement",
    async (operation) => {
      const taskPath =
        operation === "start"
          ? desktopLocalPath
          : `${desktopLocalPath}/${localId}`
      native.recheck.mockResolvedValue(ready)
      native.status.mockResolvedValue(ready)
      native.threads.mockResolvedValue({ threads: [localThread] })
      native.thread.mockResolvedValue(localThread)
      native.history.mockResolvedValue({ turns: [] })
      native.approvals.mockResolvedValue([])
      native.workspace.mockResolvedValue({
        id: "fixture-workspace-grant",
        name: "Task folder",
      })
      const delayed = deferred()
      native[operation].mockReturnValue(delayed.promise)
      let recovery: "pending" | "accepted" = "pending"
      native.reconcile.mockImplementation(
        async (threadId: string, clientUserMessageId: string) => ({
          state: recovery,
          threadId,
          clientUserMessageId,
          ...(recovery === "accepted" ? { turnId: turn.id } : {}),
        })
      )
      renderApp(taskPath)
      const input = await screen.findByRole("textbox", {
        name: i18n.t("conversation.messageInput"),
      })
      if (operation === "steer") {
        broadcast({
          kind: "turnStarted",
          threadId: localId,
          turnId: "running",
          turn: { id: "running", status: "inProgress", items: [] },
        })
      }
      if (operation === "start") {
        await userEvent.click(
          screen.getByRole("button", { name: title("chooseWorkspace") })
        )
      }
      await userEvent.type(input, "Recover the original submission")
      await userEvent.click(
        screen.getByRole("button", {
          name:
            operation === "steer"
              ? title("sendSteer")
              : i18n.t("conversation.send"),
        })
      )
      const clientUserMessageId =
        native[operation].mock.calls[0]?.[operation === "steer" ? 3 : 4]
      expect(clientUserMessageId).toEqual(expect.any(String))
      broadcast({ kind: "runtimeClosed" })
      await userEvent.click(
        screen.getByRole("button", { name: i18n.t("common.settings") })
      )
      const settings = await screen.findByRole("dialog", {
        name: title("settings.title"),
      })
      const back = within(settings).getByRole("button", {
        name: i18n.t("common.close"),
      })
      const restarted = { ...ready, runtimeId: "local-runtime-2" }
      native.recheck.mockResolvedValue(restarted)
      native.status.mockResolvedValue(restarted)
      broadcastStatus(restarted)
      await act(() => {
        delayed.resolve({
          state: "uncertain",
          threadId: localId,
          clientUserMessageId,
        })
        return delayed.promise
      })
      await userEvent.click(back)
      expect(await screen.findByText(title("submitUncertain"))).toBeVisible()
      expect(
        screen.getByRole("textbox", {
          name: i18n.t("conversation.messageInput"),
        })
      ).toHaveValue("Recover the original submission")
      expect(native.reconcile).toHaveBeenCalledExactlyOnceWith(
        localId,
        clientUserMessageId
      )
      expect(native[operation]).toHaveBeenCalledTimes(1)
      expect(
        screen.getByRole("button", { name: i18n.t("conversation.send") })
      ).toBeDisabled()
      recovery = "accepted"
      await userEvent.click(
        screen.getByRole("button", { name: title("checkSubmission") })
      )
      await waitFor(() =>
        expect(screen.getByTestId("location")).toHaveTextContent(
          `${desktopLocalPath}/${localId}`
        )
      )
      await waitFor(() =>
        expect(
          screen.getByRole("textbox", {
            name: i18n.t("conversation.messageInput"),
          })
        ).toHaveValue("")
      )
      expect(native[operation]).toHaveBeenCalledTimes(1)
    }
  )

  it("blocks repeated keyboard and button submission and drops a late receipt on account change", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    const delayed = deferred()
    native.continue.mockReturnValue(delayed.promise)
    const view = renderApp(`${desktopLocalPath}/${localId}`)
    const label = i18n.t("conversation.messageInput")
    const input = await screen.findByRole("textbox", { name: label })
    await userEvent.type(input, "Private outgoing draft")
    const send = screen.getByRole("button", {
      name: i18n.t("conversation.send"),
    })
    expect(send).toBeEnabled()
    act(() => {
      fireEvent.keyDown(input, { key: "Enter", metaKey: true })
      fireEvent.click(send)
      fireEvent.click(send)
    })
    expect(native.continue).toHaveBeenCalledTimes(1)
    const clientUserMessageId = native.continue.mock.calls[0]?.[4]
    expect(clientUserMessageId).toEqual(expect.any(String))
    act(() => {
      beginLoginSession("sign-in")
      view.switchAccount()
    })
    await act(() => {
      delayed.resolve({
        state: "uncertain",
        threadId: localId,
        clientUserMessageId,
      })
      return delayed.promise
    })
    expect(await screen.findByRole("textbox", { name: label })).toHaveValue("")
    expect(screen.queryByText(title("submitUncertain"))).toBeNull()
    expect(native.reconcile).not.toHaveBeenCalled()
  })

  it("removes stale approvals, questions, and Computer Use state when the App Server exits", async () => {
    const approval = {
      id: "60000000-0000-4000-8000-000000000010",
      threadId: localId,
      turnId: turn.id,
      itemId: "command",
      kind: "command",
      command: "pwd",
      cwd: localThread.cwd,
    }
    const question = {
      id: "60000000-0000-4000-8000-000000000011",
      threadId: localId,
      turnId: turn.id,
      itemId: "question",
      isBlocking: true,
      questions: [
        {
          id: "choice",
          header: "Choice",
          question: "Choose one.",
          options: [{ label: "One" }],
          isOther: false,
          isSecret: false,
        },
      ],
    }
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    native.history.mockResolvedValue({ turns: [turn] })
    native.approvals.mockResolvedValue([approval])
    native.questions.mockResolvedValue([question])
    native.computerStatus.mockResolvedValue({
      state: "active",
      turnId: turn.id,
      target: "Fixture editor",
      expiresAt: dayjs().add(5, "minute").toISOString(),
    })
    renderApp(`${desktopLocalPath}/${localId}`)

    expect(
      await screen.findByRole("region", {
        name: title("commandApproval"),
      })
    ).toBeVisible()
    expect(
      await screen.findByRole("form", {
        name: i18n.t("conversation.userInput.title"),
      })
    ).toBeVisible()
    expect(
      await screen.findByRole("button", { name: title("computer.stop") })
    ).toBeVisible()

    broadcast({ kind: "runtimeClosed" })

    expect(
      await screen.findByText(title("codexTitle.unavailable"))
    ).toBeVisible()
    expect(
      screen.queryByRole("button", { name: title("allowOnce") })
    ).toBeNull()
    expect(
      screen.queryByRole("form", {
        name: i18n.t("conversation.userInput.title"),
      })
    ).toBeNull()
    expect(
      screen.queryByRole("button", { name: title("computer.stop") })
    ).toBeNull()
    expect(native.respond).not.toHaveBeenCalled()
    expect(native.answerQuestions).not.toHaveBeenCalled()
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
      risk: "high",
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
    const allowHighRisk = within(clickCard).getByRole("button", {
      name: title("allowOnce"),
    })
    expect(allowHighRisk).toBeDisabled()
    await userEvent.click(
      within(clickCard).getByRole("checkbox", {
        name: title("computer.confirmHighRisk"),
      })
    )
    expect(allowHighRisk).toBeEnabled()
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
    const typeCard = content.closest('[data-slot="desktop-local-approval"]')
    if (!(typeCard instanceof HTMLElement))
      throw new Error("Computer type approval card is missing")
    await userEvent.click(
      within(typeCard).getByRole("checkbox", {
        name: title("computer.confirmHighRisk"),
      })
    )
    pendingApprovals = []
    fireEvent.click(
      within(typeCard).getByRole("button", { name: title("allowOnce") })
    )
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

  it("switches the Codex approval mode without sending the draft", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [] })
    renderApp(desktopLocalPath)

    const composer = within(
      await screen.findByRole("form", {
        name: i18n.t("conversation.messageInput"),
      })
    )
    expect(composer.queryByText(title("local"))).toBeNull()
    expect(screen.getByText(title("localInferenceNotice"))).toBeVisible()
    const input = composer.getByRole("textbox")
    fireEvent.change(input, { target: { value: "Keep this draft" } })
    const trigger = composer.getByRole("button", {
      name: `Codex approvals: ${title("approvalPolicyLabel")}`,
    })
    trigger.focus()
    const keyboard = userEvent.setup()
    await keyboard.keyboard("{ArrowDown}")
    const menu = await screen.findByRole("menu")
    const ask = within(menu).getByRole("menuitemradio", {
      name: title("approvalPolicyLabel"),
    })
    const sandbox = within(menu).getByRole("menuitemradio", {
      name: "Sandbox only",
    })
    expect(ask).toHaveAttribute("aria-checked", "true")
    expect(sandbox).toHaveAttribute("aria-checked", "false")
    expect(ask).toHaveAccessibleDescription(title("approvalPolicyDescription"))
    expect(sandbox).toHaveAccessibleDescription(
      title("approvalSandboxDescription")
    )
    await waitFor(() => expect(ask).toHaveFocus())
    await keyboard.keyboard("{ArrowDown}{Enter}")
    expect(trigger).toHaveAccessibleName("Codex approvals: Sandbox only")
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(input).toHaveValue("Keep this draft")
    expect(native.start).not.toHaveBeenCalled()
    expect(native.approvals).not.toHaveBeenCalled()
    await userEvent.click(trigger)
    expect(
      await screen.findByRole("menuitemradio", {
        name: "Sandbox only",
        checked: true,
      })
    ).toBeVisible()
  })

  it("keeps the selected mode through an uncertain new task and applies it to the next turn", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    native.workspace.mockResolvedValue({
      id: "fixture-workspace",
      name: "Task folder",
    })
    const absentThread = "50000000-0000-4000-8000-000000000003"
    native.start
      .mockImplementationOnce(
        async (_folder, _model, _effort, _prompt, clientUserMessageId) => ({
          state: "uncertain",
          threadId: absentThread,
          clientUserMessageId,
        })
      )
      .mockImplementation(
        async (_folder, _model, _effort, _prompt, clientUserMessageId) =>
          acceptedSubmission(localId, clientUserMessageId, turn, localThread)
      )
    native.continue.mockImplementation(
      async (threadId, _model, _effort, _prompt, clientUserMessageId) =>
        acceptedSubmission(threadId, clientUserMessageId, {
          ...turn,
          id: "follow-up",
        })
    )
    const user = userEvent.setup()
    const view = renderApp(desktopLocalPath)
    const mode = (key: string) =>
      screen.getByRole("button", {
        name: i18n.t("desktopWorkbench.approvalPolicyControl", {
          mode: title(key),
        }),
      })
    const input = await screen.findByRole("textbox", {
      name: i18n.t("conversation.messageInput"),
    })
    await user.click(
      screen.getByRole("button", { name: title("chooseWorkspace") })
    )
    await user.click(mode("approvalPolicyLabel"))
    await user.click(
      await screen.findByRole("menuitemradio", {
        name: title("approvalSandboxLabel"),
      })
    )
    fireEvent.change(input, { target: { value: "Start a sandboxed task" } })
    await user.click(
      screen.getByRole("button", { name: i18n.t("conversation.send") })
    )
    expect(await screen.findByText(title("submitRetrySafe"))).toBeVisible()
    expect(input).toHaveValue("Start a sandboxed task")
    expect(mode("approvalSandboxLabel")).toBeVisible()
    await user.click(
      screen.getByRole("button", { name: i18n.t("conversation.send") })
    )
    expect(native.start.mock.calls.map((call) => call[6])).toEqual([
      "never",
      "never",
    ])
    await screen.findByRole("button", { name: i18n.t("conversation.stop") })
    await user.click(mode("approvalSandboxLabel"))
    const lockedMenu = await screen.findByRole("menu")
    const ask = within(lockedMenu).getByRole("menuitemradio", {
      name: title("approvalPolicyLabel"),
    })
    expect(ask).toHaveAttribute("aria-disabled", "true")
    expect(lockedMenu).toHaveAccessibleDescription(title("approvalModeLocked"))
    await user.keyboard("{Escape}")
    await waitFor(() => expect(mode("approvalSandboxLabel")).toHaveFocus())

    broadcast({
      kind: "turnCompleted",
      threadId: localId,
      turnId: turn.id,
      turn: { ...turn, status: "completed" },
    })
    await user.click(mode("approvalSandboxLabel"))
    await user.click(
      await screen.findByRole("menuitemradio", {
        name: title("approvalPolicyLabel"),
      })
    )
    fireEvent.change(
      screen.getByRole("textbox", {
        name: i18n.t("conversation.messageInput"),
      }),
      { target: { value: "Continue with approvals" } }
    )
    await user.click(
      screen.getByRole("button", { name: i18n.t("conversation.send") })
    )
    expect(native.continue).toHaveBeenCalledExactlyOnceWith(
      localId,
      "fixture-model",
      "low",
      "Continue with approvals",
      expect.any(String),
      [],
      "on-request"
    )

    expect(view.getByTestId("location")).toHaveTextContent(
      `${desktopLocalPath}/${localId}`
    )
  })

  it("isolates an unsent approval choice across tasks and resets it on a fresh launch", async () => {
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.threads.mockResolvedValue({ threads: [localThread] })
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: [] })
    const user = userEvent.setup()
    const view = renderApp(`${desktopLocalPath}/${localId}`)
    await user.click(
      await screen.findByRole("button", {
        name: "Codex approvals: Ask when needed",
      })
    )
    await user.click(
      await screen.findByRole("menuitemradio", { name: "Sandbox only" })
    )

    await user.click(screen.getByRole("link", { name: title("newLocalTask") }))
    expect(
      await screen.findByRole("button", {
        name: "Codex approvals: Ask when needed",
      })
    ).toBeVisible()
    await user.click(screen.getByRole("link", { name: localThread.title }))
    expect(
      await screen.findByRole("button", {
        name: "Codex approvals: Sandbox only",
      })
    ).toBeVisible()

    view.unmount()
    renderApp(`${desktopLocalPath}/${localId}`)
    expect(
      await screen.findByRole("button", {
        name: "Codex approvals: Ask when needed",
      })
    ).toBeVisible()
  })

  it("localizes both approval modes and their descriptions in all six locales", () => {
    const keys = [
      "approvalPolicyLabel",
      "approvalPolicyDescription",
      "approvalSandboxLabel",
      "approvalSandboxDescription",
      "approvalModeLocked",
    ] as const
    const copy = Object.entries(desktopWorkbenchMessages).map(
      ([locale, messages]) => {
        const translate = i18n.getFixedT(locale)
        return keys.map((key) => {
          const message = translate(`desktopWorkbench.${key}`)
          expect(message).toBe(messages[key])
          return message
        })
      }
    )
    for (const index of keys.keys())
      expect(new Set(copy.map((messages) => messages[index])).size).toBe(6)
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
    expect(screen.queryByText(title("localInferenceNotice"))).toBeNull()
  })

  it("renders native structured questions in the transcript and submits each answer once", async () => {
    const request = {
      id: "60000000-0000-4000-8000-000000000001",
      threadId: localId,
      turnId: turn.id,
      itemId: "question-item",
      isBlocking: true,
      questions: [
        {
          id: "approach",
          header: "Approach",
          question: "Which approach should Codex use?",
          options: [
            { label: "Safe", description: "Prefer the conservative change." },
            { label: "Fast", description: "Prefer the smaller change." },
          ],
          isOther: false,
          isSecret: false,
        },
        {
          id: "details",
          header: "Details",
          question: "How should the result be formatted?",
          options: [{ label: "Use the default", description: "" }],
          isOther: true,
          isSecret: false,
        },
        {
          id: "token",
          header: "Secret",
          question: "Enter the temporary token.",
          isOther: false,
          isSecret: true,
        },
      ],
    }
    const submitted = deferred()
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    native.history.mockResolvedValue({ turns: [turn] })
    native.questions.mockResolvedValueOnce([request]).mockResolvedValue([])
    native.answerQuestions.mockReturnValue(submitted.promise)
    renderApp(`${desktopLocalPath}/${localId}`)

    const card = await screen.findByRole("form", {
      name: i18n.t("conversation.userInput.title"),
    })
    expect(
      card.closest('[data-slot="desktop-local-transcript"]')
    ).not.toBeNull()
    expect(
      within(card).getByText(i18n.t("conversation.userInput.description"))
    ).toBeVisible()
    const submit = within(card).getByRole("button", {
      name: i18n.t("conversation.userInput.submit"),
    })
    await userEvent.click(submit)
    expect(native.answerQuestions).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(within(card).getByRole("radio", { name: /Safe/u })).toHaveFocus()
    )

    await userEvent.click(within(card).getByRole("radio", { name: /Fast/u }))
    await userEvent.click(
      within(card).getByRole("radio", {
        name: i18n.t("conversation.userInput.other"),
      })
    )
    await userEvent.type(
      within(card).getByRole("textbox", {
        name: i18n.t("conversation.userInput.other"),
      }),
      "Use a concise table"
    )
    const password = card.querySelector<HTMLInputElement>(
      'input[type="password"]'
    )
    if (!password) throw new Error("Secret answer input is missing")
    await userEvent.type(password, "temporary-secret")
    await userEvent.click(submit)
    await userEvent.click(submit)
    expect(native.answerQuestions).toHaveBeenCalledExactlyOnceWith(
      localId,
      turn.id,
      request.id,
      [
        { questionId: "approach", value: "Fast" },
        {
          questionId: "details",
          value: "Use a concise table",
          custom: true,
        },
        { questionId: "token", value: "temporary-secret", custom: true },
      ]
    )
    expect(
      within(card).getByRole("button", {
        name: i18n.t("conversation.userInput.submitting"),
      })
    ).toBeDisabled()
    await act(async () => submitted.resolve(undefined))
    await waitFor(() =>
      expect(
        screen.queryByRole("form", {
          name: i18n.t("conversation.userInput.title"),
        })
      ).toBeNull()
    )
  })

  it("fences structured-question events by account and runtime and shows non-blocking requests", async () => {
    const request = {
      id: "60000000-0000-4000-8000-000000000002",
      threadId: localId,
      turnId: turn.id,
      itemId: "optional-question",
      isBlocking: false,
      questions: [
        {
          id: "note",
          header: "Optional context",
          question: "Add any extra context.",
          isOther: false,
          isSecret: false,
        },
      ],
    }
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.thread.mockResolvedValue({ ...localThread, status: "active" })
    native.history.mockResolvedValue({ turns: [turn] })
    native.questions.mockResolvedValue([])
    renderApp(`${desktopLocalPath}/${localId}`)
    await waitFor(() =>
      expect(native.questions).toHaveBeenCalledExactlyOnceWith(localId)
    )
    const event = {
      kind: "questionRequested",
      threadId: localId,
      turnId: turn.id,
      question: request,
    }
    broadcast(event, otherOwner)
    broadcast(event, owner, "obsolete")
    expect(
      screen.queryByText(i18n.t("conversation.userInput.asyncDescription"))
    ).toBeNull()
    native.questions.mockResolvedValue([request])
    broadcast(event)
    expect(
      await screen.findByText(i18n.t("conversation.userInput.asyncDescription"))
    ).toBeVisible()
    native.questions.mockResolvedValue([])
    broadcast({
      kind: "questionResolved",
      threadId: localId,
      turnId: turn.id,
      questionId: request.id,
    })
    await waitFor(() =>
      expect(
        screen.queryByText(i18n.t("conversation.userInput.asyncDescription"))
      ).toBeNull()
    )
  })

  it("virtualizes about one thousand native transcript items and keeps the composer responsive", async () => {
    const turns = Array.from({ length: 100 }, (_, turnIndex) => ({
      id: `turn-${turnIndex}`,
      status: "completed",
      items: [
        ...Array.from({ length: 8 }, (_, itemIndex) => ({
          id: `message-${turnIndex}-${itemIndex}`,
          kind: itemIndex % 2 === 0 ? "user" : "assistant",
          text: `Turn ${turnIndex} message ${itemIndex}`,
        })),
        {
          id: `command-${turnIndex}`,
          kind: "command",
          text: `command ${turnIndex}`,
          output: `command output ${turnIndex}`,
          status: "completed",
        },
        {
          id: `files-${turnIndex}`,
          kind: "fileChange",
          status: "completed",
          paths: ["shared.txt"],
          changes: [
            {
              path: "shared.txt",
              kind: "update",
              diff: `@@ -1 +1 @@\n-old ${turnIndex}\n+new ${turnIndex}`,
            },
          ],
        },
      ],
    }))
    const restoreLayout = mockLocalTranscriptVirtualLayout()
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history.mockResolvedValue({ turns: turns.toReversed() })
    try {
      renderApp(`${desktopLocalPath}/${localId}`)
      const virtual = await screen.findByTestId(
        "desktop-local-virtual-transcript"
      )
      await waitFor(() =>
        expect(
          document.querySelectorAll("[data-turn-id]").length
        ).toBeGreaterThan(0)
      )
      expect(document.querySelectorAll("[data-turn-id]").length).toBeLessThan(
        20
      )
      expect(screen.queryAllByRole("article").length).toBeLessThan(160)
      expect(virtual.querySelectorAll("[data-diff-line]")).toHaveLength(0)
      expect(screen.queryByText(/command output/u)).toBeNull()

      const composer = screen.getByRole("textbox", {
        name: i18n.t("conversation.messageInput"),
      })
      fireEvent.change(composer, { target: { value: "Responsive draft" } })
      expect(composer).toHaveValue("Responsive draft")
    } finally {
      restoreLayout()
    }
  })

  it("bounds the transcript DOM for a single 1,000-item turn and anchors it when older history loads", async () => {
    const oversizedTurn = {
      id: "large-turn",
      status: "completed",
      items: Array.from({ length: 1_000 }, (_, index) => ({
        id: `large-message-${index}`,
        kind: "assistant",
        text: `Large turn answer ${index}`,
      })),
    }
    const olderTurn = {
      id: "older-turn",
      status: "completed",
      items: [{ id: "older-message", kind: "user", text: "Earlier request" }],
    }
    const restoreLayout = mockLocalTranscriptVirtualLayout()
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history
      .mockResolvedValueOnce({ turns: [oversizedTurn], nextCursor: "older" })
      .mockResolvedValueOnce({ turns: [olderTurn] })
    try {
      renderApp(`${desktopLocalPath}/${localId}`)
      const transcript = await screen.findByRole("region", {
        name: localThread.title,
      })
      await screen.findByTestId("desktop-local-virtual-transcript")
      await waitFor(() =>
        expect(transcript.scrollHeight).toBeGreaterThan(1_600)
      )
      act(() => {
        transcript.scrollTop = transcript.scrollHeight - transcript.clientHeight
        fireEvent.scroll(transcript)
      })
      expect(await screen.findByText("Large turn answer 999")).toBeVisible()
      fireEvent.wheel(transcript, { deltaY: -100 })
      act(() => {
        transcript.scrollTop = 1_000
        fireEvent.scroll(transcript)
      })
      const anchoredText = (
        await within(transcript).findAllByText(/^Large turn answer \d+$/u)
      ).find((message) => {
        const row = message.closest<HTMLElement>("[data-turn-id]")
        return row && Number.parseFloat(row.style.top) >= transcript.scrollTop
      })
      const row = anchoredText?.closest<HTMLElement>("[data-turn-id]")
      if (!anchoredText?.textContent || !row)
        throw new Error("Virtual item anchor is missing")
      const label = anchoredText.textContent
      const before = Number.parseFloat(row.style.top) - transcript.scrollTop
      expect(within(transcript).getAllByRole("article").length).toBeLessThan(
        160
      )
      const composer = screen.getByRole("textbox", {
        name: i18n.t("conversation.messageInput"),
      })
      fireEvent.change(composer, { target: { value: "Keep this draft" } })
      await userEvent.click(
        within(transcript).getByRole("button", {
          name: i18n.t("common.loadMore"),
        })
      )
      await waitFor(() => {
        expect(native.history).toHaveBeenCalledWith(localId, "older")
        const anchored = within(transcript)
          .getByText(label)
          .closest<HTMLElement>("[data-turn-id]")
        expect(
          Number.parseFloat(anchored?.style.top || "NaN") - transcript.scrollTop
        ).toBeCloseTo(before, 0)
      })
      expect(composer).toHaveValue("Keep this draft")
      expect(within(transcript).getAllByRole("article").length).toBeLessThan(
        160
      )
    } finally {
      restoreLayout()
    }
  })

  it("keeps the same virtualized turn anchored when older native history is prepended", async () => {
    const makeTurn = (index: number) => ({
      id: `turn-${index}`,
      status: "completed",
      items: [
        {
          id: `message-${index}`,
          kind: "assistant",
          text: `Turn ${index} answer`,
        },
      ],
    })
    const firstPage = Array.from({ length: 40 }, (_, index) =>
      makeTurn(index + 20)
    )
    const olderPage = Array.from({ length: 20 }, (_, index) => makeTurn(index))
    const restoreLayout = mockLocalTranscriptVirtualLayout()
    native.recheck.mockResolvedValue(ready)
    native.status.mockResolvedValue(ready)
    native.thread.mockResolvedValue(localThread)
    native.history
      .mockResolvedValueOnce({
        turns: firstPage.toReversed(),
        nextCursor: "older-page",
      })
      .mockResolvedValueOnce({ turns: olderPage.toReversed() })
    try {
      renderApp(`${desktopLocalPath}/${localId}`)
      const transcript = await screen.findByRole("region", {
        name: localThread.title,
      })
      await screen.findByTestId("desktop-local-virtual-transcript")
      fireEvent.wheel(transcript, { deltaY: -100 })
      act(() => {
        transcript.scrollTop = 1_000
        fireEvent.scroll(transcript)
      })
      const targetText = await screen.findByText("Turn 30 answer")
      const target = targetText.closest<HTMLElement>("[data-turn-id]")
      if (!target) throw new Error("Virtual turn anchor is missing")
      const before =
        Number.parseFloat(target.style.top || "NaN") - transcript.scrollTop
      await userEvent.click(
        within(transcript).getByRole("button", {
          name: i18n.t("common.loadMore"),
        })
      )
      await waitFor(() =>
        expect(native.history).toHaveBeenCalledWith(localId, "older-page")
      )
      await waitFor(() => {
        const retained = screen
          .getByText("Turn 30 answer")
          .closest<HTMLElement>("[data-turn-id]")
        expect(retained).not.toBeNull()
        expect(
          Number.parseFloat(retained?.style.top || "NaN") - transcript.scrollTop
        ).toBeCloseTo(before, 0)
      })
    } finally {
      restoreLayout()
    }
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
    native.start.mockImplementation(
      (
        _workspaceId: string,
        _model: string,
        _effort: string,
        _prompt: string,
        clientUserMessageId: string
      ) =>
        started.promise.then(() =>
          acceptedSubmission(
            untitledThread.id,
            clientUserMessageId,
            turn,
            untitledThread
          )
        )
    )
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
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true })
    fireEvent.click(send)
    fireEvent.click(send)
    expect(native.start).toHaveBeenCalledExactlyOnceWith(
      "fixture-workspace",
      "fixture-model",
      "low",
      "Local fixture prompt",
      expect.any(String),
      [],
      "on-request"
    )
    await act(async () => started.resolve(undefined))
    await waitFor(() =>
      expect(screen.getByTestId("location")).toHaveTextContent(
        `${desktopLocalPath}/${localId}`
      )
    )
    await waitFor(() => expect(native.thread).toHaveBeenCalledTimes(1))
    expect(native.threads).toHaveBeenCalledExactlyOnceWith("", "")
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
    expect(screen.getAllByText(i18n.t("statuses.running"))).toHaveLength(2)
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
      cwd: "/fixture/workspace",
      reason: "Check the current folder",
      commandActions: [{ type: "listFiles", path: "/fixture/workspace" }],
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
    expect(
      within(approvalPanel).getByText("Check the current folder")
    ).toBeVisible()
    await userEvent.click(
      within(approvalPanel).getByRole("button", {
        name: title("commandDetails"),
      })
    )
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
    expect(stop).toHaveAttribute("aria-keyshortcuts", "Meta+. Control+.")
    fireEvent.keyDown(window, { key: ".", metaKey: true })
    fireEvent.keyDown(window, { key: ".", metaKey: true })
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
      native.request.mock.calls.map(
        ([url]) => new URL(String(url), "https://fixture.example").pathname
      )
    ).toEqual(["/api/v1/me/model-preference"])

    const listReadsAfterCompletion = native.threads.mock.calls.length
    const detailReadsAfterCompletion = native.thread.mock.calls.length
    const followup = { ...turn, id: "followup-turn" }
    const followupPrompt = "Local fixture follow-up"
    native.continue.mockImplementation(
      async (
        threadId: string,
        _model: string,
        _effort: string,
        _prompt: string,
        clientUserMessageId: string
      ) => acceptedSubmission(threadId, clientUserMessageId, followup)
    )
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
      followupPrompt,
      expect.any(String),
      [],
      "on-request"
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
