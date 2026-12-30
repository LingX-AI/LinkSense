import { createRef } from "react"
import {
  APPLICATION_BUILDER_SKILL_NAME,
  RUNNER_TURN_INTERRUPT_REQUESTED,
  applicationDevelopmentSchema,
  builtInCapabilityId,
  coreMcpServerKey,
  updateModelPreferenceSchema,
  type AiHarnessKind,
  type ApplicationAnnotationInput,
} from "@linksense/shared"
import type { ApplicationAnnotationSubmit } from "@/features/applications/application-annotation-submission"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom"

import { bootstrapSchema, type Conversation } from "@/api/contracts"
import { beginLoginSession, setAccessToken } from "@/api/session"
import { BootstrapContext } from "@/app/bootstrap-state"
import { notify } from "@/components/feedback/notification"
import { ApplicationTestHistory } from "@/features/applications/application-test-history"
import { applicationIconArtwork } from "@/features/applications/application-icon-presets"
import { writeLocalConversationDraft } from "@/features/conversations/conversation-local-draft"
import { clearConversationAttachmentPreviewCacheForTests } from "@/features/conversations/conversation-attachment-preview-cache"
import { knowledgeBaseQueryKeys } from "@/features/knowledge-bases/knowledge-base-api"
import { webSiteKeys } from "@/features/web-sites/api"
import i18n from "@/i18n"
import {
  ArchivedConversationListPage,
  ConversationPage,
} from "@/pages/conversation-pages"

const authMock = vi.hoisted(() => ({
  runningMessageAction: "queue" as "queue" | "steer",
  isAdmin: false,
}))

vi.mock("@/app/auth-state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/auth-state")>()),
  useAuth: () => ({
    user: {
      id: "user-1",
      role: authMock.isAdmin ? "admin" : "user",
      status: "active",
      running_message_action: authMock.runningMessageAction,
    },
  }),
}))

function envelope(data: unknown) {
  return new Response(JSON.stringify({ success: true, data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })
}

function errorEnvelope(status: number, errorCode: string) {
  return new Response(
    JSON.stringify({ success: false, error_code: errorCode }),
    {
      status,
      headers: { "content-type": "application/json" },
    }
  )
}

function activeKnowledgeBase(id: string, name: string) {
  return {
    id,
    name,
    description: "保修和退换政策",
    lifecycle_status: "active",
    availability_status: "enabled",
    owner: {
      id: "10000000-0000-4000-8000-000000000002",
      name: "管理员",
    },
    is_owner: true,
    access_sources: [{ type: "owner" }],
    document_count: 1,
    ready_document_count: 1,
    storage_used_bytes: 1_024,
    storage_reserved_bytes: 0,
    storage_quota_bytes: 10_240,
    permissions: {
      view_content: true,
      update: true,
      manage_documents: true,
      manage_grants: true,
      create_grants: true,
      revoke_grants: true,
      archive: true,
      restore: false,
      delete: false,
      remove_direct_share: false,
    },
    archived_at: null,
    disabled_reason: null,
    created_at: "2026-07-22T00:00:00.000Z",
    updated_at: "2026-07-22T00:00:00.000Z",
  }
}

function modelPreference() {
  return {
    configured: true,
    default_model: "model-a",
    selected_model: "model-a",
    selected_reasoning_effort: "medium",
    models: [
      {
        id: "model-a",
        display_name: "Model A",
        enabled: true,
        supported_reasoning_efforts: ["medium", "high"],
        default_reasoning_effort: "medium",
      },
    ],
  }
}

function seedLocalDraft(
  conversationId: string,
  draft: {
    input?: string
    capabilityIds?: readonly string[]
    knowledgeBaseIds?: readonly string[]
    taskReferences?: readonly { id: string; title: string }[]
  }
) {
  writeLocalConversationDraft(window.localStorage, "user-1", conversationId, {
    input: draft.input ?? "",
    capabilityIds: draft.capabilityIds ?? [],
    knowledgeBaseIds: draft.knowledgeBaseIds ?? [],
    taskReferences: draft.taskReferences,
  })
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve
    reject = nextReject
  })
  return { promise, resolve, reject }
}

/**
 * Renders a real ConversationPage whose local/cloud turn is still running
 * while its native stream has exhausted every reconnect attempt.
 */
function renderCloudTurn({ completed = false } = {}) {
  const conversationId = "20000000-0000-4000-8000-000000000021"
  const turnId = "40000000-0000-4000-8000-000000000021"
  const startedAt = "2026-11-19T00:00:00.000Z"
  const failedAt = "2026-11-19T00:00:04.000Z"
  const completedAt = "2026-11-21T00:00:04.000Z"
  const interruptRequests: Array<{ method: string; path: string }> = []
  const turnStartRequests: Array<{ method: string; path: string }> = []
  let failed = false
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const path = new URL(url, window.location.origin).pathname
    const method = init?.method ?? "GET"
    if (url.includes("/events")) {
      return Promise.resolve(
        new Response("", {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        })
      )
    }
    if (path.endsWith("/conversations/prewarm")) {
      return Promise.resolve(
        envelope({
          accepted: true,
          conversation_id: "71000000-0000-4000-8000-000000000001",
        })
      )
    }
    if (path.endsWith("/model-preference")) {
      return Promise.resolve(envelope(modelPreference()))
    }
    if (path.endsWith("/capabilities")) {
      return Promise.resolve(envelope({ items: [], next_cursor: null }))
    }
    if (path.endsWith("/knowledge-bases/search-capability")) {
      return Promise.resolve(
        envelope({
          status: "available",
          reason_code: null,
          checked_at: startedAt,
        })
      )
    }
    if (path.endsWith("/knowledge-bases")) {
      return Promise.resolve(envelope({ items: [], next_cursor: null }))
    }
    if (method === "POST" && path.endsWith("/interrupt")) {
      interruptRequests.push({ method, path })
      return Promise.resolve(
        path.endsWith(
          `/conversations/${conversationId}/turns/${turnId}/interrupt`
        )
          ? envelope({ code: RUNNER_TURN_INTERRUPT_REQUESTED })
          : new Response(null, { status: 404 })
      )
    }
    if (method === "POST" && path.endsWith("/turns")) {
      turnStartRequests.push({ method, path })
      return Promise.resolve(
        path.endsWith(`/conversations/${conversationId}/turns`)
          ? envelope({ turn_id: turnId, accepted: true, status: "starting" })
          : new Response(null, { status: 404 })
      )
    }
    if (path.endsWith(`/conversations/${conversationId}`)) {
      const status = completed ? "completed" : failed ? "failed" : "running"
      const turn = {
        id: turnId,
        status,
        collaboration_mode: "default",
        started_at: startedAt,
        ...(completed
          ? { completed_at: completedAt }
          : failed
            ? { completed_at: failedAt }
            : {}),
      }
      return Promise.resolve(
        envelope({
          project_id: null,
          id: conversationId,
          title: "本地运行任务",
          archived: false,
          execution_status: status,
          updated_at: startedAt,
          messages: [
            {
              id: "message-exhausted-stream",
              role: "user",
              turn_id: turnId,
              content: "继续处理这个任务",
              created_at: startedAt,
            },
            ...(completed
              ? [
                  {
                    id: "message-terminal-assistant",
                    role: "assistant",
                    turn_id: turnId,
                    content: "任务已完成。",
                    created_at: completedAt,
                  },
                ]
              : []),
          ],
          turns: [turn],
          running_turn: status === "running" ? turn : null,
          events: completed
            ? []
            : [
                {
                  id: "60000000-0000-4000-8000-000000000021",
                  conversation_id: conversationId,
                  turn_id: turnId,
                  sse_event_id: `${conversationId}:1`,
                  sequence_no: 1,
                  event_type: "error",
                  visibility: "user_collapsed",
                  created_at: startedAt,
                  payload: {
                    schema_version: 2,
                    source: "codex_app_server",
                    method: "error",
                    params: {
                      threadId: "native-thread",
                      turnId: "native-turn",
                      willRetry: true,
                      error: {
                        message: "Reconnecting... 5/5",
                        codexErrorInfo: {
                          responseStreamDisconnected: { httpStatusCode: null },
                        },
                      },
                    },
                  },
                },
              ],
          pending_requests: [],
          attachments: [],
          artifacts: [],
        })
      )
    }
    return Promise.resolve(new Response(null, { status: 404 }))
  })
  vi.stubGlobal("fetch", fetchMock)
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
  render(
    <MemoryRouter initialEntries={[`/conversations/${conversationId}`]}>
      <QueryClientProvider client={queryClient}>
        <Routes>
          <Route
            path="/conversations/:conversationId"
            element={<ConversationPage conversationId={conversationId} />}
          />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>
  )
  return {
    turnId,
    interruptRequests,
    turnStartRequests,
    failTurn: async () => {
      failed = true
      await queryClient.invalidateQueries({
        queryKey: ["conversation", conversationId],
        exact: true,
      })
    },
  }
}

function renderTerminalTask() {
  return renderCloudTurn({ completed: true })
}

function conversation(id: string, title: string) {
  return {
    project_id: null,
    id,
    title,
    archived: true,
    archive_status: "archived",
    updated_at: "2026-07-11T00:00:00.000Z",
  }
}

function renderArchivedConversations() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })

  return render(
    <MemoryRouter initialEntries={["/archived"]}>
      <QueryClientProvider client={queryClient}>
        <ArchivedConversationListPage />
      </QueryClientProvider>
    </MemoryRouter>
  )
}

function ConversationPageWithNewTaskShortcut() {
  const navigate = useNavigate()

  return (
    <>
      <button type="button" onClick={() => navigate("/conversations/new")}>
        测试新建任务
      </button>
      <ConversationPage />
    </>
  )
}

describe("archived conversation pagination", () => {
  it("keeps the development and testing indicators on archived task titles", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          envelope({
            items: [
              {
                ...conversation("builder", "Archived builder"),
                application_development_role: "development",
              },
              {
                ...conversation("preview", "Archived preview"),
                application_development_role: "preview",
              },
            ],
            next_cursor: null,
          })
        )
      )
    )
    renderArchivedConversations()
    for (const [title, label] of [
      ["Archived builder", "应用开发任务"],
      ["Archived preview", "应用调试对话"],
    ]) {
      const icon = await screen.findByRole("img", { name: label })
      expect(icon.closest('[role="listitem"]')).toHaveTextContent(title!)
      expect(
        icon.compareDocumentPosition(screen.getByText(title!)) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
    }
  })

  beforeEach(async () => {
    setAccessToken("archived-conversations-access-token")
    await i18n.changeLanguage("zh-CN")
  })

  afterEach(() => {
    authMock.runningMessageAction = "queue"
    authMock.isAdmin = false
    cleanup()
    setAccessToken(null)
    vi.unstubAllGlobals()
  })

  it("omits the attribution mark from new and existing tasks", async () => {
    const interaction = userEvent.setup()
    renderPrewarmPage()
    await screen.findByRole("textbox", { name: "任务输入框" })
    expect(
      screen.queryByRole("link", { name: "Powered by LinkSense" })
    ).not.toBeInTheDocument()
    await interaction.click(
      screen.getByRole("button", { name: "测试切换已有任务" })
    )

    await screen.findByRole("textbox", { name: "任务输入框" })
    expect(
      screen.queryByRole("link", { name: "Powered by LinkSense" })
    ).not.toBeInTheDocument()
  })

  it("prewarms again when the empty composer starts another new task", async () => {
    const fixture = renderPrewarmPage()
    await waitFor(() => expect(fixture.prewarms).toHaveLength(1))
    await fixture.resolvePrewarm(0, "71000000-0000-4000-8000-000000000001")
    const interaction = userEvent.setup()
    await interaction.type(
      await screen.findByRole("textbox", { name: "任务输入框" }),
      "/"
    )
    await interaction.click(screen.getByRole("option", { name: /新建任务/ }))

    await waitFor(() => expect(fixture.prewarms).toHaveLength(2))
    expect(fixture.prewarms[1]?.body).toEqual({ collaboration_mode: "default" })
  })

  it("keeps the first administrator's draft and waits for Agent selection before creating or prewarming a task", async () => {
    authMock.isAdmin = true
    const fixture = renderPrewarmPage("codex", "codex", true)
    const user = userEvent.setup()
    const input = await screen.findByRole("textbox", { name: "任务输入框" })
    await screen.findByRole("button", { name: "选择模型与推理强度" })
    await user.type(input, "起草一份任务总结{Enter}")

    expect(input).toHaveValue("起草一份任务总结")
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled()
    expect(
      within(screen.getByRole("banner")).queryByRole("img", {
        name: /会话 Agent/,
      })
    ).toBeNull()
    const overview = await screen.findByRole("region", {
      name: i18n.t("conversation.taskOverview.title"),
    })
    expect(
      within(overview).queryByRole("img", { name: /会话 Agent/u })
    ).not.toBeInTheDocument()
    expect(fixture.prewarms).toHaveLength(0)
    expect(fixture.createdBodies).toHaveLength(0)
    expect(screen.getByRole("link", { name: "去选择" })).toHaveAttribute(
      "href",
      "/admin/default-agent"
    )
    await user.clear(input)
    await user.type(input, "/")
    for (const name of [/新建任务/, /应用列表/]) {
      expect(screen.getByRole("option", { name })).toHaveAttribute(
        "aria-disabled",
        "true"
      )
    }
  })

  it("keeps an existing task usable while slash commands that create tasks await the first Agent selection", async () => {
    renderPrewarmPage("codex", "codex", true)
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "测试切换已有任务" }))
    await screen.findByRole("heading", { name: "已有任务" })
    const input = await screen.findByRole("textbox", { name: "任务输入框" })
    await user.type(input, "继续")
    expect(screen.getByRole("button", { name: "发送" })).toBeEnabled()
    await user.clear(input)
    await user.type(input, "/")
    for (const name of [/新建任务/, /应用列表/]) {
      expect(screen.getByRole("option", { name })).toHaveAttribute(
        "aria-disabled",
        "true"
      )
    }
  })

  it("explains to members who can unblock their first task", async () => {
    renderPrewarmPage("codex", "codex", true)

    expect(
      await screen.findByText("请等待管理员选择默认 Agent 后再创建任务。")
    ).toBeVisible()
    expect(screen.queryByRole("link", { name: "去选择" })).toBeNull()
  })

  it("does not show the conversation Agent badge in the task header", async () => {
    renderPrewarmPage("codex", "pi")
    const user = userEvent.setup()
    const expectNoAgentBadge = async () => {
      const banner = within(await screen.findByRole("banner"))
      expect(
        banner.queryByRole("img", { name: /会话 Agent/ })
      ).not.toBeInTheDocument()
    }
    await expectNoAgentBadge()
    await user.click(screen.getByRole("button", { name: "测试切换已有任务" }))
    await screen.findByRole("heading", { name: "已有任务" })
    await expectNoAgentBadge()
    await user.click(screen.getByRole("button", { name: "测试切换新任务" }))
    await expectNoAgentBadge()
  })

  it.each(["pi", "dsh", "claude", "ai-sdk"] as const)(
    "shows the effective effort for a new %s task and filters unsupported ultra in an existing Codex task",
    async (harness) => {
      const preference = modelPreference()
      preference.selected_reasoning_effort = "ultra"
      preference.models[0]!.supported_reasoning_efforts = ["medium", "high", "ultra"]
      renderPrewarmPage(harness, "codex", false, preference)
      const user = userEvent.setup()
      const openPicker = () => user.click(
        screen.getByRole("button", { name: "选择模型与推理强度" })
      )
      expect(await screen.findByRole("button", { name: "选择模型与推理强度" })).toHaveTextContent("中")
      await openPicker()
      const alternativePicker = await screen.findByRole("dialog", { name: "选择模型与推理强度" })
      expect(alternativePicker.querySelectorAll("[data-reasoning-effort-point]")).toHaveLength(2)
      await user.keyboard("{Escape}")
      await user.click(screen.getByRole("button", { name: "测试切换已有任务" }))
      await screen.findByRole("heading", { name: "已有任务" })
      expect(screen.getByRole("button", { name: "选择模型与推理强度" })).toHaveTextContent("中")
      await openPicker()
      const codexPicker = await screen.findByRole("dialog", { name: "选择模型与推理强度" })
      expect(codexPicker.querySelectorAll("[data-reasoning-effort-point]")).toHaveLength(2)
    }
  )

  it("updates the effort when navigating from Pi to Claude with a saved minimal preference", async () => {
    const preference = modelPreference()
    preference.selected_reasoning_effort = "minimal"
    preference.models = preference.models.map((model) => ({
      ...model,
      supported_reasoning_efforts: ["minimal", "medium", "high"],
    }))
    renderPrewarmPage("pi", "claude", false, preference)
    const user = userEvent.setup()
    const openPicker = async () => {
      await user.click(await screen.findByRole("button", { name: "选择模型与推理强度" }))
      const picker = await screen.findByRole("dialog", { name: "选择模型与推理强度" })
      return picker.querySelectorAll("[data-reasoning-effort-point]")
    }
    expect(await openPicker()).toHaveLength(3)
    await user.keyboard("{Escape}")
    await user.click(screen.getByRole("button", { name: "测试切换已有任务" }))
    await screen.findByRole("heading", { name: "已有任务" })
    expect(await openPicker()).toHaveLength(2)
  })

  it("filters efforts using the persisted Agent when the system default is Codex", async () => {
    const preference = modelPreference()
    preference.selected_reasoning_effort = "ultra"
    preference.models[0]!.supported_reasoning_efforts = ["medium", "high", "ultra"]
    renderPrewarmPage("codex", "dsh", false, preference)
    const user = userEvent.setup()
    expect(await screen.findByRole("button", { name: "选择模型与推理强度" })).toHaveTextContent("中")
    await user.click(screen.getByRole("button", { name: "测试切换已有任务" }))
    const picker = await screen.findByRole("button", { name: "选择模型与推理强度" })
    expect(picker).toHaveTextContent("中")
    await user.click(picker)
    const options = await screen.findByRole("dialog", { name: "选择模型与推理强度" })
    expect(options.querySelectorAll("[data-reasoning-effort-point]")).toHaveLength(2)
  })

  it("lets users explicitly choose a compatible model when the saved and default model only offers ultra", async () => {
    const preference = modelPreference()
    preference.selected_reasoning_effort = "ultra"
    preference.models = [{
      id: "model-a",
      display_name: "Model A",
      enabled: true,
      supported_reasoning_efforts: ["ultra"],
      default_reasoning_effort: "ultra",
    }, {
      id: "model-b",
      display_name: "Model B",
      enabled: true,
      supported_reasoning_efforts: ["medium"],
      default_reasoning_effort: "medium",
    }]
    const fixture = renderPrewarmPage("pi", "codex", false, preference)
    const user = userEvent.setup()
    await user.type(await screen.findByRole("textbox", { name: "任务输入框" }), "Question")
    const picker = await screen.findByRole("button", { name: "选择模型与推理强度" })
    expect(picker).not.toHaveTextContent("Model A")
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled()
    await user.click(picker)
    await user.click(await screen.findByRole("button", { name: "模型" }))
    expect(screen.queryByRole("menuitemradio", { name: "Model A" })).not.toBeInTheDocument()
    await user.click(await screen.findByRole("menuitemradio", { name: "Model B" }))
    expect(fixture.modelPreferenceUpdates).toEqual([{
      selected_model: "model-b",
      selected_reasoning_effort: "medium",
    }])
    await waitFor(() => expect(screen.getByRole("button", { name: "发送" })).toBeEnabled())
  })

  it.each([["dsh", "ultra"], ["claude", "minimal"]] as const)(
    "disables sending when %s has no compatible model and every model only offers %s",
    async (harness, effort) => {
      const preference = modelPreference()
      preference.selected_reasoning_effort = effort
      preference.models = preference.models.map((model) => ({
        ...model,
        supported_reasoning_efforts: [effort],
        default_reasoning_effort: effort,
      }))
      renderPrewarmPage(harness, "codex", false, preference)
      const user = userEvent.setup()
      await user.type(await screen.findByRole("textbox", { name: "任务输入框" }), "Question")
      expect(await screen.findByRole("button", { name: "当前 Agent 没有可用模型" })).toBeDisabled()
      expect(screen.getByRole("button", { name: "发送" })).toBeDisabled()
    }
  )

  it.each(["pi", "dsh", "claude", "ai-sdk"] as const)(
    "fills and focuses the composer from a starter prompt for %s",
    async (harness) => {
      renderPrewarmPage(harness)
      const user = userEvent.setup()
      const suggestions = screen.getByRole("group", { name: "常见任务建议" })
      await user.click(
        within(suggestions).getByRole("button", {
          name: new RegExp(i18n.t("conversation.starterQuestions.analyzeFile.title")),
        })
      )
      const input = await screen.findByRole("textbox", { name: "任务输入框" })
      expect(input).toHaveValue(
        i18n.t("conversation.starterQuestions.analyzeFile.prompt")
      )
      await waitFor(() => expect(input).toHaveFocus())
    }
  )

  it.each(["pi", "dsh", "claude", "ai-sdk"] as const)(
    "reuses the reserved workspace for a new %s task in Plan mode without stale priorities",
    async (harness) => {
      seedLocalDraft("new", {
        input: "整理实施步骤",
        capabilityIds: ["70000000-0000-4000-8000-000000000001"],
      })
      const fixture = renderPrewarmPage(harness)
      const interaction = userEvent.setup()
      const reserved = "71000000-0000-4000-8000-000000000001"
      await waitFor(() => expect(fixture.prewarms).toHaveLength(1))
      await fixture.resolvePrewarm(0, reserved)
      await interaction.click(
        await screen.findByRole("button", { name: "添加内容" })
      )
      expect(
        screen.getByRole("option", { name: i18n.t("conversation.skillGroup") })
      ).toBeVisible()
      expect(
        screen.queryByRole("option", { name: i18n.t("taskReferences.title") })
      ).toBeNull()
      await interaction.click(screen.getByRole("option", { name: /计划模式/ }))
      expect(screen.getByRole("button", { name: "退出计划模式" })).toBeVisible()
      await interaction.click(screen.getByRole("button", { name: "发送" }))
      await waitFor(() =>
        expect(fixture.turnStartBodies).toEqual([
          {
            input_text: "整理实施步骤",
            priority_capability_ids: [],
            knowledge_base_ids: [],
            idempotency_key: expect.any(String),
            collaboration_mode: "plan",
          },
        ])
      )
      expect(fixture.createdBodies).toEqual([
        { project_id: null, collaboration_mode: "plan", prewarmed_conversation_id: reserved },
      ])
      expect(fixture.prewarms.map(({ body }) => body)).toContainEqual({
        conversation_id: reserved,
        collaboration_mode: "plan",
      })
    }
  )

  it.each(["pi", "dsh", "claude", "ai-sdk"] as const)(
    "sends /compact as an ordinary new %s prompt and strips Codex-only draft context",
    async (harness) => {
      seedLocalDraft("new", {
        input: "/compact",
        capabilityIds: ["70000000-0000-4000-8000-000000000001"],
        knowledgeBaseIds: ["71000000-0000-4000-8000-000000000001"],
        taskReferences: [
          { id: "72000000-0000-4000-8000-000000000001", title: "Earlier task" },
        ],
      })
      const fixture = renderPrewarmPage(harness)
      const interaction = userEvent.setup()
      const input = await screen.findByRole("textbox", { name: "任务输入框" })
      // The task menu must not intercept unsupported commands.
      expect(
        screen.getByRole("button", { name: "添加内容" })
      ).toBeInTheDocument()
      expect(screen.queryByLabelText("添加附件")).not.toBeNull()
      expect(input).toHaveValue("/compact")
      expect(screen.queryByRole("listbox")).toBeNull()
      await interaction.click(input)
      await interaction.keyboard("{Enter}")

      await waitFor(() =>
        expect(fixture.turnStartBodies).toEqual([
          {
            input_text: "/compact",
            priority_capability_ids: [],
            // Neither the saved priority nor the knowledge base is available.
            knowledge_base_ids: [],
            idempotency_key: expect.any(String),
            collaboration_mode: "default",
          },
        ])
      )
      expect(fixture.prewarms[0]?.body).toEqual({ collaboration_mode: "default" })
      expect(fixture.createdBodies).toEqual([{ collaboration_mode: "default", project_id: null }])
    }
  )

  it.each([
    ["pi", "codex"],
    ["codex", "pi"],
  ] as const)(
    "uses a saved %s task's capabilities independently of the %s default",
    async (storedHarness, defaultHarness) => {
      const fixture = renderPrewarmPage(defaultHarness, storedHarness)
      const interaction = userEvent.setup()
      await waitFor(() => expect(fixture.prewarms).toHaveLength(1))
      await interaction.click(
        screen.getByRole("button", { name: "测试切换已有任务" })
      )
      await screen.findByRole("textbox", { name: "任务输入框" })

      expect(screen.getByRole("button", { name: "添加内容" })).toBeVisible()
      await waitFor(() =>
        expect(fixture.prewarms.map(({ body }) => body)).toContainEqual({
          conversation_id: "existing-prewarm-task",
          collaboration_mode: "default",
        })
      )
    }
  )

  it("keeps the current new-task reservation when an earlier page replies late", async () => {
    const fixture = renderPrewarmPage()
    const interaction = userEvent.setup()
    await waitFor(() => expect(fixture.prewarms).toHaveLength(1))
    await interaction.click(
      screen.getByRole("button", { name: "测试切换已有任务" })
    )
    await waitFor(() => expect(fixture.prewarms).toHaveLength(2))
    await interaction.click(
      screen.getByRole("button", { name: "测试切换新任务" })
    )
    await waitFor(() => expect(fixture.prewarms).toHaveLength(3))
    const current = "71000000-0000-4000-8000-000000000002"
    await fixture.resolvePrewarm(2, current)
    await fixture.resolvePrewarm(0, "71000000-0000-4000-8000-000000000001")
    await interaction.type(
      await screen.findByRole("textbox", { name: "任务输入框" }),
      "只回复 OK"
    )
    await interaction.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() =>
      expect(fixture.createdBodies).toEqual([
        {
          collaboration_mode: "default",
          prewarmed_conversation_id: current,
          project_id: null,
        },
      ])
    )
  })

  it.each([
    {
      name: "没有数据",
      page: { items: [], next_cursor: null },
      expectedContent: /没有已归档/,
      expectedSummary: "0 个任务",
      showsArchivedActions: false,
    },
    {
      name: "数据只有一页",
      page: {
        items: [conversation("conversation-1", "一页内的对话")],
        next_cursor: null,
      },
      expectedContent: "一页内的对话",
      expectedSummary: "1 个任务",
      showsArchivedActions: true,
    },
  ])(
    "$name时不显示分页操作",
    async ({
      page,
      expectedContent,
      expectedSummary,
      showsArchivedActions,
    }) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(() => Promise.resolve(envelope(page)))
      )

      renderArchivedConversations()

      expect(await screen.findByText(expectedContent)).toBeVisible()
      expect(screen.getByText(expectedSummary)).toBeVisible()
      expect(
        screen.queryByRole("button", { name: "上一页" })
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole("button", { name: "下一页" })
      ).not.toBeInTheDocument()
      expect(
        screen.getByRole("textbox", {
          name: "搜索已归档任务的标题、消息或附件…",
        })
      ).toBeVisible()
      expect(
        screen.queryByRole("button", { name: "搜索" })
      ).not.toBeInTheDocument()
      const clearButton = screen.queryByRole("button", { name: "清除全部" })
      if (showsArchivedActions) {
        expect(clearButton).toBeVisible()
      } else {
        expect(clearButton).not.toBeInTheDocument()
      }
    }
  )

  it("在页面内搜索归档任务，并把排序与项目筛选传给完整列表查询", async () => {
    const projectId = "80000000-0000-4000-8000-000000000001"
    const requestedConversationUrls: URL[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = new URL(String(input), window.location.origin)
        if (url.pathname === "/api/v1/projects") {
          return Promise.resolve(
            envelope([
              {
                id: projectId,
                name: "产品项目",
                icon: "folder",
                color: "default",
                created_at: "2026-07-11T00:00:00.000Z",
                updated_at: "2026-07-11T00:00:00.000Z",
              },
            ])
          )
        }
        requestedConversationUrls.push(url)
        const filtered = url.searchParams.get("search") === "会议"
        return Promise.resolve(
          envelope({
            items: [
              conversation(
                filtered ? "conversation-filtered" : "conversation-all",
                filtered ? "会议纪要" : "全部归档任务"
              ),
            ],
            next_cursor: null,
          })
        )
      })
    )
    const interaction = userEvent.setup()

    renderArchivedConversations()

    expect(await screen.findByText("全部归档任务")).toBeVisible()
    const searchInput = screen.getByRole("textbox", {
      name: "搜索已归档任务的标题、消息或附件…",
    })
    await interaction.type(searchInput, "会议")

    expect(await screen.findByText("会议纪要")).toBeVisible()
    expect(screen.queryByText("全部归档任务")).not.toBeInTheDocument()
    expect(
      requestedConversationUrls.some(
        (url) =>
          url.searchParams.get("archived") === "true" &&
          url.searchParams.get("search") === "会议"
      )
    ).toBe(true)
    expect(
      screen.queryByRole("dialog", { name: "搜索" })
    ).not.toBeInTheDocument()

    await interaction.click(
      screen.getByRole("combobox", { name: "归档任务排序" })
    )
    await interaction.click(
      await screen.findByRole("option", { name: "最早更新" })
    )
    await interaction.click(
      screen.getByRole("combobox", { name: "按项目筛选" })
    )
    await interaction.click(
      await screen.findByRole("option", { name: "产品项目" })
    )

    await waitFor(() =>
      expect(
        requestedConversationUrls.some(
          (url) =>
            url.searchParams.get("search") === "会议" &&
            url.searchParams.get("sort") === "updated_asc" &&
            url.searchParams.get("project_id") === projectId
        )
      ).toBe(true)
    )
  })

  it("将全部归档任务放在同一卡片中并用分隔线分组", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          envelope({
            items: [
              conversation("conversation-1", "优化测试主管面试评语"),
              conversation("conversation-2", "写文章"),
              conversation("conversation-3", "排查 Docker Compose 启动失败"),
            ],
            next_cursor: null,
            total_count: 3,
          })
        )
      )
    )

    renderArchivedConversations()

    const list = await screen.findByRole("list", { name: "已归档任务" })
    expect(list).toHaveAttribute("data-slot", "card")
    expect(within(list).getAllByRole("listitem")).toHaveLength(3)
    expect(list.querySelectorAll('[data-slot="separator"]')).toHaveLength(2)
    expect(within(list).queryByRole("link")).not.toBeInTheDocument()
    expect(
      within(list).getAllByRole("button", { name: /取消归档任务/u })
    ).toHaveLength(3)
  })

  it("warns that deleting an archived development task also removes its tests", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        envelope({
          items: [
            {
              ...conversation("development-1", "开发应用"),
              application_development_role: "development",
            },
          ],
          next_cursor: null,
        })
      )
    )
    renderArchivedConversations()
    await userEvent.click(
      await screen.findByRole("button", { name: /删除任务.*开发应用/u })
    )
    expect(
      await screen.findByText(
        i18n.t("applicationDevelopment.tests.deleteDevelopmentHint")
      )
    ).toBeVisible()
  })

  it("有多页数据时显示分页操作，并在最后一页保留返回入口", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = new URL(String(input), window.location.origin)
        const page = url.searchParams.has("cursor")
          ? {
              items: [conversation("conversation-2", "第二页对话")],
              next_cursor: null,
            }
          : {
              items: [conversation("conversation-1", "第一页对话")],
              next_cursor: "cursor-2",
            }
        return Promise.resolve(envelope(page))
      })
    )
    const interaction = userEvent.setup()

    renderArchivedConversations()

    expect(await screen.findByText("第一页对话")).toBeVisible()
    expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled()
    const nextButton = screen.getByRole("button", { name: "下一页" })
    expect(nextButton).toBeEnabled()

    await interaction.click(nextButton)

    expect(await screen.findByText("第二页对话")).toBeVisible()
    expect(screen.getByRole("button", { name: "上一页" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled()
  })
})

describe("conversation file downloads", () => {
  afterEach(() => {
    cleanup()
    setAccessToken(null)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each([
    { entry: "artifact", bodyResult: "completed" },
    { entry: "artifact", bodyResult: "failed" },
    { entry: "source preview", bodyResult: "completed" },
    { entry: "source preview", bodyResult: "failed" },
  ] as const)(
    "keeps a $bodyResult $entry download from the previous login silent and reports a current failure on retry",
    async ({ entry, bodyResult }) => {
      setAccessToken("test-account-a")
      await i18n.changeLanguage("zh-CN")
      const conversationId = "conversation-download"
      const route = `/conversations/${conversationId}`
      const artifact = {
        id: "artifact-1",
        filename: "report.mp3",
        mime_type: "audio/mpeg",
        kind: "artifact",
        downloadable: true,
      }
      const artifactPath = `/api/v1${route}/files/${artifact.id}`
      const pendingBody = createDeferred<Blob>()
      const response = new Response()
      const readBody = vi
        .spyOn(response, "blob")
        .mockReturnValue(pendingBody.promise)
      const requestFile = vi
        .fn<() => Promise<Response>>()
        .mockResolvedValueOnce(response)
        .mockResolvedValueOnce(errorEnvelope(404, "ARTIFACT_NOT_FOUND"))
      const createObjectURL = vi.fn(() => "blob:conversation-download")
      vi.stubGlobal(
        "URL",
        class extends URL {
          static createObjectURL = createObjectURL
          static revokeObjectURL = vi.fn()
        }
      )
      const notifyError = vi.spyOn(notify, "error").mockReturnValue("error")
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const path = new URL(String(input), window.location.origin).pathname
          if (path === `${artifactPath}/download`) return requestFile()
          if (path === `${artifactPath}/preview`) {
            return envelope({
              url: "https://files.example.test/report.mp3",
              expires_at: "2999-01-01T00:00:00.000Z",
            })
          }
          if (path === `/api/v1${route}`) {
            return envelope({
              id: conversationId,
              project_id: null,
              title: "报告任务",
              updated_at: "2026-09-08T00:00:00.000Z",
              execution_status: "idle",
              messages: [
                {
                  id: "message-1",
                  role: "assistant",
                  content: "报告已生成。",
                  artifacts: [artifact],
                },
              ],
            })
          }
          if (path.endsWith("/model-preference"))
            return envelope(modelPreference())
          if (path.endsWith("/events")) {
            return new Response("", {
              headers: { "content-type": "text/event-stream" },
            })
          }
          return envelope({ items: [], next_cursor: null })
        })
      )
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      })
      render(
        <MemoryRouter initialEntries={[route]}>
          <QueryClientProvider client={queryClient}>
            <Routes>
              <Route
                path="/conversations/:conversationId"
                element={<ConversationPage />}
              />
            </Routes>
          </QueryClientProvider>
        </MemoryRouter>
      )
      const interaction = userEvent.setup()
      const reply = await screen.findByRole("article", { name: "助手回复" })
      let download: HTMLElement
      if (entry === "source preview") {
        await interaction.click(
          within(reply).getByRole("button", { name: /预览文件 report\.mp3/u })
        )
        download = await screen.findByRole("button", {
          name: "下载文档 report.mp3",
        })
      } else {
        download = within(reply).getByRole("button", { name: "下载 report.mp3" })
      }
      await interaction.click(download)
      await waitFor(() => expect(readBody).toHaveBeenCalledOnce())

      await act(async () => {
        beginLoginSession()
        setAccessToken("test-account-b")
        if (bodyResult === "failed") {
          pendingBody.reject(new Error("File body read failed"))
        } else {
          pendingBody.resolve(new Blob(["old file"]))
        }
      })
      expect(createObjectURL).not.toHaveBeenCalled()
      expect(notifyError).not.toHaveBeenCalled()

      await interaction.click(download)
      await waitFor(() =>
        expect(notifyError).toHaveBeenCalledExactlyOnceWith("未找到该产物。", {
          id: "conversation-file-download-error",
        })
      )
      expect(requestFile).toHaveBeenCalledTimes(2)
      expect(createObjectURL).not.toHaveBeenCalled()
    }
  )
})

describe("existing task actions", () => {
  const id = "71000000-0000-4000-8000-000000000001"
  const completedTurnId = "40000000-0000-4000-8000-000000000001"
  const projectId = "31000000-0000-4000-8000-000000000001"
  const endpoint = `/conversations/${id}`
  const updatedAt = "2026-11-20T00:00:00.000Z"

  function renderExistingTask({
    windowSize = 128_000,
    running = false,
    eventStream,
    harness = "codex",
    status = running ? "running" : "completed",
    mode = "default",
    previousMode = mode,
    taskKind = "turn",
    usageAvailable = true,
    pausedGoal = false,
    contextUsage,
    initialPath = endpoint,
    catalogWindow = 128_000,
    otherCatalogWindow,
    catalogResponse,
    fixedApplication = false,
  }: {
    windowSize?: number | null
    running?: boolean
    eventStream?: ReadableStream<Uint8Array>
    harness?: AiHarnessKind
    status?: "running" | "completed" | "failed" | "interrupted"
    mode?: "default" | "plan"
    previousMode?: "default" | "plan"
    taskKind?: "turn" | "compact"
    usageAvailable?: boolean
    pausedGoal?: boolean
    contextUsage?: Conversation["model_context_usage"]
    initialPath?: string
    catalogWindow?: number | null
    otherCatalogWindow?: number
    catalogResponse?: Promise<Response>
    fixedApplication?: boolean | "interactive"
  } = {}) {
    let currentProjectId: string | null = projectId
    const application = fixedApplication
      ? {
          id: "50000000-0000-4000-8000-000000000001",
          name: "Fixed model application",
          ...(fixedApplication === "interactive" ? { kind: "interactive" } : {}),
        }
      : undefined
    const turn = {
      id: completedTurnId,
      status,
      collaboration_mode: previousMode,
      task_kind: taskKind,
      started_at: updatedAt,
    }
    const detail = {
      id,
      title: "Existing task",
      ai_harness: harness,
      application,
      collaboration_mode: mode,
      goal: pausedGoal
        ? {
            thread_id: id,
            status: "paused",
            objective: "Finish the report",
            tokens_used: 10,
            token_budget: null,
            time_used_seconds: 2,
            created_at: updatedAt,
            updated_at: updatedAt,
          }
        : null,
      archived: false,
      updated_at: updatedAt,
      execution_status: running ? "running" : "idle",
      messages: [
        {
          id: "message-1",
          role: "user",
          content: "Earlier prompt",
          turn_id: completedTurnId,
          created_at: updatedAt,
        },
      ],
      turns: [turn],
      running_turn: running ? turn : null,
      model_context_usage: usageAvailable
        ? (contextUsage ?? {
            used_tokens: 10_000,
            model_context_window: windowSize,
            updated_at: updatedAt,
          })
        : null,
    }
    const preference = modelPreference()
    const [catalogModel] = preference.models
    const compact = vi.fn(() =>
      envelope({
        accepted: true,
        turn_id: "40000000-0000-4000-8000-000000000002",
        status: "starting",
      })
    )
    const patch = vi.fn<(body: unknown) => void>()
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), window.location.origin).pathname
        if (path.endsWith(`${endpoint}/compact`)) return compact()
        if (path.endsWith(`${endpoint}/turns`) && init?.method === "POST") {
          return envelope({
            accepted: true,
            turn_id: "40000000-0000-4000-8000-000000000002",
            status: "starting",
          })
        }
        if (path.endsWith(endpoint)) {
          if (init?.method === "PATCH") {
            patch(JSON.parse(String(init.body)))
            currentProjectId = null
          }
          return envelope({ ...detail, project_id: currentProjectId })
        }
        if (path.endsWith("/events"))
          return new Response(eventStream ?? "", {
            headers: { "content-type": "text/event-stream" },
          })
        if (application && path.endsWith(`/applications/${application.id}`)) {
          return envelope({
            ...application,
            owner: { id, name: "Application owner" },
            icon: { type: "preset", preset: "bot" },
            description: null,
            instructions: null,
            model: "model-b",
            reasoning_effort: "medium",
            status: "active",
            is_owner: true,
            can_manage: true,
            access_source: "owner",
            capability_count: 0,
            knowledge_base_count: 0,
            mcp_server_count: 0,
            dependencies_available: true,
            capabilities: [],
            knowledge_bases: [],
            mcp_servers: [],
            created_at: updatedAt,
            updated_at: updatedAt,
          })
        }
        if (path.endsWith("/model-preference")) {
          if (catalogResponse) return catalogResponse
          if (init?.method === "PUT") {
            const selection = updateModelPreferenceSchema.parse(
              JSON.parse(String(init.body))
            )
            preference.selected_model = selection.selected_model
            preference.selected_reasoning_effort =
              selection.selected_reasoning_effort
          }
          return envelope({
            ...preference,
            models: [
              { ...catalogModel, context_window: catalogWindow },
              ...(otherCatalogWindow === undefined
                ? []
                : [
                    {
                      ...catalogModel,
                      id: "model-b",
                      display_name: "Model B",
                      context_window: otherCatalogWindow,
                    },
                  ]),
            ],
          })
        }
        return envelope({ items: [], next_cursor: null })
      })
    )
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    render(
      <MemoryRouter initialEntries={[initialPath]}>
        <QueryClientProvider client={queryClient}>
          <Routes>
            <Route
              path="/applications/:applicationId/run/:conversationId"
              element={<ConversationPage />}
            />
            <Route
              path="/conversations/:conversationId"
              element={<ConversationPage />}
            />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    )
    return { queryClient, compact, patch }
  }

  beforeEach(async () => {
    // Clear first so the access token is persisted alongside the in-memory
    // session; the account guard requires a consistent credential slot.
    window.localStorage.clear()
    setAccessToken("existing-task-test-token")
    await i18n.changeLanguage("zh-CN")
  })

  afterEach(() => {
    cleanup()
    setAccessToken(null)
    vi.unstubAllGlobals()
  })

  it("invalidates site deliveries when the site update completes on the conversation stream", async () => {
    const controller =
      createDeferred<ReadableStreamDefaultController<Uint8Array>>()
    const eventStream = new ReadableStream<Uint8Array>({
      start: controller.resolve,
    })
    const { queryClient } = renderExistingTask({ running: true, eventStream })
    await screen.findByRole("textbox", { name: "任务输入框" })
    const key = webSiteKeys.deliveries("user-1", id)
    queryClient.setQueryData(key, [])
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false)

    const event = {
      id: "72000000-0000-4000-8000-000000000001",
      conversation_id: id,
      turn_id: completedTurnId,
      sse_event_id: `${id}:1`,
      event_type: "item/completed",
      sequence_no: 1,
      visibility: "user_collapsed",
      created_at: updatedAt,
      payload: {
        schema_version: 2,
        source: "codex_app_server",
        method: "item/completed",
        params: {
          threadId: "site-update-thread",
          turnId: completedTurnId,
          item: {
            id: "site-update-item",
            type: "mcpToolCall",
            server: coreMcpServerKey,
            tool: "update_site",
            status: "completed",
          },
        },
      },
    }
    const stream = await controller.promise
    await act(async () => {
      stream.enqueue(
        new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)
      )
    })
    await waitFor(() =>
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true)
    )
  })

  it("sends /compact as an ordinary Pi prompt without exposing a compact command", async () => {
    const { compact } = renderExistingTask({ harness: "pi" })
    const interaction = userEvent.setup()
    const composer = await screen.findByRole("textbox", {
      name: "任务输入框",
    })
    await interaction.type(composer, "/compact")
    expect(screen.queryByRole("listbox")).toBeNull()
    await interaction.keyboard("{Enter}")
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(
            ([url, init]) =>
              String(url).endsWith("/turns") && init?.method === "POST"
          )
      ).toBe(true)
    )
    expect(compact).not.toHaveBeenCalled()
  })

  it.each(["codex", "pi", "dsh", "claude", "ai-sdk"] as const)("hides manual compaction in the %s overview", async (harness) => {
    renderExistingTask({ harness })
    const overview = await screen.findByRole("region", {
      name: i18n.t("conversation.taskOverview.title"),
    })
    expect(
      within(overview).queryByRole("button", {
        name: i18n.t("conversation.taskOverview.compactSession"),
      })
    ).not.toBeInTheDocument()
    if (harness !== "codex") {
      expect(within(overview).queryByText(/自动压缩/)).not.toBeInTheDocument()
    }
  })

  it("uses the model catalog window for the overview when the usage window is missing", async () => {
    renderExistingTask({ windowSize: null })
    const overview = await screen.findByRole("region", {
      name: i18n.t("conversation.taskOverview.title"),
    })
    expect(within(overview).getByText("8% 已用")).toBeVisible()
  })

  it.each([
    {
      task: "a new task",
      initialPath: "/conversations/new",
      harness: "codex",
      agent: "Codex",
    },
    { task: "an older task", initialPath: endpoint, harness: "pi", agent: "Pi" },
  ] as const)(
    "shows the Agent in the session rail of $task without usage",
    async ({ initialPath, harness, agent }) => {
      renderExistingTask({ initialPath, harness, usageAvailable: false })
      const overview = await screen.findByRole("region", {
        name: i18n.t("conversation.taskOverview.title"),
      })
      expect(
        within(overview).getByRole("img", {
          name: i18n.t("conversation.agentLabel", { agent }),
        })
      ).toBeVisible()
      expect(within(overview).queryByText(/% 已用/u)).not.toBeInTheDocument()
    }
  )

  it("uses the reported request model window after a different model is selected", async () => {
    const interaction = userEvent.setup()
    renderExistingTask({
      harness: "pi",
      catalogWindow: 200_000,
      otherCatalogWindow: 32_000,
      contextUsage: {
        model: "model-a",
        measurement_method: "provider",
        used_tokens: 52_000,
        model_context_window: null,
        updated_at: updatedAt,
        input_tokens: 40_000,
        cached_input_tokens: 10_000,
        output_tokens: 12_000,
        reasoning_output_tokens: 2_000,
      },
    })
    const overview = await screen.findByRole("region", {
      name: i18n.t("conversation.taskOverview.title"),
    })
    expect(await within(overview).findByText("26% 已用")).toBeVisible()
    expect(
      within(overview).getByRole("img", { name: "会话 Agent · Pi" })
    ).toBeInTheDocument()
    expect(
      within(overview).getByText(i18n.t("conversation.taskOverview.tokenInput"))
    ).toBeVisible()
    expect(
      within(overview).getByText(
        i18n.t("conversation.taskOverview.tokenCachedInput")
      )
    ).toBeVisible()
    const selector = screen.getByRole("button", {
      name: i18n.t("conversation.modelSelector"),
    })
    await interaction.click(selector)
    await interaction.click(
      screen.getByRole("button", { name: i18n.t("conversation.model") })
    )
    await interaction.click(
      await screen.findByRole("menuitemradio", { name: /Model B/u })
    )
    await interaction.keyboard("{Escape}")
    await waitFor(() => expect(selector).toHaveTextContent("Model B"))
    expect(within(overview).getByText("26% 已用")).toBeVisible()
    expect(within(overview).queryByText("163% 已用")).not.toBeInTheDocument()
    expect(within(overview).queryByText("Model A")).not.toBeInTheDocument()
    expect(
      within(overview).queryByText(i18n.t("usage.measurementMethods.provider"))
    ).not.toBeInTheDocument()
  })

  it.each([
    {
      reason: "the model has no configured window",
      catalogWindow: null,
      source: { model: "model-a", measurement_method: "estimated" },
    },
    {
      reason: "the measured model is out of the catalog",
      catalogWindow: 128_000,
      source: { model: "retired-model", measurement_method: "provider" },
    },
    {
      reason: "an older request snapshot has no model",
      catalogWindow: 128_000,
      source: {},
    },
  ] as const)(
    "shows known request tokens without a percent when $reason",
    async ({ catalogWindow, source }) => {
      renderExistingTask({
        harness: "pi",
        catalogWindow,
        contextUsage: {
          ...source,
          used_tokens: 52_000,
          model_context_window: null,
          updated_at: updatedAt,
          input_tokens: 40_000,
          cached_input_tokens: 0,
          output_tokens: 12_000,
          reasoning_output_tokens: 0,
        },
      })
      await screen.findByRole("button", {
        name: i18n.t("conversation.modelSelector"),
      })
      const overview = await screen.findByRole("region", {
        name: i18n.t("conversation.taskOverview.title"),
      })
      const context = within(
        within(overview).getByRole("region", {
          name: i18n.t("conversation.taskOverview.context"),
        })
      )
      expect(context.getByRole("img", { name: "会话 Agent · Pi" })).toBeVisible()
      expect(context.getByText(i18n.t("usage.totalTokens"))).toBeVisible()
      expect(context.getByText("52k")).toBeVisible()
      expect(
        context.getByText(i18n.t("conversation.taskOverview.tokenInput"))
      ).toBeVisible()
      expect(context.queryByText(/%/u)).not.toBeInTheDocument()
      expect(
        context.queryByText(i18n.t("conversation.taskOverview.freeSpace"))
      ).not.toBeInTheDocument()
      if ("measurement_method" in source) {
        expect(
          context.queryByText(
            i18n.t(`usage.measurementMethods.${source.measurement_method}`)
          )
        ).not.toBeInTheDocument()
      }
    }
  )

  it.each(["codex", "pi"] as const)(
    "keeps personal capabilities out of %s interactive application runs",
    async (harness) => {
      renderExistingTask({
        harness,
        fixedApplication: "interactive",
        initialPath: `/applications/50000000-0000-4000-8000-000000000001/run/${id}`,
      })
      const user = userEvent.setup()
      const input = await screen.findByRole("textbox", { name: "任务输入框" })
      await user.click(screen.getByRole("button", { name: "添加内容" }))
      expect(screen.getByRole("option", { name: "本地文件" })).toBeVisible()
      expect(screen.queryByRole("option", { name: /插件|Skill/ })).toBeNull()
      await user.keyboard("{Escape}")
      await user.type(input, "$")
      expect(screen.queryByLabelText("Skill 选择菜单")).toBeNull()
      await user.clear(input)
      await user.type(input, "/")
      expect(
        screen.queryByRole("option", { name: /插件列表|Skill 列表/ })
      ).toBeNull()
      expect(
        vi.mocked(window.fetch).mock.calls.some(([url]) =>
          String(url).includes("/api/v1/capabilities")
        )
      ).toBe(false)
    }
  )

  it("offers Plan mode for a saved Pi application without exposing personal capabilities or Goal mode", async () => {
    const { patch } = renderExistingTask({ harness: "pi", fixedApplication: true })
    const user = userEvent.setup()
    await user.click(await screen.findByRole("button", { name: "添加内容" }))
    expect(screen.queryByRole("option", { name: /目标/ })).toBeNull()
    expect(
      screen.queryByRole("option", { name: i18n.t("conversation.skillGroup") })
    ).toBeNull()
    await user.click(screen.getByRole("option", { name: /计划模式/ }))
    await waitFor(() =>
      expect(patch).toHaveBeenCalledExactlyOnceWith({ collaboration_mode: "plan" })
    )
  })

  it("uses the historical window for a fixed-model application without enabling selection", async () => {
    renderExistingTask({
      harness: "pi",
      fixedApplication: true,
      catalogWindow: 200_000,
      otherCatalogWindow: 32_000,
      contextUsage: {
        model: "model-a",
        measurement_method: "provider",
        used_tokens: 52_000,
        model_context_window: null,
        updated_at: updatedAt,
        input_tokens: 40_000,
        cached_input_tokens: 0,
        output_tokens: 12_000,
        reasoning_output_tokens: 0,
      },
    })
    const overview = await screen.findByRole("region", {
      name: i18n.t("conversation.taskOverview.title"),
    })
    expect(await within(overview).findByText("26% 已用")).toBeVisible()
    expect(within(overview).queryByText("Model A")).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: i18n.t("conversation.modelSelector") })
    ).not.toBeInTheDocument()
  })

  it.each([
    { state: "the context lookup is pending", pending: true },
    { state: "the account has no configured model preference", pending: false },
  ])(
    "sends a message with the fixed application model when $state",
    async ({ pending }) => {
      const interaction = userEvent.setup()
      const catalog = createDeferred<Response>()
      const { queryClient } = renderExistingTask({
        harness: "pi",
        fixedApplication: true,
        catalogResponse: catalog.promise,
        contextUsage: {
          model: "model-a",
          measurement_method: "provider",
          used_tokens: 52_000,
          model_context_window: null,
          updated_at: updatedAt,
        },
      })
      const catalogKey = ["me", "model-preference", id]
      await waitFor(() =>
        expect(queryClient.getQueryState(catalogKey)?.fetchStatus).toBe(
          "fetching"
        )
      )
      if (!pending) {
        catalog.resolve(
          envelope({
            configured: false,
            models: [],
            default_model: null,
            selected_model: null,
            selected_reasoning_effort: null,
          })
        )
        await waitFor(() =>
          expect(queryClient.getQueryState(catalogKey)?.status).toBe("success")
        )
      }
      const prompt = "Continue with the application's fixed model."
      await interaction.type(
        await screen.findByRole("textbox", { name: "任务输入框" }),
        prompt
      )
      const send = screen.getByRole("button", { name: "发送" })
      expect(send).toBeEnabled()
      await interaction.click(send)
      await waitFor(() => {
        const turnRequest = vi.mocked(fetch).mock.calls.find(
          ([url, options]) =>
            String(url).endsWith(`${endpoint}/turns`) &&
            options?.method === "POST"
        )
        expect(turnRequest).toBeDefined()
        expect(JSON.parse(String(turnRequest?.[1]?.body))).toMatchObject({
          input_text: prompt,
        })
      })
    }
  )

  it("moves an existing project task to the public workspace from the keyboard", async () => {
    const { patch } = renderExistingTask()
    const user = userEvent.setup()
    const actions = await screen.findByRole("button", {
      name: i18n.t("common.actions"),
    })
    actions.focus()
    await user.keyboard("{Enter}")
    const move = await screen.findByRole("menuitem", {
      name: "移至公共空间",
    })
    const rename = screen.getByRole("menuitem", {
      name: i18n.t("conversation.rename"),
    })
    await waitFor(() => expect(rename).toHaveFocus())
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}")
    expect(move).toHaveFocus()
    await user.keyboard("{Enter}")
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ project_id: null }))
    await user.click(actions)
    expect(
      screen.queryByRole("menuitem", { name: /公共空间/ })
    ).not.toBeInTheDocument()
  })

  it("keeps the Web composer usable when getting localStorage throws", async () => {
    const storage = vi
      .spyOn(window, "localStorage", "get")
      .mockImplementation(() => {
        throw new DOMException("Storage is unavailable", "SecurityError")
      })
    try {
      renderExistingTask()
      const editor = await screen.findByRole("textbox", {
        name: i18n.t("conversation.messageInput"),
      })
      await userEvent.setup().type(editor, "Unsaved text")
      expect(editor).toHaveValue("Unsaved text")
    } finally {
      storage.mockRestore()
    }
  })

  it("does not move a project task while its turn is running", async () => {
    const { patch } = renderExistingTask({ running: true })
    const user = userEvent.setup()
    await user.click(
      await screen.findByRole("button", { name: i18n.t("common.actions") })
    )
    const move = await screen.findByRole("menuitem", { name: "移至公共空间" })
    expect(move).toHaveAttribute("aria-disabled", "true")
    await user.click(move)
    expect(patch).not.toHaveBeenCalled()
  })
})

describe("conversation knowledge base snapshots", () => {
  beforeEach(async () => {
    window.localStorage.clear()
    setAccessToken("conversation-knowledge-token")
    await i18n.changeLanguage("zh-CN")
  })

  afterEach(() => {
    authMock.runningMessageAction = "queue"
    cleanup()
    setAccessToken(null)
    vi.unstubAllGlobals()
  })

  it.each([
    { harness: "codex", queued: false },
    { harness: "codex", queued: true },
    { harness: "pi", queued: false },
    { harness: "claude", queued: true },
  ] as const)(
    "sends app annotations with only the development Agent's supported skills ($harness, queued: $queued)",
    async ({ harness, queued }) => {
      const id = "20000000-0000-4000-8000-000000000001"
      const turnId = "20000000-0000-4000-8000-000000000002"
      const submitRef = createRef<ApplicationAnnotationSubmit | null>()
      const posts: Array<{ path: string; body: Record<string, unknown> }> = []
      const annotation: ApplicationAnnotationInput = {
        kind: "application_annotation",
        development_id: id,
        package_id: turnId,
        source_hash: "a".repeat(64),
        page_path: "index.html",
        annotations: [
          {
            request: "把按钮改成蓝色",
            elements: [
              {
                selector: "#run",
                dom_path: [0],
                tag_name: "button",
                class_names: [],
                attributes: {},
                bounds: { x: 0, y: 0, width: 100, height: 20 },
              },
            ],
          },
        ],
      }
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const path = new URL(String(input), window.location.origin).pathname
          if (
            init?.method === "POST" &&
            (path.endsWith("/turns") || path.endsWith("/pending-requests"))
          ) {
            posts.push({ path, body: JSON.parse(String(init.body)) })
            return path.endsWith("/turns")
              ? envelope({
                  turn_id: turnId,
                  accepted: true,
                  status: "starting",
                })
              : envelope({
                  id: turnId,
                  sequence_no: 1,
                  status: "waiting_previous_turn",
                  input_text: "把按钮改成蓝色",
                })
          }
          if (path.endsWith(`/conversations/${id}`))
            return envelope({
              id,
              title: "开发应用",
              ai_harness: harness,
              project_id: null,
              updated_at: "2026-09-18T00:00:00Z",
              messages: [],
              turns: [],
              attachments: [],
              artifacts: [],
              pending_requests: [],
              running_turn: queued ? { id: turnId, status: "running" } : null,
            })
          if (path.endsWith("/model-preference"))
            return envelope(modelPreference())
          if (path.endsWith("/events"))
            return new Response("", {
              headers: { "content-type": "text/event-stream" },
            })
          return envelope({ items: [], next_cursor: null })
        })
      )
      const client = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      })
      render(
        <MemoryRouter>
          <QueryClientProvider client={client}>
            <ConversationPage
              conversationId={id}
              development
              embedded
              annotationSubmitRef={submitRef}
            />
          </QueryClientProvider>
        </MemoryRouter>
      )
      await screen.findByText("开发应用")
      await waitFor(() => expect(client.isFetching()).toBe(0))
      expect(submitRef.current).not.toBeNull()
      await act(async () => {
        await submitRef.current?.({ annotation, name: "调研" })
      })
      expect(posts).toHaveLength(1)
      expect(posts[0]).toMatchObject({
        path: `/api/v1/conversations/${id}/${queued ? "pending-requests" : "turns"}`,
        body: {
          message_display: annotation,
          priority_capability_ids:
            harness === "codex"
              ? [builtInCapabilityId(APPLICATION_BUILDER_SKILL_NAME)]
              : [],
        },
      })
      client.clear()
    }
  )

  it.each([
    { development: true, role: null, hidden: true, embedded: false },
    { development: false, role: "development", hidden: true, embedded: true },
    { development: false, role: null, hidden: false, embedded: true },
    { development: false, role: "preview", hidden: false, embedded: true },
  ])(
    "hides attribution outside ordinary tasks and scopes the knowledge button: %j",
    async ({ development, role, hidden, embedded }) => {
      const id = "knowledge-button-visibility"
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const path = new URL(String(input), window.location.origin).pathname
          if (path.endsWith(`/conversations/${id}`))
            return envelope({
              id,
              title: "开发入口验证",
              project_id: null,
              application_development_role: role,
              updated_at: "2026-09-17T00:00:00.000Z",
              messages: [],
              turns: [],
              attachments: [],
              artifacts: [],
              pending_requests: [],
            })
          if (path.endsWith("/model-preference"))
            return envelope(modelPreference())
          if (path.endsWith("/events"))
            return new Response("", {
              headers: { "content-type": "text/event-stream" },
            })
          return envelope({ items: [], next_cursor: null })
        })
      )
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      render(
        <MemoryRouter>
          <QueryClientProvider client={client}>
            <ConversationPage
              conversationId={id}
              development={development}
              embedded={embedded}
            />
          </QueryClientProvider>
        </MemoryRouter>
      )
      expect(await screen.findByText("开发入口验证")).toBeVisible()
      const header = within(screen.getByRole("banner"))
      expect(
        header.getByRole("button", { name: i18n.t("common.actions") })
      ).toBeVisible()
      const shareButton = header.getByRole("button", {
        name: i18n.t("conversation.share.action"),
      })
      expect(shareButton).toBeVisible()
      expect(
        shareButton.querySelector("[data-design-icon='share']")
      ).toHaveClass("size-4")
      await waitFor(() => expect(client.isFetching()).toBe(0))
      if (hidden) {
        expect(
          screen.queryByRole("button", { name: "添加知识库" })
        ).not.toBeInTheDocument()
      } else {
        await userEvent.click(screen.getByRole("button", { name: "添加内容" }))
        expect(screen.getByRole("option", { name: "知识库" })).toBeVisible()
      }
      expect(screen.getByRole("textbox", { name: "任务输入框" })).toBeVisible()
      expect(
        screen.queryByRole("link", { name: "Powered by LinkSense" })
      ).not.toBeInTheDocument()
      client.clear()
    }
  )

  it.each([
    { readOnly: false, running: false },
    { readOnly: true, running: false },
    { readOnly: false, running: true },
    { readOnly: true, running: true },
  ])(
    "opens test history without management, share or composer controls: %j",
    async ({ readOnly, running }) => {
      const id = "20000000-0000-4000-8000-000000000001"
      const turnId = "20000000-0000-4000-8000-000000000002"
      let interrupted = false
      const project = applicationDevelopmentSchema.parse({
        id: "10000000-0000-4000-8000-000000000001",
        conversation_id: null,
        name: "调试记录测试",
        directory: "applications/history",
        application_id: null,
        preview_application_id: null,
        preview_conversation_id: readOnly ? null : id,
        preview_current: !readOnly,
        revision: 1,
        source_hash: null,
        installed_source_hash: null,
        source_error: null,
        manifest: null,
        diagnostics: [],
        updated_at: "2026-09-17T00:00:00Z",
      })
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const path = new URL(String(input), window.location.origin).pathname
          if (
            path.endsWith(`/turns/${turnId}/interrupt`) &&
            init?.method === "POST"
          ) {
            interrupted = true
            return envelope({ code: RUNNER_TURN_INTERRUPT_REQUESTED })
          }
          if (path.endsWith("/test-sessions"))
            return envelope({
              items: [
                {
                  id,
                  current: !readOnly,
                  version: "1.0.0",
                  status: "completed",
                  busy: false,
                  turn_count: 1,
                  created_at: project.updated_at,
                  last_run_at: project.updated_at,
                },
              ],
              next_cursor: null,
            })
          if (path.endsWith(`/conversations/${id}`))
            return envelope({
              id,
              title: "历史测试内容",
              project_id: null,
              execution_status:
                running && !interrupted ? "running" : "completed",
              running_turn:
                running && !interrupted
                  ? { id: turnId, status: "running" }
                  : null,
              updated_at: "2026-09-17T00:00:00.000Z",
              messages: [],
              turns: [],
              attachments: [],
              artifacts: [],
              pending_requests: [],
            })
          if (path.endsWith("/model-preference"))
            return envelope(modelPreference())
          if (path.endsWith("/events"))
            return new Response("", {
              headers: { "content-type": "text/event-stream" },
            })
          return envelope({ items: [], next_cursor: null })
        })
      )
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      render(
        <MemoryRouter>
          <QueryClientProvider client={client}>
            <ApplicationTestHistory project={project} />
          </QueryClientProvider>
        </MemoryRouter>
      )
      await userEvent.click(
        await screen.findByRole("button", {
          name: i18n.t("applicationDevelopment.tests.view"),
        })
      )
      expect(await screen.findByText("历史测试内容")).toBeVisible()
      const dialog = within(
        screen.getByRole("dialog", {
          name: i18n.t("applicationDevelopment.tests.title"),
        })
      )
      const header = within(dialog.getByRole("banner"))
      expect(
        header.queryByRole("button", { name: i18n.t("common.actions") })
      ).not.toBeInTheDocument()
      expect(
        header.queryByRole("button", {
          name: i18n.t("conversation.share.action"),
        })
      ).not.toBeInTheDocument()
      expect(
        header.getByRole("button", { name: /^(打开|关闭)会话侧栏$/u })
      ).toBeVisible()
      expect(
        dialog.queryByRole("textbox", { name: "任务输入框" })
      ).not.toBeInTheDocument()
      expect(
        dialog.queryByRole("button", { name: i18n.t("conversation.send") })
      ).not.toBeInTheDocument()
      expect(
        dialog.queryByRole("button", { name: "选择模型与推理强度" })
      ).not.toBeInTheDocument()
      expect(
        dialog.queryByRole("button", { name: "添加知识库" })
      ).not.toBeInTheDocument()
      if (!readOnly && running) {
        await userEvent.click(
          dialog.getByRole("button", { name: i18n.t("conversation.stop") })
        )
        await waitFor(() => expect(interrupted).toBe(true))
      } else {
        expect(
          dialog.queryByRole("button", { name: i18n.t("conversation.stop") })
        ).not.toBeInTheDocument()
      }
      if (readOnly) {
        await waitFor(() => expect(client.isFetching()).toBe(0))
        expect(
          vi
            .mocked(fetch)
            .mock.calls.some(([url]) => String(url).includes("/prewarm"))
        ).toBe(false)
      }
      client.clear()
    }
  )

  it("waits for the cloud turn's failed status without interrupting or replaying it", async () => {
    const fixture = renderCloudTurn()
    const stopButton = { name: i18n.t("conversation.stop") }
    expect(await screen.findByRole("button", stopButton)).toBeVisible()
    expect(fixture.interruptRequests).toHaveLength(0)

    await act(fixture.failTurn)
    const summary = screen.getByTestId(`turn-summary-${fixture.turnId}`)
    expect(
      await within(summary).findByText(i18n.t("statuses.failed"), {
        exact: true,
      })
    ).toBeVisible()
    expect(screen.queryByRole("button", stopButton)).not.toBeInTheDocument()
    expect(fixture.interruptRequests).toHaveLength(0)
    expect(fixture.turnStartRequests).toHaveLength(0)
  })

  it("shows a Goal card immediately, waits for native timing, and yields to a fast completion", async () => {
    const conversationId = "conversation-native-goal"
    const objective = "完整实现目标功能"
    const goalResponse = createDeferred<Response>()
    const goalAttachment = {
      id: "attachment-native-goal",
      name: "goal-brief.pdf",
      mime_type: "application/pdf",
      size: 2_048,
      kind: "attachment",
      turn_id: null,
      status: "staged",
      download_available: false,
    }
    let goalCompleted = false
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const path = new URL(url, window.location.origin).pathname
      if (url.includes("/events")) {
        return Promise.resolve(
          new Response("", {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        )
      }
      if (path.endsWith("/conversations/prewarm")) {
        return Promise.resolve(
          envelope({
            accepted: true,
            conversation_id: "71000000-0000-4000-8000-000000000001",
          })
        )
      }
      if (path.endsWith("/model-preference")) {
        return Promise.resolve(envelope(modelPreference()))
      }
      if (path.endsWith("/capabilities")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (path.endsWith("/knowledge-bases/search-capability")) {
        return Promise.resolve(
          envelope({
            status: "available",
            reason_code: null,
            checked_at: "2026-08-06T03:00:00.000Z",
          })
        )
      }
      if (path.endsWith("/knowledge-bases")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (
        path.endsWith(`/conversations/${conversationId}/draft`) &&
        init?.method === "PUT"
      ) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        return Promise.resolve(
          envelope({
            ...body,
            updated_at: "2026-08-06T03:00:01.000Z",
          })
        )
      }
      if (
        path.endsWith(`/conversations/${conversationId}/goal`) &&
        init?.method === "POST"
      ) {
        return goalResponse.promise
      }
      if (path.endsWith(`/conversations/${conversationId}`)) {
        return Promise.resolve(
          envelope({
            project_id: null,
            id: conversationId,
            title: "原生目标",
            archived: false,
            updated_at: "2026-08-06T03:00:00.000Z",
            execution_status: goalCompleted ? "completed" : "idle",
            selected_knowledge_base_ids: [],
            draft: {
              input_text: "",
              priority_capability_ids: [],
              knowledge_base_ids: [],
              updated_at: "2026-08-06T03:00:00.000Z",
            },
            goal: goalCompleted
              ? {
                  thread_id: "codex-thread-goal",
                  objective,
                  status: "complete",
                  token_budget: null,
                  tokens_used: 512,
                  time_used_seconds: 10,
                  created_at: "2026-08-06T03:00:01.000Z",
                  updated_at: "2026-08-06T03:00:11.000Z",
                }
              : null,
            messages: [],
            turns: [],
            pending_requests: [],
            attachments: goalCompleted ? [] : [goalAttachment],
            artifacts: [],
          })
        )
      }
      return Promise.resolve(new Response(null, { status: 404 }))
    })
    vi.stubGlobal("fetch", fetchMock)
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    const interaction = userEvent.setup()

    render(
      <MemoryRouter initialEntries={[`/conversations/${conversationId}`]}>
        <QueryClientProvider client={queryClient}>
          <Routes>
            <Route
              path="/conversations/:conversationId"
              element={<ConversationPage />}
            />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    )

    const composer = await screen.findByRole("textbox", { name: "任务输入框" })
    expect(
      screen.queryByRole("link", { name: "Powered by LinkSense" })
    ).not.toBeInTheDocument()
    expect(
      await screen.findByRole("button", { name: "移除附件 goal-brief.pdf" })
    ).toBeVisible()
    await interaction.click(screen.getByRole("button", { name: "添加内容" }))
    await interaction.click(screen.getByRole("option", { name: /目标/ }))
    await interaction.type(composer, objective)
    await interaction.click(screen.getByRole("button", { name: "发送" }))
    expect(
      screen.queryByRole("button", { name: "移除附件 goal-brief.pdf" })
    ).not.toBeInTheDocument()
    const optimisticGoalRegion = await screen.findByRole("region", {
      name: "目标状态",
    })
    expect(optimisticGoalRegion).toHaveTextContent("进行中的目标")
    expect(within(optimisticGoalRegion).getByText(objective)).toBeVisible()
    expect(goalCompleted).toBe(false)
    expect(
      within(optimisticGoalRegion).queryByRole("button", {
        name: "查看目标详情",
      })
    ).toBeNull()

    await waitFor(() => {
      const goalCall = fetchMock.mock.calls.find(([request, requestInit]) => {
        const requestPath = new URL(String(request), window.location.origin)
          .pathname
        return (
          requestPath.endsWith(`/conversations/${conversationId}/goal`) &&
          requestInit?.method === "POST"
        )
      })
      expect(goalCall).toBeDefined()
      const body = JSON.parse(String(goalCall?.[1]?.body)) as {
        objective: string
        priority_capability_ids: string[]
        knowledge_base_ids: string[]
        idempotency_key: string
      }
      expect(body).toMatchObject({
        objective,
        priority_capability_ids: [],
        knowledge_base_ids: [],
      })
      expect(body).not.toHaveProperty("token_budget")
      expect(body.idempotency_key).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
      )
    })
    goalResponse.resolve(
      envelope({
        turn_id: "40000000-0000-4000-8000-000000000001",
        accepted: true,
        status: "starting",
      })
    )
    expect(await screen.findByText("goal-brief.pdf")).toBeVisible()
    const goalRegion = await screen.findByRole("region", { name: "目标状态" })
    expect(goalRegion).toHaveTextContent("进行中的目标")
    expect(within(goalRegion).getByText(objective)).toBeVisible()
    expect(
      within(goalRegion).queryByRole("button", { name: "查看目标详情" })
    ).toBeNull()

    goalCompleted = true
    await queryClient.invalidateQueries({
      queryKey: ["conversation", conversationId],
    })

    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "目标状态" })).toBeNull()
    })
  })

  it("keeps a second pause authoritative when an older active refresh finishes late", async () => {
    const conversationId = "conversation-repeat-goal-pause"
    const staleActiveRefresh = createDeferred<Response>()
    const now = new Date().toISOString()
    let conversationGetCount = 0
    let pauseCount = 0
    const goal = (status: "active" | "paused", timeUsedSeconds: number) => ({
      thread_id: "codex-thread-repeat-pause",
      objective: "完成可重复暂停的目标",
      status,
      token_budget: null,
      tokens_used: 800,
      time_used_seconds: timeUsedSeconds,
      created_at: now,
      updated_at: now,
    })
    const detail = (status: "active" | "paused") => ({
      project_id: null,
      id: conversationId,
      title: "重复暂停目标",
      archived: false,
      updated_at: now,
      execution_status: "running",
      selected_knowledge_base_ids: [],
      draft: {
        input_text: "",
        priority_capability_ids: [],
        knowledge_base_ids: [],
        updated_at: now,
      },
      goal: goal(status, status === "active" ? 20 : 21),
      messages: [],
      turns: [],
      running_turn: null,
      pending_requests: [],
      attachments: [],
      artifacts: [],
    })
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const path = new URL(url, window.location.origin).pathname
      if (url.includes("/events")) {
        return Promise.resolve(
          new Response("", {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        )
      }
      if (path.endsWith("/conversations/prewarm")) {
        return Promise.resolve(
          envelope({
            accepted: true,
            conversation_id: "71000000-0000-4000-8000-000000000001",
          })
        )
      }
      if (path.endsWith("/model-preference")) {
        return Promise.resolve(envelope(modelPreference()))
      }
      if (path.endsWith("/capabilities")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (path.endsWith("/knowledge-bases/search-capability")) {
        return Promise.resolve(
          envelope({
            status: "available",
            reason_code: null,
            checked_at: now,
          })
        )
      }
      if (path.endsWith("/knowledge-bases")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (
        path.endsWith(`/conversations/${conversationId}/goal`) &&
        init?.method === "PATCH"
      ) {
        pauseCount += 1
        return Promise.resolve(envelope(goal("paused", 20 + pauseCount)))
      }
      if (
        path.endsWith(`/conversations/${conversationId}/goal/resume`) &&
        init?.method === "POST"
      ) {
        return Promise.resolve(
          envelope({
            turn_id: "40000000-0000-4000-8000-000000000002",
            accepted: true,
            status: "running",
          })
        )
      }
      if (path.endsWith(`/conversations/${conversationId}`)) {
        conversationGetCount += 1
        if (conversationGetCount === 3) return staleActiveRefresh.promise
        return Promise.resolve(envelope(detail("active")))
      }
      if (path.endsWith("/conversations")) {
        return Promise.resolve(
          envelope({ items: [], next_cursor: null, total_count: 0 })
        )
      }
      return Promise.resolve(new Response(null, { status: 404 }))
    })
    vi.stubGlobal("fetch", fetchMock)
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    const interaction = userEvent.setup()

    render(
      <MemoryRouter initialEntries={[`/conversations/${conversationId}`]}>
        <QueryClientProvider client={queryClient}>
          <Routes>
            <Route
              path="/conversations/:conversationId"
              element={<ConversationPage />}
            />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    )

    await interaction.click(
      await screen.findByRole("button", { name: "暂停目标" })
    )
    expect(await screen.findByText("已暂停的目标")).toBeVisible()

    await interaction.click(screen.getByRole("button", { name: "继续目标" }))
    expect(
      await screen.findByRole("button", { name: "暂停目标" })
    ).toBeVisible()

    void queryClient.invalidateQueries({
      queryKey: ["conversation", conversationId],
      exact: true,
    })
    await waitFor(() => expect(conversationGetCount).toBe(3))

    await interaction.click(screen.getByRole("button", { name: "暂停目标" }))
    expect(await screen.findByText("已暂停的目标")).toBeVisible()

    staleActiveRefresh.resolve(envelope(detail("active")))

    await new Promise((resolve) => window.setTimeout(resolve, 20))
    await waitFor(() => expect(pauseCount).toBe(2))
    expect(screen.getByText("已暂停的目标")).toBeVisible()
    expect(screen.queryByRole("button", { name: "暂停目标" })).toBeNull()
  })

  it("hides the native Goal card after completion and shows the completion marker under the reply", async () => {
    const conversationId = "conversation-completed-goal"
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      const path = new URL(url, window.location.origin).pathname
      if (url.includes("/events")) {
        return Promise.resolve(
          new Response("", {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        )
      }
      if (path.endsWith("/conversations/prewarm")) {
        return Promise.resolve(
          envelope({
            accepted: true,
            conversation_id: "71000000-0000-4000-8000-000000000001",
          })
        )
      }
      if (path.endsWith("/model-preference")) {
        return Promise.resolve(envelope(modelPreference()))
      }
      if (path.endsWith("/capabilities")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (path.endsWith("/knowledge-bases/search-capability")) {
        return Promise.resolve(
          envelope({
            status: "available",
            reason_code: null,
            checked_at: "2026-08-06T03:00:00.000Z",
          })
        )
      }
      if (path.endsWith("/knowledge-bases")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (path.endsWith(`/conversations/${conversationId}`)) {
        return Promise.resolve(
          envelope({
            project_id: null,
            id: conversationId,
            title: "原生目标完成态",
            archived: false,
            updated_at: "2026-08-06T03:00:30.000Z",
            execution_status: "completed",
            selected_knowledge_base_ids: [],
            draft: {
              input_text: "",
              priority_capability_ids: [],
              knowledge_base_ids: [],
              updated_at: "2026-08-06T03:00:30.000Z",
            },
            goal: {
              thread_id: "codex-thread-goal",
              objective: "帮我写一篇介绍美国的文章",
              status: "complete",
              token_budget: null,
              tokens_used: 1_280,
              time_used_seconds: 30,
              created_at: "2026-08-06T03:00:00.000Z",
              updated_at: "2026-08-06T03:00:30.000Z",
            },
            messages: [
              {
                id: "message-user-completed-goal",
                role: "user",
                turn_id: "turn-completed-goal",
                content: "帮我写一篇介绍美国的文章",
                created_at: "2026-08-06T03:00:00.000Z",
              },
              {
                id: "message-assistant-completed-goal",
                role: "assistant",
                turn_id: "turn-completed-goal",
                phase: "final_answer",
                content: "美国文章完成",
                created_at: "2026-08-06T03:00:30.000Z",
              },
            ],
            turns: [
              {
                id: "turn-completed-goal",
                status: "completed",
                started_at: "2026-08-06T03:00:00.000Z",
                completed_at: "2026-08-06T03:00:30.000Z",
              },
            ],
            running_turn: null,
            pending_requests: [],
            attachments: [],
            artifacts: [],
          })
        )
      }
      return Promise.resolve(new Response(null, { status: 404 }))
    })
    vi.stubGlobal("fetch", fetchMock)
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })

    render(
      <MemoryRouter initialEntries={[`/conversations/${conversationId}`]}>
        <QueryClientProvider client={queryClient}>
          <Routes>
            <Route
              path="/conversations/:conversationId"
              element={<ConversationPage />}
            />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    )

    expect(await screen.findByText("美国文章完成")).toBeVisible()
    expect(screen.queryByRole("region", { name: "目标状态" })).toBeNull()
    expect(
      within(screen.getByRole("article", { name: "助手回复" })).getByText(
        "已在 30s 内达成目标"
      )
    ).toBeVisible()
  })

  it("does not offer Branch or edit for terminal cloud tasks", async () => {
    renderTerminalTask()
    const reply = await screen.findByRole("article", { name: "助手回复" })
    expect(within(reply).getByRole("button", { name: "复制消息" })).toBeVisible()
    expect(
      within(reply).queryByRole("button", { name: "分支到新聊天" })
    ).not.toBeInTheDocument()
    expect(
      within(
        screen.getByRole("article", { name: "用户消息" })
      ).queryByRole("button", { name: "编辑消息" })
    ).not.toBeInTheDocument()
  })

  it("consumes submitted Skills and attachments immediately, keeps them hidden across stale refetches, and restores them only after failure", async () => {
    const turnResponse = createDeferred<Response>()
    const retryTurnResponse = createDeferred<Response>()
    let turnAttempts = 0
    let successfulTurnCreated = false
    const draftInput = "发送后立即清空"
    const selectedSkill = {
      id: "skill-immediate-clear",
      name: "dashi-ppt",
      slug: "dashi-ppt",
      type: "skill",
      description: "制作演示文稿",
      status: "active",
      source_type: "local",
      builtin_key: null,
      is_builtin: false,
      marketplace_listing_id: null,
      marketplace_release_id: null,
      logo_url: null,
      is_owner: true,
      can_manage: true,
      can_govern: true,
      can_select: true,
      can_delete: true,
      has_logo: false,
      preference_status: "enabled",
      manifest: {},
      risk_summary: {},
      created_at: "2026-07-22T00:00:00.000Z",
      updated_at: "2026-07-22T00:00:00.000Z",
    }
    const imageAttachment = {
      id: "attachment-immediate-clear",
      name: "invoice.png",
      mime_type: "image/png",
      size: 1_024,
      kind: "attachment",
      turn_id: null,
      status: "staged",
      download_available: false,
    }
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const path = new URL(url, window.location.origin).pathname
      if (url.includes("/events")) {
        // A healthy subscription stays open. An empty, closed response starts
        // reconnect polling and makes the exact refresh count depend on timing.
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            init?.signal?.addEventListener("abort", () => controller.close(), {
              once: true,
            })
          },
        })
        return Promise.resolve(
          new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        )
      }
      if (path.endsWith("/conversations/prewarm")) {
        return Promise.resolve(
          envelope({
            accepted: true,
            conversation_id: "71000000-0000-4000-8000-000000000001",
          })
        )
      }
      if (path.endsWith("/model-preference")) {
        return Promise.resolve(envelope(modelPreference()))
      }
      if (path.endsWith("/capabilities")) {
        return Promise.resolve(
          envelope({ items: [selectedSkill], next_cursor: null })
        )
      }
      if (path.endsWith("/knowledge-bases/search-capability")) {
        return Promise.resolve(
          envelope({
            status: "available",
            reason_code: null,
            checked_at: "2026-07-22T00:00:00.000Z",
          })
        )
      }
      if (path.endsWith("/knowledge-bases")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (
        path.endsWith("/conversations/conversation-immediate-clear/turns") &&
        init?.method === "POST"
      ) {
        turnAttempts += 1
        return turnAttempts === 1
          ? turnResponse.promise
          : retryTurnResponse.promise
      }
      if (path.endsWith("/conversations/conversation-immediate-clear")) {
        return Promise.resolve(
          envelope({
            project_id: null,
            id: "conversation-immediate-clear",
            title: "立即清空输入框",
            archived: false,
            updated_at: "2026-07-22T00:00:00.000Z",
            execution_status: "idle",
            selected_knowledge_base_ids: [],
            messages: [],
            turns: [],
            pending_requests: [],
            attachments: successfulTurnCreated ? [] : [imageAttachment],
            artifacts: [],
          })
        )
      }
      return Promise.resolve(new Response(null, { status: 404 }))
    })
    vi.stubGlobal("fetch", fetchMock)
    const conversationReadCount = () =>
      fetchMock.mock.calls.filter(([request, requestInit]) => {
        const path = new URL(String(request), window.location.origin).pathname
        return (
          path.endsWith("/conversations/conversation-immediate-clear") &&
          requestInit?.method !== "PUT" &&
          requestInit?.method !== "POST"
        )
      }).length
    seedLocalDraft("conversation-immediate-clear", {
      input: draftInput,
      capabilityIds: [selectedSkill.id],
    })
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    const interaction = userEvent.setup()

    render(
      <MemoryRouter
        initialEntries={["/conversations/conversation-immediate-clear"]}
      >
        <QueryClientProvider client={queryClient}>
          <Routes>
            <Route
              path="/conversations/:conversationId"
              element={<ConversationPage />}
            />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    )

    const composer = await screen.findByRole("textbox", { name: "任务输入框" })
    await waitFor(() => expect(composer).toHaveValue(draftInput))
    const removeImageButton = await screen.findByRole("button", {
      name: "移除附件 invoice.png",
    })
    expect(removeImageButton).toBeVisible()
    expect(
      await screen.findByRole("button", { name: "移除 Dashi Ppt" })
    ).toBeVisible()
    const sendButton = screen.getByRole("button", { name: "发送" })
    await waitFor(() => expect(sendButton).toBeEnabled())

    await interaction.click(sendButton)

    expect(composer).toHaveValue("")
    expect(
      screen.queryByRole("button", { name: "移除附件 invoice.png" })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "移除 Dashi Ppt" })
    ).not.toBeInTheDocument()
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([request, requestInit]) =>
            String(request).endsWith(
              "/api/v1/conversations/conversation-immediate-clear/turns"
            ) && requestInit?.method === "POST"
        )
      ).toBe(true)
    )

    const staleRefetchBaseline = conversationReadCount()
    await queryClient.invalidateQueries({
      queryKey: ["conversation", "conversation-immediate-clear"],
      exact: true,
    })
    await waitFor(() =>
      expect(conversationReadCount()).toBeGreaterThan(staleRefetchBaseline)
    )
    expect(
      screen.queryByRole("button", { name: "移除附件 invoice.png" })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "移除 Dashi Ppt" })
    ).not.toBeInTheDocument()

    turnResponse.resolve(errorEnvelope(503, "RUNTIME_TURN_FAILED"))

    await waitFor(() => expect(composer).toHaveValue(draftInput))
    expect(
      await screen.findByRole("button", { name: "移除附件 invoice.png" })
    ).toBeVisible()
    expect(
      await screen.findByRole("button", { name: "移除 Dashi Ppt" })
    ).toBeVisible()

    const retrySendButton = screen.getByRole("button", { name: "发送" })
    await waitFor(() => expect(retrySendButton).toBeEnabled())
    await interaction.click(retrySendButton)
    expect(composer).toHaveValue("")
    expect(
      screen.queryByRole("button", { name: "移除附件 invoice.png" })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "移除 Dashi Ppt" })
    ).not.toBeInTheDocument()
    await waitFor(() => expect(turnAttempts).toBe(2))

    const successfulRefetchBaseline = conversationReadCount()
    successfulTurnCreated = true
    retryTurnResponse.resolve(
      envelope({
        turn_id: "40000000-0000-4000-8000-000000000001",
        accepted: true,
        status: "starting",
      })
    )

    await waitFor(() =>
      expect(conversationReadCount()).toBeGreaterThan(successfulRefetchBaseline)
    )
    await waitFor(() => expect(composer).toHaveValue(""))
    expect(
      window.localStorage.getItem(
        "linksense.conversation-draft.v1:user-1:conversation-immediate-clear"
      )
    ).toBeNull()
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "移除附件 invoice.png" })
      ).not.toBeInTheDocument()
    )
    expect(
      screen.queryByRole("button", { name: "移除 Dashi Ppt" })
    ).not.toBeInTheDocument()
  })

  it("keeps local drafts isolated after switching to a new task", async () => {
    const conversationId = "conversation-local-draft-isolation"
    const draftInput = "发送后立刻新建任务"
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const path = new URL(url, window.location.origin).pathname
      if (url.includes("/events")) {
        return Promise.resolve(
          new Response("", {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        )
      }
      if (path.endsWith("/conversations/prewarm")) {
        return Promise.resolve(
          envelope({
            accepted: true,
            conversation_id: "71000000-0000-4000-8000-000000000001",
          })
        )
      }
      if (path.endsWith("/model-preference")) {
        return Promise.resolve(envelope(modelPreference()))
      }
      if (path.endsWith("/capabilities")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (path.endsWith("/knowledge-bases/search-capability")) {
        return Promise.resolve(
          envelope({
            status: "available",
            reason_code: null,
            checked_at: "2026-08-13T00:00:00.000Z",
          })
        )
      }
      if (path.endsWith("/knowledge-bases")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (
        path.endsWith(`/conversations/${conversationId}/turns`) &&
        init?.method === "POST"
      ) {
        return Promise.resolve(
          envelope({
            turn_id: "40000000-0000-4000-8000-000000000001",
            accepted: true,
            status: "starting",
          })
        )
      }
      if (path.endsWith(`/conversations/${conversationId}`)) {
        return Promise.resolve(
          envelope({
            project_id: null,
            id: conversationId,
            title: "快速切换任务",
            archived: false,
            updated_at: "2026-08-13T00:00:00.000Z",
            execution_status: "idle",
            selected_knowledge_base_ids: [],
            messages: [],
            turns: [],
            pending_requests: [],
            attachments: [],
            artifacts: [],
          })
        )
      }
      return Promise.resolve(new Response(null, { status: 404 }))
    })
    vi.stubGlobal("fetch", fetchMock)
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    const interaction = userEvent.setup()

    render(
      <MemoryRouter initialEntries={[`/conversations/${conversationId}`]}>
        <QueryClientProvider client={queryClient}>
          <Routes>
            <Route
              path="/conversations/new"
              element={<ConversationPageWithNewTaskShortcut />}
            />
            <Route
              path="/conversations/:conversationId"
              element={<ConversationPageWithNewTaskShortcut />}
            />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    )

    const composer = await screen.findByRole("textbox", { name: "任务输入框" })
    await waitFor(() => expect(composer).toHaveValue(""))
    await interaction.type(composer, draftInput)
    await interaction.click(screen.getByRole("button", { name: "发送" }))
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([request, requestInit]) =>
            String(request).endsWith(
              `/api/v1/conversations/${conversationId}/turns`
            ) && requestInit?.method === "POST"
        )
      ).toBe(true)
    )

    await interaction.click(
      screen.getByRole("button", { name: "测试新建任务" })
    )
    const newComposer = await screen.findByRole("textbox", {
      name: "任务输入框",
    })
    await waitFor(() => expect(newComposer).toHaveValue(""))

    await waitFor(() => expect(queryClient.isMutating()).toBe(0))

    expect(newComposer).toHaveValue("")
    expect(screen.getByRole("button", { name: "发送" })).toHaveAttribute(
      "aria-disabled",
      "true"
    )
    expect(
      fetchMock.mock.calls.filter(
        ([request, requestInit]) =>
          String(request).endsWith(
            `/api/v1/conversations/${conversationId}/turns`
          ) && requestInit?.method === "POST"
      )
    ).toHaveLength(1)
  })

  it("shows streamed preparation compaction and queues a follow-up before the accepted turn is projected", async () => {
    authMock.runningMessageAction = "steer"
    const conversationId = "71000000-0000-4000-8000-000000000088"
    const firstTurnId = "40000000-0000-4000-8000-000000000088"
    const firstInput = "第一条消息"
    const followUpInput = "紧接着发送的第二条消息"
    const projectionRefresh = createDeferred<Response>()
    let eventController: ReadableStreamDefaultController<Uint8Array> | undefined
    let draftSaveAttempts = 0
    let detailAttempts = 0
    let turnStartAttempts = 0
    let pendingRequestBody: unknown = null
    const detail = () => ({
      project_id: null,
      id: conversationId,
      title: "启动阶段连续发送",
      archived: false,
      updated_at: "2026-08-14T00:00:00.000Z",
      execution_status: "idle",
      selected_knowledge_base_ids: [],
      draft: {
        input_text: "",
        priority_capability_ids: [],
        knowledge_base_ids: [],
        updated_at: "2026-08-14T00:00:00.000Z",
      },
      messages: [],
      turns: [],
      running_turn: null,
      pending_requests: [],
      attachments: [],
      artifacts: [],
    })
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const path = new URL(url, window.location.origin).pathname
      if (url.includes("/events")) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            eventController = controller
            init?.signal?.addEventListener("abort", () => controller.close(), {
              once: true,
            })
          },
        })
        return Promise.resolve(
          new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        )
      }
      if (path.endsWith("/conversations/prewarm")) {
        return Promise.resolve(
          envelope({
            accepted: true,
            conversation_id: "71000000-0000-4000-8000-000000000001",
          })
        )
      }
      if (path.endsWith("/model-preference")) {
        return Promise.resolve(envelope(modelPreference()))
      }
      if (path.endsWith("/capabilities")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (path.endsWith("/knowledge-bases/search-capability")) {
        return Promise.resolve(
          envelope({
            status: "available",
            reason_code: null,
            checked_at: "2026-08-14T00:00:00.000Z",
          })
        )
      }
      if (path.endsWith("/knowledge-bases")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (
        path.endsWith(`/conversations/${conversationId}/draft`) &&
        init?.method === "PUT"
      ) {
        draftSaveAttempts += 1
        const body = JSON.parse(String(init.body)) as {
          input_text: string
          priority_capability_ids: string[]
          knowledge_base_ids: string[]
        }
        return Promise.resolve(
          envelope({
            ...body,
            updated_at: `2026-08-14T00:00:0${draftSaveAttempts}.000Z`,
          })
        )
      }
      if (
        path.endsWith(`/conversations/${conversationId}/turns`) &&
        init?.method === "POST"
      ) {
        turnStartAttempts += 1
        return Promise.resolve(
          envelope({
            turn_id: firstTurnId,
            accepted: true,
            status: "starting",
          })
        )
      }
      if (
        path.endsWith(`/conversations/${conversationId}/pending-requests`) &&
        init?.method === "POST"
      ) {
        pendingRequestBody = JSON.parse(String(init.body))
        return Promise.resolve(envelope({}))
      }
      if (path.endsWith(`/conversations/${conversationId}`)) {
        detailAttempts += 1
        return detailAttempts === 1
          ? Promise.resolve(envelope(detail()))
          : projectionRefresh.promise
      }
      if (path.endsWith("/conversations")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      return Promise.resolve(new Response(null, { status: 404 }))
    })
    vi.stubGlobal("fetch", fetchMock)
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    const interaction = userEvent.setup()

    render(
      <MemoryRouter initialEntries={[`/conversations/${conversationId}`]}>
        <QueryClientProvider client={queryClient}>
          <Routes>
            <Route
              path="/conversations/:conversationId"
              element={<ConversationPage />}
            />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    )

    const composer = await screen.findByRole("textbox", { name: "任务输入框" })
    await waitFor(() => expect(composer).toHaveValue(""))
    await interaction.type(composer, firstInput)
    await interaction.keyboard("{Enter}")

    await waitFor(() => expect(turnStartAttempts).toBe(1))
    expect(
      await screen.findByText("正在启动任务", { exact: true })
    ).toBeVisible()
    await waitFor(() => expect(eventController).toBeDefined())
    const emitCompaction = (
      method: "item/started" | "item/completed",
      sequence: number
    ) => {
      const event = {
        id: `72000000-0000-4000-8000-00000000000${sequence}`,
        conversation_id: conversationId,
        sse_event_id: `${conversationId}:${sequence}`,
        event_type: method,
        visibility: "user_collapsed",
        turn_id: firstTurnId,
        sequence_no: sequence,
        created_at: "2026-08-14T00:00:01.000Z",
        payload: {
          schema_version: 2,
          source: "codex_app_server",
          method,
          params: {
            threadId: "source-thread",
            turnId: "internal-compact-turn",
            item: { id: "compact-item", type: "contextCompaction" },
          },
        },
      }
      eventController!.enqueue(
        new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)
      )
    }
    await act(async () => emitCompaction("item/started", 1))
    await waitFor(() =>
      expect(
        screen
          .getByTestId(`turn-summary-${firstTurnId}`)
          .querySelector(".turn-status")
      ).toHaveTextContent("正在压缩上下文")
    )
    expect(
      screen
        .getByTestId(`turn-summary-${firstTurnId}`)
        .querySelector(".native-activity-item")
    ).toBeVisible()
    expect(
      screen.queryByText("正在思考", { exact: true })
    ).not.toBeInTheDocument()
    await act(async () => emitCompaction("item/completed", 2))
    await waitFor(() =>
      expect(
        screen
          .getByTestId(`turn-summary-${firstTurnId}`)
          .querySelector(".turn-status")
      ).toHaveTextContent("正在思考")
    )
    expect(screen.getAllByText("正在思考", { exact: true })).toHaveLength(1)
    expect(screen.getByText("上下文已压缩")).toBeVisible()
    await waitFor(() => expect(queryClient.isMutating()).toBe(0))
    await waitFor(() => expect(detailAttempts).toBeGreaterThan(1))
    expect(composer).toHaveValue("")
    expect(screen.getByRole("button", { name: "停止" })).toBeVisible()
    expect(
      screen.queryByRole("button", { name: "发送" })
    ).not.toBeInTheDocument()

    await interaction.type(composer, followUpInput)
    const sendButton = screen.getByRole("button", { name: "发送" })
    expect(sendButton.querySelector(".animate-spin")).toBeNull()
    await waitFor(() => expect(sendButton).toBeEnabled())
    await interaction.click(sendButton)

    await waitFor(() =>
      expect(pendingRequestBody).toMatchObject({
        input_text: followUpInput,
        priority_capability_ids: [],
        knowledge_base_ids: [],
      })
    )
    expect(turnStartAttempts).toBe(1)
    expect(
      fetchMock.mock.calls.filter(
        ([request, requestInit]) =>
          String(request).includes("/steer") && requestInit?.method === "POST"
      )
    ).toHaveLength(0)
    expect(
      screen.queryByText("当前状态与此操作冲突，请刷新后重试。")
    ).not.toBeInTheDocument()

    await act(async () => {
      projectionRefresh.resolve(envelope(detail()))
      await projectionRefresh.promise
    })
  })

  it("submits a queued follow-up directly without a server draft write", async () => {
    const conversationId = "conversation-running-follow-up"
    const runningTurnId = "40000000-0000-4000-8000-000000000099"
    const followUpInput = "第二条快速追问"
    let pendingRequestBody: unknown = null
    const detail = () => ({
      project_id: null,
      id: conversationId,
      title: "连续发送任务",
      archived: false,
      updated_at: "2026-08-13T00:00:00.000Z",
      execution_status: "running",
      selected_knowledge_base_ids: [],
      messages: [
        {
          id: "message-running-follow-up",
          role: "user",
          content: "第一条消息",
          turn_id: runningTurnId,
          created_at: "2026-08-13T00:00:00.000Z",
        },
      ],
      turns: [
        {
          id: runningTurnId,
          status: "running",
          collaboration_mode: "default",
          started_at: "2026-08-13T00:00:00.000Z",
        },
      ],
      running_turn: {
        id: runningTurnId,
        status: "running",
        collaboration_mode: "default",
        started_at: "2026-08-13T00:00:00.000Z",
      },
      pending_requests: [],
      attachments: [],
      artifacts: [],
    })
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const path = new URL(url, window.location.origin).pathname
      if (url.includes("/events")) {
        return Promise.resolve(
          new Response("", {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        )
      }
      if (path.endsWith("/conversations/prewarm")) {
        return Promise.resolve(
          envelope({
            accepted: true,
            conversation_id: "71000000-0000-4000-8000-000000000001",
          })
        )
      }
      if (path.endsWith("/model-preference")) {
        return Promise.resolve(envelope(modelPreference()))
      }
      if (path.endsWith("/capabilities")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (path.endsWith("/knowledge-bases/search-capability")) {
        return Promise.resolve(
          envelope({
            status: "available",
            reason_code: null,
            checked_at: "2026-08-13T00:00:00.000Z",
          })
        )
      }
      if (path.endsWith("/knowledge-bases")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (
        path.endsWith(`/conversations/${conversationId}/pending-requests`) &&
        init?.method === "POST"
      ) {
        pendingRequestBody = JSON.parse(String(init.body))
        return Promise.resolve(envelope({}))
      }
      if (path.endsWith(`/conversations/${conversationId}`)) {
        return Promise.resolve(envelope(detail()))
      }
      return Promise.resolve(new Response(null, { status: 404 }))
    })
    vi.stubGlobal("fetch", fetchMock)
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    const interaction = userEvent.setup()

    render(
      <MemoryRouter initialEntries={[`/conversations/${conversationId}`]}>
        <QueryClientProvider client={queryClient}>
          <Routes>
            <Route
              path="/conversations/:conversationId"
              element={<ConversationPage />}
            />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    )

    const composer = await screen.findByRole("textbox", { name: "任务输入框" })
    await waitFor(() => expect(composer).toHaveValue(""))
    expect(screen.getByRole("button", { name: "停止" })).toBeVisible()
    expect(
      screen.queryByRole("button", { name: "发送" })
    ).not.toBeInTheDocument()
    await interaction.type(composer, followUpInput)
    const sendButton = screen.getByRole("button", { name: "发送" })
    expect(sendButton).toBeEnabled()
    expect(
      screen.queryByRole("button", { name: "停止" })
    ).not.toBeInTheDocument()
    await interaction.click(sendButton)

    await waitFor(() =>
      expect(pendingRequestBody).toMatchObject({
        input_text: followUpInput,
        priority_capability_ids: [],
        knowledge_base_ids: [],
      })
    )
    await waitFor(() => expect(composer).toHaveValue(""))
    expect(
      fetchMock.mock.calls.some(
        ([request, requestInit]) =>
          String(request).endsWith(`/conversations/${conversationId}/draft`) &&
          requestInit?.method === "PUT"
      )
    ).toBe(false)
  })

  it.each([
    ["ui-ux-pro-max.zip", "application/zip", true],
    ["photo.png", "image/png", true],
    ["photo.png", "image/png", false],
  ])(
    "keeps the correct preview while uploading %s (%s, success=%s)",
    async (name, mimeType, succeeds) => {
      const localFile = new File(["content"], name, { type: mimeType })
      let objectUrlSequence = 0
      const revokeObjectURL = vi.fn()
      vi.stubGlobal(
        "URL",
        class extends URL {
          static createObjectURL = vi.fn(
            () => `blob:local-upload-${++objectUrlSequence}`
          )
          static revokeObjectURL = revokeObjectURL
        }
      )
      const conversationId = "conversation-upload-pending"
      const uploadResponse = createDeferred<Response>()
      let uploadCompleted = false
      const uploadedAttachment = {
        id: "attachment-upload-pending",
        name,
        mime_type: mimeType,
        size: localFile.size,
        kind: "attachment",
        turn_id: null,
        status: "staged",
        download_available: false,
      }
      const detail = () => ({
        project_id: null,
        id: conversationId,
        title: "上传附件可见",
        archived: false,
        updated_at: "2026-08-13T00:00:00.000Z",
        execution_status: "idle",
        selected_knowledge_base_ids: [],
        draft: {
          input_text: "",
          priority_capability_ids: [],
          knowledge_base_ids: [],
          updated_at: "2026-08-13T00:00:00.000Z",
        },
        messages: [],
        turns: [],
        running_turn: null,
        pending_requests: [],
        attachments: uploadCompleted ? [uploadedAttachment] : [],
        artifacts: [],
      })
      const fetchMock = vi.fn(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input)
          const path = new URL(url, window.location.origin).pathname
          if (url.includes("/events")) {
            return Promise.resolve(
              new Response("", {
                status: 200,
                headers: { "content-type": "text/event-stream" },
              })
            )
          }
          if (path.endsWith("/conversations/prewarm")) {
            return Promise.resolve(
              envelope({
                accepted: true,
                conversation_id: "71000000-0000-4000-8000-000000000001",
              })
            )
          }
          if (path.endsWith("/model-preference")) {
            return Promise.resolve(envelope(modelPreference()))
          }
          if (path.endsWith("/capabilities")) {
            return Promise.resolve(envelope({ items: [], next_cursor: null }))
          }
          if (path.endsWith("/knowledge-bases/search-capability")) {
            return Promise.resolve(
              envelope({
                status: "available",
                reason_code: null,
                checked_at: "2026-08-13T00:00:00.000Z",
              })
            )
          }
          if (path.endsWith("/knowledge-bases")) {
            return Promise.resolve(envelope({ items: [], next_cursor: null }))
          }
          if (
            path.endsWith(`/conversations/${conversationId}/attachments`) &&
            init?.method === "POST"
          ) {
            return uploadResponse.promise
          }
          if (path.endsWith(`/conversations/${conversationId}`)) {
            return Promise.resolve(envelope(detail()))
          }
          return Promise.resolve(new Response(null, { status: 404 }))
        }
      )
      vi.stubGlobal("fetch", fetchMock)
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      })
      const interaction = userEvent.setup()

      const { unmount } = render(
        <MemoryRouter initialEntries={[`/conversations/${conversationId}`]}>
          <QueryClientProvider client={queryClient}>
            <Routes>
              <Route
                path="/conversations/:conversationId"
                element={<ConversationPage />}
              />
            </Routes>
          </QueryClientProvider>
        </MemoryRouter>
      )

      expect(await screen.findByText("上传附件可见")).toBeVisible()

      await interaction.upload(screen.getByLabelText("添加附件"), localFile)

      const pendingChip = await screen.findByRole("status", {
        name: `正在上传附件 ${name}`,
      })
      if (mimeType === "image/png") {
        expect(pendingChip.closest(".image-preview-thumbnail")).not.toBeNull()
        expect(pendingChip.querySelector("img")).toHaveAttribute(
          "src",
          "blob:local-upload-1"
        )
        expect(pendingChip.querySelector('[data-slot="spinner"]')).toBeVisible()
      } else {
        expect(within(pendingChip).getByText(name)).toBeVisible()
        expect(
          pendingChip.querySelector(".attachment-chip-spinner")
        ).not.toBeNull()
      }
      expect(
        screen.queryByRole("button", { name: `移除附件 ${name}` })
      ).not.toBeInTheDocument()

      uploadCompleted = succeeds
      await act(async () => {
        uploadResponse.resolve(
          succeeds
            ? envelope(uploadedAttachment)
            : errorEnvelope(400, "FILE_TYPE_NOT_ALLOWED")
        )
        await uploadResponse.promise
      })

      await waitFor(() =>
        expect(
          screen.queryByRole("status", {
            name: `正在上传附件 ${name}`,
          })
        ).not.toBeInTheDocument()
      )
      if (succeeds) {
        expect(
          screen.getByRole("button", { name: `移除附件 ${name}` })
        ).toBeVisible()
        if (mimeType === "image/png") {
          expect(
            screen
              .getByRole("button", { name: `预览图片 ${name}` })
              .querySelector("img")
          ).toHaveAttribute("src", "blob:local-upload-2")
          expect(
            screen.queryByRole("status", { name: `正在加载图片 ${name}` })
          ).not.toBeInTheDocument()
          expect(
            fetchMock.mock.calls.some(([request]) =>
              String(request).includes(
                `/attachments/${uploadedAttachment.id}/content`
              )
            )
          ).toBe(false)
        }
      } else {
        expect(document.querySelector(".image-preview-thumbnail")).toBeNull()
      }
      if (mimeType === "image/png") {
        expect(revokeObjectURL).toHaveBeenCalledWith("blob:local-upload-1")
      }
      unmount()
      clearConversationAttachmentPreviewCacheForTests()
      if (mimeType === "image/png" && succeeds) {
        expect(revokeObjectURL).toHaveBeenCalledWith("blob:local-upload-2")
      }
    }
  )

  it("clears all attachments atomically while persisting typed text locally", async () => {
    const conversationId = "conversation-clear-attachments"
    const clearResponse = createDeferred<Response>()
    let clearCompleted = false
    const attachments = ["一.pdf", "二.pdf", "三.pdf", "四.pdf"].map(
      (name, index) => ({
        id: `30000000-0000-4000-8000-00000000000${index + 1}`,
        name,
        mime_type: "application/pdf",
        size: 1_024 + index,
        kind: "attachment",
        turn_id: null,
        status: "staged",
        download_available: false,
      })
    )
    const detail = () => ({
      project_id: null,
      id: conversationId,
      title: "批量清理附件",
      archived: false,
      updated_at: "2026-08-13T00:00:00.000Z",
      execution_status: "idle",
      selected_knowledge_base_ids: [],
      draft: {
        input_text: "",
        priority_capability_ids: [],
        knowledge_base_ids: [],
        updated_at: "2026-08-13T00:00:00.000Z",
      },
      messages: [],
      turns: [],
      running_turn: null,
      pending_requests: [],
      attachments: clearCompleted ? [] : attachments,
      artifacts: [],
    })
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const path = new URL(url, window.location.origin).pathname
      if (url.includes("/events")) {
        return Promise.resolve(
          new Response("", {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        )
      }
      if (path.endsWith("/conversations/prewarm")) {
        return Promise.resolve(
          envelope({
            accepted: true,
            conversation_id: "71000000-0000-4000-8000-000000000001",
          })
        )
      }
      if (path.endsWith("/model-preference")) {
        return Promise.resolve(envelope(modelPreference()))
      }
      if (path.endsWith("/capabilities")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (path.endsWith("/knowledge-bases/search-capability")) {
        return Promise.resolve(
          envelope({
            status: "available",
            reason_code: null,
            checked_at: "2026-08-13T00:00:00.000Z",
          })
        )
      }
      if (path.endsWith("/knowledge-bases")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (
        path.endsWith(`/conversations/${conversationId}/attachments`) &&
        init?.method === "DELETE"
      ) {
        return clearResponse.promise
      }
      if (path.endsWith(`/conversations/${conversationId}`)) {
        return Promise.resolve(envelope(detail()))
      }
      return Promise.resolve(new Response(null, { status: 404 }))
    })
    vi.stubGlobal("fetch", fetchMock)
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    const interaction = userEvent.setup()

    render(
      <MemoryRouter initialEntries={[`/conversations/${conversationId}`]}>
        <QueryClientProvider client={queryClient}>
          <Routes>
            <Route
              path="/conversations/:conversationId"
              element={<ConversationPage />}
            />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    )

    expect(await screen.findByText("批量清理附件")).toBeVisible()
    const send = screen.getByRole("button", { name: "发送" })
    expect(send).toBeEnabled()
    expect(send).toHaveAttribute("aria-disabled", "false")
    await interaction.hover(
      screen.getByRole("button", { name: "查看全部 4 个附件" })
    )
    await interaction.click(
      await screen.findByRole("button", { name: "清除全部" })
    )

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([request, requestInit]) => {
          const path = new URL(String(request), window.location.origin).pathname
          return (
            path.endsWith(`/conversations/${conversationId}/attachments`) &&
            requestInit?.method === "DELETE"
          )
        })
      ).toHaveLength(1)
    )
    expect(screen.getByRole("button", { name: "发送" })).toBe(send)
    expect(send).toBeDisabled()
    expect(send).toHaveAttribute("aria-disabled", "true")
    await interaction.type(
      screen.getByRole("textbox", { name: "任务输入框" }),
      "清理完成后继续"
    )
    expect(screen.getByRole("button", { name: "发送" })).toBe(send)
    expect(send).toBeDisabled()
    await waitFor(() =>
      expect(
        window.localStorage.getItem(
          `linksense.conversation-draft.v1:user-1:${conversationId}`
        )
      ).toContain("清理完成后继续")
    )

    const clearCall = fetchMock.mock.calls.find(([request, requestInit]) => {
      const path = new URL(String(request), window.location.origin).pathname
      return (
        path.endsWith(`/conversations/${conversationId}/attachments`) &&
        requestInit?.method === "DELETE"
      )
    })
    expect(JSON.parse(String(clearCall?.[1]?.body))).toEqual({
      file_ids: attachments.map((file) => file.id),
    })

    clearCompleted = true
    await act(async () => {
      clearResponse.resolve(new Response(null, { status: 204 }))
      await clearResponse.promise
    })
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "查看全部 4 个附件" })
      ).not.toBeInTheDocument()
    )
    expect(
      fetchMock.mock.calls.some(
        ([request, requestInit]) =>
          String(request).endsWith(`/conversations/${conversationId}/draft`) &&
          requestInit?.method === "PUT"
      )
    ).toBe(false)
    const attachmentDeleteCalls = fetchMock.mock.calls.filter(
      ([request, requestInit]) => {
        const path = new URL(String(request), window.location.origin).pathname
        const attachmentPath = `/conversations/${conversationId}/attachments`
        return (
          (path.endsWith(attachmentPath) ||
            path.includes(`${attachmentPath}/`)) &&
          requestInit?.method === "DELETE"
        )
      }
    )
    expect(attachmentDeleteCalls).toHaveLength(1)
    expect(
      new URL(
        String(attachmentDeleteCalls[0]?.[0]),
        window.location.origin
      ).pathname.endsWith(`/conversations/${conversationId}/attachments`)
    ).toBe(true)
    expect(screen.queryByText(/当前状态与此操作冲突/)).not.toBeInTheDocument()
  })

  it.each(["missing", "disabled", "dependency", "loading", "active"] as const)(
    "blocks application messages until usable and preserves drafts (%s)",
    async (state) => {
      let currentState = state
      const applicationId = "50000000-0000-4000-8000-000000000001"
      const conversationId = "application-availability"
      seedLocalDraft(conversationId, { input: "保留的消息草稿" })
      const fetchMock = vi.fn(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const path = new URL(String(input), window.location.origin).pathname
          if (path.endsWith(`/applications/${applicationId}`)) {
            if (currentState === "loading")
              return new Promise<Response>(() => {})
            if (currentState === "missing")
              return Promise.resolve(
                errorEnvelope(404, "APPLICATION_NOT_FOUND")
              )
            return Promise.resolve(
              envelope({
                id: applicationId,
                owner: {
                  id: "50000000-0000-4000-8000-000000000002",
                  name: "Owner",
                },
                name: "测试应用",
                icon: { type: "preset", preset: "bot" },
                description: null,
                instructions: null,
                model: "model-a",
                reasoning_effort: "medium",
                status: currentState === "disabled" ? "disabled" : "active",
                is_owner: false,
                can_manage: false,
                access_source: "direct",
                capability_count: 0,
                knowledge_base_count: 0,
                mcp_server_count: 0,
                dependencies_available: currentState !== "dependency",
                capabilities: [],
                knowledge_bases: [],
                mcp_servers: [],
                created_at: "2026-07-28T00:00:00.000Z",
                updated_at: "2026-07-28T00:00:00.000Z",
              })
            )
          }
          if (path.endsWith("/model-preference"))
            return Promise.resolve(envelope(modelPreference()))
          if (path.endsWith(`/conversations/${conversationId}`))
            return Promise.resolve(
              envelope({
                id: conversationId,
                title: "应用任务",
                project_id: null,
                updated_at: "2026-07-28T00:00:00.000Z",
                application: { id: applicationId, name: "测试应用" },
                messages: [],
                turns: [],
                attachments: [],
                artifacts: [],
                pending_requests: [],
              })
            )
          if (path.endsWith("/events"))
            return Promise.resolve(
              new Response("", {
                headers: { "content-type": "text/event-stream" },
              })
            )
          if (init?.method === "POST")
            return Promise.resolve(errorEnvelope(400, "BAD_REQUEST"))
          return Promise.resolve(envelope([]))
        }
      )
      vi.stubGlobal("fetch", fetchMock)
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      })
      render(
        <MemoryRouter initialEntries={[`/conversations/${conversationId}`]}>
          <QueryClientProvider client={queryClient}>
            <Routes>
              <Route
                path="/conversations/:conversationId"
                element={<ConversationPage />}
              />
            </Routes>
          </QueryClientProvider>
        </MemoryRouter>
      )
      if (state === "active" || state === "loading") {
        const input = await screen.findByRole("textbox", {
          name: "任务输入框",
        })
        await waitFor(() => expect(input).toHaveValue("保留的消息草稿"))
        const send = screen.getByRole("button", { name: "发送" })
        if (state === "active") {
          await waitFor(() => expect(send).toBeEnabled())
          expect(input).toBeEnabled()
        } else {
          expect(send).toBeDisabled()
          expect(input).toBeDisabled()
        }
      } else {
        const reason =
          state === "missing"
            ? "应用不存在或你无权访问。"
            : state === "disabled"
              ? "应用已停用，暂时不能开始新任务。"
              : "应用依赖的模型、插件/Skill 或知识库当前不可用。"
        const notice = await screen.findByRole("status", { name: reason })
        expect(notice).toHaveAttribute("data-slot", "alert")
        expect(notice).toHaveClass(
          "max-w-[var(--app-composer-width)]",
          "rounded-[18px]",
          "border-[color:var(--app-border)]"
        )
        expect(
          notice.querySelector("svg.lucide-circle-alert")
        ).toBeInTheDocument()
        expect(
          screen.queryByRole("textbox", { name: "任务输入框" })
        ).not.toBeInTheDocument()
        expect(
          screen.queryByRole("button", { name: "发送" })
        ).not.toBeInTheDocument()
        expect(
          fetchMock.mock.calls.some(
            ([url, init]) =>
              init?.method === "POST" && String(url).endsWith("/turns")
          )
        ).toBe(false)
        currentState = "active"
        await act(async () => {
          await queryClient.invalidateQueries({
            queryKey: ["applications", "detail", "user-1", applicationId],
          })
        })
        const restoredInput = await screen.findByRole("textbox", {
          name: "任务输入框",
        })
        await waitFor(() => {
          expect(screen.getByRole("button", { name: "发送" })).toBeEnabled()
          expect(restoredInput).toBeEnabled()
          expect(restoredInput).toHaveValue("保留的消息草稿")
        })
      }
      queryClient.clear()
    }
  )

  it.each(["codex", "pi", "dsh", "claude", "ai-sdk"] as const)("starts an application task from the Composer slash menu with %s", async (harness) => {
    const applicationId = "30000000-0000-4000-8000-000000000001"
    const conversationId = "30000000-0000-4000-8000-000000000002"
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const path = new URL(url, window.location.origin).pathname
      if (path.endsWith("/conversations/prewarm")) {
        return Promise.resolve(
          envelope({
            accepted: true,
            conversation_id: "71000000-0000-4000-8000-000000000001",
          })
        )
      }
      if (path.endsWith("/model-preference")) {
        return Promise.resolve(envelope(modelPreference()))
      }
      if (path.endsWith("/capabilities")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (path.endsWith("/knowledge-bases/search-capability")) {
        return Promise.resolve(
          envelope({
            status: "available",
            reason_code: null,
            checked_at: "2026-07-30T00:00:00.000Z",
          })
        )
      }
      if (path.endsWith("/knowledge-bases")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (path.endsWith("/applications") && init?.method === "GET") {
        return Promise.resolve(
          envelope({
            items: [
              {
                id: applicationId,
                owner: {
                  id: "30000000-0000-4000-8000-000000000003",
                  name: "管理员",
                },
                name: "运营分析助手",
                icon: { type: "preset", preset: "sparkles" },
                description: "分析运营数据",
                instructions: "分析运营数据",
                model: null,
                reasoning_effort: null,
                status: "active",
                is_owner: false,
                can_manage: false,
                access_source: "direct",
                capability_count: 0,
                knowledge_base_count: 0,
                mcp_server_count: 0,
                dependencies_available: true,
                capabilities: [],
                knowledge_bases: [],
                mcp_servers: [],
                created_at: "2026-07-30T00:00:00.000Z",
                updated_at: "2026-07-30T00:00:00.000Z",
              },
            ],
            next_cursor: null,
          })
        )
      }
      if (
        path.endsWith(`/applications/${applicationId}/conversations`) &&
        init?.method === "POST"
      ) {
        return Promise.resolve(envelope({ conversation_id: conversationId }))
      }
      return Promise.resolve(new Response(null, { status: 404 }))
    })
    vi.stubGlobal("fetch", fetchMock)
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    const interaction = userEvent.setup()

    render(
      <MemoryRouter initialEntries={["/conversations/new"]}>
        <QueryClientProvider client={queryClient}>
          <BootstrapContext.Provider
            value={{
              bootstrap: bootstrapSchema.parse({
                initialized: true,
                ai_harness: harness,
              }),
              isLoading: false,
              error: null,
              refetch: vi.fn(),
            }}
          >
            <Routes>
              <Route path="/conversations/new" element={<ConversationPage />} />
              <Route
                path="/conversations/:conversationId"
                element={<div>已进入应用任务</div>}
              />
            </Routes>
          </BootstrapContext.Provider>
        </QueryClientProvider>
      </MemoryRouter>
    )

    const composer = await screen.findByRole("textbox", { name: "任务输入框" })
    await interaction.type(composer, "/")
    if (harness !== "codex") {
      expect(screen.getByRole("option", { name: /新建任务/ })).toBeVisible()
      expect(screen.getAllByRole("option")).toHaveLength(2)
      await interaction.keyboard("app")
      expect(screen.getAllByRole("option")).toHaveLength(1)
    }
    await interaction.click(screen.getByRole("option", { name: /应用列表/ }))
    await interaction.click(
      await screen.findByRole("option", { name: /运营分析助手/ })
    )

    expect(await screen.findByText("已进入应用任务")).toBeVisible()
    expect(
      fetchMock.mock.calls.some(
        ([request, requestInit]) =>
          String(request).endsWith(
            `/api/v1/applications/${applicationId}/conversations`
          ) && requestInit?.method === "POST"
      )
    ).toBe(true)
  })

  it("waits for an off-page selected knowledge base before sending its ordered id snapshot", async () => {
    const knowledgeBaseId = "10000000-0000-4000-8000-000000000001"
    const pagedKnowledgeBaseId = "10000000-0000-4000-8000-000000000009"
    seedLocalDraft("conversation-knowledge", {
      input: "保修期多久？",
      knowledgeBaseIds: [knowledgeBaseId],
    })
    const knowledgeBase = (id: string, name: string) => ({
      id,
      name,
      description: "保修和退换政策",
      lifecycle_status: "active",
      availability_status: "enabled",
      owner: {
        id: "10000000-0000-4000-8000-000000000002",
        name: "管理员",
      },
      is_owner: true,
      access_sources: [{ type: "owner" }],
      document_count: 1,
      ready_document_count: 1,
      storage_used_bytes: 1_024,
      storage_reserved_bytes: 0,
      storage_quota_bytes: 10_240,
      permissions: {
        view_content: true,
        update: true,
        manage_documents: true,
        manage_grants: true,
        create_grants: true,
        revoke_grants: true,
        archive: true,
        restore: false,
        delete: false,
        remove_direct_share: false,
      },
      archived_at: null,
      disabled_reason: null,
      created_at: "2026-07-22T00:00:00.000Z",
      updated_at: "2026-07-22T00:00:00.000Z",
    })
    const selectedKnowledgeBaseResponse = createDeferred<Response>()
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const path = new URL(url, window.location.origin).pathname
      if (url.includes("/events")) {
        return Promise.resolve(
          new Response("", {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        )
      }
      if (url.endsWith("/api/v1/conversations/prewarm")) {
        return Promise.resolve(
          envelope({
            accepted: true,
            conversation_id: "71000000-0000-4000-8000-000000000001",
          })
        )
      }
      if (path.endsWith("/model-preference")) {
        return Promise.resolve(envelope(modelPreference()))
      }
      if (url.includes("/api/v1/capabilities")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (path.endsWith(`/knowledge-bases/${knowledgeBaseId}`)) {
        return selectedKnowledgeBaseResponse.promise
      }
      if (path.endsWith("/knowledge-bases")) {
        return Promise.resolve(
          envelope({
            items: [knowledgeBase(pagedKnowledgeBaseId, "当前分页知识库")],
            next_cursor: "10000000-0000-4000-8000-000000000010",
          })
        )
      }
      if (
        url.endsWith("/api/v1/conversations/conversation-knowledge/turns") &&
        init?.method === "POST"
      ) {
        return Promise.resolve(
          envelope({
            turn_id: "40000000-0000-4000-8000-000000000001",
            accepted: true,
            status: "starting",
          })
        )
      }
      if (url.includes("/api/v1/conversations/conversation-knowledge")) {
        return Promise.resolve(
          envelope({
            project_id: null,
            id: "conversation-knowledge",
            title: "知识库问答",
            archived: false,
            updated_at: "2026-07-22T00:00:00.000Z",
            execution_status: "idle",
            selected_knowledge_base_ids: [knowledgeBaseId],
            draft: {
              input_text: "保修期多久？",
              priority_capability_ids: [],
              knowledge_base_ids: [knowledgeBaseId],
              updated_at: "2026-07-22T00:00:00.000Z",
            },
            messages: [],
            turns: [],
            pending_requests: [],
            attachments: [],
            artifacts: [],
          })
        )
      }
      return Promise.resolve(new Response(null, { status: 404 }))
    })
    vi.stubGlobal("fetch", fetchMock)
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    const interaction = userEvent.setup()

    render(
      <MemoryRouter initialEntries={["/conversations/conversation-knowledge"]}>
        <QueryClientProvider client={queryClient}>
          <Routes>
            <Route
              path="/conversations/:conversationId"
              element={<ConversationPage />}
            />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    )

    const composer = await screen.findByRole("textbox", { name: "任务输入框" })
    await waitFor(() => expect(composer).toHaveValue("保修期多久？"))
    const sendButton = screen.getByRole("button", { name: "发送" })
    await waitFor(() => expect(sendButton).toBeDisabled())

    await interaction.click(sendButton)
    await interaction.click(composer)
    await interaction.keyboard("{Enter}")
    expect(
      fetchMock.mock.calls.filter(
        ([input, init]) =>
          String(input).endsWith(
            "/api/v1/conversations/conversation-knowledge/turns"
          ) && init?.method === "POST"
      )
    ).toHaveLength(0)

    selectedKnowledgeBaseResponse.resolve(
      envelope(knowledgeBase(knowledgeBaseId, "售后知识库"))
    )
    expect(
      await screen.findByRole("button", { name: "移除知识库 售后知识库" })
    ).toBeVisible()
    await waitFor(() => expect(sendButton).toBeEnabled())
    await interaction.click(sendButton)

    await waitFor(() => {
      const turnCall = fetchMock.mock.calls.find(
        ([input, init]) =>
          String(input).endsWith(
            "/api/v1/conversations/conversation-knowledge/turns"
          ) && init?.method === "POST"
      )
      expect(turnCall).toBeDefined()
      expect(JSON.parse(String(turnCall?.[1]?.body))).toMatchObject({
        input_text: "保修期多久？",
        priority_capability_ids: [],
        knowledge_base_ids: [knowledgeBaseId],
      })
    })
    expect(
      screen.getByRole("button", { name: "移除知识库 售后知识库" })
    ).toBeVisible()
  })

  it("keeps a successfully verified selection when the knowledge-base list fails", async () => {
    const knowledgeBaseId = "12000000-0000-4000-8000-000000000001"
    const knowledgeBase = activeKnowledgeBase(knowledgeBaseId, "售后知识库")
    seedLocalDraft("conversation-list-failure", {
      input: "保修期多久？",
      knowledgeBaseIds: [knowledgeBaseId],
    })
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const path = new URL(url, window.location.origin).pathname
      if (url.includes("/events")) {
        return Promise.resolve(
          new Response("", {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        )
      }
      if (path.endsWith("/conversations/prewarm")) {
        return Promise.resolve(
          envelope({
            accepted: true,
            conversation_id: "71000000-0000-4000-8000-000000000001",
          })
        )
      }
      if (path.endsWith("/model-preference")) {
        return Promise.resolve(envelope(modelPreference()))
      }
      if (path.endsWith("/capabilities")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (path.endsWith("/knowledge-bases/search-capability")) {
        return Promise.resolve(
          envelope({
            status: "available",
            reason_code: null,
            checked_at: "2026-07-22T00:00:00.000Z",
          })
        )
      }
      if (path.endsWith(`/knowledge-bases/${knowledgeBaseId}`)) {
        return Promise.resolve(envelope(knowledgeBase))
      }
      if (path.endsWith("/knowledge-bases")) {
        return Promise.resolve(
          errorEnvelope(503, "KNOWLEDGE_BASE_LIST_UNAVAILABLE")
        )
      }
      if (
        path.endsWith("/conversations/conversation-list-failure/draft") &&
        init?.method === "PUT"
      ) {
        const body = JSON.parse(String(init.body)) as {
          input_text: string
          priority_capability_ids: string[]
          knowledge_base_ids: string[]
        }
        return Promise.resolve(
          envelope({
            ...body,
            updated_at: "2026-07-22T00:00:01.000Z",
          })
        )
      }
      if (
        path.endsWith("/conversations/conversation-list-failure/turns") &&
        init?.method === "POST"
      ) {
        return Promise.resolve(
          envelope({
            turn_id: "42000000-0000-4000-8000-000000000001",
            accepted: true,
            status: "starting",
          })
        )
      }
      if (path.endsWith("/conversations/conversation-list-failure")) {
        return Promise.resolve(
          envelope({
            project_id: null,
            id: "conversation-list-failure",
            title: "知识库列表故障",
            archived: false,
            updated_at: "2026-07-22T00:00:00.000Z",
            execution_status: "idle",
            selected_knowledge_base_ids: [knowledgeBaseId],
            draft: {
              input_text: "保修期多久？",
              priority_capability_ids: [],
              knowledge_base_ids: [knowledgeBaseId],
              updated_at: "2026-07-22T00:00:00.000Z",
            },
            messages: [],
            turns: [],
            pending_requests: [],
            attachments: [],
            artifacts: [],
          })
        )
      }
      return Promise.resolve(new Response(null, { status: 404 }))
    })
    vi.stubGlobal("fetch", fetchMock)
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    const interaction = userEvent.setup()

    render(
      <MemoryRouter
        initialEntries={["/conversations/conversation-list-failure"]}
      >
        <QueryClientProvider client={queryClient}>
          <Routes>
            <Route
              path="/conversations/:conversationId"
              element={<ConversationPage />}
            />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    )

    const selectedChip = await screen.findByRole("button", {
      name: "移除知识库 售后知识库",
    })
    expect(selectedChip.closest(".knowledge-base-chip")).not.toHaveAttribute(
      "data-unavailable"
    )
    const sendButton = screen.getByRole("button", { name: "发送" })
    await waitFor(() => expect(sendButton).toBeEnabled())
    await interaction.click(sendButton)

    await waitFor(() => {
      const turnCall = fetchMock.mock.calls.find(
        ([request, requestInit]) =>
          String(request).endsWith(
            "/api/v1/conversations/conversation-list-failure/turns"
          ) && requestInit?.method === "POST"
      )
      expect(turnCall).toBeDefined()
      expect(JSON.parse(String(turnCall?.[1]?.body))).toMatchObject({
        input_text: "保修期多久？",
        knowledge_base_ids: [knowledgeBaseId],
      })
    })
  })

  it.each([
    {
      name: "只提交仍然可用的交集",
      includeActive: true,
      expectedKnowledgeBaseIds: ["11000000-0000-4000-8000-000000000001"],
    },
    {
      name: "有效交集为空时仍正常提交",
      includeActive: false,
      expectedKnowledgeBaseIds: [] as string[],
    },
  ])("$name", async ({ includeActive, expectedKnowledgeBaseIds }) => {
    const activeId = "11000000-0000-4000-8000-000000000001"
    const archivedId = "11000000-0000-4000-8000-000000000002"
    const disabledId = "11000000-0000-4000-8000-000000000003"
    const revokedId = "11000000-0000-4000-8000-000000000004"
    const selectedIds = [
      ...(includeActive ? [activeId] : []),
      archivedId,
      disabledId,
      revokedId,
    ]
    seedLocalDraft("conversation-valid-intersection", {
      input: "查询当前可用资料",
      knowledgeBaseIds: selectedIds,
    })
    const knowledgeBase = (
      id: string,
      name: string,
      overrides: Record<string, unknown> = {}
    ) => ({
      id,
      name,
      description: null,
      lifecycle_status: "active",
      availability_status: "enabled",
      owner: {
        id: "11000000-0000-4000-8000-000000000010",
        name: "管理员",
      },
      is_owner: true,
      access_sources: [{ type: "owner" }],
      document_count: 1,
      ready_document_count: 1,
      storage_used_bytes: 1_024,
      storage_reserved_bytes: 0,
      storage_quota_bytes: 10_240,
      permissions: {
        view_content: true,
        update: true,
        manage_documents: true,
        manage_grants: true,
        create_grants: true,
        revoke_grants: true,
        archive: true,
        restore: false,
        delete: false,
        remove_direct_share: false,
      },
      archived_at: null,
      disabled_reason: null,
      created_at: "2026-07-22T00:00:00.000Z",
      updated_at: "2026-07-22T00:00:00.000Z",
      ...overrides,
    })
    const active = knowledgeBase(activeId, "有效知识库")
    const archived = knowledgeBase(archivedId, "已归档库", {
      lifecycle_status: "archived",
      archived_at: "2026-07-22T01:00:00.000Z",
    })
    const disabled = knowledgeBase(disabledId, "已停用库", {
      availability_status: "disabled",
      disabled_reason: "治理停用",
    })
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const path = new URL(url, window.location.origin).pathname
      if (url.includes("/events")) {
        return Promise.resolve(
          new Response("", {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        )
      }
      if (path.endsWith("/conversations/prewarm")) {
        return Promise.resolve(
          envelope({
            accepted: true,
            conversation_id: "71000000-0000-4000-8000-000000000001",
          })
        )
      }
      if (path.endsWith("/model-preference")) {
        return Promise.resolve(envelope(modelPreference()))
      }
      if (path.endsWith("/capabilities")) {
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      }
      if (path.endsWith("/knowledge-bases/search-capability")) {
        return Promise.resolve(
          envelope({
            status: "available",
            reason_code: null,
            checked_at: "2026-07-22T00:00:00.000Z",
          })
        )
      }
      if (path.endsWith(`/knowledge-bases/${archivedId}`)) {
        return Promise.resolve(envelope(archived))
      }
      if (path.endsWith(`/knowledge-bases/${disabledId}`)) {
        return Promise.resolve(envelope(disabled))
      }
      if (path.endsWith(`/knowledge-bases/${revokedId}`)) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              success: false,
              error: {
                code: "KNOWLEDGE_BASE_ACCESS_DENIED",
                message: "Forbidden",
              },
            }),
            {
              status: 403,
              headers: { "content-type": "application/json" },
            }
          )
        )
      }
      if (path.endsWith("/knowledge-bases")) {
        return Promise.resolve(envelope({ items: [active], next_cursor: null }))
      }
      if (
        path.endsWith("/conversations/conversation-valid-intersection/draft") &&
        init?.method === "PUT"
      ) {
        const body = JSON.parse(String(init.body)) as {
          input_text: string
          priority_capability_ids: string[]
          knowledge_base_ids: string[]
        }
        return Promise.resolve(
          envelope({
            ...body,
            updated_at: "2026-07-22T00:00:01.000Z",
          })
        )
      }
      if (
        path.endsWith("/conversations/conversation-valid-intersection/turns") &&
        init?.method === "POST"
      ) {
        return Promise.resolve(
          envelope({
            turn_id: "41000000-0000-4000-8000-000000000001",
            accepted: true,
            status: "starting",
          })
        )
      }
      if (path.endsWith("/conversations/conversation-valid-intersection")) {
        return Promise.resolve(
          envelope({
            project_id: null,
            id: "conversation-valid-intersection",
            title: "权限变化测试",
            archived: false,
            updated_at: "2026-07-22T00:00:00.000Z",
            execution_status: "idle",
            selected_knowledge_base_ids: selectedIds,
            draft: {
              input_text: "查询当前可用资料",
              priority_capability_ids: [],
              knowledge_base_ids: selectedIds,
              updated_at: "2026-07-22T00:00:00.000Z",
            },
            messages: [],
            turns: [],
            pending_requests: [],
            attachments: [],
            artifacts: [],
          })
        )
      }
      return Promise.resolve(new Response(null, { status: 404 }))
    })
    vi.stubGlobal("fetch", fetchMock)
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    const interaction = userEvent.setup()

    render(
      <MemoryRouter
        initialEntries={["/conversations/conversation-valid-intersection"]}
      >
        <QueryClientProvider client={queryClient}>
          <Routes>
            <Route
              path="/conversations/:conversationId"
              element={<ConversationPage />}
            />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    )

    expect(
      await screen.findByRole("button", { name: "移除知识库 已归档库" })
    ).toBeVisible()
    expect(
      screen
        .getByRole("button", { name: "移除知识库 已归档库" })
        .closest(".knowledge-base-chip")
    ).toHaveTextContent("已归档库 · 知识库已不可用")
    expect(
      screen
        .getByRole("button", { name: "移除知识库 已停用库" })
        .closest(".knowledge-base-chip")
    ).toHaveTextContent("已停用库 · 知识库已不可用")

    await interaction.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() => {
      const turnCall = fetchMock.mock.calls.find(
        ([request, requestInit]) =>
          String(request).endsWith(
            "/api/v1/conversations/conversation-valid-intersection/turns"
          ) && requestInit?.method === "POST"
      )
      expect(turnCall).toBeDefined()
      expect(JSON.parse(String(turnCall?.[1]?.body))).toMatchObject({
        input_text: "查询当前可用资料",
        knowledge_base_ids: expectedKnowledgeBaseIds,
      })
    })
  })

  it.each([
    {
      name: "创建者",
      isOwner: true,
      accessSource: "owner",
      expectedLabel: "AISG Policy",
      model: "model-a",
    },
    {
      name: "组织内共享用户",
      isOwner: false,
      accessSource: "direct",
      expectedLabel: "应用托管知识库",
      model: "model-a",
    },
    {
      name: "未固定模型的应用用户",
      isOwner: true,
      accessSource: "owner",
      expectedLabel: "AISG Policy",
      model: null,
    },
  ])(
    "为$name正确显示应用会话的知识库标识",
    async ({ isOwner, accessSource, expectedLabel, model }) => {
      const interaction = userEvent.setup()
      const applicationId = "50000000-0000-4000-8000-000000000001"
      const knowledgeBaseId = "50000000-0000-4000-8000-000000000002"
      const conversationId = "conversation-application-knowledge"
      const fetchMock = vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        const path = new URL(url, window.location.origin).pathname
        if (url.includes("/events")) {
          return Promise.resolve(
            new Response("", {
              status: 200,
              headers: { "content-type": "text/event-stream" },
            })
          )
        }
        if (path.endsWith("/conversations/prewarm")) {
          return Promise.resolve(
            envelope({
              accepted: true,
              conversation_id: "71000000-0000-4000-8000-000000000001",
            })
          )
        }
        if (
          path.endsWith(`/conversations/${conversationId}/model-preference`)
        ) {
          return Promise.resolve(envelope(modelPreference()))
        }
        if (path.endsWith(`/applications/${applicationId}`)) {
          return Promise.resolve(
            envelope({
              id: applicationId,
              owner: {
                id: "50000000-0000-4000-8000-000000000003",
                name: "应用创建者",
              },
              name: "AISG学校政策问答助手",
              icon: { type: "preset", preset: "bot" },
              description: null,
              instructions: isOwner ? "仅根据应用知识库回答。" : null,
              model,
              reasoning_effort: model === null ? null : "medium",
              status: "active",
              is_owner: isOwner,
              can_manage: isOwner,
              access_source: accessSource,
              capability_count: 0,
              knowledge_base_count: 1,
              mcp_server_count: 0,
              dependencies_available: true,
              capabilities: [],
              knowledge_bases: isOwner
                ? [
                    {
                      id: knowledgeBaseId,
                      name: "AISG Policy",
                      lifecycle_status: "active",
                      availability_status: "enabled",
                      available: true,
                      updated_at: "2026-07-28T00:00:00.000Z",
                    },
                  ]
                : [],
              mcp_servers: [],
              created_at: "2026-07-28T00:00:00.000Z",
              updated_at: "2026-07-28T00:00:00.000Z",
            })
          )
        }
        if (path.endsWith(`/conversations/${conversationId}`)) {
          return Promise.resolve(
            envelope({
              project_id: null,
              id: conversationId,
              title: "应用知识库问答",
              archived: false,
              updated_at: "2026-07-28T00:00:00.000Z",
              execution_status: "completed",
              application: {
                id: applicationId,
                name: "AISG学校政策问答助手",
              },
              selected_knowledge_base_ids: [],
              draft: {
                input_text: "",
                priority_capability_ids: [],
                knowledge_base_ids: [],
                updated_at: "2026-07-28T00:00:00.000Z",
              },
              messages: [
                {
                  id: "application-message-user",
                  role: "user",
                  turn_id: "application-turn",
                  content: "如何修改 O365 密码？",
                  selected_knowledge_base_ids: [knowledgeBaseId],
                  application: {
                    id: applicationId,
                    name: "AISG学校政策问答助手",
                  },
                  created_at: "2026-07-28T00:00:00.000Z",
                },
                {
                  id: "application-message-assistant",
                  role: "assistant",
                  turn_id: "application-turn",
                  content: "请按照学校政策页面中的步骤操作。",
                  created_at: "2026-07-28T00:00:01.000Z",
                },
              ],
              turns: [
                {
                  id: "application-turn",
                  status: "completed",
                  started_at: "2026-07-28T00:00:00.000Z",
                  completed_at: "2026-07-28T00:00:01.000Z",
                },
              ],
              pending_requests: [],
              attachments: [],
              artifacts: [],
            })
          )
        }
        return Promise.resolve(new Response(null, { status: 404 }))
      })
      vi.stubGlobal("fetch", fetchMock)
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      })

      render(
        <MemoryRouter initialEntries={[`/conversations/${conversationId}`]}>
          <QueryClientProvider client={queryClient}>
            <Routes>
              <Route
                path="/conversations/:conversationId"
                element={
                  <ConversationPage
                    headerActions={
                      <button type="button" aria-label="隐藏聊天" />
                    }
                  />
                }
              />
            </Routes>
          </QueryClientProvider>
        </MemoryRouter>
      )

      expect(await screen.findByText(expectedLabel)).toBeVisible()
      expect(
        screen.queryByRole("link", { name: "Powered by LinkSense" })
      ).not.toBeInTheDocument()
      const managedLabel = "此任务由应用“AISG学校政策问答助手”管理"
      expect(screen.queryByText(managedLabel)).toBeNull()
      const managedInfoButton = screen.getByRole("button", {
        name: managedLabel,
      })
      const taskTitle = screen.getByRole("heading", {
        name: "应用知识库问答",
      })
      const hideChatButton = screen.getByRole("button", { name: "隐藏聊天" })
      const taskOverviewButton = screen.getByRole("button", {
        name: /^(打开|关闭)会话侧栏$/u,
      })
      expect(
        taskOverviewButton.compareDocumentPosition(hideChatButton) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      const titleActions = taskTitle.closest(".conversation-title-actions")
      const applicationIcon = titleActions?.querySelector(
        ".conversation-title-application-icon"
      )

      expect(managedInfoButton).toHaveClass(
        "conversation-application-info-trigger"
      )
      expect(managedInfoButton.closest(".conversation-title-actions")).toBe(
        titleActions
      )
      expect(applicationIcon).not.toBeNull()
      if (!applicationIcon) {
        throw new Error("Expected the application logo before the task title")
      }
      expect(applicationIcon.querySelector("img")).toHaveAttribute(
        "src",
        applicationIconArtwork.bot
      )
      expect(applicationIcon.querySelector("img")).toHaveClass("size-full")
      expect(applicationIcon.querySelector("img")).toHaveAttribute("alt", "")
      expect(
        applicationIcon.compareDocumentPosition(taskTitle) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(
        taskTitle.compareDocumentPosition(managedInfoButton) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(document.querySelector(".conversation-application-notice")).toBe(
        null
      )

      await interaction.hover(managedInfoButton)

      const managedTitle = await screen.findByText(managedLabel)
      const managedCard = managedTitle.closest(
        ".conversation-application-info-card"
      )
      expect(managedTitle).toHaveClass("conversation-application-info-title")
      expect(managedCard).not.toBeNull()
      expect(managedCard).toHaveTextContent(managedLabel)
      expect(managedCard).toHaveTextContent(
        model === null
          ? "插件、Skill、知识库和指令"
          : "模型、插件、Skill 和知识库由应用创建者维护"
      )
      expect(managedCard?.closest(".conversation-top-bar")).toBeNull()
      expect(document.querySelector(".conversation-top-notice")).toBeNull()
      expect(screen.queryByText("知识库已不可用")).toBeNull()
      expect(
        fetchMock.mock.calls.some(([request]) =>
          String(request).endsWith(`/api/v1/applications/${applicationId}`)
        )
      ).toBe(true)
      if (!isOwner) {
        expect(screen.queryByText("AISG Policy")).toBeNull()
      }
      if (model === null) {
        await waitFor(() =>
          expect(
            fetchMock.mock.calls.some(([request]) =>
              String(request).endsWith(
                `/api/v1/conversations/${conversationId}/model-preference`
              )
            )
          ).toBe(true)
        )
        expect(
          await screen.findByRole("button", { name: "选择模型与推理强度" })
        ).toBeVisible()
      } else {
        expect(
          screen.queryByRole("button", { name: "选择模型与推理强度" })
        ).toBeNull()
      }
    }
  )
})

function PrewarmProbePage() {
  const navigate = useNavigate()
  return (
    <>
      <button onClick={() => navigate("/conversations/existing-prewarm-task")}>
        测试切换已有任务
      </button>
      <button onClick={() => navigate("/conversations/new")}>
        测试切换新任务
      </button>
      <ConversationPage />
    </>
  )
}

function renderPrewarmPage(
  aiHarness?: AiHarnessKind,
  existingHarness: AiHarnessKind = "codex",
  selectionRequired = false,
  preference = modelPreference(),
  knowledge?: { enabled: boolean; cached?: ReturnType<typeof activeKnowledgeBase> }
) {
  const createdId = "71000000-0000-4000-8000-000000000008"
  const createdTask = {
    ...conversation(createdId, "Text task"),
    archived: false,
    ai_harness: aiHarness ?? "codex",
  }
  const prewarms: Array<{
    body: unknown
    response: ReturnType<typeof createDeferred<Response>>
  }> = []
  const createdBodies: unknown[] = []
  const turnStartBodies: unknown[] = []
  const modelPreferenceUpdates: unknown[] = []
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), window.location.origin).pathname
      if (path.endsWith("/conversations/prewarm")) {
        const response = createDeferred<Response>()
        prewarms.push({
          body: JSON.parse(String(init?.body)) as unknown,
          response,
        })
        return response.promise
      }
      if (path.endsWith("/model-preference") && init?.method === "PUT") {
        const update = updateModelPreferenceSchema.parse(JSON.parse(String(init.body)))
        modelPreferenceUpdates.push(update)
        return Promise.resolve(envelope({ ...preference, ...update }))
      }
      if (path.endsWith("/model-preference"))
        return Promise.resolve(envelope(preference))
      if (path.endsWith("/capabilities") || path.endsWith("/knowledge-bases"))
        return Promise.resolve(envelope({ items: [], next_cursor: null }))
      if (path.endsWith("/knowledge-bases/search-capability"))
        return Promise.resolve(
          envelope({
            status: "available",
            reason_code: null,
            checked_at: "2026-09-08T00:00:00.000Z",
          })
        )
      if (path.endsWith("/conversations") && init?.method === "POST") {
        createdBodies.push(JSON.parse(String(init.body)) as unknown)
        return Promise.resolve(
          aiHarness
            ? envelope(createdTask)
            : errorEnvelope(503, "RUNNER_UNAVAILABLE")
        )
      }
      if (
        path.endsWith(`/conversations/${createdId}/turns`) &&
        init?.method === "POST"
      ) {
        turnStartBodies.push(JSON.parse(String(init.body)) as unknown)
        return Promise.resolve(
          envelope({
            accepted: true,
            turn_id: "40000000-0000-4000-8000-000000000008",
            status: "starting",
          })
        )
      }
      if (path.endsWith(`/conversations/${createdId}`))
        return Promise.resolve(envelope(createdTask))
      if (path.endsWith("/events"))
        return Promise.resolve(
          new Response("", { headers: { "content-type": "text/event-stream" } })
        )
      if (path.endsWith("/conversations/existing-prewarm-task"))
        return Promise.resolve(
          envelope({
            project_id: null,
            id: "existing-prewarm-task",
            title: "已有任务",
            ai_harness: existingHarness,
            archived: false,
            updated_at: "2026-09-08T00:00:00.000Z",
            execution_status: "idle",
            messages: [],
            turns: [],
            pending_requests: [],
            attachments: [],
            artifacts: [],
          })
        )
      return Promise.resolve(new Response(null, { status: 404 }))
    })
  )
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  if (knowledge?.cached) {
    queryClient.setQueryData(
      knowledgeBaseQueryKeys.list({
        lifecycle: "active",
        scope: "all",
        search: "",
      }),
      {
        pages: [{ items: [knowledge.cached], next_cursor: null }],
        pageParams: [undefined],
      }
    )
  }
  render(
    <MemoryRouter initialEntries={["/conversations/new"]}>
      <QueryClientProvider client={queryClient}>
        <BootstrapContext.Provider
          value={{
            bootstrap: bootstrapSchema.parse({
              initialized: true,
              ai_harness: aiHarness,
              knowledge: knowledge && { enabled: knowledge.enabled },
              default_ai_harness_selection_required: selectionRequired,
            }),
            isLoading: false,
            error: null,
            refetch: () => {},
          }}
        >
          <Routes>
            <Route
              path="/conversations/:conversationId"
              element={<PrewarmProbePage />}
            />
          </Routes>
        </BootstrapContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>
  )
  return {
    prewarms,
    createdBodies,
    turnStartBodies,
    modelPreferenceUpdates,
    async resolvePrewarm(index: number, id: string) {
      const request = prewarms[index]
      if (!request) throw new Error("prewarm request missing")
      await act(async () => {
        request.response.resolve(
          envelope({ accepted: true, conversation_id: id })
        )
        await request.response.promise
      })
    },
  }
}


describe("ConversationPage knowledge feature gating", () => {
  beforeEach(async () => {
    window.localStorage.clear()
    setAccessToken("conversation-knowledge-gating-token")
    await i18n.changeLanguage("zh-CN")
  })

  afterEach(() => {
    cleanup()
    setAccessToken(null)
    vi.unstubAllGlobals()
  })

  async function renderCoreAwareConversation(knowledgeEnabled: boolean) {
    const requestedPaths: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = new URL(String(input), window.location.origin).pathname
        requestedPaths.push(path)
        if (path.endsWith("/knowledge-bases/search-capability")) {
          return Promise.resolve(
            envelope({
              status: "available",
              reason_code: null,
              checked_at: "2026-07-11T08:43:00.000Z",
            })
          )
        }
        if (path.endsWith("/knowledge-bases")) {
          return Promise.resolve(envelope({ items: [], next_cursor: null }))
        }
        if (path.endsWith("/model-preference")) {
          return Promise.resolve(envelope(modelPreference()))
        }
        return Promise.resolve(errorEnvelope(404, "NOT_FOUND"))
      })
    )
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    const bootstrap = bootstrapSchema.parse({
      initialized: true,
      ai_harness: "codex",
      knowledge: { enabled: knowledgeEnabled },
    })
    render(
      <MemoryRouter initialEntries={["/conversations/new"]}>
        <QueryClientProvider client={queryClient}>
          <BootstrapContext.Provider
            value={{
              bootstrap,
              isLoading: false,
              error: null,
              refetch: () => undefined,
            }}
          >
            <Routes>
              <Route
                path="/conversations/:conversationId"
                element={<ConversationPage />}
              />
            </Routes>
          </BootstrapContext.Provider>
        </QueryClientProvider>
      </MemoryRouter>
    )
    await waitFor(() =>
      expect(
        requestedPaths.some(
          (p) =>
            p.includes("/model-preference") ||
            p.includes("/personalization") ||
            p.includes("/capabilities")
        )
      ).toBe(true)
    )
    await new Promise((resolve) => setTimeout(resolve, 80))
    return requestedPaths
  }

  it("does not request knowledge bases or search capability on Core conversations", async () => {
    const paths = await renderCoreAwareConversation(false)
    expect(paths.some((p) => p.endsWith("/knowledge-bases"))).toBe(false)
    expect(paths.some((p) => p.endsWith("/knowledge-bases/search-capability"))).toBe(
      false
    )
    expect(screen.queryByText(i18n.t("errors.invalidResponse"))).toBeNull()
  })

  it("hides the knowledge picker in Core's Add menu without refetching", async () => {
    const interaction = userEvent.setup()
    const paths = await renderCoreAwareConversation(false)
    await interaction.click(screen.getByRole("button", { name: "添加内容" }))
    expect(screen.getByRole("option", { name: "本地文件" })).toBeVisible()
    expect(screen.queryByRole("option", { name: "知识库" })).toBeNull()
    expect(paths.filter((path) => path.includes("/knowledge-bases"))).toEqual([])
  })

  it("hides the knowledge command in Core's slash menu", async () => {
    const interaction = userEvent.setup()
    const paths = await renderCoreAwareConversation(false)
    await interaction.type(
      screen.getByRole("textbox", { name: "任务输入框" }),
      "/"
    )
    expect(screen.getByRole("option", { name: /插件列表/ })).toBeVisible()
    expect(screen.queryByRole("option", { name: /知识库列表/ })).toBeNull()
    expect(paths.filter((path) => path.includes("/knowledge-bases"))).toEqual([])
  })

  it("sends a restored Full draft on Core without cached or missing knowledge references", async () => {
    const cachedId = "11000000-0000-4000-8000-000000000001"
    const missingId = "11000000-0000-4000-8000-000000000002"
    seedLocalDraft("new", {
      input: "保修期多久？",
      knowledgeBaseIds: [cachedId, missingId],
    })
    const { turnStartBodies } = renderPrewarmPage(
      "codex",
      "codex",
      false,
      modelPreference(),
      { enabled: false, cached: activeKnowledgeBase(cachedId, "售后知识库") }
    )
    const send = await screen.findByRole("button", { name: "发送" })
    await waitFor(() => expect(send).toBeEnabled())
    expect(
      screen.getAllByRole("button", { name: "移除知识库 知识库已不可用" })
    ).toHaveLength(2)
    await userEvent.click(send)
    await waitFor(() =>
      expect(turnStartBodies).toMatchObject([
        { input_text: "保修期多久？", knowledge_base_ids: [] },
      ])
    )
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).includes("/knowledge-bases"))
    ).toEqual([])
  })

  it("still loads knowledge bases on the new conversation page when knowledge is enabled", async () => {
    const paths = await renderCoreAwareConversation(true)
    await waitFor(() =>
      expect(paths.some((p) => p.endsWith("/knowledge-bases"))).toBe(true)
    )
    expect(paths.some((p) => p.endsWith("/knowledge-bases/search-capability"))).toBe(
      true
    )
  })
})
