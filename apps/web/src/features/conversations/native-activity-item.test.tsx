import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { NativeCodexItem } from "@/api/contracts"
import { NativeActivityItem } from "@/features/conversations/native-activity-item"
import { buildNativeActivityViewModel } from "@/features/conversations/native-activity-view-model"
import i18n, { supportedLanguages } from "@/i18n"

describe("NativeActivityItem", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN")
  })

  afterEach(() => cleanup())

  it("adds a busy shimmer while a tool is running and removes it on completion", () => {
    const runningItem = {
      id: "running-command",
      type: "commandExecution" as const,
      status: "inProgress" as const,
      commandActions: [],
      command: "pnpm test",
    }
    const { container, rerender } = render(
      <NativeActivityItem method="item/started" item={runningItem} />
    )

    const runningLabel = screen.getByText("正在运行一个命令")
    const runningActivity = container.querySelector(".native-activity-item")
    expect(runningLabel.closest(".native-activity-summary")).toHaveClass(
      "shimmer"
    )
    expect(runningActivity).toHaveAttribute("data-running", "true")
    expect(runningActivity).toHaveAttribute("aria-busy", "true")
    expect(runningLabel.closest('[data-slot="marker-content"]')).not.toBeNull()
    expect(container.querySelector('[data-slot="marker-icon"]')).not.toBeNull()

    rerender(
      <NativeActivityItem
        method="item/completed"
        item={{ ...runningItem, status: "completed" }}
      />
    )

    const completedLabel = screen.getByText("运行了一个命令")
    const completedActivity = container.querySelector(".native-activity-item")
    expect(completedLabel.closest(".native-activity-summary")).not.toHaveClass(
      "shimmer"
    )
    expect(completedActivity).not.toHaveAttribute("data-running")
    expect(completedActivity).not.toHaveAttribute("aria-busy")
  })

  it("filters a running reasoning item from the activity timeline", () => {
    const { container } = render(
      <NativeActivityItem
        method="item/started"
        item={{
          id: "reasoning-running",
          type: "reasoning",
          summary: ["正在确认组件结构"],
        }}
      />
    )

    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByText("正在确认组件结构")).toBeNull()
    expect(screen.queryByText("思考内容")).toBeNull()
  })

  it("filters a completed reasoning summary from the activity timeline", () => {
    const { container } = render(
      <NativeActivityItem
        method="item/completed"
        item={{
          id: "reasoning-markdown",
          type: "reasoning",
          summary: [
            "## 幻灯片规划\n\n1. **标题页**：发展历程\n2. `时间线`：关键节点",
          ],
        }}
      />
    )

    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByRole("heading", { name: "幻灯片规划" })).toBeNull()
    expect(screen.queryByText("思考内容")).toBeNull()
  })

  it("renders an interrupted native item as static completed history", () => {
    const { container } = render(
      <NativeActivityItem
        method="item/started"
        stopped
        item={{
          id: "interrupted-command",
          type: "commandExecution",
          status: "inProgress",
          command: "pnpm test",
          commandActions: [],
        }}
      />
    )

    const activity = container.querySelector(".native-activity-item")
    expect(screen.getByText("运行了一个命令")).toBeVisible()
    expect(activity).not.toHaveAttribute("data-running")
    expect(activity).not.toHaveAttribute("aria-busy")
    expect(activity?.querySelector(".shimmer")).toBeNull()
  })

  it("groups sanitized commands in a collapsed accessible activity", async () => {
    const interaction = userEvent.setup()
    const { container } = render(
      <NativeActivityItem
        method="item/completed"
        item={{
          id: "command-1",
          type: "commandExecution",
          status: "completed",
          command: "pnpm ignored-top-level",
          commandActions: [
            { type: "unknown", command: "pnpm test" },
            { type: "search", command: "rg TODO apps/web" },
            { type: "unknown", command: "pnpm typecheck" },
            { type: "unknown", command: "pnpm test" },
          ],
          source: "agent",
          exitCode: 0,
          durationMs: 1250,
        }}
      />
    )

    const trigger = screen.getByRole("button", {
      name: "展开“已搜索文件 1 次 已运行 3 条命令”的详情",
    })
    const activityMain = trigger.querySelector(":scope > .activity-item-main")
    expect(trigger).toHaveAttribute("aria-expanded", "false")
    expect(activityMain).not.toBeNull()
    expect(activityMain).toHaveAttribute("data-slot", "marker")
    expect(
      activityMain?.querySelector(
        ".native-activity-chevron .lucide-chevron-right"
      )
    ).not.toBeNull()
    expect(
      container.querySelector('[data-native-activity-icon="file-search"]')
    ).toHaveClass("size-3.5")
    expect(container.querySelector(".lucide-circle-check")).toBeNull()
    expect(screen.queryByText("pnpm test", { selector: "code" })).toBeNull()
    expect(screen.getByText("已搜索文件 1 次 已运行 3 条命令")).toBeVisible()
    expect(screen.queryByText("pnpm ignored-top-level")).toBeNull()

    await interaction.click(trigger)

    expect(
      screen.getByRole("button", {
        name: "收起“已搜索文件 1 次 已运行 3 条命令”的详情",
      })
    ).toHaveAttribute("aria-expanded", "true")
    expect(screen.getAllByText("pnpm test", { selector: "code" })).toHaveLength(
      2
    )
    expect(
      screen.getByText("rg TODO apps/web", { selector: "code" })
    ).toBeVisible()
    expect(
      screen.getByText("pnpm typecheck", { selector: "code" })
    ).toBeVisible()
    const commandItems = screen.getAllByRole("listitem")
    expect(commandItems).toHaveLength(4)
    expect(screen.getByRole("list", { name: "命令详情" })).toHaveClass(
      "border-l",
      "pl-4"
    )
    for (const row of commandItems) {
      expect(row.querySelector("[data-native-activity-icon]")).toBeVisible()
      expect(row).toHaveTextContent("已运行")
    }
    expect(screen.queryByText("操作")).toBeNull()
    expect(screen.queryByText("来源")).toBeNull()
    expect(screen.queryByText("退出码")).toBeNull()
    expect(screen.queryByText("耗时")).toBeNull()
    expect(screen.queryByText("Agent")).toBeNull()
    expect(screen.queryByText("0", { selector: "code" })).toBeNull()
    expect(screen.queryByText("1.3 s")).toBeNull()
  })

  it("updates one command group as adjacent executions stream in", async () => {
    const interaction = userEvent.setup()
    const firstRunning = {
      id: "command-stream-1",
      type: "commandExecution" as const,
      status: "inProgress" as const,
      command: "pnpm test",
      commandActions: [{ type: "unknown" as const, command: "pnpm test" }],
    } satisfies NativeCodexItem
    const firstCompleted = {
      ...firstRunning,
      status: "completed" as const,
    } satisfies NativeCodexItem
    const secondRunning = {
      id: "command-stream-2",
      type: "commandExecution" as const,
      status: "inProgress" as const,
      command: "pnpm typecheck",
      commandActions: [{ type: "unknown" as const, command: "pnpm typecheck" }],
    } satisfies NativeCodexItem
    const secondCompleted = {
      ...secondRunning,
      status: "completed" as const,
    } satisfies NativeCodexItem
    const { container, rerender } = render(
      <NativeActivityItem
        method="item/started"
        item={firstRunning}
        commandActivities={[{ item: firstRunning, method: "item/started" }]}
      />
    )

    expect(screen.getByText("正在运行一个命令")).toBeVisible()
    expect(container.querySelector(".native-activity-item")).toHaveAttribute(
      "data-running",
      "true"
    )

    rerender(
      <NativeActivityItem
        method="item/completed"
        item={firstCompleted}
        commandActivities={[
          { item: firstCompleted, method: "item/completed" },
          { item: secondRunning, method: "item/started" },
        ]}
      />
    )

    expect(screen.getByText("运行了一个命令 正在运行一个命令")).toBeVisible()
    expect(container.querySelector(".native-activity-item")).toHaveAttribute(
      "data-running",
      "true"
    )

    rerender(
      <NativeActivityItem
        method="item/completed"
        item={firstCompleted}
        commandActivities={[
          { item: firstCompleted, method: "item/completed" },
          { item: secondCompleted, method: "item/completed" },
        ]}
      />
    )

    expect(screen.getByText("已运行 2 条命令")).toBeVisible()
    expect(
      container.querySelector(".native-activity-item")
    ).not.toHaveAttribute("data-running")

    await interaction.click(
      screen.getByRole("button", {
        name: "展开“已运行 2 条命令”的详情",
      })
    )

    const commandItems = screen.getAllByRole("listitem")
    expect(commandItems).toHaveLength(2)
    for (const row of commandItems) {
      expect(row.querySelector("[data-native-activity-icon]")).toBeVisible()
      expect(row).toHaveTextContent("已运行")
    }
    expect(within(commandItems[0]!).getByText("pnpm test")).toBeVisible()
    expect(within(commandItems[1]!).getByText("pnpm typecheck")).toBeVisible()
  })

  it("keeps the full command and its own native failure or denial in a compact group", async () => {
    const command = "printf 'first line'\nprintf 'last line'"
    const activities = (["completed", "failed", "declined"] as const).map(
      (status) => ({
        method: "item/completed" as const,
        item: {
          id: status,
          type: "commandExecution" as const,
          status,
          commandActions: [],
          command: status === "failed" ? command : "echo " + status,
        },
      })
    )
    render(
      <NativeActivityItem
        method="item/completed"
        item={activities[0]!.item}
        activityGroup={activities}
      />
    )
    await userEvent.click(screen.getByText("已运行 3 条命令"))
    const rows = screen.getAllByRole("listitem")
    expect(rows[0]).toHaveTextContent("已运行 echo completed")
    expect(rows[1]).toHaveTextContent(/失败.*first line.*last line/)
    expect(rows[2]).toHaveTextContent(/未获授权.*echo declined/)
    expect(within(rows[0]!).queryByRole("button")).toBeNull()
    const toggle = within(rows[1]!).getByRole("button", { expanded: false })
    toggle.focus()
    await userEvent.keyboard("{Enter}")
    expect(toggle).toHaveAttribute("aria-expanded", "true")
    expect(toggle.querySelector("code")?.textContent).toBe(command)
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute("aria-expanded", "false")
  })

  it("matches the Codex Desktop semantic summary for adjacent tool activity", async () => {
    const interaction = userEvent.setup()
    const skillAndExplorationCommand = {
      id: "semantic-command-1",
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
    const secondCommand = {
      id: "semantic-command-2",
      type: "commandExecution" as const,
      status: "completed" as const,
      commandActions: [
        {
          type: "unknown" as const,
          command: "pnpm --filter @linksense/web typecheck",
        },
      ],
    } satisfies NativeCodexItem
    const fileChange = {
      id: "semantic-file-change",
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
    const webSearch = {
      id: "semantic-web-search",
      type: "webSearch" as const,
      query: "Codex app-server schema",
      action: {
        type: "search" as const,
        query: "Codex app-server schema",
        queries: ["Codex app-server schema"],
      },
    } satisfies NativeCodexItem

    render(
      <NativeActivityItem
        method="item/completed"
        item={skillAndExplorationCommand}
        activityGroup={[
          { item: skillAndExplorationCommand, method: "item/completed" },
          { item: fileChange, method: "item/completed" },
          { item: secondCommand, method: "item/completed" },
          { item: webSearch, method: "item/completed" },
        ]}
      />
    )

    const semanticSummary =
      "已加载 2 个工具 已编辑 2 个文件 读取文件 已搜索文件 1 次 已列出文件 1 次 已运行 2 条命令 已搜索网页"
    const trigger = screen.getByRole("button", {
      name: `展开“${semanticSummary}”的详情`,
    })
    expect(screen.getByText(semanticSummary)).toBeVisible()

    await interaction.click(trigger)

    const fileDetails = screen.getByRole("list", { name: "文件变更详情" })
    expect(within(fileDetails).getAllByRole("listitem")).toHaveLength(2)
    expect(
      within(fileDetails).getAllByText("$WORKSPACE/apps/web/src/new-view.tsx", {
        selector: "code",
      })
    ).toHaveLength(1)
  })

  it("classifies node repl as a command and preserves dynamic tool names", () => {
    const nodeRepl = {
      id: "semantic-node-repl",
      type: "mcpToolCall" as const,
      server: "node_repl",
      tool: "js",
      status: "completed" as const,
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
      <NativeActivityItem
        method="item/completed"
        item={nodeRepl}
        activityGroup={[
          { item: nodeRepl, method: "item/completed" },
          { item: dynamicTool, method: "item/completed" },
          { item: dynamicTool, method: "item/completed" },
        ]}
      />
    )

    expect(
      screen.getByText("运行了一个命令 imagegen · render_image")
    ).toBeVisible()
    expect(screen.queryByText("调用了一个工具")).toBeNull()
    expect(screen.getAllByText(/imagegen · render_image/)).toHaveLength(1)
  })

  it("renders knowledge retrieval as a localized non-expandable activity", async () => {
    const running = {
      id: "knowledge-search-1",
      type: "mcpToolCall" as const,
      server: "linksense_core",
      tool: "search_knowledge_base",
      status: "inProgress" as const,
    }
    const { rerender } = render(
      <NativeActivityItem method="item/started" item={running} />
    )

    expect(screen.getByText("正在检索知识库")).toBeVisible()
    expect(screen.queryByText("linksense_core")).toBeNull()
    expect(screen.queryByText("search_knowledge_base")).toBeNull()
    expect(screen.queryByRole("button")).toBeNull()

    rerender(
      <NativeActivityItem
        method="item/completed"
        item={{ ...running, status: "completed" }}
      />
    )
    expect(screen.getByText("已完成知识库检索")).toBeVisible()

    rerender(
      <NativeActivityItem
        method="item/completed"
        item={{ ...running, status: "failed" }}
      />
    )
    expect(screen.getByText("知识库检索失败")).toBeVisible()

    const noAvailableBases = {
      ...running,
      status: "completed" as const,
      failureCode: "KNOWLEDGE_NO_AVAILABLE_BASES" as const,
    }
    rerender(
      <NativeActivityItem method="item/completed" item={noAvailableBases} />
    )
    expect(screen.getByText("本轮没有可用的知识库")).toBeVisible()
    expect(screen.queryByText("KNOWLEDGE_NO_AVAILABLE_BASES")).toBeNull()
    expect(screen.queryByRole("button")).toBeNull()

    await i18n.changeLanguage("en-US")
    rerender(
      <NativeActivityItem method="item/completed" item={noAvailableBases} />
    )
    expect(
      screen.getByText("No knowledge bases are available for this run")
    ).toBeVisible()
  })

  it.each(
    supportedLanguages.flatMap((language) =>
      ["browser_use", "local_browser"].map((tool) => [language, tool] as const)
    )
  )("identifies Browser Use execution in %s for %s", async (language, tool) => {
    await i18n.changeLanguage(language)
    const item = {
      id: "browser-use",
      type: "mcpToolCall" as const,
      server: "linksense_core",
      tool,
      status: "inProgress" as const,
    }
    const { rerender } = render(
      <NativeActivityItem method="item/started" item={item} />
    )
    expect(screen.getByText(i18n.t("browserUse.activityRunning"))).toBeVisible()
    expect(screen.queryByText(tool)).toBeNull()
    rerender(
      <NativeActivityItem
        method="item/completed"
        item={{ ...item, status: "completed" }}
      />
    )
    expect(
      screen.getByText(i18n.t("browserUse.activityFinished"))
    ).toBeVisible()
  })

  it.each(supportedLanguages)(
    "localizes automation activities and failure states in %s",
    async (language) => {
      await i18n.changeLanguage(language)
      const item = {
        id: "automation-activity",
        type: "mcpToolCall" as const,
        server: "linksense_core",
        tool: "create_automation",
        status: "inProgress" as const,
      }
      const { rerender } = render(
        <NativeActivityItem method="item/started" item={item} />
      )
      expect(
        screen.getByText(
          i18n.t("conversation.nativeActivities.automationRunning")
        )
      ).toBeVisible()
      rerender(
        <NativeActivityItem
          method="item/completed"
          item={{ ...item, status: "completed" }}
        />
      )
      expect(
        screen.getByText(
          i18n.t("conversation.nativeActivities.automationFinished")
        )
      ).toBeVisible()
      rerender(
        <NativeActivityItem
          method="item/completed"
          item={{ ...item, status: "failed" }}
        />
      )
      expect(
        screen.getByText(
          i18n.t("conversation.nativeActivities.automationFailed")
        )
      ).toBeVisible()
      expect(screen.queryByText("linksense_core")).not.toBeInTheDocument()
    }
  )

  it.each(supportedLanguages)(
    "keeps image generation outcomes on their localized activity record in %s",
    async (language) => {
      await i18n.changeLanguage(language)
      const item = {
        id: "image-outcome",
        type: "mcpToolCall" as const,
        server: "linksense_core",
        tool: "generate_image",
        status: "inProgress" as const,
      }
      const { rerender } = render(
        <NativeActivityItem method="item/started" item={item} />
      )
      expect(
        screen.getByText(
          i18n.t("conversation.nativeActivities.imageGenerationRunning")
        )
      ).toBeVisible()

      const failed = {
        ...item,
        status: "completed" as const,
        imageGenerationFailureCode:
          "IMAGE_GENERATION_PROVIDER_REJECTED" as const,
      }
      rerender(<NativeActivityItem method="item/completed" item={failed} />)
      expect(
        screen.getByText(i18n.t("conversation.imageGeneration.failed"))
      ).toBeVisible()
      expect(
        screen.queryByText("IMAGE_GENERATION_PROVIDER_REJECTED")
      ).toBeNull()
      expect(screen.queryByText("linksense_core")).toBeNull()
      expect(
        buildNativeActivityViewModel(failed, "item/completed").status
      ).toBe("completed")

      rerender(
        <NativeActivityItem
          method="item/completed"
          item={{ ...item, status: "failed" }}
        />
      )
      expect(
        screen.getByText(i18n.t("conversation.imageGeneration.failed"))
      ).toBeVisible()

      rerender(<NativeActivityItem method="item/started" item={item} stopped />)
      expect(
        screen.getByText(i18n.t("conversation.imageGeneration.stopped"))
      ).toBeVisible()
      expect(screen.queryByRole("status")).toBeNull()

      rerender(
        <NativeActivityItem
          method="item/completed"
          item={{
            ...item,
            status: "completed",
            generatedImageFileIds: ["30000000-0000-4000-8000-000000000011"],
          }}
        />
      )
      expect(
        screen.getByText(
          i18n.t("conversation.nativeActivities.imageGenerationCompleted")
        )
      ).toBeVisible()

      rerender(
        <NativeActivityItem
          method="item/completed"
          item={{ ...item, status: "completed" }}
        />
      )
      expect(
        screen.getByText(
          i18n.t("conversation.nativeActivities.imageGenerationFinished")
        )
      ).toBeVisible()
    }
  )

  it("deduplicates changed paths across adjacent file-change items", async () => {
    const interaction = userEvent.setup()
    const firstChange = {
      id: "semantic-file-dedupe-1",
      type: "fileChange" as const,
      status: "completed" as const,
      changes: [
        {
          path: "$WORKSPACE/apps/web/src/app.tsx",
          kind: { type: "update" as const },
        },
      ],
    } satisfies NativeCodexItem
    const secondChange = {
      id: "semantic-file-dedupe-2",
      type: "fileChange" as const,
      status: "completed" as const,
      changes: [
        {
          path: "$WORKSPACE/apps/web/src/app.tsx",
          kind: { type: "update" as const },
        },
      ],
    } satisfies NativeCodexItem

    render(
      <NativeActivityItem
        method="item/completed"
        item={firstChange}
        activityGroup={[
          { item: firstChange, method: "item/completed" },
          { item: secondChange, method: "item/completed" },
        ]}
      />
    )

    const trigger = screen.getByRole("button", {
      name: "展开“编辑了一个文件”的详情",
    })
    await interaction.click(trigger)

    const details = screen.getByRole("list", { name: "文件变更详情" })
    expect(within(details).getAllByRole("listitem")).toHaveLength(1)
  })

  it("shows MCP identity and safe metadata only after expansion", async () => {
    const interaction = userEvent.setup()
    const { container } = render(
      <NativeActivityItem
        method="item/completed"
        item={{
          id: "mcp-1",
          type: "mcpToolCall",
          status: "completed",
          server: "documents-server",
          tool: "create_document",
          pluginId: "documents-plugin",
          durationMs: 80,
        }}
      />
    )

    const trigger = screen.getByRole("button", {
      name: "展开“documents-server · create_document”的详情",
    })
    expect(trigger).toHaveAttribute("aria-expanded", "false")
    expect(
      container.querySelector('[data-native-activity-icon="document"]')
    ).toHaveClass("size-3.5")
    expect(container.querySelector(".lucide-circle-check")).toBeNull()
    expect(screen.queryByText("documents-plugin")).toBeNull()

    await interaction.click(trigger)

    const details = screen.getByText("documents-plugin").closest("dl")
    expect(details).not.toBeNull()
    expect(within(details as HTMLElement).getByText("服务")).toBeVisible()
    expect(
      within(details as HTMLElement).getByText("documents-server", {
        selector: "code",
      })
    ).toBeVisible()
    expect(
      within(details as HTMLElement).getByText("create_document", {
        selector: "code",
      })
    ).toBeVisible()
    expect(within(details as HTMLElement).getByText("80 ms")).toBeVisible()
  })

  it("expands file-change details while retaining the file type icon", async () => {
    const interaction = userEvent.setup()
    const { container } = render(
      <NativeActivityItem
        method="item/completed"
        item={{
          id: "file-change-1",
          type: "fileChange",
          status: "completed",
          changes: [
            {
              path: "$WORKSPACE/apps/web/src/app.tsx",
              kind: { type: "update" },
            },
            {
              path: "$WORKSPACE/apps/web/src/new-view.tsx",
              kind: { type: "add" },
            },
          ],
        }}
      />
    )

    const trigger = screen.getByRole("button", {
      name: "展开“已更新 2 个文件”的详情",
    })
    expect(container.querySelector(".lucide-file-pen-line")).toHaveClass(
      "size-3.5"
    )
    expect(container.querySelector(".lucide-circle-check")).toBeNull()

    await interaction.click(trigger)

    const details = screen.getByRole("list", { name: "文件变更详情" })
    expect(
      within(details).getByText("$WORKSPACE/apps/web/src/app.tsx", {
        selector: "code",
      })
    ).toBeVisible()
    expect(
      within(details).getByText("$WORKSPACE/apps/web/src/new-view.tsx", {
        selector: "code",
      })
    ).toBeVisible()
    expect(within(details).getByText("更新")).toBeVisible()
    expect(within(details).getByText("新增")).toBeVisible()
  })

  it("expands failed dynamic-tool details while retaining the tool type icon", async () => {
    const interaction = userEvent.setup()
    const { container } = render(
      <NativeActivityItem
        method="item/completed"
        item={{
          id: "dynamic-tool-1",
          type: "dynamicToolCall",
          status: "failed",
          namespace: "imagegen",
          tool: "render_image",
          success: false,
          durationMs: 220,
        }}
      />
    )

    const trigger = screen.getByRole("button", {
      name: "展开“imagegen · render_image”的详情",
    })
    expect(
      container.querySelector('[data-native-activity-icon="image-generation"]')
    ).toHaveClass("size-3.5")
    expect(container.querySelector(".lucide-circle-x")).toBeNull()

    await interaction.click(trigger)

    const details = screen.getByText("命名空间").closest("dl")
    expect(details).not.toBeNull()
    expect(
      within(details as HTMLElement).getByText("imagegen", {
        selector: "code",
      })
    ).toBeVisible()
    expect(
      within(details as HTMLElement).getByText("render_image", {
        selector: "code",
      })
    ).toBeVisible()
    expect(within(details as HTMLElement).getByText("失败")).toBeVisible()
    expect(within(details as HTMLElement).getByText("220 ms")).toBeVisible()
  })

  it("expands web-search queries and safe action metadata", async () => {
    const interaction = userEvent.setup()
    const { container } = render(
      <NativeActivityItem
        method="item/completed"
        item={{
          id: "web-search-1",
          type: "webSearch",
          query: "Codex app-server schema",
          action: {
            type: "findInPage",
            url: "https://developers.openai.com/codex/app-server",
            pattern: "event schema",
          },
        }}
      />
    )

    const trigger = screen.getByRole("button", {
      name: "展开“Codex app-server schema”的详情",
    })
    expect(
      container.querySelector('[data-native-activity-icon="web"]')
    ).toHaveClass("size-3.5")
    expect(container.querySelector(".lucide-circle-check")).toBeNull()

    await interaction.click(trigger)

    const queries = screen.getByRole("list", { name: "搜索查询详情" })
    expect(
      within(queries).getByText("Codex app-server schema", {
        selector: "code",
      })
    ).toBeVisible()
    const details = screen.getByText("动作").closest("dl")
    expect(details).not.toBeNull()
    expect(within(details as HTMLElement).getByText("页内查找")).toBeVisible()
    expect(
      within(details as HTMLElement).getByText(
        "https://developers.openai.com/codex/app-server",
        { selector: "code" }
      )
    ).toBeVisible()
    expect(
      within(details as HTMLElement).getByText("event schema", {
        selector: "code",
      })
    ).toBeVisible()
  })

  it("renders a registered artifact file change as a downloadable display name", async () => {
    const interaction = userEvent.setup()
    const fileId = "40000000-0000-4000-8000-000000000001"
    const onDownload = vi.fn()
    const file = {
      id: fileId,
      name: "report.pdf",
      mime_type: "application/pdf",
      size: 2_048,
      kind: "artifact" as const,
      download_available: true,
      turn_id: "turn-1",
    }
    const { container } = render(
      <NativeActivityItem
        method="item/completed"
        item={{
          id: "file-change-artifact",
          type: "fileChange",
          status: "completed",
          changes: [
            { path: "apps/web/src/app.tsx", kind: { type: "update" } },
            { path: "$WORKSPACE/exports/report.pdf", kind: { type: "add" } },
          ],
        }}
        artifactIdsByChange={{ 1: fileId }}
        artifactFilesById={new Map([[fileId, file]])}
        turnId="turn-1"
        onDownload={onDownload}
      />
    )

    await interaction.click(
      screen.getByRole("button", {
        name: i18n.t("conversation.nativeActivityDetails.expand", {
          activity: i18n.t(
            "conversation.nativeActivities.fileChangeCompleted",
            { count: 2 }
          ),
        }),
      })
    )

    expect(
      screen.getByText("apps/web/src/app.tsx", { selector: "code" })
    ).toBeVisible()
    await interaction.click(
      screen.getByRole("button", {
        name: i18n.t("conversation.downloadArtifact", { name: "report.pdf" }),
      })
    )
    expect(onDownload).toHaveBeenCalledWith(file)
    expect(container).not.toHaveTextContent("$WORKSPACE/exports/report.pdf")
  })

  it("does not turn a historical filename resembling an artifact reference into a download", () => {
    const fileId = "40000000-0000-4000-8000-000000000001"
    const path = `linksense-artifact:${fileId}`
    render(
      <NativeActivityItem
        open
        method="item/completed"
        item={{
          id: "legacy-file-change",
          type: "fileChange",
          status: "completed",
          changes: [{ path, kind: { type: "add" } }],
        }}
        artifactFilesById={new Map([[fileId, {
          id: fileId,
          name: "report.pdf",
          size: 2_048,
          kind: "artifact",
          turn_id: "turn-1",
          download_available: true,
        }]])}
        turnId="turn-1"
        onDownload={vi.fn()}
      />
    )

    expect(screen.getByText(path, { selector: "code" })).toBeVisible()
    expect(screen.queryByRole("button", {
      name: i18n.t("conversation.downloadArtifact", { name: "report.pdf" }),
    })).not.toBeInTheDocument()
  })

  it("keeps unresolved, other-turn, and non-downloadable artifacts as plain text", async () => {
    const interaction = userEvent.setup()
    const missingId = "40000000-0000-4000-8000-000000000002"
    const otherTurnId = "40000000-0000-4000-8000-000000000003"
    const draftId = "40000000-0000-4000-8000-000000000004"
    const onDownload = vi.fn()
    render(
      <NativeActivityItem
        method="item/completed"
        item={{
          id: "file-change-unresolved",
          type: "fileChange",
          status: "completed",
          changes: [
            { path: "missing.txt", kind: { type: "add" } },
            {
              path: "foreign.txt",
              kind: { type: "add" },
            },
            { path: "not-registered.txt", kind: { type: "add" } },
          ],
        }}
        artifactIdsByChange={{ 0: missingId, 1: otherTurnId, 2: draftId }}
        artifactFilesById={
          new Map([
            [
              otherTurnId,
              {
                id: otherTurnId,
                name: "other-turn.txt",
                size: 1,
                kind: "artifact",
                download_available: true,
                turn_id: "turn-2",
              },
            ],
            [
              draftId,
              {
                id: draftId,
                name: "draft.txt",
                size: 1,
                kind: "artifact",
                download_available: false,
                turn_id: "turn-1",
              },
            ],
          ])
        }
        turnId="turn-1"
        onDownload={onDownload}
      />
    )

    await interaction.click(
      screen.getByRole("button", {
        name: i18n.t("conversation.nativeActivityDetails.expand", {
          activity: i18n.t(
            "conversation.nativeActivities.fileChangeCompleted",
            { count: 3 }
          ),
        }),
      })
    )

    expect(screen.getByText("missing.txt", { selector: "code" })).toBeVisible()
    expect(screen.getByText("foreign.txt", { selector: "code" })).toBeVisible()
    expect(screen.getByText("not-registered.txt", { selector: "code" })).toBeVisible()
    expect(screen.queryByText("other-turn.txt")).toBeNull()
    expect(screen.queryAllByRole("button", { name: /下载/u })).toHaveLength(0)
    expect(onDownload).not.toHaveBeenCalled()
  })

  it.each(["artifact", "attachment", "image_preview"] as const)(
    "expands %s image-view details while retaining the image type icon",
    async (kind) => {
      const interaction = userEvent.setup()
      const fileId = "30000000-0000-4000-8000-000000000001"
      const onPreviewImage = vi.fn()
      const loadArtifactPreview = vi.fn(async () => ({
        url: "https://files.example/preview.png",
        expiresAt: "2999-01-01T00:00:00.000Z",
      }))
      const { container } = render(
        <NativeActivityItem
          method="item/completed"
          item={{
            id: "image-view-1",
            type: "imageView",
            path: "$WORKSPACE/artifacts/preview.png",
            fileId,
          }}
          artifactFilesById={
            new Map([
              [
                fileId,
                {
                  id: fileId,
                  name: "preview.png",
                  mime_type: "image/png",
                  size: 2_048,
                  kind,
                  download_available: kind === "artifact",
                },
              ],
            ])
          }
          loadArtifactPreview={loadArtifactPreview}
          onPreviewImage={onPreviewImage}
        />
      )

      const trigger = screen.getByRole("button", {
        name: "展开“已查看图像”的详情",
      })
      expect(container.querySelector(".lucide-image")).toHaveClass("size-3.5")
      expect(container.querySelector(".lucide-circle-check")).toBeNull()

      await interaction.click(trigger)

      expect(screen.queryByText("路径")).toBeNull()
      expect(container).not.toHaveTextContent("$WORKSPACE/artifacts/preview.png")
      expect(
        await screen.findByRole("img", { name: "preview.png" })
      ).toHaveAttribute("src", "https://files.example/preview.png")
      const previewButton = screen.getByRole("button", {
        name: "预览图片 preview.png",
      })
      expect(previewButton).toHaveClass(
        "native-activity-image-preview-trigger",
        "h-auto",
        "w-fit"
      )
      expect(screen.getByRole("img", { name: "preview.png" })).toHaveClass(
        "native-activity-image-preview-image",
        "h-[88px]",
        "w-auto",
        "max-w-full",
        "object-contain"
      )
      expect(loadArtifactPreview).toHaveBeenCalledOnce()

      await interaction.click(previewButton)

      expect(onPreviewImage).toHaveBeenCalledWith({
        id: fileId,
        name: "preview.png",
        src: "https://files.example/preview.png",
        alt: "preview.png",
        downloadable: kind === "artifact",
      })
      expect(screen.queryByRole("dialog", { name: "图片预览" })).toBeNull()
    }
  )

  it("shows grouped images on one horizontally scrollable row without paths or per-image icons", async () => {
    const files = [1, 2, 3].map((index) => ({
      id: "30000000-0000-4000-8000-00000000000" + index,
      name: "page-" + index + ".png",
      kind: "image_preview" as const,
      mime_type: "image/png",
      size: 2_048,
      download_available: false,
    }))
    const views = files.map((file) => ({
      method: "item/completed" as const,
      item: {
        type: "imageView" as const,
        id: file.name,
        path: "render_check/" + file.name,
        fileId: file.id,
      },
    }))
    const loadArtifactPreview = vi.fn(async (file: { name: string }) => ({
      url: "https://files.example/" + file.name,
      expiresAt: "2999-01-01T00:00:00.000Z",
    }))
    const onPreviewImage = vi.fn()
    render(
      <NativeActivityItem
        method="item/completed"
        item={views[0]!.item}
        activityGroup={views}
        artifactFilesById={new Map(files.map((file) => [file.id, file]))}
        loadArtifactPreview={loadArtifactPreview}
        onPreviewImage={onPreviewImage}
      />
    )
    expect(loadArtifactPreview).not.toHaveBeenCalled()
    await userEvent.click(screen.getByText("已查看 3 张图像"))
    const gallery = screen.getByRole("list")
    expect(gallery).toHaveClass("flex", "flex-nowrap", "overflow-x-auto")
    expect(gallery).not.toHaveClass("flex-wrap")
    const thumbnails = within(gallery).getAllByRole("listitem")
    expect(thumbnails).toHaveLength(files.length)
    for (const thumbnail of thumbnails) {
      expect(thumbnail).toHaveClass("shrink-0")
    }
    expect(gallery).not.toHaveTextContent(/路径|render_check/)
    expect(gallery.querySelector("[data-native-activity-icon]")).toBeNull()
    const images = await within(gallery).findAllByRole("img")
    expect(images.map((image) => image.getAttribute("alt"))).toEqual(
      files.map((file) => file.name)
    )
    for (const file of files) {
      await userEvent.click(
        await screen.findByRole("button", { name: "预览图片 " + file.name })
      )
      expect(onPreviewImage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          id: file.id,
          src: "https://files.example/" + file.name,
          downloadable: false,
        })
      )
    }
    expect(loadArtifactPreview).toHaveBeenCalledTimes(files.length)
  })

  it("renders failed image-view previews as a retryable status card", async () => {
    const interaction = userEvent.setup()
    const fileId = "30000000-0000-4000-8000-000000000002"
    const loadArtifactPreview = vi.fn(async () => {
      throw new Error("preview load failed")
    })

    render(
      <NativeActivityItem
        method="item/completed"
        item={{
          id: "image-view-error",
          type: "imageView",
          path: "$CODEX_HOME/.agents/skills/dashi-ppt/assets/skill/theme-style-grid.png",
          fileId,
        }}
        artifactFilesById={
          new Map([
            [
              fileId,
              {
                id: fileId,
                name: "theme-style-grid.png",
                mime_type: "image/png",
                size: 2_048,
                kind: "artifact",
                download_available: true,
              },
            ],
          ])
        }
        loadArtifactPreview={loadArtifactPreview}
      />
    )

    await interaction.click(
      screen.getByRole("button", {
        name: "展开“已查看图像”的详情",
      })
    )

    const errorCard = await screen.findByRole("img", {
      name: "无法预览图片 theme-style-grid.png",
    })
    expect(errorCard).toHaveClass(
      "assistant-inline-image-state",
      "assistant-inline-image-error"
    )
    expect(screen.getByRole("button", { name: "重试" })).toHaveClass(
      "assistant-inline-image-retry"
    )
    expect(loadArtifactPreview).toHaveBeenCalledOnce()
  })

  it.each(["item/started", "item/completed"] as const)(
    "shows an unavailable preview only after an image view finishes without a preview reference (%s)",
    async (method) => {
      const loadArtifactPreview = vi.fn()
      render(
        <NativeActivityItem
          method={method}
          item={{
            type: "imageView",
            id: "missing-preview",
            path: "$ABSOLUTE/crop.png",
          }}
          loadArtifactPreview={loadArtifactPreview}
          open
        />
      )
      expect(screen.queryByText(/crop\.png/)).toBeNull()
      expect(screen.queryByText("路径")).toBeNull()
      if (method === "item/completed") {
        expect(screen.getByRole("status")).toHaveTextContent("图片暂不可用")
      } else {
        expect(screen.queryByText("图片暂不可用")).toBeNull()
      }
      expect(loadArtifactPreview).not.toHaveBeenCalled()
    }
  )

  it("supports Enter and Space for expanding details", async () => {
    const interaction = userEvent.setup()
    render(
      <NativeActivityItem
        method="item/completed"
        item={{
          id: "keyboard-command",
          type: "commandExecution",
          status: "completed",
          commandActions: [],
          command: "pnpm test",
        }}
      />
    )

    const trigger = screen.getByRole("button", {
      name: "展开“运行了一个命令”的详情",
    })
    trigger.focus()

    await interaction.keyboard("{Enter}")
    expect(trigger).toHaveAttribute("aria-expanded", "true")
    expect(screen.getByText("pnpm test", { selector: "code" })).toBeVisible()

    await interaction.keyboard("{Enter}")
    expect(trigger).toHaveAttribute("aria-expanded", "false")

    await interaction.keyboard(" ")
    expect(trigger).toHaveAttribute("aria-expanded", "true")
    expect(screen.getByText("pnpm test", { selector: "code" })).toBeVisible()
  })

  it("updates its internal state while notifying an optional open observer", async () => {
    const interaction = userEvent.setup()
    const onOpenChange = vi.fn()
    render(
      <NativeActivityItem
        method="item/completed"
        onOpenChange={onOpenChange}
        item={{
          id: "observed-command",
          type: "commandExecution",
          status: "completed",
          commandActions: [],
          command: "pnpm test",
        }}
      />
    )

    const trigger = screen.getByRole("button", {
      name: "展开“运行了一个命令”的详情",
    })
    await interaction.click(trigger)

    expect(onOpenChange).toHaveBeenCalledWith(true)
    expect(trigger).toHaveAttribute("aria-expanded", "true")
    expect(screen.getByText("pnpm test", { selector: "code" })).toBeVisible()
  })

  it("keeps a historical command activity visible without inventing command text", () => {
    const { container } = render(
      <NativeActivityItem
        method="item/completed"
        item={{
          id: "historical-command",
          type: "commandExecution",
          status: "completed",
          commandActions: [{ type: "search" }],
          source: "agent",
          exitCode: 0,
          durationMs: 1250,
        }}
      />
    )

    expect(container.querySelector(".native-activity-item")).toBeVisible()
    expect(screen.getByText("已搜索文件 1 次")).toBeVisible()
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("shows a failed single command once in the expanded list without a header badge", async () => {
    const interaction = userEvent.setup()
    const { container } = render(
      <NativeActivityItem
        method="item/completed"
        item={{
          id: "failed-command",
          type: "commandExecution",
          status: "failed",
          commandActions: [],
          command: "pnpm test",
        }}
      />
    )

    expect(screen.getByText("运行了一个命令")).toBeVisible()
    expect(screen.queryByText("pnpm test")).toBeNull()
    expect(screen.queryByText("pnpm test", { selector: "code" })).toBeNull()
    expect(screen.queryByText("执行失败")).toBeNull()
    expect(container.querySelector(".native-activity-status")).toBeNull()
    expect(
      container.querySelector('[data-native-activity-icon="test"]')
    ).toHaveClass("size-3.5")
    expect(container.querySelector(".lucide-circle-x")).toBeNull()
    expect(container.querySelector(".lucide-circle-check")).toBeNull()

    await interaction.click(
      screen.getByRole("button", {
        name: "展开“运行了一个命令”的详情",
      })
    )
    const row = screen.getByRole("listitem")
    expect(row).toHaveTextContent("运行命令 · 失败 pnpm test")
    expect(row.querySelector("[data-native-activity-icon]")).toBeVisible()
    expect(screen.getByText("pnpm test", { selector: "code" })).toBeVisible()
  })

  it("shows a single execution failure only once when it includes multiple actions", async () => {
    render(
      <NativeActivityItem
        method="item/completed"
        item={{
          id: "compound-command",
          type: "commandExecution",
          status: "failed",
          commandActions: [
            { type: "unknown", command: "pnpm build" },
            { type: "unknown", command: "pnpm test" },
          ],
        }}
      />
    )
    await userEvent.click(screen.getByText("已运行 2 条命令"))
    const list = screen.getByRole("list", { name: "命令详情" })
    expect(within(list).getByText("运行命令 · 失败")).toBeVisible()
    expect(list).toHaveTextContent("pnpm build pnpm test")
  })

  it("expands the full text of one long command within the same command row", async () => {
    const command = "ls node_modules\nwhich uv pnpm"
    render(
      <NativeActivityItem
        method="item/completed"
        item={{
          id: "one-long-command",
          type: "commandExecution",
          status: "completed",
          commandActions: [],
          command,
        }}
      />
    )
    await userEvent.click(screen.getByText("运行了一个命令"))
    const row = screen.getByRole("listitem")
    const toggle = within(row).getByRole("button", { expanded: false })
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute("aria-expanded", "true")
    expect(row.querySelector("code")?.textContent).toBe(command)
  })

  it("renders the command summary and accessible controls in English", async () => {
    await i18n.changeLanguage("en-US")
    const interaction = userEvent.setup()
    render(
      <NativeActivityItem
        method="item/completed"
        item={{
          id: "command-en",
          type: "commandExecution",
          status: "completed",
          commandActions: [],
          command: "pnpm test",
        }}
      />
    )

    const trigger = screen.getByRole("button", {
      name: "Expand details for Ran a command",
    })
    expect(trigger).toHaveAttribute("aria-expanded", "false")

    await interaction.click(trigger)

    expect(
      screen.getByRole("button", {
        name: "Collapse details for Ran a command",
      })
    ).toHaveAttribute("aria-expanded", "true")
    expect(screen.getByText("pnpm test", { selector: "code" })).toBeVisible()
  })

  it("uses Codex reasoning summaries and plan text without exposing details", () => {
    const reasoning = buildNativeActivityViewModel(
      {
        id: "reasoning-1",
        type: "reasoning",
        summary: ["确认真实事件字段", "规划展示顺序"],
      },
      "item/completed"
    )
    const plan = buildNativeActivityViewModel(
      {
        id: "plan-1",
        type: "plan",
        text: "按 Codex 最终计划执行",
      },
      "item/completed"
    )

    expect(reasoning.expandable).toBe(false)
    expect(plan.expandable).toBe(false)
    expect(reasoning.summary).toBe("确认真实事件字段 · 规划展示顺序")
    expect(plan.summary).toBe("按 Codex 最终计划执行")
  })

  it("supplies localized semantic labels for native items without previews", () => {
    expect(
      buildNativeActivityViewModel(
        {
          id: "collab-1",
          type: "collabAgentToolCall",
          tool: "spawnAgent",
          status: "completed",
        },
        "item/completed"
      ).summaryKey
    ).toBe("conversation.nativeActivities.collabAgentCompleted")
    expect(
      buildNativeActivityViewModel(
        {
          id: "subagent-1",
          type: "subAgentActivity",
          kind: "interacted",
        },
        "item/completed"
      ).summaryKey
    ).toBe("conversation.nativeActivities.subAgentUpdated")
    expect(
      buildNativeActivityViewModel(
        {
          id: "subagent-completed-1",
          type: "subAgentActivity",
          kind: "completed",
        },
        "item/completed"
      ).summaryKey
    ).toBe("conversation.nativeActivities.subAgentCompleted")
    expect(
      buildNativeActivityViewModel(
        { id: "sleep-1", type: "sleep", durationMs: 2500 },
        "item/completed"
      ).summary
    ).toBe("2500 ms")
    expect(
      buildNativeActivityViewModel(
        {
          id: "image-generation-1",
          type: "imageGeneration",
          status: "completed",
          revisedPrompt: "A warm yellow circle",
          savedPath: "$WORKSPACE/artifacts/circle.png",
        },
        "item/completed"
      ).summaryKey
    ).toBe("conversation.nativeActivities.imageGenerationCompleted")
    expect(
      buildNativeActivityViewModel(
        {
          id: "review-1",
          type: "enteredReviewMode",
          review: "Review the current changes",
        },
        "item/completed"
      ).summaryKey
    ).toBe("conversation.nativeActivities.enteredReviewMode")
    expect(
      buildNativeActivityViewModel(
        { id: "reasoning-empty", type: "reasoning" },
        "item/completed"
      ).summary
    ).toBeNull()
    expect(
      buildNativeActivityViewModel(
        { id: "compact-1", type: "contextCompaction" },
        "item/completed"
      ).summaryKey
    ).toBe("conversation.nativeActivities.contextCompactionCompleted")
  })

  it("renders the context-compaction lifecycle labels", () => {
    const item = {
      id: "compact-exact-label",
      type: "contextCompaction" as const,
    }
    const { container, rerender } = render(
      <NativeActivityItem method="item/started" item={item} />
    )

    expect(screen.getByText("正在压缩上下文")).toBeVisible()
    expect(
      container.querySelector('[data-native-activity-icon="compact"]')
    ).toHaveClass("lucide-context-compaction")
    expect(
      container.querySelectorAll(
        '.lucide-context-compaction circle[fill="currentColor"]'
      )
    ).toHaveLength(2)
    expect(screen.queryByRole("button")).toBeNull()

    rerender(<NativeActivityItem method="item/completed" item={item} />)

    expect(screen.getByText("上下文已压缩")).toBeVisible()
    expect(
      container.querySelector('[data-native-activity-icon="compact"]')
    ).toHaveClass("lucide-context-compacted")
    expect(
      container.querySelectorAll(
        '.lucide-context-compacted circle[fill="currentColor"]'
      )
    ).toHaveLength(2)
    expect(container.querySelector(".lucide-context-compaction")).toBeNull()
    expect(screen.queryByText("正在压缩上下文")).toBeNull()
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("does not report a started context compaction as completed after the turn stops", async () => {
    const item = {
      id: "compact-stopped-before-completion",
      type: "contextCompaction" as const,
    }
    const { container, rerender } = render(
      <NativeActivityItem method="item/started" item={item} stopped />
    )

    expect(screen.getByText("上下文压缩未完成")).toBeVisible()
    expect(
      container.querySelector('[data-native-activity-icon="compact"]')
    ).toHaveClass("lucide-context-compaction")
    expect(container.querySelector(".lucide-context-compacted")).toBeNull()
    expect(screen.queryByText("正在压缩上下文")).toBeNull()
    expect(screen.queryByText("上下文已压缩")).toBeNull()

    await i18n.changeLanguage("en-US")
    rerender(<NativeActivityItem method="item/started" item={item} stopped />)

    expect(
      screen.getByText("Context compaction did not complete")
    ).toBeVisible()
  })
})
