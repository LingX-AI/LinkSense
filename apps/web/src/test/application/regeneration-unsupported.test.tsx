import { screen, waitFor, within } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import {
  installApiMock,
  renderApp,
  seedLocalDraft,
  setupApplicationTests,
} from "./fixture"

describe("V2 message regeneration", () => {
  setupApplicationTests()

  it("hides edit-and-regenerate and preserves the composer draft", async () => {
    seedLocalDraft("c1", { input: "输入框里保留的草稿" })
    const { requests } = installApiMock({
      conversationOverride: {
        draft_input: "输入框里保留的草稿",
        draft_capability_ids: [],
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
    renderApp()

    const userMessage = await screen.findByRole("article", { name: "用户消息" })
    const composer = screen.getByRole("textbox", { name: "任务输入框" })
    await waitFor(() => expect(composer).toHaveValue("输入框里保留的草稿"))

    expect(
      within(userMessage).queryByRole("button", { name: "编辑消息" })
    ).not.toBeInTheDocument()
    expect(
      requests.some(
        (request) =>
          request.path ===
            "/api/v1/conversations/c1/messages/m1/regenerate" &&
          request.method === "POST"
      )
    ).toBe(false)
    expect(composer).toHaveValue("输入框里保留的草稿")
  })
})
