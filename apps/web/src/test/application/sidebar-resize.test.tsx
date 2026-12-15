import { act, fireEvent, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { SidebarConversationActions } from "@/components/shell/sidebar-conversation-actions"
import { SIDEBAR_WIDTH_STORAGE_KEY } from "@/components/shell/sidebar-width"
import {
  conversations,
  installApiMock,
  json,
  renderApp,
  setupApplicationTests,
} from "./fixture"

vi.mock(
  "@/components/shell/sidebar-conversation-actions",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/shell/sidebar-conversation-actions")
      >()
    return {
      ...actual,
      SidebarConversationActions: vi.fn(actual.SidebarConversationActions),
    }
  }
)

describe("sidebar resize rendering", () => {
  setupApplicationTests()

  it("resizes a populated sidebar without rendering task actions again", async () => {
    // The virtualizer measures the client box of the scroll viewport.
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.classList.contains("sidebar-conversation-scroll") ? 600 : 0
      }
    )
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.classList.contains("sidebar-conversation-scroll") ? 240 : 0
      }
    )
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.closest("[data-sidebar-conversation-id]") ? 32 : 600
      }
    )
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(240)
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        return DOMRect.fromRect({ width: 240, height: this.offsetHeight })
      }
    )
    const tasks = Array.from({ length: 100 }, (_, index) => ({
      ...conversations[0],
      id: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      title: `Resize task ${index}`,
    }))
    installApiMock({
      conversationListResponse: () =>
        json({ success: true, data: { items: tasks, next_cursor: null } }),
    })
    const { container } = renderApp()
    const firstTask = await screen.findByText("Resize task 0")
    expect(screen.queryByText("Resize task 99")).not.toBeInTheDocument()
    expect(
      container.querySelectorAll(".sidebar-conversation-item").length
    ).toBeLessThan(40)
    fireEvent.pointerEnter(
      firstTask.closest(".sidebar-conversation-item") as HTMLElement
    )
    // Settle initial query notifications before measuring resize-only work.
    await act(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    )
    const handle = screen.getByRole("separator", { name: "调整侧边栏宽度" })
    const shell = container.querySelector(".app-shell")
    const renderCount = vi.mocked(SidebarConversationActions).mock.calls.length
    expect(renderCount).toBeGreaterThan(0)
    expect(renderCount).toBeLessThan(tasks.length)

    fireEvent.pointerDown(handle, { button: 0, clientX: 272, pointerId: 7 })
    for (const clientX of [270, 300, 320]) {
      fireEvent.pointerMove(handle, { clientX, pointerId: 7 })
    }
    await waitFor(() =>
      expect(shell).toHaveStyle({ "--app-sidebar-width": "320px" })
    )
    expect(shell).toHaveAttribute("data-sidebar-resizing", "true")
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBeNull()
    fireEvent.pointerUp(handle, { clientX: 320, pointerId: 7 })

    expect(shell).not.toHaveAttribute("data-sidebar-resizing")
    expect(handle).toHaveAttribute("aria-valuenow", "320")
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe("320")
    expect(SidebarConversationActions).toHaveBeenCalledTimes(renderCount)

    fireEvent.keyDown(handle, { key: "ArrowRight" })
    expect(shell).toHaveStyle({ "--app-sidebar-width": "328px" })
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe("328")
    expect(SidebarConversationActions).toHaveBeenCalledTimes(renderCount)
  })
})
