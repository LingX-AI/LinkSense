import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  TurnActivityItem,
  type TurnActivitySource,
} from "@/features/conversations/turn-activity-item"
import type { NativeToolActivity } from "@/features/conversations/native-activity-view-model"
import i18n from "@/i18n"

const completedTools: TurnActivitySource = {
  kind: "native",
  grouped: true,
  activities: [
    {
      method: "item/completed",
      item: {
        id: "command",
        type: "commandExecution",
        status: "completed",
        commandActions: [{ type: "unknown", command: "pnpm test" }],
      },
    },
  ],
}
const runningTools: TurnActivitySource = {
  kind: "native",
  grouped: true,
  activities: [
    {
      method: "item/started",
      item: {
        id: "command",
        type: "commandExecution",
        status: "inProgress",
        commandActions: [{ type: "unknown", command: "pnpm test" }],
      },
    },
  ],
}

describe("TurnActivityItem", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN")
    vi.useFakeTimers()
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it.each([undefined, false, true] as const)(
    "keeps the disclosure arrow beside its tool title when showing active items is %s",
    (showActive) => {
      const { container } = render(
        <TurnActivityItem source={completedTools} showActive={showActive} />
      )
      const trigger = screen.getByRole("button")
      expect(trigger).toHaveClass("w-fit", "max-w-full")
      expect(trigger).not.toHaveClass("w-full", "pr-2")
      expect(trigger.querySelector('[data-slot="marker"]')).toHaveClass("w-fit")
      expect(
        trigger.querySelector('[data-slot="marker-content"]')
      ).not.toHaveClass("flex-1")
      expect(container.querySelector(".native-activity-chevron")).toHaveClass(
        "size-4",
        "shrink-0"
      )
    }
  )

  it.each([
    ["item/started", false, "正在压缩上下文"],
    ["item/completed", false, "上下文已压缩"],
    ["item/completed", true, "上下文已压缩"],
    ["item/started", true, "上下文压缩未完成"],
  ] as const)(
    "preserves compaction %s (stopped=%s) when a summary is available",
    (method, stopped, label) => {
      const { container, rerender } = render(
        <TurnActivityItem source={{ kind: "thinking" }} />
      )
      expect(screen.getByText("正在思考")).toBeVisible()
      rerender(
        <TurnActivityItem
          source={{
            kind: "native",
            grouped: false,
            activities: [
              { method, item: { id: "compact", type: "contextCompaction" } },
            ],
          }}

          reasoningSummary="分析下一步"
          stopped={stopped}
        />
      )
      expect(screen.getByText(label)).toBeVisible()
      expect(
        container.querySelector('[data-native-activity-icon="compact"]')
      ).toHaveClass(
        method === "item/completed"
          ? "lucide-context-compacted"
          : "lucide-context-compaction"
      )
      expect(screen.queryByText("正在思考")).not.toBeInTheDocument()
      expect(screen.queryByText("分析下一步")).not.toBeInTheDocument()
      act(() => vi.advanceTimersByTime(15_000))
      expect(screen.getByText(label)).toBeVisible()
    }
  )

  it("keeps the same indented command list as a single call finishes and a second arrives", () => {
    const { container, rerender } = render(
      <TurnActivityItem source={runningTools} showActive />
    )
    const label = screen.getByText("正在运行一个命令")
    const row = label.closest('[data-slot="marker"]')
    fireEvent.click(screen.getByRole("button"))
    const list = screen.getByRole("list", { name: "命令详情" })
    expect(list).toHaveClass("border-l", "border-border", "pl-4")
    expect(list.closest(".native-activity-details-inner")).toHaveClass("pl-[22px]")
    const firstRow = within(list).getByRole("listitem")
    expect(firstRow).toHaveTextContent("正在运行 pnpm test")
    expect(firstRow.querySelector("[data-native-activity-icon]")).toBeVisible()
    const details = within(list).getByText("pnpm test")
    expect(details).toBeVisible()
    rerender(<TurnActivityItem source={completedTools} stopped />)
    expect(screen.getByText("运行了一个命令")).toBe(label)
    expect(label.closest('[data-slot="marker"]')).toBe(row)
    expect(within(screen.getByRole("list")).getByText("pnpm test")).toBe(
      details
    )
    expect(firstRow).toHaveTextContent("已运行 pnpm test")
    expect(container.querySelectorAll(".shimmer")).toHaveLength(0)
    rerender(
      <TurnActivityItem
        source={{
          kind: "native",
          grouped: true,
          activities: [
            ...completedTools.activities,
            {
              method: "item/completed",
              item: {
                id: "build",
                type: "commandExecution",
                status: "completed",
                command: "pnpm build",
                commandActions: [],
              },
            },
          ],
        }}
      />
    )
    expect(screen.getByRole("list", { name: "命令详情" })).toBe(list)
    const rows = within(list).getAllByRole("listitem")
    expect(rows).toHaveLength(2)
    expect(rows[0]).toBe(firstRow)
    expect(rows[1]).toHaveTextContent("已运行 pnpm build")
  })

  it("keeps live feedback through overlapping commands and cancels a pending preview on stop", () => {
    const command = (id: string, done = false): NativeToolActivity => ({
      method: done ? "item/completed" : "item/started",
      item: {
        type: "commandExecution",
        status: done ? "completed" : "inProgress",
        id,
        command: `pnpm ${id}`,
        commandActions: [],
      },
    })
    const group = (...calls: NativeToolActivity[]): TurnActivitySource => ({
      ...completedTools,
      activities: [...completedTools.activities, ...calls],
    })
    const next = command("build")
    const other = command("lint")
    const { container, rerender } = render(
      <TurnActivityItem source={runningTools} showActive />
    )
    rerender(<TurnActivityItem source={completedTools} waitingAfterGroup />)
    const label = screen.getByText("运行了一个命令")
    const feedback = screen.getByText("正在思考").closest(".shimmer")
    rerender(<TurnActivityItem source={group(next)} showActive />)
    act(() => vi.advanceTimersByTime(1_000))
    expect(feedback).toHaveTextContent("pnpm build")
    rerender(<TurnActivityItem source={group(next, other)} showActive />)
    expect(feedback).toHaveTextContent("pnpm build")
    expect(feedback).toHaveTextContent("pnpm lint")
    const built = command("build", true)
    rerender(<TurnActivityItem source={group(built, other)} showActive />)
    expect(feedback).toHaveTextContent("pnpm lint")
    expect(feedback).not.toHaveTextContent("pnpm build")
    expect(screen.getByText("已运行 2 条命令")).toBe(label)

    const checked = command("lint", true)
    rerender(
      <TurnActivityItem source={group(built, checked)} waitingAfterGroup />
    )
    const last = group(built, checked, command("deploy"))
    rerender(<TurnActivityItem source={last} showActive />)
    act(() => vi.advanceTimersByTime(100))
    expect(feedback).toHaveTextContent("正在思考")
    rerender(<TurnActivityItem source={last} stopped />)
    act(() => vi.advanceTimersByTime(1_000))
    expect(container.querySelector(".shimmer")).toBeNull()
    expect(container.querySelector(".native-activity-preview")).toBeNull()
    expect(screen.queryByText("正在思考")).toBeNull()
  })

  it.each([undefined, "Comparing options"])(
    "keeps command details directly accessible alongside an independent thinking summary %s",
    (reasoningSummary) => {
      const { container, rerender } = render(
        <>
          <TurnActivityItem source={completedTools} />
          <TurnActivityItem
            source={{ kind: "thinking" }}
            reasoningSummary={reasoningSummary}
          />
        </>
      )
      const label = screen.getByText(reasoningSummary ?? "正在思考")
      const trigger = screen.getByRole("button", {
        name: "展开“运行了一个命令”的详情",
      })
      expect(trigger).not.toContainElement(label)
      expect(trigger).toHaveAttribute("aria-expanded", "false")
      expect(
        container.querySelector(
          ".turn-thinking-activity .native-activity-chevron"
        )
      ).toBeNull()
      fireEvent.click(trigger)
      const detail = within(screen.getByRole("list")).getByText("pnpm test")
      expect(detail).toBeVisible()
      rerender(
        <>
          <TurnActivityItem source={runningTools} showActive />
        </>
      )
      act(() => vi.advanceTimersByTime(1_000))
      expect(trigger).toHaveAttribute("aria-expanded", "true")
      expect(detail).toBeVisible()
      expect(label).not.toBeInTheDocument()
    }
  )

  it("has no empty disclosure before any tool has run", () => {
    render(<TurnActivityItem source={{ kind: "thinking" }} />)
    expect(screen.getByText("正在思考")).toBeVisible()
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("keeps image paths out of live summaries and indented unavailable previews", () => {
    const imageTools: TurnActivitySource = {
      kind: "native",
      grouped: false,
      activities: [
        {
          method: "item/completed",
          item: {
            id: "viewed-image",
            type: "imageView",
            path: "$WORKSPACE/attachments/image.png",
          },
        },
      ],
    }
    const { container, rerender } = render(
      <TurnActivityItem
        source={{
          ...imageTools,
          activities: [{ ...imageTools.activities[0]!, method: "item/started" }],
        }}
        showActive
      />
    )
    expect(container).not.toHaveTextContent("attachments/image.png")
    expect(container.querySelector(".native-activity-preview")).toBeNull()
    expect(screen.queryByText("图片暂不可用")).toBeNull()
    rerender(<TurnActivityItem source={imageTools} />)
    fireEvent.click(
      screen.getByRole("button", { name: "展开“已查看图像”的详情" })
    )
    expect(container).not.toHaveTextContent("attachments/image.png")
    const unavailable = screen.getByText("图片暂不可用")
    expect(unavailable).toBeVisible()
    expect(unavailable.closest(".native-activity-details-inner")).toHaveClass(
      "pl-[22px]"
    )

    rerender(<TurnActivityItem source={imageTools} stopped />)
    expect(container).not.toHaveTextContent("attachments/image.png")
    expect(screen.getByText("图片暂不可用")).toBe(unavailable)
    expect(
      container.querySelector('[data-slot="thinking-tool-list"]')
    ).toBeNull()
  })

  it("shows completed history immediately and prevents a delayed tool label from returning", () => {
    const { container, rerender } = render(
      <TurnActivityItem source={{ kind: "thinking" }} />
    )
    act(() => vi.advanceTimersByTime(100))
    rerender(<TurnActivityItem source={runningTools} showActive />)
    rerender(<TurnActivityItem source={completedTools} stopped />)
    expect(screen.getByText("运行了一个命令")).toBeVisible()
    expect(container.querySelector(".shimmer")).toBeNull()
    expect(container.querySelector('[aria-busy="true"]')).toBeNull()
    act(() => vi.advanceTimersByTime(2_000))
    expect(screen.queryByText("正在思考")).toBeNull()
    expect(screen.queryByText("正在运行一个命令")).toBeNull()
  })

  it("shows a command preview in the collapsed row and keeps full details expandable", () => {
    const { container } = render(
      <TurnActivityItem source={runningTools} showActive />
    )
    const trigger = screen.getByRole("button")
    expect(trigger).toHaveTextContent("正在运行一个命令 pnpm test")
    expect(trigger).toHaveAccessibleDescription("pnpm test")
    expect(
      container.querySelector(".native-activity-preview")
    ).toHaveTextContent("pnpm test")
    fireEvent.click(trigger)
    expect(screen.getByRole("list")).toHaveTextContent("pnpm test")
    expect(container.querySelector(".native-activity-summary")).toHaveClass(
      "truncate",
      "min-w-0"
    )
  })

  it("never lets a summary override an active or completed command", () => {
    const { container, rerender } = render(
      <TurnActivityItem
        source={runningTools}
        showActive
        reasoningSummary="Comparing options"
      />
    )
    const label = screen.getByText("正在运行一个命令")
    expect(
      container.querySelector(".native-activity-preview")
    ).toHaveTextContent("pnpm test")
    expect(screen.queryByText("Comparing options")).toBeNull()
    rerender(
      <TurnActivityItem
        source={completedTools}
        reasoningSummary="Reviewing results"
      />
    )
    expect(screen.getByText("运行了一个命令")).toBe(label)
    expect(container.querySelector(".native-activity-preview")).toBeNull()
    expect(screen.queryByText("Reviewing results")).toBeNull()
  })

  it("keeps legacy badges on the tool row alongside reasoning", () => {
    const source: TurnActivitySource = {
      kind: "legacy",
      id: "files",
      label: "已使用文件服务",
      running: false,
      capabilityName: "LinkSense File Service",
    }
    const { container } = render(
      <>
        <TurnActivityItem source={source} />
        <TurnActivityItem
          source={{ kind: "thinking" }}
          reasoningSummary="Reviewing results"
        />
      </>
    )
    expect(screen.getByText("Reviewing results")).toBeVisible()
    expect(
      container.querySelector(".turn-thinking-activity .trace-chip")
    ).toBeNull()
    expect(screen.getByText("LinkSense File Service")).toBeVisible()
  })

  it.each([
    ["zh-CN", "正在思考", "正在运行一个命令"],
    ["en-US", "Thinking", "Running a command"],
    ["de-DE", "正在思考", "正在运行一个命令"],
  ])(
    "renders %s labels and preserves the row through translated status changes",
    async (language, thinkingLabel, toolLabel) => {
      await i18n.changeLanguage(language)
      const { rerender } = render(
        <TurnActivityItem source={{ kind: "thinking" }} />
      )
      const label = screen.getByText(thinkingLabel)
      rerender(
        <TurnActivityItem
          source={{ kind: "thinking" }}

          reasoningSummary="Comparing options"
        />
      )
      expect(screen.getByText("Comparing options")).toBe(label)
      rerender(
        <TurnActivityItem
          source={{ kind: "thinking" }}

          reasoningSummary="  "
        />
      )
      expect(screen.getByText(thinkingLabel)).toBe(label)
      rerender(<TurnActivityItem source={runningTools} showActive />)
      act(() => vi.advanceTimersByTime(1_000))
      expect(screen.getByText(toolLabel)).toBe(label)
      expect(screen.getByRole("button")).toHaveAccessibleName(
        i18n.t("conversation.nativeActivityDetails.expand", {
          activity: toolLabel,
        })
      )
    }
  )
})
