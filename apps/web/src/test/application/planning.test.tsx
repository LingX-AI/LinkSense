import { stableOperationId } from "@/features/conversations/operation-id"
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import {
  setupApplicationTests,
  type PlanReviewFixtureDecision,
  conversation,
  installApiMock,
  json,
  planReviewConversationFixture,
  planReviewFixtureIds,
  renderApp,
} from "./fixture"

describe("LinkSense application", () => {
  setupApplicationTests()
  it.each(["pi", "dsh"] as const)(
    "shows the %s plan once after a regular assistant reply and keeps Plan mode on skip",
    async (harness) => {
      const interaction = userEvent.setup()
      const plan = planReviewConversationFixture(null)
      const turnId = planReviewFixtureIds.sourceTurn
      const running = {
        id: turnId,
        status: "running",
        collaboration_mode: "plan",
      }
      const event = (
        sequence: number,
        type: string,
        payload: Record<string, unknown>
      ) =>
        `id: c1:${sequence}\nevent: ${type}\ndata: ${JSON.stringify({
          id: `60000000-0000-4000-8000-00000000000${sequence}`,
          conversation_id: planReviewFixtureIds.conversation,
          event_type: type,
          turn_id: turnId,
          sequence_no: sequence,
          sse_event_id: `c1:${sequence}`,
          created_at: "2026-08-09T11:59:00.000Z",
          visibility: "user_visible",
          payload: { schema_version: 1, ...payload },
        })}\n\n`
      let release: (() => void) | undefined
      const eventStreamStart = new Promise<void>((resolve) => {
        release = resolve
      })
      let completed = false
      let decision: PlanReviewFixtureDecision = null
      const { requests } = installApiMock({
        aiHarness: "codex",
        conversationGetResponse: async () =>
          json({
            success: true,
            data: {
              ...planReviewConversationFixture(decision),
              ai_harness: harness,
              ...(!completed && {
                execution_status: "running",
                running_turn: running,
                turns: [running],
                messages: plan.messages.slice(0, 1),
                plan_reviews: [],
              }),
            },
          }),
        eventStreamStart,
        eventStreamBody: [
          event(1, "conversation.message.delta", {
            item_id: "answer",
            delta: "## 完整实施计划",
          }),
          event(2, "conversation.message.completed", {
            role: "assistant",
            item_id: "answer",
            message_id: planReviewFixtureIds.planMessage,
          }),
          event(3, "conversation.status.changed", {
            conversation_execution_status: "completed",
          }),
        ].join(""),
        planReviewActionResponse: () => {
          decision = "skip"
          return json({
            success: true,
            data: {
              review: planReviewConversationFixture(decision).plan_reviews[0],
              turn: null,
            },
          })
        },
      })
      renderApp()
      expect(
        await screen.findByRole("button", { name: "退出计划模式" })
      ).toBeVisible()
      completed = true
      await act(async () => {
        release?.()
        await eventStreamStart
      })
      expect(
        await screen.findByRole("region", { name: "方案" })
      ).toHaveTextContent("完整实施计划")
      expect(screen.getAllByText("完整实施计划")).toHaveLength(1)
      expect(
        screen.getByRole("button", { name: "是，实施此计划" })
      ).toBeVisible()
      expect(
        screen.getByRole("button", { name: "否，先修改计划" })
      ).toBeVisible()
      await interaction.click(screen.getByRole("button", { name: "跳过" }))
      expect(
        await screen.findByRole("textbox", { name: "任务输入框" })
      ).toBeVisible()
      expect(screen.getByRole("button", { name: "退出计划模式" })).toBeEnabled()
      expect(
        requests
          .filter(
            ({ method, path }) => method === "POST" && path.endsWith("/actions")
          )
          .map(({ body }) => body)
      ).toEqual([{ action: "skip" }])
    }
  )

  it.each(["pi", "dsh"] as const)(
    "keeps a saved %s goal and queue in sync without native thread events",
    async (harness) => {
      const interaction = userEvent.setup()
      const objective = "交付验收报告"
      let currentObjective = objective
      const turnId = planReviewFixtureIds.sourceTurn
      let status: "active" | "paused" | null = null
      let tokensUsed = 20
      let tokenBudget: number | null = 2000
      const adjustedBudget = harness === "pi" ? 2001 : null
      const goal = () =>
        status && {
          thread_id: "c1",
          objective: currentObjective,
          status,
          token_budget: tokenBudget,
          tokens_used: tokensUsed,
          time_used_seconds: 5,
          created_at: "2026-08-09T11:59:00.000Z",
          updated_at: "2026-08-09T11:59:05.000Z",
        }
      const { requests } = installApiMock({
        aiHarness: "codex",
        conversationGetResponse: async () =>
          json({
            success: true,
            data: {
              ...conversation,
              ai_harness: harness,
              execution_status: "completed",
              draft_input: "",
              running_turn: null,
              turns: status
                ? [{ id: turnId, task_kind: "goal", status: "completed" }]
                : [],
              messages: [],
              pending_requests:
                status === "paused"
                  ? [
                      {
                        id: "queued-followup",
                        status: "waiting_previous_turn",
                        input_text: "补充验收清单",
                      },
                    ]
                  : [],
              goal: goal(),
            },
          }),
        goalActionResponse: (method, body) => {
          if (method === "DELETE") {
            status = null
            return json({ success: true, data: { cleared: true } })
          }
          if (method === "PATCH") {
            if (body && typeof body === "object") {
              if ("objective" in body) currentObjective = String(body.objective)
              if ("token_budget" in body) {
                tokenBudget =
                  body.token_budget === null ? null : Number(body.token_budget)
              }
            }
            // The in-flight turn spent its remaining budget before the pause.
            tokensUsed = 2000
            status = "paused"
            return json({ success: true, data: goal() })
          }
          status = "active"
          return json(
            {
              success: true,
              data: { turn_id: turnId, accepted: true, status: "running" },
            },
            202
          )
        },
      })
      renderApp()
      await interaction.click(
        await screen.findByRole("button", { name: "添加内容" })
      )
      await interaction.click(screen.getByRole("option", { name: /目标/ }))
      expect(screen.getByRole("button", { name: "退出目标模式" })).toBeVisible()
      await interaction.type(
        screen.getByRole("textbox", { name: "任务输入框" }),
        objective + "{Enter}"
      )
      await interaction.click(
        await screen.findByRole("button", { name: "查看目标详情" })
      )
      const details = await screen.findByRole("dialog", { name: "目标详情" })
      expect(details).toHaveTextContent("2,000")
      await interaction.keyboard("{Escape}")
      await interaction.click(
        await screen.findByRole("button", { name: "编辑目标" })
      )
      const edit = await screen.findByRole("dialog", { name: "编辑目标" })
      await interaction.type(
        within(edit).getByRole("textbox", { name: "目标" }),
        "和清单"
      )
      await interaction.click(
        within(edit).getByRole("button", { name: "保存" })
      )
      expect(await screen.findByText("交付验收报告和清单")).toBeVisible()
      expect(await screen.findByText("补充验收清单")).toBeVisible()
      expect(screen.getByRole("button", { name: "继续目标" })).toBeDisabled()
      await interaction.click(screen.getByRole("button", { name: "编辑目标" }))
      const budget = await screen.findByRole("textbox", { name: "Token 预算" })
      expect(budget).toHaveValue("2000")
      await interaction.clear(budget)
      if (adjustedBudget) await interaction.type(budget, String(adjustedBudget))
      await interaction.click(screen.getByRole("button", { name: "保存" }))
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "继续目标" })).toBeEnabled()
      )
      await interaction.click(screen.getByRole("button", { name: "继续目标" }))
      await waitFor(() => expect(screen.queryByText("补充验收清单")).toBeNull())
      expect(
        await screen.findByRole("button", { name: "暂停目标" })
      ).toBeVisible()
      await interaction.click(screen.getByRole("button", { name: "暂停目标" }))
      expect(await screen.findByText("补充验收清单")).toBeVisible()
      await interaction.click(screen.getByRole("button", { name: "清除目标" }))
      const dialog = await screen.findByRole("dialog", {
        name: "清除这个目标？",
      })
      await interaction.click(
        within(dialog).getByRole("button", { name: "清除目标" })
      )
      await waitFor(() =>
        expect(screen.queryByRole("region", { name: "目标状态" })).toBeNull()
      )
      expect(
        requests
          .filter(({ path }) => path.includes("/goal"))
          .map(({ method, path, body }) => [method, path, body])
      ).toEqual([
        [
          "POST",
          "/api/v1/conversations/c1/goal",
          {
            objective,
            priority_capability_ids: [],
            knowledge_base_ids: [],
            idempotency_key: expect.any(String),
          },
        ],
        [
          "PATCH",
          "/api/v1/conversations/c1/goal",
          { objective: "交付验收报告和清单" },
        ],
        [
          "PATCH",
          "/api/v1/conversations/c1/goal",
          { objective: "交付验收报告和清单", token_budget: adjustedBudget },
        ],
        ["POST", "/api/v1/conversations/c1/goal/resume", {}],
        ["PATCH", "/api/v1/conversations/c1/goal", { status: "paused" }],
        ["DELETE", "/api/v1/conversations/c1/goal", undefined],
      ])
    }
  )

  it("keeps the new mode when a DeepSeek Harness skip refresh resolves after exiting Plan", async () => {
    const interaction = userEvent.setup()
    let skipped = false
    let exited = false
    let release: (() => void) | undefined
    const lateRefresh = new Promise<void>((resolve) => {
      release = resolve
    })
    const detail = (
      decision: PlanReviewFixtureDecision,
      mode: "plan" | "default"
    ) => ({
      ...planReviewConversationFixture(decision),
      ai_harness: "dsh",
      collaboration_mode: mode,
    })
    const { requests } = installApiMock({
      conversationGetResponse: async () => {
        const data = detail(
          skipped ? "skip" : null,
          exited ? "default" : "plan"
        )
        if (skipped && !exited) await lateRefresh
        return json({ success: true, data })
      },
      planReviewActionResponse: () => {
        skipped = true
        return json({
          success: true,
          data: {
            review: planReviewConversationFixture("skip").plan_reviews[0],
            turn: null,
          },
        })
      },
      conversationPatchResponse: async (_id, body) => {
        expect(body).toEqual({ collaboration_mode: "default" })
        exited = true
        return json({ success: true, data: detail("skip", "default") })
      },
    })
    renderApp()
    await interaction.click(await screen.findByRole("button", { name: "跳过" }))
    await waitFor(() =>
      expect(
        requests.filter(
          ({ method, path }) =>
            method === "GET" && path === "/api/v1/conversations/c1"
        )
      ).toHaveLength(2)
    )
    await interaction.click(
      await screen.findByRole("button", { name: "退出计划模式" })
    )
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "退出计划模式" })).toBeNull()
    )
    await act(async () => {
      release?.()
      await lateRefresh
    })
    const input = screen.getByRole("textbox", { name: "任务输入框" })
    await interaction.type(input, "检查最新状态")
    expect(screen.queryByRole("button", { name: "退出计划模式" })).toBeNull()
    expect(screen.queryByRole("alert")).toBeNull()
    await interaction.click(screen.getByRole("button", { name: "发送" }))
    await waitFor(() =>
      expect(
        requests.find(
          ({ method, path }) => method === "POST" && path.endsWith("/turns")
        )?.body
      ).toMatchObject({ collaboration_mode: "default" })
    )
  })

  it.each([
    { harness: "pi", timing: "before" },
    { harness: "dsh", timing: "after" },
  ] as const)(
    "enables pause for $harness when the start snapshot arrives $timing the running event",
    async ({ harness, timing }) => {
      const interaction = userEvent.setup()
      let accepted = false
      let started = false
      let releaseEvent: (() => void) | undefined
      let releaseSnapshot: (() => void) | undefined
      const eventStreamStart = new Promise<void>((resolve) => {
        releaseEvent = resolve
      })
      const snapshot = new Promise<void>((resolve) => {
        releaseSnapshot = resolve
      })
      const turnId = planReviewFixtureIds.followUpTurn
      const objective = "验收目标恢复"
      const created = "2026-08-09T11:59:00.000Z"
      const running = { id: turnId, task_kind: "goal", status: "running" }
      const { requests } = installApiMock({
        conversationGetResponse: async () => {
          const starting = accepted && !started
          const data = {
            ...conversation,
            ai_harness: harness,
            execution_status: accepted ? "running" : "completed",
            messages: [],
            turns: started ? [running] : [],
            running_turn: started ? running : null,
            starting_turn: starting
              ? {
                  turn_id: turnId,
                  task_kind: "goal",
                  idempotency_key: null,
                  input_text: objective,
                  created_at: created,
                  attachments: [],
                  message_display: null,
                }
              : null,
            goal: {
              thread_id: "c1",
              objective,
              status: started ? "active" : "paused",
              tokens_used: 2000,
              token_budget: 2500,
              time_used_seconds: 7,
              created_at: created,
              updated_at: created,
            },
          }
          if (starting && timing === "after") await snapshot
          return json({ success: true, data })
        },
        goalActionResponse: () => {
          accepted = true
          return json(
            {
              success: true,
              data: { turn_id: turnId, accepted: true, status: "starting" },
            },
            202
          )
        },
        eventStreamStart,
        eventStreamBody: `id: c1:90\nevent: conversation.status.changed\ndata: ${JSON.stringify(
          {
            id: "60000000-0000-4000-8000-000000000090",
            conversation_id: planReviewFixtureIds.conversation,
            event_type: "conversation.status.changed",
            turn_id: turnId,
            sequence_no: 90,
            sse_event_id: "c1:90",
            created_at: created,
            visibility: "user_visible",
            payload: {
              schema_version: 1,
              turn_id: turnId,
              turn_status: "running",
              conversation_execution_status: "running",
            },
          }
        )}\n\n`,
      })
      renderApp()
      await interaction.click(
        await screen.findByRole("button", { name: "继续目标" })
      )
      await waitFor(() =>
        expect(
          requests.filter(
            ({ method, path }) =>
              method === "GET" && path === "/api/v1/conversations/c1"
          )
        ).toHaveLength(2)
      )
      if (timing === "before") {
        expect(await screen.findByText("正在恢复目标")).toBeVisible()
      }
      expect(screen.getByRole("button", { name: "继续目标" })).toBeDisabled()
      expect(screen.queryByRole("button", { name: "暂停目标" })).toBeNull()
      started = true
      await act(async () => {
        releaseEvent?.()
        await eventStreamStart
      })
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "暂停目标" })).toBeEnabled()
      )
      await act(async () => {
        releaseSnapshot?.()
        await snapshot
      })
      expect(screen.getByRole("button", { name: "暂停目标" })).toBeEnabled()
      expect(
        screen.getByRole("region", { name: "目标状态" })
      ).toHaveTextContent("进行中的目标")
      expect(screen.queryByRole("button", { name: "继续目标" })).toBeNull()
      expect(
        requests.filter(({ path }) => path.endsWith("/goal/resume"))
      ).toHaveLength(1)
    }
  )

  it("creates and starts a new task with the selected native Plan mode", async () => {
    const planPrompt = "先分析完整实现方案"
    const { requests } = installApiMock({
      newTaskDetailResponse: async () =>
        json({
          success: true,
          data: {
            project_id: null,
            id: "new-task-1",
            title: "未命名任务",
            archived: false,
            collaboration_mode: "plan",
            updated_at: "2026-07-18T08:00:02.000Z",
            draft_input: "",
            draft_capability_ids: [],
            messages: [],
            attachments: [],
            artifacts: [],
            turns: [
              {
                id: "00000000-0000-4000-8000-000000000002",
                status: "running",
                collaboration_mode: "plan",
              },
            ],
            running_turn: {
              id: "00000000-0000-4000-8000-000000000002",
              status: "running",
              collaboration_mode: "plan",
            },
            pending_requests: [],
            user_input_requests: [],
          },
        }),
    })
    const interaction = userEvent.setup()
    renderApp("/conversations/new")

    await interaction.click(await screen.findByRole("button", { name: "添加内容" }))
    await interaction.click(screen.getByRole("option", { name: /计划模式/ }))
    expect(screen.getByRole("button", { name: "退出计划模式" })).toBeVisible()
    await interaction.type(
      screen.getByRole("textbox", { name: "任务输入框" }),
      planPrompt
    )
    await interaction.keyboard("{Enter}")

    await waitFor(() => {
      expect(
        requests.find(
          (request) =>
            request.path === "/api/v1/conversations" &&
            request.method === "POST"
        )?.body
      ).toEqual({
        collaboration_mode: "plan",
        prewarmed_conversation_id: "71000000-0000-4000-8000-000000000001",
        project_id: null,
      })
      expect(
        requests.find(
          (request) =>
            request.path === "/api/v1/conversations/new-task-1/turns" &&
            request.method === "POST" &&
            (request.body as { input_text?: string } | undefined)
              ?.input_text === planPrompt
        )?.body
      ).toEqual({
        input_text: planPrompt,
        priority_capability_ids: [],
        knowledge_base_ids: [],
        idempotency_key: expect.any(String),
        collaboration_mode: "plan",
      })
    })
  })

  it("waits for an existing task Plan mode update before submitting", async () => {
    const planPrompt = "先形成计划，再等我确认"
    let resolveModePatch: ((response: Response) => void) | undefined
    const modePatchResponse = new Promise<Response>((resolve) => {
      resolveModePatch = resolve
    })
    const { requests } = installApiMock({
      conversationOverride: {
        collaboration_mode: "default",
        execution_status: "completed",
        draft_input: "",
        turns: [],
        running_turn: null,
        pending_requests: [],
      },
      conversationPatchResponse: async (_conversationId, body) => {
        expect(body).toEqual({ collaboration_mode: "plan" })
        return modePatchResponse
      },
    })
    const interaction = userEvent.setup()
    renderApp()

    const composer = await screen.findByRole("textbox", { name: "任务输入框" })
    await interaction.type(composer, planPrompt)
    await interaction.click(screen.getByRole("button", { name: "添加内容" }))
    await interaction.click(screen.getByRole("option", { name: /计划模式/ }))

    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.path === "/api/v1/conversations/c1" &&
            request.method === "PATCH" &&
            JSON.stringify(request.body) ===
              JSON.stringify({ collaboration_mode: "plan" })
        )
      ).toBe(true)
    )
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled()
    await interaction.keyboard("{Enter}")
    expect(
      requests.some(
        (request) =>
          request.path === "/api/v1/conversations/c1/turns" &&
          request.method === "POST"
      )
    ).toBe(false)

    resolveModePatch?.(
      json({
        success: true,
        data: {
          ...conversation,
          collaboration_mode: "plan",
          execution_status: "completed",
          draft_input: planPrompt,
          turns: [],
          running_turn: null,
          pending_requests: [],
        },
      })
    )
    expect(
      await screen.findByRole("button", { name: "退出计划模式" })
    ).toBeVisible()
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "发送" })).toBeEnabled()
    )
    await interaction.click(screen.getByRole("button", { name: "发送" }))

    await waitFor(() =>
      expect(
        requests.find(
          (request) =>
            request.path === "/api/v1/conversations/c1/turns" &&
            request.method === "POST"
        )?.body
      ).toEqual({
        input_text: planPrompt,
        priority_capability_ids: [],
        knowledge_base_ids: [],
        collaboration_mode: "plan",
        idempotency_key: expect.any(String),
      })
    )
  })

  it("renders a completed native plan and starts implementation only after confirmation", async () => {
    let decision: PlanReviewFixtureDecision = null
    const { requests } = installApiMock({
      conversationGetResponse: async () =>
        json({
          success: true,
          data: planReviewConversationFixture(decision),
        }),
      planReviewActionResponse: async (reviewId) => {
        expect(reviewId).toBe(planReviewFixtureIds.review)
        decision = "implement"
        return json(
          {
            success: true,
            data: {
              review: planReviewConversationFixture(decision).plan_reviews[0],
              turn: {
                id: planReviewFixtureIds.followUpTurn,
                status: "running",
                collaboration_mode: "default",
              },
            },
          },
          202
        )
      },
    })
    const interaction = userEvent.setup()
    renderApp()

    expect(
      await screen.findByRole("region", { name: "方案" }, { timeout: 3_000 })
    ).toHaveTextContent("完整实施计划")
    const decisionCard = screen
      .getByRole("heading", { name: "实施此计划？" })
      .closest<HTMLElement>('[data-testid="conversation-plan-decision"]')
    const blockingPanel = decisionCard?.closest<HTMLElement>(
      '[data-testid="conversation-blocking-panel"]'
    )
    expect(decisionCard).toBeVisible()
    expect(blockingPanel).not.toBeNull()
    expect(screen.getByRole("log")).toContainElement(blockingPanel ?? null)
    expect(decisionCard?.closest(".conversation-column")).not.toBeNull()
    expect(decisionCard?.closest(".conversation-bottom-stack")).toBeNull()
    expect(
      screen.queryByRole("textbox", { name: "任务输入框" })
    ).not.toBeInTheDocument()
    expect(document.querySelector(".conversation-bottom-fade")).toBeNull()

    await interaction.click(
      screen.getByRole("button", { name: "是，实施此计划" })
    )

    await waitFor(() =>
      expect(
        requests.find(
          (request) =>
            request.path ===
              `/api/v1/conversations/c1/plan-reviews/${planReviewFixtureIds.review}/actions` &&
            request.method === "POST"
        )?.body
      ).toEqual({
        action: "implement",
        idempotency_key: expect.any(String),
      })
    )
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "实施此计划？" })
      ).not.toBeInTheDocument()
    )
    await screen.findByRole("textbox", { name: "任务输入框" })
    expect(document.querySelector(".conversation-bottom-fade")).not.toBeNull()
    expect(screen.queryByText("Implement the plan.")).not.toBeInTheDocument()
  })

  it("removes only the final answer superseded by the native Plan Stop hook", async () => {
    const supersededText = "请切换到可写工作区后重试。"
    const commentaryText = "已核对 GitHub 最近一周的数据来源。"
    const planText = "## Excel 交付计划\n\n1. 整理项目数据\n2. 生成饼图"
    let resolveRefresh: ((response: Response) => void) | undefined
    const refreshResponse = new Promise<Response>((resolve) => {
      resolveRefresh = resolve
    })
    let releaseEventStream: (() => void) | undefined
    const eventStreamStart = new Promise<void>((resolve) => {
      releaseEventStream = resolve
    })
    const initialDetail = planReviewConversationFixture(null)
    const finalDetail = planReviewConversationFixture(null)
    const sourceTurn = planReviewFixtureIds.sourceTurn
    const event = (
      sequence: number,
      method: string,
      payload: Record<string, unknown>,
      visibility: "user_visible" | "user_collapsed" = "user_visible"
    ) => {
      const eventId = `c1:${sequence}`
      return `id: ${eventId}\nevent: ${method}\ndata: ${JSON.stringify({
        id: `60000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
        conversation_id: planReviewFixtureIds.conversation,
        turn_id: sourceTurn,
        sequence_no: sequence,
        event_type: method,
        visibility,
        payload,
        sse_event_id: eventId,
        created_at: `2026-08-10T08:00:${String(sequence).padStart(2, "0")}.000Z`,
      })}\n\n`
    }
    const nativePayload = (
      method: string,
      params: Record<string, unknown>,
      local?: Record<string, unknown>
    ) => ({
      schema_version: 2,
      source: "codex_app_server",
      method,
      params,
      ...(local ? { local } : {}),
    })
    const threadId = "native-thread-plan"
    const nativeTurnId = "native-turn-plan"
    const invalidItemId = "native-invalid-final"
    const eventStreamBody = [
      event(
        31,
        "item/agentMessage/delta",
        nativePayload("item/agentMessage/delta", {
          threadId,
          turnId: nativeTurnId,
          itemId: invalidItemId,
          delta: supersededText,
        })
      ),
      event(
        32,
        "item/completed",
        nativePayload(
          "item/completed",
          {
            threadId,
            turnId: nativeTurnId,
            item: {
              id: invalidItemId,
              type: "agentMessage",
              text: supersededText,
              phase: "final_answer",
            },
          },
          { message_id: "60000000-0000-4000-8000-000000000032" }
        )
      ),
      event(
        33,
        "hook/completed",
        nativePayload(
          "hook/completed",
          {
            threadId,
            turnId: nativeTurnId,
            run: { eventName: "stop", status: "blocked" },
            supersededItemId: invalidItemId,
          },
          {
            superseded_message_id: "60000000-0000-4000-8000-000000000032",
            superseded_item_id: invalidItemId,
          }
        ),
        "user_collapsed"
      ),
      event(
        34,
        "item/completed",
        nativePayload(
          "item/completed",
          {
            threadId,
            turnId: nativeTurnId,
            item: {
              id: "native-plan-item",
              type: "plan",
              text: planText,
            },
          },
          {
            message_id: planReviewFixtureIds.planMessage,
            plan_review_id: planReviewFixtureIds.review,
          }
        )
      ),
    ].join("")

    installApiMock({
      eventStreamBody,
      eventStreamStart,
      conversationGetResponse: async (callIndex) =>
        callIndex === 1
          ? json({
              success: true,
              data: {
                ...initialDetail,
                execution_status: "running",
                messages: [
                  initialDetail.messages[0],
                  {
                    id: "60000000-0000-4000-8000-000000000030",
                    role: "assistant",
                    turn_id: sourceTurn,
                    phase: "commentary",
                    content: commentaryText,
                    created_at: "2026-08-10T08:00:30.000Z",
                  },
                ],
                turns: [
                  {
                    ...initialDetail.turns[0],
                    status: "running",
                    completed_at: null,
                  },
                ],
                running_turn: {
                  ...initialDetail.turns[0],
                  status: "running",
                  completed_at: null,
                },
                plan_reviews: [],
              },
            })
          : refreshResponse,
    })

    renderApp()

    expect(await screen.findByText(commentaryText)).toBeVisible()
    await act(async () => {
      releaseEventStream?.()
      await eventStreamStart
    })
    expect(
      await screen.findByRole("region", { name: "方案" })
    ).toHaveTextContent("Excel 交付计划")
    expect(screen.queryByText(supersededText)).not.toBeInTheDocument()

    resolveRefresh?.(
      json({
        success: true,
        data: {
          ...finalDetail,
          messages: [
            finalDetail.messages[0],
            {
              id: "60000000-0000-4000-8000-000000000030",
              role: "assistant",
              turn_id: sourceTurn,
              phase: "commentary",
              content: commentaryText,
              created_at: "2026-08-10T08:00:30.000Z",
            },
            finalDetail.messages[1],
          ],
        },
      })
    )

    expect(
      await screen.findByRole("heading", { name: "实施此计划？" })
    ).toBeVisible()
    expect(screen.queryByText(supersededText)).not.toBeInTheDocument()
  })

  it("uses the follow-up turn mode returned by a plan implementation action", async () => {
    let decision: PlanReviewFixtureDecision = null
    let resolveRefresh: ((response: Response) => void) | undefined
    const refreshResponse = new Promise<Response>((resolve) => {
      resolveRefresh = resolve
    })
    const { requests } = installApiMock({
      conversationGetResponse: async (callIndex) =>
        callIndex === 1
          ? json({
              success: true,
              data: planReviewConversationFixture(decision),
            })
          : refreshResponse,
      planReviewActionResponse: async () => {
        decision = "implement"
        return json(
          {
            success: true,
            data: {
              review: planReviewConversationFixture(decision).plan_reviews[0],
              turn: {
                id: planReviewFixtureIds.followUpTurn,
                status: "running",
                collaboration_mode: "plan",
              },
            },
          },
          202
        )
      },
    })
    const interaction = userEvent.setup()
    renderApp()

    await interaction.click(
      await screen.findByRole("button", { name: "是，实施此计划" })
    )

    expect(
      await screen.findByRole("button", { name: "退出计划模式" })
    ).toBeVisible()

    const refreshed = planReviewConversationFixture(decision)
    resolveRefresh?.(
      json({
        success: true,
        data: {
          ...refreshed,
          collaboration_mode: "plan",
          turns: refreshed.turns.map((turn) =>
            turn.id === planReviewFixtureIds.followUpTurn
              ? { ...turn, collaboration_mode: "plan" }
              : turn
          ),
          running_turn: refreshed.running_turn
            ? { ...refreshed.running_turn, collaboration_mode: "plan" }
            : null,
        },
      })
    )
    await waitFor(() =>
      expect(
        requests.filter(
          (request) =>
            request.path === "/api/v1/conversations/c1" &&
            request.method === "GET"
        )
      ).toHaveLength(2)
    )
  })

  it.each([
    {
      action: "revise" as const,
      buttonName: "否，先修改计划",
      expectedBody: {
        action: "revise",
        feedback: "请补充灰度发布和回滚验证",
        idempotency_key: expect.any(String),
      },
    },
    {
      action: "skip" as const,
      buttonName: "跳过",
      expectedBody: { action: "skip" },
    },
    {
      action: "exit" as const,
      buttonName: "退出计划模式",
      expectedBody: { action: "exit" },
    },
  ])(
    "submits the $action plan decision through its dedicated action",
    async ({ action, buttonName, expectedBody }) => {
      let decision: PlanReviewFixtureDecision = null
      const revisionFeedback = "请补充灰度发布和回滚验证"
      const { requests } = installApiMock({
        conversationGetResponse: async () =>
          json({
            success: true,
            data: planReviewConversationFixture(decision, revisionFeedback),
          }),
        planReviewActionResponse: async () => {
          decision = action
          const resolvedReview = planReviewConversationFixture(
            decision,
            revisionFeedback
          ).plan_reviews[0]
          return json(
            {
              success: true,
              data: {
                review: resolvedReview,
                turn:
                  action === "revise"
                    ? {
                        id: planReviewFixtureIds.followUpTurn,
                        status: "running",
                        collaboration_mode: "plan",
                      }
                    : null,
              },
            },
            action === "revise" ? 202 : 200
          )
        },
      })
      const interaction = userEvent.setup()
      renderApp()

      await screen.findByRole("heading", { name: "实施此计划？" })
      await interaction.click(screen.getByRole("button", { name: buttonName }))
      if (action === "revise") {
        await interaction.type(
          screen.getByRole("textbox", { name: "修改意见" }),
          revisionFeedback
        )
        await interaction.click(
          screen.getByRole("button", { name: "提交修改意见" })
        )
      }

      await waitFor(() =>
        expect(
          requests.find(
            (request) =>
              request.path ===
                `/api/v1/conversations/c1/plan-reviews/${planReviewFixtureIds.review}/actions` &&
              request.method === "POST"
          )?.body
        ).toEqual(expectedBody)
      )
    }
  )

  it("shows token usage admission errors as a plain empty-task notice", async () => {
    installApiMock({
      conversationOverride: {
        messages: [],
        turns: [],
        running_turn: null,
        execution_status: "idle",
      },
      turnStartResponse: async () =>
        json(
          {
            success: false,
            error_code: "CREDIT_LIMIT_EXCEEDED",
          },
          429
        ),
    })
    const interaction = userEvent.setup()
    const { container } = renderApp()

    await interaction.type(
      await screen.findByRole("textbox", { name: "任务输入框" }),
      "生成一段欢迎语音"
    )
    await interaction.click(screen.getByRole("button", { name: "发送" }))

    const notice = await screen.findByRole("alert")
    expect(notice).toHaveClass("conversation-empty-notice")
    expect(notice).toHaveTextContent("你的可用额度已用尽，暂时不能发起新任务。")
    expect(notice.querySelector(".lucide-circle-alert")).not.toBeNull()
    expect(notice.closest(".conversation-top-overlay-stack")).toBeNull()
    expect(
      container.querySelector(".conversation-top-overlay-stack")
    ).toBeNull()
  })

  it("allows new tasks when a fractional credit balance displays as zero", async () => {
    installApiMock({
      userOverride: {
        credit_quota: {
          weekly: {
            limit_credits: "1000",
            used_credits: "999.5",
            remaining_credits: "0.5",
            remaining_percentage: 0,
            reset_at: "2026-08-09T16:00:00.000Z",
          },
        },
      },
    })
    const interaction = userEvent.setup()
    renderApp("/conversations/new")
    const composer = await screen.findByRole("textbox", { name: "任务输入框" })
    await interaction.type(composer, "使用剩余额度")
    expect(screen.getByRole("button", { name: "发送" })).toBeEnabled()
    expect(screen.queryByText("额度已达上限")).not.toBeInTheDocument()
  })

  it("blocks starting tasks and shows a dismissible usage card when usage is exhausted", async () => {
    const { requests } = installApiMock({
      userOverride: {
        credit_quota: {
          weekly: {
            limit_credits: "0.001",
            used_credits: "0.001",
            remaining_credits: "0",
            remaining_percentage: 0,
            reset_at: "2026-08-09T16:00:00.000Z",
          },
        },
      },
    })
    const interaction = userEvent.setup()
    renderApp("/conversations/new")

    const quotaTitle = await screen.findByText("额度已达上限")
    const quotaCard = quotaTitle.closest<HTMLElement>(
      ".conversation-credit-quota-card"
    )
    expect(quotaCard).not.toBeNull()
    expect(quotaCard).toHaveTextContent(
      "可用额度已用尽，暂时不能发起新任务或补充请求；正在运行的任务不受影响。"
    )
    expect(
      quotaCard?.closest(".conversation-credit-quota-card-dock")?.parentElement
    ).toHaveClass("conversation-bottom-stack")
    const composer = await screen.findByRole("textbox", { name: "任务输入框" })
    const composerShell = composer.closest(".composer-shell")
    expect(composerShell?.parentElement).toBe(
      quotaCard?.closest(".conversation-credit-quota-card-dock")?.parentElement
    )
    expect(quotaCard?.compareDocumentPosition(composer)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    )
    expect(
      screen.queryByRole("combobox", { name: "项目" })
    ).not.toBeInTheDocument()
    await interaction.type(composer, "尝试发起任务")
    const sendButton = screen.getByRole("button", { name: "发送" })
    expect(sendButton).toBeDisabled()
    expect(sendButton).toHaveAttribute("aria-disabled", "true")
    await interaction.keyboard("{Enter}")
    expect(
      requests.some(
        (request) => request.method === "POST" && /\/turns$/u.test(request.path)
      )
    ).toBe(false)

    await interaction.click(
      screen.getByRole("button", { name: "关闭用量提醒" })
    )
    expect(screen.queryByText("额度已达上限")).not.toBeInTheDocument()
    expect(
      screen.queryByRole("combobox", { name: "项目" })
    ).not.toBeInTheDocument()
    expect(sendButton).toBeDisabled()
  })

  it("keeps the running plan above queued follow-ups in the bottom stack", async () => {
    const interaction = userEvent.setup()
    installApiMock({
      conversationOverride: {
        turn_file_change_counts: { "turn-1": 4 },
        pending_requests: [
          {
            id: "pending-plan-layout-1",
            sequence_no: 1,
            status: "waiting_previous_turn",
            input_text: "页面的数量加到三页吧。",
            priority_capability_ids: [],
            attachments: [],
          },
        ],
        events: [
          {
            id: "plan-event-1",
            type: "turn/plan/updated",
            turn_id: "turn-1",
            sequence_no: 12,
            created_at: "2026-07-14T08:00:12.000Z",
            payload: {
              schema_version: 2,
              source: "codex_app_server",
              method: "turn/plan/updated",
              params: {
                threadId: "thread-native-1",
                turnId: "turn-native-1",
                plan: [
                  { step: "核对现有实现", status: "completed" },
                  { step: "实现输入框上方清单", status: "inProgress" },
                  { step: "完成回归测试", status: "pending" },
                ],
              },
            },
          },
        ],
      },
    })

    const { container } = renderApp()

    const trigger = await screen.findByRole("button", {
      name: "展开执行计划",
    })
    const planCard = trigger.closest<HTMLElement>(
      ".conversation-plan-card-composer"
    )
    const workspace = container.querySelector(".conversation-workspace")
    const bottomStack = container.querySelector(".conversation-bottom-stack")
    const pendingRequests = await screen.findByRole("region", {
      name: "后续请求",
    })
    const composer = await screen.findByRole("form", { name: "任务输入框" })

    expect(planCard).toHaveAttribute("data-placement", "composer")
    expect(planCard?.parentElement).toHaveClass("conversation-plan-dock")
    expect(workspace).toContainElement(planCard)
    expect(bottomStack).toContainElement(planCard)
    expect(planCard?.closest(".conversation-top-overlay-stack")).toBeNull()
    expect(planCard?.parentElement?.nextElementSibling).toBe(pendingRequests)
    expect(pendingRequests.nextElementSibling).toBe(composer)
    expect(
      within(planCard as HTMLElement).getByText("第 2 / 3 步")
    ).toBeVisible()
    expect(
      within(planCard as HTMLElement).queryByText("4 个文件已更改")
    ).toBeNull()
    expect(screen.queryByText("实现输入框上方清单")).toBeNull()

    await interaction.hover(trigger)

    expect(
      screen.getByRole("button", { name: "收起执行计划" })
    ).toHaveAttribute("aria-expanded", "true")
    expect(await screen.findByText("实现输入框上方清单")).toBeVisible()
  })

  it("keeps the composer on the latest streamed plan step throughout a long-running task", async () => {
    const turnId = "30000000-0000-4000-8000-000000000001"
    const steps = [
      "检查环境",
      "收集资料",
      "安装工具",
      "搭建项目",
      "编写内容",
      "检查画面",
      "渲染视频",
    ]
    const plan = (current: number) =>
      steps.map((step, index) => ({
        step,
        status:
          index < current
            ? "completed"
            : index === current
              ? "inProgress"
              : "pending",
      }))
    const payload = (method: string, params: Record<string, unknown>) => ({
      schema_version: 2,
      source: "codex_app_server",
      method,
      params: {
        threadId: "thread-native-1",
        turnId: "turn-native-1",
        ...params,
      },
    })
    const streamEvent = (
      sequence: number,
      method: string,
      params: Record<string, unknown>
    ) => {
      const eventId = `c1:${sequence}`
      return `id: ${eventId}\nevent: ${method}\ndata: ${JSON.stringify({
        id: `60000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
        conversation_id: "20000000-0000-4000-8000-000000000001",
        turn_id: turnId,
        sequence_no: sequence,
        event_type: method,
        visibility: "user_collapsed",
        payload: payload(method, params),
        sse_event_id: eventId,
        created_at: "2026-07-15T08:00:13.000Z",
      })}\n\n`
    }
    let releaseStream = () => {}
    const eventStreamStart = new Promise<void>((resolve) => {
      releaseStream = resolve
    })
    const interaction = userEvent.setup()
    installApiMock({
      conversationOverride: {
        turns: [{ id: turnId, status: "running" }],
        running_turn: { id: turnId, status: "running" },
        events: [
          {
            id: "c1:1",
            type: "turn/plan/updated",
            turn_id: turnId,
            sequence_no: 1,
            created_at: "2026-07-15T08:00:12.000Z",
            payload: payload("turn/plan/updated", { plan: plan(0) }),
          },
        ],
      },
      eventStreamStart,
      eventStreamBody: [
        streamEvent(2, "turn/plan/updated", { plan: plan(6) }),
        ...Array.from({ length: 210 }, (_, index) =>
          streamEvent(index + 3, "item/completed", {
            item: { type: "imageView", id: `image-${index}` },
          })
        ),
        streamEvent(213, "item/agentMessage/delta", {
          itemId: "message-render-progress",
          delta: "视频仍在渲染中",
        }),
      ].join(""),
    })
    const { container } = renderApp()
    const trigger = await screen.findByRole("button", {
      name: "展开执行计划",
    })
    const card = trigger.closest<HTMLElement>(
      ".conversation-plan-card-composer"
    )
    if (!card) throw new Error("Composer plan card is missing")
    expect(within(card).getByText("第 1 / 7 步")).toBeVisible()

    await act(async () => releaseStream())

    expect(await screen.findByText("视频仍在渲染中")).toBeVisible()
    expect(await within(card).findByText("第 7 / 7 步")).toBeVisible()
    expect(card.querySelector(".conversation-plan-title-icon")).toHaveAttribute(
      "data-progress",
      "86"
    )
    await interaction.hover(trigger)
    const list = await screen.findByRole("list", { name: "执行计划" })
    expect(list.querySelectorAll('[data-status="completed"]')).toHaveLength(6)
    expect(within(list).getByText("渲染视频").closest("li")).toHaveAttribute(
      "aria-current",
      "step"
    )
    expect(container.querySelector(".conversation-plan-card-composer")).toBe(
      card
    )
    expect(card).toHaveAttribute("data-running", "true")
    expect(screen.getByRole("button", { name: "停止" })).toBeVisible()
  })

  it.each([false, true])(
    "always displays summaries and gates streamed full reasoning with the saved preference: %s",
    async (showReasoning) => {
      const conversationId = "20000000-0000-4000-8000-000000000001"
      const turnId = "30000000-0000-4000-8000-000000000001"
      const summaryText = "Evaluating test timing reliability"
      const fullText =
        "Full reasoning about timing, independent of the short summary."
      const events = [
        {
          method: "item/reasoning/summaryTextDelta",
          params: { summaryIndex: 0, delta: summaryText },
        },
        {
          method: "item/reasoning/textDelta",
          params: { contentIndex: 0, delta: fullText },
        },
      ]
        .map(({ method, params }, index) => {
          const sequence = index + 13
          const eventId = `c1:${sequence}`
          return `id: ${eventId}\nevent: ${method}\ndata: ${JSON.stringify({
            id: `60000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
            conversation_id: conversationId,
            turn_id: turnId,
            sequence_no: sequence,
            event_type: method,
            visibility: "user_collapsed",
            payload: {
              schema_version: 2,
              source: "codex_app_server",
              method,
              params: {
                threadId: "thread-native-1",
                turnId: "turn-native-1",
                itemId: "reasoning-1",
                ...params,
              },
            },
            sse_event_id: eventId,
            created_at: "2026-07-15T08:00:13.000Z",
          })}\n\n`
        })
        .join("")
      installApiMock({
        showReasoning,
        conversationOverride: {
          messages: [
            {
              id: "m1",
              role: "user",
              turn_id: turnId,
              content: "检查测试稳定性",
            },
          ],
          turns: [{ id: turnId, status: "running" }],
          running_turn: { id: turnId, status: "running" },
        },
        eventStreamBody: events,
      })
      renderApp()
      expect(
        await screen.findByText(summaryText, { exact: true })
      ).toBeVisible()
      if (showReasoning)
        expect(await screen.findByText(fullText, { exact: true })).toBeVisible()
      else expect(screen.queryByText(fullText, { exact: true })).toBeNull()
    }
  )

  it("renders the localized Plan output error streamed by the conversation", async () => {
    const turnId = "30000000-0000-4000-8000-000000000016"
    const eventId = "c1:16"
    let releaseEventStream: (() => void) | undefined
    const eventStreamStart = new Promise<void>((resolve) => {
      releaseEventStream = resolve
    })
    installApiMock({
      conversationOverride: {
        messages: [
          {
            id: "m1",
            role: "user",
            turn_id: turnId,
            content: "先生成计划",
          },
        ],
        turns: [{ id: turnId, status: "running" }],
        running_turn: { id: turnId, status: "running" },
      },
      eventStreamStart,
      eventStreamBody: `id: ${eventId}\nevent: conversation.error\ndata: ${JSON.stringify(
        {
          id: "60000000-0000-4000-8000-000000000016",
          conversation_id: "20000000-0000-4000-8000-000000000001",
          turn_id: turnId,
          sequence_no: 16,
          event_type: "conversation.error",
          visibility: "user_visible",
          payload: {
            schema_version: 1,
            error_code: "PLAN_OUTPUT_MISSING",
            message_key: "errors.conversation.planOutputMissing",
            retryable: true,
          },
          sse_event_id: eventId,
          created_at: "2026-08-10T08:00:16.000Z",
        }
      )}\n\n`,
    })

    renderApp()

    expect(await screen.findByText("先生成计划")).toBeVisible()
    await act(async () => {
      releaseEventStream?.()
      await eventStreamStart
    })
    expect(
      await screen.findByText("计划模式未生成可确认的计划，请重新发起请求", {
        exact: true,
      })
    ).toBeVisible()
    expect(
      screen.queryByText("本轮执行失败。你可以调整输入后继续重试。", {
        exact: true,
      })
    ).toBeNull()
  })

  it("clears a stale missing-Plan error when the same turn projects its native Plan review", async () => {
    const turnId = "30000000-0000-4000-8000-000000000017"
    const conversationId = "20000000-0000-4000-8000-000000000001"
    let releaseEventStream: (() => void) | undefined
    const eventStreamStart = new Promise<void>((resolve) => {
      releaseEventStream = resolve
    })
    const planText =
      "# AI 演示文稿计划\n\n## 目标与范围\n规划 10 页内容。\n\n## 实施步骤\n1. 设计结构。\n\n## 验收标准\n检查页数。\n\n## 默认设定与边界\n不在计划阶段生成文件。"
    const errorEvent = `id: c1:17\nevent: conversation.error\ndata: ${JSON.stringify(
      {
        id: "60000000-0000-4000-8000-000000000017",
        conversation_id: conversationId,
        turn_id: turnId,
        sequence_no: 17,
        event_type: "conversation.error",
        visibility: "user_visible",
        payload: {
          schema_version: 1,
          error_code: "PLAN_OUTPUT_MISSING",
          message_key: "errors.conversation.planOutputMissing",
          retryable: true,
        },
        sse_event_id: "c1:17",
        created_at: "2026-08-10T08:00:17.000Z",
      }
    )}\n\n`
    const planEvent = `id: c1:18\nevent: item/completed\ndata: ${JSON.stringify(
      {
        id: "60000000-0000-4000-8000-000000000018",
        conversation_id: conversationId,
        turn_id: turnId,
        sequence_no: 18,
        event_type: "item/completed",
        visibility: "user_visible",
        payload: {
          schema_version: 2,
          source: "codex_app_server",
          method: "item/completed",
          params: {
            threadId: "thread-native-plan",
            turnId: "turn-native-plan",
            item: {
              id: "native-plan-item",
              type: "plan",
              text: planText,
            },
          },
          local: {
            message_id: "60000000-0000-4000-8000-000000000019",
            plan_review_id: "60000000-0000-4000-8000-000000000020",
          },
        },
        sse_event_id: "c1:18",
        created_at: "2026-08-10T08:00:18.000Z",
      }
    )}\n\n`
    installApiMock({
      conversationOverride: {
        messages: [
          {
            id: "m1",
            role: "user",
            turn_id: turnId,
            content: "先生成 PPT 计划",
          },
        ],
        turns: [{ id: turnId, status: "running" }],
        running_turn: { id: turnId, status: "running" },
      },
      eventStreamBody: `${errorEvent}${planEvent}`,
      eventStreamStart,
    })

    renderApp()

    expect(await screen.findByText("先生成 PPT 计划")).toBeVisible()
    await act(async () => {
      releaseEventStream?.()
      await eventStreamStart
    })
    expect(
      await screen.findByRole("region", { name: "方案" })
    ).toHaveTextContent("AI 演示文稿计划")
    expect(
      screen.queryByText("计划模式未生成可确认的计划，请重新发起请求。", {
        exact: true,
      })
    ).toBeNull()
  })

  it("shows a plain retry notice after five seconds when the first count is already the last attempt", async () => {
    const turnId = "30000000-0000-4000-8000-000000000002"
    const eventId = "c1:14"
    let releaseEventStream!: () => void
    const eventStreamStart = new Promise<void>((resolve) => {
      releaseEventStream = resolve
    })
    const { requests } = installApiMock({
      conversationOverride: {
        messages: [
          {
            id: "m1",
            role: "user",
            turn_id: turnId,
            content: "继续完成",
          },
          {
            id: "m2",
            role: "assistant",
            turn_id: turnId,
            content: "正在核对实现。",
          },
        ],
        turns: [{ id: turnId, status: "running" }],
        running_turn: { id: turnId, status: "running" },
      },
      eventStreamStart,
      eventStreamBody: `id: ${eventId}\nevent: error\ndata: ${JSON.stringify({
        id: "60000000-0000-4000-8000-000000000014",
        conversation_id: "20000000-0000-4000-8000-000000000001",
        turn_id: turnId,
        sequence_no: 14,
        event_type: "error",
        visibility: "user_collapsed",
        payload: {
          schema_version: 2,
          source: "codex_app_server",
          method: "error",
          params: {
            threadId: "thread-native-1",
            turnId: "turn-native-1",
            willRetry: true,
            error: {
              message: "Reconnecting... 5/5",
              codexErrorInfo: {
                responseStreamDisconnected: { httpStatusCode: null },
              },
            },
          },
        },
        sse_event_id: eventId,
        created_at: "2026-07-18T08:00:14.000Z",
      })}\n\n`,
    })

    renderApp()
    expect(await screen.findByRole("button", { name: "停止" })).toBeVisible()
    vi.useFakeTimers()
    await act(async () => {
      releaseEventStream()
      await eventStreamStart
      await vi.advanceTimersByTimeAsync(4_999)
    })
    expect(screen.queryByText(/正在(?:重新连接|重试)/u)).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(screen.getByText("正在重试", { exact: true })).toBeVisible()
    expect(screen.queryByText("正在重试（5/5）", { exact: true })).toBeNull()
    expect(screen.queryByText("连接正在恢复", { exact: true })).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(75_000)
    })
    expect(screen.getByText("正在重试", { exact: true })).toBeVisible()
    expect(screen.getByRole("button", { name: "停止" })).toBeVisible()
    expect(requests.some(({ path }) => path.endsWith("/interrupt"))).toBe(false)
  })

  it("keeps normal thinking for retryable native errors that are not stream disconnects", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const turnId = "30000000-0000-4000-8000-000000000002"
    const eventId = "c1:15"
    installApiMock({
      conversationOverride: {
        messages: [
          {
            id: "m1",
            role: "user",
            turn_id: turnId,
            content: "继续完成",
          },
          {
            id: "m2",
            role: "assistant",
            turn_id: turnId,
            content: "正在核对实现。",
          },
        ],
        turns: [{ id: turnId, status: "running" }],
        running_turn: { id: turnId, status: "running" },
      },
      eventStreamBody: `id: ${eventId}\nevent: error\ndata: ${JSON.stringify({
        id: "60000000-0000-4000-8000-000000000015",
        conversation_id: "20000000-0000-4000-8000-000000000001",
        turn_id: turnId,
        sequence_no: 15,
        event_type: "error",
        visibility: "user_collapsed",
        payload: {
          schema_version: 2,
          source: "codex_app_server",
          method: "error",
          params: {
            threadId: "thread-native-1",
            turnId: "turn-native-1",
            willRetry: true,
            error: {
              message: "Reconnecting... 1/5",
              codexErrorInfo: "serverOverloaded",
            },
          },
        },
        sse_event_id: eventId,
        created_at: "2026-07-18T08:00:15.000Z",
      })}\n\n`,
    })

    renderApp()

    expect(await screen.findByText("正在思考", { exact: true })).toBeVisible()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
    expect(screen.queryByText(/正在重试/u)).toBeNull()
  })

  it("shows a Codex failure immediately when it arrives in the retry notice delay", async () => {
    const turnId = "30000000-0000-4000-8000-000000000002"
    const runningTurn = { id: turnId, status: "running" }
    const failedTurn = { id: turnId, status: "failed" }
    const nativeParams = { threadId: "thread-native-1" }
    const event = (
      sequence: number,
      method: "error" | "turn/completed",
      params: Record<string, unknown>
    ) => ({
      id: `60000000-0000-4000-8000-0000000000${sequence}`,
      conversation_id: "20000000-0000-4000-8000-000000000001",
      turn_id: turnId,
      sequence_no: sequence,
      event_type: method,
      visibility: method === "error" ? "user_collapsed" : "user_visible",
      payload: {
        schema_version: 2,
        source: "codex_app_server",
        method,
        params: { ...nativeParams, ...params },
      },
      sse_event_id: `c1:${sequence}`,
      created_at: "2026-07-18T08:00:14.000Z",
    })
    const retry = event(14, "error", {
      turnId: "turn-native-1",
      willRetry: true,
      error: {
        message: "Reconnecting... 2/5",
        codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } },
      },
    })
    const terminal = event(15, "turn/completed", {
      turn: { id: "turn-native-1", status: "failed" },
    })
    let failed = false
    let releaseEventStream!: () => void
    const eventStreamStart = new Promise<void>((resolve) => {
      releaseEventStream = resolve
    })
    const { requests } = installApiMock({
      eventStreamStart,
      eventStreamBody: `id: c1:15\nevent: turn/completed\ndata: ${JSON.stringify(terminal)}\n\n`,
      conversationGetResponse: async () =>
        json({
          success: true,
          data: {
            ...conversation,
            messages: [
              { id: "m1", role: "user", turn_id: turnId, content: "继续完成" },
            ],
            execution_status: failed ? "failed" : "running",
            turns: [failed ? failedTurn : runningTurn],
            running_turn: failed ? null : runningTurn,
            events: failed ? [retry, terminal] : [retry],
            last_event_id: failed ? "c1:15" : "c1:14",
          },
        }),
    })
    renderApp()
    expect(await screen.findByRole("button", { name: "停止" })).toBeVisible()
    expect(screen.queryByText(/正在重试/u)).toBeNull()
    await act(async () => {
      failed = true
      releaseEventStream()
      await eventStreamStart
    })
    const summary = screen.getByTestId(`turn-summary-${turnId}`)
    expect(await within(summary).findByText("执行失败", { exact: true })).toBeVisible()
    expect(screen.queryByText(/正在重试/u)).toBeNull()
    expect(screen.queryByRole("button", { name: "停止" })).toBeNull()
    expect(requests.some(({ path }) => path.endsWith("/interrupt"))).toBe(false)
  })

  it("derives the same operation id after a reload for the same submission", async () => {
    const payload = {
      operation: "turn_steer",
      conversation_id: "c1",
      turn_id: "turn-1",
      submitted_at: "2026-07-11T08:00:01.000Z",
    }
    const first = await stableOperationId({ current: null }, payload)
    const afterReload = await stableOperationId({ current: null }, payload)
    const nextSubmission = await stableOperationId(
      { current: null },
      { ...payload, submitted_at: "2026-07-11T08:00:02.000Z" }
    )

    expect(afterReload).toBe(first)
    expect(nextSubmission).not.toBe(first)
    expect(first).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
    )
  })

  it("exposes model selection without speed, sandbox, scheduling, or permission controls", async () => {
    installApiMock()
    renderApp()
    await screen.findByRole("form", { name: "任务输入框" })
    expect(
      await screen.findByRole("button", { name: "选择模型与推理强度" })
    ).toBeVisible()
    const forbidden =
      /速度|speed|sandbox|沙箱|执行权限|execution permission|完全访问|full access|项目区|已安排|主题/i
    expect(
      screen.queryByRole("button", { name: forbidden })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("combobox", { name: forbidden })
    ).not.toBeInTheDocument()
    expect(screen.queryByText(forbidden)).not.toBeInTheDocument()
  })

  it("keeps model selection scoped to each task when navigating between tasks", async () => {
    let releaseSecondTaskModelPreference!: () => void
    const secondTaskModelPreferenceStart = new Promise<void>((resolve) => {
      releaseSecondTaskModelPreference = resolve
    })
    const { requests } = installApiMock({
      modelPreferenceByConversation: {
        c1: "model-a",
        c2: "model-b",
      },
      modelPreferenceStart: (conversationId) =>
        conversationId === "c2"
          ? secondTaskModelPreferenceStart
          : Promise.resolve(),
    })
    const interaction = userEvent.setup()
    renderApp()

    const modelSelector = await screen.findByRole("button", {
      name: "选择模型与推理强度",
    })
    expect(modelSelector).toHaveTextContent("Model A")

    await interaction.click(
      screen.getByRole("link", { name: "整理项目会议纪要" })
    )
    await waitFor(() =>
      expect(requests).toContainEqual(
        expect.objectContaining({
          path: "/api/v1/conversations/c2/model-preference",
          method: "GET",
        })
      )
    )
    expect(
      screen.queryByRole("button", { name: "选择模型与推理强度" })
    ).not.toBeInTheDocument()

    releaseSecondTaskModelPreference()
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "选择模型与推理强度" })
      ).toHaveTextContent("Model B")
    })

    await interaction.click(
      screen.getByRole("button", { name: "选择模型与推理强度" })
    )
    await interaction.click(screen.getByRole("button", { name: "模型" }))
    fireEvent.click(
      await screen.findByRole("menuitemradio", { name: "Test Model" })
    )
    await interaction.keyboard("{Escape}")
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "选择模型与推理强度" })
      ).toHaveTextContent("Test Model")
    })
    expect(
      requests.some(
        (request) =>
          request.path === "/api/v1/conversations/c2/model-preference" &&
          request.method === "PUT"
      )
    ).toBe(true)

    await interaction.click(screen.getByRole("link", { name: "活动风险评估" }))
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "选择模型与推理强度" })
      ).toHaveTextContent("Model A")
    })
  })
})
