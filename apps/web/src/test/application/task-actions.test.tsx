import {
  act,
  createEvent,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import i18n from "@/i18n"
import {
  setupApplicationTests,
  conversation,
  conversations,
  installApiMock,
  json,
  renderApp,
  seedLocalDraft,
} from "./fixture"
import { conversationInterruptTimeoutMs } from "@/features/conversations/conversation-interrupt"
import { writeTaskOverviewOpenPreference } from "@/features/conversations/conversation-task-overview-preference"

describe("LinkSense application", () => {
  setupApplicationTests()
  it("unifies task header icons and shows their labels on hover and keyboard focus", async () => {
    installApiMock()
    writeTaskOverviewOpenPreference(false)
    const interaction = userEvent.setup()
    renderApp()
    const banner = await screen.findByRole("banner")
    const share = within(banner).getByRole("button", { name: "分享" })
    act(() => share.focus())
    expect(share).toHaveFocus()
    expect(await screen.findByRole("tooltip")).toHaveTextContent("分享")
    const overview = within(banner).getByRole("button", {
      name: "打开会话侧栏",
    })
    await interaction.tab()
    expect(overview).toHaveFocus()
    expect(await screen.findByRole("tooltip")).toHaveTextContent("打开会话侧栏")
    await interaction.keyboard("{Enter}")
    expect(
      within(banner).getByRole("button", { name: "关闭会话侧栏" })
    ).toHaveAttribute("aria-expanded", "true")
    act(() => overview.blur())
    expect(
      within(banner).queryByRole("button", { name: "查看任务浏览器" })
    ).not.toBeInTheDocument()
    const labels = ["分享", "关闭会话侧栏"]
    for (const label of labels) {
      const button = within(banner).getByRole("button", { name: label })
      expect(button).toHaveClass(
        "size-7",
        "text-[color:var(--app-header-icon)]",
        "hover:bg-muted",
        "data-popup-open:bg-muted"
      )
      expect(button.textContent).toBe("")
      expect(button).not.toHaveAttribute("title")
      expect(button.querySelector("[data-design-icon]")).toHaveAttribute(
        "aria-hidden",
        "true"
      )
      await interaction.hover(button)
      fireEvent.pointerEnter(button, { pointerType: "mouse" })
      fireEvent.mouseEnter(button)
      fireEvent.mouseMove(button, { movementX: 3, movementY: 0 })
      const tooltip = await screen.findByRole("tooltip")
      expect(tooltip).toHaveTextContent(label)
      expect(tooltip).toHaveClass(
        "rounded-md",
        "bg-[var(--app-popover)]",
        "text-[var(--app-text)]"
      )
      await interaction.unhover(button)
      await waitFor(() =>
        expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()
      )
    }
  })

  it.each([
    ["TURN_START_CLOSED", false, false],
    ["TURN_START_CLOSED", false, true],
    ["RUNNER_UNAVAILABLE", true, false],
  ])(
    "allows manual resubmission after %s (reuse identity: %s, reload: %s)",
    async (errorCode, reuseIdentity, reload) => {
      let attempts = 0
      const { requests } = installApiMock({
        conversationOverride: {
          execution_status: "completed",
          running_turn: null,
          turns: [{ id: "turn-1", status: "completed" }],
          pending_requests: [],
        },
        turnStartResponse: async () => {
          attempts += 1
          if (attempts > 1)
            return json(
              {
                success: true,
                data: {
                  turn_id: "00000000-0000-4000-8000-000000000002",
                  accepted: true,
                  status: "starting",
                },
              },
              202
            )
          return json(
            { success: false, error_code: errorCode },
            errorCode === "TURN_START_CLOSED" ? 409 : 503
          )
        },
      })
      const interaction = userEvent.setup()
      const view = renderApp()
      let composer = await screen.findByRole("textbox", {
        name: "任务输入框",
      })
      await interaction.type(composer, "请继续处理")
      await interaction.click(screen.getByRole("button", { name: "发送" }))
      const submissions = () =>
        requests.filter(
          (request) =>
            request.path === "/api/v1/conversations/c1/turns" &&
            request.method === "POST"
        )
      await waitFor(() => expect(submissions()).toHaveLength(1))
      await waitFor(() => expect(composer).toHaveValue("请继续处理"))
      expect(submissions()).toHaveLength(1)
      if (errorCode === "TURN_START_CLOSED") {
        expect(
          await screen.findByText("上次提交已结束，本次未执行。请重新提交")
        ).toBeVisible()
      }
      if (reload) {
        view.unmount()
        renderApp()
        composer = await screen.findByRole("textbox", { name: "任务输入框" })
        await waitFor(() => expect(composer).toHaveValue("请继续处理"))
        expect(submissions()).toHaveLength(1)
      }
      await interaction.click(screen.getByRole("button", { name: "发送" }))
      await waitFor(() => expect(submissions()).toHaveLength(2))
      const ids = submissions().map(
        (request) =>
          (request.body as { idempotency_key: string }).idempotency_key
      )
      expect(ids[0] === ids[1]).toBe(reuseIdentity)
    }
  )

  it("renders the protected Codex-style shell and conversation controls", async () => {
    installApiMock()
    renderApp()

    expect(
      await screen.findByRole("log", undefined, { timeout: 3_000 })
    ).toBeInTheDocument()
    expect(screen.getByRole("main")).toBeInTheDocument()
    expect(
      screen.getByRole("complementary", { name: "LinkSense 导航" })
    ).toBeInTheDocument()
    expect(screen.getByRole("banner")).toBeInTheDocument()
    expect(screen.getByRole("form", { name: "任务输入框" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "添加内容" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "语音输入" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "停止" })).toBeInTheDocument()
  })

  it("refreshes a stale running conversation after the interrupt target is already terminal", async () => {
    const interaction = userEvent.setup()
    const { requests } = installApiMock({
      interruptResponse: () =>
        json(
          {
            success: true,
            data: { code: "TURN_INTERRUPT_NOT_ACTIVE" },
          },
          202
        ),
      conversationGetResponse: async (callIndex) =>
        json({
          success: true,
          data:
            callIndex === 1
              ? conversation
              : {
                  ...conversation,
                  execution_status: "completed",
                  running_turn: null,
                  turns: [{ id: "turn-1", status: "completed" }],
                },
        }),
    })
    renderApp()

    await interaction.click(await screen.findByRole("button", { name: "停止" }))

    await waitFor(() => {
      expect(
        requests.filter(
          (request) =>
            request.path === "/api/v1/conversations/c1" &&
            request.method === "GET"
        ).length
      ).toBeGreaterThanOrEqual(2)
    })
    expect(screen.queryByRole("button", { name: "停止" })).toBeNull()
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("reconciles a stopped turn when the completion event is missing and the first refresh is stale", async () => {
    const { requests } = installApiMock({
      conversationGetResponse: async (callIndex) =>
        json({
          success: true,
          data:
            callIndex < 3
              ? conversation
              : {
                  ...conversation,
                  execution_status: "interrupted",
                  running_turn: null,
                  turns: [{ id: "turn-1", status: "interrupted" }],
                },
        }),
    })
    renderApp()
    fireEvent.click(await screen.findByRole("button", { name: "停止" }))
    await waitFor(
      () => {
        expect(screen.queryByRole("button", { name: "正在中断…" })).toBeNull()
        expect(screen.queryByRole("button", { name: "停止" })).toBeNull()
      },
      { timeout: 5_000 }
    )
    expect(
      requests.filter((request) => request.path.endsWith("/interrupt"))
    ).toHaveLength(1)
  })

  it("allows stopping again after confirmation times out without pretending the turn has ended", async () => {
    const { requests } = installApiMock()
    renderApp()
    const stop = await screen.findByRole("button", { name: "停止" })
    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(stop)
    })
    expect(screen.getByRole("button", { name: "正在中断…" })).toBeDisabled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(conversationInterruptTimeoutMs)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(screen.getByRole("button", { name: "停止" })).toBeEnabled()
    expect(screen.getByText("暂时无法中断当前执行，请稍后重试")).toBeVisible()
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "停止" }))
    })
    expect(
      requests.filter((request) => request.path.endsWith("/interrupt"))
    ).toHaveLength(2)
  })

  const localTurnId = "30000000-0000-4000-8000-000000000041"
  const event = (
    sequence: number,
    eventType: string,
    payload: Record<string, unknown>
  ) => {
    const eventId = `c1:${sequence}`
    return `id: ${eventId}\nevent: ${eventType}\ndata: ${JSON.stringify({
      id: `61000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
      conversation_id: "20000000-0000-4000-8000-000000000001",
      turn_id: localTurnId,
      sequence_no: sequence,
      event_type: eventType,
      visibility: "user_visible",
      payload,
      sse_event_id: eventId,
      created_at: `2026-08-29T08:00:${String(sequence).padStart(2, "0")}.000Z`,
    })}\n\n`
  }

  const limitEvent = {
    id: "61000000-0000-4000-8000-000000000043",
    turn_id: localTurnId,
    type: "conversation.status.changed",
    sequence_no: 43,
    created_at: "2026-08-29T08:00:43.000Z",
    payload: {
      schema_version: 1,
      turn_id: localTurnId,
      turn_status: "failed",
      conversation_execution_status: "failed",
      finish_reason: "max-tokens",
      error_code: "AI_HARNESS_OUTPUT_LIMIT",
      can_continue: true,
    },
  }

  it("retains a limit over SSE and reload and sends one explicit continuation without replaying the task", async () => {
    const { payload } = limitEvent
    const { requests } = installApiMock({
      eventStreamBody: event(43, "conversation.status.changed", payload),
      conversationGetResponse: async (call) =>
        json({
          success: true,
          data: {
            ...conversation,
            ai_harness: "dsh",
            messages: [{ ...conversation.messages[0], turn_id: localTurnId }],
            execution_status: call === 1 ? "running" : "failed",
            running_turn:
              call === 1 ? { id: localTurnId, status: "running" } : null,
            turns: [
              {
                id: localTurnId,
                status: call === 1 ? "running" : "failed",
                ...(call === 1 ? {} : { error_code: payload.error_code }),
              },
            ],
            ...(call === 1
              ? {}
              : {
                  last_event_id: "c1:43",
                  events: [limitEvent],
                }),
          },
        }),
    })
    const starts = () =>
      requests.filter(
        (request) =>
          request.method === "POST" && request.path.endsWith("/turns")
      )
    const first = renderApp()
    expect(await screen.findByText(/本次生成已达到长度上限/)).toBeVisible()
    expect(starts()).toHaveLength(0)
    first.unmount()
    renderApp()
    const button = await screen.findByRole("button", { name: "继续生成" })
    expect(starts()).toHaveLength(0)
    fireEvent.click(button)
    fireEvent.click(button)
    await waitFor(() => expect(starts()).toHaveLength(1))
    expect(starts()[0]?.body).toMatchObject({
      idempotency_key: localTurnId,
      input_text: expect.stringContaining("从上次中断的位置继续生成"),
    })
  })

  it("waits for a restored Skill before continuing after the output limit", async () => {
    seedLocalDraft("c1", { input: "", capabilityIds: ["s1"] })
    const { requests } = installApiMock({
      conversationOverride: {
        ai_harness: "pi",
        messages: [{ ...conversation.messages[0], turn_id: localTurnId }],
        execution_status: "failed",
        running_turn: null,
        turns: [
          {
            id: localTurnId,
            status: "failed",
            error_code: limitEvent.payload.error_code,
          },
        ],
        events: [limitEvent],
      },
    })
    let releaseCapabilities: (() => void) | undefined
    const capabilitiesReady = new Promise<void>((resolve) => {
      releaseCapabilities = resolve
    })
    const baseFetch = window.fetch
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), window.location.origin).pathname
        if (path.endsWith("/capabilities")) await capabilitiesReady
        return baseFetch(input, init)
      }
    )
    const starts = () =>
      requests.filter(
        (request) =>
          request.method === "POST" && request.path.endsWith("/turns")
      )
    renderApp()
    expect(await screen.findByText(/本次生成已达到长度上限/)).toBeVisible()
    expect(screen.queryByRole("button", { name: "继续生成" })).toBeNull()
    await act(async () => releaseCapabilities?.())
    const button = await screen.findByRole("button", { name: "继续生成" })
    expect(starts()).toHaveLength(0)
    fireEvent.click(button)
    await waitFor(() => expect(starts()).toHaveLength(1))
    expect(starts()[0]?.body).toMatchObject({
      idempotency_key: localTurnId,
      input_text: i18n.t("conversation.continueGenerationPrompt"),
      priority_capability_ids: ["s1"],
    })
  })

  it.each([
    { source: "reload", draft: "empty", send: true },
    { source: "SSE", draft: "empty", send: true },
    { source: "reload", draft: "restored", send: true },
    { source: "reload", draft: "edited", send: false },
    { source: "unconfirmed", draft: "restored", send: false },
  ])(
    "gates explicit continuation after a failed start ($source, $draft draft, send: $send)",
    async ({ source, draft, send }) => {
      const excerpt = conversation.messages[1].content
      const prompt = i18n.t("conversation.continueGenerationWithExcerpt", {
        prompt: i18n.t("conversation.continueGenerationPrompt"),
        excerpt,
      })
      const input = draft === "edited" ? `${prompt}\n额外要求` : prompt
      if (draft !== "empty") seedLocalDraft("c1", { input })
      const failedId = "30000000-0000-5000-8000-000000000044"
      const failure = {
        id: "61000000-0000-4000-8000-000000000044",
        conversation_id: "20000000-0000-4000-8000-000000000001",
        turn_id: null,
        sequence_no: 44,
        event_type: "conversation.error",
        visibility: "user_visible",
        sse_event_id: "c1:44",
        created_at: "2026-08-29T08:00:44.000Z",
        payload: {
          schema_version: 1,
          error_code: "RUNNER_UNAVAILABLE",
          message_key: "errors.runnerUnavailable",
          retryable: true,
          start_failure: { turn_id: failedId, idempotency_key: localTurnId },
        },
      }
      const { requests } = installApiMock({
        eventStreamBody:
          source === "SSE"
            ? `id: c1:44\nevent: conversation.error\ndata: ${JSON.stringify(failure)}\n\n`
            : "",
        conversationOverride: {
          ai_harness: "codex",
          messages: conversation.messages.map((message) => ({
            ...message,
            turn_id: localTurnId,
          })),
          execution_status: "failed",
          running_turn: null,
          turns: [
            {
              id: localTurnId,
              status: "failed",
              error_code: limitEvent.payload.error_code,
            },
          ],
          last_event_id: source === "reload" ? "c1:44" : "c1:43",
          events: source === "reload" ? [limitEvent, failure] : [limitEvent],
        },
      })
      const starts = () =>
        requests.filter(
          (request) =>
            request.method === "POST" && request.path.endsWith("/turns")
        )
      renderApp()
      if (source === "SSE") await screen.findByText(/执行服务暂不可用/)
      const button = await screen.findByRole("button", { name: "继续生成" })
      const composer = screen.getByRole("textbox", { name: "任务输入框" })
      if (draft !== "empty") expect(composer).toHaveValue(input)
      expect(starts()).toHaveLength(0)
      await act(async () => {
        fireEvent.click(button)
        fireEvent.click(button)
      })
      if (!send) {
        expect(starts()).toHaveLength(0)
        expect(composer).toHaveValue(input)
        return
      }
      await waitFor(() => expect(starts()).toHaveLength(1))
      expect(starts()[0]?.body).toMatchObject({
        idempotency_key: failedId,
        input_text: prompt,
      })
    }
  )

  it("moves a replayed harness draft into the timeline once and keeps its next answer separate", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const running = { id: localTurnId, status: "running" }
    const first = {
      schema_version: 1,
      role: "assistant",
      message_id: localTurnId,
      item_id: localTurnId,
    }
    installApiMock({
      eventStreamBody: [
        event(40, "conversation.message.delta", {
          ...first,
          delta: "我先检查文件。",
        }),
        event(41, "conversation.harness.activity", {
          schema_version: 1,
          index: 1,
          kind: "commentary",
          item_id: localTurnId,
          text: "我先检查文件。",
        }),
        event(42, "conversation.message.delta", {
          ...first,
          item_id: localTurnId + ":1",
          delta: "检查已完成。",
        }),
      ].join(""),
      conversationGetResponse: async () =>
        json({
          success: true,
          data: {
            ...conversation,
            ai_harness: "pi",
            execution_status: "running",
            running_turn: running,
            turns: [running],
          },
        }),
    })
    renderApp()
    expect(await screen.findByText("检查已完成。")).toBeVisible()
    expect(
      screen.getByText("我先检查文件。").closest(".process-commentary")
    ).toBeVisible()
    expect(
      screen.getByText("检查已完成。").closest(".process-commentary")
    ).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_200)
    })
    const waiting = screen.getByText("正在思考", { exact: true })
    expect(waiting).toBeVisible()
    expect(waiting.closest("article")).toBe(
      screen.getByText("检查已完成。").closest("article")
    )
    expect(waiting.closest(".turn-summary")).toBeNull()
  })

  it.each(["恢复后的正式回答", ""])(
    "replaces an echoed draft with the recovered answer %j on refresh and remount",
    async (content) => {
      const draft = "已撤回的草稿"
      const messageId = "60000000-0000-4000-8000-000000000042"
      const running = { id: localTurnId, status: "running" }
      let refresh: (() => void) | undefined
      const detailReady = new Promise<void>((resolve) => {
        refresh = resolve
      })
      installApiMock({
        eventStreamBody: [
          event(41, "conversation.message.delta", {
            schema_version: 1,
            role: "assistant",
            message_id: localTurnId,
            delta: draft,
          }),
          event(42, "conversation.message.completed", {
            schema_version: 1,
            role: "assistant",
            message_id: messageId,
            item_id: localTurnId,
          }),
          event(43, "conversation.status.changed", {
            schema_version: 1,
            conversation_execution_status: "completed",
          }),
        ].join(""),
        conversationGetResponse: async (callIndex) => {
          if (callIndex > 1) await detailReady
          return json({
            success: true,
            data: {
              ...conversation,
              ai_harness: "ai-sdk",
              ...(callIndex === 1
                ? { running_turn: running, turns: [running] }
                : {
                    execution_status: "completed",
                    running_turn: null,
                    turns: [{ id: localTurnId, status: "completed" }],
                    last_event_id: "c1:43",
                    messages: [
                      ...conversation.messages,
                      {
                        id: messageId,
                        turn_id: localTurnId,
                        role: "assistant",
                        content,
                      },
                    ],
                  }),
            },
          })
        },
      })
      const firstMount = renderApp()
      expect(await screen.findByText(draft)).toBeVisible()
      refresh?.()
      const checkAnswer = async () => {
        await screen.findByRole("log")
        await waitFor(() => expect(screen.queryByText(draft)).toBeNull())
        if (content) expect(screen.getAllByText(content)).toHaveLength(1)
      }
      await checkAnswer()
      firstMount.unmount()
      renderApp()
      await checkAnswer()
    }
  )

  it("keeps interrupted streamed output after terminal refresh and page remount", async () => {
    const partialText = "这段已经输出的内容需要保留。"
    const partialMessageId = "60000000-0000-4000-8000-000000000041"
    const nativeItemId = "native-interrupted-message"
    let releaseEventStream: (() => void) | undefined
    const eventStreamStart = new Promise<void>((resolve) => {
      releaseEventStream = resolve
    })
    const nativePayload = (
      method: string,
      params: Record<string, unknown>
    ) => ({
      schema_version: 2,
      source: "codex_app_server",
      method,
      params,
    })
    const interruptedDetail = {
      ...conversation,
      execution_status: "interrupted",
      running_turn: null,
      turns: [{ id: localTurnId, status: "interrupted" }],
      last_event_id: "c1:44",
      messages: [
        ...conversation.messages,
        {
          id: partialMessageId,
          role: "assistant",
          turn_id: localTurnId,
          content: partialText,
          created_at: "2026-08-29T08:00:41.000Z",
        },
      ],
    }
    const eventStreamBody = [
      event(
        41,
        "item/agentMessage/delta",
        nativePayload("item/agentMessage/delta", {
          threadId: "native-thread-1",
          turnId: "native-turn-1",
          itemId: nativeItemId,
          delta: partialText,
        })
      ),
      event(42, "conversation.message.completed", {
        schema_version: 1,
        message_id: partialMessageId,
        role: "assistant",
        item_id: nativeItemId,
      }),
      event(
        43,
        "turn/completed",
        nativePayload("turn/completed", {
          threadId: "native-thread-1",
          turn: { id: "native-turn-1", status: "interrupted" },
        })
      ),
    ].join("")
    const { requests } = installApiMock({
      eventStreamBody,
      eventStreamStart,
      conversationGetResponse: async (callIndex) =>
        json({
          success: true,
          data:
            callIndex === 1
              ? {
                  ...conversation,
                  turns: [{ id: localTurnId, status: "running" }],
                  running_turn: { id: localTurnId, status: "running" },
                }
              : interruptedDetail,
        }),
    })

    const firstMount = renderApp()

    await screen.findByRole("log", undefined, { timeout: 10_000 })
    await act(async () => {
      releaseEventStream?.()
      await eventStreamStart
    })
    await waitFor(
      () => {
        const messages = screen.getAllByText(partialText)
        expect(messages).toHaveLength(1)
        expect(messages[0]).toBeVisible()
      },
      { timeout: 10_000 }
    )
    await waitFor(
      () => {
        expect(
          requests.filter(
            (request) =>
              request.path === "/api/v1/conversations/c1" &&
              request.method === "GET"
          ).length
        ).toBeGreaterThanOrEqual(2)
        expect(screen.getAllByText(partialText)).toHaveLength(1)
      },
      { timeout: 10_000 }
    )

    firstMount.unmount()
    renderApp()

    await waitFor(
      () => {
        const messages = screen.getAllByText(partialText)
        expect(messages).toHaveLength(1)
        expect(messages[0]).toBeVisible()
      },
      { timeout: 10_000 }
    )
  }, 30_000)

  it("uploads all pasted files one at a time", async () => {
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = vi.fn(() => "blob:pasted-image")
        static revokeObjectURL = vi.fn()
      }
    )
    let resolveFirstUpload: ((response: Response) => void) | undefined
    const firstUpload = new Promise<Response>((resolve) => {
      resolveFirstUpload = resolve
    })
    const uploadedNames: string[] = []
    const documentFile = new File(["document"], "requirements.pdf", {
      type: "application/pdf",
    })
    const imageFile = new File(["image"], "reference.png", {
      type: "image/png",
    })
    const { requests } = installApiMock({
      conversationOverride: {
        turns: [],
        running_turn: null,
        execution_status: "idle",
      },
      attachmentUploadResponse: (formData, callIndex) => {
        const file = formData.get("file")
        uploadedNames.push(file instanceof File ? file.name : "")
        if (callIndex === 1) return firstUpload
        return json({
          success: true,
          data: {
            id: `attachment-${callIndex}`,
            name: file instanceof File ? file.name : "attachment",
            kind: "attachment",
            size: file instanceof File ? file.size : 0,
          },
        })
      },
    })
    renderApp()

    const input = await screen.findByRole(
      "textbox",
      { name: "任务输入框" },
      { timeout: 10_000 }
    )
    await waitFor(
      () => expect(screen.getByLabelText("添加附件")).toBeEnabled(),
      { timeout: 10_000 }
    )
    const pasteEvent = createEvent.paste(input)
    Object.defineProperty(pasteEvent, "clipboardData", {
      configurable: true,
      value: {
        files: [documentFile, imageFile],
        items: [
          {
            kind: "file",
            type: documentFile.type,
            getAsFile: () => documentFile,
          },
        ],
      },
    })

    fireEvent(input, pasteEvent)

    await waitFor(() => expect(uploadedNames).toEqual([documentFile.name]), {
      timeout: 10_000,
    })
    const imageUpload = screen.getByRole("status", {
      name: `正在上传附件 ${imageFile.name}`,
    })
    expect(imageUpload.closest(".image-preview-thumbnail")).not.toBeNull()
    expect(imageUpload.querySelector("img")).toHaveAttribute(
      "src",
      "blob:pasted-image"
    )
    expect(
      requests.filter(
        (request) =>
          request.path === "/api/v1/conversations/c1/attachments" &&
          request.method === "POST"
      )
    ).toHaveLength(1)

    resolveFirstUpload?.(
      json({
        success: true,
        data: {
          id: "attachment-1",
          name: documentFile.name,
          kind: "attachment",
          size: documentFile.size,
        },
      })
    )

    await waitFor(
      () => expect(uploadedNames).toEqual([documentFile.name, imageFile.name]),
      { timeout: 10_000 }
    )
    await waitFor(() =>
      expect(
        requests.filter(
          (request) =>
            request.path === "/api/v1/conversations/c1/attachments" &&
            request.method === "POST"
        )
      ).toHaveLength(2)
    )
  }, 20_000)

  it("skips meaningless temporary files from folder attachment uploads", async () => {
    const interaction = userEvent.setup()
    const uploadedNames: string[] = []
    const usefulFile = new File(["model"], "model.weights", {
      type: "application/octet-stream",
    })
    const macMetadata = new File(["metadata"], ".DS_Store", {
      type: "application/octet-stream",
    })
    const resourceFork = new File(["fork"], "._model.weights", {
      type: "application/octet-stream",
    })
    Object.defineProperty(usefulFile, "webkitRelativePath", {
      configurable: true,
      value: "project/model.weights",
    })
    Object.defineProperty(macMetadata, "webkitRelativePath", {
      configurable: true,
      value: "project/.DS_Store",
    })
    Object.defineProperty(resourceFork, "webkitRelativePath", {
      configurable: true,
      value: "project/__MACOSX/._model.weights",
    })
    const { requests } = installApiMock({
      conversationOverride: {
        turns: [],
        running_turn: null,
        execution_status: "idle",
      },
      attachmentUploadResponse: (formData) => {
        const file = formData.get("file")
        uploadedNames.push(file instanceof File ? file.name : "")
        return json({
          success: true,
          data: {
            id: `attachment-${uploadedNames.length}`,
            name: file instanceof File ? file.name : "attachment",
            kind: "attachment",
            size: file instanceof File ? file.size : 0,
          },
        })
      },
    })
    renderApp()

    const folderInput = await screen.findByLabelText("添加文件夹", undefined, {
      timeout: 10_000,
    })
    await waitFor(() => expect(folderInput).toBeEnabled(), { timeout: 10_000 })
    await interaction.upload(folderInput, [
      usefulFile,
      macMetadata,
      resourceFork,
    ])

    await waitFor(() => expect(uploadedNames).toEqual(["model.weights"]))
    expect(
      requests.filter(
        (request) =>
          request.path === "/api/v1/conversations/c1/attachments" &&
          request.method === "POST"
      )
    ).toHaveLength(1)
  })

  it("shows an error when every selected attachment is a temporary file", async () => {
    const interaction = userEvent.setup()
    const macMetadata = new File(["metadata"], ".DS_Store", {
      type: "application/octet-stream",
    })
    Object.defineProperty(macMetadata, "webkitRelativePath", {
      configurable: true,
      value: "project/.DS_Store",
    })
    const { requests } = installApiMock({
      conversationOverride: {
        turns: [],
        running_turn: null,
        execution_status: "idle",
      },
    })
    renderApp()

    const folderInput = await screen.findByLabelText("添加文件夹", undefined, {
      timeout: 10_000,
    })
    await waitFor(() => expect(folderInput).toBeEnabled(), { timeout: 10_000 })
    await interaction.upload(folderInput, macMetadata)

    expect(
      await screen.findByText("已跳过临时文件，请选择其他有意义的文件")
    ).toBeInTheDocument()
    expect(
      requests.filter(
        (request) =>
          request.path === "/api/v1/conversations/c1/attachments" &&
          request.method === "POST"
      )
    ).toHaveLength(0)
  })

  it("shows the compact message rail at rest and reveals cached task messages on hover", async () => {
    const { requests } = installApiMock({
      conversationOverride: {
        messages: [
          { id: "m1", role: "user", content: "请评估活动风险" },
          {
            id: "m2",
            role: "assistant",
            content: "正在整理风险与建议。",
          },
          { id: "m3", role: "user", content: "再检查天气影响" },
          {
            id: "m4",
            role: "assistant",
            content: "已补充恶劣天气预案。",
          },
        ],
        turns: [{ id: "turn-1", status: "completed" }],
        running_turn: null,
        execution_status: "completed",
      },
    })
    const interaction = userEvent.setup()
    renderApp()

    const messageNavigation = await screen.findByRole("navigation", {
      name: "任务消息导航",
    })
    expect(within(messageNavigation).getAllByRole("button")).toHaveLength(2)
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(screen.getByTestId("conversation-line-m1")).toHaveClass(
      "[--line-effect:0]"
    )

    const detailRequestCount = requests.filter(
      (request) =>
        request.path === "/api/v1/conversations/c1" && request.method === "GET"
    ).length
    await interaction.hover(
      within(messageNavigation).getByRole("button", {
        name: "请评估活动风险",
      })
    )

    const preview = screen.getByRole("dialog", {
      name: "请评估活动风险",
    })
    expect(within(preview).getByText("请评估活动风险")).toBeVisible()
    expect(within(preview).getByText("正在整理风险与建议。")).toBeVisible()
    expect(
      requests.filter(
        (request) =>
          request.path === "/api/v1/conversations/c1" &&
          request.method === "GET"
      )
    ).toHaveLength(detailRequestCount)

    await interaction.unhover(
      within(messageNavigation).getByRole("button", {
        name: "请评估活动风险",
      })
    )
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )

    const targetMessage = screen.getAllByRole("article", {
      name: "用户消息",
    })[1]
    await interaction.click(
      within(messageNavigation).getByRole("button", {
        name: "再检查天气影响",
      })
    )
    expect(targetMessage).toHaveAttribute("id", "conversation-message-m3")
  })

  it("closes the confirmation dialog after deleting the current task", async () => {
    let conversationListRequestCount = 0
    let resolveConversationListRefresh!: (response: Response) => void
    const conversationListRefresh = new Promise<Response>((resolve) => {
      resolveConversationListRefresh = resolve
    })
    const { requests } = installApiMock({
      conversationListResponse: () => {
        conversationListRequestCount += 1
        return conversationListRequestCount === 1
          ? json({
              success: true,
              data: { items: conversations, next_cursor: null },
            })
          : conversationListRefresh
      },
    })
    const interaction = userEvent.setup()
    renderApp()

    expect(await screen.findByRole("log")).toBeInTheDocument()
    await interaction.click(screen.getByRole("button", { name: "操作" }))
    await interaction.click(
      await screen.findByRole("menuitem", { name: "删除任务" })
    )

    const dialog = await screen.findByRole("dialog", {
      name: "永久删除任务？",
    })
    const deleteButton = within(dialog).getByRole("button", { name: "删除" })
    expect(deleteButton).toHaveClass(
      "bg-destructive",
      "text-destructive-foreground"
    )
    await interaction.click(deleteButton)

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "永久删除任务？" })
      ).not.toBeInTheDocument()
    )
    expect(
      await screen.findByRole("heading", {
        name: "我们一起在 LinkSense 中做些什么？",
      })
    ).toBeVisible()
    resolveConversationListRefresh(
      json({
        success: true,
        data: { items: conversations.slice(1), next_cursor: null },
      })
    )
    expect(requests).toContainEqual(
      expect.objectContaining({
        path: "/api/v1/conversations/c1",
        method: "DELETE",
      })
    )
  })

  it("groups current task actions and leaves the task after archiving it", async () => {
    const { requests } = installApiMock()
    const interaction = userEvent.setup()
    renderApp()

    const banner = await screen.findByRole("banner")
    const title = within(banner).getByRole("heading", {
      name: conversations[0]!.title,
    })
    const titleActions = title.parentElement
    expect(titleActions).not.toBeNull()
    expect(titleActions).toHaveClass("conversation-title-actions", "gap-1")
    expect(
      titleActions?.querySelector(".conversation-title-application-icon")
    ).toBeNull()
    expect(within(banner).getAllByRole("button")).toHaveLength(3)
    expect(
      within(banner).queryByRole("img", { name: /会话 Agent/ })
    ).not.toBeInTheDocument()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })
    expect(
      within(sidebar).getByRole("button", { name: "自动化通知" })
    ).toBeVisible()
    expect(
      within(banner).queryByRole("button", { name: "自动化通知" })
    ).not.toBeInTheDocument()
    expect(
      within(banner).queryByRole("button", { name: "查看任务浏览器" })
    ).not.toBeInTheDocument()
    expect(within(banner).getByRole("button", { name: "分享" })).toBeVisible()
    expect(
      within(banner).getByRole("button", { name: "关闭会话侧栏" })
    ).toBeVisible()

    const actionsButton = within(titleActions as HTMLElement).getByRole(
      "button",
      { name: "操作" }
    )
    expect(actionsButton.querySelector("svg")).toHaveClass(
      "text-[var(--app-muted)]",
      "opacity-70"
    )
    await interaction.click(actionsButton)

    const renameItem = await screen.findByRole("menuitem", {
      name: "重命名",
    })
    expect(renameItem).toBeVisible()
    const archiveItem = screen.getByRole("menuitem", { name: "归档任务" })
    const deleteItem = screen.getByRole("menuitem", { name: "删除任务" })
    expect(archiveItem).toBeVisible()
    expect(deleteItem).toBeVisible()
    for (const [item, name] of [
      [renameItem, "rename"],
      [archiveItem, "archive"],
      [deleteItem, "delete"],
    ] as const) {
      const icon = item.querySelector(`[data-design-icon="${name}"]`)
      expect(icon).toHaveClass("size-4")
      expect(icon).toHaveAttribute("aria-hidden", "true")
      expect(icon).not.toHaveClass("opacity-70")
    }

    await interaction.click(archiveItem)

    await waitFor(() =>
      expect(requests).toContainEqual(
        expect.objectContaining({
          path: "/api/v1/conversations/c1",
          method: "PATCH",
          body: { archive_status: "archived" },
        })
      )
    )
    expect(
      await screen.findByRole("heading", {
        name: "我们一起在 LinkSense 中做些什么？",
      })
    ).toBeVisible()
  })

  it("pins and unpins the current task from the title actions menu", async () => {
    const { requests } = installApiMock()
    const interaction = userEvent.setup()
    renderApp()

    const banner = await screen.findByRole("banner")
    const actionsButton = within(banner).getByRole("button", { name: "操作" })

    await interaction.click(actionsButton)
    const pinItem = await screen.findByRole("menuitem", {
      name: "置顶任务",
    })
    expect(pinItem.querySelector('[data-design-icon="pin"]')).toHaveClass(
      "size-4"
    )
    await interaction.click(pinItem)

    await waitFor(() =>
      expect(requests).toContainEqual(
        expect.objectContaining({
          path: "/api/v1/conversations/c1",
          method: "PATCH",
          body: { pinned: true },
        })
      )
    )

    await interaction.click(actionsButton)
    const unpinItem = await screen.findByRole("menuitem", {
      name: "取消置顶",
    })
    expect(
      unpinItem.querySelector('[data-icon="conversation-pin-filled"]')
    ).toHaveClass("size-4")
    expect(
      unpinItem.querySelector('[data-icon="conversation-pin-filled"]')
    ).not.toHaveClass("text-[var(--app-muted)]", "opacity-70")
    await interaction.click(unpinItem)

    await waitFor(() =>
      expect(requests).toContainEqual(
        expect.objectContaining({
          path: "/api/v1/conversations/c1",
          method: "PATCH",
          body: { pinned: false },
        })
      )
    )
  })

  it("uses a consistent restore icon for an archived current task", async () => {
    installApiMock({
      conversationOverride: {
        archived: true,
        archive_status: "archived",
      },
    })
    const interaction = userEvent.setup()
    renderApp()

    const banner = await screen.findByRole("banner")
    await interaction.click(
      within(banner).getByRole("button", { name: "操作" })
    )

    const unarchiveItem = await screen.findByRole("menuitem", {
      name: "取消归档",
    })
    expect(
      unarchiveItem.querySelector('[data-icon="conversation-unarchive"]')
    ).toHaveClass("size-4")
    expect(
      unarchiveItem.querySelector('[data-icon="conversation-unarchive"]')
    ).not.toHaveClass("text-[var(--app-muted)]", "opacity-70")
  })
})
