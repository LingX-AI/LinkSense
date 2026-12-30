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
import { MemoryRouter } from "react-router-dom"
import { AI_HARNESS_TURN_FAILED, localizedErrorMessage } from "@linksense/shared"

import {
  conversationDetailSchema,
  type CapabilitySummary,
  type Conversation,
  type ConversationEvent,
  type ConversationFile,
  type NativeCodexItem,
} from "@/api/contracts"
import {
  appendLiveActivity,
  mapLegacyConversationActivity,
} from "@/features/conversations/legacy-conversation-activity"
import { appendStreamingMessageDelta } from "@/features/conversations/streaming-messages"
import { downloadApiFile } from "@/api/client"
import {
  AssistantMarkdown,
  ConversationThread,
  ConversationContentPolicyProvider,
} from "@/features/conversations/conversation-thread"
import {
  assistantHtmlPreviewReadyMessageType,
  assistantHtmlPreviewShellInitializeMessageType,
  assistantHtmlPreviewShellReadyMessageType,
  assistantHtmlPreviewWheelMessageType,
} from "@/features/conversations/assistant-html-preview-document"
import i18n, { normalizeLanguage, supportedLanguages } from "@/i18n"
import { formatCompactTokenCount } from "@/lib/usage-number"
import { AssistantKnowledgeImage } from "@/features/conversations/assistant-knowledge-image"
import { createIntersectionObserverMock } from "@/test/intersection-observer"

const knowledgeBaseApiMocks = vi.hoisted(() => ({
  getKnowledgeCitationPreview: vi.fn(),
}))

const agentKeyA = `agent_${"a".repeat(24)}`
const agentKeyB = `agent_${"b".repeat(24)}`
const agentKeyC = `agent_${"c".repeat(24)}`

vi.mock("@/api/client", () => ({
  downloadApiFile: vi.fn().mockResolvedValue(new Blob()),
}))

vi.mock(
  "@/features/knowledge-bases/knowledge-base-api",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/features/knowledge-bases/knowledge-base-api")
      >()
    return {
      ...actual,
      getKnowledgeCitationPreview:
        knowledgeBaseApiMocks.getKnowledgeCitationPreview,
    }
  }
)

const originalExecCommand = document.execCommand
const originalCreateObjectUrl = Object.getOwnPropertyDescriptor(
  URL,
  "createObjectURL"
)
const originalRevokeObjectUrl = Object.getOwnPropertyDescriptor(
  URL,
  "revokeObjectURL"
)
const createObjectURL = vi.fn<(blob: Blob) => string>()
const revokeObjectURL = vi.fn<(url: string) => void>()

function restoreUrlMethod(
  name: "createObjectURL" | "revokeObjectURL",
  descriptor: PropertyDescriptor | undefined
) {
  if (descriptor) Object.defineProperty(URL, name, descriptor)
  else Reflect.deleteProperty(URL, name)
}

function mockExecCommand(result: boolean) {
  const execCommand = vi.fn(() => result)
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    writable: true,
    value: execCommand,
  })
  return execCommand
}

const completedConversation: Conversation = {
  id: "conversation-1",
  title: "回归测试",
  archived: false,
  project_id: null,
  collaboration_mode: "default",
  user_input_requests: [],
  plan_reviews: [],
  updated_at: "2026-07-11T08:00:03.250Z",
  has_unread_completion: false,
  has_automation: false,
  messages: [
    {
      id: "message-user-1",
      role: "user",
      turn_id: "turn-1",
      sequence_no: 1,
      content: "请给出处理结果",
      created_at: "2026-07-11T15:47:00",
    },
    {
      id: "message-assistant-1",
      role: "assistant",
      turn_id: "turn-1",
      sequence_no: 2,
      content:
        "**处理完成**\n\n- 已检查 `pnpm dev`\n- [查看文档](https://example.com/docs)",
      created_at: "2026-07-11T15:54:00",
    },
  ],
  turns: [
    {
      id: "turn-1",
      status: "completed",
      started_at: "2026-07-11T08:00:00.000Z",
      completed_at: "2026-07-11T08:00:03.250Z",
    },
  ],
  running_turn: null,
  activities: [],
}

describe("public text-only message content", () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })
  it("reuses assistant Markdown without loading images, private links or HTML previews", async () => {
    await i18n.changeLanguage("en-US")
    const fetcher = vi.fn()
    vi.stubGlobal("fetch", fetcher)
    const view = render(
      <MemoryRouter>
        <ConversationContentPolicyProvider textOnly>
          <AssistantMarkdown
            content={
              '[website](https://example.test/docs)\n\n[private](/api/v1/files/private)\n\n![tracking](https://example.test/pixel)\n\n[unsafe](javascript:alert(1))\n\n```html\n<iframe src="https://example.test/embedded"></iframe>\n```'
            }
          />
        </ConversationContentPolicyProvider>
      </MemoryRouter>
    )
    expect(screen.getByRole("link", { name: "website" })).toHaveAttribute(
      "rel",
      "noopener noreferrer nofollow"
    )
    expect(
      screen.queryByRole("link", { name: "private" })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("link", { name: "unsafe" })
    ).not.toBeInTheDocument()
    expect(view.container.querySelector("img, iframe, script")).toBeNull()
    expect(
      screen.queryByRole("button", {
        name: i18n.t("conversation.previewHtmlCode"),
      })
    ).not.toBeInTheDocument()
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe("conversation turn responses", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN")
    vi.mocked(downloadApiFile).mockClear().mockResolvedValue(new Blob())
    knowledgeBaseApiMocks.getKnowledgeCitationPreview.mockReset()
    createObjectURL.mockReset().mockReturnValue("blob:sent-image")
    revokeObjectURL.mockReset()
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectURL,
    })
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: revokeObjectURL,
    })
  })

  afterEach(() => {
    cleanup()
    window.getSelection()?.removeAllRanges()
    if (originalExecCommand) {
      Object.defineProperty(document, "execCommand", {
        configurable: true,
        writable: true,
        value: originalExecCommand,
      })
    } else {
      Reflect.deleteProperty(document, "execCommand")
    }
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    restoreUrlMethod("createObjectURL", originalCreateObjectUrl)
    restoreUrlMethod("revokeObjectURL", originalRevokeObjectUrl)
  })

  it("does not expose an external image URL to the browser until it approaches the viewport", async () => {
    const visibility = createIntersectionObserverMock()
    vi.stubGlobal("IntersectionObserver", visibility.Observer)
    const view = render(
      <MemoryRouter>
        <AssistantMarkdown content="![external.png](https://images.example.test/external.png)" />
      </MemoryRouter>
    )
    await act(async () => {})
    expect(view.container.querySelector("img[src]")).toBeNull()
    const trigger = screen.getByRole("button", {
      name: "预览图片 external.png",
    })
    act(() => visibility.intersect(trigger))
    expect(
      await screen.findByRole("img", { name: "external.png" })
    ).toHaveAttribute("src", "https://images.example.test/external.png")
    act(() => visibility.intersect(trigger, false))
    act(() => visibility.intersect(trigger))
    expect(view.container.querySelectorAll("img")).toHaveLength(1)
  })

  it.each(["running", "completed", "failed"] as const)(
    "keeps end-user answers and confirmations without technical details for a %s turn",
    (status) => {
      const turn = {
        ...completedConversation.turns![0]!,
        status,
        error_message: status === "failed" ? "Unable to finish." : null,
      }
      render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            turns: [turn],
            messages: completedConversation.messages?.map((message) =>
              message.role === "assistant"
                ? { ...message, phase: "final_answer" as const }
                : message
            ),
            running_turn: status === "running" ? turn : null,
            activities: [
              {
                id: "private-tool",
                turn_id: "turn-1",
                type: "tool_completed",
                label: "Technical command details",
              },
            ],
          }}
          activityPresentation="end_user"
          defaultActivityOpen
          blockingPanel={<button>Confirm business action</button>}
          onDownload={vi.fn()}
        />
      )
      expect(screen.getByText("处理完成")).toBeVisible()
      expect(
        screen.getByRole("button", { name: "Confirm business action" })
      ).toBeVisible()
      expect(screen.queryByText("Technical command details")).toBeNull()
      expect(
        screen.queryByLabelText(i18n.t("conversation.expandActivity"))
      ).toBeNull()
      expect(document.querySelector(".turn-duration")).toBeNull()
      if (status === "failed") {
        expect(screen.getByText("Unable to finish.")).toBeVisible()
        expect(screen.getByRole("alert")).toHaveTextContent("Unable to finish.")
      }
    }
  )

  it("branches from the final terminal assistant message", async () => {
    const interaction = userEvent.setup()
    const onForkMessage = vi.fn(async () => undefined)
    render(
      <MemoryRouter>
        <ConversationThread
          conversation={completedConversation}
          onDownload={vi.fn()}
          onForkMessage={onForkMessage}
        />
      </MemoryRouter>
    )

    await interaction.click(
      screen.getByRole("button", { name: "分支到新聊天" })
    )

    expect(onForkMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "message-assistant-1" })
    )
  })

  it.each([
    { mode: "ask" as const, selected: false },
    { mode: "ask" as const, selected: true },
    { mode: "return" as const, selected: false },
    { mode: "return" as const, selected: true },
  ])(
    "limits source context but preserves returned answers (mode=$mode, selected=$selected)",
    async ({ mode, selected }) => {
      const interaction = userEvent.setup()
      const selectedText = "x".repeat(5_000) + "Final conclusion."
      const content = `Before ${selectedText} After`
      const onSelect = vi.fn()
      render(
        <MemoryRouter>
          <ConversationThread
            conversation={{
              ...completedConversation,
              messages: [
                {
                  id: "30000000-0000-4000-8000-000000000001",
                  role: "assistant",
                  turn_id: "turn-1",
                  content,
                },
              ],
            }}
            onDownload={vi.fn()}
            messageReferenceAction={{ mode, label: "Use this text", onSelect }}
          />
        </MemoryRouter>
      )
      if (selected) {
        const textNode = screen.getByText(content).firstChild
        if (!textNode) throw new Error("Expected rendered answer text")
        const range = document.createRange()
        range.setStart(textNode, "Before ".length)
        range.setEnd(textNode, "Before ".length + selectedText.length)
        window.getSelection()?.removeAllRanges()
        window.getSelection()?.addRange(range)
      }
      await interaction.click(
        screen.getByRole("button", { name: "Use this text" })
      )
      const expected = selected ? selectedText : content
      expect(onSelect).toHaveBeenCalledWith(
        expect.objectContaining({ role: "assistant" }),
        mode === "ask" ? expected.slice(0, 4_000) : expected
      )
    }
  )

  it("renders a source-task link at the copied-context boundary", () => {
    const { container } = render(
      <MemoryRouter>
        <ConversationThread
          conversation={{
            ...completedConversation,
            fork_source: {
              available: true,
              conversation_id: "source-conversation-1",
              message_id: "source-message-1",
              title: "源任务",
              boundary_sequence_no: 2,
            },
            messages: [
              ...(completedConversation.messages ?? []),
              {
                id: "message-user-2",
                role: "user",
                turn_id: "turn-2",
                sequence_no: 3,
                content: "分支中的新问题",
                created_at: "2026-07-11T16:00:00",
              },
            ],
            turns: [
              ...(completedConversation.turns ?? []),
              {
                id: "turn-2",
                status: "completed",
                started_at: "2026-07-11T08:00:04.000Z",
                completed_at: "2026-07-11T08:00:05.000Z",
              },
            ],
          }}
          onDownload={vi.fn()}
        />
      </MemoryRouter>
    )

    const sourceLink = screen.getByRole("link", {
      name: "打开源任务：源任务",
    })
    const copiedAnswer = screen.getByText("处理完成")
    const nextQuestion = screen.getByText("分支中的新问题")

    expect(sourceLink).toHaveAttribute(
      "href",
      "/conversations/source-conversation-1"
    )
    expect(sourceLink).toHaveTextContent("从聊天中继续")
    expect(sourceLink).toHaveClass(
      "before:bg-foreground/10",
      "after:bg-foreground/10",
      "hover:before:bg-foreground/20",
      "hover:after:bg-foreground/20"
    )
    expect(
      copiedAnswer.compareDocumentPosition(sourceLink) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      sourceLink.compareDocumentPosition(nextQuestion) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      container.querySelectorAll("[data-slot='fork-source-marker']")
    ).toHaveLength(1)
  })

  it("renders a non-clickable marker when the source task is unavailable", () => {
    render(
      <MemoryRouter>
        <ConversationThread
          conversation={{
            ...completedConversation,
            fork_source: {
              available: false,
              boundary_sequence_no: 2,
            },
          }}
          onDownload={vi.fn()}
        />
      </MemoryRouter>
    )

    const unavailableMarker = screen.getByRole("note", {
      name: "源任务不可用",
    })
    expect(unavailableMarker).toHaveTextContent("源任务不可用")
    expect(unavailableMarker).toHaveClass(
      "before:bg-foreground/10",
      "after:bg-foreground/10"
    )
    expect(
      screen.queryByRole("link", { name: /打开源任务/u })
    ).not.toBeInTheDocument()
  })

  it("renders the localized welcome state for a new task", async () => {
    const interaction = userEvent.setup()
    const onStarterQuestionSelect = vi.fn()
    const { container } = render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          id: "new",
          messages: [],
          turns: [],
          running_turn: null,
          activities: [],
        }}
        onDownload={vi.fn()}
        showNewTaskWelcome
        onStarterQuestionSelect={onStarterQuestionSelect}
      />
    )

    expect(
      screen.getByRole("heading", {
        name: "我们一起在 LinkSense 中做些什么？",
      })
    ).toBeVisible()
    expect(screen.queryByText("还没有任务。可以直接从输入框开始。")).toBeNull()
    expect(container.querySelector(".conversation-welcome-icon")).not.toBeNull()
    const starterQuestions = screen.getByRole("group", {
      name: "常见任务建议",
    })
    expect(within(starterQuestions).getAllByRole("button")).toHaveLength(4)
    const starterQuestionIcons = Array.from(
      starterQuestions.querySelectorAll<HTMLElement>(
        ".conversation-starter-question-icon"
      )
    )
    expect(starterQuestionIcons).toHaveLength(4)
    expect(starterQuestionIcons.map((icon) => icon.dataset.tone)).toEqual([
      "file",
      "knowledge",
      "data",
      "deliverable",
    ])
    expect(
      starterQuestionIcons.every(
        (icon) => icon.getAttribute("aria-hidden") === "true"
      )
    ).toBe(true)
    expect(
      within(starterQuestions).getByRole("button", {
        name: /分析一份文件/u,
      })
    ).toBeVisible()
    expect(
      within(starterQuestions).getByRole("button", {
        name: /查询内部知识/u,
      })
    ).toBeVisible()
    expect(
      within(starterQuestions).getByRole("button", {
        name: /分析表格数据/u,
      })
    ).toBeVisible()
    expect(
      within(starterQuestions).getByRole("button", {
        name: /制作工作成果/u,
      })
    ).toBeVisible()

    await interaction.click(
      within(starterQuestions).getByRole("button", {
        name: /分析一份文件/u,
      })
    )

    expect(onStarterQuestionSelect).toHaveBeenCalledWith(
      "请分析我上传的文件，提炼核心结论、关键风险和待办事项，并按重要程度整理。"
    )

    await i18n.changeLanguage("en-US")

    expect(
      await screen.findByRole("heading", {
        name: "What should we do together in LinkSense?",
      })
    ).toBeVisible()
    expect(
      await screen.findByRole("group", { name: "Common task suggestions" })
    ).toBeVisible()
    expect(
      screen.getByRole("button", { name: /Analyze a file/u })
    ).toBeVisible()
    expect(
      screen.getByRole("button", { name: /Create a work deliverable/u })
    ).toBeVisible()
  })

  it.each(["technical", "end_user"] as const)(
    "preserves a submitted form result in %s presentation",
    async (presentation) => {
      const interaction = userEvent.setup()
      render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            messages: [
              completedConversation.messages![0]!,
              {
                id: "guidance-before-confirmation",
                role: "user",
                turn_id: "turn-1",
                usage_type: "steer_current_turn",
                content: "Use the quarterly report.",
                created_at: "2026-07-11T08:00:30.000Z",
              },
              {
                id: "guidance-after-confirmation",
                role: "user",
                turn_id: "turn-1",
                usage_type: "steer_current_turn",
                content: "Wait before publishing.",
                created_at: "2026-07-11T08:03:00.000Z",
              },
              completedConversation.messages![1]!,
            ],
            user_input_requests: [
              {
                id: "30000000-0000-4000-8000-000000000007",
                conversation_id: completedConversation.id,
                turn_id: "turn-1",
                item_id: "linksense-form-18",
                kind: "form",
                server_name: "linksense_core",
                message: "请确认发布信息。",
                requested_schema: {
                  type: "object",
                  properties: {
                    title: { type: "string", title: "标题" },
                  },
                  required: ["title"],
                },
                ui_hints: {},
                response_semantics: { kind: "input" },
                waiting_policy: null,
                response_source: null,
                response_content: { title: "季度复盘" },
                status: "answered",
                auto_resolve_at: "2026-07-11T08:10:00.000Z",
                resolved_at: "2026-07-11T08:02:00.000Z",
                resolved_action: "accept",
                created_at: "2026-07-11T08:01:00.000Z",
                updated_at: "2026-07-11T08:02:00.000Z",
              },
            ],
          }}
          activityPresentation={presentation}
          onDownload={vi.fn()}
        />
      )

      const summary = screen.getByTestId("turn-summary-turn-1")
      const finalReply = screen.getByRole("article", { name: "助手回复" })
      if (presentation === "technical")
        expect(
          screen.queryByTestId("conversation-user-input-request")
        ).toBeNull()
      expect(within(finalReply).getByText("处理完成")).toBeVisible()

      for (let cycle = 0; cycle < 2; cycle++) {
        if (presentation === "technical") {
          await interaction.click(
            within(summary).getByRole("button", { name: "展开中间过程" })
          )
        }
        const formSummary = within(summary).getByRole("button", {
          name: "请确认发布信息。",
        })
        expect(
          within(summary)
            .getByText("Use the quarterly report.")
            .compareDocumentPosition(formSummary) &
            Node.DOCUMENT_POSITION_FOLLOWING
        ).toBeTruthy()
        expect(
          formSummary.compareDocumentPosition(
            within(summary).getByText("Wait before publishing.")
          ) & Node.DOCUMENT_POSITION_FOLLOWING
        ).toBeTruthy()
        expect(formSummary).toHaveAttribute("aria-expanded", "false")
        expect(within(summary).queryByRole("textbox")).toBeNull()
        await interaction.click(formSummary)
        const card = within(summary).getByTestId(
          "conversation-user-input-request"
        )
        expect(card).toBeVisible()
        expect(card).toHaveAttribute("data-request-status", "submitted")
        expect(within(card).getByText("已提交")).toBeVisible()
        expect(within(card).getByRole("textbox", { name: /标题/ })).toHaveValue(
          "季度复盘"
        )
        expect(
          within(card).getByRole("textbox", { name: /标题/ })
        ).toBeDisabled()
        expect(
          screen.getAllByTestId("conversation-user-input-request")
        ).toHaveLength(1)

        if (presentation === "technical") {
          await interaction.click(
            within(summary).getByRole("button", { name: "收起中间过程" })
          )
          expect(
            screen.queryByTestId("conversation-user-input-request")
          ).toBeNull()
        } else {
          await interaction.click(formSummary)
        }
        expect(within(finalReply).getByText("处理完成")).toBeVisible()
      }
    }
  )

  it("keeps streamed assistant markdown stable while work is still running", () => {
    const { container } = render(
      <AssistantMarkdown
        streaming
        content={
          "# 已开始处理\n\n这是流式回复正文。\n\n- 第一项\n- 第二项\n\n> 正在整理结果"
        }
      />
    )

    expect(
      screen.getByRole("heading", { name: "已开始处理" }).closest(".shimmer")
    ).toBeNull()
    expect(
      screen.getByText("这是流式回复正文。").closest(".shimmer")
    ).toBeNull()
    expect(screen.getByText("第一项").closest(".shimmer")).toBeNull()
    expect(screen.getByText("正在整理结果").closest(".shimmer")).toBeNull()
    expect(container.querySelector(".assistant-markdown.shimmer")).toBeNull()
    expect(container.querySelector(".assistant-markdown .shimmer")).toBeNull()
  })

  it("requests site icons as soon as streamed assistant links are rendered", async () => {
    vi.mocked(downloadApiFile).mockResolvedValue(
      new Blob(["favicon"], { type: "image/png" })
    )

    render(
      <AssistantMarkdown
        streaming
        content={
          "打开 [Microsoft Security Info](https://mysignins.microsoft.com/security-info) 修改密码。"
        }
      />
    )

    expect(
      screen.getByRole("link", { name: "Microsoft Security Info" })
    ).toBeVisible()
    await waitFor(() => {
      expect(downloadApiFile).toHaveBeenCalledWith("/site-icons", {
        origin: "https://mysignins.microsoft.com",
      })
    })
  })

  it.each(["one call", "three calls"] as const)(
    "keeps all three completed images below a reply without file references after %s and reopening",
    async (mode) => {
      const files = ["草地上的金毛", "木地板上的柯基", "湖边奔跑的边牧"].map(
        (name, index) => ({
          id: `30000000-0000-4000-8000-00000000005${index}`,
          name: `${name}.png`,
          kind: "artifact" as const,
          turn_id: "turn-1",
          mime_type: "image/png",
          checksum_sha256: String(index + 1).repeat(64),
          size: 2048,
          download_available: true,
        })
      )
      const processPreview = {
        ...files[0]!,
        id: "30000000-0000-4000-8000-000000000059",
        name: "process-preview.png",
        checksum_sha256: "f".repeat(64),
      }
      const content =
        "3 张狗狗照片已经生成：\n\n- 金色阳光下草地上的金毛\n- 木地板上的柯基特写\n- 湖边奔跑的边牧\n\n这三张照片都是写实风格，可以在上方查看，也可以下载原图。"
      const batches =
        mode === "one call" ? [files] : files.map((file) => [file])
      const conversation: Conversation = {
        ...completedConversation,
        artifacts: [processPreview, ...files],
        messages: [
          completedConversation.messages![0]!,
          {
            ...completedConversation.messages![1]!,
            phase: "final_answer",
            content,
          },
        ],
        events: [
          ...batches.map((batch, index) =>
            nativeItemLifecycleEvent({
              id: `dog-generation-${index}`,
              sequence: index + 2,
              method: "item/completed",
              item: {
                id: `dog-generation-${index}`,
                type: "mcpToolCall",
                server: "linksense_core",
                tool: "generate_image",
                status: "completed",
                generatedImageFileIds: batch.map((file) => file.id),
              },
            })
          ),
          nativeItemLifecycleEvent({
            id: "process-image-view",
            sequence: 5,
            method: "item/completed",
            item: {
              id: "process-image-view",
              type: "imageView",
              path: "$WORKSPACE/process-preview.png",
              fileId: processPreview.id,
            },
          }),
        ],
      }
      const loadArtifactPreview = vi.fn(async (file: ConversationFile) => ({
        url: `https://files.example.test/${file.id}.png`,
        expiresAt: "2099-01-01T00:00:00.000Z",
      }))
      const onDownload = vi.fn()
      const view = render(
        <ConversationThread
          conversation={conversation}
          loadArtifactPreview={loadArtifactPreview}
          onDownload={onDownload}
        />
      )
      expect(screen.getAllByRole("tab")).toHaveLength(3)
      const firstImage = await screen.findByRole("img", {
        name: files[0]!.name,
      })
      const gallery = firstImage.closest<HTMLDivElement>(
        '[data-slot="generated-image-call"]'
      )
      if (!gallery) throw new Error("Missing image gallery")
      const assistantMessage = screen.getByRole("article", {
        name: "助手回复",
      })
      const actions = within(assistantMessage).getByLabelText("消息操作")
      expect(assistantMessage).toContainElement(gallery)
      expect(
        gallery.compareDocumentPosition(actions) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(
        screen
          .getByText(/这三张照片都是写实风格/u)
          .compareDocumentPosition(gallery) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(
        screen.queryByRole("tab", { name: `选择图片 ${processPreview.name}` })
      ).toBeNull()
      for (const file of files) {
        fireEvent.click(
          screen.getByRole("tab", { name: `选择图片 ${file.name}` })
        )
        expect(
          await screen.findByRole("img", { name: file.name })
        ).toBeVisible()
        fireEvent.click(
          screen.getByRole("button", { name: `下载 ${file.name}` })
        )
        expect(onDownload).toHaveBeenLastCalledWith(file)
      }
      view.rerender(
        <ConversationThread
          conversation={structuredClone(conversation)}
          loadArtifactPreview={loadArtifactPreview}
          onDownload={onDownload}
        />
      )
      expect(screen.getAllByRole("tab")).toHaveLength(3)
      expect(screen.getByRole("img", { name: files[2]!.name })).toBeVisible()
      expect(loadArtifactPreview).toHaveBeenCalledTimes(3)
      expect(assistantMessage).toContainElement(gallery)
      expect(
        gallery.compareDocumentPosition(actions) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
    }
  )

  it.each([
    ["empty", "[下载文件]()"],
    ["workspace-relative", "[下载文件](artifacts/result.zip)"],
    ["loopback", "[下载文件](http://127.0.0.1:5210/result.zip)"],
  ])(
    "renders %s assistant download destinations as plain text",
    (_, content) => {
      render(<AssistantMarkdown content={content} />)

      expect(screen.getByText("下载文件")).toBeVisible()
      expect(screen.queryByRole("link", { name: "下载文件" })).toBeNull()
    }
  )

  it.each([false, true])(
    "renders currency in expense tables and recommendations as text when streaming=%s",
    (streaming) => {
      const { container } = render(
        <AssistantMarkdown
          streaming={streaming}
          content={[
            "| Amount (USD) | Assessment |",
            "| --- | --- |",
            "| 268 | **Policy Exception.** Exceeds the $200 nightly room limit by **$68**. |",
            "| 48 | **Compliant.** The submitted daily meal total is $48, within the $60 combined daily limit. |",
            "",
            "**Hold the room claim pending resolution; the other $111** has no identified policy exception. The **$68 excess is not automatically non-reimbursable**, because Acme permits approved exceptions.",
          ].join("\n")}
        />
      )

      expect(container.querySelector(".katex")).toBeNull()
      expect(
        screen.getByRole("cell", {
          name: "Policy Exception. Exceeds the $200 nightly room limit by $68.",
        })
      ).toBeVisible()
      expect(
        screen.getByRole("cell", {
          name: "Compliant. The submitted daily meal total is $48, within the $60 combined daily limit.",
        })
      ).toBeVisible()
      expect(
        [...container.querySelectorAll("strong")].map(
          (element) => element.textContent
        )
      ).toEqual([
        "Policy Exception.",
        "$68",
        "Compliant.",
        "Hold the room claim pending resolution; the other $111",
        "$68 excess is not automatically non-reimbursable",
      ])
      expect(
        container.querySelector(".assistant-markdown")
      ).not.toHaveTextContent("**")
    }
  )

  it.each([false, true])(
    "keeps currency, explicit formulas, code examples, and citation anchors distinct when streaming=%s",
    (streaming) => {
      const citedText = "😀 金额 $48，限额 $60；公式 \\(v = s / t\\)。"
      const { container } = render(
        <AssistantMarkdown
          streaming={streaming}
          content={[
            `${citedText} 后续说明。`,
            "",
            "**公式 $$x + y = z$$**，费用 $200。",
            "",
            "$$",
            "E = mc^2",
            "$$",
            "",
            "`$48, within the $60` 和 `\\(v = s / t\\)`",
            "",
            "```tex",
            "$$x + y = z$$",
            "```",
          ].join("\n")}
          citations={[
            {
              citation_id: "10000000-0000-4000-8000-000000000031",
              citation_no: 1,
              summary: {
                knowledge_base_name: "政策知识库",
                document_name: "费用政策.pdf",
                title_path: ["费用政策"],
                page_numbers: [1],
              },
              anchors: [
                { occurrence_no: 1, after_offset_utf16: citedText.length },
              ],
            },
          ]}
        />,
        { wrapper: MemoryRouter }
      )

      expect(
        [...container.querySelectorAll(".katex annotation")].map(
          (element) => element.textContent
        )
      ).toEqual(["v = s / t", "x + y = z", "E = mc^2"])
      expect(container.querySelectorAll(".katex-display")).toHaveLength(1)
      expect(container.querySelector("strong .katex")).not.toBeNull()
      const citation = screen.getByRole("link", { name: "打开知识库引用 1" })
      expect(citation.closest("p")).toHaveTextContent("金额 $48，限额 $60")
      expect(citation.closest("p")).toHaveTextContent("。1 后续说明。")
      expect(
        screen.getByText("$48, within the $60", { selector: "code" })
      ).toBeVisible()
      expect(
        screen.getByText("\\(v = s / t\\)", { selector: "code" })
      ).toBeVisible()
      expect(
        screen.getByText("$$x + y = z$$", { selector: "code" })
      ).toBeVisible()
    }
  )

  it.each([false, true])(
    "renders inline and block TeX formulas with KaTeX when streaming=%s",
    (streaming) => {
      const { container } = render(
        <AssistantMarkdown
          streaming={streaming}
          content={[
            "行内公式：\\(v = s / t\\)。",
            "",
            "\\[",
            "\\mathrm{tokens}/s \\approx \\frac{\\text{有效显存带宽}}{\\text{模型权重大小}+\\text{每步读取的 KV Cache}}",
            "\\]",
          ].join("\n")}
        />
      )

      expect(container.querySelectorAll(".katex")).toHaveLength(2)
      expect(container.querySelector(".katex-display")).not.toBeNull()
      expect(
        container.querySelector(".katex-display .katex-html")
      ).not.toBeNull()
      expect(screen.getByText("行内公式：", { exact: false })).toBeVisible()
    }
  )

  it.each([false, true])(
    "repairs spaced strong-emphasis closers without rewriting code examples when streaming=%s",
    (streaming) => {
      render(
        <AssistantMarkdown
          streaming={streaming}
          content={[
            "# TEC_306 技术使用政策",
            "",
            "**版本： **2.0",
            "",
            "- **创建人： **Jon Hansen",
            "",
            "`**行内示例： **value`",
            "",
            "```md",
            "**代码块： **value",
            "```",
          ].join("\n")}
        />
      )

      const versionLabel = screen.getByText("版本：", { selector: "strong" })
      const creatorLabel = screen.getByText("创建人：", { selector: "strong" })
      expect(versionLabel.closest("p")).toHaveTextContent("版本： 2.0")
      expect(creatorLabel.closest("li")).toHaveTextContent(
        "创建人： Jon Hansen"
      )
      expect(screen.getByText("**行内示例： **value")).toBeVisible()
      expect(screen.getByText("**代码块： **value")).toBeVisible()
    }
  )

  it.each([false, true])(
    "renders assistant emphasis whose opening markers contain leading whitespace when streaming=%s",
    (streaming) => {
      const { container } = render(
        <AssistantMarkdown
          streaming={streaming}
          content={[
            "- 9月1日：公司宣布** Neo He 提前转正**，表扬其项目表现。",
            "- 8月31日：任命** Jegan Chen、Rhoda Chen、Liz Xukur**分别兼任产品线负责人。",
            "- 8月28日：通知** 9月1日 16:00–18:00**举行 OKR 回顾会议。",
            "- 8月27日：欢迎新同事** Mayme Diao**加入 Infocare。",
            "- 8月16日：Rhoda 获奖励** 300元京东购物卡**。",
            "- 8月10日：Kate Chen 获** 200元沃尔玛购物卡**奖励。",
          ].join("\n")}
        />
      )

      expect(
        [...container.querySelectorAll("strong")].map(
          (element) => element.textContent
        )
      ).toEqual([
        "Neo He 提前转正",
        "Jegan Chen、Rhoda Chen、Liz Xukur",
        "9月1日 16:00–18:00",
        "Mayme Diao",
        "300元京东购物卡",
        "200元沃尔玛购物卡",
      ])
      expect(
        container.querySelector(".assistant-markdown")
      ).not.toHaveTextContent("**")
    }
  )

  it.each([false, true])(
    "renders assistant emphasis containing Unicode horizontal whitespace when streaming=%s",
    (streaming) => {
      const { container } = render(
        <AssistantMarkdown
          streaming={streaming}
          content={
            "这是当前会话选中的知识库，共包含**\u00a010 个文档**，内容比较杂。"
          }
        />
      )

      expect(
        screen.getByText("10 个文档", { selector: "strong" })
      ).toBeVisible()
      expect(
        container.querySelector(".assistant-markdown")
      ).not.toHaveTextContent("**")
    }
  )

  it.each([false, true])(
    "renders strong emphasis next to Chinese text when streaming=%s",
    (streaming) => {
      const emphasized = "安装、迁移、新增或变更（IMAC）"
      const { container } = render(
        <AssistantMarkdown
          streaming={streaming}
          content={`本政策为教职工申请**${emphasized}**技术设备提供指引。`}
        />
      )

      expect(screen.getByText(emphasized, { selector: "strong" })).toBeVisible()
      expect(
        container.querySelector(".assistant-markdown")
      ).not.toHaveTextContent(`**${emphasized}**`)
    }
  )

  it("renders a completed html-preview fence as an interactive message card", async () => {
    const html = [
      "<!doctype html>",
      '<html><head><script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4"></script></head>',
      '<body><button class="rounded-xl bg-blue-600 px-4 py-2 text-white" onclick="this.textContent = \'Done\'">Continue</button></body></html>',
    ].join("\n")
    render(
      <AssistantMarkdown content={`\`\`\`html-preview\n${html}\n\`\`\``} />
    )

    const previewCard = screen.getByRole("region", {
      name: "交互式 HTML 预览",
    })
    const previewSurface = previewCard.querySelector(
      "[data-assistant-html-preview-surface='true']"
    )
    expect(previewCard).toBeVisible()
    expect(previewCard).toHaveClass("w-full", "max-w-full", "bg-transparent")
    expect(previewSurface).toHaveClass("ring-muted-foreground/15")
    expect(previewCard).not.toHaveClass("resize-y", "sm:resize")
    expect(previewCard).not.toHaveClass("shadow-xs")
    expect(screen.queryByRole("tablist")).toBeNull()
    expect(screen.queryByText("HTML")).toBeNull()
    expect(screen.queryByRole("tab", { name: "代码" })).toBeNull()
    const frame = screen.getByTitle(
      "AI 生成的交互式 HTML 页面"
    ) as HTMLIFrameElement
    expect(frame).toHaveAttribute(
      "sandbox",
      expect.stringContaining("allow-scripts")
    )
    expect(frame).not.toHaveAttribute(
      "sandbox",
      expect.stringContaining("allow-same-origin")
    )
    expect(frame).not.toHaveAttribute("referrerpolicy")
    expect(frame).toHaveAttribute("scrolling", "auto")
    expect(frame).toHaveClass("w-full")
    expect(frame).toHaveAttribute(
      "src",
      expect.stringContaining("/assistant-html-preview-shell.html")
    )
    expect(frame.srcdoc).toBe("")
    expect(
      screen.getByRole("status", { name: "正在加载交互式预览…" })
    ).toBeVisible()
    const loadingSurface = previewCard.querySelector(
      ".assistant-html-preview-loading-surface"
    )
    expect(loadingSurface).toBeVisible()
    expect(loadingSurface).toHaveClass(
      "absolute",
      "inset-0",
      "h-full",
      "w-full"
    )
    expect(loadingSurface).not.toHaveClass("relative")
    expect(screen.queryByText("正在生成中，可能需要一些时间")).toBeNull()
    expect(previewCard.querySelector('[data-slot="skeleton"]')).toBeNull()

    const previewId = frame.dataset.assistantHtmlPreviewId
    expect(previewId).toBeTruthy()
    const postMessage = vi.spyOn(frame.contentWindow!, "postMessage")
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          data: {
            type: assistantHtmlPreviewShellReadyMessageType,
            previewId,
          },
        })
      )
    })
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: assistantHtmlPreviewShellInitializeMessageType,
        previewId,
        html: expect.stringContaining("rounded-xl bg-blue-600 px-4 py-2"),
      }),
      "*"
    )
    expect(postMessage.mock.calls[0]?.[0].html).toContain("cdn.jsdelivr.net")

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          data: {
            type: "linksense:assistant-html-preview:resize",
            previewId,
            height: 1_280,
          },
        })
      )
    })
    expect(frame).not.toHaveAttribute("height")
    expect(frame).toHaveClass("h-full")
    expect(previewSurface).toHaveClass(
      "h-[min(560px,var(--assistant-html-preview-height,70dvh))]"
    )

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          data: {
            type: assistantHtmlPreviewReadyMessageType,
            previewId,
            resourceState: "complete",
          },
        })
      )
    })
    await waitFor(() => expect(frame).not.toHaveClass("invisible"))
    expect(
      screen.queryByRole("status", { name: "正在加载交互式预览…" })
    ).toBeNull()
    expect(
      previewCard.querySelector(".assistant-html-preview-loading-surface")
    ).toBeNull()
    expect(previewSurface).not.toHaveClass("ring-1", "ring-muted-foreground/15")
    expect(screen.queryByText("正在生成中，可能需要一些时间")).toBeNull()
  })

  it("forwards preview wheel movement to the conversation at an iframe boundary", () => {
    const html = "<!doctype html><html><body>Preview</body></html>"
    const { container } = render(
      <div className="conversation-scroll">
        <AssistantMarkdown content={`\`\`\`html-preview\n${html}\n\`\`\``} />
      </div>
    )
    const scroller = container.querySelector<HTMLElement>(
      ".conversation-scroll"
    )!
    const frame = screen.getByTitle(
      "AI 生成的交互式 HTML 页面"
    ) as HTMLIFrameElement
    scroller.scrollTop = 600

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          data: {
            type: assistantHtmlPreviewWheelMessageType,
            previewId: frame.dataset.assistantHtmlPreviewId,
            deltaX: 0,
            deltaY: -160,
          },
        })
      )
    })

    expect(scroller.scrollTop).toBe(440)
  })

  it("expands the assistant message container for an html-preview card", () => {
    const conversation: Conversation = {
      ...completedConversation,
      messages: (completedConversation.messages ?? []).map((message) =>
        message.role === "assistant"
          ? {
              ...message,
              content:
                "```html-preview\n<!doctype html><html><body>Preview</body></html>\n```",
            }
          : message
      ),
    }

    render(
      <ConversationThread conversation={conversation} onDownload={vi.fn()} />
    )

    const previewCard = screen.getByRole("region", {
      name: "交互式 HTML 预览",
    })
    expect(previewCard.closest(".message-content")).toHaveClass("w-full")
  })

  it("keeps ordinary HTML as code instead of executing it", () => {
    const { container } = render(
      <AssistantMarkdown
        streaming
        content={'```html\n<button onclick="alert(1)">Continue</button>\n```'}
      />
    )

    expect(container.querySelector("iframe")).toBeNull()
    expect(screen.getByText(/Continue/, { selector: "code" })).toBeVisible()
    expect(screen.getByRole("button", { name: "复制代码" })).toBeVisible()
  })

  it("renders standalone HTML source as a previewable code block", async () => {
    const interaction = userEvent.setup()
    const html = [
      '<form id="class-picker">',
      '  <label for="class-select">选择班级</label>',
      '  <select id="class-select">',
      '    <option value="11469269">Block B</option>',
      "  </select>",
      "</form>",
    ].join("\n")
    const { container } = render(<AssistantMarkdown content={html} />)

    expect(container.querySelector("iframe")).toBeNull()
    expect(
      screen.getByText(/class-picker/u, { selector: "code" })
    ).toBeVisible()
    expect(container.querySelectorAll("pre")).toHaveLength(1)
    expect(screen.getByRole("button", { name: "复制代码" })).toBeVisible()
    expect(
      screen.getAllByRole("button", { name: "预览 HTML 代码" })
    ).toHaveLength(1)

    await interaction.click(
      screen.getByRole("button", { name: "预览 HTML 代码" })
    )

    expect(
      screen.getByRole("region", { name: "交互式 HTML 预览" })
    ).toBeVisible()
    expect(container.querySelector("iframe")).not.toBeNull()
  })

  it("renders raw HTML blocks that follow assistant text", () => {
    const html = [
      '<div id="notice">',
      "  <p>冲突：已有 2 个同标题任务</p>",
      "</div>",
      "",
      '<form id="class-picker">',
      '  <button id="opt1" type="button">选择一</button>',
      '  <button id="opt2" type="button">选择二</button>',
      "</form>",
    ].join("\n")
    const { container } = render(
      <AssistantMarkdown content={`原样返回：\n\n${html}`} />
    )

    expect(screen.getByText("原样返回：")).toBeVisible()
    expect(container.querySelectorAll("pre")).toHaveLength(1)
    expect(
      screen.getByText(/class-picker/u, { selector: "code" })
    ).toBeVisible()
    expect(screen.getByText(/opt2/u, { selector: "code" })).toBeVisible()
    expect(
      screen.getAllByRole("button", { name: "预览 HTML 代码" })
    ).toHaveLength(1)
  })

  it("toggles completed HTML code blocks between code and preview", async () => {
    const interaction = userEvent.setup()
    const html = [
      "<!doctype html>",
      '<html lang="zh-CN">',
      "<body><button>Continue</button></body>",
      "</html>",
    ].join("\n")
    const { container } = render(
      <AssistantMarkdown content={`\`\`\`html\n${html}\n\`\`\``} />
    )

    expect(container.querySelector("iframe")).toBeNull()
    expect(screen.getByText(/Continue/u, { selector: "code" })).toBeVisible()

    const previewButton = screen.getByRole("button", {
      name: "预览 HTML 代码",
    })
    expect(previewButton).toHaveClass("markdown-preview-button")
    expect(screen.getByRole("button", { name: "复制代码" })).toBeVisible()

    await interaction.click(previewButton)

    expect(
      screen.getByRole("region", { name: "交互式 HTML 预览" })
    ).toBeVisible()
    expect(container.querySelector("iframe")).not.toBeNull()
    expect(screen.queryByText(/Continue/u, { selector: "code" })).toBeNull()

    const codeButton = screen.getByRole("button", {
      name: "查看 HTML 代码",
    })
    expect(codeButton).toHaveClass("markdown-html-code-toggle-button")

    await interaction.click(codeButton)

    expect(container.querySelector("iframe")).toBeNull()
    expect(screen.getByText(/Continue/u, { selector: "code" })).toBeVisible()
    expect(screen.getByRole("button", { name: "复制代码" })).toBeVisible()
  })

  it("hides a streaming html-preview and mounts it once after completion", () => {
    const partialContent =
      '```html-preview\n<button onclick="alert(1)">Continue</button>'
    const completeContent = `${partialContent}\n\`\`\``
    const { container, rerender } = render(
      <AssistantMarkdown streaming content={partialContent} />
    )

    expect(container.querySelector("iframe")).toBeNull()
    expect(screen.queryByText(/Continue/, { selector: "code" })).toBeNull()
    expect(
      screen.getByRole("status", {
        name: "正在生成交互组件…",
      })
    ).toBeVisible()
    expect(screen.queryByText("正在生产交互组件......")).toBeNull()
    expect(screen.queryByText("HTML")).toBeNull()
    expect(
      container.querySelector(".assistant-html-preview-loading-surface")
    ).toBeVisible()
    expect(
      container.querySelector(".assistant-html-preview-loading-canvas")
    ).toBeVisible()
    expect(
      container.querySelector(".assistant-html-preview-loading-glow")
    ).toBeVisible()
    expect(screen.queryByText("正在生成中，可能需要一些时间")).toBeNull()
    expect(
      container.querySelector(".assistant-html-preview-loading-meta")
    ).toBeNull()
    expect(container.querySelector('[data-slot="skeleton"]')).toBeNull()

    const bounds = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 384, 256))
    fireEvent.click(screen.getByRole("status", { name: "正在生成交互组件…" }))
    bounds.mockRestore()
    const game = screen.getByRole("application", { name: "贪吃蛇" })
    expect(game).toBeVisible()

    rerender(<AssistantMarkdown streaming content={completeContent} />)

    expect(container.querySelector("iframe")).toBeNull()
    expect(screen.queryByText(/Continue/, { selector: "code" })).toBeNull()
    expect(
      screen.getByRole("status", {
        name: "正在生成交互组件…",
      })
    ).toBeVisible()
    expect(screen.getByRole("application", { name: "贪吃蛇" })).toBe(game)

    rerender(<AssistantMarkdown content={completeContent} />)

    expect(container.querySelectorAll("iframe")).toHaveLength(1)
    expect(game).not.toBeInTheDocument()
    expect(
      screen.queryByRole("status", {
        name: "正在生成交互组件…",
      })
    ).toBeNull()
  })

  it("renders every structured knowledge citation at its UTF-16 anchor", async () => {
    const interaction = userEvent.setup()
    const content = "😀第一句。第二句。"
    const summary = {
      knowledge_base_name: "售后知识库",
      document_name: "售后政策.pdf",
      title_path: ["售后政策"],
      page_numbers: [2],
    }
    knowledgeBaseApiMocks.getKnowledgeCitationPreview.mockResolvedValue({
      status: "available",
      citation_id: "10000000-0000-4000-8000-000000000012",
      citation_no: 2,
      summary: { ...summary, document_name: "补充政策.pdf" },
      parent_excerpt:
        "# 设备遗失赔偿规则\n\n第二次设备遗失需要承担 **50%** 的更换费用，第三次及以后需要承担全部费用。",
      original: { supported: false, renderer: null },
    })
    const conversation: Conversation = {
      ...completedConversation,
      messages: [
        completedConversation.messages![0]!,
        {
          ...completedConversation.messages![1]!,
          content,
          knowledge_citations: [
            {
              citation_id: "10000000-0000-4000-8000-000000000011",
              citation_no: 1,
              summary,
              anchors: [
                { occurrence_no: 1, after_offset_utf16: 6 },
                { occurrence_no: 3, after_offset_utf16: 10 },
              ],
            },
            {
              citation_id: "10000000-0000-4000-8000-000000000012",
              citation_no: 2,
              summary: { ...summary, document_name: "补充政策.pdf" },
              anchors: [{ occurrence_no: 2, after_offset_utf16: 10 }],
            },
          ],
        },
      ],
    }

    render(
      <MemoryRouter>
        <ConversationThread conversation={conversation} onDownload={vi.fn()} />
      </MemoryRouter>
    )

    const assistant = screen.getByRole("article", { name: "助手回复" })
    expect(assistant.querySelector(".assistant-markdown p")).toHaveTextContent(
      "😀第一句。1第二句。12"
    )
    expect(
      screen.getAllByRole("link", { name: "打开知识库引用 1" })
    ).toHaveLength(2)
    const secondCitation = screen.getByRole("link", {
      name: "打开知识库引用 2",
    })
    expect(secondCitation).toHaveClass("knowledge-citation-link")
    expect(secondCitation).toHaveAttribute(
      "href",
      "/knowledge-citations/10000000-0000-4000-8000-000000000012"
    )
    expect(secondCitation.getAttribute("href")).not.toContain(
      "document_version_id"
    )
    expect(secondCitation.getAttribute("href")).not.toContain("parent_id")
    expect(secondCitation.getAttribute("href")).not.toContain("citation_start")

    await interaction.hover(secondCitation)
    const citationHeading = await screen.findByRole("heading", {
      name: "设备遗失赔偿规则",
    })
    expect(citationHeading).toBeVisible()
    expect(screen.queryByText("# 设备遗失赔偿规则")).not.toBeInTheDocument()
    const citationExcerpt = screen.getByText("第二次设备遗失需要承担", {
      exact: false,
    })
    expect(citationExcerpt).toBeVisible()
    const hoverCard = citationExcerpt.closest(".knowledge-citation-hover-card")
    if (!(hoverCard instanceof HTMLElement)) {
      throw new Error("Missing knowledge citation hover card")
    }
    expect(hoverCard).toHaveClass("knowledge-citation-hover-card")
    const hoverCardAction = within(hoverCard).getByRole("link", {
      name: "打开知识库引用 2",
    })
    expect(hoverCardAction).toHaveClass("knowledge-citation-hover-card-action")
    expect(hoverCardAction).toHaveAttribute(
      "href",
      "/knowledge-citations/10000000-0000-4000-8000-000000000012"
    )
    const hoverCardArrow = hoverCardAction.querySelector(
      ".knowledge-citation-hover-card-arrow"
    )
    expect(hoverCardArrow).toBeInstanceOf(SVGElement)
    expect(hoverCardArrow).toHaveAttribute("aria-hidden", "true")
    expect(within(hoverCard).getByText("补充政策.pdf")).toBeVisible()
    expect(within(hoverCard).getByText("引用 [2] · 售后知识库")).toBeVisible()
    expect(
      within(hoverCard).getByText("来源位置：售后政策 · 第 2 页")
    ).toBeVisible()
    expect(
      knowledgeBaseApiMocks.getKnowledgeCitationPreview
    ).toHaveBeenCalledWith(
      "10000000-0000-4000-8000-000000000012",
      expect.any(AbortSignal)
    )
  })

  it("keeps a knowledge citation attached when its anchor lands after paragraph whitespace", () => {
    const firstParagraph =
      "你需要立即做这几件事：马上报告你的主管和 IT 部门；填写学校的失窃/遗失表；如果是在校外被偷，还要报警并提交正式警方报告。"
    const secondParagraph =
      "另外，如果不是“被偷”而是“遗失”，政策写的是按 100% 更换成本收费。"
    const content = `${firstParagraph}\n\n${secondParagraph}`
    const summary = {
      knowledge_base_name: "政策知识库",
      document_name: "设备政策.pdf",
      title_path: ["设备政策"],
      page_numbers: [4],
    }

    render(
      <MemoryRouter>
        <ConversationThread
          conversation={{
            ...completedConversation,
            messages: [
              completedConversation.messages![0]!,
              {
                ...completedConversation.messages![1]!,
                content,
                knowledge_citations: [
                  {
                    citation_id: "10000000-0000-4000-8000-000000000014",
                    citation_no: 4,
                    summary,
                    anchors: [
                      {
                        occurrence_no: 4,
                        after_offset_utf16:
                          firstParagraph.length + "\n\n".length,
                      },
                    ],
                  },
                ],
              },
            ],
          }}
          onDownload={vi.fn()}
        />
      </MemoryRouter>
    )

    const assistant = screen.getByRole("article", { name: "助手回复" })
    const paragraphs = Array.from(
      assistant.querySelectorAll(".assistant-markdown p")
    )
    expect(paragraphs[0]).toHaveTextContent(`${firstParagraph}4`)
    expect(paragraphs[1]).toHaveTextContent(secondParagraph)
    expect(
      paragraphs.some((paragraph) => paragraph.textContent?.trim() === "4")
    ).toBe(false)
    expect(
      within(assistant).getByRole("link", { name: "打开知识库引用 4" })
    ).toBeVisible()
  })

  it("loads knowledge images only through citation-authorized asset routes", async () => {
    const firstCitationId = "10000000-0000-4000-8000-000000000011"
    const secondCitationId = "10000000-0000-4000-8000-000000000012"
    const assetId = "50000000-0000-4000-8000-000000000003"
    const download = vi.mocked(downloadApiFile)
    download
      .mockRejectedValueOnce(new Error("not_authorized_by_first_citation"))
      .mockResolvedValueOnce(new Blob(["image"], { type: "image/png" }))

    render(
      <MemoryRouter>
        <AssistantMarkdown
          content={`候选人信息\n\n![王颖证件照](kb-asset://${assetId})`}
          citations={[
            {
              citation_id: firstCitationId,
              citation_no: 1,
              summary: {
                knowledge_base_name: "人员简历",
                document_name: "王颖简历.pdf",
                title_path: ["个人资料"],
                page_numbers: [1],
              },
              anchors: [{ occurrence_no: 1, after_offset_utf16: 5 }],
            },
            {
              citation_id: secondCitationId,
              citation_no: 2,
              summary: {
                knowledge_base_name: "人员简历",
                document_name: "王颖简历.pdf",
                title_path: ["照片"],
                page_numbers: [1],
              },
              anchors: [{ occurrence_no: 2, after_offset_utf16: 5 }],
            },
          ]}
        />
      </MemoryRouter>
    )

    const placeholder = screen.getByRole("status", {
      name: "正在加载图片 王颖证件照",
    })
    expect(placeholder).toHaveClass(
      "assistant-inline-image-placeholder",
      "assistant-inline-image-thumbnail-placeholder"
    )
    expect(placeholder).toHaveTextContent("")
    expect(placeholder.querySelector(".animate-spin")).toBeInTheDocument()

    expect(
      await screen.findByRole("img", { name: "王颖证件照" })
    ).toHaveAttribute("src", "blob:sent-image")
    expect(download).toHaveBeenNthCalledWith(
      1,
      `/knowledge-citations/${firstCitationId}/assets/${assetId}`,
      undefined,
      expect.any(AbortSignal)
    )
    expect(download).toHaveBeenNthCalledWith(
      2,
      `/knowledge-citations/${secondCitationId}/assets/${assetId}`,
      undefined,
      expect.any(AbortSignal)
    )
  })

  it.each([false, true])(
    "uses only the conversation snapshot even with citations (missing=%s)",
    async (missing) => {
      const download = vi.mocked(downloadApiFile)
      if (missing) download.mockRejectedValue(new Error("snapshot missing"))
      else
        download.mockResolvedValue(new Blob(["image"], { type: "image/png" }))
      render(
        <AssistantKnowledgeImage
          assetReferenceId="asset"
          citationIds={["citation"]}
          conversationId="conversation"
          turnId="turn"
          alt="会话图片"
        />
      )
      if (missing) {
        expect(await screen.findByText("无法预览图片 会话图片")).toBeVisible()
      } else {
        expect(
          await screen.findByRole("img", { name: "会话图片" })
        ).toHaveAttribute("src", "blob:sent-image")
      }
      expect(download).toHaveBeenCalledTimes(1)
      expect(download).toHaveBeenCalledWith(
        "/conversations/conversation/turns/turn/knowledge-assets/asset",
        undefined,
        expect.any(AbortSignal)
      )
    }
  )

  it("loads a knowledge image through turn authorization while streaming and hands off without hiding it", async () => {
    const conversationId = "20000000-0000-4000-8000-000000000001"
    const turnId = "20000000-0000-4000-8000-000000000002"
    const citationId = "10000000-0000-4000-8000-000000000013"
    const assetId = "50000000-0000-4000-8000-000000000004"
    const content = `修改密码\n\n![查看账户](kb-asset://${assetId})`
    const download = vi.mocked(downloadApiFile)
    download.mockResolvedValueOnce(new Blob(["image"], { type: "image/png" }))
    const renderMarkdown = (
      streaming: boolean,
      citations?: NonNullable<
        Conversation["messages"]
      >[number]["knowledge_citations"]
    ) => (
      <MemoryRouter>
        <AssistantMarkdown
          content={content}
          streaming={streaming}
          citations={citations}
          knowledgeAssetScope={{ conversationId, turnId }}
        />
      </MemoryRouter>
    )
    const { rerender } = render(renderMarkdown(true))

    expect(
      screen.getByRole("status", { name: "正在加载图片 查看账户" })
    ).toBeVisible()
    expect(screen.queryByText("无法预览图片 查看账户")).toBeNull()
    expect(
      await screen.findByRole("img", { name: "查看账户" })
    ).toHaveAttribute("src", "blob:sent-image")
    expect(download).toHaveBeenCalledWith(
      `/conversations/${conversationId}/turns/${turnId}/knowledge-assets/${assetId}`,
      undefined,
      expect.any(AbortSignal)
    )

    rerender(renderMarkdown(false))
    expect(screen.getByRole("img", { name: "查看账户" })).toHaveAttribute(
      "src",
      "blob:sent-image"
    )
    expect(screen.queryByText("无法预览图片 查看账户")).toBeNull()

    rerender(
      renderMarkdown(false, [
        {
          citation_id: citationId,
          citation_no: 1,
          summary: {
            knowledge_base_name: "IT 指南",
            document_name: "修改密码.pdf",
            title_path: ["修改密码"],
            page_numbers: [3],
          },
          anchors: [{ occurrence_no: 1, after_offset_utf16: 4 }],
        },
      ])
    )

    expect(
      await screen.findByRole("img", { name: "查看账户" })
    ).toHaveAttribute("src", "blob:sent-image")
    expect(screen.queryByText("无法预览图片 查看账户")).toBeNull()
    expect(download).toHaveBeenCalledTimes(1)
    expect(download).toHaveBeenLastCalledWith(
      `/conversations/${conversationId}/turns/${turnId}/knowledge-assets/${assetId}`,
      undefined,
      expect.any(AbortSignal)
    )
    expect(revokeObjectURL).not.toHaveBeenCalled()
  })

  it("keeps the final answer card and knowledge image mounted when the persistent message id arrives", async () => {
    const itemId = "agent-final-stable-card"
    const assetId = "50000000-0000-4000-8000-000000000015"
    const citationId = "10000000-0000-4000-8000-000000000015"
    const content = `操作步骤\n\n![账号页面](kb-asset://${assetId})`
    const runningTurn = {
      id: "turn-1",
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
      completed_at: null,
    }
    const streamedMessage = {
      id: `streaming-${itemId}`,
      role: "assistant" as const,
      turn_id: runningTurn.id,
      item_id: itemId,
      phase: "final_answer" as const,
      content,
      created_at: "2026-07-11T08:00:02.000Z",
      streaming: true,
    }
    vi.mocked(downloadApiFile).mockResolvedValueOnce(
      new Blob(["image"], { type: "image/png" })
    )

    const { rerender } = render(
      <MemoryRouter>
        <ConversationThread
          conversation={{
            ...completedConversation,
            messages: [completedConversation.messages![0]!, streamedMessage],
            turns: [runningTurn],
            running_turn: runningTurn,
          }}
          onDownload={vi.fn()}
        />
      </MemoryRouter>
    )

    const initialArticle = screen.getByRole("article", { name: "助手回复" })
    const initialContent = initialArticle.querySelector(".message-content")
    const initialImage = await screen.findByRole("img", { name: "账号页面" })
    const initialSource = initialImage.getAttribute("src")

    rerender(
      <MemoryRouter>
        <ConversationThread
          conversation={{
            ...completedConversation,
            messages: [
              completedConversation.messages![0]!,
              {
                ...streamedMessage,
                id: "message-final-stable-card",
                streaming: false,
                knowledge_citations: [
                  {
                    citation_id: citationId,
                    citation_no: 1,
                    summary: {
                      knowledge_base_name: "IT 指南",
                      document_name: "账号指南.pdf",
                      title_path: ["操作步骤"],
                      page_numbers: [1],
                    },
                    anchors: [{ occurrence_no: 1, after_offset_utf16: 4 }],
                  },
                ],
              },
            ],
            turns: [
              {
                ...runningTurn,
                status: "completed",
                completed_at: "2026-07-11T08:00:03.000Z",
              },
            ],
            running_turn: null,
          }}
          onDownload={vi.fn()}
        />
      </MemoryRouter>
    )

    const completedArticle = screen.getByRole("article", { name: "助手回复" })
    const completedImage = screen.getByRole("img", { name: "账号页面" })
    expect(completedArticle).toBe(initialArticle)
    expect(completedArticle.querySelector(".message-content")).toBe(
      initialContent
    )
    expect(completedImage).toBe(initialImage)
    expect(completedImage).toHaveAttribute("src", initialSource)
    expect(
      screen.queryByRole("status", { name: "正在加载图片 账号页面" })
    ).toBeNull()
    expect(downloadApiFile).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).not.toHaveBeenCalled()
  })

  it.each(["commentary", "partial_answer"] as const)(
    "keeps a %s card mounted when its persistent message id arrives",
    (phase) => {
      const itemId = "agent-commentary-stable-card"
      const runningTurn = {
        id: "turn-1",
        status: "running" as const,
        started_at: "2026-07-11T08:00:00.000Z",
        completed_at: null,
      }
      const streamedMessage = {
        id: `streaming-${itemId}`,
        role: "assistant" as const,
        turn_id: runningTurn.id,
        item_id: itemId,
        phase,
        content: "正在读取知识库",
        created_at: "2026-07-11T08:00:02.000Z",
        streaming: true,
      }
      const { rerender } = render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            messages: [completedConversation.messages![0]!, streamedMessage],
            turns: [runningTurn],
            running_turn: runningTurn,
          }}
          onDownload={vi.fn()}
        />
      )
      const initialCard = screen
        .getByText("正在读取知识库")
        .closest(".process-commentary")

      rerender(
        <ConversationThread
          conversation={{
            ...completedConversation,
            messages: [
              completedConversation.messages![0]!,
              {
                ...streamedMessage,
                id: "message-commentary-stable-card",
                streaming: false,
              },
            ],
            turns: [runningTurn],
            running_turn: runningTurn,
          }}
          onDownload={vi.fn()}
        />
      )

      expect(
        screen.getByText("正在读取知识库").closest(".process-commentary")
      ).toBe(initialCard)
    }
  )

  it("recovers a legacy redacted knowledge asset URL during streaming", async () => {
    const conversationId = "20000000-0000-4000-8000-000000000001"
    const turnId = "20000000-0000-4000-8000-000000000002"
    const assetId = "50000000-0000-4000-8000-000000000014"
    const download = vi.mocked(downloadApiFile)
    download.mockResolvedValueOnce(new Blob(["image"], { type: "image/png" }))

    render(
      <MemoryRouter>
        <AssistantMarkdown
          content={`![历史流图片](kb-asset:$ABSOLUTE${assetId})`}
          streaming
          knowledgeAssetScope={{ conversationId, turnId }}
        />
      </MemoryRouter>
    )

    expect(
      await screen.findByRole("img", { name: "历史流图片" })
    ).toHaveAttribute("src", "blob:sent-image")
    expect(download).toHaveBeenCalledWith(
      `/conversations/${conversationId}/turns/${turnId}/knowledge-assets/${assetId}`,
      undefined,
      expect.any(AbortSignal)
    )
  })

  it("recovers image authorization from the native item during message handoff", async () => {
    const itemId = "agent-final-with-knowledge-image"
    const assetId = "50000000-0000-4000-8000-000000000005"
    const content = `完整文档\n\n![完整文档图片](kb-asset://${assetId})`
    const download = vi.mocked(downloadApiFile)
    download.mockResolvedValueOnce(new Blob(["image"], { type: "image/png" }))

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            completedConversation.messages![0]!,
            {
              id: "message-final-handoff",
              role: "assistant",
              turn_id: null,
              item_id: itemId,
              phase: "final_answer",
              content,
              created_at: "2026-07-11T08:00:03.000Z",
              streaming: false,
            },
          ],
          events: [
            nativeItemLifecycleEvent({
              id: "event-final-handoff",
              sequence: 3,
              item: {
                id: itemId,
                type: "agentMessage",
                phase: "final_answer",
                text: content,
              },
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    expect(
      await screen.findByRole("img", { name: "完整文档图片" })
    ).toHaveAttribute("src", "blob:sent-image")
    expect(download).toHaveBeenCalledWith(
      `/conversations/${completedConversation.id}/turns/turn-1/knowledge-assets/${assetId}`,
      undefined,
      expect.any(AbortSignal)
    )
  })

  it("does not render an unfinished trailing image token during streaming", () => {
    const content = "回答正文\n\n![步骤四](kb-asset://50000000-0000"
    const renderMarkdown = (streaming: boolean) => (
      <MemoryRouter>
        <AssistantMarkdown content={content} streaming={streaming} />
      </MemoryRouter>
    )
    const { rerender } = render(renderMarkdown(true))

    expect(screen.getByText("回答正文")).toBeVisible()
    expect(document.body).not.toHaveTextContent("![步骤四]")

    rerender(renderMarkdown(false))
    expect(document.body).toHaveTextContent("![步骤四]")
  })

  it("hides internal knowledge source markers from rendering and copying", async () => {
    const interaction = userEvent.setup()
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue()
    const conversation: Conversation = {
      ...completedConversation,
      messages: [
        completedConversation.messages![0]!,
        {
          ...completedConversation.messages![1]!,
          content:
            "安全结论[[kb-source:opaque-source-reference]]。后续[[kb-sour",
        },
      ],
    }

    render(
      <ConversationThread conversation={conversation} onDownload={vi.fn()} />
    )

    const assistant = screen.getByRole("article", { name: "助手回复" })
    expect(assistant).toHaveTextContent("安全结论。后续")
    expect(assistant.textContent).not.toContain("[[kb-")
    expect(assistant.textContent).not.toContain("opaque-source-reference")

    await interaction.click(
      within(assistant).getByRole("button", { name: "复制消息" })
    )
    expect(writeText).toHaveBeenLastCalledWith("安全结论。后续")
  })

  it("renders a user turn knowledge snapshot by name without exposing ids", () => {
    const knowledgeBaseId = "10000000-0000-4000-8000-000000000001"
    const conversation: Conversation = {
      ...completedConversation,
      messages: [
        {
          ...completedConversation.messages![0]!,
          selected_knowledge_base_ids: [knowledgeBaseId],
        },
        completedConversation.messages![1]!,
      ],
    }

    const { container } = render(
      <ConversationThread
        conversation={conversation}
        knowledgeBases={[
          {
            id: knowledgeBaseId,
            name: "售后知识库",
            description: null,
            source_type: "local",
            source_sync: null,
            lifecycle_status: "active",
            availability_status: "enabled",
            owner: { id: "owner-1", name: "管理员" },
            is_owner: true,
            access_sources: [{ type: "owner" }],
            document_count: 1,
            ready_document_count: 1,
            storage_used_bytes: 100,
            storage_reserved_bytes: 0,
            storage_quota_bytes: 1_000,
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
          },
        ]}
        onDownload={vi.fn()}
      />
    )

    expect(
      screen.getByLabelText("本轮已选择的知识库、插件和 Skill")
    ).toHaveTextContent("售后知识库")
    expect(container).not.toHaveTextContent(knowledgeBaseId)
  })

  it("distinguishes an application-managed knowledge base from an unavailable ordinary knowledge base", async () => {
    const knowledgeBaseId = "10000000-0000-4000-8000-000000000002"
    const conversation: Conversation = {
      ...completedConversation,
      messages: [
        {
          ...completedConversation.messages![0]!,
          selected_knowledge_base_ids: [knowledgeBaseId],
        },
        completedConversation.messages![1]!,
      ],
    }
    const { rerender } = render(
      <ConversationThread conversation={conversation} onDownload={vi.fn()} />
    )

    expect(
      screen.getByLabelText("本轮已选择的知识库、插件和 Skill")
    ).toHaveTextContent("知识库已不可用")

    rerender(
      <ConversationThread
        conversation={{
          ...conversation,
          application: {
            id: "20000000-0000-4000-8000-000000000001",
            name: "政策问答助手",
            kind: "standard",
            package_id: null,
          },
        }}
        onDownload={vi.fn()}
      />
    )

    expect(
      screen.getByLabelText("本轮已选择的知识库、插件和 Skill")
    ).toHaveTextContent("应用托管知识库")
    expect(screen.queryByText("知识库已不可用")).toBeNull()

    await i18n.changeLanguage("en-US")
    expect(
      await screen.findByText("Application-managed knowledge base")
    ).toBeVisible()
  })

  it("hides the empty state while the first new-task message is starting", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          id: "new-task-being-created",
          messages: [],
          turns: [],
          running_turn: null,
          activities: [],
        }}
        onDownload={vi.fn()}
        showNewTaskWelcome
        suppressEmptyState
      />
    )

    expect(screen.queryByText("还没有任务。可以直接从输入框开始。")).toBeNull()
    expect(
      screen.queryByRole("heading", {
        name: "我们一起在 LinkSense 中做些什么？",
      })
    ).toBeNull()
  })

  it("renders custom empty-state content without warning decoration", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          id: "custom-empty-state",
          messages: [],
          turns: [],
          running_turn: null,
          activities: [],
        }}
        onDownload={vi.fn()}
        suppressEmptyState
        emptyStateContent={<div>嵌入应用欢迎页</div>}
      />
    )

    expect(screen.getByText("嵌入应用欢迎页")).toBeVisible()
    expect(screen.queryByRole("alert")).toBeNull()
    expect(document.querySelector(".lucide-circle-alert")).toBeNull()
  })

  it.each(["completed", "failed", "interrupted"] as const)(
    "retains the final response and recorded duration in %s state",
    (status) => {
      render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            messages: completedConversation.messages?.map((message) =>
              message.role === "assistant"
                ? { ...message, phase: "final_answer" }
                : message
            ),
            turns: completedConversation.turns?.map((turn) => ({
              ...turn,
              status,
            })),
          }}
          onDownload={vi.fn()}
        />
      )

      expect(screen.getByRole("article", { name: "助手回复" })).toBeVisible()
      expect(document.querySelector(".turn-duration")).toHaveTextContent("3s")
      if (status === "completed")
        expect(screen.getByText("用时", { exact: true })).toBeVisible()
    }
  )

  it("renders an elapsed-time header above a completed markdown response", () => {
    render(
      <ConversationThread
        conversation={completedConversation}
        onDownload={vi.fn()}
      />
    )

    const log = screen.getByRole("log")
    const summary = within(log).getByTestId("turn-summary-turn-1")
    const userMessage = within(log).getByRole("article", {
      name: "用户消息",
    })
    const assistant = within(log).getByRole("article", { name: "助手回复" })

    expect(userMessage).toHaveAttribute(
      "id",
      "conversation-message-message-user-1"
    )
    expect(userMessage.querySelector(".message-content")).toHaveClass(
      "user-message"
    )
    expect(within(log).queryByText("LinkSense", { exact: true })).toBeNull()
    const elapsedStatus = within(summary).getByText("用时", { exact: true })
    expect(elapsedStatus).toBeVisible()
    expect(elapsedStatus.parentElement).not.toHaveClass("shimmer")
    expect(within(summary).queryByText("已完成", { exact: true })).toBeNull()
    const duration = within(summary).getByText("3s", { exact: true })
    expect(duration).toHaveClass("turn-duration")
    expect(duration).not.toHaveAttribute("aria-label")
    const summaryContent = elapsedStatus.parentElement
    const summaryHeading = summaryContent?.parentElement
    expect(summaryHeading).toHaveClass("turn-summary-heading")
    expect(summaryHeading).toHaveAttribute("data-slot", "marker")
    expect(summaryHeading).toHaveAttribute("data-variant", "border")
    expect(summaryContent).toHaveClass("turn-summary-marker-content")
    expect(duration.parentElement).toBe(summaryContent)
    expect(summaryHeading?.querySelector("svg")).toBeNull()
    expect(
      summary.compareDocumentPosition(assistant) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()

    expect(within(assistant).getByText("处理完成").tagName).toBe("STRONG")
    expect(within(assistant).getByText("pnpm dev").tagName).toBe("CODE")
    expect(within(assistant).getAllByRole("listitem")).toHaveLength(2)
    const documentationLink = within(assistant).getByRole("link", {
      name: "查看文档",
    })
    expect(documentationLink).toHaveAttribute(
      "rel",
      expect.stringContaining("noopener")
    )
    expect(
      documentationLink.querySelector('[data-slot="site-link-icon"]')
    ).not.toBeNull()

    expect(within(summary).queryByRole("button")).toBeNull()
    expect(screen.queryByText("工具调用已完成")).toBeNull()
    expect(screen.queryByText("正在分析需求")).toBeNull()
    expect(within(summary).queryByText("pptx")).toBeNull()
    expect(within(summary).queryByText("已为本轮装配插件/Skill")).toBeNull()
    expect(screen.queryByText("conversation.activities.analyzing")).toBeNull()
  })

  it("highlights user message URLs without consuming following Chinese prose", () => {
    const content =
      "https://www.infocare.org.cn/整理这家公司的产品线为word文档给我"

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "user" ? { ...message, content } : message
          ),
        }}
        onDownload={vi.fn()}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    const renderedUrl = userMessage.querySelector<HTMLElement>(
      "[data-user-message-url]"
    )

    expect(renderedUrl).toHaveAttribute(
      "data-user-message-url",
      "https://www.infocare.org.cn/"
    )
    expect(renderedUrl).toHaveTextContent("https://www.infocare.org.cn/")
    expect(renderedUrl).not.toHaveTextContent(
      "整理这家公司的产品线为word文档给我"
    )
    expect(
      renderedUrl?.querySelector(".user-message-url-icon")
    ).toBeInTheDocument()
    expect(userMessage).toHaveTextContent(content)
  })

  it("separates multiline external source links from surrounding Markdown content", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "assistant"
              ? {
                  ...message,
                  content:
                    "官方来源：  \n[官方文档](https://developers.example/docs)  \n[开源仓库](https://github.com/example/repository)",
                }
              : message
          ),
        }}
        onDownload={vi.fn()}
      />
    )

    const assistant = screen.getByRole("article", { name: "助手回复" })
    const sourceLinkStack = assistant.querySelector(
      ".assistant-markdown-source-link-stack"
    )

    expect(sourceLinkStack).toHaveTextContent("官方来源：")
    expect(
      within(sourceLinkStack as HTMLElement).getAllByRole("link")
    ).toHaveLength(2)
  })

  it("keeps parenthetical external source links in regular paragraph flow", () => {
    const { container } = render(
      <AssistantMarkdown
        content={[
          "美联社和 VOA 中文均报道，特朗普已要求五角大楼缩减年度美韩联合军演规模，韩国防务部门则称演习仍按计划进行。（",
          "[apnews.com](https://apnews.com)",
          ") (",
          "[voachinese.com](https://www.voachinese.com)",
          ")",
        ].join("  \n")}
      />
    )

    const paragraph = container.querySelector(".assistant-markdown p")
    expect(paragraph).toHaveTextContent("特朗普")
    expect(paragraph).not.toHaveClass("assistant-markdown-source-link-stack")
    expect(screen.getByRole("link", { name: "apnews.com" })).toBeVisible()
    expect(screen.getByRole("link", { name: "voachinese.com" })).toBeVisible()
  })

  it("keeps prose after a bare assistant URL outside the rendered link", () => {
    const content =
      '已截好广州博萃德学校官网首页（https://www.benendenguangzhou.cn/），并生成了可下载文件，请在下方附件卡片中查看"广州博萃德学校官网首页截图"。'

    const { container } = render(<AssistantMarkdown content={content} />)

    const paragraph = container.querySelector(".assistant-markdown p")
    const link = screen.getByRole("link", {
      name: "https://www.benendenguangzhou.cn/",
    })

    expect(paragraph).toHaveTextContent(content)
    expect(link).toHaveAttribute("href", "https://www.benendenguangzhou.cn/")
    expect(screen.queryByRole("link", { name: /并生成/u })).toBeNull()
  })

  it("splits accidental prose from overextended assistant link labels", () => {
    const content =
      '已截好广州博萃德学校官网首页（[https://www.benendenguangzhou.cn/), 并生成了可下载文件，请在下方附件卡片中查看"广州博萃德学校官网首页截图"](https://www.benendenguangzhou.cn/)。'

    const { container } = render(<AssistantMarkdown content={content} />)

    const paragraph = container.querySelector(".assistant-markdown p")
    const link = screen.getByRole("link", {
      name: "https://www.benendenguangzhou.cn/",
    })

    expect(paragraph).toHaveTextContent(
      '已截好广州博萃德学校官网首页（https://www.benendenguangzhou.cn/), 并生成了可下载文件，请在下方附件卡片中查看"广州博萃德学校官网首页截图"。'
    )
    expect(link).toHaveAttribute("href", "https://www.benendenguangzhou.cn/")
    expect(screen.queryByRole("link", { name: /并生成/u })).toBeNull()
  })

  it("renders regular Markdown images at the tool-preview size and opens the shared preview", async () => {
    const interaction = userEvent.setup()
    const onPreviewImage = vi.fn()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "assistant"
              ? {
                  ...message,
                  content:
                    "请确认视觉方向：\n\n![PPT 风格选项](https://images.example.test/style-options.png)",
                }
              : message
          ),
        }}
        onDownload={vi.fn()}
        onPreviewImage={onPreviewImage}
      />
    )

    const previewButton = screen.getByRole("button", {
      name: "预览图片 PPT 风格选项",
    })
    expect(previewButton).toHaveClass("conversation-image-thumbnail-trigger")
    expect(
      await within(previewButton).findByRole("img", { name: "PPT 风格选项" })
    ).toHaveClass("conversation-image-thumbnail-image")

    await interaction.click(previewButton)

    expect(onPreviewImage).toHaveBeenCalledWith({
      id: "assistant-markdown-image:https://images.example.test/style-options.png",
      name: "PPT 风格选项",
      src: "https://images.example.test/style-options.png",
      alt: "PPT 风格选项",
    })
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("replaces a failed Markdown image with a localized error thumbnail", async () => {
    const imageName = "昆明滇池国际会展中心"
    render(
      <AssistantMarkdown
        content={`![${imageName}](https://images.example.test/missing.png)`}
      />
    )

    fireEvent.error(await screen.findByRole("img", { name: imageName }))

    const errorThumbnail = await screen.findByRole("img", {
      name: `无法预览图片 ${imageName}`,
    })
    expect(errorThumbnail).toHaveClass("conversation-image-thumbnail-error")
    expect(errorThumbnail).toHaveTextContent("图片暂不可用")
    expect(
      screen.queryByRole("button", { name: `预览图片 ${imageName}` })
    ).toBeNull()

    await i18n.changeLanguage("en-US")

    expect(await screen.findByText("Image unavailable")).toBeVisible()
    expect(errorThumbnail).toHaveAccessibleName(
      `Unable to preview image ${imageName}`
    )
  })

  it("shows a completed turn without displayable output as a failure", async () => {
    const interaction = userEvent.setup()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [completedConversation.messages![0]!],
          activities: [],
          events: [],
          artifacts: [],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(within(summary).getByText("执行失败", { exact: true })).toBeVisible()
    expect(
      within(summary).queryByText("用时", { exact: true })
    ).not.toBeInTheDocument()

    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )
    expect(
      within(summary).getByText(
        "本轮执行已结束，但没有产出可展示的内容，请重新执行。"
      )
    ).toBeVisible()
  })

  it("waits for terminal detail reconciliation before reporting missing output", () => {
    const emptyCompletedConversation = {
      ...completedConversation,
      messages: [completedConversation.messages![0]!],
      activities: [],
      events: [],
      artifacts: [],
    }
    const { rerender } = render(
      <ConversationThread
        conversation={emptyCompletedConversation}
        reconcilingCompletedTurnId="turn-1"
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(
      within(summary).queryByText("执行失败", { exact: true })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText("本轮执行已结束，但没有产出可展示的内容，请重新执行。")
    ).toBeNull()

    rerender(
      <ConversationThread
        conversation={emptyCompletedConversation}
        onDownload={vi.fn()}
      />
    )
    expect(within(summary).getByText("执行失败", { exact: true })).toBeVisible()
  })

  it.each([
    ["zh-CN", "正在压缩上下文"],
    ["en-US", "Compacting context"],
    ["de-DE", "正在压缩上下文"],
  ])(
    "reports a compaction turn as its own status line while running and once completed in %s",
    async (language, label) => {
      await i18n.changeLanguage(language)
      const started = nativeItemLifecycleEvent({
        id: "compact-start",
        sequence: 1,
        method: "item/started",
        item: { id: "compact", type: "contextCompaction" },
      })
      const conversation: Conversation = {
        ...completedConversation,
        execution_status: "running",
        running_turn: {
          ...completedConversation.turns![0]!,
          status: "running",
          task_kind: "compact",
        },
        turns: [
          {
            ...completedConversation.turns![0]!,
            status: "running",
            completed_at: null,
            task_kind: "compact",
          },
        ],
        messages: [],
        activities: [],
        artifacts: [],
        events: [started],
      }
      const { rerender } = render(
        <ConversationThread conversation={conversation} onDownload={vi.fn()} />
      )
      expect(
        screen.getByTestId("turn-summary-turn-1").querySelector(".turn-status")
      ).toHaveTextContent(label)
      expect(
        screen.queryByText(i18n.t("conversation.thinking"))
      ).not.toBeInTheDocument()
      expect(
        screen
          .getByTestId("turn-summary-turn-1")
          .querySelector('[data-slot="thinking-orb"]')
      ).toBeNull()
      // The status line carries the compaction, so there is nothing to expand.
      expect(
        screen
          .getByTestId("turn-summary-turn-1")
          .querySelector(".native-activity-item")
      ).toBeNull()
      rerender(
        <ConversationThread
          conversation={conversation}
          codexRetryNotice={{
            turnId: "turn-1",
            count: { attempt: 2, total: 5 },
          }}
          onDownload={vi.fn()}
        />
      )
      const summary = screen.getByTestId("turn-summary-turn-1")
      expect(summary.querySelector(".turn-status")).toHaveTextContent(
        i18n.t("conversation.activities.retryingAttempt", {
          attempt: 2,
          total: 5,
        })
      )
      expect(summary.querySelector(".activity-panel")).toBeNull()
      const completed = nativeItemLifecycleEvent({
        id: "compact-end",
        sequence: 2,
        item: { id: "compact", type: "contextCompaction" },
      })
      rerender(
        <ConversationThread
          conversation={{ ...conversation, events: [started, completed] }}
          onDownload={vi.fn()}
        />
      )
      expect(
        screen.getByTestId("turn-summary-turn-1").querySelector(".turn-status")
      ).toHaveTextContent(
        i18n.t("conversation.nativeActivities.contextCompactionCompleted")
      )
      expect(
        screen.getAllByText(
          i18n.t("conversation.nativeActivities.contextCompactionCompleted"),
          { exact: true }
        )
      ).toHaveLength(1)
      expect(
        screen.queryByText(i18n.t("conversation.thinking"), { exact: true })
      ).not.toBeInTheDocument()
      // The turn row lags the completed item, so no thinking orb may flash
      // between the compaction result and the turn ending.
      expect(
        screen
          .getByTestId("turn-summary-turn-1")
          .querySelector('[data-slot="thinking-orb"]')
      ).toBeNull()
    }
  )

  it("does not offer an activity panel that would show nothing", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          events: [
            nativeReasoningEvent({
              id: "reasoning-completed",
              itemId: "reasoning-1",
              sequence: 1,
              method: "item/completed",
              summary: ["考虑了一个方案"],
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(
      within(summary).queryByRole("button", { name: "展开中间过程" })
    ).not.toBeInTheDocument()
    expect(summary.querySelector(".activity-panel")).toBeNull()
  })

  it("keeps the activity panel of a turn that compacts its context mid-way", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          execution_status: "running",
          running_turn: {
            ...completedConversation.turns![0]!,
            status: "running",
          },
          turns: [
            {
              ...completedConversation.turns![0]!,
              status: "running",
              completed_at: null,
            },
          ],
          messages: [],
          activities: [],
          artifacts: [],
          events: [
            nativeItemLifecycleEvent({
              id: "compact-start",
              sequence: 1,
              method: "item/started",
              item: { id: "compact", type: "contextCompaction" },
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(summary.querySelector(".turn-status")).toHaveTextContent(
      i18n.t("conversation.nativeActivities.contextCompactionRunning")
    )
    expect(summary.querySelector('[data-slot="thinking-orb"]')).toBeNull()
    expect(summary.querySelector(".native-activity-item")).toBeVisible()
  })

  it.each(["failed", "interrupted", "completed"] as const)(
    "clears running compaction when the turn becomes %s without item completion",
    (status) => {
      const conversation: Conversation = {
        ...completedConversation,
        execution_status: status,
        running_turn: null,
        turns: [{ ...completedConversation.turns![0]!, status }],
        events: [
          nativeItemLifecycleEvent({
            id: "compact-start",
            sequence: 1,
            method: "item/started",
            item: { id: "compact", type: "contextCompaction" },
          }),
        ],
      }
      render(
        <ConversationThread conversation={conversation} onDownload={vi.fn()} />
      )
      expect(
        screen.getByTestId("turn-summary-turn-1").querySelector(".turn-status")
      ).not.toHaveTextContent("正在压缩上下文")
      expect(screen.queryByText("正在压缩上下文")).not.toBeInTheDocument()
    }
  )

  it.each(["failed", "interrupted", "completed"] as const)(
    "stops compaction immediately on native %s before the turn snapshot refreshes",
    (status) => {
      const conversation: Conversation = {
        ...completedConversation,
        execution_status: "running",
        running_turn: {
          ...completedConversation.turns![0]!,
          status: "running",
        },
        turns: [
          {
            ...completedConversation.turns![0]!,
            status: "running",
            completed_at: null,
          },
        ],
        messages: [],
        activities: [],
        artifacts: [],
        events: [
          nativeItemLifecycleEvent({
            id: "compact-start",
            sequence: 1,
            method: "item/started",
            item: { id: "compact", type: "contextCompaction" },
          }),
          {
            id: "native-turn-end",
            type: "turn/completed",
            turn_id: "turn-1",
            sequence_no: 2,
            created_at: "2026-07-11T08:00:02.000Z",
            payload: {
              schema_version: 2,
              source: "codex_app_server",
              method: "turn/completed",
              params: { threadId: "thread-1", turn: { id: "turn-1", status } },
            },
          },
        ],
      }
      render(
        <ConversationThread conversation={conversation} onDownload={vi.fn()} />
      )
      expect(screen.queryByText("正在压缩上下文")).not.toBeInTheDocument()
      expect(screen.getByText("上下文压缩未完成")).toBeVisible()
    }
  )

  it.each([
    ["not_needed", "当前无需压缩上下文"],
    ["compacted", "上下文已压缩"],
  ])("shows the Pi compact result %s without a synthetic reply", (outcome, label) => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          ai_harness: "pi",
          messages: [],
          turns: [{ ...completedConversation.turns![0]!, task_kind: "compact" }],
          events: [
            {
              id: "pi-compact",
              type: "conversation.status.changed",
              turn_id: "turn-1",
              sequence_no: 1,
              created_at: completedConversation.updated_at,
              payload: {
                schema_version: 1,
                turn_id: "turn-1",
                turn_status: "completed",
                conversation_execution_status: "completed",
                compaction_outcome: outcome,
              },
            },
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(summary).toHaveTextContent(label)
    expect(summary.querySelector(".turn-duration")).toBeNull()
    expect(within(summary).queryByRole("button")).toBeNull()
    expect(screen.getByText("/compact")).toBeVisible()
  })

  it("reports a completed context compaction as a single status line without an empty-output failure", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [],
          turns: [
            {
              ...completedConversation.turns![0]!,
              task_kind: "compact",
            },
          ],
          events: [
            nativeItemLifecycleEvent({
              id: "context-compaction-completed",
              sequence: 1,
              item: {
                id: "context-compaction-1",
                type: "contextCompaction",
              },
            }),
          ],
          artifacts: [],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(summary.querySelector(".turn-status")).toHaveTextContent(
      i18n.t("conversation.nativeActivities.contextCompactionCompleted")
    )
    expect(
      within(summary).queryByText("用时", { exact: true })
    ).not.toBeInTheDocument()
    expect(
      within(summary).queryByText("执行失败", { exact: true })
    ).not.toBeInTheDocument()

    expect(
      within(summary).getAllByText(
        i18n.t("conversation.nativeActivities.contextCompactionCompleted")
      )
    ).toHaveLength(1)
    expect(
      summary
        .querySelector(".turn-summary-heading")
        ?.getAttribute("data-context-compaction")
    ).toBe("true")
    expect(
      within(summary).queryByText(
        "本轮执行已结束，但没有产出可展示的内容，请重新执行。"
      )
    ).not.toBeInTheDocument()
  })

  it("keeps a completed compaction visible under a sent message that follows it", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            {
              id: "message-user-2",
              role: "user",
              turn_id: "turn-2",
              sequence_no: 3,
              content: "继续处理",
              created_at: "2026-07-11T08:05:00.000Z",
            },
            {
              id: "message-assistant-2",
              role: "assistant",
              turn_id: "turn-2",
              sequence_no: 4,
              content: "已继续处理",
              created_at: "2026-07-11T08:05:02.000Z",
            },
          ],
          turns: [
            {
              ...completedConversation.turns![0]!,
              task_kind: "compact",
            },
            {
              id: "turn-2",
              status: "completed",
              started_at: "2026-07-11T08:05:00.000Z",
              completed_at: "2026-07-11T08:05:03.000Z",
            },
          ],
          events: [
            nativeItemLifecycleEvent({
              id: "context-compaction-completed",
              sequence: 1,
              item: {
                id: "context-compaction-1",
                type: "contextCompaction",
              },
            }),
          ],
          artifacts: [],
        }}
        onDownload={vi.fn()}
      />
    )

    const command = screen.getByText("/compact", { exact: true })
    const result = screen.getByText(
      i18n.t("conversation.nativeActivities.contextCompactionCompleted")
    )
    expect(command).toBeVisible()
    expect(result).toBeVisible()
    // The command reads before the result it produced.
    expect(
      command.compareDocumentPosition(result) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it("reports the tokens a completed context compaction saved", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [],
          turns: [
            {
              ...completedConversation.turns![0]!,
              task_kind: "compact",
            },
          ],
          events: [
            // The pre-compaction size is the last one the previous turn reported.
            contextTokenUsageEvent({
              id: "usage-before-compaction",
              sequence: 1,
              turnId: "earlier-turn",
              totalTokens: 24_609,
            }),
            nativeItemLifecycleEvent({
              id: "context-compaction-started",
              sequence: 2,
              method: "item/started",
              item: {
                id: "context-compaction-1",
                type: "contextCompaction",
              },
            }),
            contextTokenUsageEvent({
              id: "usage-compaction-request",
              sequence: 3,
              totalTokens: 19_300,
            }),
            contextTokenUsageEvent({
              id: "usage-after-compaction",
              sequence: 4,
              totalTokens: 6_173,
            }),
            nativeItemLifecycleEvent({
              id: "context-compaction-completed",
              sequence: 5,
              item: {
                id: "context-compaction-1",
                type: "contextCompaction",
              },
            }),
          ],
          artifacts: [],
        }}
        onDownload={vi.fn()}
      />
    )

    const language = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
    expect(
      screen.getByTestId("turn-summary-turn-1").querySelector(".turn-status")
    ).toHaveTextContent(
      i18n.t(
        "conversation.nativeActivities.contextCompactionCompletedSavedTokens",
        {
          tokens: formatCompactTokenCount(18_436, language),
        }
      )
    )
  })

  it("renders the current plugin logo for a selected user capability", () => {
    const knowledgeBaseId = "70000000-0000-4000-8000-000000000010"
    const pdfCapability: CapabilitySummary = {
      id: "60000000-0000-4000-8000-000000000001",
      name: "pdf",
      slug: "pdf",
      type: "plugin",
      status: "active",
      description: null,
      source_type: "local",
      marketplace_listing_id: null,
      marketplace_release_id: null,
      builtin_key: null,
      is_builtin: false,
      can_select: true,
      can_delete: true,
      personally_disabled: false,
      preference_status: "enabled",
      is_owner: true,
      can_manage: true,
      can_govern: false,
      has_logo: true,
      logo_url: "https://example.com/capabilities/pdf-logo.png",
      manifest: {},
      risk_summary: {
        contains_mcp_server: false,
        contains_scripts: false,
        contains_external_connections: false,
        requires_environment_variables: false,
        requires_credentials: false,
        contains_dependency_download_commands: false,
        declared_environment_keys: [],
        mcp_environment_references: [],
        dependency_commands: [],
      },
      created_at: "2026-07-11T00:00:00.000Z",
      updated_at: "2026-07-11T00:00:00.000Z",
    }

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          available_capabilities: [pdfCapability],
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "user"
              ? {
                  ...message,
                  selected_capabilities: [
                    {
                      id: "60000000-0000-4000-8000-000000000001",
                      name: "pdf",
                      type: "plugin" as const,
                    },
                  ],
                  selected_knowledge_base_ids: [knowledgeBaseId],
                }
              : message
          ),
        }}
        applicationKnowledgeBases={[
          { id: knowledgeBaseId, name: "财务知识库" },
        ]}
        onDownload={vi.fn()}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    const capabilities = within(userMessage).getByLabelText(
      "本轮已选择的知识库、插件和 Skill"
    )

    expect(within(capabilities).getByText("pdf")).toBeVisible()
    expect(
      capabilities.querySelector("img.user-message-capability-icon")
    ).toHaveAttribute("src", pdfCapability.logo_url)
    expect(within(capabilities).getByText("财务知识库")).toBeVisible()
    expect(within(capabilities).queryByRole("button")).toBeNull()
  })

  it("uses the localized product name for a selected built-in Skill", () => {
    const builtInId = "builtin:capability:linksense-browser"
    const knowledgeBaseId = "70000000-0000-4000-8000-000000000011"
    const builtInCapability: CapabilitySummary = {
      id: builtInId,
      name: "linksense-browser",
      slug: "linksense-browser",
      type: "skill",
      status: "active",
      description: null,
      source_type: "builtin",
      marketplace_listing_id: null,
      marketplace_release_id: null,
      builtin_key: "linksense-browser",
      is_builtin: true,
      can_select: false,
      can_delete: false,
      personally_disabled: false,
      preference_status: "enabled",
      is_owner: false,
      can_manage: false,
      can_govern: false,
      has_logo: false,
      logo_url: null,
      manifest: null,
      risk_summary: null,
      created_at: null,
      updated_at: null,
    }

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          available_capabilities: [builtInCapability],
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "user"
              ? {
                  ...message,
                  selected_capabilities: [
                    {
                      id: builtInId,
                      name: "linksense-browser",
                      type: "skill" as const,
                    },
                  ],
                  selected_knowledge_base_ids: [knowledgeBaseId],
                }
              : message
          ),
        }}
        applicationKnowledgeBases={[
          { id: knowledgeBaseId, name: "AISG Policy" },
        ]}
        onDownload={vi.fn()}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    const skillLabel = within(userMessage).getByText("LinkSense 云端浏览器")
    const knowledgeBaseLabel = within(userMessage).getByText("AISG Policy")
    expect(skillLabel).toBeVisible()
    expect(skillLabel).toHaveClass("user-message-capability-label")
    expect(knowledgeBaseLabel).toHaveClass("user-message-capability-label")
    expect(skillLabel.closest(".user-message-capability")).toHaveClass(
      "user-message-resource-chip"
    )
    expect(knowledgeBaseLabel.closest(".user-message-capability")).toHaveClass(
      "user-message-resource-chip"
    )
    expect(within(userMessage).queryByText("linksense-browser")).toBeNull()
  })

  it("shows only two selected resources and reveals the remaining list on hover", async () => {
    const interaction = userEvent.setup()
    const knowledgeBases = [
      {
        id: "70000000-0000-4000-8000-000000000001",
        name: "招生政策",
      },
      {
        id: "70000000-0000-4000-8000-000000000002",
        name: "财务制度",
      },
      {
        id: "70000000-0000-4000-8000-000000000003",
        name: "校园指南",
      },
    ]
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "user"
              ? {
                  ...message,
                  selected_capabilities: [
                    {
                      id: "60000000-0000-4000-8000-000000000011",
                      name: "网页检索",
                      type: "plugin" as const,
                    },
                    {
                      id: "60000000-0000-4000-8000-000000000012",
                      name: "文档整理",
                      type: "skill" as const,
                    },
                  ],
                  selected_knowledge_base_ids: knowledgeBases.map(
                    (knowledgeBase) => knowledgeBase.id
                  ),
                }
              : message
          ),
        }}
        applicationKnowledgeBases={knowledgeBases}
        onDownload={vi.fn()}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    const selections = within(userMessage).getByLabelText(
      "本轮已选择的知识库、插件和 Skill"
    )
    expect(within(selections).getByText("网页检索")).toBeVisible()
    expect(within(selections).getByText("文档整理")).toBeVisible()
    expect(within(selections).queryByText("招生政策")).toBeNull()

    const overflow = within(selections).getByRole("button", {
      name: "另外 3 个已选择项",
    })
    expect(overflow).toHaveTextContent("+3")

    await interaction.hover(overflow)
    const overflowList = await screen.findByRole("list", {
      name: "其他已选择项",
    })
    expect(within(overflowList).getByText("招生政策")).toBeVisible()
    expect(within(overflowList).getByText("财务制度")).toBeVisible()
    expect(within(overflowList).getByText("校园指南")).toBeVisible()

    await i18n.changeLanguage("en-US")
    expect(
      await screen.findByRole("button", { name: "3 more selected items" })
    ).toBeVisible()
    expect(
      await screen.findByRole("list", { name: "Additional selected items" })
    ).toBeVisible()
  })

  it("copies code and exposes two direct table actions in a vertical side toolbar", async () => {
    const interaction = userEvent.setup()
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue()

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "assistant"
              ? {
                  ...message,
                  content:
                    "```ts\nconst answer = 42\nconsole.log(answer)\n```\n\n| 名称 | 状态 |\n| --- | --- |\n| LinkSense | 完成 |",
                }
              : message
          ),
        }}
        onDownload={vi.fn()}
      />
    )

    const assistant = screen.getByRole("article", { name: "助手回复" })
    const codeButton = within(assistant).getByRole("button", {
      name: "复制代码",
    })
    const tableButton = within(assistant).getByRole("button", {
      name: "复制表格",
    })

    expect(codeButton).toHaveClass("markdown-copy-button")
    expect(codeButton.parentElement).toHaveClass("markdown-copy-block-code")
    expect(codeButton.parentElement?.querySelector("pre")).not.toBeNull()
    expect(tableButton).toHaveClass("markdown-copy-button")
    expect(tableButton.closest(".markdown-copy-block-table")).toHaveClass(
      "pr-8"
    )
    const tableToolbar = within(assistant).getByRole("toolbar", {
      name: "表格操作",
    })
    expect(tableToolbar).toHaveAttribute("aria-orientation", "vertical")
    expect(within(tableToolbar).getAllByRole("button")).toEqual([
      tableButton,
      within(tableToolbar).getByRole("button", { name: "放大查看表格" }),
    ])
    for (const name of ["复制表格", "放大查看表格"]) {
      const button = within(tableToolbar).getByRole("button", { name })
      expect(button).not.toHaveAttribute("title")
      await interaction.hover(button)
      expect(await screen.findByRole("tooltip")).toHaveTextContent(name)
      await interaction.unhover(button)
      await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull())
    }
    expect(
      tableButton.closest(".markdown-table-toolbar")?.parentElement
    ).toHaveClass("markdown-table-scroll-shell")
    expect(
      tableButton.closest(".markdown-copy-block-table")?.querySelector("table")
    ).not.toBeNull()

    await interaction.click(codeButton)
    expect(writeText).toHaveBeenLastCalledWith(
      "const answer = 42\nconsole.log(answer)"
    )
    expect(
      within(assistant).getByRole("button", { name: "代码已复制" })
    ).toHaveAttribute("data-copy-state", "copied")

    await interaction.click(tableButton)
    expect(writeText).toHaveBeenLastCalledWith("名称\t状态\nLinkSense\t完成")
    expect(
      within(assistant).getByRole("button", { name: "表格已复制" })
    ).toHaveAttribute("data-copy-state", "copied")
  })

  it("keeps an overflowing Markdown table scrollable in a narrow container", async () => {
    const interaction = userEvent.setup()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "assistant"
              ? {
                  ...message,
                  content:
                    "| 模型 | 参数 | 定位 |\n| --- | --- | --- |\n| Whisper large-v3 | 1.55B | 基线 |\n| Qwen3-ASR | 0.6B | 中文主力 |",
                }
              : message
          ),
        }}
        onDownload={vi.fn()}
      />
    )

    const assistant = screen.getByRole("article", { name: "助手回复" })
    expect(
      within(assistant).getByRole("columnheader", { name: "模型" })
    ).toBeVisible()
    const tableScroller = within(assistant).getByLabelText("可横向滚动的表格")
    const tableSurface = tableScroller.closest(".markdown-copy-block-table")
    expect(tableScroller).toHaveAttribute("data-slot", "table-container")
    Object.defineProperties(tableScroller, {
      clientWidth: { configurable: true, value: 320 },
      scrollLeft: { configurable: true, value: 0, writable: true },
      scrollWidth: { configurable: true, value: 760 },
    })
    fireEvent.scroll(tableScroller)
    await waitFor(() =>
      expect(tableSurface).toHaveAttribute("data-table-overflow", "true")
    )
    expect(tableSurface).not.toHaveAttribute("data-table-card")
    expect(tableScroller).toHaveAttribute("tabindex", "0")
    expect(tableScroller).toHaveAccessibleDescription("左右滑动查看完整内容")
    expect(tableSurface).toHaveAttribute("data-table-scroll-start", "true")
    expect(tableSurface).toHaveAttribute("data-table-scroll-end", "false")

    tableScroller.scrollLeft = 440
    fireEvent.scroll(tableScroller)
    await waitFor(() =>
      expect(tableSurface).toHaveAttribute("data-table-scroll-end", "true")
    )

    await interaction.click(
      within(assistant).getByRole("button", { name: "放大查看表格" })
    )

    const dialog = await screen.findByRole("dialog", { name: "完整表格" })
    expect(dialog).toHaveClass("sm:max-w-6xl")
    expect(
      within(dialog).getByText("可横向和纵向滚动查看全部内容。")
    ).toBeVisible()
    const expandedTableScroller = within(dialog).getByLabelText("完整表格内容")
    expect(expandedTableScroller).toHaveAttribute(
      "data-slot",
      "table-container"
    )
    expect(expandedTableScroller).not.toHaveClass("border", "rounded-xl")
    expect(within(dialog).getByRole("table")).toBeVisible()
  })

  it("toggles assistant HTML code previews inline in the thread", async () => {
    const interaction = userEvent.setup()
    const onPreviewHtmlCode = vi.fn()
    const html = "<!doctype html>\n<html><body>Preview me</body></html>"

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "assistant"
              ? {
                  ...message,
                  content: `\`\`\`html\n${html}\n\`\`\``,
                }
              : message
          ),
        }}
        onDownload={vi.fn()}
        onPreviewHtmlCode={onPreviewHtmlCode}
      />
    )

    const assistant = screen.getByRole("article", { name: "助手回复" })
    await interaction.click(
      within(assistant).getByRole("button", { name: "预览 HTML 代码" })
    )

    expect(onPreviewHtmlCode).not.toHaveBeenCalled()
    expect(
      within(assistant).getByRole("region", { name: "交互式 HTML 预览" })
    ).toBeVisible()

    await interaction.click(
      within(assistant).getByRole("button", { name: "查看 HTML 代码" })
    )

    expect(
      within(assistant).queryByRole("region", { name: "交互式 HTML 预览" })
    ).toBeNull()
    expect(
      within(assistant).getByText(/Preview me/u, { selector: "code" })
    ).toBeVisible()
  })

  it("expands the assistant message container for inline HTML code previews", async () => {
    const interaction = userEvent.setup()
    const html = [
      '<div id="needs-input">',
      "  <p>发现重复 Task，需要教师决定</p>",
      "</div>",
      '<form id="decision-form">',
      '  <button type="button">继续创建</button>',
      "</form>",
    ].join("\n")

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "assistant"
              ? {
                  ...message,
                  content: html,
                }
              : message
          ),
        }}
        onDownload={vi.fn()}
      />
    )

    const assistant = screen.getByRole("article", { name: "助手回复" })
    await interaction.click(
      within(assistant).getByRole("button", { name: "预览 HTML 代码" })
    )

    const previewCard = within(assistant).getByRole("region", {
      name: "交互式 HTML 预览",
    })
    expect(previewCard.closest(".message-content")).toHaveClass("w-full")
  })

  it("removes trailing blank lines from the displayed user message", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "user"
              ? { ...message, content: "第一行\n第二行\n\n\n   " }
              : message
          ),
        }}
        onDownload={vi.fn()}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    expect(userMessage.querySelector("p")?.textContent).toBe("第一行\n第二行")
  })

  it("renders presentation selections as annotation cards without exposing model context", async () => {
    const interaction = userEvent.setup()
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue()
    const onPreviewPresentation = vi.fn()
    const presentationFile = {
      id: "70000000-0000-4000-8000-000000000001",
      name: "AI 入门.pptx",
      mime_type:
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      kind: "artifact" as const,
      turn_id: "turn-1",
      download_available: true,
      size: 0,
    }
    const internalPrompt =
      "用户要求：改为英文\n\n元素定位：shape-7\n\n选中内容：生成式 AI"

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          artifacts: [presentationFile],
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "user"
              ? {
                  ...message,
                  content: internalPrompt,
                  display: {
                    kind: "presentation_annotation" as const,
                    file_id: presentationFile.id,
                    file_name: presentationFile.name,
                    annotations: [
                      {
                        request: "改为英文",
                        slide_number: 1,
                        selection_count: 1,
                      },
                      {
                        request: "加粗副标题",
                        slide_number: 2,
                        selection_count: 1,
                      },
                    ],
                    annotation_count: 2,
                  },
                }
              : message
          ),
        }}
        onDownload={vi.fn()}
        onPreviewPresentation={onPreviewPresentation}
        onRegenerateMessage={vi.fn().mockResolvedValue(undefined)}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    const annotation = within(userMessage).getByRole("region", {
      name: "演示文稿注释：AI 入门.pptx",
    })
    const annotationTrigger = within(annotation).getByRole("button", {
      name: "2 条注释",
    })
    expect(annotationTrigger).toBeVisible()
    expect(screen.queryByText("改为英文")).not.toBeInTheDocument()
    expect(screen.queryByText(/元素定位|选中内容|shape-7/u)).toBeNull()
    expect(userMessage.innerHTML).not.toMatch(/元素定位|选中内容|shape-7/u)
    expect(
      within(userMessage).queryByRole("button", { name: "编辑消息" })
    ).toBeNull()

    await interaction.hover(annotationTrigger)
    const annotationRequest = await screen.findByText("改为英文")
    expect(annotationRequest).toBeVisible()
    expect(screen.getByText("加粗副标题")).toBeVisible()
    expect(screen.getByText("第 1 张幻灯片 · 1 个元素")).toBeVisible()
    expect(screen.getByText("第 2 张幻灯片 · 1 个元素")).toBeVisible()
    const annotationHoverCard = annotationRequest.closest(
      '[data-slot="hover-card-content"]'
    )
    if (!(annotationHoverCard instanceof HTMLElement)) {
      throw new Error("Missing annotation hover card")
    }
    expect(annotationHoverCard).toHaveClass(
      "rounded-xl",
      "border-[var(--app-border)]",
      "shadow-md"
    )
    expect(annotationHoverCard).not.toHaveClass(
      "shadow-lg",
      "border-border",
      "shadow-[var(--app-hover-card-shadow)]"
    )
    const previewButton = within(annotationHoverCard).getByRole("button", {
      name: "预览演示文稿 AI 入门.pptx",
    })
    expect(
      previewButton.querySelector('[data-file-icon-kind="powerpoint"]')
    ).not.toBeNull()

    await interaction.click(previewButton)
    expect(onPreviewPresentation).toHaveBeenCalledWith(presentationFile)

    await interaction.click(
      within(userMessage).getByRole("button", { name: "复制消息" })
    )
    expect(writeText).toHaveBeenCalledWith("1. 改为英文\n2. 加粗副标题")
  })

  it("renders a Word selection with the shared annotation card and reopens its document", async () => {
    const interaction = userEvent.setup()
    const onPreviewOfficeDocument = vi.fn()
    const wordFile = {
      id: "70000000-0000-4000-8000-000000000002",
      name: "项目建议书.docx",
      mime_type:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      kind: "artifact" as const,
      turn_id: "turn-1",
      download_available: true,
      size: 0,
    }

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          artifacts: [wordFile],
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "user"
              ? {
                  ...message,
                  content: "internal Word locator context",
                  display: {
                    kind: "word_annotation" as const,
                    file_id: wordFile.id,
                    file_name: wordFile.name,
                    annotations: [
                      {
                        request: "把标题改成蓝色",
                        selection_type: "text" as const,
                        paragraph_number: 2,
                        page_number: 1,
                        selection_count: 1 as const,
                      },
                    ],
                    annotation_count: 1 as const,
                  },
                }
              : message
          ),
        }}
        onDownload={vi.fn()}
        onPreviewOfficeDocument={onPreviewOfficeDocument}
      />
    )

    const annotation = screen.getByRole("region", {
      name: "文档注释：项目建议书.docx",
    })
    const annotationTrigger = within(annotation).getByRole("button", {
      name: "1 条注释",
    })
    expect(screen.queryByText("把标题改成蓝色")).not.toBeInTheDocument()
    expect(
      screen.queryByText("internal Word locator context")
    ).not.toBeInTheDocument()

    await interaction.hover(annotationTrigger)
    const annotationRequest = await screen.findByText("把标题改成蓝色")
    expect(annotationRequest).toBeVisible()
    const annotationHoverCard = annotationRequest.closest(
      '[data-slot="hover-card-content"]'
    )
    if (!(annotationHoverCard instanceof HTMLElement)) {
      throw new Error("Missing annotation hover card")
    }
    const previewButton = within(annotationHoverCard).getByRole("button", {
      name: "预览文档 项目建议书.docx",
    })
    expect(
      previewButton.querySelector('[data-file-icon-kind="word"]')
    ).not.toBeNull()

    await interaction.click(previewButton)
    expect(onPreviewOfficeDocument).toHaveBeenCalledWith(wordFile)
  })

  it("renders an HTML selection with the shared annotation card and reopens its document", async () => {
    const interaction = userEvent.setup()
    const onPreviewOfficeDocument = vi.fn()
    const htmlFile = {
      id: "70000000-0000-4000-8000-000000000003",
      name: "landing.html",
      mime_type: "text/html",
      kind: "artifact" as const,
      turn_id: "turn-1",
      download_available: true,
      size: 0,
    }

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          artifacts: [htmlFile],
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "user"
              ? {
                  ...message,
                  content: "internal HTML selector context",
                  display: {
                    kind: "html_annotation" as const,
                    file_id: htmlFile.id,
                    file_name: htmlFile.name,
                    annotations: [
                      {
                        request: "把标题改为英文",
                        selection_count: 1,
                      },
                    ],
                    annotation_count: 1 as const,
                  },
                }
              : message
          ),
        }}
        onDownload={vi.fn()}
        onPreviewOfficeDocument={onPreviewOfficeDocument}
      />
    )

    const annotation = screen.getByRole("region", {
      name: "HTML 注释：landing.html",
    })
    const annotationTrigger = within(annotation).getByRole("button", {
      name: "1 条注释",
    })
    expect(screen.queryByText("把标题改为英文")).not.toBeInTheDocument()
    expect(screen.queryByText("internal HTML selector context")).toBeNull()

    await interaction.hover(annotationTrigger)
    const annotationRequest = await screen.findByText("把标题改为英文")
    const annotationHoverCard = annotationRequest.closest(
      '[data-slot="hover-card-content"]'
    )
    if (!(annotationHoverCard instanceof HTMLElement)) {
      throw new Error("Missing annotation hover card")
    }
    const previewButton = within(annotationHoverCard).getByRole("button", {
      name: "预览 HTML 文档 landing.html",
    })
    expect(
      previewButton.querySelector('[data-file-icon-kind="code"]')
    ).not.toBeNull()

    await interaction.click(previewButton)
    expect(onPreviewOfficeDocument).toHaveBeenCalledWith(htmlFile)
  })

  it("renders sent images and files above the user text card and opens image preview", async () => {
    const imageAttachment = {
      id: "attachment-image-1",
      name: "界面参考.png",
      mime_type: "image/png",
      size: 12_345,
      kind: "attachment" as const,
      status: "bound",
      turn_id: "turn-1",
      download_available: false,
    }
    const fileAttachment = {
      id: "attachment-file-1",
      name: "EdTech出差费用明细表.xlsx",
      mime_type:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      size: 54_321,
      kind: "attachment" as const,
      status: "bound",
      turn_id: "turn-1",
      download_available: false,
    }
    const loadAttachmentPreview = vi.fn(
      async () => new Blob(["image"], { type: "image/png" })
    )
    const onPreviewOfficeDocument = vi.fn()
    const onPreviewImage = vi.fn()

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "user"
              ? {
                  ...message,
                  attachments: [imageAttachment, fileAttachment],
                }
              : message
          ),
        }}
        loadAttachmentPreview={loadAttachmentPreview}
        onPreviewOfficeDocument={onPreviewOfficeDocument}
        onPreviewImage={onPreviewImage}
        onDownload={vi.fn()}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    const attachmentGroup = userMessage.querySelector<HTMLElement>(
      ".user-message-attachments"
    )
    const textCard = userMessage.querySelector<HTMLElement>(".user-message")
    const filePill = userMessage.querySelector<HTMLElement>(
      ".user-message-file-attachment"
    )

    expect(attachmentGroup).not.toBeNull()
    expect(textCard).not.toBeNull()
    expect(filePill).toHaveTextContent("EdTech出差费用明细表.xlsx")
    expect(filePill).toHaveClass(
      "user-message-resource-chip",
      "user-message-file-attachment-previewable"
    )
    expect(textCard).not.toContainElement(filePill)
    expect(
      attachmentGroup!.compareDocumentPosition(textCard!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(filePill).not.toHaveTextContent("54.3")
    expect(filePill).not.toHaveTextContent("2026")
    expect(
      within(userMessage).queryByRole("button", {
        name: /查看全部 \d+ 个附件/u,
      })
    ).not.toBeInTheDocument()

    const filePreviewButton = within(userMessage).getByRole("button", {
      name: "预览文档 EdTech出差费用明细表.xlsx",
    })
    expect(
      filePreviewButton.querySelector('[data-file-icon-kind="excel"]')
    ).not.toBeNull()
    await userEvent.click(filePreviewButton)
    expect(onPreviewOfficeDocument).toHaveBeenCalledWith(fileAttachment)

    const previewButton = await screen.findByRole("button", {
      name: "预览图片 界面参考.png",
    })
    expect(loadAttachmentPreview).toHaveBeenCalledOnce()
    expect(
      screen.queryByRole("button", { name: "移除附件 界面参考.png" })
    ).not.toBeInTheDocument()

    await userEvent.click(previewButton)
    expect(onPreviewImage).toHaveBeenCalledWith({
      id: imageAttachment.id,
      name: imageAttachment.name,
      src: "blob:sent-image",
      alt: imageAttachment.name,
      downloadable: true,
    })
    expect(onPreviewOfficeDocument).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("collapses sent user-message attachments after the first two and reveals the complete list on hover", async () => {
    const interaction = userEvent.setup()
    const attachments = [
      "候选人一.pdf",
      "候选人二.pdf",
      "候选人三.pdf",
      "候选人四.pdf",
    ].map((name, index) => ({
      id: `sent-attachment-${index + 1}`,
      name,
      mime_type: "application/pdf",
      size: 8_192 + index,
      kind: "attachment" as const,
      status: "bound",
      turn_id: "turn-1",
      download_available: false,
    }))

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "user" ? { ...message, attachments } : message
          ),
        }}
        onDownload={vi.fn()}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    expect(within(userMessage).getByText("候选人一.pdf")).toBeVisible()
    expect(within(userMessage).getByText("候选人二.pdf")).toBeVisible()
    expect(screen.queryByText("候选人三.pdf")).not.toBeInTheDocument()
    expect(screen.queryByText("候选人四.pdf")).not.toBeInTheDocument()

    const overflowTrigger = within(userMessage).getByRole("button", {
      name: "查看全部 4 个附件",
    })
    expect(overflowTrigger).toHaveTextContent("+2")

    await interaction.hover(overflowTrigger)
    const completeList = await screen.findByLabelText("全部附件（4）")
    for (const attachment of attachments) {
      expect(within(completeList).getByText(attachment.name)).toBeVisible()
    }
  })

  it("does not render an empty user text card for an attachment-only message", async () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "user"
              ? {
                  ...message,
                  content: "   \n",
                  attachments: [
                    {
                      id: "attachment-file-1",
                      name: "需求说明.docx",
                      mime_type:
                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                      size: 8_192,
                      kind: "attachment" as const,
                      status: "bound",
                      turn_id: "turn-1",
                      download_available: false,
                    },
                  ],
                }
              : message
          ),
        }}
        onDownload={vi.fn()}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    expect(
      userMessage.querySelector<HTMLElement>(".user-message-file-attachment")
    ).toHaveTextContent("需求说明.docx")
    expect(userMessage.querySelector(".user-message")).toBeNull()
  })

  it("keeps a live processing header while filtering streamed reasoning content", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T08:00:05.000Z"))

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            {
              id: "message-user-1",
              role: "user",
              turn_id: "turn-1",
              content: "请给出处理结果",
            },
            {
              id: "streaming-assistant",
              role: "assistant",
              turn_id: "turn-1",
              content: "正在生成回复",
              created_at: "2026-07-11T08:00:03.000Z",
              streaming: true,
            },
          ],
          turns: [
            {
              id: "turn-1",
              status: "running",
              started_at: "2026-07-11T08:00:00.000Z",
              completed_at: null,
            },
          ],
          running_turn: {
            id: "turn-1",
            status: "running",
            started_at: "2026-07-11T08:00:00.000Z",
            completed_at: null,
          },
        }}
        liveReasoningSummaries={{
          current: {
            itemId: "reasoning-1",
            turnId: "turn-1",
            summaryIndex: 0,
            text: "**Evaluating** test timing\n\n- reliability",
            createdAt: "2026-07-11T08:00:04.000Z",
            sequence: 6,
          },
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    const processingStatus = within(summary).getByText("正在处理", {
      exact: true,
    })
    const duration = within(summary).getByText("2s", { exact: true })
    expect(processingStatus).toBeVisible()
    expect(processingStatus.parentElement).not.toHaveClass("shimmer")
    expect(processingStatus.parentElement).toBe(duration.parentElement)
    expect(within(summary).queryByText("正在思考", { exact: true })).toBeNull()
    expect(duration.parentElement).toHaveClass("turn-summary-marker-content")
    expect(summary.querySelector(".turn-summary-chevron")).toBeNull()
    expect(within(summary).queryByText("执行中", { exact: true })).toBeNull()
    expect(duration).toBeVisible()
    const liveCommentary = within(summary)
      .getByText("正在生成回复")
      .closest(".process-commentary")
    expect(liveCommentary).toBeVisible()
    expect(liveCommentary).toHaveAttribute("data-final-answer-visible", "false")
    expect(liveCommentary).toHaveAttribute("data-running", "true")
    expect(liveCommentary).toHaveAttribute("aria-busy", "true")
    expect(liveCommentary).not.toHaveClass("shimmer")
    expect(
      liveCommentary?.querySelector(".assistant-markdown.shimmer")
    ).toBeNull()
    expect(
      liveCommentary?.querySelector(".assistant-markdown .shimmer")
    ).toBeNull()
    expect(screen.queryByRole("article", { name: "助手回复" })).toBeNull()
    expect(
      within(summary).queryByText("Evaluating", { exact: true })
    ).toBeNull()
    expect(within(summary).queryByText("思考内容")).toBeNull()
    expect(summary.querySelector(".reasoning-activity-row")).toBeNull()
  })

  it("marks only the initiating user message of a Goal turn", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            {
              id: "message-user-goal-start",
              role: "user",
              turn_id: "turn-goal",
              content: "制作产品发布演示文稿",
            },
            {
              id: "message-user-goal-follow-up",
              role: "user",
              turn_id: "turn-goal",
              content: "补充品牌色要求",
            },
            {
              id: "message-user-normal",
              role: "user",
              turn_id: "turn-normal",
              content: "解释这段代码",
            },
          ],
          turns: [
            {
              id: "turn-goal",
              status: "completed",
              task_kind: "goal",
              started_at: "2026-08-06T08:00:00.000Z",
              completed_at: "2026-08-06T08:00:10.000Z",
            },
            {
              id: "turn-normal",
              status: "completed",
              task_kind: "turn",
              started_at: "2026-08-06T08:01:00.000Z",
              completed_at: "2026-08-06T08:01:10.000Z",
            },
          ],
          running_turn: null,
        }}
        onDownload={vi.fn()}
      />
    )

    const goalMessage = screen
      .getByText("制作产品发布演示文稿")
      .closest("article")
    const followUpMessage = screen
      .getByText("补充品牌色要求")
      .closest("article")
    const normalMessage = screen.getByText("解释这段代码").closest("article")

    expect(goalMessage).not.toBeNull()
    expect(
      within(goalMessage as HTMLElement).getByText("目标", {
        selector: ".user-message-goal-indicator-label",
      })
    ).toBeVisible()
    const goalIcon = goalMessage?.querySelector(
      ".user-message-goal-indicator-icon"
    )
    expect(goalIcon).toBeVisible()
    expect(goalIcon).toHaveClass("lucide-goal")
    expect(
      followUpMessage?.querySelector(".user-message-goal-indicator")
    ).toBeNull()
    expect(
      normalMessage?.querySelector(".user-message-goal-indicator")
    ).toBeNull()
  })

  it("uses the same native Goal clock for the live processing duration", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-08-06T08:00:24.000Z"))

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          goal: {
            thread_id: "codex-thread-goal",
            objective: "帮我制作一个介绍 AI 发展的 PPT",
            status: "active",
            token_budget: null,
            tokens_used: 12_000,
            time_used_seconds: 24,
            created_at: "2026-08-06T08:00:00.000Z",
            updated_at: "2026-08-06T08:00:24.000Z",
          },
          messages: [
            {
              id: "message-user-goal",
              role: "user",
              turn_id: "turn-goal",
              content: "帮我制作一个介绍 AI 发展的 PPT",
            },
            {
              id: "streaming-goal-assistant",
              role: "assistant",
              turn_id: "turn-goal",
              content: "正在制作演示文稿",
              created_at: "2026-08-06T08:00:16.000Z",
              streaming: true,
            },
          ],
          turns: [
            {
              id: "turn-goal",
              status: "running",
              task_kind: "goal",
              started_at: "2026-08-06T08:00:00.000Z",
              completed_at: null,
            },
          ],
          running_turn: {
            id: "turn-goal",
            status: "running",
            task_kind: "goal",
            started_at: "2026-08-06T08:00:00.000Z",
            completed_at: null,
          },
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-goal")
    expect(within(summary).getByText("24s", { exact: true })).toBeVisible()

    act(() => vi.advanceTimersByTime(2_000))

    expect(within(summary).getByText("26s", { exact: true })).toBeVisible()
  })

  it("keeps timing a running turn while another task is open", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T08:00:00.000Z"))

    const runningTurn = {
      id: "turn-switch-timer",
      status: "running" as const,
      started_at: "2026-07-11T07:59:30.000Z",
      completed_at: null,
    }
    const conversation = {
      ...completedConversation,
      messages: [
        {
          id: "message-user-switch-timer",
          role: "user" as const,
          turn_id: runningTurn.id,
          content: "继续处理任务",
        },
        {
          id: "message-assistant-switch-timer",
          role: "assistant" as const,
          turn_id: runningTurn.id,
          phase: "commentary" as const,
          content: "正在持续处理",
          streaming: true,
        },
      ],
      turns: [runningTurn],
      running_turn: runningTurn,
    }

    const firstView = render(
      <ConversationThread conversation={conversation} onDownload={vi.fn()} />
    )

    act(() => vi.advanceTimersByTime(0))
    act(() => vi.advanceTimersByTime(2_000))
    expect(screen.getByText("2s", { exact: true })).toBeVisible()

    firstView.unmount()
    act(() => vi.advanceTimersByTime(5_000))

    render(
      <ConversationThread conversation={conversation} onDownload={vi.fn()} />
    )

    expect(screen.getByText("7s", { exact: true })).toBeVisible()
  })

  it("keeps the completed processing duration after switching away and back", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T08:00:00.000Z"))

    const turnId = "turn-completed-switch-timer"
    const runningTurn = {
      id: turnId,
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
      completed_at: null,
    }
    const userMessage = {
      id: "message-user-completed-switch-timer",
      role: "user" as const,
      turn_id: turnId,
      content: "继续处理任务",
    }
    const liveAssistantMessage = {
      id: "message-assistant-completed-switch-timer",
      role: "assistant" as const,
      turn_id: turnId,
      phase: "commentary" as const,
      content: "正在持续处理",
      streaming: true,
    }
    const runningConversation = {
      ...completedConversation,
      messages: [userMessage, liveAssistantMessage],
      turns: [runningTurn],
      running_turn: runningTurn,
    }

    const firstView = render(
      <ConversationThread
        conversation={runningConversation}
        onDownload={vi.fn()}
      />
    )

    act(() => vi.advanceTimersByTime(0))
    act(() => vi.advanceTimersByTime(7_000))
    expect(screen.getByText("7s", { exact: true })).toBeVisible()

    const completedTurn = {
      ...runningTurn,
      status: "completed" as const,
      completed_at: "2026-07-11T08:00:07.000Z",
    }
    const completedConversationAfterReload = {
      ...runningConversation,
      messages: [
        userMessage,
        {
          ...liveAssistantMessage,
          created_at: "2026-07-11T08:00:05.000Z",
          streaming: false,
        },
      ],
      turns: [completedTurn],
      running_turn: null,
    }

    firstView.unmount()
    render(
      <ConversationThread
        conversation={completedConversationAfterReload}
        onDownload={vi.fn()}
      />
    )

    expect(screen.getByText("7s", { exact: true })).toBeVisible()
  })

  it("keeps running tool activity expanded until the turn finishes", async () => {
    const interaction = userEvent.setup()
    const runningTurn = {
      id: "turn-1",
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
      completed_at: null,
    }
    const completedTurn = {
      id: "turn-1",
      status: "completed" as const,
      started_at: "2026-07-11T08:00:00.000Z",
      completed_at: "2026-07-11T08:00:05.000Z",
    }
    const userMessage = completedConversation.messages!.find(
      (message) => message.role === "user"
    )!
    const commentaryMessage = {
      id: "message-commentary",
      role: "assistant" as const,
      turn_id: "turn-1",
      phase: "commentary" as const,
      content: "正在整理执行结果",
      created_at: "2026-07-11T08:00:02.000Z",
      streaming: true,
    }
    const { rerender } = render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [userMessage, commentaryMessage],
          turns: [runningTurn],
          running_turn: runningTurn,
          events: [
            nativeLifecycleEvent({
              id: "command-running",
              itemId: "command-running",
              sequence: 3,
              method: "item/started",
              status: "inProgress",
              command: "pnpm test",
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    let summary = screen.getByTestId("turn-summary-turn-1")
    expect(
      within(summary).queryByRole("button", { name: "展开中间过程" })
    ).toBeNull()
    expect(
      within(summary).queryByRole("button", { name: "收起中间过程" })
    ).toBeNull()
    expect(within(summary).getByText("正在整理执行结果")).toBeVisible()
    expect(within(summary).getByText("正在运行一个命令")).toBeVisible()

    rerender(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            userMessage,
            commentaryMessage,
            {
              id: "message-final",
              role: "assistant",
              turn_id: "turn-1",
              phase: "final_answer",
              content: "最终内容已开始输出",
              created_at: "2026-07-11T08:00:03.000Z",
              event_sequence_no: 4,
              streaming: true,
            },
          ],
          turns: [runningTurn],
          running_turn: runningTurn,
          events: [
            nativeLifecycleEvent({
              id: "command-running",
              itemId: "command-running",
              sequence: 3,
              method: "item/started",
              status: "inProgress",
              command: "pnpm test",
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    summary = screen.getByTestId("turn-summary-turn-1")
    expect(
      within(summary).queryByRole("button", { name: "展开中间过程" })
    ).toBeNull()
    expect(
      within(summary).queryByRole("button", { name: "收起中间过程" })
    ).toBeNull()
    expect(within(summary).getByText("正在整理执行结果")).toBeVisible()
    expect(within(summary).getByText("正在运行一个命令")).toBeVisible()
    expect(
      within(screen.getByRole("article", { name: "助手回复" })).getByText(
        "最终内容已开始输出"
      )
    ).toBeVisible()

    rerender(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            userMessage,
            commentaryMessage,
            {
              id: "message-final",
              role: "assistant",
              turn_id: "turn-1",
              phase: "final_answer",
              content: "最终内容已开始输出",
              created_at: "2026-07-11T08:00:03.000Z",
              event_sequence_no: 4,
              streaming: false,
            },
          ],
          turns: [runningTurn],
          running_turn: runningTurn,
          events: [
            nativeLifecycleEvent({
              id: "command-running",
              itemId: "command-running",
              sequence: 3,
              method: "item/started",
              status: "inProgress",
              command: "pnpm test",
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    summary = screen.getByTestId("turn-summary-turn-1")
    expect(
      within(summary).getByRole("button", { name: "收起中间过程" })
    ).toHaveAttribute("aria-expanded", "true")
    expect(within(summary).getByText("正在整理执行结果")).toBeVisible()
    expect(within(summary).getByText("正在运行一个命令")).toBeVisible()
    expect(
      within(screen.getByRole("article", { name: "助手回复" })).getByText(
        "最终内容已开始输出"
      )
    ).toBeVisible()

    rerender(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            userMessage,
            commentaryMessage,
            {
              id: "message-final",
              role: "assistant",
              turn_id: "turn-1",
              phase: "final_answer",
              content: "最终内容已开始输出",
              created_at: "2026-07-11T08:00:03.000Z",
              event_sequence_no: 4,
              streaming: false,
            },
          ],
          turns: [completedTurn],
          running_turn: null,
          events: [
            nativeLifecycleEvent({
              id: "command-completed",
              itemId: "command-running",
              sequence: 3,
              method: "item/completed",
              status: "completed",
              command: "pnpm test",
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    summary = screen.getByTestId("turn-summary-turn-1")
    const trigger = within(summary).getByRole("button", {
      name: "展开中间过程",
    })
    expect(trigger).toHaveAttribute("aria-expanded", "false")
    expect(within(summary).queryByText("正在整理执行结果")).toBeNull()
    expect(
      within(screen.getByRole("article", { name: "助手回复" })).getByText(
        "最终内容已开始输出"
      )
    ).toBeVisible()

    await interaction.click(trigger)

    expect(within(summary).getByText("正在整理执行结果")).toBeVisible()
    expect(
      within(summary).getByRole("button", { name: "收起中间过程" })
    ).toHaveAttribute("aria-expanded", "true")
  })

  it.each(["live", "history"])(
    "shows a single completed harness tool in the %s view when both events carry the same action",
    async (source) => {
      const payload = {
        item_id: "harness-tool:call-1",
        action: "using_platform_tool",
      }
      const events = [
        "conversation.tool.started",
        "conversation.tool.completed",
      ].map((type, index) => ({
        id: type,
        type,
        turn_id: "turn-1",
        sequence_no: index + 1,
        created_at: "2026-07-11T08:00:01.000Z",
      }))
      const activities =
        source === "live"
          ? events.map((event) =>
              mapLegacyConversationActivity({ ...event, payload }, event.id)
            )
          : conversationDetailSchema.parse({
              conversation: completedConversation,
              activities: events.map((event) => ({ ...event, ...payload })),
            }).activities
      expect(activities?.[0]?.type).toBe("using_platform_tool")
      render(
        <ConversationThread
          conversation={{ ...completedConversation, activities }}
          onDownload={vi.fn()}
        />
      )

      await userEvent.click(
        screen.getByRole("button", { name: "展开中间过程" })
      )
      expect(screen.queryByText("正在使用平台工具")).toBeNull()
      expect(screen.queryByText("工具调用已完成")).toBeNull()
      const toggle = screen.getByRole("button", {
        name: "展开“调用了一个工具”的详情",
      })
      await userEvent.click(toggle)
      expect(toggle).toHaveAttribute("aria-expanded", "true")
      expect(screen.getByText("平台工具 · 已结束")).toBeVisible()
      expect(screen.queryByText("平台工具 · 已完成")).toBeNull()
    }
  )

  it.each(
    supportedLanguages.flatMap((language) =>
      [
        "model_provider_timeout",
        "model_request_context_exceeded",
        "context_length_exceeded",
        "model_request_image_invalid",
        "model_request_image_timeout",
        "request_body_too_large",
        "model_provider_invalid_request",
      ].map((errorCode) => ({ language, errorCode }))
    )
  )(
    "uses the localized $errorCode on a saved harness turn in $language",
    async ({ language, errorCode }) => {
      await i18n.changeLanguage(language)
      render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            turns: [
              {
                ...completedConversation.turns![0]!,
                status: "failed",
                error_code: errorCode,
                error_message: "private provider response",
              },
            ],
          }}
          onDownload={vi.fn()}
        />
      )
      const summary = screen.getByTestId("turn-summary-turn-1")
      const expand = within(summary).queryByRole("button", { expanded: false })
      if (expand) await userEvent.click(expand)
      expect(
        within(summary).getByText(i18n.t(`errors.modelGateway.${errorCode}`))
      ).toBeVisible()
      expect(screen.queryByText("private provider response")).toBeNull()
    }
  )

  it("quotes only the tail of a partial Codex reply in the requested continuation", async () => {
    const onContinueGeneration = vi.fn()
    const turn = {
      ...completedConversation.turns![0]!,
      status: "failed" as const,
      error_code: "AI_HARNESS_OUTPUT_LIMIT",
    }
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          ai_harness: "codex",
          turns: [turn],
          messages: (completedConversation.messages ?? []).map((message) =>
            message.role === "assistant"
              ? { ...message, content: "首段" + "文".repeat(1024) + "最后一句" }
              : message
          ),
          events: [
            {
              id: "end",
              type: "conversation.status.changed",
              sequence_no: 10,
              turn_id: turn.id,
              created_at: "2026-07-11T08:00:03.250Z",
              payload: {
                turn_status: "failed",
                error_code: turn.error_code,
                can_continue: true,
              },
            },
          ],
        }}
        onDownload={vi.fn()}
        onContinueGeneration={onContinueGeneration}
      />
    )
    await userEvent.click(screen.getByRole("button", { name: "继续生成" }))
    expect(onContinueGeneration).toHaveBeenCalledWith(
      turn.id,
      expect.stringContaining("最后一句")
    )
    expect(onContinueGeneration.mock.calls[0]?.[1]).not.toContain("首段")
  })

  it.each([true, false])(
    "keeps truncated content visible and gates manual continuation on a saved session (%s)",
    async (canContinue) => {
      const onContinueGeneration = vi.fn()
      render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            turns: [
              {
                ...completedConversation.turns![0]!,
                status: "failed",
                error_code: "AI_HARNESS_OUTPUT_LIMIT",
              },
            ],
            events: [
              {
                id: "end",
                type: "conversation.status.changed",
                sequence_no: 10,
                turn_id: "turn-1",
                created_at: "2026-07-11T08:00:03.250Z",
                payload: {
                  turn_status: "failed",
                  error_code: "AI_HARNESS_OUTPUT_LIMIT",
                  can_continue: canContinue,
                },
              },
            ],
          }}
          onDownload={vi.fn()}
          onContinueGeneration={onContinueGeneration}
        />
      )
      expect(screen.getByText(/本次生成已达到长度上限/)).toBeVisible()
      expect(Boolean(screen.queryByText(/你可以继续生成/))).toBe(canContinue)
      expect(screen.getByText("处理完成")).toBeVisible()
      const button = screen.queryByRole("button", { name: "继续生成" })
      expect(onContinueGeneration).not.toHaveBeenCalled()
      if (canContinue) {
        await userEvent.click(button!)
        expect(onContinueGeneration).toHaveBeenCalledWith(
          "turn-1",
          expect.stringContaining("从上次中断的位置继续生成")
        )
      } else expect(button).toBeNull()
    }
  )

  it("keeps the answer visible with a separate artifact delivery warning after refresh", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          turns: [
            {
              ...completedConversation.turns![0]!,
              status: "failed",
              error_code: "ARTIFACT_DELIVERY_FAILED",
              error_message: "private storage path",
            },
          ],
        }}
        onDownload={vi.fn()}
      />
    )
    expect(screen.getByText("处理完成")).toBeVisible()
    expect(screen.getByText(/有文件未能交付/)).toBeVisible()
    expect(screen.queryByText("private storage path")).toBeNull()
  })

  it("distinguishes failed and recovered artifact registration in the live timeline", () => {
    const turn = { ...completedConversation.turns![0]!, status: "running" as const }
    const activities = ["failed", "completed"].flatMap((outcome, index) =>
      ["started", "completed"].map((stage, offset) =>
        mapLegacyConversationActivity(
          {
            type: "conversation.tool." + stage,
            turn_id: turn.id,
            id: String(index * 2 + offset),
            sequence_no: index * 2 + offset + 1,
            created_at: "2026-07-11T08:00:01.000Z",
            payload: {
              item_id: "harness-tool:" + index,
              tool_activity: "artifact",
              action: "registering_artifact",
              ...(offset
                ? {
                    tool_outcome: outcome,
                    ...(index ? {} : { artifact_failure: "resources" }),
                  }
                : { artifact_ref: { key: "a".repeat(64), display_name: "report.html", web_bundle: true } }),
            },
          },
          "fallback"
        )
      )
    )
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [completedConversation.messages![0]!],
          turns: [turn],
          running_turn: turn,
          activities,
        }}
        onDownload={vi.fn()}
      />
    )
    expect(screen.getByText(/report\.html.*网页缺少所需资源/)).toBeVisible()
    expect(screen.getByText(/重新登记成功/)).toBeVisible()
  })

  it("hides untrusted details when a failed harness has only a generic failure code", async () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          turns: [
            {
              ...completedConversation.turns![0]!,
              status: "failed",
              error_code: AI_HARNESS_TURN_FAILED,
              error_message: "private provider response",
            },
          ],
        }}
        onDownload={vi.fn()}
      />
    )
    const summary = screen.getByTestId("turn-summary-turn-1")
    const expand = within(summary).queryByRole("button", { expanded: false })
    if (expand) await userEvent.click(expand)
    expect(screen.getByText(localizedErrorMessage(AI_HARNESS_TURN_FAILED, "zh-CN"))).toBeVisible()
    expect(screen.queryByText("private provider response")).toBeNull()
  })

  it.each(["live", "history"])("renders %s harness calls through the same Codex summary and disclosure", async (source) => {
    const tools = [
      ["read", { type: "commandExecution", commandActions: [{ type: "read", path: "notes.md" }] }],
      ["command", { type: "commandExecution", command: "pnpm test", commandActions: [] }],
      ["command", { type: "commandExecution", command: "pnpm build", commandActions: [] }],
      ["write", { type: "fileChange", changes: [{ kind: { type: "add" }, path: "report.html" }] }],
      ["search", { type: "webSearch", query: "test search" }],
    ] as const
    const events = tools.flatMap(([tool_activity, preview], index) =>
      ["started", "completed"].map((stage, offset) => ({
        type: "conversation.tool." + stage, turn_id: "turn-1", id: "tool-" + index + "-" + stage,
        sequence_no: 2 * index + 1 + offset,
        created_at: "2026-07-11T08:00:01.000Z",
        payload: {
          item_id: "harness-tool:" + index, action: "working_in_workspace", tool_activity,
          ...(offset ? { tool_outcome: "completed" } : { tool_preview: preview }),
        },
      }))
    )
    const activities = source === "live"
      ? events.map(event => mapLegacyConversationActivity(event, event.id))
      : conversationDetailSchema.parse({
        conversation: completedConversation,
        activities: events.map(({ payload, ...event }) => ({ ...event, ...payload })),
      }).activities
    render(<ConversationThread conversation={{...completedConversation, activities}} onDownload={vi.fn()} />)
    await userEvent.click(screen.getByRole("button", {name: "展开中间过程"}))
    const summary = screen.getByTestId("turn-summary-turn-1")
    const title = "编辑了一个文件 读取文件 已运行 2 条命令 已搜索网页"
    expect(summary.querySelectorAll(".native-activity-item")).toHaveLength(1)
    expect(summary.querySelector('[data-native-activity-icon="file-edit"]')).not.toBeNull()
    const toggle = within(summary).getByRole("button", {name: "展开“" + title + "”的详情"})
    expect(screen.queryByText("pnpm test")).toBeNull()
    await userEvent.click(toggle)
    for (const detail of ["notes.md", "pnpm test", "pnpm build", "report.html", "test search"]) {
      expect(within(summary).getByText(detail)).toBeVisible()
    }
    expect(within(summary).queryByText(/次操作|毫秒|08:00:01/)).toBeNull()
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute("aria-expanded","false")
  })

  it("updates the same open thinking row and keeps the public summary separate when display is disabled", async () => {
    const turn = {
      ...completedConversation.turns![0]!,
      status: "running" as const,
      completed_at: null,
    }
    const snapshot = (index: number, text: string, streaming: boolean) => ({
      id: "activity-" + index,
      turn_id: turn.id,
      type: "conversation.harness.activity",
      sequence_no: index,
      created_at: "2026-07-11T08:00:03.000Z",
      payload: {
        schema_version: 1, kind: "reasoning", index, item_id: "thought",
        text, streaming, summary: streaming ? "Checking files" : "Files checked",
      },
    })
    const first = snapshot(1, "First line", true)
    const next = snapshot(2, "First line\nSecond line", true)
    const last = snapshot(3, "First line\nSecond line\nDone", false)
    const thread = (events: ReturnType<typeof snapshot>[], showReasoning = true) => (
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: completedConversation.messages!.slice(0, 1),
          turns: [turn],
          running_turn: turn,
          events,
        }}
        showReasoning={showReasoning}
        onDownload={vi.fn()}
      />
    )
    const { container, rerender } = render(thread([first]))
    await userEvent.click(screen.getByText("First line"))
    rerender(thread([first, next]))
    expect(container.querySelectorAll(".reasoning-activity-row")).toHaveLength(1)
    expect(screen.getByRole("region", { name: "思考内容" })).toHaveTextContent(
      /First line.*Second line/
    )
    rerender(thread([first, last], false))
    expect(container.querySelector(".reasoning-activity-row")).toBeNull()
    expect(screen.queryByText(/First line/)).toBeNull()
    expect(screen.getByText("Files checked")).toBeVisible()
  })

  it.each(["codex", "pi", "dsh", "claude", "ai-sdk"] as const)(
    "keeps %s reasoning, commentary and commands in order on the live timeline and after reload",
    async (ai_harness) => {
      const turn = {
        ...completedConversation.turns![0]!,
        status: "running" as const,
        completed_at: null,
      }
      const activity = (index: number, payload: Record<string, unknown>) => ({
        id: "activity-" + index,
        turn_id: turn.id,
        type: "conversation.harness.activity",
        sequence_no: index,
        created_at: "2026-07-11T08:00:03.000Z",
        payload: { schema_version: 1, index, ...payload },
      })
      const events = [
        activity(1, {
          kind: "plan",
          plan: [{ step: "检查环境", status: "completed" }],
        }),
        activity(2, {
          kind: "reasoning",
          item_id: "thought-2",
          streaming: false,
          text: "准备工作\n先看依赖",
        }),
        activity(3, {
          kind: "commentary",
          item_id: "progress",
          text: "现在检查 **依赖列表**。",
        }),
        activity(6, {
          kind: "reasoning",
          item_id: "thought-6",
          streaming: false,
          text: "再运行测试",
        }),
      ]
      const activities = [4, 7].flatMap((sequence) =>
        ["started", "completed"].map((stage, offset) =>
          mapLegacyConversationActivity(
            {
              type: "conversation.tool." + stage,
              id: "tool-" + sequence + stage,
              turn_id: turn.id,
              sequence_no: sequence + offset,
              created_at: "2026-07-11T08:00:03.000Z",
              payload: {
                item_id: "harness-tool:" + sequence,
                action: "working_in_workspace",
                tool_activity: "command",
                ...(offset
                  ? { tool_outcome: "completed" }
                  : {
                      tool_preview: {
                        type: "commandExecution",
                        command: sequence === 4 ? "pnpm list" : "pnpm test",
                        commandActions: [],
                      },
                    }),
              },
            },
            "fallback"
          )
        )
      )
      const running = {
        ...completedConversation,
        ai_harness,
        messages: completedConversation.messages!.slice(0, 1),
        turns: [turn],
        running_turn: turn,
        events: [...events, ...events],
        activities,
      }
      const { rerender } = render(
        <ConversationThread
          conversation={running}
          showReasoning
          onDownload={vi.fn()}
        />
      )
      const summary = screen.getByTestId("turn-summary-turn-1")
      expect(summary).toHaveTextContent(
        /先看依赖.*依赖列表.*运行了一个命令.*再运行测试.*运行了一个命令.*正在思考/
      )
      expect(screen.getByText("依赖列表").tagName).toBe("STRONG")
      expect(summary.querySelectorAll(".reasoning-activity")).toHaveLength(2)
      expect(summary.querySelectorAll(".process-commentary")).toHaveLength(1)
      const buttons = within(summary).getAllByRole("button", {
        name: "展开“运行了一个命令”的详情",
      })
      await userEvent.click(buttons[1]!)
      expect(screen.getByText("pnpm test")).toBeVisible()
      expect(screen.queryByText("pnpm list")).toBeNull()
      rerender(
        <ConversationThread conversation={running} onDownload={vi.fn()} />
      )
      expect(screen.queryByText("再运行测试")).toBeNull()
      expect(screen.getByText("已运行 2 条命令")).toBeVisible()
      expect(screen.getByText("pnpm list")).toBeVisible()
      expect(screen.getByText("pnpm test")).toBeVisible()
      rerender(
        <ConversationThread
          conversation={{
            ...completedConversation,
            ai_harness,
            events,
            activities,
          }}
          showReasoning
          onDownload={vi.fn()}
        />
      )
      expect(screen.queryByText("正在思考")).toBeNull()
      await userEvent.click(
        screen.getByRole("button", { name: "展开中间过程" })
      )
      expect(screen.getByText("检查环境")).toBeVisible()
      expect(screen.getByText("准备工作")).toBeVisible()
      expect(screen.getAllByText("依赖列表")).toHaveLength(1)
      expect(screen.getAllByText("运行了一个命令")).toHaveLength(2)
    }
  )

  it("groups adjacent calls across steps and keeps a failure next to its command", () => {
    const turn = {
      ...completedConversation.turns![0]!,
      status: "running" as const,
      completed_at: null,
    }
    const activities = [1, 1, 2].flatMap((step, index) =>
      ["started", "completed"].map((stage, offset) =>
        mapLegacyConversationActivity(
          {
            type: "conversation.tool." + stage,
            turn_id: turn.id,
            id: index + stage,
            sequence_no: 2 * index + offset + 1,
            created_at: "2026-07-11T08:00:03.000Z",
            payload: {
              item_id: "harness-tool:" + index,
              action: "working_in_workspace",
              tool_activity: "command",
              ...(offset
                ? { tool_outcome: index === 1 ? "failed" : "completed" }
                : {
                    tool_step: step,
                    tool_preview: {
                      type: "commandExecution",
                      command: "echo " + index,
                      commandActions: [],
                    },
                  }),
            },
          },
          "fallback"
        )
      )
    )
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: completedConversation.messages!.slice(0, 1),
          turns: [turn],
          running_turn: turn,
          activities,
        }}
        onDownload={vi.fn()}
      />
    )
    expect(screen.queryByText("运行了一个命令")).toBeNull()
    fireEvent.click(
      screen.getByRole("button", { name: "展开“已运行 3 条命令”的详情" })
    )
    const rows = within(
      screen.getByTestId("turn-summary-turn-1")
    ).getAllByRole("listitem")
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent("echo 0")
    expect(rows[1]).toHaveTextContent(/失败.*echo 1/)
    expect(rows[2]).toHaveTextContent("echo 2")
    expect(screen.getByText("正在思考")).toBeVisible()
  })

  it.each(["live", "history"])(
    "includes a named integration in the adjacent %s tool summary",
    async (source) => {
      const event = {
        id: "used-integration",
        type: "conversation.capability.used",
        turn_id: "turn-1",
        sequence_no: 1,
        created_at: "2026-07-11T08:00:01.000Z",
        payload: { capability_type: "plugin", name: "Video Understanding" },
      }
      const activities =
        source === "live"
          ? [mapLegacyConversationActivity(event, event.id)]
          : conversationDetailSchema.parse({
              conversation: completedConversation,
              activities: [{ ...event, capability_name: event.payload.name }],
            }).activities
      render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            activities,
            events: [2, 3].map((sequence) =>
              nativeLifecycleEvent({
                id: "command-event-" + sequence,
                itemId: "command-" + sequence,
                sequence,
                method: "item/completed",
                status: "completed",
                command: "echo " + sequence,
              })
            ),
          }}
          defaultActivityOpen
          onDownload={vi.fn()}
        />
      )
      const summary = screen.getByTestId("turn-summary-turn-1")
      expect(summary.querySelectorAll(".activity-item")).toHaveLength(1)
      await userEvent.click(
        within(summary).getByText("已使用 Video Understanding 已运行 2 条命令")
      )
      expect(summary).toHaveTextContent(/Video Understanding.*echo 2.*echo 3/)
    }
  )

  it("counts adjacent image views in a separate disclosure between command groups after reload", async () => {
    const command = (sequence: number) =>
      nativeLifecycleEvent({
        id: "command-event-" + sequence,
        itemId: "command-" + sequence,
        sequence,
        method: "item/completed",
        status: "completed",
        command: "echo " + sequence,
      })
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          events: [
            command(1),
            command(2),
            ...[3, 4].map((sequence) =>
              nativeItemLifecycleEvent({
                id: "image-event-" + sequence,
                sequence,
                method: "item/completed",
                item: {
                  id: "image-" + sequence,
                  type: "imageView",
                  path: "$WORKSPACE/page-" + sequence + ".png",
                },
              })
            ),
            command(5),
          ],
        }}
        onDownload={vi.fn()}
      />
    )
    await userEvent.click(screen.getByRole("button", { name: "展开中间过程" }))
    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(summary).toHaveTextContent(
      /已运行 2 条命令.*已查看 2 张图像.*运行了一个命令/
    )
    await userEvent.click(
      within(summary).getByRole("button", {
        name: "展开“已查看 2 张图像”的详情",
      })
    )
    expect(summary).not.toHaveTextContent(/路径|page-[34]\.png/)
    expect(summary).toHaveTextContent("图片暂不可用")
    expect(summary).not.toHaveTextContent("echo")
  })

  it("keeps the count and waiting row in place as quick harness commands finish", () => {
    vi.useFakeTimers()
    const turn = {
      ...completedConversation.turns![0]!,
      status: "running" as const,
      completed_at: null,
    }
    let activities: NonNullable<Conversation["activities"]> = []
    function command(index: number, phase: "started" | "completed") {
      activities = appendLiveActivity(activities, {
        id: `${index}-${phase}`,
        type: `conversation.tool.${phase}`,
        turn_id: turn.id,
        sequence_no: index * 2 + Number(phase === "completed"),
        created_at: "2026-07-11T08:00:01.000Z",
        payload: {
          item_id: `harness-tool:${index}`,
          tool_activity: "command",
          ...(phase === "started"
            ? {
                tool_preview: {
                  type: "commandExecution",
                  command: `echo ${index}`,
                  commandActions: [],
                },
              }
            : { tool_outcome: "completed" }),
        },
      })
    }
    const thread = () => (
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: completedConversation.messages!.slice(0, 1),
          turns: [turn],
          running_turn: turn,
          activities,
        }}
        onDownload={vi.fn()}
      />
    )
    for (let i = 1; i <= 23; i++) command(i, "completed")
    const { rerender } = render(thread())
    const counter = screen.getByText("已运行 23 条命令")
    expect(counter.closest(".native-activity-summary")).toHaveClass(
      "tabular-nums"
    )
    const waiting = screen.getByText("正在思考")
    const panel = screen.getByTestId("turn-summary-turn-1")
    for (const [i, duration] of [[24, 13], [25, 80], [26, 439]] as const) {
      act(() => vi.advanceTimersByTime(1_500))
      command(i, "started")
      rerender(thread())
      act(() => vi.advanceTimersByTime(duration))
      expect(counter).toHaveTextContent(`已运行 ${i - 1} 条命令`)
      expect(counter.closest(".shimmer")).toBeNull()
      expect(screen.getByText("正在思考")).toBe(waiting)
      expect(panel.querySelectorAll(".shimmer")).toHaveLength(1)

      command(i, "completed")
      rerender(thread())
      expect(screen.getByText(`已运行 ${i} 条命令`)).toBe(counter)
      expect(screen.getByText("正在思考")).toBe(waiting)
    }
    act(() => vi.advanceTimersByTime(2_000))
    expect(screen.getByText("正在思考")).toBe(waiting)
    expect(screen.queryByText("正在运行一个命令")).toBeNull()
  })

  it("keeps the open group and uses the waiting line for a longer native command", () => {
    vi.useFakeTimers()
    const turn = {
      ...completedConversation.turns![0]!,
      status: "running" as const,
      completed_at: null,
    }
    const events = [1, 2].map((sequence) =>
      nativeLifecycleEvent({
        id: `event-${sequence}`,
        itemId: `command-${sequence}`,
        sequence,
        method: "item/completed",
        status: "completed",
        command: `echo ${sequence}`,
      })
    )
    const thread = () => (
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: completedConversation.messages!.slice(0, 1),
          turns: [turn],
          running_turn: turn,
          events: [...events],
        }}
        onDownload={vi.fn()}
      />
    )
    const { rerender } = render(thread())
    const toggle = screen.getByRole("button", {
      name: "展开“已运行 2 条命令”的详情",
    })
    fireEvent.click(toggle)
    const list = screen.getByRole("list", { name: "命令详情" })
    const status = screen.getByText("正在思考").closest(".shimmer")
    events.push(
      nativeLifecycleEvent({
        id: "start-3",
        itemId: "command-3",
        sequence: 3,
        method: "item/started",
        status: "inProgress",
        command: "pnpm test",
      })
    )
    rerender(thread())
    expect(list).toHaveTextContent("正在运行 pnpm test")
    act(() => vi.advanceTimersByTime(1_000))
    expect(toggle).toHaveTextContent("已运行 2 条命令")
    expect(toggle).toHaveAttribute("aria-expanded", "true")
    expect(screen.getByText("正在运行一个命令").closest(".shimmer")).toBe(status)
    expect(status).toHaveTextContent("pnpm test")
    expect(screen.queryByText("正在思考")).toBeNull()
    events.push(
      nativeLifecycleEvent({
        id: "finish-3",
        itemId: "command-3",
        sequence: 4,
        method: "item/completed",
        status: "completed",
        command: "pnpm test",
      })
    )
    rerender(thread())
    expect(toggle).toHaveTextContent("已运行 3 条命令")
    expect(screen.getByRole("list", { name: "命令详情" })).toBe(list)
    expect(list).toHaveTextContent("已运行 pnpm test")
    expect(screen.getByText("正在思考").closest(".shimmer")).toBe(status)
    expect(status).not.toHaveTextContent("pnpm test")
  })

  it("shows only the active command while the 21-call group retains prior results and stays expandable", async () => {
    const turn = {
      id: "turn-1",
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
    }
    const activities = Array.from({ length: 21 }, (_, index) => mapLegacyConversationActivity({
      id: String(index), type: index === 20 ? "conversation.tool.started" : "conversation.tool.completed",
      sequence_no: index + 1, turn_id: turn.id, created_at: "2026-07-11T08:00:01.000Z",
      payload: {
        item_id: "harness-tool:" + index, tool_activity: "command",
        ...(index === 20
          ? { tool_preview: { type: "commandExecution", command: "pnpm test", commandActions: [] } }
          : { tool_outcome: index === 2 ? "failed" : "completed" }),
      },
    }, String(index)))
    render(<ConversationThread conversation={{
      ...completedConversation,
      messages: [completedConversation.messages![0]!],
      turns: [turn], running_turn: turn, activities,
    }} onDownload={vi.fn()} />)
    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(summary.querySelectorAll(".native-activity-item")).toHaveLength(1)
    expect(summary.querySelector('[data-native-activity-icon="test"]')).toBeVisible()
    const toggle = within(summary).getByRole("button",{name:"展开“正在运行一个命令”的详情"})
    expect(toggle).toHaveAccessibleDescription("pnpm test")
    await userEvent.click(toggle)
    expect(within(summary).getByText("运行命令 · 失败")).toBeVisible()
    expect(within(summary).getByText("pnpm test",{selector:"code"})).toBeVisible()
    expect(within(summary).queryByText(/次操作|毫秒|未成功/)).toBeNull()
  })

  it("groups eight harness operations while thinking, preserves outcomes and keeps the group open on replay", async () => {
    const runningTurn = {
      id: "turn-1",
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
    }
    const activities = Array.from({ length: 8 }, (_, index) =>
      ["started", "completed"].map((stage, offset) =>
        mapLegacyConversationActivity(
          {
            type: "conversation.tool." + stage,
            turn_id: runningTurn.id,
            id: String(index * 2 + offset),
            sequence_no: index * 2 + offset + 1,
            created_at: offset
              ? index === 0
                ? "2026-07-11T08:00:01.250Z"
                : "2026-07-11T08:00:03.000Z"
              : "2026-07-11T08:00:01.000Z",
            payload: {
              item_id: "harness-tool:" + index,
              tool_activity: index === 0 ? "write" : "command",
              action: index === 0 ? "updating_file" : "working_in_workspace",
              ...(offset
                ? {
                    tool_outcome:
                      index === 0
                        ? "failed"
                        : index === 1
                          ? "denied"
                          : "completed",
                  }
                : {}),
              output: "private tool result",
            },
          },
          "fallback"
        )
      )
    ).flat()
    const conversation = {
      ...completedConversation,
      messages: [completedConversation.messages![0]!],
      turns: [runningTurn],
      running_turn: runningTurn,
      activities,
    }
    const { rerender } = render(
      <ConversationThread conversation={conversation} onDownload={vi.fn()} />
    )
    const toggle = screen.getByRole("button", {
      name: /展开“.*命令.*”的详情/,
    })
    expect(screen.queryByText("工具调用已完成")).toBeNull()
    expect(screen.getByText("正在思考")).toBeVisible()
    await userEvent.click(toggle)
    expect(screen.queryByRole("button", { name: /正在思考/ })).toBeNull()
    expect(screen.getByText("更新文件 · 失败")).toBeVisible()
    expect(screen.getByText("运行命令 · 未获授权")).toBeVisible()
    expect(screen.queryByText(/次操作|未成功|毫秒|08:00:01/)).toBeNull()
    expect(screen.queryByText("2s")).toBeNull()
    expect(screen.queryByText("private tool result")).toBeNull()
    rerender(
      <ConversationThread
        conversation={{
          ...conversation,
          activities: [...activities, { ...activities[0]!, id: "old-start" }],
        }}
        onDownload={vi.fn()}
      />
    )
    expect(toggle).toHaveAttribute("aria-expanded", "true")
    expect(screen.getByText("更新文件 · 失败")).toBeVisible()
    expect(screen.getByText("运行命令 · 未获授权")).toBeVisible()
    expect(screen.queryByRole("button", { name: /正在思考/ })).toBeNull()
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute("aria-expanded", "false")
  })

  it.each(supportedLanguages)(
    "shows tool state in %s without success for unfinished actions",
    async (language) => {
      await i18n.changeLanguage(language)
      const keys = [
        "command",
        "read",
        "write",
        "search",
        "knowledge",
        "artifact",
        "image",
        "browser",
        "other",
        "workspace",
        "delivery.registered",
        "delivery.recovered",
        "delivery.missing",
        "delivery.resources",
        "delivery.invalid",
        "delivery.permission",
        "delivery.size",
        "delivery.unavailable",
        "delivery.registration",
        "ended",
        "failed",
        "denied",
        "stopped",
        "single",
      ]
      for (const key of keys) {
        expect(
          i18n.getResource(
            language,
            "translation",
            "conversation.harnessTools." + key
          )
        ).toBeTruthy()
      }
      render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            activities: [
              {
                id: "a",
                turn_id: "turn-1",
                item_id: "harness-tool:one",
                type: "working_in_workspace",
                tool_activity: "read",
                status: "running",
              },
            ],
          }}
          onDownload={vi.fn()}
        />
      )
      await userEvent.click(
        within(screen.getByTestId("turn-summary-turn-1")).getByRole("button")
      )
      const title = i18n.t("conversation.harnessTools.single", {
        tool: i18n.t("conversation.harnessTools.read"),
        status: i18n.t("conversation.harnessTools.stopped"),
      })
      expect(screen.getByText(title)).toBeVisible()
    }
  )

  it("keeps legacy tool progress visible for historical and compatibility events", async () => {
    const interaction = userEvent.setup()
    const runningTurn = {
      id: "turn-1",
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
    }
    const { unmount } = render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [completedConversation.messages![0]!],
          turns: [runningTurn],
          running_turn: runningTurn,
          activities: [
            {
              id: "legacy-tool-running",
              turn_id: "turn-1",
              item_id: "legacy-tool-1",
              type: "tool_started",
              status: "running",
            },
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    expect(screen.getByText("正在调用工具")).toBeVisible()

    unmount()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [completedConversation.messages![0]!],
          activities: [
            {
              id: "legacy-tool-completed",
              turn_id: "turn-1",
              item_id: "legacy-tool-1",
              type: "tool_completed",
              status: "completed",
            },
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    await interaction.click(
      screen.getByRole("button", { name: "展开中间过程" })
    )
    expect(screen.getByText("工具调用已完成")).toBeVisible()
  })

  it.each([
    ["zh-CN", "正在启动任务"],
    ["en-US", "Starting task"],
    ["es-ES", "Iniciando la tarea"],
    ["pt-BR", "Iniciando a tarefa"],
    ["fr-FR", "Démarrage de la tâche"],
    ["ja-JP", "タスクを開始中"],
  ])(
    "shows startup only during the first cold start in %s with Chinese fallback",
    async (language, startingLabel) => {
      await i18n.changeLanguage(language)
      const runningTurn = {
        id: "turn-starting",
        status: "running" as const,
      }
      const conversation = {
        ...completedConversation,
        messages: [
          {
            ...completedConversation.messages![0]!,
            turn_id: runningTurn.id,
          },
        ],
        turns: [runningTurn],
        running_turn: runningTurn,
      }
      const { rerender } = render(
        <ConversationThread
          conversation={conversation}
          startingTaskTurnId={runningTurn.id}
          onDownload={vi.fn()}
        />
      )

      const summary = screen.getByTestId(`turn-summary-${runningTurn.id}`)
      expect(
        within(summary).getByText(startingLabel, { exact: true })
      ).toBeVisible()
      expect(
        within(summary).queryByText(i18n.t("conversation.thinking"), {
          exact: true,
        })
      ).toBeNull()
      expect(summary.querySelector(".turn-duration")).toBeNull()

      rerender(
        <ConversationThread conversation={conversation} onDownload={vi.fn()} />
      )
      expect(
        within(summary).queryByText(startingLabel, { exact: true })
      ).toBeNull()
      expect(
        within(summary).getByText(i18n.t("conversation.thinking"), {
          exact: true,
        })
      ).toBeVisible()

      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      if (language !== "zh-CN")
        fallback.removeResourceBundle(language, "translation")
      expect(fallback.t("conversation.startingTask", { lng: language })).toBe(
        "正在启动任务"
      )
    }
  )

  it("shows thinking without a timer until the first assistant output arrives", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T08:00:00.500Z"))

    const runningTurn = {
      id: "turn-1",
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
      completed_at: null,
    }
    const userMessage = completedConversation.messages!.find(
      (message) => message.role === "user"
    )!
    const { rerender } = render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [userMessage],
          turns: [runningTurn],
          running_turn: runningTurn,
        }}
        onDownload={vi.fn()}
      />
    )

    let summary = screen.getByTestId("turn-summary-turn-1")
    const thinkingStatus = within(summary).getByText("正在思考", {
      exact: true,
    })
    expect(thinkingStatus).toBeVisible()
    expect(thinkingStatus.closest('[data-slot="marker"]')).toHaveAttribute(
      "data-variant",
      "border"
    )
    expect(thinkingStatus.closest('[data-slot="marker"]')).toHaveClass(
      "border-b"
    )
    expect(thinkingStatus.closest(".turn-summary-heading")).toHaveAttribute(
      "data-initial-thinking",
      "true"
    )
    expect(within(summary).queryByText("正在处理", { exact: true })).toBeNull()
    expect(summary.querySelector(".turn-duration")).toBeNull()

    act(() => vi.advanceTimersByTime(52_000))

    expect(within(summary).getByText("正在思考", { exact: true })).toBeVisible()
    expect(summary.querySelector(".turn-duration")).toBeNull()

    rerender(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            userMessage,
            {
              id: "streaming-assistant",
              role: "assistant",
              turn_id: "turn-1",
              phase: "commentary",
              content: "开始检查文件",
              created_at: "2026-07-11T08:00:52.500Z",
              streaming: true,
            },
          ],
          turns: [runningTurn],
          running_turn: runningTurn,
        }}
        onDownload={vi.fn()}
      />
    )

    summary = screen.getByTestId("turn-summary-turn-1")
    const processingStatus = within(summary).getByText("正在处理", {
      exact: true,
    })
    expect(processingStatus).toBeVisible()
    expect(processingStatus.closest('[data-slot="marker"]')).toHaveAttribute(
      "data-variant",
      "border"
    )
    expect(processingStatus.closest('[data-slot="marker"]')).toHaveClass(
      "border-b"
    )
    expect(
      processingStatus.closest(".turn-summary-heading")
    ).not.toHaveAttribute("data-initial-thinking")
    expect(
      within(summary).queryByText("正在启动任务", { exact: true })
    ).toBeNull()
    expect(within(summary).queryByText("正在思考", { exact: true })).toBeNull()
    expect(summary.querySelector(".turn-duration")).toBeNull()

    act(() => vi.advanceTimersByTime(1_000))

    expect(within(summary).getByText("1s", { exact: true })).toBeVisible()
  })

  it.each([
    ["zh-CN", "正在中断…", "已中断"],
    ["en-US", "Interrupting…", "Interrupted"],
    ["de-DE", "正在中断…", "已中断"],
  ])(
    "keeps the active turn pending until native interruption is confirmed in %s",
    async (language, pendingLabel, terminalLabel) => {
      await i18n.changeLanguage(language)
      const runningTurn = {
        id: "turn-stopping",
        status: "running" as const,
        started_at: "2026-07-11T08:00:00.000Z",
        interrupt_requested_at: "2026-07-11T08:00:05.000Z",
      }
      render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            execution_status: "running",
            turns: [runningTurn],
            running_turn: runningTurn,
            messages: [
              {
                id: "user-stopping",
                role: "user",
                turn_id: runningTurn.id,
                content: "停止当前任务",
                created_at: runningTurn.started_at,
              },
            ],
          }}
          onDownload={vi.fn()}
        />
      )
      const summary = screen.getByTestId("turn-summary-turn-stopping")
      expect(
        within(summary).queryByText(terminalLabel, { exact: true })
      ).toBeNull()
      expect(
        within(summary).getByText(pendingLabel, { exact: true })
      ).toBeVisible()
    }
  )

  it("does not keep a stopped previous turn thinking after editing and resending", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T08:00:08.000Z"))

    const stoppedPreviousTurn = {
      id: "turn-stopped",
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
      completed_at: null,
      interrupt_requested_at: "2026-07-11T08:00:05.000Z",
      interrupted_at: null,
    }
    const activeTurn = {
      id: "turn-active",
      status: "running" as const,
      started_at: "2026-07-11T08:00:06.000Z",
      completed_at: null,
    }

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            {
              id: "message-user-stopped",
              role: "user",
              turn_id: "turn-stopped",
              content: "不对，是尽量真实的中国人的名字。",
              created_at: "2026-07-11T08:00:00.000Z",
            },
            {
              id: "message-assistant-stopped",
              role: "assistant",
              turn_id: "turn-stopped",
              phase: "commentary",
              content:
                "我会改为常见、自然的中国式姓名组合，并确保这些是随机生成的示例姓名。",
              created_at: "2026-07-11T08:00:03.000Z",
            },
            {
              id: "message-user-active",
              role: "user",
              turn_id: "turn-active",
              content: "对，是尽量真实的中国人的名字。",
              created_at: "2026-07-11T08:00:06.000Z",
            },
          ],
          turns: [stoppedPreviousTurn, activeTurn],
          running_turn: activeTurn,
        }}
        onDownload={vi.fn()}
      />
    )

    expect(screen.getAllByText("正在思考", { exact: true })).toHaveLength(1)

    const stoppedSummary = screen.getByTestId("turn-summary-turn-stopped")
    expect(
      within(stoppedSummary).queryByText("正在思考", { exact: true })
    ).toBeNull()
    expect(
      within(stoppedSummary).getByText("已中断", { exact: true })
    ).toBeVisible()
    expect(stoppedSummary.querySelector(".turn-thinking-activity")).toBeNull()

    const activeSummary = screen.getByTestId("turn-summary-turn-active")
    expect(
      within(activeSummary).getByText("正在思考", { exact: true })
    ).toBeVisible()
  })

  it("treats a native tool call as the first processed output", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T08:00:04.000Z"))
    const runningTurn = {
      id: "turn-1",
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
      completed_at: null,
    }

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [completedConversation.messages![0]!],
          turns: [runningTurn],
          running_turn: runningTurn,
          events: [
            nativeLifecycleEvent({
              id: "event-tool-started",
              sequence: 3,
              method: "item/started",
              status: "inProgress",
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(within(summary).getByText("正在处理", { exact: true })).toBeVisible()
    expect(within(summary).queryByText("正在思考", { exact: true })).toBeNull()
    expect(within(summary).getByText("1s", { exact: true })).toBeVisible()
    expect(within(summary).getByText("正在运行一个命令")).toBeVisible()
  })

  it("replaces the generation loading card with its image, keeps it after completion, and avoids duplicate attachments", async () => {
    const fileId = "30000000-0000-4000-8000-000000000011"
    const file = {
      id: fileId,
      name: "午后窗台上的柯基.png",
      size: 1024,
      kind: "artifact" as const,
      turn_id: "turn-1",
      mime_type: "image/png",
      download_available: true,
    }
    const item = {
      id: "corgi-generation",
      type: "mcpToolCall" as const,
      server: "linksense_core",
      tool: "generate_image",
      status: "inProgress" as const,
    }
    const started = nativeItemLifecycleEvent({
      id: "corgi-start",
      sequence: 3,
      item,
      method: "item/started",
    })
    const runningTurn = { id: "turn-1", status: "running" as const }
    const onDownload = vi.fn()
    const onPreviewImage = vi.fn()
    const loadPreview = vi.fn().mockResolvedValue({
      url: "https://files.example.test/corgi.png",
      expiresAt: "2099-01-01T00:00:00.000Z",
    })
    const initial = {
      ...completedConversation,
      messages: [completedConversation.messages![0]!],
      turns: [runningTurn],
      running_turn: runningTurn,
      events: [started],
    }
    const { rerender } = render(
      <ConversationThread
        conversation={initial}
        onDownload={onDownload}
        loadArtifactPreview={loadPreview}
        onPreviewImage={onPreviewImage}
      />
    )
    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(screen.getByRole("status", { name: "正在生成图片…" })).toBeVisible()
    const completed = {
      ...initial,
      artifacts: [file],
      events: [
        started,
        nativeItemLifecycleEvent({
          id: "corgi-complete",
          sequence: 4,
          item: {
            ...item,
            status: "completed",
            generatedImageFileIds: [fileId],
          },
          method: "item/completed",
        }),
      ],
    }
    rerender(
      <ConversationThread
        conversation={completed}
        onDownload={onDownload}
        loadArtifactPreview={loadPreview}
        onPreviewImage={onPreviewImage}
      />
    )
    await waitFor(() =>
      expect(screen.getByRole("img", { name: file.name })).toBeVisible()
    )
    expect(summary.querySelector(".file-tile")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: `下载 ${file.name}` }))
    expect(onDownload).toHaveBeenCalledWith(file)
    expect(onPreviewImage).not.toHaveBeenCalled()
    fireEvent.click(
      screen.getByRole("button", { name: `预览图片 ${file.name}` })
    )
    expect(onPreviewImage).toHaveBeenCalledWith(
      expect.objectContaining({
        name: file.name,
        src: "https://files.example.test/corgi.png",
      })
    )
    rerender(
      <ConversationThread
        conversation={{
          ...completed,
          turns: [{ ...runningTurn, status: "completed" }],
          running_turn: null,
          messages: [
            ...initial.messages,
            {
              id: "corgi-final",
              role: "assistant",
              turn_id: "turn-1",
              phase: "final_answer",
              content: `已生成。\n\n![柯基](linksense-artifact:${fileId})`,
              artifacts: [file],
            },
          ],
        }}
        onDownload={onDownload}
        loadArtifactPreview={loadPreview}
      />
    )
    await waitFor(() =>
      expect(screen.getAllByRole("img", { name: file.name })).toHaveLength(1)
    )
    expect(document.querySelector(".artifact-image-tile")).toBeNull()
    expect(
      document.querySelectorAll(
        'img[src="https://files.example.test/corgi.png"]'
      )
    ).toHaveLength(1)
    expect(loadPreview).toHaveBeenCalledTimes(1)
  })

  it.each([
    "inline",
    "download",
    "local",
    "reference",
    "renamed inline",
    "renamed download",
  ] as const)(
    "shows only the final delivered image after all reply text for a %s reference",
    async (format) => {
      const files = ["draft", "process-preview", "final"].map(
        (name, index) => ({
          id: `30000000-0000-4000-8000-00000000003${index}`,
          name: `${name}.png`,
          kind: "artifact" as const,
          turn_id: "turn-1",
          mime_type: "image/png",
          checksum_sha256: String(index + 1).repeat(64),
          size: 1024,
          download_available: true,
        })
      )
      const [draft, preview, final] = files
      if (!draft || !preview || !final) throw new Error("Missing image fixture")
      const generated = format.startsWith("renamed")
        ? {
            ...final,
            id: "30000000-0000-4000-8000-000000000033",
            name: "generated.png",
          }
        : final
      if (generated !== final) files.push(generated)
      const reference = format.endsWith("inline")
        ? `![最终图片](linksense-artifact:${final.id})`
        : format.endsWith("download")
          ? `[下载图片](linksense-artifact:${final.id})`
          : format === "local"
            ? `[下载图片](artifacts/${final.name})`
            : `![最终图片][result]\n\n[result]: linksense-artifact:${final.id}`
      const loadArtifactPreview = vi.fn(async (file: ConversationFile) => ({
        url: `https://files.example.test/${file.id}.png`,
        expiresAt: "2099-01-01T00:00:00.000Z",
      }))
      const onDownload = vi.fn()
      const conversation: Conversation = {
        ...completedConversation,
        artifacts: files,
        messages: [
          completedConversation.messages![0]!,
          {
            id: "draft-commentary",
            role: "assistant",
            turn_id: "turn-1",
            phase: "commentary",
            content: `![过程图片](linksense-artifact:${draft.id})`,
          },
          {
            ...completedConversation.messages![1]!,
            phase: "final_answer",
            content: `生成完成。\n\n${reference}\n\n请查收最终图片。`,
            artifacts: files,
          },
        ],
        events: [
          ...[draft, generated].map((file, index) =>
            nativeItemLifecycleEvent({
              id: `generate-${index}`,
              sequence: index + 2,
              method: "item/completed",
              item: {
                id: `generate-${index}`,
                type: "mcpToolCall",
                server: "linksense_core",
                tool: "generate_image",
                status: "completed",
                generatedImageFileIds: [file.id],
              },
            })
          ),
          nativeItemLifecycleEvent({
            id: "view-process-image",
            sequence: 4,
            method: "item/completed",
            item: {
              id: "view-process-image",
              type: "imageView",
              path: "$WORKSPACE/process-preview.png",
              fileId: preview.id,
            },
          }),
        ],
      }
      const { container, rerender } = render(
        <ConversationThread
          conversation={conversation}
          loadArtifactPreview={loadArtifactPreview}
          onDownload={onDownload}
        />
      )
      const image = await screen.findByRole("img", { name: final.name })
      const gallery = image.closest<HTMLDivElement>(
        '[data-slot="generated-image-call"]'
      )
      expect(gallery).not.toBeNull()
      if (!gallery) throw new Error("Missing final image gallery")
      const assistantMessage = screen.getByRole("article", {
        name: "助手回复",
      })
      const actions = within(assistantMessage).getByLabelText("消息操作")
      expect(assistantMessage).toContainElement(gallery)
      expect(
        gallery.compareDocumentPosition(actions) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(
        screen.getByText("请查收最终图片。").compareDocumentPosition(gallery) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(
        screen
          .getByTestId("turn-summary-turn-1")
          .querySelector('[data-slot="generated-image-call"]')
      ).toBeNull()
      expect(
        container.querySelectorAll('[data-slot="generated-image"]')
      ).toHaveLength(1)
      expect(screen.queryByRole("img", { name: draft.name })).toBeNull()
      expect(screen.queryByRole("img", { name: preview.name })).toBeNull()
      expect(loadArtifactPreview).toHaveBeenCalledExactlyOnceWith(
        final,
        expect.any(AbortSignal)
      )
      fireEvent.click(
        screen.getByRole("button", { name: `下载 ${final.name}` })
      )
      expect(onDownload).toHaveBeenCalledWith(final)

      rerender(
        <ConversationThread
          conversation={structuredClone(conversation)}
          loadArtifactPreview={loadArtifactPreview}
          onDownload={onDownload}
        />
      )
      expect(
        container.querySelectorAll('[data-slot="generated-image"]')
      ).toHaveLength(1)
      expect(screen.getByRole("img", { name: final.name })).toBe(image)
    }
  )

  it.each(["filenames", "artifact links", "code blocks"] as const)(
    "shows code-generated images with %s in the gallery after the image service fails",
    async (format) => {
      const files = ["草地金毛幼犬", "雨窗柴犬", "日落海滩边牧"].map(
        (name, index) => ({
          id: `30000000-0000-4000-8000-00000000001${index}`,
          name: `${name}.png`,
          mime_type: "image/png",
          size: 2048,
          kind: "artifact" as const,
          turn_id: "turn-1",
          checksum_sha256: String(index + 1).repeat(64),
          download_available: true,
        })
      )
      const previews = files.map((file, index) => ({
        ...file,
        id: `30000000-0000-4000-8000-00000000002${index}`,
        name: `preview-${index}.png`,
      }))
      const onDownload = vi.fn()
      const onPreviewImage = vi.fn()
      const loadPreview = vi
        .fn()
        .mockImplementation(async (file: ConversationFile) => ({
          url: `https://files.example.test/${file.id}.png`,
          expiresAt: "2099-01-01T00:00:00.000Z",
        }))
      const conversation: Conversation = {
        ...completedConversation,
        artifacts: [...previews, ...files],
        messages: [
          completedConversation.messages![0]!,
          {
            ...completedConversation.messages![1]!,
            phase: "final_answer",
            content: `三张图片已用代码绘制完成：\n\n${files
              .map((file) =>
                format === "artifact links"
                  ? `- [${file.name}](linksense-artifact:${file.id})`
                  : format === "code blocks"
                    ? `\`\`\`text\n![${file.name}](linksense-artifact:${file.id})\n\`\`\``
                    : `- ${file.name}`
              )
              .join("\n\n")}`,
            artifacts: [...previews, ...files],
          },
        ],
        events: [
          nativeItemLifecycleEvent({
            id: "image-provider-failed",
            sequence: 2,
            method: "item/completed",
            item: {
              id: "image-provider",
              type: "mcpToolCall",
              server: "linksense_core",
              tool: "generate_image",
              status: "completed",
              imageGenerationFailureCode: "IMAGE_GENERATION_UNAVAILABLE",
            },
          }),
          ...previews.map((file, index) =>
            nativeItemLifecycleEvent({
              id: `code-image-view-${index}`,
              sequence: 3 + index,
              method: "item/completed",
              item: {
                id: `code-image-view-${index}`,
                type: "imageView",
                path: `$WORKSPACE/artifacts/${files[index]!.name}`,
                fileId: file.id,
              },
            })
          ),
        ],
      }
      const renderThread = () => (
        <ConversationThread
          conversation={structuredClone(conversation)}
          onDownload={onDownload}
          onPreviewImage={onPreviewImage}
          loadArtifactPreview={loadPreview}
        />
      )
      const { rerender } = render(renderThread())
      const gallery = document.querySelector<HTMLElement>(
        '[data-slot="generated-image-call"]'
      )
      expect(gallery).not.toBeNull()
      if (!gallery) throw new Error("Code-generated image gallery is missing")
      expect(within(gallery).getAllByRole("tab")).toHaveLength(3)
      await waitFor(() =>
        expect(
          within(gallery).getByRole("img", { name: files[0]!.name })
        ).toBeVisible()
      )
      fireEvent.click(
        within(gallery).getByRole("tab", { name: `选择图片 ${files[2]!.name}` })
      )
      await waitFor(() =>
        expect(
          within(gallery).getByRole("img", { name: files[2]!.name })
        ).toBeVisible()
      )
      fireEvent.click(
        within(gallery).getByRole("button", { name: `下载 ${files[2]!.name}` })
      )
      expect(onDownload).toHaveBeenCalledWith(files[2])
      fireEvent.click(
        within(gallery).getByRole("button", {
          name: `预览图片 ${files[2]!.name}`,
        })
      )
      expect(onPreviewImage).toHaveBeenCalledWith(
        expect.objectContaining({ id: files[2]!.id, name: files[2]!.name })
      )
      expect(document.querySelector(".artifact-image-tile")).toBeNull()
      rerender(renderThread())
      expect(within(gallery).getAllByRole("tab")).toHaveLength(3)
      expect(
        within(gallery).getByRole("img", { name: files[2]!.name })
      ).toBeVisible()
      expect(loadPreview).toHaveBeenCalledTimes(3)
    }
  )

  it("keeps an image failure in its timeline activity before the assistant continues, without a detached result card", () => {
    const imageCall = {
      id: "failed-image-call",
      type: "mcpToolCall" as const,
      server: "linksense_core",
      tool: "generate_image",
      status: "completed" as const,
      imageGenerationFailureCode: "IMAGE_GENERATION_PROVIDER_REJECTED" as const,
    }
    const runningTurn = { id: "turn-1", status: "running" as const }
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          turns: [runningTurn],
          running_turn: runningTurn,
          messages: [
            completedConversation.messages![0]!,
            {
              id: "after-image-failure",
              role: "assistant",
              turn_id: "turn-1",
              phase: "commentary",
              event_sequence_no: 5,
              content: "我会检查其他绘图方式。",
            },
          ],
          events: [
            nativeItemLifecycleEvent({
              id: "failed-image-completed",
              sequence: 4,
              item: imageCall,
              method: "item/completed",
            }),
            nativeItemLifecycleEvent({
              id: "after-image-command",
              sequence: 6,
              item: {
                id: "check-render-tools",
                type: "commandExecution",
                command: "which convert",
                commandActions: [{ type: "unknown", command: "which convert" }],
                status: "inProgress",
              },
              method: "item/started",
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )
    const summary = screen.getByTestId("turn-summary-turn-1")
    const failure = within(summary).getByText("图片生成失败")
    const activity = failure.closest(".native-activity-item")
    expect(activity).not.toBeNull()
    if (!activity) throw new Error("Image failure activity is missing")
    expect(
      activity.compareDocumentPosition(
        within(summary).getByText("我会检查其他绘图方式。")
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      summary.querySelector('[data-slot="generated-image-call"]')
    ).toBeNull()
    expect(within(summary).queryByRole("alert")).toBeNull()
  })

  describe("image generation surfaces", () => {
    const turn = {
      ...completedConversation.turns![0]!,
      status: "running" as const,
      completed_at: null,
    }
    const runningConversation = {
      ...completedConversation,
      messages: completedConversation.messages!.slice(0, 1),
      turns: [turn],
      running_turn: turn,
      events: [],
    }
    const start = {
      id: "start-image",
      turn_id: turn.id,
      type: "conversation.tool.started",
      sequence_no: 2,
      created_at: "2026-07-11T08:00:02.000Z",
      payload: {
        item_id: "harness-tool:image-1",
        action: "using_platform_tool",
        tool_activity: "image",
        tool_preview: {
          type: "mcpToolCall",
          server: "linksense_core",
          tool: "generate_image",
        },
      },
    }
    const end = {
      ...start,
      id: "end-image",
      type: "conversation.tool.completed",
      sequence_no: 3,
      payload: { item_id: start.payload.item_id, tool_outcome: "completed" },
    }
    const loading = () =>
      screen.queryByRole("status", { name: "正在生成图片…" })
    const thread = (conversation: Conversation) => (
      <ConversationThread conversation={conversation} onDownload={vi.fn()} />
    )

    const result = (index: number): ConversationFile => ({
      id: `30000000-0000-4000-8000-00000000001${index}`,
      name: `result-${index}.png`,
      size: 1024,
      kind: "artifact",
      turn_id: turn.id,
      mime_type: "image/png",
      checksum_sha256: String(index).repeat(64),
      download_available: true,
    })
    const loadPreview = async (file: ConversationFile) => ({
      url: `https://files.example.test/${file.id}.png`,
      expiresAt: "2099-01-01T00:00:00.000Z",
    })
    const reply = (content: string) => [
      completedConversation.messages![0]!,
      {
        ...completedConversation.messages![1]!,
        phase: "final_answer" as const,
        content,
      },
    ]

    it("keeps a leading Harness image embed below all streaming and settled text as a single large image", async () => {
      const file = result(1)
      const activities = appendLiveActivity(appendLiveActivity([], start), end)
      const messages = reply(
        `![成图](linksense-artifact:${file.id})\n\n**我的理解**\n\n最后一段。`
      )
      const renderResult = (conversation: Conversation) => (
        <ConversationThread
          conversation={{ ...conversation, activities, files: [file] }}
          loadArtifactPreview={loadPreview}
          onDownload={vi.fn()}
        />
      )
      const { rerender } = render(
        renderResult({
          ...runningConversation,
          messages: messages.map((message) =>
            message.role === "assistant"
              ? { ...message, streaming: true }
              : message
          ),
        })
      )
      const expectLargeImageBelowReply = async () => {
        const article = screen.getByRole("article", { name: "助手回复" })
        const image = await within(article).findByRole("img", {
          name: file.name,
        })
        expect(
          article.querySelector(".conversation-image-thumbnail-trigger")
        ).toBeNull()
        const gallery = image.closest('[data-slot="generated-image-call"]')
        if (!gallery) throw new Error("Missing generated image gallery")
        expect(image.closest('[data-slot="generated-image"]')).toHaveClass(
          "w-[32rem]"
        )
        expect(
          screen.getByText("最后一段。").compareDocumentPosition(gallery) &
            Node.DOCUMENT_POSITION_FOLLOWING
        ).toBeTruthy()
        expect(within(article).queryByRole("tablist")).toBeNull()
        expect(within(article).getAllByRole("img")).toHaveLength(1)
      }
      await expectLargeImageBelowReply()
      rerender(renderResult({ ...completedConversation, messages }))
      await expectLargeImageBelowReply()
    })

    it("restores one ordered gallery below a reopened Harness reply with mixed image embeds and links", async () => {
      const first = result(1)
      const second = result(2)
      const third = result(3)
      const draft = result(4)
      const alias = { ...first, id: result(5).id, name: "alias.png" }
      const conversation = conversationDetailSchema.parse({
        conversation: completedConversation,
        turns: completedConversation.turns,
        messages: reply(
          [
            `![首张](linksense-artifact:${first.id})`,
            `[第二张](linksense-artifact:${second.id})`,
            "![第三张][last]",
            `![重复](linksense-artifact:${alias.id})`,
            "以上为全部成图。",
            `[last]: linksense-artifact:${third.id}`,
          ].join("\n\n")
        ),
        files: [draft, third, second, alias, first],
        activities: [1, 2].map((index) => ({
          id: `completed-${index}`,
          item_id: `harness-tool:image-${index}`,
          turn_id: turn.id,
          type: "conversation.tool.completed",
          action: "using_platform_tool",
          tool_activity: "image",
          tool_outcome: "completed",
        })),
      })
      const onDownload = vi.fn()
      const { container } = render(
        <ConversationThread
          conversation={conversation}
          loadArtifactPreview={loadPreview}
          onDownload={onDownload}
        />
      )
      const gallery = container.querySelector<HTMLElement>(
        '[data-slot="generated-image-call"]'
      )
      if (!gallery) throw new Error("Missing generated image gallery")
      expect(
        screen.getByText("以上为全部成图。").compareDocumentPosition(gallery) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(within(gallery).getByRole("tablist")).toHaveAttribute(
        "aria-orientation",
        "vertical"
      )
      expect(
        container.querySelector(".conversation-image-thumbnail-trigger")
      ).toBeNull()
      const tabs = within(gallery).getAllByRole("tab")
      expect(tabs).toHaveLength(3)
      for (const [index, file] of [first, second, third].entries()) {
        const tab = within(gallery).getByRole("tab", {
          name: `选择图片 ${file.name}`,
        })
        expect(tab).toBe(tabs[index])
        fireEvent.click(tab)
        expect(
          await within(gallery).findByRole("img", { name: file.name })
        ).toBeVisible()
        fireEvent.click(
          within(gallery).getByRole("button", { name: `下载 ${file.name}` })
        )
        expect(onDownload).toHaveBeenLastCalledWith(
          expect.objectContaining({ id: file.id })
        )
      }
    })

    it.each(["failed", "denied"])(
      "keeps ordinary inline images in place after a %s generation",
      async (outcome) => {
        const file = result(1)
        const activities = appendLiveActivity(appendLiveActivity([], start), {
          ...end,
          payload: { ...end.payload, tool_outcome: outcome },
        })
        const { container } = render(
          <ConversationThread
            conversation={{
              ...completedConversation,
              messages: reply(`![参考](linksense-artifact:${file.id})`),
              files: [file],
              activities,
            }}
            loadArtifactPreview={loadPreview}
            onDownload={vi.fn()}
          />
        )
        expect(await screen.findByRole("img", { name: "参考" })).toBeVisible()
        expect(
          container.querySelector('[data-slot="generated-image-call"]')
        ).toBeNull()
      }
    )

    it("does not promote a reference from a different turn into the current gallery", async () => {
      const reference = { ...result(1), turn_id: "previous" }
      const generated = result(2)
      const activities = appendLiveActivity(appendLiveActivity([], start), end)
      const messages = reply(
        `![参考](linksense-artifact:${reference.id})\n\n![成图](linksense-artifact:${generated.id})`
      )
      render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            messages,
            activities,
            files: [reference, generated],
          }}
          loadArtifactPreview={loadPreview}
          onDownload={vi.fn()}
        />
      )
      const image = await screen.findByRole("img", { name: generated.name })
      expect(image.closest('[data-slot="generated-image"]')).not.toBeNull()
      expect(await screen.findByRole("img", { name: "参考" })).toHaveClass(
        "conversation-image-thumbnail-image"
      )
      expect(screen.queryByRole("tablist")).toBeNull()
    })

    it.each(["codex", "pi", "dsh", "claude", "ai-sdk"] as const)(
      "shows the square below the live %s image tool until it finishes",
      (ai_harness) => {
        const conversation = { ...runningConversation, ai_harness }
        const activities = appendLiveActivity([], start)
        const { rerender } = render(thread({ ...conversation, activities }))
        expect(screen.getByText("正在生成图像")).toBeVisible()
        const surface = loading()
        expect(surface).toHaveClass(
          "turn-image-generation-loading",
          "aspect-square"
        )
        expect(
          surface?.querySelector(".assistant-html-preview-loading-glow")
        ).toBeVisible()
        const summary = screen.getByTestId("turn-summary-turn-1")
        expect(
          summary.closest("[data-conversation-row]")?.lastElementChild
        ).toBe(surface?.closest('[data-slot="generated-image-call"]'))
        rerender(
          thread({
            ...conversation,
            activities: appendLiveActivity(activities, end),
          })
        )
        expect(loading()).toBeNull()
      }
    )

    it("replaces a Harness loading surface with the registered image without native events", async () => {
      const activities = appendLiveActivity([], start)
      const { rerender } = render(
        thread({ ...runningConversation, activities })
      )
      expect(loading()).toBeVisible()
      const file = result(2)
      rerender(
        <ConversationThread
          conversation={{
            ...runningConversation,
            activities: appendLiveActivity(activities, end),
            artifacts: [file],
          }}
          loadArtifactPreview={loadPreview}
          onDownload={vi.fn()}
        />
      )
      expect(await screen.findByRole("img", { name: file.name })).toBeVisible()
      expect(loading()).toBeNull()
    })

    it("restores one square for concurrent calls and ignores a replayed start after failure", () => {
      const { payload, ...event } = start
      const activities = conversationDetailSchema.parse({
        conversation: runningConversation,
        activities: ["image-1", "image-2"].map((id) => ({
          ...event,
          id,
          item_id: "harness-tool:" + id,
          action: payload.action,
          tool_activity: payload.tool_activity,
        })),
      }).activities
      if (!activities) throw new Error("Expected image tool activities")
      const { rerender } = render(
        thread({ ...runningConversation, activities })
      )
      const surface = loading()
      expect(surface).toBeVisible()
      const remaining = appendLiveActivity(activities, end)
      rerender(thread({ ...runningConversation, activities: remaining }))
      expect(loading()).toBe(surface)
      const failed = appendLiveActivity(remaining, {
        ...end,
        id: "failed-image",
        sequence_no: 4,
        payload: { item_id: "harness-tool:image-2", tool_outcome: "failed" },
      })
      rerender(
        thread({
          ...runningConversation,
          activities: [...failed, ...activities],
        })
      )
      expect(loading()).toBeNull()
    })

    it("removes the square on interruption even without a tool completion", () => {
      const activities = appendLiveActivity([], start)
      const { rerender } = render(
        thread({ ...runningConversation, activities })
      )
      expect(loading()).toBeVisible()
      rerender(
        thread({
          ...runningConversation,
          turns: [{ ...turn, status: "interrupted" }],
          running_turn: null,
          activities,
        })
      )
      expect(loading()).toBeNull()
    })

    it("does not start a generation surface for viewing a reference image", () => {
      const activities = appendLiveActivity([], {
        ...start,
        payload: {
          ...start.payload,
          tool_activity: "read",
          tool_preview: { type: "imageView", path: "photo.png" },
        },
      })
      render(thread({ ...runningConversation, activities }))
      expect(loading()).toBeNull()
    })

    it("tracks native imageGeneration start and completion without an MCP call", async () => {
      const item = {
        id: "image",
        type: "imageGeneration" as const,
        status: "in_progress",
      }
      const started = nativeItemLifecycleEvent({
        id: "start",
        sequence: 2,
        method: "item/started",
        item,
      })
      const { rerender } = render(
        thread({ ...runningConversation, events: [started] })
      )
      expect(loading()).toBeVisible()
      const completed = nativeItemLifecycleEvent({
        id: "end",
        sequence: 3,
        item: { ...item, status: "completed" },
      })
      rerender(thread({ ...runningConversation, events: [started, completed] }))
      expect(loading()).toBeNull()
      const file = result(1)
      rerender(
        <ConversationThread
          conversation={{
            ...completedConversation,
            messages: reply(
              `![成图](linksense-artifact:${file.id})\n\n生成完毕。`
            ),
            files: [file],
            events: [started, completed],
          }}
          loadArtifactPreview={loadPreview}
          onDownload={vi.fn()}
        />
      )
      const image = await screen.findByRole("img", { name: file.name })
      expect(image.closest('[data-slot="generated-image"]')).not.toBeNull()
    })
  })

  it.each(["completed", "failed", "interrupted"] as const)(
    "keeps the image generation surface last and removes its game when generation is %s",
    (outcome) => {
      const runningTurn = {
        id: "turn-1",
        status: "running" as const,
        started_at: "2026-07-11T08:00:00.000Z",
        completed_at: null,
      }
      const imageCallStarted = {
        id: "image-generation-call",
        type: "mcpToolCall" as const,
        server: "linksense_core",
        tool: "generate_image",
        status: "inProgress" as const,
      } satisfies NativeCodexItem
      const imageCallCompleted = {
        ...imageCallStarted,
        status: "completed" as const,
        durationMs: 86_500,
      } satisfies NativeCodexItem
      const messages = [
        completedConversation.messages![0]!,
        {
          id: "image-generation-commentary",
          role: "assistant" as const,
          turn_id: "turn-1",
          phase: "commentary" as const,
          event_sequence_no: 4,
          content: "图像正在生成中，我会保留关键构图。",
          created_at: "2026-07-11T08:00:04.000Z",
          streaming: true,
        },
      ]
      const startedEvent = nativeItemLifecycleEvent({
        id: "image-generation-started",
        sequence: 3,
        item: imageCallStarted,
        method: "item/started",
      })
      const { rerender } = render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            messages,
            turns: [runningTurn],
            running_turn: runningTurn,
            events: [startedEvent],
          }}
          onDownload={vi.fn()}
        />
      )

      const summary = screen.getByTestId("turn-summary-turn-1")
      const loading = screen.getByRole("status", {
        name: "正在生成图片…",
      })
      expect(loading).toBeVisible()
      expect(loading).toHaveClass(
        "assistant-html-preview-loading-surface",
        "turn-image-generation-loading",
        "w-full",
        "aspect-square",
        "min-h-0"
      )
      expect(
        loading.closest('[data-slot="generated-image-frame"]')
      ).toHaveClass("w-full")
      expect(
        loading.closest('[data-slot="generated-image-frame"]')
      ).not.toHaveClass("aspect-square", "max-h-[32rem]")
      expect(loading).not.toHaveClass("min-h-80")
      expect(
        loading.querySelector(".assistant-html-preview-loading-canvas")
      ).toBeVisible()
      expect(
        loading.querySelector(".assistant-html-preview-loading-glow")
      ).toBeVisible()
      expect(summary.closest("[data-conversation-row]")?.lastElementChild).toBe(
        loading.closest('[data-slot="generated-image-call"]')
      )

      const bounds = vi
        .spyOn(HTMLElement.prototype, "getBoundingClientRect")
        .mockReturnValue(new DOMRect(0, 0, 384, 256))
      fireEvent.click(loading)
      bounds.mockRestore()
      expect(screen.getByRole("application", { name: "贪吃蛇" })).toBeVisible()

      rerender(
        <ConversationThread
          conversation={{
            ...completedConversation,
            messages,
            turns: [
              outcome === "completed"
                ? runningTurn
                : { ...runningTurn, status: outcome },
            ],
            running_turn: outcome === "completed" ? runningTurn : null,
            events:
              outcome === "completed"
                ? [
                    startedEvent,
                    nativeItemLifecycleEvent({
                      id: "image-generation-completed",
                      sequence: 5,
                      item: imageCallCompleted,
                      method: "item/completed",
                    }),
                  ]
                : [startedEvent],
          }}
          onDownload={vi.fn()}
        />
      )

      expect(
        within(summary).queryByRole("status", { name: "正在生成图片…" })
      ).toBeNull()
      expect(summary.querySelector(".turn-image-generation-loading")).toBeNull()
      expect(screen.queryByRole("application", { name: "贪吃蛇" })).toBeNull()
    }
  )

  it("keeps the current command directly expandable beside thinking during a plan", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T08:00:23.000Z"))
    const runningTurn = {
      id: "turn-1",
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
      completed_at: null,
    }

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [completedConversation.messages![0]!],
          turns: [runningTurn],
          running_turn: runningTurn,
          events: [
            nativeLifecycleEvent({
              id: "event-tool-started",
              sequence: 3,
              method: "item/started",
              status: "inProgress",
            }),
            nativeLifecycleEvent({
              id: "event-tool-completed",
              sequence: 5,
              method: "item/completed",
              status: "completed",
            }),
            nativePlanEvent({
              id: "event-plan-running",
              sequence: 6,
              steps: [
                { step: "确认演示文稿结构", status: "inProgress" },
                { step: "生成演示文稿", status: "pending" },
              ],
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(within(summary).getByText("正在处理", { exact: true })).toBeVisible()
    expect(within(summary).getByText("20s", { exact: true })).toBeVisible()
    expect(within(summary).getByText("运行了一个命令")).toBeVisible()
    const thinking = within(summary).getByText("正在思考", { exact: true })
    expect(thinking).toBeVisible()
    expect(thinking.closest(".native-activity-summary")).toHaveClass("shimmer")
    expect(thinking.closest('[data-slot="marker-content"]')).not.toBeNull()
    const thinkingRow = thinking.closest('[data-slot="marker"]')
    expect(thinkingRow).toHaveAttribute("role", "status")
    expect(thinkingRow).toHaveAttribute("aria-busy", "true")
    expect(summary.querySelectorAll(".native-activity-item")).toHaveLength(2)
    expect(
      thinking
        .closest(".native-activity-item")
        ?.querySelector(".native-activity-chevron")
    ).toBeNull()
    const command = within(summary).getByRole("button", {
      name: "展开“运行了一个命令”的详情",
    })
    expect(command).toHaveAttribute("aria-expanded", "false")
    fireEvent.click(command)
    expect(command).toHaveAttribute("aria-expanded", "true")
    expect(within(summary).getByText("pnpm test")).toBeVisible()
    expect(within(summary).getByText("正在思考", { exact: true })).toBe(
      thinking
    )
  })

  it("groups both adjoining tools outside the thinking row when reasoning is hidden", () => {
    const turn = {
      ...completedConversation.turns![0]!,
      status: "running" as const,
      completed_at: null,
    }
    const { container } = render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [completedConversation.messages![0]!],
          turns: [turn],
          running_turn: turn,
          events: [
            nativeLifecycleEvent({
              id: "old-command",
              itemId: "old",
              sequence: 1,
              method: "item/completed",
              status: "completed",
              command: "pnpm old-stage",
            }),
            nativeReasoningEvent({
              id: "boundary",
              itemId: "reasoning-stage",
              sequence: 2,
              method: "item/completed",
              content: ["Hidden reasoning boundary"],
            }),
            nativeLifecycleEvent({
              id: "current-command",
              itemId: "current",
              sequence: 3,
              method: "item/completed",
              status: "completed",
              command: "pnpm current-stage",
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )
    const commands = screen.getByRole("button", {
      name: "展开“已运行 2 条命令”的详情",
    })
    fireEvent.click(commands)
    expect(screen.getByText("pnpm current-stage")).toBeVisible()
    expect(screen.getByText("pnpm old-stage")).toBeVisible()
    expect(
      container.querySelector(
        ".turn-thinking-activity .native-activity-details"
      )
    ).toBeNull()
    expect(screen.queryByText("Hidden reasoning boundary")).toBeNull()
  })

  it("keeps thinking visible while named subagents work in the background", () => {
    const runningTurn = {
      id: "turn-1",
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
      completed_at: null,
    }

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [completedConversation.messages![0]!],
          turns: [runningTurn],
          running_turn: runningTurn,
          events: [
            nativeCollabAgentEvent({
              id: "collab-spawning",
              sequence: 2,
              method: "item/started",
              status: "inProgress",
              agents: [
                { agentKey: agentKeyA, status: "notFound" },
                { agentKey: agentKeyB, status: "running" },
                { agentKey: agentKeyC, status: "pendingInit" },
              ],
            }),
            nativeSubAgentActivityEvent({
              id: "agent-a-started",
              sequence: 3,
              kind: "started",
              agentKey: agentKeyA,
              agentLabel: "纽约概览",
            }),
            nativeSubAgentActivityEvent({
              id: "agent-b-started",
              sequence: 4,
              kind: "started",
              agentKey: agentKeyB,
              agentLabel: "纽约历史",
            }),
            nativeSubAgentActivityEvent({
              id: "agent-c-started",
              sequence: 5,
              kind: "started",
              agentKey: agentKeyC,
              agentLabel: "纽约旅行",
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(within(summary).getByText("已开始工作")).toBeVisible()
    expect(within(summary).queryByText("未找到")).toBeNull()
    expect(within(summary).getByText("正在思考", { exact: true })).toBeVisible()
  })

  it.each(["codex", "pi", "dsh", "claude", "ai-sdk"] as const)(
    "shows one thinking row below a quiet %s draft and removes it as soon as text resumes",
    (ai_harness) => {
      vi.useFakeTimers()
      const turn = {
        ...completedConversation.turns![0]!,
        status: "running" as const,
        completed_at: null,
      }
      const itemId = turn.id + ":2"
      const delta = (sequence: number, text: string) => ({
        itemId,
        turnId: turn.id,
        phase: "final_answer" as const,
        sequence,
        createdAt: "2026-07-11T08:00:10.000Z",
        delta: text,
      })
      const draft = appendStreamingMessageDelta({}, delta(4, "图表已修好。"))
      const conversation: Conversation = {
        ...completedConversation,
        ai_harness,
        messages: [completedConversation.messages![0]!, ...Object.values(draft)],
        turns: [turn],
        running_turn: turn,
        events: [
          {
            id: "previous-reasoning",
            type: "conversation.harness.activity",
            turn_id: turn.id,
            sequence_no: 3,
            created_at: "2026-07-11T08:00:09.000Z",
            payload: {
              schema_version: 1,
              index: 3,
              kind: "reasoning",
              item_id: "reasoning-1",
              streaming: false,
              text: "Check the charts.",
            },
          },
        ],
      }
      const thread = (data: Conversation) => (
        <ConversationThread
          conversation={data}
          showReasoning
          onDownload={vi.fn()}
        />
      )
      const { rerender, container } = render(thread(conversation))
      const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms))
      expect(screen.queryByText("正在思考")).toBeNull()
      advance(800)
      const next = appendStreamingMessageDelta(draft, delta(5, "现在汇总报告。"))
      const updated = {
        ...conversation,
        messages: [completedConversation.messages![0]!, ...Object.values(next)],
      }
      rerender(thread(updated))
      advance(800)
      expect(screen.queryByText("正在思考")).toBeNull()
      // Snapshot refreshes without new text must not postpone feedback.
      rerender(
        thread({
          ...updated,
          messages: updated.messages.map((message) => ({ ...message })),
        })
      )
      advance(200)
      const indicator = screen.getByText("正在思考")
      const text = screen.getByText("图表已修好。现在汇总报告。")
      expect(indicator).toBeVisible()
      expect(
        text.compareDocumentPosition(indicator) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(indicator.closest(".shimmer")).toBeVisible()
      expect(screen.getByText("Check the charts.")).not.toHaveClass("shimmer")
      expect(
        container.querySelectorAll(".turn-thinking-activity")
      ).toHaveLength(1)

      const resumed = appendStreamingMessageDelta(next, delta(6, "继续。"))
      rerender(
        thread({
          ...conversation,
          messages: [completedConversation.messages![0]!, ...Object.values(resumed)],
        })
      )
      expect(screen.queryByText("正在思考")).toBeNull()
      expect(screen.getByText("图表已修好。现在汇总报告。继续。")).toBeVisible()
      advance(1_000)
      expect(screen.getByText("正在思考")).toBeVisible()
      rerender(
        thread({
          ...conversation,
          messages: [
            completedConversation.messages![0]!,
            { ...resumed[itemId]!, streaming: false },
          ],
        })
      )
      advance(2_000)
      expect(screen.queryByText("正在思考")).toBeNull()
    }
  )

  it("hands off a quiet commentary stream to the next tool without a stale thinking row", () => {
    vi.useFakeTimers()
    const turn = {
      ...completedConversation.turns![0]!,
      status: "running" as const,
      completed_at: null,
    }
    const conversation: Conversation = {
      ...completedConversation,
      messages: [
        completedConversation.messages![0]!,
        {
          id: "progress",
          turn_id: turn.id,
          role: "assistant",
          phase: "commentary",
          streaming: true,
          content: "现在汇总报告。",
          event_sequence_no: 1,
        },
      ],
      turns: [turn],
      running_turn: turn,
    }
    const { rerender } = render(
      <ConversationThread conversation={conversation} onDownload={vi.fn()} />
    )
    act(() => vi.advanceTimersByTime(1_000))
    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(summary).toHaveTextContent(/现在汇总报告。.*正在思考/)
    rerender(
      <ConversationThread
        conversation={{
          ...conversation,
          events: [
            nativeLifecycleEvent({
              id: "next-command",
              sequence: 2,
              method: "item/started",
              status: "inProgress",
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )
    act(() => vi.advanceTimersByTime(2_000))
    expect(screen.queryByText("正在思考")).toBeNull()
    expect(screen.getByText("正在运行一个命令")).toBeVisible()
    rerender(
      <ConversationThread
        conversation={{
          ...conversation,
          events: [
            nativeLifecycleEvent({
              id: "command-finished",
              sequence: 3,
              method: "item/completed",
              status: "completed",
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )
    expect(summary).toHaveTextContent(/运行了一个命令.*正在思考/)
    expect(summary.querySelectorAll(".shimmer")).toHaveLength(1)
  })

  it("cancels quiet draft feedback for a blocking request, retry, interruption, or terminal turn", () => {
    vi.useFakeTimers()
    const now = "2026-07-11T08:00:03.000Z"
    const turn = {
      id: "turn-1",
      status: "running" as const,
      started_at: now,
    }
    const conversation: Conversation = {
      ...completedConversation,
      turns: [turn],
      running_turn: turn,
      messages: [
        completedConversation.messages![0]!,
        {
          ...completedConversation.messages![1]!,
          phase: "final_answer",
          streaming: true,
        },
      ],
    }
    const thread = (data: Conversation, retrying = false) => (
      <ConversationThread
        conversation={data}
        codexRetryNotice={retrying ? { turnId: turn.id, count: null } : undefined}
        onDownload={vi.fn()}
      />
    )
    const { rerender } = render(thread(conversation))
    act(() => vi.advanceTimersByTime(500))
    rerender(
      thread({
        ...conversation,
        user_input_requests: [
          {
            id: "request-1",
            conversation_id: conversation.id,
            turn_id: turn.id,
            item_id: "form-1",
            kind: "form",
            server_name: "linksense_core",
            message: "请确认标题",
            requested_schema: {
              type: "object",
              properties: { title: { type: "string", title: "标题" } },
              required: ["title"],
            },
            ui_hints: {},
            response_semantics: { kind: "input" },
            waiting_policy: null,
            response_source: null,
            response_content: null,
            status: "pending",
            auto_resolve_at: null,
            resolved_at: null,
            resolved_action: null,
            created_at: now,
            updated_at: now,
          },
        ],
      })
    )
    act(() => vi.advanceTimersByTime(2_000))
    expect(screen.queryByText("正在思考")).toBeNull()
    rerender(thread(conversation))
    act(() => vi.advanceTimersByTime(1_000))
    expect(screen.getByText("正在思考")).toBeVisible()
    rerender(thread(conversation, true))
    expect(screen.queryByText("正在思考")).toBeNull()
    const stopping = { ...turn, interrupt_requested_at: now }
    rerender(
      thread({ ...conversation, turns: [stopping], running_turn: stopping })
    )
    act(() => vi.advanceTimersByTime(2_000))
    expect(screen.queryByText("正在思考")).toBeNull()
    for (const status of ["completed", "interrupted", "failed"] as const) {
      rerender(
        thread({
          ...conversation,
          turns: [{ ...turn, status, completed_at: now }],
          running_turn: null,
        })
      )
      act(() => vi.advanceTimersByTime(2_000))
      expect(screen.queryByText("正在思考")).toBeNull()
    }
  })

  it("does not flash thinking after the final answer is already visible", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T08:00:12.000Z"))
    const runningTurn = {
      id: "turn-1",
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
      completed_at: null,
    }
    const userMessage = completedConversation.messages!.find(
      (message) => message.role === "user"
    )!

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            userMessage,
            {
              id: "message-final",
              role: "assistant",
              turn_id: "turn-1",
              phase: "final_answer",
              content: "你好！有什么需要我帮忙的吗？",
              created_at: "2026-07-11T08:00:12.000Z",
              streaming: false,
            },
          ],
          turns: [runningTurn],
          running_turn: runningTurn,
        }}
        onDownload={vi.fn()}
      />
    )

    expect(
      within(screen.getByRole("article", { name: "助手回复" })).getByText(
        "你好！有什么需要我帮忙的吗？"
      )
    ).toBeVisible()

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(within(summary).getByText("正在处理", { exact: true })).toBeVisible()
    expect(within(summary).queryByText("正在思考", { exact: true })).toBeNull()
    expect(summary.querySelector(".turn-thinking-activity")).toBeNull()
    expect(summary.querySelector(".activity-panel")).toBeNull()
  })

  it("does not reserve an empty activity panel above a streaming final answer", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T08:00:12.000Z"))
    const runningTurn = {
      id: "turn-1",
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
      completed_at: null,
    }
    const userMessage = completedConversation.messages!.find(
      (message) => message.role === "user"
    )!

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            userMessage,
            {
              id: "message-final",
              role: "assistant",
              turn_id: "turn-1",
              phase: "final_answer",
              content: "我可以帮你：",
              created_at: "2026-07-11T08:00:12.000Z",
              streaming: true,
            },
          ],
          turns: [runningTurn],
          running_turn: runningTurn,
        }}
        onDownload={vi.fn()}
      />
    )

    expect(
      within(screen.getByRole("article", { name: "助手回复" })).getByText(
        "我可以帮你："
      )
    ).toBeVisible()

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(within(summary).getByText("正在处理", { exact: true })).toBeVisible()
    expect(within(summary).queryByText("正在思考", { exact: true })).toBeNull()
    expect(summary.querySelector(".activity-panel")).toBeNull()
  })

  it("reserves a stable assistant action row while streaming and fills it after completion", () => {
    const runningTurn = {
      id: "turn-1",
      status: "running" as const,
      model: "gpt-5.6-luna",
      started_at: "2026-07-11T08:00:00.000Z",
      completed_at: null,
    }
    const userMessage = completedConversation.messages!.find(
      (message) => message.role === "user"
    )!
    const streamingAssistantMessage = {
      id: "message-final",
      role: "assistant" as const,
      turn_id: "turn-1",
      phase: "final_answer" as const,
      content: "还可以继续补充",
      created_at: "2026-07-11T14:25:00",
      streaming: true,
    }
    const modelCatalog = [
      {
        id: "gpt-5.6-luna",
        display_name: "GPT-5.6 Luna",
        enabled: true,
        context_window: null,
        supported_reasoning_efforts: ["medium" as const],
        default_reasoning_effort: "medium" as const,
      },
    ]
    const { rerender } = render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [userMessage, streamingAssistantMessage],
          turns: [runningTurn],
          running_turn: runningTurn,
        }}
        modelCatalog={modelCatalog}
        onDownload={vi.fn()}
      />
    )

    let assistantMessage = screen.getByRole("article", { name: "助手回复" })
    expect(within(assistantMessage).getByText("还可以继续补充")).toBeVisible()
    const streamingActions = assistantMessage.querySelector(".message-actions")
    expect(streamingActions).not.toBeNull()
    expect(streamingActions).toHaveAttribute("aria-hidden", "true")
    expect(streamingActions).toHaveAttribute("data-placeholder", "true")
    expect(
      within(assistantMessage).queryByRole("button", { name: "复制消息" })
    ).toBeNull()
    expect(within(assistantMessage).queryByText("14:25")).toBeNull()
    expect(within(assistantMessage).queryByText("GPT-5.6 Luna")).toBeNull()

    rerender(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            userMessage,
            {
              ...streamingAssistantMessage,
              streaming: false,
            },
          ],
          turns: [
            {
              ...runningTurn,
              status: "completed",
              completed_at: "2026-07-11T08:00:15.000Z",
            },
          ],
          running_turn: null,
        }}
        modelCatalog={modelCatalog}
        onDownload={vi.fn()}
      />
    )

    assistantMessage = screen.getByRole("article", { name: "助手回复" })
    expect(assistantMessage.querySelector(".message-actions")).toBe(
      streamingActions
    )
    expect(streamingActions).not.toHaveAttribute("aria-hidden")
    expect(streamingActions).not.toHaveAttribute("data-placeholder")
    expect(
      within(assistantMessage).getByRole("button", { name: "复制消息" })
    ).toBeVisible()
    expect(within(assistantMessage).getByText("14:25")).toBeVisible()
    expect(within(assistantMessage).getByText("GPT-5.6 Luna")).toBeVisible()
  })

  it("renders the current Codex retry count and ignores historical retry events", () => {
    const runningTurn = {
      id: "turn-1",
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
      completed_at: null,
    }
    const completedToolEvents = [
      nativeLifecycleEvent({
        id: "event-tool-started",
        sequence: 3,
        method: "item/started",
        status: "inProgress",
      }),
      nativeLifecycleEvent({
        id: "event-tool-completed",
        sequence: 5,
        method: "item/completed",
        status: "completed",
      }),
    ]
    const conversation = {
      ...completedConversation,
      messages: [completedConversation.messages![0]!],
      turns: [runningTurn],
      running_turn: runningTurn,
      events: [
        ...completedToolEvents,
        nativeReconnectEvent({ id: "event-reconnecting", sequence: 7 }),
      ],
    }
    const { rerender } = render(
      <ConversationThread conversation={conversation} onDownload={vi.fn()} />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(
      within(summary).queryByText(/正在重试/u)
    ).toBeNull()
    expect(within(summary).getByText("正在思考", { exact: true })).toBeVisible()

    rerender(
      <ConversationThread
        conversation={conversation}
        codexRetryNotice={{
          turnId: "turn-1",
          count: { attempt: 2, total: 5 },
        }}
        onDownload={vi.fn()}
      />
    )

    const reconnecting = within(summary).getByText("正在重试（2/5）", {
      exact: true,
    })
    const reconnectingRow = reconnecting.closest(".turn-reconnecting-activity")
    expect(reconnectingRow).toHaveAttribute("role", "status")
    expect(reconnectingRow).toHaveAttribute("aria-busy", "true")
    expect(reconnectingRow?.querySelector(".lucide-wifi")).not.toBeNull()
    expect(reconnecting).toHaveClass("shimmer")
    expect(reconnectingRow?.querySelectorAll(".shimmer")).toHaveLength(1)
    expect(within(summary).queryByText("正在思考", { exact: true })).toBeNull()

    rerender(
      <ConversationThread
        conversation={conversation}
        codexRetryNotice={{ turnId: "old-turn", count: { attempt: 1, total: 5 } }}
        onDownload={vi.fn()}
      />
    )

    expect(
      within(summary).queryByText(/正在重试/u)
    ).toBeNull()
    expect(within(summary).getByText("正在思考", { exact: true })).toBeVisible()
  })

  it("renders native retry exhaustion as a normal failed turn without a retry notice", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [completedConversation.messages![0]!],
          turns: [
            {
              id: "turn-1",
              status: "failed",
              started_at: "2026-07-11T08:00:00.000Z",
              completed_at: "2026-07-11T08:01:15.000Z",
            },
          ],
          running_turn: null,
          events: [
            nativeLifecycleEvent({
              id: "event-interrupted-command",
              sequence: 3,
              method: "item/started",
              status: "inProgress",
            }),
          ],
        }}
        codexRetryNotice={{ turnId: "turn-1", count: { attempt: 5, total: 5 } }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    const failedStatus = within(summary).getByText("执行失败", { exact: true })
    expect(failedStatus).toBeVisible()
    expect(failedStatus).toHaveClass("turn-status")
    expect(summary.querySelector(".turn-reconnect-failure")).toBeNull()
    expect(within(summary).queryByText(/正在重试/u)).not.toBeInTheDocument()
    expect(
      within(summary).queryByText("正在思考", { exact: true })
    ).not.toBeInTheDocument()
    expect(summary.querySelector('[aria-busy="true"]')).toBeNull()
    expect(summary.querySelector(".animate-spin")).toBeNull()
    expect(summary.querySelector(".shimmer")).toBeNull()
  })

  it("renders a static summary without an empty disclosure when no steps exist", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            completedConversation.messages![0]!,
            {
              id: "message-empty-commentary",
              role: "assistant",
              turn_id: "turn-1",
              phase: "commentary",
              content: " \n ",
            },
            completedConversation.messages![1]!,
          ],
          activities: [
            {
              id: "activity-hidden-capability",
              turn_id: "turn-1",
              type: "capability_attached",
              capability_name: "pptx",
            },
          ],
          events: [],
          loaded_capabilities: [],
          priority_capabilities: [],
          used_capabilities: [],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(within(summary).getByText("用时", { exact: true })).toBeVisible()
    expect(within(summary).getByText("3s", { exact: true })).toBeVisible()
    expect(within(summary).queryByRole("button")).toBeNull()
    expect(summary.querySelector("svg")).toBeNull()
    expect(summary.querySelector(".activity-panel")).toBeNull()
    expect(screen.queryByText("暂无可展示的执行步骤")).toBeNull()
  })

  it("renders a proposed plan card separately from an ordinary final answer", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            completedConversation.messages![0]!,
            {
              id: "message-proposed-plan",
              role: "assistant",
              turn_id: "turn-1",
              phase: "final_answer",
              output_kind: "plan",
              content: "## 实施方案\n\n- 先检查现有实现\n- 再补齐测试",
              created_at: "2026-07-11T15:53:00",
            },
            {
              id: "message-ordinary-final",
              role: "assistant",
              turn_id: "turn-1",
              phase: "final_answer",
              output_kind: "agent_message",
              content: "普通最终答复",
              created_at: "2026-07-11T15:54:00",
            },
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const plan = screen.getByRole("region", { name: "方案" })
    expect(plan.closest(".message-content")).toHaveClass("w-full")
    expect(
      within(plan).getByRole("heading", { name: "实施方案" })
    ).toBeVisible()
    expect(within(plan).getByText("先检查现有实现")).toBeVisible()
    expect(within(plan).queryByText("普通最终答复")).toBeNull()

    const finalAnswer = screen.getByText("普通最终答复")
    expect(finalAnswer).toBeVisible()
    expect(
      finalAnswer.closest('[data-testid="conversation-proposed-plan"]')
    ).toBeNull()
    expect(screen.getAllByRole("article", { name: "助手回复" })).toHaveLength(2)
  })

  it("renders a tagged plan inside a historical agent message without exposing its markers", async () => {
    const interaction = userEvent.setup()
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue()
    const content = [
      "这是计划前的说明。",
      "",
      "<proposed_plan>",
      "## 霓虹俄罗斯方块",
      "",
      "- 实现游戏棋盘",
      "</proposed_plan>",
      "",
      "这是计划后的补充。",
    ].join("\n")

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            completedConversation.messages![0]!,
            {
              id: "message-tagged-agent-plan",
              role: "assistant",
              turn_id: "turn-1",
              phase: "final_answer",
              output_kind: "agent_message",
              content,
              created_at: "2026-07-11T15:54:00",
            },
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const assistant = screen.getByRole("article", { name: "助手回复" })
    const plan = within(assistant).getByRole("region", { name: "方案" })
    expect(plan.closest(".message-content")).toHaveClass("w-full")
    expect(
      within(plan).getByRole("heading", { name: "霓虹俄罗斯方块" })
    ).toBeVisible()
    expect(within(plan).getByText("实现游戏棋盘")).toBeVisible()
    expect(within(plan).queryByText("这是计划前的说明。")).toBeNull()
    expect(within(plan).queryByText("这是计划后的补充。")).toBeNull()
    expect(within(assistant).getByText("这是计划前的说明。")).toBeVisible()
    expect(within(assistant).getByText("这是计划后的补充。")).toBeVisible()
    expect(assistant).not.toHaveTextContent("<proposed_plan>")
    expect(assistant).not.toHaveTextContent("</proposed_plan>")

    await interaction.click(
      within(assistant).getByRole("button", { name: "复制消息" })
    )
    expect(writeText).toHaveBeenLastCalledWith(
      [
        "这是计划前的说明。",
        "",
        "## 霓虹俄罗斯方块",
        "",
        "- 实现游戏棋盘",
        "",
        "这是计划后的补充。",
      ].join("\n")
    )
  })

  it("keeps knowledge citations at their original segments in a tagged agent plan", () => {
    const before = "😀计划前说明。"
    const planContent = "计划实施内容。"
    const after = "计划后补充。"
    const content = [
      before,
      "",
      "<proposed_plan>",
      planContent,
      "</proposed_plan>",
      "",
      after,
    ].join("\n")
    const summary = {
      knowledge_base_name: "产品知识库",
      document_name: "规划说明.pdf",
      title_path: ["实施方案"],
      page_numbers: [1],
    }

    render(
      <MemoryRouter>
        <ConversationThread
          conversation={{
            ...completedConversation,
            messages: [
              completedConversation.messages![0]!,
              {
                id: "message-tagged-agent-plan-with-citations",
                role: "assistant",
                turn_id: "turn-1",
                phase: "final_answer",
                output_kind: "agent_message",
                content,
                created_at: "2026-07-11T15:54:00",
                knowledge_citations: [
                  {
                    citation_id: "10000000-0000-4000-8000-000000000021",
                    citation_no: 1,
                    summary,
                    anchors: [
                      {
                        occurrence_no: 1,
                        after_offset_utf16: "😀".length,
                      },
                    ],
                  },
                  {
                    citation_id: "10000000-0000-4000-8000-000000000022",
                    citation_no: 2,
                    summary,
                    anchors: [
                      {
                        occurrence_no: 2,
                        after_offset_utf16:
                          content.indexOf(planContent) + planContent.length,
                      },
                    ],
                  },
                  {
                    citation_id: "10000000-0000-4000-8000-000000000023",
                    citation_no: 3,
                    summary,
                    anchors: [
                      {
                        occurrence_no: 3,
                        after_offset_utf16:
                          content.indexOf(after) + after.length,
                      },
                    ],
                  },
                  {
                    citation_id: "10000000-0000-4000-8000-000000000024",
                    citation_no: 4,
                    summary,
                    anchors: [
                      {
                        occurrence_no: 4,
                        after_offset_utf16:
                          content.indexOf("<proposed_plan>") +
                          "<proposed_plan>".length,
                      },
                    ],
                  },
                ],
              },
            ],
          }}
          onDownload={vi.fn()}
        />
      </MemoryRouter>
    )

    const assistant = screen.getByRole("article", { name: "助手回复" })
    const plan = within(assistant).getByRole("region", { name: "方案" })
    const markdownSegments = assistant.querySelectorAll(".assistant-markdown")
    expect(markdownSegments).toHaveLength(3)
    expect(markdownSegments[0]).toHaveTextContent("😀1计划前说明。")
    expect(
      within(markdownSegments[0] as HTMLElement).getByRole("link", {
        name: "打开知识库引用 1",
      })
    ).toBeVisible()
    expect(
      within(markdownSegments[0] as HTMLElement).queryByRole("link", {
        name: "打开知识库引用 2",
      })
    ).toBeNull()
    expect(
      within(markdownSegments[0] as HTMLElement).queryByRole("link", {
        name: "打开知识库引用 3",
      })
    ).toBeNull()
    expect(
      within(markdownSegments[0] as HTMLElement).queryByRole("link", {
        name: "打开知识库引用 4",
      })
    ).toBeNull()
    expect(plan).toHaveTextContent(`${planContent}2`)
    expect(
      within(plan).getByRole("link", { name: "打开知识库引用 2" })
    ).toBeVisible()
    expect(
      within(plan).queryByRole("link", { name: "打开知识库引用 1" })
    ).toBeNull()
    expect(
      within(plan).queryByRole("link", { name: "打开知识库引用 3" })
    ).toBeNull()
    expect(
      within(plan).queryByRole("link", { name: "打开知识库引用 4" })
    ).toBeNull()
    expect(markdownSegments[2]).toHaveTextContent(`${after}3`)
    expect(
      within(markdownSegments[2] as HTMLElement).getByRole("link", {
        name: "打开知识库引用 3",
      })
    ).toBeVisible()
    expect(
      within(markdownSegments[2] as HTMLElement).queryByRole("link", {
        name: "打开知识库引用 1",
      })
    ).toBeNull()
    expect(
      within(markdownSegments[2] as HTMLElement).queryByRole("link", {
        name: "打开知识库引用 2",
      })
    ).toBeNull()
    expect(
      within(markdownSegments[2] as HTMLElement).queryByRole("link", {
        name: "打开知识库引用 4",
      })
    ).toBeNull()
    expect(
      within(assistant).getAllByRole("link", {
        name: /打开知识库引用/u,
      })
    ).toHaveLength(3)
  })

  it("treats a completed turn with only a proposed plan as successful output", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            completedConversation.messages![0]!,
            {
              id: "message-plan-only",
              role: "assistant",
              turn_id: "turn-1",
              phase: "final_answer",
              output_kind: "plan",
              content: "## 唯一方案输出\n\n1. 核对边界\n2. 等待用户确认",
              created_at: "2026-07-11T15:54:00",
            },
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    expect(screen.getByRole("region", { name: "方案" })).toBeVisible()
    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(within(summary).getByText("用时", { exact: true })).toBeVisible()
    expect(within(summary).queryByText("失败", { exact: true })).toBeNull()
    expect(
      screen.queryByText("本轮执行已结束，但没有产出可展示的内容，请重新执行。")
    ).toBeNull()
  })

  it("hides only the synthetic implement message matched by follow-up turn id", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            {
              id: "message-implement-request",
              role: "user",
              turn_id: "turn-plan-implement",
              content: "Implement the plan.",
              created_at: "2026-07-11T15:40:00",
            },
            {
              id: "message-implement-plan",
              role: "assistant",
              turn_id: "turn-plan-implement",
              output_kind: "plan",
              content: "## 实施计划\n\n- 执行变更",
              created_at: "2026-07-11T15:41:00",
            },
            {
              id: "message-synthetic-implement",
              role: "user",
              turn_id: "turn-implement-follow-up",
              content: "Implement the plan.",
              created_at: "2026-07-11T15:42:00",
            },
            {
              id: "message-implemented-result",
              role: "assistant",
              turn_id: "turn-implement-follow-up",
              phase: "final_answer",
              content: "实施已完成",
              created_at: "2026-07-11T15:43:00",
            },
            {
              id: "message-revise-request",
              role: "user",
              turn_id: "turn-plan-revise",
              content: "请再制定一份发布计划",
              created_at: "2026-07-11T15:44:00",
            },
            {
              id: "message-revise-plan",
              role: "assistant",
              turn_id: "turn-plan-revise",
              output_kind: "plan",
              content: "## 发布计划\n\n- 发布新版本",
              created_at: "2026-07-11T15:45:00",
            },
            {
              id: "message-revision-feedback",
              role: "user",
              turn_id: "turn-revise-follow-up",
              content: "请在计划中增加回滚步骤。",
              created_at: "2026-07-11T15:46:00",
            },
            {
              id: "message-revised-result",
              role: "assistant",
              turn_id: "turn-revise-follow-up",
              phase: "final_answer",
              content: "已根据反馈修改方案",
              created_at: "2026-07-11T15:47:00",
            },
          ],
          turns: [
            {
              id: "turn-plan-implement",
              status: "completed",
              started_at: "2026-07-11T15:40:00",
              completed_at: "2026-07-11T15:41:00",
            },
            {
              id: "turn-implement-follow-up",
              status: "completed",
              started_at: "2026-07-11T15:42:00",
              completed_at: "2026-07-11T15:43:00",
            },
            {
              id: "turn-plan-revise",
              status: "completed",
              started_at: "2026-07-11T15:44:00",
              completed_at: "2026-07-11T15:45:00",
            },
            {
              id: "turn-revise-follow-up",
              status: "completed",
              started_at: "2026-07-11T15:46:00",
              completed_at: "2026-07-11T15:47:00",
            },
          ],
          plan_reviews: [
            {
              id: "10000000-0000-4000-8000-000000000001",
              conversation_id: completedConversation.id,
              source_turn_id: "turn-plan-implement",
              plan_message_id: "message-implement-plan",
              status: "resolved",
              decision: "implement",
              follow_up_turn_id: "turn-implement-follow-up",
              resolved_at: "2026-07-11T15:42:00",
              created_at: "2026-07-11T15:41:00",
              updated_at: "2026-07-11T15:42:00",
            },
            {
              id: "10000000-0000-4000-8000-000000000002",
              conversation_id: completedConversation.id,
              source_turn_id: "turn-plan-revise",
              plan_message_id: "message-revise-plan",
              status: "resolved",
              decision: "revise",
              follow_up_turn_id: "turn-revise-follow-up",
              resolved_at: "2026-07-11T15:46:00",
              created_at: "2026-07-11T15:45:00",
              updated_at: "2026-07-11T15:46:00",
            },
          ],
          running_turn: null,
        }}
        onDownload={vi.fn()}
      />
    )

    expect(screen.getAllByText("Implement the plan.")).toHaveLength(1)
    expect(
      document.getElementById(
        "conversation-message-message-synthetic-implement"
      )
    ).toBeNull()
    expect(screen.getByText("请在计划中增加回滚步骤。")).toBeVisible()
    expect(screen.getByText("实施已完成")).toBeVisible()
    expect(screen.getByText("已根据反馈修改方案")).toBeVisible()
  })

  it("keeps the latest native execution plan in a completed turn summary", async () => {
    const interaction = userEvent.setup()
    const onActivityDisclosureToggle = vi.fn()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          activities: [],
          turn_file_change_counts: { "turn-1": 4 },
          events: [
            nativePlanEvent({
              id: "plan-old",
              sequence: 2,
              steps: [
                { step: "检查旧计划", status: "inProgress" },
                { step: "旧步骤", status: "pending" },
              ],
            }),
            nativePlanEvent({
              id: "plan-latest",
              sequence: 8,
              steps: [
                { step: "核对现有实现", status: "completed" },
                { step: "实现右上角清单", status: "completed" },
                { step: "完成回归测试", status: "completed" },
              ],
            }),
          ],
        }}
        onDownload={vi.fn()}
        onActivityDisclosureToggle={onActivityDisclosureToggle}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(within(summary).queryByText("执行计划")).toBeNull()

    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )

    expect(onActivityDisclosureToggle).toHaveBeenCalledTimes(1)
    expect(within(summary).getByText("执行计划")).toBeVisible()
    expect(within(summary).getByText("第 3 / 3 步")).toBeVisible()
    expect(within(summary).getByText("4 个文件已更改")).toBeVisible()
    expect(within(summary).getByText("实现右上角清单")).toBeVisible()
    expect(within(summary).queryByText("旧步骤")).toBeNull()
    expect(
      within(summary).getByText("完成回归测试").closest("li")
    ).toHaveAttribute("data-status", "completed")
  })

  it("keeps commentary prominent until the native final answer has visible content", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            completedConversation.messages![0]!,
            {
              id: "message-commentary",
              role: "assistant",
              turn_id: "turn-1",
              item_id: "agent-commentary",
              phase: "commentary",
              content: "我正在等待最终答案",
            },
          ],
          turns: [
            {
              id: "turn-1",
              status: "running",
              started_at: "2026-07-11T08:00:00.000Z",
              completed_at: null,
            },
          ],
          running_turn: {
            id: "turn-1",
            status: "running",
            started_at: "2026-07-11T08:00:00.000Z",
            completed_at: null,
          },
          events: [nativeFinalAnswerStartedEvent()],
        }}
        onDownload={vi.fn()}
      />
    )

    const commentary = screen
      .getByText("我正在等待最终答案")
      .closest(".process-commentary")
    expect(commentary).toHaveAttribute("data-final-answer-visible", "false")
    expect(screen.queryByRole("article", { name: "助手回复" })).toBeNull()
  })

  it("mutes legacy commentary when a completed turn uses its last unphased message as the final answer", async () => {
    const interaction = userEvent.setup()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            completedConversation.messages![0]!,
            {
              id: "message-legacy-commentary",
              role: "assistant",
              turn_id: "turn-1",
              content: "旧版中间过程",
            },
            {
              id: "message-legacy-final",
              role: "assistant",
              turn_id: "turn-1",
              content: "旧版最终答案",
            },
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )
    expect(
      within(summary).getByText("旧版中间过程").closest(".process-commentary")
    ).toHaveAttribute("data-final-answer-visible", "true")
    expect(
      within(screen.getByRole("article", { name: "助手回复" })).getByText(
        "旧版最终答案"
      )
    ).toBeVisible()
  })

  it("localizes gateway failures in historical turn summaries and legacy error activities", async () => {
    const body = JSON.stringify({
      error: {
        code: "model_provider_rate_limited",
        message: "private-provider-diagnostic",
      },
    })
    const interaction = userEvent.setup()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          turns: [
            {
              id: "turn-1",
              status: "failed",
              error_message: body,
              started_at: "2026-07-11T08:00:00.000Z",
              completed_at: "2026-07-11T08:00:03.250Z",
            },
          ],
          activities: [
            {
              id: "legacy-error",
              turn_id: "turn-1",
              type: "error",
              label: body,
            },
          ],
        }}
        onDownload={vi.fn()}
      />
    )
    const summary = screen.getByTestId("turn-summary-turn-1")
    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )
    expect(
      within(summary).getAllByText(
        "模型渠道触发限流或用量限制。请稍后重试，或联系管理员检查渠道额度。"
      )
    ).toHaveLength(2)
    expect(summary).not.toHaveTextContent("private-provider-diagnostic")
    expect(summary).not.toHaveTextContent("model_provider_rate_limited")
  })

  it("keeps unphased commentary prominent when a failed turn has no final answer", async () => {
    const interaction = userEvent.setup()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            completedConversation.messages![0]!,
            {
              id: "message-failed-commentary",
              role: "assistant",
              turn_id: "turn-1",
              content: "失败前中间过程",
            },
            {
              id: "message-failed-tail",
              role: "assistant",
              turn_id: "turn-1",
              content: "任务未能完成",
            },
          ],
          turns: [
            {
              id: "turn-1",
              status: "failed",
              error_message: "模型服务拒绝请求：服务用量已达上限。",
              started_at: "2026-07-11T08:00:00.000Z",
              completed_at: "2026-07-11T08:00:03.250Z",
            },
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )
    expect(
      within(summary).getByText("模型服务拒绝请求：服务用量已达上限。")
    ).toBeVisible()
    expect(
      within(summary).queryByText("本轮执行失败。你可以调整输入后继续重试。")
    ).toBeNull()
    expect(
      within(summary).getByText("失败前中间过程").closest(".process-commentary")
    ).toHaveAttribute("data-final-answer-visible", "false")
  })

  it.each([[undefined, "本轮执行失败。你可以调整输入后继续重试。"]])(
    "projects the persisted failure reason %s after reopening the task",
    async (errorCode, message) => {
      const interaction = userEvent.setup()
      render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            turns: [
              {
                id: "turn-1",
                status: "failed",
                error_code: errorCode,
                started_at: "2026-07-11T08:00:00.000Z",
                completed_at: "2026-07-11T08:00:03.250Z",
              },
            ],
          }}
          onDownload={vi.fn()}
        />
      )

      const summary = screen.getByTestId("turn-summary-turn-1")
      await interaction.click(
        within(summary).getByRole("button", { name: "展开中间过程" })
      )
      expect(within(summary).getByText(message)).toBeVisible()
    }
  )

  it("does not expose the internal execution platform from a raw turn failure", async () => {
    const interaction = userEvent.setup()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          turns: [
            {
              id: "turn-1",
              status: "failed",
              error_message: "CodeX app-server failed to start.",
              started_at: "2026-07-11T08:00:00.000Z",
              completed_at: "2026-07-11T08:00:03.250Z",
            },
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )
    expect(
      within(summary).getByText("本轮执行失败。你可以调整输入后继续重试。")
    ).toBeVisible()
    expect(within(summary).queryByText(/codex/iu)).not.toBeInTheDocument()
  })

  it("shows a generated file card only after its final-answer turn finishes", () => {
    const file = {
      id: "artifact-deferred-final",
      name: "final-report.pdf",
      mime_type: "application/pdf",
      size: 1_024,
      kind: "artifact" as const,
      turn_id: "turn-1",
      download_available: true,
    }
    const runningTurn = {
      ...completedConversation.turns![0]!,
      status: "running" as const,
      completed_at: null,
    }
    const runningConversation: Conversation = {
      ...completedConversation,
      turns: [runningTurn],
      running_turn: runningTurn,
      messages: [
        completedConversation.messages![0]!,
        {
          ...completedConversation.messages![1]!,
          phase: "final_answer",
          artifacts: [file],
        },
      ],
      artifacts: [file],
    }
    const onDownload = vi.fn()
    const { rerender } = render(
      <ConversationThread
        conversation={runningConversation}
        onDownload={onDownload}
      />
    )

    expect(screen.getByText("处理完成")).toBeVisible()
    expect(
      screen.queryByRole("button", { name: "下载 final-report.pdf" })
    ).toBeNull()

    rerender(
      <ConversationThread
        conversation={{
          ...runningConversation,
          turns: [{ ...runningTurn, status: "completed" }],
          running_turn: null,
        }}
        onDownload={onDownload}
      />
    )

    expect(
      screen.getAllByRole("button", { name: "下载 final-report.pdf" })
    ).toHaveLength(1)
  })

  it.each(["failed", "interrupted"] as const)(
    "shows a generated file without a final answer after its turn is %s",
    (status) => {
      const file = {
        id: `artifact-${status}`,
        name: `${status}-report.pdf`,
        mime_type: "application/pdf",
        size: 1_024,
        kind: "artifact" as const,
        turn_id: "turn-1",
        download_available: true,
      }
      const runningTurn = {
        ...completedConversation.turns![0]!,
        status: "running" as const,
        completed_at: null,
      }
      const runningConversation: Conversation = {
        ...completedConversation,
        messages: [completedConversation.messages![0]!],
        turns: [runningTurn],
        running_turn: runningTurn,
        artifacts: [file],
      }
      const { rerender } = render(
        <ConversationThread
          conversation={runningConversation}
          onDownload={vi.fn()}
        />
      )

      expect(
        screen.queryByRole("button", { name: `下载 ${file.name}` })
      ).toBeNull()

      rerender(
        <ConversationThread
          conversation={{
            ...runningConversation,
            turns: [{ ...runningTurn, status }],
            running_turn: null,
          }}
          onDownload={vi.fn()}
        />
      )

      expect(
        screen.getByRole("button", { name: `下载 ${file.name}` })
      ).toBeVisible()
    }
  )

  it("shows one gallery image per content after generation, renaming, and re-registering a previous turn image", async () => {
    const portrait = {
      id: "30000000-0000-4000-8000-000000000041",
      name: "generated-portrait.png",
      size: 1024,
      kind: "artifact" as const,
      mime_type: "image/png",
      turn_id: "turn-1",
      checksum_sha256: "a".repeat(64),
      download_available: true,
    }
    const generated = {
      ...portrait,
      id: "30000000-0000-4000-8000-000000000042",
      name: "generated-hunting.png",
      turn_id: "turn-2",
      checksum_sha256: "b".repeat(64),
    }
    const renamed = {
      ...generated,
      id: "30000000-0000-4000-8000-000000000043",
      name: "lion-hunting.png",
    }
    const copiedPortrait = {
      ...portrait,
      id: "30000000-0000-4000-8000-000000000044",
      name: "lion-portrait.png",
      turn_id: "turn-2",
    }
    const onDownload = vi.fn()
    const loadArtifactPreview = vi.fn(async (file: ConversationFile) => ({
      url: `https://files.example.test/${file.id}.png`,
      expiresAt: "2099-01-01T00:00:00.000Z",
    }))
    const conversation: Conversation = {
      ...completedConversation,
      turns: [
        completedConversation.turns![0]!,
        { ...completedConversation.turns![0]!, id: "turn-2" },
      ],
      messages: [
        { ...completedConversation.messages![1]!, artifacts: [portrait] },
        {
          id: "final-2",
          role: "assistant",
          turn_id: "turn-2",
          phase: "final_answer",
          content: "[追捕](lion-hunting.png) [上一张肖像](lion-portrait.png)",
          artifacts: [generated, renamed, copiedPortrait],
        },
      ],
    }
    const { rerender } = render(
      <ConversationThread
        conversation={{
          ...conversation,
          turns: [
            completedConversation.turns![0]!,
            { id: "turn-2", status: "running" },
          ],
          running_turn: { id: "turn-2", status: "running" },
        }}
        onDownload={onDownload}
        loadArtifactPreview={loadArtifactPreview}
      />
    )
    expect(screen.queryByText(renamed.name)).toBeNull()
    rerender(
      <ConversationThread
        conversation={conversation}
        onDownload={onDownload}
        loadArtifactPreview={loadArtifactPreview}
      />
    )

    // A fresh detail response must produce the same cards as completion.
    rerender(
      <ConversationThread
        conversation={structuredClone(conversation)}
        onDownload={onDownload}
        loadArtifactPreview={loadArtifactPreview}
      />
    )

    const first = screen
      .getByTestId("turn-summary-turn-1")
      .closest<HTMLElement>("[data-conversation-row]")
    const second = screen
      .getByTestId("turn-summary-turn-2")
      .closest<HTMLElement>("[data-conversation-row]")
    if (!first || !second) throw new Error("Missing conversation turn rows")
    await waitFor(() =>
      expect(
        within(first).getByRole("img", { name: portrait.name })
      ).toBeVisible()
    )
    expect(
      within(second).getByRole("img", { name: renamed.name })
    ).toBeVisible()
    expect(
      within(second).queryByRole("img", { name: generated.name })
    ).toBeNull()
    expect(
      within(second).queryByRole("img", { name: copiedPortrait.name })
    ).toBeNull()
    expect(
      second.querySelectorAll('[data-slot="generated-image"]')
    ).toHaveLength(1)
    expect(document.querySelector(".artifact-image-tile")).toBeNull()
    fireEvent.click(
      within(second).getByRole("button", { name: `下载 ${renamed.name}` })
    )
    expect(onDownload).toHaveBeenCalledWith(renamed)
  })

  it.each(
    supportedLanguages.flatMap((language) => [
      {
        language,
        type: "system_capability_used",
        capabilityName: "LinkSense File Service",
        showBadge: false,
      },
      {
        language,
        type: "tool_completed",
        capabilityName: "Report exporter",
        showBadge: true,
      },
    ])
  )(
    "renders the expected capability badge for $type in $language",
    async ({ language, type, capabilityName, showBadge }) => {
      await i18n.changeLanguage(language)
      render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            activities: [
              {
                id: "activity-capability-badge",
                turn_id: "turn-1",
                type,
                capability_name: capabilityName,
              },
            ],
          }}
          defaultActivityOpen
          onDownload={vi.fn()}
        />
      )

      const status = screen.getByText(i18n.t(`conversation.activities.${type}`))
      expect(status).toBeVisible()
      const badge = status
        .closest('[data-slot="marker-content"]')
        ?.querySelector(".trace-chip")
      if (showBadge) {
        expect(badge).toHaveTextContent(capabilityName)
      } else {
        expect(badge).toBeNull()
        expect(screen.queryByText(capabilityName)).toBeNull()
      }
    }
  )

  it("collapses native commentary and tool calls while keeping the final answer and artifact visible once", async () => {
    const interaction = userEvent.setup()
    const artifact = {
      id: "artifact-1",
      name: "report.xlsx",
      mime_type:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      size: 90_522,
      kind: "artifact" as const,
      turn_id: "turn-1",
      status: "available",
      created_at: "2026-07-11T08:00:03",
      download_available: true,
    }
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            completedConversation.messages![0]!,
            {
              id: "message-commentary",
              role: "assistant",
              turn_id: "turn-1",
              item_id: "agent-commentary",
              phase: "commentary",
              event_sequence_no: 4,
              created_at: "2026-07-11T08:00:01.000Z",
              content: "我正在检查项目配置",
              artifacts: [artifact],
            },
            {
              id: "message-final",
              role: "assistant",
              turn_id: "turn-1",
              item_id: "agent-final",
              phase: "final_answer",
              event_sequence_no: 6,
              created_at: "2026-07-11T08:00:03.000Z",
              content: "配置检查完成",
              artifacts: [artifact],
            },
          ],
          activities: [
            {
              id: "activity-file-service",
              turn_id: "turn-1",
              type: "system_capability_used",
              capability_name: "LinkSense File Service",
              sequence_no: 5,
              created_at: "2026-07-11T08:00:02.500Z",
            },
          ],
          events: [
            nativeLifecycleEvent({
              id: "event-command-started",
              sequence: 3,
              method: "item/started",
              status: "inProgress",
            }),
            nativeLifecycleEvent({
              id: "event-command-completed",
              sequence: 5,
              method: "item/completed",
              status: "completed",
            }),
          ],
          artifacts: [artifact],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    const finalReply = screen.getByRole("article", { name: "助手回复" })
    expect(within(finalReply).getByText("配置检查完成")).toBeVisible()
    expect(screen.queryByText("我正在检查项目配置")).toBeNull()
    expect(screen.queryByText("pnpm test")).toBeNull()
    const artifactCard = screen.getByRole("button", {
      name: "下载 report.xlsx",
    })
    expect(artifactCard).toHaveClass("artifact-tile", "file-tile")
    expect(artifactCard).not.toHaveClass("attachment-tile")
    expect(
      screen.getAllByRole("button", { name: "下载 report.xlsx" })
    ).toHaveLength(1)
    const artifactName = within(artifactCard).getByText("report.xlsx")
    expect(artifactName).toHaveClass("file-tile-name", "truncate")
    expect(artifactName.parentElement).toHaveClass("min-w-0")
    expect(within(artifactCard).getByText(/88\.4\s*kB/u)).toHaveClass(
      "file-tile-meta"
    )
    expect(artifactCard).not.toHaveTextContent("2026-07-11 08:00")
    expect(within(artifactCard).queryByText(/application\/vnd/u)).toBeNull()
    expect(
      artifactCard.querySelector('[data-file-icon-kind="excel"]')
    ).toBeVisible()

    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )
    const commentary = within(summary).getByText("我正在检查项目配置")
    const toolCall = within(summary).getByText("运行了一个命令")
    const fileServiceActivity = within(summary).getByText("已使用文件服务")
    const fileServiceMarker = fileServiceActivity.closest(
      '[data-slot="marker"]'
    )
    expect(commentary).toBeVisible()
    expect(commentary.closest(".process-commentary")).toHaveAttribute(
      "data-final-answer-visible",
      "true"
    )
    expect(toolCall).toBeVisible()
    expect(fileServiceMarker).not.toBeNull()
    expect(fileServiceMarker?.closest(".legacy-activity-item")).not.toBeNull()
    expect(fileServiceActivity).toBeVisible()
    expect(
      within(fileServiceMarker as HTMLElement).queryByText(
        "LinkSense File Service"
      )
    ).toBeNull()
    expect(
      fileServiceActivity
        .closest('[data-slot="marker-content"]')
        ?.querySelector(".trace-chip")
    ).toBeNull()
    expect(
      toolCall.closest(".activity-item-main")?.querySelector("svg")
    ).toHaveClass("size-3.5")
    expect(fileServiceMarker?.querySelector("svg")).toHaveClass("size-3.5")
    expect(
      toolCall.compareDocumentPosition(commentary) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      summary.compareDocumentPosition(finalReply) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()

    await interaction.click(
      within(summary).getByRole("button", { name: "收起中间过程" })
    )
    expect(screen.queryByText("我正在检查项目配置")).toBeNull()
    expect(screen.queryByText("pnpm test")).toBeNull()
    expect(within(finalReply).getByText("配置检查完成")).toBeVisible()
  })

  it("groups only adjacent command executions in the turn timeline", async () => {
    const interaction = userEvent.setup()
    const onActivityDisclosureToggle = vi.fn()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            completedConversation.messages![0]!,
            {
              id: "message-command-divider",
              role: "assistant",
              turn_id: "turn-1",
              item_id: "commentary-divider",
              phase: "commentary",
              event_sequence_no: 5,
              created_at: "2026-07-11T08:00:05.000Z",
              content: "开始下一阶段",
            },
            {
              id: "message-command-final",
              role: "assistant",
              turn_id: "turn-1",
              item_id: "agent-final",
              phase: "final_answer",
              event_sequence_no: 8,
              created_at: "2026-07-11T08:00:08.000Z",
              content: "命令执行完成",
            },
          ],
          events: [
            nativeLifecycleEvent({
              id: "command-completed-1",
              itemId: "command-1",
              sequence: 2,
              method: "item/completed",
              status: "completed",
              command: "pnpm test",
            }),
            nativeLifecycleEvent({
              id: "command-completed-2",
              itemId: "command-2",
              sequence: 3,
              method: "item/completed",
              status: "completed",
              command: "pnpm typecheck",
            }),
            nativeLifecycleEvent({
              id: "command-completed-3",
              itemId: "command-3",
              sequence: 4,
              method: "item/completed",
              status: "completed",
              command: "pnpm lint",
            }),
            nativeLifecycleEvent({
              id: "command-completed-4",
              itemId: "command-4",
              sequence: 6,
              method: "item/completed",
              status: "completed",
              command: "pnpm build",
            }),
            nativeLifecycleEvent({
              id: "command-completed-5",
              itemId: "command-5",
              sequence: 7,
              method: "item/completed",
              status: "completed",
              command: "git diff --check",
            }),
          ],
        }}
        onDownload={vi.fn()}
        onActivityDisclosureToggle={onActivityDisclosureToggle}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )
    expect(onActivityDisclosureToggle).toHaveBeenCalledTimes(1)

    expect(within(summary).getByText("开始下一阶段")).toBeVisible()
    expect(within(summary).getByText("已运行 3 条命令")).toBeVisible()
    expect(within(summary).getByText("已运行 2 条命令")).toBeVisible()
    expect(summary.querySelectorAll(".native-activity-item")).toHaveLength(2)
    expect(within(summary).queryByText("pnpm test")).toBeNull()

    const commandGroupTriggers = within(summary).getAllByRole("button", {
      name: /展开“已运行 [23] 条命令”的详情/,
    })
    expect(commandGroupTriggers).toHaveLength(2)
    await interaction.click(commandGroupTriggers[0]!)

    expect(onActivityDisclosureToggle).toHaveBeenCalledTimes(2)
    expect(within(summary).getByText("pnpm test")).toBeVisible()
    expect(within(summary).getByText("pnpm typecheck")).toBeVisible()
    expect(within(summary).getByText("pnpm lint")).toBeVisible()
    expect(within(summary).queryByText("pnpm build")).toBeNull()
  })

  it("inserts current-turn guidance at its event position before the response it changed", () => {
    const runningTurn = {
      id: "turn-1",
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
      completed_at: null,
    }
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            completedConversation.messages![0]!,
            {
              id: "commentary-before-guidance",
              role: "assistant",
              turn_id: "turn-1",
              phase: "commentary",
              event_sequence_no: 4,
              created_at: "2026-07-11T08:00:04.000Z",
              content: "我先核对需要删除的图片对象。",
            },
            {
              id: "guided-user-message",
              role: "user",
              turn_id: "turn-1",
              usage_type: "steer_current_turn",
              event_sequence_no: 6,
              created_at: "2026-07-11T08:00:06.000Z",
              content: "所有页面的这种图片都把它去掉",
            },
            {
              id: "commentary-after-guidance",
              role: "assistant",
              turn_id: "turn-1",
              phase: "commentary",
              event_sequence_no: 7,
              created_at: "2026-07-11T08:00:07.000Z",
              content: "收到，我把范围扩大到全部页面。",
              streaming: true,
            },
          ],
          turns: [runningTurn],
          running_turn: runningTurn,
          events: [
            nativeLifecycleEvent({
              id: "file-change-before-guidance",
              itemId: "file-change-1",
              sequence: 5,
              method: "item/completed",
              status: "completed",
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const before = screen.getByText("我先核对需要删除的图片对象。")
    const tool = screen.getByText("运行了一个命令")
    const guidance = screen.getByText("所有页面的这种图片都把它去掉")
    const after = screen.getByText("收到，我把范围扩大到全部页面。")
    const guidanceMessage = guidance.closest("article")

    expect(guidanceMessage).toHaveAttribute("aria-label", "用户消息")
    expect(screen.getAllByRole("article", { name: "用户消息" })).toHaveLength(2)
    expect(
      before.compareDocumentPosition(tool) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      tool.compareDocumentPosition(guidance) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      guidance.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(guidance.closest(".turn-guidance-message")).not.toBeNull()
  })

  it("keeps current-turn guidance visible once when completed activity is collapsed", async () => {
    const interaction = userEvent.setup()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            completedConversation.messages![0]!,
            {
              id: "commentary-before-collapsed-guidance",
              role: "assistant",
              turn_id: "turn-1",
              phase: "commentary",
              event_sequence_no: 4,
              created_at: "2026-07-11T08:00:04.000Z",
              content: "正在核对全部页面。",
            },
            {
              id: "collapsed-guided-user-message",
              role: "user",
              turn_id: "turn-1",
              usage_type: "steer_current_turn",
              event_sequence_no: 5,
              created_at: "2026-07-11T08:00:05.000Z",
              content: "所有页面都按这个规则处理",
              attachments: [
                {
                  id: "guided-attachment-that-must-not-repeat",
                  name: "原始附件.pdf",
                  size: 1_024,
                  kind: "attachment",
                  status: "bound",
                  turn_id: "turn-1",
                  download_available: false,
                },
              ],
              selected_capabilities: [
                {
                  id: "skill-guided-repeat",
                  name: "不应重复的技能",
                  type: "skill",
                },
              ],
            },
            {
              id: "final-after-collapsed-guidance",
              role: "assistant",
              turn_id: "turn-1",
              phase: "final_answer",
              event_sequence_no: 6,
              created_at: "2026-07-11T08:00:06.000Z",
              content: "全部页面已经处理完成。",
            },
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(
      within(summary).getByRole("button", { name: "展开中间过程" })
    ).toHaveAttribute("aria-expanded", "false")
    expect(screen.getAllByText("所有页面都按这个规则处理")).toHaveLength(1)
    expect(screen.queryByText("正在核对全部页面。")).toBeNull()
    expect(screen.queryByText("原始附件.pdf")).toBeNull()
    expect(screen.queryByText("不应重复的技能")).toBeNull()
    expect(screen.getByText("全部页面已经处理完成。")).toBeVisible()

    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )

    expect(screen.getByText("正在核对全部页面。")).toBeVisible()
    expect(screen.getAllByText("所有页面都按这个规则处理")).toHaveLength(1)
    expect(screen.queryByText("原始附件.pdf")).toBeNull()
    expect(screen.queryByText("不应重复的技能")).toBeNull()
  })

  it("groups adjacent native tools into the Codex Desktop semantic sentence", async () => {
    const interaction = userEvent.setup()
    const skillAndExplorationCommand = {
      id: "semantic-thread-command-1",
      type: "commandExecution" as const,
      status: "completed" as const,
      commandActions: [
        {
          type: "read" as const,
          command: "sed -n '1,240p' $SKILL_ROOT/SKILL.md",
          name: "SKILL.md",
          path: "$SKILL_ROOT/SKILL.md",
        },
        {
          type: "read" as const,
          command: "sed -n '1,240p' $OTHER_SKILL_ROOT/SKILL.md",
        },
        {
          type: "read" as const,
          command: "sed -n '1,240p' apps/web/src/app.tsx",
          name: "app.tsx",
          path: "$WORKSPACE/apps/web/src/app.tsx",
        },
        {
          type: "listFiles" as const,
          command: "rg --files apps/web/src",
          path: "$WORKSPACE/apps/web/src",
        },
        {
          type: "search" as const,
          command: "rg TODO apps/web/src",
          query: "TODO",
          path: "$WORKSPACE/apps/web/src",
        },
        {
          type: "unknown" as const,
          command: "pnpm --filter @linksense/web test:unit",
        },
      ],
    } satisfies NativeCodexItem
    const fileChange = {
      id: "semantic-thread-file-change",
      type: "fileChange" as const,
      status: "completed" as const,
      changes: [
        {
          path: "$WORKSPACE/apps/web/src/app.tsx",
          kind: { type: "update" as const },
        },
        {
          path: "$WORKSPACE/apps/web/src/new-view.tsx",
          kind: { type: "add" as const },
        },
        {
          path: "$WORKSPACE/apps/web/src/new-view.tsx",
          kind: { type: "add" as const },
        },
      ],
    } satisfies NativeCodexItem
    const secondCommand = {
      id: "semantic-thread-command-2",
      type: "commandExecution" as const,
      status: "completed" as const,
      commandActions: [
        {
          type: "unknown" as const,
          command: "pnpm --filter @linksense/web typecheck",
        },
      ],
    } satisfies NativeCodexItem
    const webSearch = {
      id: "semantic-thread-web-search",
      type: "webSearch" as const,
      query: "Codex app-server schema",
      action: {
        type: "search" as const,
        query: "Codex app-server schema",
        queries: ["Codex app-server schema"],
      },
    } satisfies NativeCodexItem

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          events: [
            nativeItemLifecycleEvent({
              id: "semantic-thread-event-1",
              sequence: 2,
              item: skillAndExplorationCommand,
            }),
            nativeItemLifecycleEvent({
              id: "semantic-thread-event-2",
              sequence: 3,
              item: fileChange,
            }),
            nativeItemLifecycleEvent({
              id: "semantic-thread-event-3",
              sequence: 4,
              item: secondCommand,
            }),
            nativeItemLifecycleEvent({
              id: "semantic-thread-event-4",
              sequence: 5,
              item: webSearch,
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )

    const semanticSummary =
      "已加载 2 个工具 已编辑 2 个文件 读取文件 已搜索文件 1 次 已列出文件 1 次 已运行 2 条命令 已搜索网页"
    expect(within(summary).getByText(semanticSummary)).toBeVisible()
    expect(summary.querySelectorAll(".native-activity-item")).toHaveLength(1)

    await interaction.click(
      within(summary).getByRole("button", {
        name: `展开“${semanticSummary}”的详情`,
      })
    )

    const fileDetails = within(summary).getByRole("list", {
      name: "文件变更详情",
    })
    expect(within(fileDetails).getAllByRole("listitem")).toHaveLength(2)
  })

  it("keeps a dynamic tool call in the adjacent Codex Desktop activity group", async () => {
    const interaction = userEvent.setup()
    const command = {
      id: "semantic-dynamic-command",
      type: "commandExecution" as const,
      status: "completed" as const,
      commandActions: [
        {
          type: "unknown" as const,
          command: "pnpm --filter @linksense/web typecheck",
        },
      ],
    } satisfies NativeCodexItem
    const dynamicTool = {
      id: "semantic-dynamic-tool",
      type: "dynamicToolCall" as const,
      namespace: "imagegen",
      tool: "render_image",
      status: "completed" as const,
      success: true,
    } satisfies NativeCodexItem

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          events: [
            nativeItemLifecycleEvent({
              id: "semantic-dynamic-event-1",
              sequence: 2,
              item: command,
            }),
            nativeItemLifecycleEvent({
              id: "semantic-dynamic-event-2",
              sequence: 3,
              item: dynamicTool,
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )

    expect(
      within(summary).getByText("运行了一个命令 imagegen · render_image")
    ).toBeVisible()
    expect(summary.querySelectorAll(".native-activity-item")).toHaveLength(1)
  })

  it("keeps a generic file-change title when an older event has no change preview", async () => {
    const interaction = userEvent.setup()
    const fileChangeWithoutPreview = {
      id: "legacy-file-change",
      type: "fileChange" as const,
      status: "completed" as const,
      changes: [],
    } satisfies NativeCodexItem

    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          events: [
            nativeItemLifecycleEvent({
              id: "legacy-file-change-event",
              sequence: 2,
              item: fileChangeWithoutPreview,
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )

    expect(within(summary).getByText("已更新文件")).toBeVisible()
    expect(summary.querySelectorAll(".native-activity-item")).toHaveLength(1)
  })

  it("renders native subagent transitions as grouped chips instead of raw protocol terms", async () => {
    const interaction = userEvent.setup()
    const onSubAgentSelect = vi.fn()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          events: [
            nativeCollabAgentEvent({
              id: "collab-spawned",
              sequence: 2,
              agents: [
                { agentKey: agentKeyA, status: "running" },
                { agentKey: agentKeyB, status: "running" },
              ],
            }),
            nativeSubAgentActivityEvent({
              id: "subagent-updated",
              sequence: 3,
              kind: "interacted",
              agentKey: agentKeyA,
              agentLabel: "前端站点链接",
            }),
            nativeCollabAgentEvent({
              id: "collab-completed",
              sequence: 4,
              agents: [
                { agentKey: agentKeyA, status: "completed" },
                { agentKey: agentKeyB, status: "completed" },
              ],
            }),
          ],
        }}
        onSubAgentSelect={onSubAgentSelect}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )

    expect(summary.querySelectorAll(".native-subagent-activity")).toHaveLength(
      1
    )
    expect(within(summary).getAllByText("前端站点链接")).toHaveLength(1)
    expect(within(summary).getAllByText("子智能体 2")).toHaveLength(1)
    expect(within(summary).queryByText("已开始工作")).toBeNull()
    expect(within(summary).queryByText("已更新")).toBeNull()
    expect(
      within(summary)
        .getAllByText("已完成")
        .every((status) => !status.classList.contains("shimmer"))
    ).toBe(true)
    expect(within(summary).getAllByText("已完成")).toHaveLength(1)
    expect(within(summary).queryByText("spawnAgent")).toBeNull()
    expect(within(summary).queryByText("interacted")).toBeNull()
    expect(within(summary).queryByText(agentKeyA)).toBeNull()

    await interaction.click(
      within(summary).getByRole("button", {
        name: "打开前端站点链接子智能体",
      })
    )
    expect(onSubAgentSelect).toHaveBeenCalledWith({
      turnId: "turn-1",
      agent: expect.objectContaining({
        id: agentKeyA,
        label: "前端站点链接",
      }),
    })
  })

  it("groups adjacent collaboration transitions into horizontal chip rows", async () => {
    const interaction = userEvent.setup()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          events: [
            nativeCollabAgentEvent({
              id: "collab-spawn-all",
              sequence: 1,
              agents: [
                { agentKey: agentKeyA, status: "running" },
                { agentKey: agentKeyB, status: "running" },
                { agentKey: agentKeyC, status: "running" },
              ],
            }),
            nativeSubAgentActivityEvent({
              id: "agent-a-started",
              sequence: 2,
              kind: "started",
              agentKey: agentKeyA,
              agentLabel: "纽约概览",
            }),
            nativeSubAgentActivityEvent({
              id: "agent-b-started",
              sequence: 3,
              kind: "started",
              agentKey: agentKeyB,
              agentLabel: "纽约历史",
            }),
            nativeSubAgentActivityEvent({
              id: "agent-c-started",
              sequence: 4,
              kind: "started",
              agentKey: agentKeyC,
              agentLabel: "纽约旅行",
            }),
            nativeItemLifecycleEvent({
              id: "command-boundary",
              sequence: 5,
              item: {
                id: "command-boundary",
                type: "commandExecution",
                status: "completed",
                commandActions: [{ type: "read", command: "读取进度" }],
              },
            }),
            nativeCollabAgentEvent({
              id: "collab-a-completed",
              sequence: 6,
              tool: "wait",
              agents: [{ agentKey: agentKeyA, status: "completed" }],
            }),
            nativeCollabAgentEvent({
              id: "collab-b-completed",
              sequence: 7,
              tool: "wait",
              agents: [{ agentKey: agentKeyB, status: "completed" }],
            }),
            nativeCollabAgentEvent({
              id: "collab-c-completed",
              sequence: 8,
              tool: "wait",
              agents: [{ agentKey: agentKeyC, status: "completed" }],
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )

    const subAgentGroups = summary.querySelectorAll<HTMLElement>(
      ".native-subagent-activity-group"
    )
    expect(subAgentGroups).toHaveLength(2)
    for (const subAgentGroup of subAgentGroups) {
      expect(subAgentGroup).toHaveAttribute("data-subagent-count", "3")
      expect(
        subAgentGroup.querySelectorAll(".native-subagent-activity-segment")
      ).toHaveLength(3)
      expect(
        subAgentGroup.querySelectorAll(".native-subagent-agent")
      ).toHaveLength(3)
    }
    expect(within(subAgentGroups[0]!).getByText("已开始工作")).toBeVisible()
    expect(within(subAgentGroups[0]!).queryByText("已完成")).toBeNull()
    expect(within(subAgentGroups[1]!).getByText("已完成")).toBeVisible()
    expect(within(subAgentGroups[1]!).queryByText("已开始工作")).toBeNull()
    expect(
      subAgentGroups[0]!.querySelectorAll(
        '.native-subagent-agent-entry[data-subagent-status="started"]'
      )
    ).toHaveLength(3)
    expect(
      subAgentGroups[1]!.querySelectorAll(
        '.native-subagent-agent-entry[data-subagent-status="completed"]'
      )
    ).toHaveLength(3)
    expect(within(summary).queryByText("已协调子智能体")).toBeNull()
  })

  it("keeps an active child marker running after its parent turn completes", async () => {
    const interaction = userEvent.setup()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          events: [
            nativeCollabAgentEvent({
              id: "collab-stuck-pending",
              sequence: 2,
              agents: [{ agentKey: agentKeyA, status: "pendingInit" }],
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )

    const marker = summary.querySelector(".native-subagent-activity")
    expect(within(summary).getByText("已开始工作")).not.toHaveClass("shimmer")
    expect(within(summary).queryByText("未完成")).toBeNull()
    expect(marker).toHaveAttribute("data-running", "true")
    expect(marker).toHaveAttribute("aria-busy", "true")
  })

  it("reconciles completed subagents and stops a dangling coordination marker", async () => {
    const interaction = userEvent.setup()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          events: [
            nativeCollabAgentEvent({
              id: "collab-coordinator",
              sequence: 2,
              method: "item/started",
              status: "inProgress",
              agents: [],
            }),
            nativeCollabAgentEvent({
              id: "collab-agent-a",
              sequence: 3,
              agents: [{ agentKey: agentKeyA, status: "pendingInit" }],
            }),
            nativeCollabAgentEvent({
              id: "collab-agent-b",
              sequence: 4,
              agents: [{ agentKey: agentKeyB, status: "pendingInit" }],
            }),
            nativeCollabAgentEvent({
              id: "collab-agent-c",
              sequence: 5,
              agents: [{ agentKey: agentKeyC, status: "pendingInit" }],
            }),
            nativeCollabAgentEvent({
              id: "collab-agent-b-completed",
              sequence: 6,
              tool: "wait",
              agents: [{ agentKey: agentKeyB, status: "completed" }],
            }),
            nativeCollabAgentEvent({
              id: "collab-agent-c-completed",
              sequence: 7,
              tool: "wait",
              agents: [{ agentKey: agentKeyC, status: "completed" }],
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    await interaction.click(
      within(summary).getByRole("button", { name: "展开中间过程" })
    )

    expect(within(summary).queryByText("正在协调子智能体")).toBeNull()
    expect(within(summary).getByText("已协调子智能体")).not.toHaveClass(
      "shimmer"
    )
    expect(within(summary).queryByText("未完成")).toBeNull()
    expect(within(summary).getByText("已开始工作")).toBeVisible()
    expect(within(summary).queryByText("已完成")).toBeNull()
    expect(summary.querySelector(".native-subagent-status.shimmer")).toBeNull()
    expect(
      summary.querySelectorAll(
        '.native-subagent-agent-entry[data-subagent-status="completed"]'
      )
    ).toHaveLength(2)
    expect(
      summary.querySelectorAll(
        '.native-subagent-agent-entry[data-subagent-status="started"]'
      )
    ).toHaveLength(1)
  })

  it("shows persisted reasoning only after explicit opt-in and hides it immediately when disabled", () => {
    const conversation: Conversation = {
      ...completedConversation,
      events: [
        nativeReasoningEvent({
          id: "reasoning-final",
          itemId: "reasoning-1",
          sequence: 3,
          method: "item/completed",
          summary: ["Short summary"],
          content: ["First reasoning paragraph", "Second reasoning paragraph"],
        }),
      ],
    }
    const { rerender, container } = render(
      <ConversationThread conversation={conversation} onDownload={vi.fn()} />
    )
    expect(screen.queryByText("First reasoning paragraph")).toBeNull()
    rerender(
      <ConversationThread
        conversation={conversation}
        showReasoning
        onDownload={vi.fn()}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "展开中间过程" }))
    expect(screen.getByText("First reasoning paragraph")).toBeVisible()
    expect(screen.queryByText("Second reasoning paragraph")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "展开思考内容" }))
    expect(screen.getByText("Second reasoning paragraph")).toBeVisible()
    expect(container.querySelectorAll(".reasoning-activity-row")).toHaveLength(
      1
    )
    rerender(
      <ConversationThread conversation={conversation} onDownload={vi.fn()} />
    )
    expect(screen.queryByText("First reasoning paragraph")).toBeNull()
    expect(container.querySelector(".reasoning-activity-row")).toBeNull()
  })

  it.each(["item/started", "item/completed"] as const)(
    "restores the thinking placeholder when commentary follows reasoning received through %s",
    (method) => {
      const turn = {
        ...completedConversation.turns![0]!,
        status: "running" as const,
        completed_at: null,
      }
      render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            messages: [
              completedConversation.messages![0]!,
              {
                id: "commentary-after-reasoning",
                role: "assistant",
                turn_id: turn.id,
                phase: "commentary",
                event_sequence_no: 3,
                content: "现在开始生成演示文稿。",
                created_at: "2026-07-11T08:00:03.000Z",
              },
            ],
            turns: [turn],
            running_turn: turn,
            events: [
              nativeLifecycleEvent({
                id: "previous-tool",
                sequence: 1,
                method: "item/completed",
                status: "completed",
              }),
              nativeReasoningEvent({
                id: "current-reasoning",
                itemId: "reasoning-current",
                sequence: 2,
                method,
                content: ["Let me write the script now."],
              }),
            ],
          }}
          showReasoning
          onDownload={vi.fn()}
        />
      )

      expect(screen.getByText("Let me write the script now.")).toBeVisible()
      expect(screen.getByText("Let me write the script now.")).not.toHaveClass(
        "shimmer"
      )
      expect(screen.getByText("现在开始生成演示文稿。")).toBeVisible()
      expect(screen.getByText("运行了一个命令")).toBeVisible()
      expect(screen.getAllByText("正在思考", { exact: true })).toHaveLength(1)
      expect(screen.getByText("正在思考", { exact: true })).toBeVisible()
    }
  )

  it.each(supportedLanguages)(
    "keeps one waiting indicator through reasoning, commentary, and the next reasoning stage in %s",
    async (language) => {
      await i18n.changeLanguage(language)
      const turn = {
        ...completedConversation.turns![0]!,
        status: "running" as const,
        completed_at: null,
      }
      const conversation: Conversation = {
        ...completedConversation,
        messages: [completedConversation.messages![0]!],
        turns: [turn],
        running_turn: turn,
        events: [
          nativeReasoningEvent({
            id: "reasoning-before-commentary",
            itemId: "reasoning-before-commentary",
            sequence: 1,
            method: "item/completed",
            content: ["Reasoning before commentary"],
          }),
        ],
      }
      const commentary = {
        id: "commentary-after-reasoning",
        role: "assistant" as const,
        phase: "commentary" as const,
        turn_id: turn.id,
        event_sequence_no: 2,
        created_at: "2026-07-11T08:00:02.000Z",
        content: "The task is still in progress.",
      }
      const { rerender, container } = render(
        <ConversationThread
          conversation={conversation}
          showReasoning
          onDownload={vi.fn()}
        />
      )
      const thinkingLabel = i18n.t("conversation.thinking")
      expect(screen.getByText("Reasoning before commentary")).toHaveClass(
        "shimmer"
      )
      expect(screen.queryByText(thinkingLabel, { exact: true })).toBeNull()

      rerender(
        <ConversationThread
          conversation={{
            ...conversation,
            messages: [
              ...conversation.messages!,
              { ...commentary, streaming: true },
            ],
          }}
          showReasoning
          onDownload={vi.fn()}
        />
      )
      expect(screen.getByText(commentary.content)).toBeVisible()
      expect(screen.getByText("Reasoning before commentary")).not.toHaveClass(
        "shimmer"
      )
      expect(screen.queryByText(thinkingLabel, { exact: true })).toBeNull()

      rerender(
        <ConversationThread
          conversation={{
            ...conversation,
            messages: [...conversation.messages!, commentary],
          }}
          showReasoning
          onDownload={vi.fn()}
        />
      )
      expect(screen.getAllByText(thinkingLabel, { exact: true })).toHaveLength(
        1
      )
      expect(container.querySelectorAll(".shimmer")).toHaveLength(1)

      rerender(
        <ConversationThread
          conversation={{
            ...conversation,
            messages: [...conversation.messages!, commentary],
            events: [
              ...conversation.events!,
              nativeReasoningEvent({
                id: "reasoning-after-commentary",
                itemId: "reasoning-after-commentary",
                sequence: 3,
                method: "item/started",
                content: ["Reasoning after commentary"],
              }),
            ],
          }}
          showReasoning
          onDownload={vi.fn()}
        />
      )
      expect(screen.queryByText(thinkingLabel, { exact: true })).toBeNull()
      expect(screen.getByText("Reasoning after commentary")).toHaveClass(
        "shimmer"
      )
      expect(screen.getByText("Reasoning before commentary")).not.toHaveClass(
        "shimmer"
      )
      expect(container.querySelectorAll(".shimmer")).toHaveLength(1)
    }
  )

  it.each(["item/started", "item/completed"] as const)(
    "shimmers only the last reasoning entry when no thinking placeholder is visible after %s",
    (method) => {
      const turn = {
        ...completedConversation.turns![0]!,
        status: "running" as const,
        completed_at: null,
      }
      const { container } = render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            messages: [completedConversation.messages![0]!],
            turns: [turn],
            running_turn: turn,
            events: [
              nativeReasoningEvent({
                id: "earlier-reasoning",
                itemId: "reasoning-earlier",
                sequence: 1,
                method: "item/completed",
                content: ["Earlier reasoning content"],
              }),
              nativeReasoningEvent({
                id: "last-reasoning",
                itemId: "reasoning-last",
                sequence: 2,
                method,
                content: ["Last reasoning content"],
              }),
            ],
          }}
          showReasoning
          onDownload={vi.fn()}
        />
      )

      expect(screen.queryByText("正在思考", { exact: true })).toBeNull()
      expect(screen.getByText("Last reasoning content")).toHaveClass("shimmer")
      expect(screen.getByText("Earlier reasoning content")).not.toHaveClass(
        "shimmer"
      )
      expect(container.querySelectorAll(".shimmer")).toHaveLength(1)
    }
  )

  it.each(["completed", "failed", "interrupted"] as const)(
    "stops the last reasoning shimmer when the task is %s",
    (status) => {
      render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            turns: [{ ...completedConversation.turns![0]!, status }],
            events: [
              nativeReasoningEvent({
                id: "last-reasoning",
                itemId: "reasoning-last",
                sequence: 2,
                method: "item/started",
                content: ["Last reasoning content"],
              }),
            ],
          }}
          showReasoning
          defaultActivityOpen
          onDownload={vi.fn()}
        />
      )

      expect(screen.getByText("Last reasoning content")).not.toHaveClass(
        "shimmer"
      )
    }
  )

  it.each(supportedLanguages)(
    "updates the thinking placeholder immediately when reasoning visibility changes in %s",
    async (language) => {
      await i18n.changeLanguage(language)
      const turn = {
        ...completedConversation.turns![0]!,
        status: "running" as const,
        completed_at: null,
      }
      const conversation: Conversation = {
        ...completedConversation,
        messages: [completedConversation.messages![0]!],
        turns: [turn],
        running_turn: turn,
        events: [
          nativeReasoningEvent({
            id: "current-reasoning",
            itemId: "reasoning-current",
            sequence: 2,
            method: "item/started",
            content: ["Current full thought"],
          }),
        ],
      }
      const { rerender } = render(
        <ConversationThread conversation={conversation} onDownload={vi.fn()} />
      )
      const thinkingLabel = i18n.t("conversation.thinking")
      expect(screen.getByText(thinkingLabel, { exact: true })).toBeVisible()
      expect(screen.queryByText("Current full thought")).toBeNull()

      rerender(
        <ConversationThread
          conversation={conversation}
          showReasoning
          onDownload={vi.fn()}
        />
      )
      expect(screen.getByText("Current full thought")).toBeVisible()
      expect(screen.getByText("Current full thought")).toHaveClass("shimmer")
      expect(screen.queryByText(thinkingLabel, { exact: true })).toBeNull()

      rerender(
        <ConversationThread conversation={conversation} onDownload={vi.fn()} />
      )
      expect(screen.getByText(thinkingLabel, { exact: true })).toBeVisible()
      expect(screen.queryByText("Current full thought")).toBeNull()
    }
  )

  it.each([{ content: [] }, { content: [" \n "] }])(
    "keeps thinking for a new empty reasoning stage until its first content delta arrives: $content",
    ({ content }) => {
      const turn = {
        ...completedConversation.turns![0]!,
        status: "running" as const,
        completed_at: null,
      }
      const conversation: Conversation = {
        ...completedConversation,
        messages: [completedConversation.messages![0]!],
        turns: [turn],
        running_turn: turn,
        events: [
          nativeReasoningEvent({
            id: "previous-reasoning",
            itemId: "reasoning-previous",
            sequence: 1,
            method: "item/completed",
            content: ["Previous stage thought"],
          }),
          nativeReasoningEvent({
            id: "next-reasoning",
            itemId: "reasoning-next",
            sequence: 2,
            method: "item/started",
            content,
          }),
        ],
      }
      const { rerender } = render(
        <ConversationThread
          conversation={conversation}
          showReasoning
          onDownload={vi.fn()}
        />
      )
      expect(screen.getByText("Previous stage thought")).toBeVisible()
      expect(screen.getByText("Previous stage thought")).not.toHaveClass(
        "shimmer"
      )
      expect(screen.getByText("正在思考", { exact: true })).toBeVisible()

      const delta: ConversationEvent = {
        id: "next-reasoning-delta",
        type: "item/reasoning/textDelta",
        turn_id: turn.id,
        sequence_no: 3,
        created_at: "2026-07-11T08:00:03.000Z",
        payload: {
          schema_version: 2,
          source: "codex_app_server",
          method: "item/reasoning/textDelta",
          params: {
            threadId: "thread-1",
            turnId: turn.id,
            itemId: "reasoning-next",
            contentIndex: 0,
            delta: "Next stage thought",
          },
        },
      }
      rerender(
        <ConversationThread
          conversation={conversation}
          showReasoning
          liveReasoningContentEvents={[delta]}
          onDownload={vi.fn()}
        />
      )
      expect(screen.getByText("Next stage thought")).toBeVisible()
      expect(screen.getByText("Next stage thought")).toHaveClass("shimmer")
      expect(screen.queryByText("正在思考", { exact: true })).toBeNull()
    }
  )

  it("restores thinking for the next tool stage without hiding earlier reasoning or the current tool list", () => {
    const turn = {
      ...completedConversation.turns![0]!,
      status: "running" as const,
      completed_at: null,
    }
    const conversation: Conversation = {
      ...completedConversation,
      messages: [completedConversation.messages![0]!],
      turns: [turn],
      running_turn: turn,
      events: [
        nativeReasoningEvent({
          id: "previous-reasoning",
          itemId: "reasoning-previous",
          sequence: 1,
          method: "item/completed",
          content: ["Previous stage thought"],
        }),
      ],
    }
    const { rerender } = render(
      <ConversationThread
        conversation={conversation}
        showReasoning
        onDownload={vi.fn()}
      />
    )
    expect(screen.queryByText("正在思考", { exact: true })).toBeNull()

    rerender(
      <ConversationThread
        conversation={{
          ...conversation,
          events: [
            ...conversation.events!,
            nativeLifecycleEvent({
              id: "next-tool-completed",
              itemId: "next-tool",
              sequence: 2,
              method: "item/completed",
              status: "completed",
              command: "pnpm next-stage",
            }),
          ],
        }}
        showReasoning
        onDownload={vi.fn()}
      />
    )
    expect(screen.getByText("Previous stage thought")).toBeVisible()
    expect(screen.getByText("Previous stage thought")).not.toHaveClass(
      "shimmer"
    )
    expect(screen.getByText("正在思考", { exact: true })).toBeVisible()
    expect(screen.queryByRole("button", { name: /正在思考/ })).toBeNull()
    fireEvent.click(
      screen.getByRole("button", {
        name: i18n.t("conversation.nativeActivityDetails.expand", {
          activity: "运行了一个命令",
        }),
      })
    )
    expect(screen.getByText("pnpm next-stage")).toBeVisible()
  })

  it("uses the latest reasoning line until the whole turn ends, then defaults to its first line", () => {
    const turn = {
      ...completedConversation.turns![0]!,
      status: "running" as const,
      completed_at: null,
    }
    const events = [
      nativeReasoningEvent({
        id: "reasoning-stage-completed",
        itemId: "reasoning-stage",
        sequence: 3,
        method: "item/completed",
        content: ["Earliest thought", "Latest thought"],
      }),
    ]
    const { rerender } = render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [completedConversation.messages![0]!],
          turns: [turn],
          running_turn: turn,
          events,
        }}
        showReasoning
        onDownload={vi.fn()}
      />
    )
    expect(screen.getByText("Latest thought")).toHaveClass("truncate")
    expect(screen.queryByText("Earliest thought")).toBeNull()

    rerender(
      <ConversationThread
        conversation={{ ...completedConversation, events }}
        showReasoning
        onDownload={vi.fn()}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "展开中间过程" }))
    expect(screen.getByText("Earliest thought")).toHaveClass("truncate")
    expect(screen.queryByText("Latest thought")).toBeNull()
  })

  it("streams reasoning sections once and replaces them with the final snapshot after opt-in", async () => {
    const turn = {
      ...completedConversation.turns![0]!,
      status: "running" as const,
      completed_at: null,
    }
    const conversation = {
      ...completedConversation,
      messages: [completedConversation.messages![0]!],
      turns: [turn],
      running_turn: turn,
    }
    const liveReasoningContentEvents = [
      "First live section",
      "Second live section",
    ].map((delta, contentIndex): ConversationEvent => ({
      id: `live-full-${contentIndex}`,
      type: "item/reasoning/textDelta",
      turn_id: "turn-1",
      sequence_no: contentIndex + 3,
      created_at: "2026-07-11T08:00:03.000Z",
      payload: {
        schema_version: 2,
        source: "codex_app_server",
        method: "item/reasoning/textDelta",
        params: {
          threadId: "thread-1",
          turnId: "turn-1",
          itemId: "reasoning-1",
          contentIndex,
          delta,
        },
      },
    }))
    const { rerender, container } = render(
      <ConversationThread
        conversation={conversation}
        showReasoning
        liveReasoningContentEvents={liveReasoningContentEvents}
        onDownload={vi.fn()}
      />
    )
    const row = container.querySelector(".reasoning-activity-row")!
    expect(
      within(row as HTMLElement).getByText("Second live section")
    ).toHaveClass("truncate")
    fireEvent.click(
      within(row as HTMLElement).getByRole("button", { name: "展开思考内容" })
    )
    expect(
      within(row as HTMLElement).getByText("First live section")
    ).toBeVisible()
    expect(
      within(row as HTMLElement).getByText("Second live section")
    ).toBeVisible()
    rerender(
      <ConversationThread
        conversation={{
          ...conversation,
          events: [
            nativeReasoningEvent({
              id: "finished-reasoning",
              itemId: "reasoning-1",
              sequence: 5,
              method: "item/completed",
              summary: ["Short summary"],
              content: ["Finished reasoning"],
            }),
          ],
        }}
        showReasoning
        liveReasoningContentEvents={liveReasoningContentEvents}
        onDownload={vi.fn()}
      />
    )
    expect(container.querySelector(".reasoning-activity-row")).toBe(row)
    expect(container).toHaveTextContent("Finished reasoning")
    expect(
      await within(row as HTMLElement).findByText("Finished reasoning")
    ).toBeVisible()
    expect(
      within(row as HTMLElement).queryByText("First live section")
    ).toBeNull()
    expect(container.querySelectorAll(".reasoning-activity-row")).toHaveLength(
      1
    )
  })

  it("filters persisted Codex reasoning summaries from the timeline", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          activities: [],
          events: [
            nativeReasoningEvent({
              id: "reasoning-started-1",
              itemId: "reasoning-1",
              sequence: 1,
              method: "item/started",
              summary: [],
            }),
            nativeReasoningEvent({
              id: "reasoning-completed-1",
              itemId: "reasoning-1",
              sequence: 2,
              method: "item/completed",
              summary: ["确认 Codex 原生事件字段"],
            }),
            nativeReasoningEvent({
              id: "reasoning-completed-2",
              itemId: "reasoning-2",
              sequence: 3,
              method: "item/completed",
              summary: ["复核安全展示边界"],
            }),
            nativeReasoningEvent({
              id: "reasoning-completed-legacy",
              itemId: "reasoning-legacy",
              sequence: 4,
              method: "item/completed",
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    const summary = screen.getByTestId("turn-summary-turn-1")
    expect(within(summary).queryByText("确认 Codex 原生事件字段")).toBeNull()
    expect(within(summary).queryByText("复核安全展示边界")).toBeNull()
    expect(within(summary).queryByText("已完成分析和规划")).toBeNull()
    expect(within(summary).queryByText("思考内容")).toBeNull()
    expect(summary.querySelector(".reasoning-activity-row")).toBeNull()
  })

  it.each(supportedLanguages)(
    "places late registered images before the existing footer of a historical reply in %s",
    async (language) => {
      await i18n.changeLanguage(language)
      const image: ConversationFile = {
        id: "30000000-0000-4000-8000-000000000046",
        name: "landscape.png",
        mime_type: "image/png",
        size: 1024,
        kind: "artifact",
        turn_id: "turn-1",
        download_available: true,
      }
      const props = {
        conversation: completedConversation,
        onDownload: vi.fn(),
        onForkMessage: vi.fn().mockResolvedValue(undefined),
        loadArtifactPreview: vi.fn().mockResolvedValue({
          url: "https://files.example.test/landscape.png",
          expiresAt: "2099-01-01T00:00:00.000Z",
        }),
      }
      const { rerender } = render(<ConversationThread {...props} />)
      const assistantMessage = screen.getByRole("article", {
        name: i18n.t("conversation.assistantMessage"),
      })
      const actions = within(assistantMessage).getByLabelText(
        i18n.t("conversation.messageActions")
      )
      expect(screen.queryByRole("img", { name: image.name })).toBeNull()

      const conversation = { ...completedConversation, artifacts: [image] }
      rerender(<ConversationThread {...props} conversation={conversation} />)
      const thumbnail = await screen.findByRole("img", { name: image.name })
      const gallery = thumbnail.closest<HTMLDivElement>(
        '[data-slot="generated-image-call"]'
      )
      if (!gallery) throw new Error("Missing late image gallery")
      expect(assistantMessage).toContainElement(gallery)
      expect(
        gallery.compareDocumentPosition(actions) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(
        within(assistantMessage).getAllByLabelText(
          i18n.t("conversation.messageActions")
        )
      ).toEqual([actions])
      expect(
        within(actions).getByRole("button", {
          name: i18n.t("conversation.copyMessage"),
        })
      ).toBeVisible()
      fireEvent.click(
        within(actions).getByRole("button", {
          name: i18n.t("conversation.forkMessage"),
        })
      )
      await waitFor(() =>
        expect(props.onForkMessage).toHaveBeenCalledExactlyOnceWith(
          completedConversation.messages![1]
        )
      )

      rerender(
        <ConversationThread
          {...props}
          conversation={conversation}
          hideMessageActions
        />
      )
      expect(thumbnail).toBeVisible()
      expect(assistantMessage).toContainElement(gallery)
      expect(
        within(assistantMessage).queryByLabelText(
          i18n.t("conversation.messageActions")
        )
      ).toBeNull()
      expect(props.loadArtifactPreview).toHaveBeenCalledTimes(1)
    }
  )

  it("renders a registered image in the gallery once and opens the shared preview", async () => {
    const interaction = userEvent.setup()
    const imageArtifact = {
      id: "30000000-0000-4000-8000-000000000045",
      name: "小狗和可乐.png",
      mime_type: "image/png",
      size: 235_520,
      kind: "artifact" as const,
      turn_id: "turn-1",
      status: "available",
      created_at: "2026-07-14T10:44:00.000Z",
      download_available: true,
    }
    const loadArtifactPreview = vi.fn().mockResolvedValue({
      url: "https://files.example.test/dog-and-cola.png",
      expiresAt: "2099-07-14T10:49:00.000Z",
    })
    const onDownload = vi.fn()
    const onPreviewImage = vi.fn()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            completedConversation.messages![0]!,
            {
              ...completedConversation.messages![1]!,
              artifacts: [imageArtifact],
            },
          ],
          artifacts: [imageArtifact],
        }}
        loadArtifactPreview={loadArtifactPreview}
        onDownload={onDownload}
        onPreviewImage={onPreviewImage}
      />
    )

    const thumbnail = await screen.findByRole("button", {
      name: "预览图片 小狗和可乐.png",
    })
    expect(loadArtifactPreview).toHaveBeenCalledTimes(1)
    expect(loadArtifactPreview).toHaveBeenCalledWith(
      imageArtifact,
      expect.any(AbortSignal)
    )
    const card = thumbnail.closest('[data-slot="generated-image"]')
    expect(card).not.toBeNull()
    expect(
      within(card as HTMLElement).getByRole("img", { name: "小狗和可乐.png" })
    ).toBeVisible()
    expect(document.querySelector(".artifact-image-tile")).toBeNull()
    expect(
      screen.getAllByRole("button", { name: "下载 小狗和可乐.png" })
    ).toHaveLength(1)

    await interaction.click(thumbnail)
    expect(onPreviewImage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: imageArtifact.id,
        src: "https://files.example.test/dog-and-cola.png",
      })
    )
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(onDownload).not.toHaveBeenCalled()
    await interaction.click(
      within(card as HTMLElement).getByRole("button", {
        name: "下载 小狗和可乐.png",
      })
    )
    expect(onDownload).toHaveBeenCalledWith(imageArtifact)
  })

  it("renders a registered inline artifact inside Markdown without a duplicate artifact card", async () => {
    const interaction = userEvent.setup()
    const fileId = "30000000-0000-4000-8000-000000000001"
    const inlineImage = {
      id: fileId,
      name: "inline-image-1.png",
      mime_type: "image/png",
      size: 68,
      kind: "artifact" as const,
      turn_id: "turn-1",
      status: "available",
      created_at: "2026-07-14T10:44:00.000Z",
      download_available: true,
    }
    let resolvePreview:
      ((source: { url: string; expiresAt: string }) => void) | undefined
    const preview = new Promise<{
      url: string
      expiresAt: string
    }>((resolve) => {
      resolvePreview = resolve
    })
    const loadArtifactPreview = vi.fn().mockReturnValue(preview)
    const conversation = {
      ...completedConversation,
      messages: [
        completedConversation.messages![0]!,
        {
          ...completedConversation.messages![1]!,
          content: `生成结果：\n\n![风格参考](linksense-artifact:${fileId})`,
          artifacts: [inlineImage],
        },
      ],
      artifacts: [inlineImage],
    }
    const { rerender } = render(
      <ConversationThread
        conversation={conversation}
        loadArtifactPreview={loadArtifactPreview}
        onDownload={vi.fn()}
      />
    )

    const placeholder = screen.getByRole("status", {
      name: "正在加载图片 风格参考",
    })
    expect(placeholder).toHaveClass(
      "assistant-inline-image-placeholder",
      "assistant-inline-image-thumbnail-placeholder"
    )
    expect(placeholder).toHaveTextContent("")

    await act(async () =>
      resolvePreview?.({
        url: "https://files.example.test/inline-image.png",
        expiresAt: "2099-07-14T10:49:00.000Z",
      })
    )

    const image = await screen.findByRole("img", { name: "风格参考" })
    expect(image).toHaveAttribute(
      "src",
      "https://files.example.test/inline-image.png"
    )
    expect(loadArtifactPreview).toHaveBeenCalledOnce()
    expect(loadArtifactPreview).toHaveBeenCalledWith(
      inlineImage,
      expect.any(AbortSignal)
    )
    expect(
      screen.queryByRole("button", { name: "下载 inline-image-1.png" })
    ).toBeNull()

    const previewButton = screen.getByRole("button", {
      name: "预览图片 风格参考",
    })
    expect(previewButton).toHaveClass("conversation-image-thumbnail-trigger")

    await interaction.click(previewButton)
    expect(
      await within(screen.getByRole("dialog")).findByRole("img", {
        name: "风格参考",
      })
    ).toHaveAttribute("src", "https://files.example.test/inline-image.png")

    rerender(
      <ConversationThread
        conversation={{
          ...conversation,
          messages: conversation.messages.map((message) => ({
            ...message,
            artifacts: message.artifacts?.map((artifact) => ({
              ...artifact,
            })),
          })),
          artifacts: conversation.artifacts.map((artifact) => ({
            ...artifact,
          })),
        }}
        loadArtifactPreview={loadArtifactPreview}
        onDownload={vi.fn()}
      />
    )
    await act(async () => Promise.resolve())
    expect(loadArtifactPreview).toHaveBeenCalledOnce()
  })

  it.each(["artifact", "attachment", "image_preview"] as const)(
    "renders an image-view %s without a duplicate download card or file-service activity",
    async (kind) => {
      const interaction = userEvent.setup()
      const fileId = "30000000-0000-4000-8000-000000000003"
      const viewedImage = {
        id: fileId,
        name: "contact.png",
        mime_type: "image/png",
        size: 2_048,
        kind,
        turn_id: "turn-1",
        status: "available",
        created_at: "2026-07-14T10:44:00.000Z",
        download_available: kind === "artifact",
      }
      const loadArtifactPreview = vi.fn().mockResolvedValue({
        url: "https://files.example.test/contact.png",
        expiresAt: "2099-07-14T10:49:00.000Z",
      })
      render(
        <ConversationThread
          conversation={{
            ...completedConversation,
            files: [viewedImage],
            artifacts: kind === "artifact" ? [viewedImage] : [],
            events: [
              nativeItemLifecycleEvent({
                id: "event-image-view-1",
                sequence: 2,
                item: {
                  id: "image-view-1",
                  type: "imageView",
                  path: "$WORKSPACE/temp/pdfs/contact.png",
                  fileId,
                },
              }),
            ],
          }}
          loadArtifactPreview={loadArtifactPreview}
          onDownload={vi.fn()}
        />
      )

      const summary = screen.getByTestId("turn-summary-turn-1")
      await interaction.click(
        within(summary).getByRole("button", { name: "展开中间过程" })
      )
      await interaction.click(
        within(summary).getByRole("button", {
          name: "展开“已查看图像”的详情",
        })
      )

      expect(
        await within(summary).findByRole("img", { name: "contact.png" })
      ).toHaveAttribute("src", "https://files.example.test/contact.png")
      expect(screen.queryByText("已使用文件服务")).toBeNull()
      expect(loadArtifactPreview).toHaveBeenCalledWith(
        viewedImage,
        expect.any(AbortSignal)
      )
      expect(
        screen.queryByRole("button", { name: "下载 contact.png" })
      ).toBeNull()
    }
  )

  it("blocks historical runner-local image paths instead of requesting them", async () => {
    const loadArtifactPreview = vi.fn()
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            completedConversation.messages![0]!,
            {
              ...completedConversation.messages![1]!,
              content:
                "旧消息：\n\n![风格参考](/data/linksense/codex-homes/private/.agents/skills/presentations/assets/theme.png)",
            },
          ],
        }}
        loadArtifactPreview={loadArtifactPreview}
        onDownload={vi.fn()}
      />
    )

    expect(await screen.findByText("无法预览图片 风格参考")).toBeVisible()
    expect(document.querySelector('img[src^="/data/linksense/"]')).toBeNull()
    expect(loadArtifactPreview).not.toHaveBeenCalled()
  })

  it.each([
    [
      "a running turn without a final answer",
      {
        ...completedConversation,
        messages: [completedConversation.messages![0]!],
        turns: [
          {
            id: "turn-1",
            status: "running" as const,
            started_at: "2026-07-11T08:00:00.000Z",
          },
        ],
        running_turn: {
          id: "turn-1",
          status: "running" as const,
          started_at: "2026-07-11T08:00:00.000Z",
        },
      },
      "turn-1",
      false,
    ],
    ["the conversation fallback area", completedConversation, null, true],
  ])(
    "shows image artifact cards only for %s",
    async (_label, source, turnId, visible) => {
      const imageArtifact = {
        id: `artifact-image-${turnId ?? "orphan"}`,
        name: `preview-${turnId ?? "orphan"}.png`,
        mime_type: "image/png",
        size: 1_024,
        kind: "artifact" as const,
        turn_id: turnId,
        download_available: true,
      }
      const loadArtifactPreview = vi.fn().mockResolvedValue({
        url: `https://files.example.test/${imageArtifact.name}`,
        expiresAt: "2099-07-14T10:49:00.000Z",
      })

      render(
        <ConversationThread
          conversation={{ ...source, artifacts: [imageArtifact] }}
          loadArtifactPreview={loadArtifactPreview}
          onDownload={vi.fn()}
        />
      )

      if (visible) {
        expect(
          await screen.findByRole("button", {
            name: `预览图片 ${imageArtifact.name}`,
          })
        ).toBeVisible()
        expect(loadArtifactPreview).toHaveBeenCalledOnce()
      } else {
        expect(
          screen.queryByRole("button", {
            name: `预览图片 ${imageArtifact.name}`,
          })
        ).toBeNull()
        expect(loadArtifactPreview).not.toHaveBeenCalled()
      }
    }
  )

  it("keeps an expanded native item open when commentary arrives and the item completes", async () => {
    const interaction = userEvent.setup()
    const runningTurn = {
      id: "turn-1",
      status: "running" as const,
      started_at: "2026-07-11T08:00:00.000Z",
    }
    const runningConversation: Conversation = {
      ...completedConversation,
      messages: [completedConversation.messages![0]!],
      turns: [runningTurn],
      running_turn: runningTurn,
      activities: [],
      events: [
        nativeLifecycleEvent({
          id: "event-command-started-stable",
          sequence: 3,
          method: "item/started",
          status: "inProgress",
          command: "pnpm test",
        }),
      ],
    }
    const { rerender } = render(
      <ConversationThread
        conversation={runningConversation}
        onDownload={vi.fn()}
      />
    )

    await interaction.click(
      screen.getByRole("button", {
        name: "展开“正在运行一个命令”的详情",
      })
    )
    expect(screen.getByText("pnpm test", { selector: "code" })).toBeVisible()

    const runningWithCommentary: Conversation = {
      ...runningConversation,
      messages: [
        completedConversation.messages![0]!,
        {
          id: "message-streamed-commentary",
          role: "assistant",
          turn_id: "turn-1",
          item_id: "agent-commentary",
          phase: "commentary",
          event_sequence_no: 4,
          created_at: "2026-07-11T08:00:04.000Z",
          content: "正在执行测试",
          streaming: true,
        },
      ],
    }
    rerender(
      <ConversationThread
        conversation={runningWithCommentary}
        onDownload={vi.fn()}
      />
    )

    const runningCommentary = screen
      .getByText("正在执行测试")
      .closest(".process-commentary")
    expect(runningCommentary).toBeVisible()
    expect(runningCommentary).toHaveAttribute("data-running", "true")
    expect(
      screen.getByRole("button", {
        name: "收起“正在运行一个命令”的详情",
      })
    ).toHaveAttribute("aria-expanded", "true")
    expect(screen.getByText("pnpm test", { selector: "code" })).toBeVisible()

    rerender(
      <ConversationThread
        conversation={{
          ...runningWithCommentary,
          turns: [
            {
              ...runningTurn,
              status: "completed",
              completed_at: "2026-07-11T08:00:03.000Z",
            },
          ],
          running_turn: null,
          events: [
            nativeLifecycleEvent({
              id: "event-command-completed-stable",
              sequence: 4,
              method: "item/completed",
              status: "completed",
              command: "pnpm test",
            }),
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    expect(
      screen.getByRole("button", {
        name: "收起“运行了一个命令”的详情",
      })
    ).toHaveAttribute("aria-expanded", "true")
    const completedActivity = screen
      .getByText("运行了一个命令", {
        selector: ".native-activity-summary > span",
      })
      .closest(".native-activity-item")
    expect(completedActivity).not.toHaveAttribute("data-running")
    expect(
      screen
        .getByText("运行了一个命令", {
          selector: ".native-activity-summary > span",
        })
        .closest(".native-activity-summary")
    ).not.toHaveClass("shimmer")
    expect(
      screen.getByText("正在执行测试").closest(".process-commentary")
    ).not.toHaveAttribute("data-running")
    expect(screen.getByText("pnpm test", { selector: "code" })).toBeVisible()
  })

  it("uses an unbranded English elapsed-time label without invalid text", async () => {
    await i18n.changeLanguage("en-US")
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          turns: [
            {
              id: "turn-1",
              status: "completed",
              started_at: "invalid",
              completed_at: "2026-07-11T08:00:03.250Z",
            },
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    expect(
      screen.getByRole("article", { name: "Assistant response" })
    ).toBeVisible()
    expect(screen.getByText("Took", { exact: true })).toBeVisible()
    expect(screen.queryByText(/NaN|-/u)).toBeNull()
    expect(screen.queryByText("LinkSense", { exact: true })).toBeNull()
  })

  it("folds long manual and application messages and copies the complete content while collapsed", async () => {
    const interaction = userEvent.setup()
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue()
    const getComputedStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      const style = getComputedStyle(element)
      Object.defineProperty(style, "lineHeight", {
        configurable: true,
        value: "24px",
      })
      return style
    })
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ width: 300, height: 384 })
    )
    const applicationContent = "完整应用研究要求\n".repeat(20).trimEnd()
    const manualContent = "完整手动输入要求\n".repeat(20).trimEnd()
    const completedUserMessage = completedConversation.messages?.find(
      (message) => message.role === "user"
    )
    const completedAssistantMessage = completedConversation.messages?.find(
      (message) => message.role === "assistant"
    )
    if (!completedUserMessage || !completedAssistantMessage) {
      throw new Error("Expected the completed conversation fixture messages")
    }
    const applicationMessage = {
      id: "application-message",
      role: "user" as const,
      turn_id: "turn-1",
      content: applicationContent,
      display: {
        kind: "interactive_application" as const,
        application_id: "20000000-0000-4000-8000-000000000001",
      },
    }
    const view = render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            applicationMessage,
            {
              ...completedUserMessage,
              content: manualContent,
            },
            completedAssistantMessage,
          ],
        }}
        onDownload={vi.fn()}
      />
    )
    expect(screen.getAllByRole("button", { name: "显示更多" })).toHaveLength(2)
    const [appMessage, manualMessage] = screen.getAllByRole("article", {
      name: "用户消息",
    })
    expect(
      within(manualMessage!).getByRole("button", { name: "显示更多" })
    ).toBeVisible()
    await interaction.click(
      within(appMessage!).getByRole("button", { name: "复制消息" })
    )
    expect(writeText).toHaveBeenLastCalledWith(applicationContent)
    await interaction.click(
      within(appMessage!).getByRole("button", { name: "显示更多" })
    )
    view.rerender(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            { ...applicationMessage },
            {
              ...completedUserMessage,
              content: manualContent,
            },
            completedAssistantMessage,
          ],
        }}
        onDownload={vi.fn()}
      />
    )
    expect(
      within(appMessage!).getByRole("button", { name: "收起" })
    ).toHaveAttribute("aria-expanded", "true")
  })

  it("updates message actions when a historical reply is hidden and shown", async () => {
    const props = {
      conversation: completedConversation,
      onDownload: vi.fn(),
      onForkMessage: vi.fn().mockResolvedValue(undefined),
    }
    const { rerender } = render(<ConversationThread {...props} />)
    const assistantMessage = screen.getByRole("article", {
      name: "助手回复",
    })
    expect(within(assistantMessage).getByLabelText("消息操作")).toBeVisible()

    rerender(<ConversationThread {...props} hideMessageActions />)
    expect(screen.queryByLabelText("消息操作")).toBeNull()
    expect(assistantMessage).toBeInTheDocument()

    rerender(<ConversationThread {...props} hideMessageActions={false} />)
    const actions = within(assistantMessage).getByLabelText("消息操作")
    expect(actions).toBeVisible()
    expect(
      within(actions).getByRole("button", { name: "复制消息" })
    ).toBeVisible()
    fireEvent.click(
      within(actions).getByRole("button", {
        name: i18n.t("conversation.forkMessage"),
      })
    )
    await waitFor(() =>
      expect(props.onForkMessage).toHaveBeenCalledExactlyOnceWith(
        completedConversation.messages?.[1]
      )
    )
  })

  it("exposes role-specific message actions and copies either message", async () => {
    const interaction = userEvent.setup()
    const execCommand = mockExecCommand(true)
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue()
    render(
      <ConversationThread
        conversation={completedConversation}
        onDownload={vi.fn()}
        onRegenerateMessage={vi.fn().mockResolvedValue(undefined)}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    const assistantMessage = screen.getByRole("article", { name: "助手回复" })
    const userActions = userMessage.querySelector(".message-actions")
    const assistantActions = assistantMessage.querySelector(".message-actions")

    expect(userActions).not.toBeNull()
    expect(assistantActions).not.toBeNull()
    expect(within(userMessage).getByText("15:47").tagName).toBe("TIME")
    expect(within(assistantMessage).getByText("15:54").tagName).toBe("TIME")
    const editButton = within(userMessage).getByRole("button", {
      name: "编辑消息",
    })
    expect(editButton).toBeVisible()
    expect(
      within(assistantMessage).queryByRole("button", { name: "编辑消息" })
    ).toBeNull()
    const copyButton = within(userMessage).getByRole("button", {
      name: "复制消息",
    })
    expect(copyButton).toHaveClass("message-copy-button")
    expect(copyButton.querySelector("svg")).toHaveClass("size-3")
    expect(copyButton.querySelector("svg")).toHaveAttribute("stroke-width", "1.5")
    expect(editButton.querySelector("svg")).toHaveClass("size-3")
    expect(editButton.querySelector("svg")).toHaveAttribute("stroke-width", "1.5")
    expect(userActions?.children[0]).toHaveTextContent("15:47")
    expect(assistantActions?.children[1]).toHaveTextContent("15:54")
    expect(
      within(userMessage).queryByLabelText(/使用模型/u)
    ).not.toBeInTheDocument()

    await interaction.click(
      within(userMessage).getByRole("button", { name: "复制消息" })
    )
    expect(writeText).toHaveBeenLastCalledWith("请给出处理结果")
    expect(execCommand).not.toHaveBeenCalled()
    expect(
      within(userMessage).getByRole("button", { name: "消息已复制" })
    ).toBeVisible()
    expect(
      within(userMessage)
        .getByRole("button", { name: "消息已复制" })
        .querySelector("svg")
    ).toHaveAttribute("stroke-width", "1.5")

    await interaction.click(
      within(assistantMessage).getByRole("button", { name: "复制消息" })
    )
    expect(writeText).toHaveBeenLastCalledWith(
      completedConversation.messages![1]!.content
    )
    expect(execCommand).not.toHaveBeenCalled()
  })

  it("shows assistant action names immediately without tooltip arrows", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: completedConversation.messages?.map((message) =>
            message.role === "assistant"
              ? { ...message, id: "30000000-0000-4000-8000-000000000001" }
              : message
          ),
        }}
        onDownload={vi.fn()}
        onForkMessage={vi.fn().mockResolvedValue(undefined)}
        onRegenerateMessage={vi.fn().mockResolvedValue(undefined)}
        messageReferenceAction={{
          mode: "ask",
          label: "旁边问这段",
          tooltipLabel: "旁聊",
          onSelect: vi.fn(),
        }}
      />
    )

    const assistantMessage = screen.getByRole("article", { name: "助手回复" })
    const copyButton = within(assistantMessage).getByRole("button", {
      name: "复制消息",
    })
    const forkButton = within(assistantMessage).getByRole("button", {
      name: "分支到新聊天",
    })

    expect(copyButton).not.toHaveAttribute("title")
    expect(forkButton).not.toHaveAttribute("title")

    fireEvent.pointerEnter(copyButton, { pointerType: "mouse" })
    fireEvent.mouseEnter(copyButton)
    fireEvent.mouseMove(copyButton, { movementX: 3, movementY: 0 })
    const copyTooltip = screen.getByRole("tooltip")
    expect(copyTooltip.textContent).toBe("复制")
    expect(copyTooltip).toHaveClass(
      "rounded-md",
      "border",
      "border-[var(--app-border)]",
      "bg-[var(--app-popover)]",
      "font-normal",
      "text-[var(--app-text)]"
    )
    expect(copyTooltip).not.toHaveClass("rounded-full", "rounded-xl")

    fireEvent.pointerLeave(copyButton, { pointerType: "mouse" })
    fireEvent.mouseLeave(copyButton)
    fireEvent.pointerEnter(forkButton, { pointerType: "mouse" })
    fireEvent.mouseEnter(forkButton)
    fireEvent.mouseMove(forkButton, { movementX: 3, movementY: 0 })
    const forkTooltip = screen.getByRole("tooltip")
    expect(forkTooltip.textContent).toBe("分支")
    expect(forkTooltip).toHaveClass(
      "rounded-md",
      "border",
      "border-[var(--app-border)]",
      "bg-[var(--app-popover)]",
      "font-normal",
      "text-[var(--app-text)]"
    )
    expect(forkTooltip).not.toHaveClass("rounded-full", "rounded-xl")
    fireEvent.pointerLeave(forkButton, { pointerType: "mouse" })
    fireEvent.mouseLeave(forkButton)
    const sideChatButton = within(assistantMessage).getByRole("button", {
      name: "旁边问这段",
    })
    fireEvent.pointerEnter(sideChatButton, { pointerType: "mouse" })
    fireEvent.mouseEnter(sideChatButton)
    fireEvent.mouseMove(sideChatButton, { movementX: 3, movementY: 0 })
    expect(screen.getByRole("tooltip").textContent).toBe("旁聊")
    expect(
      within(screen.getByRole("article", { name: "用户消息" })).getByRole(
        "button",
        { name: "编辑消息" }
      )
    ).toHaveAttribute("title", "编辑")
    expect(document.querySelector(".rotate-45")).not.toBeInTheDocument()
  })

  it("separates a new user turn after more than two hours of inactivity", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-07-11T12:00:00"))
    const nextUserMessage = {
      id: "message-user-2",
      role: "user" as const,
      turn_id: "turn-2",
      content: "继续处理",
      created_at: "2026-07-11T10:15:00.001",
    }
    const conversation: Conversation = {
      ...completedConversation,
      messages: [
        {
          ...completedConversation.messages![0]!,
          created_at: "2026-07-11T08:00:00",
        },
        {
          ...completedConversation.messages![1]!,
          created_at: "2026-07-11T08:15:00",
        },
        nextUserMessage,
        {
          id: "message-assistant-2",
          role: "assistant",
          turn_id: "turn-2",
          content: "已继续处理",
          created_at: "2026-07-11T10:16:00",
        },
      ],
      turns: [
        ...completedConversation.turns!,
        {
          id: "turn-2",
          status: "completed",
          started_at: nextUserMessage.created_at,
          completed_at: "2026-07-11T10:16:00",
        },
      ],
    }

    render(
      <ConversationThread conversation={conversation} onDownload={vi.fn()} />
    )

    const separator = screen.getByRole("separator", {
      name: "消息时间：2026年7月11日，10:15",
    })
    const nextUserMessageArticle = screen
      .getByText("继续处理")
      .closest("article")
    expect(separator).toHaveTextContent("今天 10:15")
    expect(
      separator.compareDocumentPosition(nextUserMessageArticle!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it("does not separate a long-running turn from its assistant reply", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            {
              ...completedConversation.messages![0]!,
              created_at: "2026-07-11T08:00:00",
            },
            {
              ...completedConversation.messages![1]!,
              created_at: "2026-07-11T11:00:01",
            },
          ],
        }}
        onDownload={vi.fn()}
      />
    )

    expect(screen.queryByRole("separator")).toBeNull()
  })

  it("shows a completed Goal marker below the final assistant reply", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          goal: {
            thread_id: "codex-thread-goal",
            objective: "帮我写一篇介绍美国的文章",
            status: "complete",
            token_budget: null,
            tokens_used: 1_280,
            time_used_seconds: 30,
            created_at: "2026-07-11T08:00:00.000Z",
            updated_at: "2026-07-11T08:00:30.000Z",
          },
        }}
        onDownload={vi.fn()}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    const assistantMessage = screen.getByRole("article", { name: "助手回复" })
    const completionLabel =
      within(assistantMessage).getByText("已在 30s 内达成目标")
    const completion = completionLabel.closest(".message-goal-completion")

    expect(completion).not.toBeNull()
    expect(completion?.closest(".message-actions")).toBe(
      assistantMessage.querySelector(".message-actions")
    )
    expect(userMessage.querySelector(".message-goal-completion")).toBeNull()
    expect(completion?.querySelector("svg")).toHaveClass(
      "message-goal-completion-icon"
    )
    expect(completion?.querySelector("svg")).toHaveAttribute(
      "stroke-width",
      "1.5"
    )
    expect(completion?.querySelector("circle")).not.toBeNull()
  })

  it("shows the turn model name after the message time and falls back to its id", () => {
    const conversationWithModel: Conversation = {
      ...completedConversation,
      turns: completedConversation.turns?.map((turn) => ({
        ...turn,
        model: "gpt-5.6-sol",
      })),
    }
    const { rerender } = render(
      <ConversationThread
        conversation={conversationWithModel}
        modelCatalog={[
          {
            id: "gpt-5.6-sol",
            display_name: "5.6 Sol",
            enabled: true,
            context_window: null,
            supported_reasoning_efforts: ["medium"],
            default_reasoning_effort: "medium",
          },
        ]}
        onDownload={vi.fn()}
      />
    )

    for (const articleName of ["用户消息", "助手回复"]) {
      const message = screen.getByRole("article", { name: articleName })
      const time = within(message).getByText(
        articleName === "用户消息" ? "15:47" : "15:54"
      )
      const model = within(message).getByText("5.6 Sol")

      expect(model).toHaveClass("message-action-model")
      expect(model).toHaveAccessibleName("使用模型 5.6 Sol")
      expect(time.nextElementSibling).toBe(model)
      expect(model.closest(".message-actions")).not.toBeNull()
    }

    rerender(
      <ConversationThread
        conversation={{
          ...conversationWithModel,
          turns: conversationWithModel.turns?.map((turn) => ({
            ...turn,
            model: "retired-model",
          })),
        }}
        modelCatalog={[]}
        onDownload={vi.fn()}
      />
    )

    for (const articleName of ["用户消息", "助手回复"]) {
      expect(
        within(screen.getByRole("article", { name: articleName })).getByText(
          "retired-model"
        )
      ).toHaveAccessibleName("使用模型 retired-model")
    }
  })

  it("shows a persisted model-change marker before the next turn's first user message", () => {
    const conversationWithModelChange: Conversation = {
      ...completedConversation,
      messages: [
        ...completedConversation.messages!,
        {
          id: "message-user-2",
          role: "user",
          turn_id: "turn-2",
          content: "继续处理",
          created_at: "2026-07-11T15:55:00",
        },
        {
          id: "message-assistant-2",
          role: "assistant",
          turn_id: "turn-2",
          content: "已继续处理",
          created_at: "2026-07-11T15:56:00",
        },
      ],
      turns: [
        {
          ...completedConversation.turns![0]!,
          model: "gpt-5.6-sol",
        },
        {
          id: "turn-2",
          status: "completed",
          model: "gpt-5.6-terra",
          started_at: "2026-07-11T08:05:00.000Z",
          completed_at: "2026-07-11T08:06:00.000Z",
        },
      ],
    }
    const modelCatalog = [
      {
        id: "gpt-5.6-sol",
        display_name: "GPT-5.6 Sol",
        enabled: true,
        context_window: null,
        supported_reasoning_efforts: ["medium" as const],
        default_reasoning_effort: "medium" as const,
      },
      {
        id: "gpt-5.6-terra",
        display_name: "GPT-5.6 Terra",
        enabled: true,
        context_window: null,
        supported_reasoning_efforts: ["medium" as const],
        default_reasoning_effort: "medium" as const,
      },
    ]
    const { rerender } = render(
      <ConversationThread
        conversation={conversationWithModelChange}
        modelCatalog={modelCatalog}
        onDownload={vi.fn()}
      />
    )

    const marker = screen.getByRole("note", {
      name: "模型已从 GPT-5.6 Sol 更改为 GPT-5.6 Terra。",
    })
    const nextUserMessage = screen.getByText("继续处理").closest("article")

    expect(marker).toHaveTextContent(
      "模型已从 GPT-5.6 Sol 更改为 GPT-5.6 Terra。"
    )
    expect(
      within(marker).getByText("模型已从 GPT-5.6 Sol 更改为 GPT-5.6 Terra。")
    ).toHaveClass(
      "flex",
      "min-h-4",
      "items-center",
      "text-[length:var(--app-font-13)]",
      "leading-none",
      "text-muted-foreground/70"
    )
    const icon = marker.querySelector("svg")
    expect(icon).not.toBeNull()
    expect(icon).toHaveClass("size-[15px]")
    expect(nextUserMessage).not.toBeNull()
    expect(
      marker.compareDocumentPosition(nextUserMessage!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)

    rerender(
      <ConversationThread
        conversation={{
          ...conversationWithModelChange,
          turns: conversationWithModelChange.turns?.map((turn) => ({
            ...turn,
            model: "gpt-5.6-sol",
          })),
        }}
        modelCatalog={modelCatalog}
        onDownload={vi.fn()}
      />
    )

    expect(screen.queryByRole("note")).not.toBeInTheDocument()
  })

  it("falls back to a temporary DOM selection and restores focus and selection", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new DOMException("Not allowed", "NotAllowedError")
    )
    const execCommand = mockExecCommand(true)
    render(
      <ConversationThread
        conversation={completedConversation}
        onDownload={vi.fn()}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    const copyButton = within(userMessage).getByRole("button", {
      name: "复制消息",
    })
    const messageText = within(userMessage).getByText("请给出处理结果")
    const range = document.createRange()
    range.selectNodeContents(messageText)
    copyButton.focus()
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)

    fireEvent.click(copyButton)

    expect(
      await within(userMessage).findByRole("button", { name: "消息已复制" })
    ).toBeVisible()
    expect(execCommand).toHaveBeenCalledWith("copy")
    expect(document.querySelector(".clipboard-copy-fallback")).toBeNull()
    expect(document.activeElement).toBe(copyButton)
    expect(window.getSelection()?.toString()).toBe("请给出处理结果")
  })

  it("reports a copy error when both clipboard paths fail and still cleans up", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new DOMException("Not allowed", "NotAllowedError")
    )
    const execCommand = mockExecCommand(false)
    render(
      <ConversationThread
        conversation={completedConversation}
        onDownload={vi.fn()}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    const copyButton = within(userMessage).getByRole("button", {
      name: "复制消息",
    })
    copyButton.focus()
    fireEvent.click(copyButton)

    await waitFor(() => {
      expect(within(userMessage).getByRole("alert")).toHaveTextContent(
        "无法复制消息，请重试。"
      )
    })
    expect(execCommand).toHaveBeenCalledWith("copy")
    expect(document.querySelector(".clipboard-copy-fallback")).toBeNull()
    expect(document.activeElement).toBe(copyButton)
  })

  it.each(supportedLanguages)(
    "keeps message editing accessible without a visible label or required marker in %s",
    async (language) => {
      await i18n.changeLanguage(language)
      const interaction = userEvent.setup()
      const onRegenerateMessage = vi.fn().mockResolvedValue(undefined)
      render(
        <ConversationThread
          conversation={completedConversation}
          onDownload={vi.fn()}
          onRegenerateMessage={onRegenerateMessage}
        />
      )
      await interaction.click(
        screen.getByRole("button", { name: i18n.t("conversation.editMessage") })
      )
      const textbox = screen.getByRole("textbox", {
        name: i18n.t("conversation.editMessageInput"),
      })
      const label = document.querySelector(`label[for="${textbox.id}"]`)
      expect(label).toBeNull()
      const form = screen.getByRole("form", {
        name: i18n.t("conversation.editMessage"),
      })
      expect(
        within(form).queryByText(i18n.t("conversation.editMessageInput"))
      ).toBeNull()
      expect(within(form).queryByText("*", { exact: true })).toBeNull()
      expect(textbox).toHaveAttribute(
        "aria-label",
        i18n.t("conversation.editMessageInput")
      )
      expect(textbox).toHaveAttribute("aria-required", "true")
      expect(textbox).not.toHaveAttribute("required")
      await interaction.clear(textbox)
      expect(
        screen.getByRole("button", { name: i18n.t("conversation.send") })
      ).toBeDisabled()
      expect(onRegenerateMessage).not.toHaveBeenCalled()
    }
  )

  it("edits a user message in place and sends non-blank content", async () => {
    const interaction = userEvent.setup()
    const onRegenerateMessage = vi.fn().mockResolvedValue(undefined)
    render(
      <ConversationThread
        conversation={completedConversation}
        onDownload={vi.fn()}
        onRegenerateMessage={onRegenerateMessage}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    await interaction.click(
      within(userMessage).getByRole("button", { name: "编辑消息" })
    )

    const textbox = within(userMessage).getByRole("textbox", {
      name: "编辑消息内容",
    })
    const send = within(userMessage).getByRole("button", { name: "发送" })
    expect(userMessage).toHaveClass("message-row-user", "message-row-editing")
    expect(textbox).toHaveClass("message-edit-textarea")
    expect(textbox).toHaveValue("请给出处理结果")
    expect(send).toBeEnabled()

    await interaction.click(send)

    await waitFor(() => {
      expect(onRegenerateMessage).toHaveBeenCalledWith(
        expect.objectContaining({ id: "message-user-1" }),
        "请给出处理结果"
      )
    })
    expect(within(userMessage).queryByRole("textbox")).toBeNull()
    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(userMessage).getByRole("button", { name: "编辑消息" })
      )
    })

    await interaction.click(
      within(userMessage).getByRole("button", { name: "编辑消息" })
    )
    const updatedTextbox = within(userMessage).getByRole("textbox", {
      name: "编辑消息内容",
    })
    const updatedSend = within(userMessage).getByRole("button", {
      name: "发送",
    })

    await interaction.clear(updatedTextbox)
    expect(updatedSend).toBeDisabled()
    await interaction.type(updatedTextbox, "请给出新的处理结果")
    expect(updatedSend).toBeEnabled()
    await interaction.click(updatedSend)

    expect(onRegenerateMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "message-user-1" }),
      "请给出新的处理结果"
    )
    expect(within(userMessage).queryByRole("textbox")).toBeNull()
    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(userMessage).getByRole("button", { name: "编辑消息" })
      )
    })

    await interaction.click(
      within(userMessage).getByRole("button", { name: "编辑消息" })
    )
    await interaction.type(
      within(userMessage).getByRole("textbox"),
      "，这次不发送"
    )
    await interaction.click(
      within(userMessage).getByRole("button", { name: "取消" })
    )
    expect(within(userMessage).queryByRole("textbox")).toBeNull()
    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(userMessage).getByRole("button", { name: "编辑消息" })
      )
    })
    expect(onRegenerateMessage).toHaveBeenCalledTimes(2)
  })

  it("supports Escape, Enter, and Shift+Enter while restoring edit focus", async () => {
    const interaction = userEvent.setup()
    const onRegenerateMessage = vi.fn().mockResolvedValue(undefined)
    render(
      <ConversationThread
        conversation={completedConversation}
        onDownload={vi.fn()}
        onRegenerateMessage={onRegenerateMessage}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    await interaction.click(
      within(userMessage).getByRole("button", { name: "编辑消息" })
    )
    const firstTextbox = within(userMessage).getByRole(
      "textbox"
    ) as HTMLTextAreaElement
    expect(firstTextbox).not.toHaveFocus()
    await interaction.click(firstTextbox)
    await interaction.keyboard("{Shift>}{Enter}{/Shift}")
    expect(firstTextbox.value).toContain("\n")
    expect(firstTextbox.value.replace("\n", "")).toBe("请给出处理结果")
    expect(onRegenerateMessage).not.toHaveBeenCalled()

    await interaction.keyboard("{Escape}")
    expect(within(userMessage).queryByRole("textbox")).toBeNull()
    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(userMessage).getByRole("button", { name: "编辑消息" })
      )
    })

    await interaction.click(
      within(userMessage).getByRole("button", { name: "编辑消息" })
    )
    const secondTextbox = within(userMessage).getByRole("textbox")
    await interaction.clear(secondTextbox)
    await interaction.type(secondTextbox, "按回车重新生成")
    await interaction.keyboard("{Enter}")

    expect(onRegenerateMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "message-user-1" }),
      "按回车重新生成"
    )
    expect(within(userMessage).queryByRole("textbox")).toBeNull()
    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(userMessage).getByRole("button", { name: "编辑消息" })
      )
    })
  })

  it("closes the editor and displays the edited message before regeneration is accepted", async () => {
    const interaction = userEvent.setup()
    let resolveRegeneration: (() => void) | undefined
    const onRegenerateMessage = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRegeneration = resolve
        })
    )
    render(
      <ConversationThread
        conversation={completedConversation}
        onDownload={vi.fn()}
        onRegenerateMessage={onRegenerateMessage}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    await interaction.click(
      within(userMessage).getByRole("button", { name: "编辑消息" })
    )
    const textbox = within(userMessage).getByRole("textbox")
    await interaction.clear(textbox)
    await interaction.type(textbox, "立即显示的编辑内容")
    await interaction.click(
      within(userMessage).getByRole("button", { name: "发送" })
    )

    expect(within(userMessage).queryByRole("textbox")).toBeNull()
    expect(within(userMessage).getByText("立即显示的编辑内容")).toBeVisible()
    expect(
      within(userMessage).queryByRole("button", { name: "正在发送" })
    ).toBeNull()

    await act(async () => resolveRegeneration?.())
  })

  it("keeps the edited content available when regeneration fails", async () => {
    const interaction = userEvent.setup()
    render(
      <ConversationThread
        conversation={completedConversation}
        onDownload={vi.fn()}
        onRegenerateMessage={vi.fn().mockRejectedValue(new Error("offline"))}
      />
    )

    const userMessage = screen.getByRole("article", { name: "用户消息" })
    await interaction.click(
      within(userMessage).getByRole("button", { name: "编辑消息" })
    )
    const textbox = within(userMessage).getByRole("textbox")
    await interaction.clear(textbox)
    await interaction.type(textbox, "失败后保留的内容")
    await interaction.click(
      within(userMessage).getByRole("button", { name: "发送" })
    )

    expect(await within(userMessage).findByRole("alert")).toHaveTextContent(
      "重新生成失败，请重试。"
    )
    expect(textbox).toHaveValue("失败后保留的内容")
    expect(textbox).toBeEnabled()
  })

  it("does not offer editing while a turn is running or editing is disabled", () => {
    const onRegenerateMessage = vi.fn().mockResolvedValue(undefined)
    const { rerender } = render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          turns: [
            {
              id: "turn-1",
              status: "running",
              started_at: "2026-07-11T08:00:00.000Z",
              completed_at: null,
            },
          ],
          running_turn: {
            id: "turn-1",
            status: "running",
            started_at: "2026-07-11T08:00:00.000Z",
            completed_at: null,
          },
        }}
        onDownload={vi.fn()}
        onRegenerateMessage={onRegenerateMessage}
      />
    )

    expect(screen.queryByRole("button", { name: "编辑消息" })).toBeNull()

    rerender(
      <ConversationThread
        conversation={completedConversation}
        onDownload={vi.fn()}
        onRegenerateMessage={onRegenerateMessage}
        editingDisabled
      />
    )
    expect(screen.queryByRole("button", { name: "编辑消息" })).toBeNull()
    expect(screen.getAllByRole("button", { name: "复制消息" })).toHaveLength(2)
  })

  it("reveals and focuses a blocking panel when its identity changes", async () => {
    const onBlockingPanelReveal = vi.fn()
    const blockingPanel = (label: string) => (
      <section role="region" aria-label={label} tabIndex={-1}>
        {label}
      </section>
    )
    const { rerender } = render(
      <ConversationThread
        conversation={completedConversation}
        onDownload={vi.fn()}
        blockingPanel={blockingPanel("确认计划")}
        blockingPanelKey="plan-review:1"
        onBlockingPanelReveal={onBlockingPanelReveal}
      />
    )

    await waitFor(() => {
      expect(onBlockingPanelReveal).toHaveBeenCalledOnce()
      expect(screen.getByRole("region", { name: "确认计划" })).toHaveFocus()
    })

    rerender(
      <ConversationThread
        conversation={completedConversation}
        onDownload={vi.fn()}
        blockingPanel={blockingPanel("确认问题")}
        blockingPanelKey="user-input:2"
        onBlockingPanelReveal={onBlockingPanelReveal}
      />
    )

    await waitFor(() => {
      expect(onBlockingPanelReveal).toHaveBeenCalledTimes(2)
      expect(screen.getByRole("region", { name: "确认问题" })).toHaveFocus()
    })
    expect(screen.getByRole("log")).toContainElement(
      screen.getByTestId("conversation-blocking-panel")
    )
  })

  it("only offers editing for the primary user message of the latest terminal turn", () => {
    render(
      <ConversationThread
        conversation={{
          ...completedConversation,
          messages: [
            ...completedConversation.messages!,
            {
              id: "message-user-2",
              role: "user",
              turn_id: "turn-2",
              created_at: "2026-07-11T08:01:00.000Z",
              content: "请继续补充",
            },
            {
              id: "message-assistant-2",
              role: "assistant",
              turn_id: "turn-2",
              created_at: "2026-07-11T08:01:02.000Z",
              content: "补充完成",
            },
          ],
          turns: [
            ...completedConversation.turns!,
            {
              id: "turn-2",
              status: "completed",
              started_at: "2026-07-11T08:01:00.000Z",
              completed_at: "2026-07-11T08:01:02.000Z",
            },
          ],
        }}
        onDownload={vi.fn()}
        onRegenerateMessage={vi.fn().mockResolvedValue(undefined)}
      />
    )

    const userMessages = screen.getAllByRole("article", { name: "用户消息" })
    expect(
      within(userMessages[0]!).queryByRole("button", { name: "编辑消息" })
    ).toBeNull()
    expect(
      within(userMessages[1]!).getByRole("button", { name: "编辑消息" })
    ).toBeVisible()
  })
})
function nativeLifecycleEvent({
  id,
  itemId = "command-1",
  sequence,
  method,
  status,
  command = "pnpm test",
}: {
  id: string
  itemId?: string
  sequence: number
  method: "item/started" | "item/completed"
  status: string
  command?: string
}) {
  return {
    id,
    type: method,
    turn_id: "turn-1",
    sequence_no: sequence,
    created_at: `2026-07-11T08:00:0${sequence}.000Z`,
    payload: {
      schema_version: 2 as const,
      source: "codex_app_server" as const,
      method,
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        item: {
          id: itemId,
          type: "commandExecution",
          status,
          commandActions: command
            ? [{ type: "unknown" as const, command }]
            : [],
          ...(command ? { command } : {}),
        },
      },
    },
  }
}

function nativeItemLifecycleEvent({
  id,
  sequence,
  item,
  method = "item/completed",
}: {
  id: string
  sequence: number
  item: NativeCodexItem
  method?: "item/started" | "item/completed"
}) {
  return {
    id,
    type: method,
    turn_id: "turn-1",
    sequence_no: sequence,
    created_at: `2026-07-11T08:00:0${sequence}.000Z`,
    payload: {
      schema_version: 2 as const,
      source: "codex_app_server" as const,
      method,
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        item,
      },
    },
  }
}

function contextTokenUsageEvent({
  id,
  sequence,
  totalTokens,
  turnId = "turn-1",
}: {
  id: string
  sequence: number
  totalTokens: number
  turnId?: string
}) {
  const breakdown = {
    totalTokens,
    inputTokens: totalTokens,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  }
  return {
    id,
    type: "thread/tokenUsage/updated",
    turn_id: turnId,
    sequence_no: sequence,
    created_at: `2026-07-11T08:00:0${sequence}.000Z`,
    payload: {
      schema_version: 2 as const,
      source: "codex_app_server" as const,
      method: "thread/tokenUsage/updated" as const,
      params: {
        threadId: "thread-1",
        turnId,
        tokenUsage: {
          total: breakdown,
          last: breakdown,
          modelContextWindow: 258_000,
        },
      },
    },
  }
}

function nativeReasoningEvent({
  id,
  itemId,
  sequence,
  method,
  summary,
  content,
}: {
  id: string
  itemId: string
  sequence: number
  method: "item/started" | "item/completed"
  summary?: string[]
  content?: string[]
}) {
  return {
    id,
    type: method,
    turn_id: "turn-1",
    sequence_no: sequence,
    created_at: `2026-07-11T08:00:0${sequence}.000Z`,
    payload: {
      schema_version: 2 as const,
      source: "codex_app_server" as const,
      method,
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        item: {
          id: itemId,
          type: "reasoning" as const,
          ...(summary ? { summary } : {}),
          ...(content ? { content } : {}),
        },
      },
    },
  }
}

function nativeCollabAgentEvent({
  id,
  sequence,
  agents,
  method = "item/completed",
  status = "completed",
  tool = "spawnAgent",
}: {
  id: string
  sequence: number
  method?: "item/started" | "item/completed"
  status?: "inProgress" | "completed" | "failed"
  tool?: "spawnAgent" | "sendInput" | "wait" | "closeAgent"
  agents: Array<{
    agentKey: string
    status:
      | "pendingInit"
      | "running"
      | "interrupted"
      | "completed"
      | "errored"
      | "shutdown"
      | "notFound"
  }>
}) {
  return {
    id,
    type: method,
    turn_id: "turn-1",
    sequence_no: sequence,
    created_at: `2026-07-11T08:00:${String(sequence).padStart(2, "0")}.000Z`,
    payload: {
      schema_version: 2 as const,
      source: "codex_app_server" as const,
      method,
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        item: {
          id,
          type: "collabAgentToolCall" as const,
          tool,
          status,
          agents,
        },
      },
    },
  }
}

function nativeSubAgentActivityEvent({
  id,
  sequence,
  kind,
  agentKey,
  agentLabel,
}: {
  id: string
  sequence: number
  kind: "started" | "interacted" | "interrupted"
  agentKey: string
  agentLabel?: string
}) {
  return {
    id,
    type: "item/completed",
    turn_id: "turn-1",
    sequence_no: sequence,
    created_at: `2026-07-11T08:00:${String(sequence).padStart(2, "0")}.000Z`,
    payload: {
      schema_version: 2 as const,
      source: "codex_app_server" as const,
      method: "item/completed" as const,
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        item: {
          id,
          type: "subAgentActivity" as const,
          kind,
          agentKey,
          ...(agentLabel ? { agentLabel } : {}),
        },
      },
    },
  }
}

function nativeReconnectEvent({
  id,
  sequence,
}: {
  id: string
  sequence: number
}) {
  return {
    id,
    type: "error",
    turn_id: "turn-1",
    sequence_no: sequence,
    created_at: `2026-07-11T08:00:${String(sequence).padStart(2, "0")}.000Z`,
    payload: {
      schema_version: 2 as const,
      source: "codex_app_server" as const,
      method: "error" as const,
      params: {
        threadId: "thread-1",
        turnId: "native-turn-1",
        willRetry: true,
        error: {
          codexErrorInfo: {
            responseStreamDisconnected: { httpStatusCode: null },
          },
        },
      },
    },
  }
}

function nativeFinalAnswerStartedEvent() {
  return {
    id: "event-final-answer-started",
    type: "item/started",
    turn_id: "turn-1",
    sequence_no: 6,
    created_at: "2026-07-11T08:00:06.000Z",
    payload: {
      schema_version: 2 as const,
      source: "codex_app_server" as const,
      method: "item/started" as const,
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        item: {
          id: "agent-final",
          type: "agentMessage" as const,
          phase: "final_answer" as const,
          text: "",
        },
      },
    },
  }
}

function nativePlanEvent({
  id,
  sequence,
  steps,
}: {
  id: string
  sequence: number
  steps: Array<{
    step: string
    status: "pending" | "inProgress" | "completed"
  }>
}) {
  return {
    id,
    type: "turn/plan/updated",
    turn_id: "turn-1",
    sequence_no: sequence,
    created_at: `2026-07-11T08:00:${String(sequence).padStart(2, "0")}.000Z`,
    payload: {
      schema_version: 2 as const,
      source: "codex_app_server" as const,
      method: "turn/plan/updated" as const,
      params: {
        threadId: "thread-1",
        turnId: "native-turn-1",
        plan: steps,
      },
    },
  }
}
