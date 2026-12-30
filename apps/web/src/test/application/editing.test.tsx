import { act, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import {
  setupApplicationTests,
  installApiMock,
  json,
  renderApp,
} from "./fixture"

describe("LinkSense application", () => {
  setupApplicationTests()
  it.each(["zh-CN", "en-US"] as const)(
    "does not offer message forking for a completed V2 conversation in %s",
    async (language) => {
      const { requests } = installApiMock({
        initialLanguage: language,
        conversationOverride: {
          execution_status: "completed",
          messages: [
            {
              id: "m2",
              role: "assistant",
              turn_id: "turn-1",
              phase: "final_answer",
              content: "原始风险评估。",
            },
          ],
          turns: [{ id: "turn-1", status: "completed" }],
          running_turn: null,
          pending_requests: [],
        },
      })
      renderApp()

      await screen.findByText("原始风险评估。")
      const buttonName =
        language === "zh-CN" ? "分支到新聊天" : "Branch to new chat"
      expect(
        screen.queryByRole("button", { name: buttonName })
      ).not.toBeInTheDocument()
      expect(
        requests.some(
          (request) =>
            request.path === "/api/v1/conversations/c1/messages/m2/fork" &&
            request.method === "POST"
        )
      ).toBe(false)
    }
  )

  it("does not offer edit-and-regenerate while preserving normal follow-up submission", async () => {
    const { requests } = installApiMock({
      conversationOverride: {
        execution_status: "completed",
        messages: [
          {
            id: "m1",
            role: "user",
            turn_id: "turn-1",
            created_at: "2026-07-11T08:00:00.000Z",
            updated_at: "2026-07-11T08:00:00.000Z",
            content: "请评估活动风险",
          },
          {
            id: "m2",
            role: "assistant",
            turn_id: "turn-1",
            phase: "final_answer",
            created_at: "2026-07-11T08:00:03.000Z",
            content: "原始风险评估。",
          },
        ],
        turns: [
          {
            id: "turn-1",
            status: "completed",
            started_at: "2026-07-11T08:00:00.000Z",
            completed_at: "2026-07-11T08:00:03.000Z",
          },
        ],
        running_turn: null,
        pending_requests: [],
      },
    })
    const interaction = userEvent.setup()
    renderApp()

    const userMessage = await screen.findByRole("article", { name: "用户消息" })
    expect(
      within(userMessage).queryByRole("button", { name: "编辑消息" })
    ).not.toBeInTheDocument()
    expect(screen.getByText("原始风险评估。")).toBeVisible()

    const composer = screen.getByRole("textbox", { name: "任务输入框" })
    await interaction.type(composer, "补充新的要求")
    await interaction.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() =>
      expect(
        requests.find(
          (request) =>
            request.path === "/api/v1/conversations/c1/turns" &&
            request.method === "POST"
        )?.body
      ).toEqual({
        input_text: "补充新的要求",
        priority_capability_ids: [],
        knowledge_base_ids: [],
        collaboration_mode: "default",
        idempotency_key: expect.any(String),
      })
    )
    expect(
      requests.some(
        (request) =>
          request.path ===
            "/api/v1/conversations/c1/messages/m1/regenerate" &&
          request.method === "POST"
      )
    ).toBe(false)
    expect(screen.getByText("原始风险评估。")).toBeVisible()
  })

  it("loads a persisted draft image as a thumbnail and opens the shared preview", async () => {
    const originalCreateObjectUrl = Object.getOwnPropertyDescriptor(
      URL,
      "createObjectURL"
    )
    const originalRevokeObjectUrl = Object.getOwnPropertyDescriptor(
      URL,
      "revokeObjectURL"
    )
    const createObjectURL = vi.fn(() => "blob:draft-image-preview")
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectURL,
    })
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: revokeObjectURL,
    })

    try {
      const { requests } = installApiMock({
        conversationOverride: {
          turns: [],
          running_turn: null,
          execution_status: "idle",
          attachments: [
            {
              id: "draft-image-1",
              name: "活动现场.png",
              mime_type: "image/png",
              kind: "attachment",
              status: "staged",
              size: 1024,
            },
          ],
        },
      })
      const interaction = userEvent.setup()
      const view = renderApp()

      const preview = await screen.findByRole(
        "button",
        { name: "预览图片 活动现场.png" },
        { timeout: 3_000 }
      )
      expect(createObjectURL).toHaveBeenCalledOnce()
      expect(
        requests.some(
          (request) =>
            request.path ===
              "/api/v1/conversations/c1/attachments/draft-image-1/content" &&
            request.method === "GET"
        )
      ).toBe(true)

      await interaction.click(preview)
      expect(
        await screen.findByRole("img", { name: "活动现场.png" })
      ).toHaveAttribute("src", "blob:draft-image-preview")

      vi.useFakeTimers()
      view.unmount()
      expect(revokeObjectURL).not.toHaveBeenCalled()
      await act(async () => vi.advanceTimersByTime(2_000))
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:draft-image-preview")
    } finally {
      if (originalCreateObjectUrl) {
        Object.defineProperty(URL, "createObjectURL", originalCreateObjectUrl)
      } else {
        Reflect.deleteProperty(URL, "createObjectURL")
      }
      if (originalRevokeObjectUrl) {
        Object.defineProperty(URL, "revokeObjectURL", originalRevokeObjectUrl)
      } else {
        Reflect.deleteProperty(URL, "revokeObjectURL")
      }
    }
  })

  it("interrupts once without an error when Stop is clicked before the turn start receipt", async () => {
    let resolveTurnStart: ((response: Response) => void) | undefined
    const { requests } = installApiMock({
      conversationOverride: {
        turns: [],
        running_turn: null,
        execution_status: "idle",
      },
      turnStartResponse: async () =>
        new Promise((resolve) => {
          resolveTurnStart = resolve
        }),
    })
    const interaction = userEvent.setup()
    renderApp()

    const composer = await screen.findByRole(
      "textbox",
      { name: "任务输入框" },
      { timeout: 3_000 }
    )
    await interaction.type(composer, "立即显示这条消息")
    await interaction.click(screen.getByRole("button", { name: "发送" }))

    const optimisticUserMessage = (
      await screen.findAllByRole("article", {
        name: "用户消息",
      })
    ).find((element) => element.textContent?.includes("立即显示这条消息"))
    expect(optimisticUserMessage).toBeDefined()
    expect(
      within(optimisticUserMessage as HTMLElement).getByText("立即显示这条消息")
    ).toBeVisible()
    expect(screen.getByText("正在思考", { exact: true })).toBeVisible()
    expect(screen.queryByText("正在启动任务", { exact: true })).toBeNull()
    expect(screen.queryByText("正在准备执行…")).toBeNull()
    const stop = screen.getByRole("button", { name: "停止" })
    expect(stop).toBeEnabled()
    await interaction.click(stop)
    expect(
      requests.some(
        (request) =>
          request.path.includes("/interrupt") && request.method === "POST"
      )
    ).toBe(false)
    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.path === "/api/v1/conversations/c1/turns" &&
            request.method === "POST"
        )
      ).toBe(true)
    )
    expect(
      requests.some(
        (request) =>
          request.path === "/api/v1/conversations/c1/draft" &&
          request.method === "PUT"
      )
    ).toBe(false)

    resolveTurnStart?.(
      json(
        {
          success: true,
          data: {
            turn_id: "00000000-0000-4000-8000-000000000001",
            accepted: true,
            status: "starting",
          },
        },
        202
      )
    )

    await waitFor(() =>
      expect(
        requests.filter(
          (request) =>
            request.path ===
              "/api/v1/conversations/c1/turns/00000000-0000-4000-8000-000000000001/interrupt" &&
            request.method === "POST"
        )
      ).toHaveLength(1)
    )
    await waitFor(() => expect(composer).toHaveValue(""))
    await waitFor(() =>
      expect(
        document.querySelector('button[aria-label="正在中断…"]')
      ).toBeNull()
    )
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("queues a consecutive submission with a distinct operation", async () => {
    const { requests } = installApiMock({
      conversationOverride: {
        turns: [],
        running_turn: null,
        execution_status: "idle",
      },
    })
    const interaction = userEvent.setup()
    renderApp()

    const composer = await screen.findByRole(
      "textbox",
      { name: "任务输入框" },
      { timeout: 3_000 }
    )
    await interaction.type(composer, "第一条连续消息")
    await interaction.keyboard("{Enter}")
    await waitFor(() => expect(composer).toHaveValue(""))
    await waitFor(() => expect(composer).toBeEnabled(), { timeout: 3_000 })

    await interaction.type(composer, "紧接着发送第二条消息")
    await interaction.keyboard("{Enter}")

    await waitFor(
      () => {
        expect(
          requests.filter(
            (request) =>
              request.path === "/api/v1/conversations/c1/turns" &&
              request.method === "POST"
          )
        ).toHaveLength(1)
        expect(
          requests.filter(
            (request) =>
              request.path === "/api/v1/conversations/c1/pending-requests" &&
              request.method === "POST"
          )
        ).toHaveLength(1)
      },
      { timeout: 3_000 }
    )
    const turnRequests = requests.filter(
      (request) =>
        request.path === "/api/v1/conversations/c1/turns" &&
        request.method === "POST"
    )
    const pendingRequests = requests.filter(
      (request) =>
        request.path === "/api/v1/conversations/c1/pending-requests" &&
        request.method === "POST"
    )
    expect(turnRequests[0]?.body).toEqual({
      input_text: "第一条连续消息",
      priority_capability_ids: [],
      knowledge_base_ids: [],
      collaboration_mode: "default",
      idempotency_key: expect.any(String),
    })
    expect(pendingRequests[0]?.body).toEqual({
      input_text: "紧接着发送第二条消息",
      priority_capability_ids: [],
      knowledge_base_ids: [],
      collaboration_mode: "default",
      idempotency_key: expect.any(String),
    })
    expect(
      (turnRequests[0]?.body as { idempotency_key: string }).idempotency_key
    ).not.toBe(
      (pendingRequests[0]?.body as { idempotency_key: string }).idempotency_key
    )
  })

  it("stores an attachment-only running follow-up as a pending request", async () => {
    const { requests } = installApiMock({
      conversationOverride: {
        draft_input: "",
        attachments: [
          {
            id: "draft-attachment-1",
            name: "补充材料.pdf",
            kind: "attachment",
            status: "staged",
            size: 1024,
          },
        ],
      },
    })
    const interaction = userEvent.setup()
    renderApp()

    const composer = await screen.findByRole("textbox", { name: "任务输入框" })
    await interaction.click(composer)
    await interaction.keyboard("{Enter}")
    await waitFor(() =>
      expect(
        requests.find(
          (request) =>
            request.path === "/api/v1/conversations/c1/pending-requests" &&
            request.method === "POST"
        )?.body
      ).toEqual({
        input_text: "",
        priority_capability_ids: [],
        knowledge_base_ids: [],
        collaboration_mode: "default",
        idempotency_key: expect.any(String),
      })
    )
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("keeps a queued follow-up in the composer when the pending limit is reached", async () => {
    const { requests } = installApiMock({
      conversationOverride: {
        pending_requests: Array.from({ length: 5 }, (_, index) => ({
          id: `pending-${index + 1}`,
          queue_no: index + 1,
          status: "waiting_previous_turn",
        })),
      },
    })
    const interaction = userEvent.setup()
    renderApp()
    await interaction.type(
      await screen.findByRole("textbox", { name: "任务输入框" }),
      "只补充一条文字说明"
    )
    await interaction.keyboard("{Enter}")

    const error = await screen.findByText(
      "最多只能保留 5 条后续请求，请先处理已有请求"
    )
    expect(error.closest("[data-sonner-toast]")).toHaveAttribute(
      "data-type",
      "error"
    )
    expect(screen.getByRole("textbox", { name: "任务输入框" })).toHaveValue(
      "只补充一条文字说明"
    )
    expect(
      requests.some(
        (request) =>
          request.path === "/api/v1/conversations/c1/pending-requests" &&
          request.method === "POST"
      )
    ).toBe(false)
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("queues a steer default follow-up with selected capabilities instead of dropping context", async () => {
    const { requests } = installApiMock({
      userOverride: { running_message_action: "steer" },
    })
    const interaction = userEvent.setup()
    renderApp()
    await interaction.click(
      await screen.findByRole("button", { name: "添加内容" })
    )
    await interaction.click(screen.getByRole("option", { name: "插件与 Skill" }))
    await interaction.click(await screen.findByText("报告写作"))
    await interaction.type(
      screen.getByRole("textbox", { name: "任务输入框" }),
      "补充新的写作要求"
    )
    await interaction.keyboard("{Enter}")

    await waitFor(() =>
      expect(
        requests.find(
          (request) =>
            request.path === "/api/v1/conversations/c1/pending-requests" &&
            request.method === "POST"
        )?.body
      ).toEqual({
        input_text: "补充新的写作要求",
        priority_capability_ids: ["s1"],
        knowledge_base_ids: [],
        collaboration_mode: "default",
        idempotency_key: expect.any(String),
      })
    )
    expect(
      await screen.findByText(
        "当前补充包含附件或指定插件/Skill，已自动排队为下一条请求"
      )
    ).toBeVisible()
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })
})
