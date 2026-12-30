import { formatRelativeDate } from "@/i18n/date"
import {
  readSidebarTaskSortModes,
  rememberSidebarTaskSortModes,
} from "@/features/conversations/sidebar-task-sort-preference"
import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import {
  setupApplicationTests,
  conversation,
  conversations,
  installApiMock,
  json,
  renderApp,
} from "./fixture"

describe("LinkSense application", () => {
  setupApplicationTests()
  it("keeps notifications beside search and hides the bell while the sidebar is collapsed", async () => {
    installApiMock()
    const interaction = userEvent.setup()
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })
    const header = await screen.findByRole("banner")
    expect(
      await within(sidebar).findByRole("button", { name: "自动化通知" })
    ).toBeVisible()
    expect(
      within(header).queryByRole("button", { name: "自动化通知" })
    ).not.toBeInTheDocument()

    await interaction.click(
      within(sidebar).getByRole("link", { name: "自动化" })
    )
    await screen.findByRole("heading", { name: "自动化" })
    expect(sidebar).toContainElement(
      await screen.findByRole("button", { name: "自动化通知" })
    )
    await interaction.click(
      within(sidebar).getByRole("button", { name: "折叠侧边栏" })
    )
    expect(
      screen.queryByRole("button", { name: "自动化通知" })
    ).not.toBeInTheDocument()
    expect(
      document.querySelector('[data-slot="shell-header-actions"]')
    ).not.toBeInTheDocument()
    await interaction.click(screen.getByRole("button", { name: "展开侧边栏" }))
    expect(sidebar).toContainElement(
      screen.getByRole("button", { name: "自动化通知" })
    )
  })

  it.each([false, true])(
    "keeps notifications in the sidebar when interactive chat is closed, compact: %s",
    async (compact) => {
      vi.stubGlobal(
        "matchMedia",
        vi.fn((query: string) => ({
          matches: compact && query === "(max-width: 767px)",
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }))
      )
      const application = {
        id: "50000000-0000-4000-8000-000000000001",
        name: "交互应用通知测试",
        kind: "interactive",
        package_id: "40000000-0000-4000-8000-000000000001",
      }
      const { fetchMock } = installApiMock({
        conversationOverride: { application },
      })
      const baseFetch = fetchMock.getMockImplementation()
      if (!baseFetch) throw new Error("Application API mock is missing")
      fetchMock.mockImplementation(async (input, init) => {
        const path = new URL(String(input), window.location.origin).pathname
        if (path === `/api/v1/applications/${application.id}`) {
          return json({
            success: true,
            data: {
              id: application.id,
              name: application.name,
              kind: application.kind,
              icon: { type: "preset", preset: "bot" },
              owner: {
                id: "10000000-0000-4000-8000-000000000001",
                name: "林晓",
              },
              description: null,
              instructions: null,
              model: null,
              reasoning_effort: null,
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
              created_at: conversation.updated_at,
              updated_at: conversation.updated_at,
            },
          })
        }
        if (
          path ===
          `/api/v1/applications/${application.id}/interactive-runtime-token`
        ) {
          return json({
            success: true,
            data: {
              runtime_url:
                "/api/v1/interactive-app-runtime/notifications/index.html",
              expires_at: "2099-09-18T00:00:00.000Z",
              manifest: {
                schema_version: 1,
                id: "notification-test",
                name: application.name,
                version: "1.0.0",
                sdk_version: 1,
              },
            },
          })
        }
        return baseFetch(input, init)
      })
      const interaction = userEvent.setup()
      renderApp(`/applications/${application.id}/run/c1`)
      await screen.findByTitle(application.name)
      if (!compact) {
        await interaction.click(
          screen.getByRole("button", { name: "隐藏聊天" })
        )
      }
      await screen.findByRole("button", { name: "显示对话" })
      if (compact) {
        expect(
          screen.queryByRole("button", { name: "自动化通知" })
        ).not.toBeInTheDocument()
        await interaction.click(
          screen.getByRole("button", { name: "打开导航" })
        )
      }
      const bell = await screen.findByRole("button", { name: "自动化通知" })
      expect(
        screen.getAllByRole("button", { name: "自动化通知" })
      ).toHaveLength(1)
      expect(bell.closest('[inert], [aria-hidden="true"]')).toBeNull()
      expect(
        bell.closest(compact ? ".mobile-navigation-sheet" : "aside")
      ).not.toBeNull()
      await interaction.click(bell)
      expect(await screen.findByText("暂无未读的自动化通知")).toBeVisible()
      if (compact) {
        await interaction.click(
          within(screen.getByRole("dialog", { name: "LinkSense" })).getByRole(
            "button",
            { name: "关闭" }
          )
        )
      }
      await interaction.click(
        await screen.findByRole("button", { name: "显示对话" })
      )
      if (compact) {
        expect(
          screen.queryByRole("button", { name: "自动化通知" })
        ).not.toBeInTheDocument()
        await interaction.click(
          screen.getByRole("button", { name: "打开导航" })
        )
      }
      const restoredBell = await screen.findByRole("button", {
        name: "自动化通知",
      })
      expect(
        screen.getAllByRole("button", { name: "自动化通知" })
      ).toHaveLength(1)
      expect(restoredBell.closest('[inert], [aria-hidden="true"]')).toBeNull()
    }
  )

  it("restores sidebar notifications after expanding navigation on routes without a page header", async () => {
    installApiMock()
    const interaction = userEvent.setup()
    renderApp("/missing-page")
    await screen.findByText("页面不存在")
    await interaction.click(screen.getByRole("button", { name: "折叠侧边栏" }))
    expect(
      screen.queryByRole("button", { name: "自动化通知" })
    ).not.toBeInTheDocument()
    await interaction.click(screen.getByRole("button", { name: "展开侧边栏" }))
    const bell = await screen.findByRole("button", { name: "自动化通知" })
    expect(screen.getAllByRole("button", { name: "自动化通知" })).toHaveLength(
      1
    )
    expect(
      screen.getByRole("complementary", { name: "LinkSense 导航" })
    ).toContainElement(bell)
    await interaction.click(bell)
    expect(await screen.findByText("暂无未读的自动化通知")).toBeVisible()
  })

  it.each(["ctrlKey", "metaKey"])(
    "focuses an already open search with %s+K without clearing the query",
    async (modifier) => {
      installApiMock()
      const interaction = userEvent.setup()
      renderApp()
      const sidebar = await screen.findByRole("complementary", {
        name: "LinkSense 导航",
      })
      await interaction.click(
        within(sidebar).getByRole("button", { name: "搜索" })
      )
      const dialog = await screen.findByRole("dialog", { name: "搜索" })
      const input = within(dialog).getByRole("combobox")
      fireEvent.change(input, { target: { value: "会议" } })
      expect(input).not.toHaveFocus()
      fireEvent.keyDown(window, { key: "k", [modifier]: true })
      await waitFor(() => expect(input).toHaveFocus())
      expect(input).toHaveValue("会议")
      expect(screen.getAllByRole("dialog", { name: "搜索" })).toHaveLength(1)
      dialog.focus()
      fireEvent.keyDown(window, { key: "k", [modifier]: true })
      expect(input).toHaveFocus()
      expect(input).toHaveValue("会议")
    }
  )

  it.each([
    ["development", "应用开发任务"],
    ["preview", "应用调试对话"],
  ] as const)(
    "shows the %s icon before the opened task title",
    async (role, label) => {
      installApiMock({
        conversationOverride: { application_development_role: role },
      })
      renderApp()
      const header = await screen.findByRole("banner")
      const icon = await within(header).findByRole("img", { name: label })
      const title = within(header).getByRole("heading", {
        name: conversation.title,
      })
      expect(
        icon.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
    }
  )

  it("shows development icons for builder and preview tasks in recent and pinned lists", async () => {
    const application = {
      id: "50000000-0000-4000-8000-000000000001",
      name: "Preview",
      kind: "interactive",
    }
    installApiMock({
      conversationListResponse: () =>
        json({
          success: true,
          data: {
            items: [
              {
                ...conversations[0],
                application_development_role: "development",
              },
              {
                ...conversations[1],
                application,
                application_development_role: "preview",
                pinned_at: "2026-09-17T00:00:00Z",
              },
              {
                ...conversations[2],
                application,
                application_development_role: null,
              },
            ],
            next_cursor: null,
          },
        }),
    })
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })
    for (const [index, label] of [
      [0, "应用开发任务"],
      [1, "应用调试对话"],
    ] as const) {
      const icon = await within(sidebar).findByRole("img", { name: label })
      const link = icon.closest("a")!
      expect(link).toHaveTextContent(conversations[index]!.title)
      expect(
        link.querySelector(".sidebar-conversation-application-icon")
      ).toBeNull()
      expect(
        icon.compareDocumentPosition(
          within(link).getByText(conversations[index]!.title)
        ) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
    }
    const normal = within(sidebar).getByRole("link", {
      name: conversations[2]!.title,
    })
    expect(normal.querySelector(".conversation-development-icon")).toBeNull()
    expect(
      normal.querySelector(".sidebar-conversation-application-icon")
    ).not.toBeNull()
  })

  it.each([
    {
      label: "preset",
      icon: { type: "preset", preset: "graduation-cap" },
    },
    {
      label: "custom",
      icon: {
        type: "custom",
        url: "https://example.com/application-icon.png",
        fallback_preset: "graduation-cap",
      },
    },
    { label: "default", icon: undefined },
  ] as const)(
    "keeps $label application task icons at 20px across kinds and groups without shifting titles",
    async ({ icon }) => {
      const application = {
        id: "50000000-0000-4000-8000-000000000001",
        name: "Interactive application",
        kind: "interactive",
        icon,
      }
      installApiMock({
        conversationListResponse: () =>
          json({
            success: true,
            data: {
              items: [
                { ...conversations[0], application },
                {
                  ...conversations[1],
                  application,
                  pinned_at: "2026-09-17T00:00:00Z",
                },
                {
                  ...conversations[2],
                  application: { ...application, kind: "standard" },
                },
              ],
              next_cursor: null,
            },
          }),
      })
      renderApp()
      const sidebar = await screen.findByRole("complementary", {
        name: "LinkSense 导航",
      })
      for (const conversation of conversations) {
        const link = await within(sidebar).findByRole("link", {
          name: conversation.title,
        })
        const iconElement = link.querySelector(
          ".sidebar-conversation-application-icon"
        )
        expect(iconElement).toHaveClass("size-5", "shrink-0")
        expect(iconElement).not.toHaveClass("[&_svg]:size-4")
        expect(iconElement).not.toHaveClass("[&_svg]:size-5")
        expect(iconElement?.parentElement).toHaveClass(
          "size-5",
          "shrink-0",
          "items-center",
          "justify-center"
        )
      }
    }
  )

  it.each([
    ["APPLICATION_NOT_FOUND", "应用不存在或你无权访问。"],
    ["APPLICATION_DISABLED", "应用已停用，暂时不能开始新任务。"],
    [
      "APPLICATION_DEPENDENCY_UNAVAILABLE",
      "应用依赖的模型、插件/Skill 或知识库当前不可用。",
    ],
  ] as const)(
    "marks only unavailable application tasks and shows their reason (%s)",
    async (reason, message) => {
      installApiMock({
        conversationListResponse: () =>
          json({
            success: true,
            data: {
              items: conversations.map((item, index) => ({
                ...item,
                application:
                  index === 2
                    ? null
                    : {
                        id: "50000000-0000-4000-8000-000000000001",
                        name: "应用",
                        available: index === 1,
                        unavailable_reason: index === 1 ? null : reason,
                      },
              })),
              next_cursor: null,
            },
          }),
      })
      renderApp()
      const sidebar = await screen.findByRole("complementary", {
        name: "LinkSense 导航",
      })
      const warning = await within(sidebar).findByRole("status", {
        name: "应用不可用，暂时无法发送消息",
      })
      expect(warning.closest("a")).toHaveTextContent(conversations[0]!.title)
      await userEvent.setup().hover(warning)
      const tooltip = await screen.findByRole("tooltip")
      expect(tooltip).toHaveTextContent(message)
      expect(tooltip).toHaveClass(
        "rounded-md",
        "border",
        "border-[var(--app-border)]",
        "bg-[var(--app-popover)]",
        "text-[var(--app-text)]",
        "font-normal"
      )
      expect(tooltip.children).toHaveLength(0)
      expect(
        within(sidebar).getAllByRole("status", {
          name: "应用不可用，暂时无法发送消息",
        })
      ).toHaveLength(1)
    }
  )

  it.each([
    ["standard", "menu"],
    ["standard", "double-click"],
    ["standard", "F2"],
    ["interactive", "menu"],
    ["interactive", "double-click"],
    ["interactive", "F2"],
  ] as const)(
    "renames a %s application task through %s and updates both titles",
    async (kind, entry) => {
      const applicationName = "AISG学校政策问答助手"
      const packageId = "40000000-0000-4000-8000-000000000001"
      const application = {
        id: "50000000-0000-4000-8000-000000000001",
        name: applicationName,
        kind,
        package_id: kind === "interactive" ? packageId : null,
        icon: { type: "preset" as const, preset: "graduation-cap" as const },
      }
      let task = {
        ...conversation,
        title: applicationName,
        title_source: "manual",
        application,
      }
      const { requests } = installApiMock({
        conversationListResponse: () =>
          json({
            success: true,
            data: {
              items: [task, conversations[1], conversations[2]],
              next_cursor: null,
            },
          }),
        conversationGetResponse: async () =>
          json({ success: true, data: task }),
        conversationPatchResponse: (_id, body) => {
          if (typeof body.title === "string")
            task = { ...task, title: body.title }
          return json({ success: true, data: task })
        },
      })
      const baseFetch = globalThis.fetch
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const path = new URL(String(input), window.location.origin).pathname
          if (path === `/api/v1/applications/${application.id}`)
            return json({
              success: true,
              data: {
                id: application.id,
                name: applicationName,
                kind,
                icon: application.icon,
                owner: {
                  id: "10000000-0000-4000-8000-000000000001",
                  name: "测试用户",
                },
                description: null,
                instructions: null,
                model: null,
                reasoning_effort: null,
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
                created_at: conversation.updated_at,
                updated_at: conversation.updated_at,
              },
            })
          if (
            path ===
            `/api/v1/applications/${application.id}/interactive-runtime-token`
          )
            return json({
              success: true,
              data: {
                runtime_url:
                  "/api/v1/interactive-app-runtime/test-ticket/index.html",
                expires_at: "2099-09-18T00:00:00.000Z",
                manifest: {
                  schema_version: 1,
                  id: "rename-test",
                  name: applicationName,
                  version: "1.0.0",
                  sdk_version: 1,
                },
              },
            })
          return baseFetch(input, init)
        }
      )
      const interaction = userEvent.setup()
      renderApp()
      const sidebar = await screen.findByRole("complementary", {
        name: "LinkSense 导航",
      })
      const sidebarTitle = await within(sidebar).findByText(applicationName)
      const applicationLink = sidebarTitle.closest("a")!
      expect(applicationLink).toHaveAttribute("aria-keyshortcuts", "F2")
      const banner = await screen.findByRole("banner")
      if (entry === "menu") {
        await interaction.click(
          within(banner).getByRole("button", { name: "操作" })
        )
        await interaction.click(
          await screen.findByRole("menuitem", { name: "重命名" })
        )
      } else if (entry === "double-click") {
        await interaction.dblClick(sidebarTitle)
      } else {
        fireEvent.keyDown(applicationLink, { key: "F2" })
      }
      const dialog = await screen.findByRole("dialog", { name: "重命名" })
      const input = within(dialog).getByRole("textbox", { name: "任务" })
      expect(input).toHaveValue(applicationName)
      await interaction.clear(input)
      await interaction.type(input, "本周政策咨询")
      await interaction.click(
        within(dialog).getByRole("button", { name: "保存" })
      )
      await waitFor(() =>
        expect(requests).toContainEqual(
          expect.objectContaining({
            path: "/api/v1/conversations/c1",
            method: "PATCH",
            body: { title: "本周政策咨询" },
          })
        )
      )
      expect(await within(sidebar).findByText("本周政策咨询")).toBeVisible()
      expect(
        await within(banner).findByRole("heading", { name: "本周政策咨询" })
      ).toBeVisible()
      expect(
        within(banner).getByRole("button", {
          name: `此任务由应用“${applicationName}”管理`,
        })
      ).toBeVisible()
      expect(
        screen.queryByRole("dialog", { name: "重命名" })
      ).not.toBeInTheDocument()
      expect(
        requests
          .filter((request) => request.method === "PATCH")
          .every((request) => request.path.startsWith("/api/v1/conversations/"))
      ).toBe(true)
    }
  )

  it("shows the styled task preview on hover and a running indicator in compact task rows", async () => {
    const interaction = userEvent.setup()
    const longTitle =
      "请创建 artifacts/mcp-e2e-verification 中的完整任务并验证导入结果"
    const updatedAt = "2026-07-13T08:00:00.000Z"
    installApiMock({
      conversationListResponse: () =>
        json({
          success: true,
          data: {
            items: [
              {
                ...conversations[0],
                title: longTitle,
                updated_at: updatedAt,
                execution_status: "running",
              },
              {
                ...conversations[1],
                execution_status: "completed",
              },
            ],
            next_cursor: null,
          },
        }),
    })
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })
    const title = await within(sidebar).findByText(longTitle)
    const item = title.closest(".sidebar-conversation-item")
    const link = title.closest("a")

    expect(item).not.toBeNull()
    expect(link).not.toBeNull()
    expect(within(sidebar).getByRole("link", { name: longTitle })).toBe(link)
    expect(link).toHaveClass("sidebar-conversation-link")
    expect(link).toHaveClass("h-(--app-sidebar-row-height)")
    expect(link).not.toHaveClass("min-h-9", "py-2")
    expect(link).toHaveAttribute("aria-busy", "true")
    expect(title).toHaveClass("sidebar-conversation-title-fade", "font-normal")
    expect(title).not.toHaveClass("truncate")
    expect(title).not.toHaveClass("font-semibold")
    expect(title).not.toHaveAttribute("title")
    expect(link).not.toHaveAttribute("title")
    expect(item!.querySelector("time")).toBeNull()

    const runningStatus = within(item as HTMLElement).getByRole("status", {
      name: "执行中",
    })
    expect(runningStatus).toHaveClass(
      "sidebar-conversation-running",
      "group-hover:opacity-0",
      "group-has-[:focus-visible]:opacity-0"
    )
    expect(runningStatus).not.toHaveClass("transition-opacity")
    expect(runningStatus.querySelector("svg")).toHaveClass(
      "size-3.5",
      "animate-spin",
      "[animation-duration:1.5s]",
      "motion-reduce:animate-none"
    )

    const completedTitle = await within(sidebar).findByText(
      conversations[1]!.title
    )
    const completedItem = completedTitle.closest(".sidebar-conversation-item")
    expect(completedItem).not.toBeNull()
    expect(
      within(completedItem as HTMLElement).queryByRole("status")
    ).not.toBeInTheDocument()

    fireEvent.pointerEnter(item as HTMLElement)
    const pinButton = within(item as HTMLElement).getByRole("button", {
      name: /^(置顶|取消置顶)任务/u,
    })
    const archiveButton = within(item as HTMLElement).getByRole("button", {
      name: /^归档任务/u,
    })
    expect(
      within(item as HTMLElement).queryByRole("button", {
        name: /^删除任务/u,
      })
    ).not.toBeInTheDocument()
    for (const button of [pinButton, archiveButton]) {
      expect(button).toHaveClass(
        "size-7",
        "transition-none",
        "hover:bg-transparent",
        "hover:text-[var(--app-text)]",
        "dark:hover:bg-transparent"
      )
      expect(button).not.toHaveClass("hover:bg-[var(--app-sidebar-active)]")
    }
    const pinIcon = pinButton.querySelector("svg")
    const archiveIcon = archiveButton.querySelector("svg")
    expect(pinIcon).toHaveClass("size-4")
    expect(archiveIcon).toHaveClass("size-3.5", "-translate-y-px")
    expect(pinIcon).toHaveAttribute("aria-hidden", "true")
    expect(archiveIcon).toHaveAttribute("aria-hidden", "true")
    const actions = archiveButton.parentElement
    expect(actions).toContainElement(pinButton)
    expect(actions).toContainElement(archiveButton)
    expect(actions).toHaveClass(
      "opacity-0",
      "pointer-events-none",
      "group-hover:opacity-100",
      "group-hover:pointer-events-auto",
      "group-has-[:focus-visible]:opacity-100",
      "group-has-[:focus-visible]:pointer-events-auto"
    )
    expect(actions).not.toHaveClass("transition-opacity")

    expect(screen.queryByRole("dialog", { name: longTitle })).toBeNull()
    await interaction.hover(link as HTMLElement)
    const preview = await screen.findByRole("dialog", { name: longTitle })
    expect(preview).toHaveClass("sidebar-conversation-preview", "rounded-xl")
    expect(within(preview).getByText(longTitle)).toBeVisible()
    expect(preview.querySelector("time")).toHaveAttribute("datetime", updatedAt)
    expect(preview.querySelector("time")).toHaveTextContent(
      formatRelativeDate(updatedAt, "zh-CN")
    )
    await interaction.unhover(link as HTMLElement)
    await waitFor(() => expect(preview).not.toBeInTheDocument())
  })

  it("keeps task navigation and focus working after hovering the task preview", async () => {
    const interaction = userEvent.setup()
    installApiMock()
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })
    const title = await within(sidebar).findByText(conversations[1]!.title)
    const link = title.closest("a")
    expect(link).not.toBeNull()

    await interaction.hover(link as HTMLElement)
    expect(
      await screen.findByRole("dialog", { name: conversations[1]!.title })
    ).toBeVisible()

    await interaction.click(link as HTMLElement)
    expect(link).toHaveFocus()
    await interaction.unhover(link as HTMLElement)
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: conversations[1]!.title })
      ).toBeNull()
    })
    expect(link).toHaveAttribute("aria-current", "page")
    expect(link).toHaveFocus()
  })

  it("keeps task focus styling stable while another task is hovered", async () => {
    installApiMock()
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })
    const focusedTitle = await within(sidebar).findByText(
      conversations[0]!.title
    )
    const hoveredTitle = await within(sidebar).findByText(
      conversations[1]!.title
    )
    const focusedItem = focusedTitle.closest(".sidebar-conversation-item")
    const hoveredItem = hoveredTitle.closest(".sidebar-conversation-item")
    const focusedLink = focusedTitle.closest("a")

    expect(focusedItem).not.toBeNull()
    expect(hoveredItem).not.toBeNull()
    expect(focusedLink).not.toBeNull()

    fireEvent.focus(focusedLink as HTMLElement)
    const focusedArchiveButton = within(focusedItem as HTMLElement).getByRole(
      "button",
      { name: /^归档任务/u }
    )
    const focusedActions = focusedArchiveButton.parentElement
    const runningStatus = within(focusedItem as HTMLElement).getByRole(
      "status",
      { name: "执行中" }
    )

    focusedLink!.focus()
    expect(document.activeElement).toBe(focusedLink)
    expect(focusedActions).toHaveClass(
      "group-has-[:focus-visible]:pointer-events-auto",
      "group-has-[:focus-visible]:opacity-100"
    )
    expect(runningStatus).toHaveClass("group-has-[:focus-visible]:opacity-0")

    fireEvent.mouseEnter(hoveredItem as HTMLElement)

    expect(document.activeElement).toBe(focusedLink)
    expect(focusedActions).toHaveClass(
      "group-has-[:focus-visible]:pointer-events-auto",
      "group-has-[:focus-visible]:opacity-100"
    )
    expect(runningStatus).toHaveClass("group-has-[:focus-visible]:opacity-0")

    fireEvent.mouseLeave(hoveredItem as HTMLElement)

    expect(focusedActions).toHaveClass(
      "group-has-[:focus-visible]:pointer-events-auto",
      "group-has-[:focus-visible]:opacity-100"
    )
    expect(runningStatus).toHaveClass("group-has-[:focus-visible]:opacity-0")
  })

  it("renames a recent task from its double-click dialog", async () => {
    const { requests } = installApiMock()
    const interaction = userEvent.setup()
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })
    const title = await within(sidebar).findByText(conversations[0]!.title)

    await interaction.dblClick(title)
    const dialog = await screen.findByRole("dialog", { name: "重命名" })
    const titleInput = within(dialog).getByRole("textbox", { name: "任务" })
    expect(titleInput).toHaveValue(conversations[0]!.title)
    expect(titleInput).toHaveClass("font-medium")
    expect(titleInput).toHaveClass("focus-visible:bg-field-focus")
    expect(titleInput).not.toHaveClass(
      "focus-visible:border-input-focus-border"
    )

    await interaction.clear(titleInput)
    await interaction.type(titleInput, "活动安全复盘")
    await interaction.click(
      within(dialog).getByRole("button", { name: "保存" })
    )

    await waitFor(() => {
      expect(
        requests.some(
          (request) =>
            request.path === "/api/v1/conversations/c1" &&
            request.method === "PATCH" &&
            JSON.stringify(request.body) ===
              JSON.stringify({ title: "活动安全复盘" })
        )
      ).toBe(true)
    })
    expect(await within(sidebar).findByText("活动安全复盘")).toBeVisible()
    expect(
      screen.queryByRole("dialog", { name: "重命名" })
    ).not.toBeInTheDocument()
  })

  it("uses the latest task title when opening the page rename dialog", async () => {
    const latestTitle = "最新的自动任务名称"
    const conversationId = "20000000-0000-4000-8000-000000000001"
    const eventId = "20000000-0000-4000-8000-000000000002"
    const sseEventId = "c1:2"
    let releaseTitleEvent!: () => void
    const eventStreamStart = new Promise<void>((resolve) => {
      releaseTitleEvent = resolve
    })
    const { requests } = installApiMock({
      conversationGetResponse: (callIndex) =>
        Promise.resolve(
          json({
            success: true,
            data: {
              ...conversation,
              title: callIndex === 1 ? conversations[0]!.title : latestTitle,
            },
          })
        ),
      eventStreamStart,
      eventStreamBody: `id: ${sseEventId}\nevent: conversation.title.updated\ndata: ${JSON.stringify(
        {
          id: eventId,
          conversation_id: conversationId,
          turn_id: null,
          sequence_no: 2,
          event_type: "conversation.title.updated",
          visibility: "user_visible",
          payload: {
            schema_version: 1,
            title: latestTitle,
          },
          sse_event_id: sseEventId,
          created_at: "2026-07-17T08:00:02.000Z",
        }
      )}\n\n`,
    })
    const interaction = userEvent.setup()
    renderApp()

    expect(
      await screen.findByRole("heading", { name: conversations[0]!.title })
    ).toBeVisible()
    const initialWorkspace = document.querySelector(".conversation-workspace")
    const initialScroller = document.querySelector(".conversation-scroll")
    const initialComposer = screen.getByRole("form", { name: "任务输入框" })
    const initialUserMessage = screen.getByRole("article", {
      name: "用户消息",
    })

    releaseTitleEvent()
    expect(
      await screen.findByRole(
        "heading",
        { name: latestTitle },
        { timeout: 10_000 }
      )
    ).toBeVisible()
    await waitFor(() =>
      expect(
        requests.filter(
          (request) =>
            request.path === "/api/v1/conversations/c1" &&
            request.method === "GET"
        )
      ).toHaveLength(2)
    )
    expect(document.querySelector(".conversation-workspace")).toBe(
      initialWorkspace
    )
    expect(document.querySelector(".conversation-scroll")).toBe(initialScroller)
    expect(screen.getByRole("form", { name: "任务输入框" })).toBe(
      initialComposer
    )
    expect(screen.getByRole("article", { name: "用户消息" })).toBe(
      initialUserMessage
    )

    const topBar = screen.getByRole("banner")
    await interaction.click(
      within(topBar).getByRole("button", { name: "操作" })
    )
    await interaction.click(
      await screen.findByRole("menuitem", { name: "重命名" })
    )

    const dialog = await screen.findByRole("dialog", { name: "重命名" })
    expect(within(dialog).getByRole("textbox", { name: "任务" })).toHaveValue(
      latestTitle
    )
  })

  it("archives recent tasks without exposing permanent deletion in row actions", async () => {
    const { requests } = installApiMock()
    const interaction = userEvent.setup()
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })

    const archiveTitle = await within(sidebar).findByText(
      conversations[1]!.title
    )
    const archiveItem = archiveTitle.closest(".sidebar-conversation-item")
    expect(archiveItem).not.toBeNull()
    await interaction.hover(archiveItem as HTMLElement)
    await interaction.click(
      within(archiveItem as HTMLElement).getByRole("button", {
        name: /^归档任务/u,
      })
    )

    await waitFor(() => {
      expect(
        requests.some(
          (request) =>
            request.path === "/api/v1/conversations/c2" &&
            request.method === "PATCH" &&
            JSON.stringify(request.body) ===
              JSON.stringify({ archive_status: "archived" })
        )
      ).toBe(true)
      expect(
        within(sidebar).queryByText(conversations[1]!.title)
      ).not.toBeInTheDocument()
    })

    const remainingTitle = within(sidebar).getByText(conversations[2]!.title)
    const remainingItem = remainingTitle.closest(".sidebar-conversation-item")
    expect(remainingItem).not.toBeNull()
    await interaction.hover(remainingItem as HTMLElement)
    expect(
      within(remainingItem as HTMLElement).getByRole("button", {
        name: /^(置顶|取消置顶)任务/u,
      })
    ).toBeInTheDocument()
    expect(
      within(remainingItem as HTMLElement).getByRole("button", {
        name: /^归档任务/u,
      })
    ).toBeInTheDocument()
    expect(
      within(remainingItem as HTMLElement).queryByRole("button", {
        name: /^删除任务/u,
      })
    ).not.toBeInTheDocument()
    expect(
      requests.some(
        (request) =>
          request.path === "/api/v1/conversations/c3" &&
          request.method === "DELETE"
      )
    ).toBe(false)
  })

  it("moves a pinned task into the pinned list and restores it when unpinned", async () => {
    const { requests } = installApiMock()
    const interaction = userEvent.setup()
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })
    const taskTitle = conversations[1]!.title

    expect(
      within(sidebar).queryByRole("heading", { name: "置顶" })
    ).not.toBeInTheDocument()
    const taskItem = (await within(sidebar).findByText(taskTitle)).closest(
      ".sidebar-conversation-item"
    )
    expect(taskItem).not.toBeNull()
    await interaction.hover(taskItem as HTMLElement)
    const pinButton = within(taskItem as HTMLElement).getByRole("button", {
      name: `置顶任务“${taskTitle}”`,
    })
    expect(pinButton.querySelector("svg")).toHaveAttribute(
      "aria-hidden",
      "true"
    )
    await interaction.click(pinButton)

    await waitFor(() => {
      expect(
        requests.some(
          (request) =>
            request.path === "/api/v1/conversations/c2" &&
            request.method === "PATCH" &&
            JSON.stringify(request.body) === JSON.stringify({ pinned: true })
        )
      ).toBe(true)
      const pinnedHeading = within(sidebar).getByRole("heading", {
        name: "置顶",
      })
      expect(
        within(pinnedHeading.closest("section") as HTMLElement).getByText(
          taskTitle
        )
      ).toBeVisible()
    })

    const pinnedItem = within(sidebar)
      .getByText(taskTitle)
      .closest(".sidebar-conversation-item")
    expect(pinnedItem).not.toBeNull()
    await interaction.hover(pinnedItem as HTMLElement)
    const unpinButton = within(pinnedItem as HTMLElement).getByRole("button", {
      name: `取消置顶任务“${taskTitle}”`,
    })
    expect(unpinButton.querySelector("svg")).toHaveAttribute(
      "data-icon",
      "sidebar-pin-off"
    )
    expect(unpinButton.querySelector("svg")).toHaveClass("size-3.5")
    await interaction.click(unpinButton)

    await waitFor(() => {
      expect(
        requests.some(
          (request) =>
            request.path === "/api/v1/conversations/c2" &&
            request.method === "PATCH" &&
            JSON.stringify(request.body) === JSON.stringify({ pinned: false })
        )
      ).toBe(true)
      expect(
        within(sidebar).queryByRole("heading", { name: "置顶" })
      ).not.toBeInTheDocument()
      const taskHeading = within(sidebar).getByRole("heading", { name: "最近" })
      expect(
        within(taskHeading.closest("section") as HTMLElement).getByText(
          taskTitle
        )
      ).toBeVisible()
    })
  })

  it("renders the persisted task order without a visible drag handle", async () => {
    rememberSidebarTaskSortModes("user-1", {
      pinned: "manual",
      projects: "updated_at",
      recent: "manual",
    })
    const orderedTasks = [
      { ...conversations[0]!, sort_order: 2 },
      { ...conversations[1]!, sort_order: 0 },
      { ...conversations[2]!, sort_order: 1 },
    ]
    installApiMock({
      conversationListResponse: () =>
        json({
          success: true,
          data: { items: orderedTasks, next_cursor: null },
        }),
    })
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })
    const firstTitle = await within(sidebar).findByText(conversations[1]!.title)
    const secondTitle = within(sidebar).getByText(conversations[2]!.title)
    const thirdTitle = within(sidebar).getByText(conversations[0]!.title)
    const firstTask = firstTitle.closest(
      ".sidebar-conversation-item"
    ) as HTMLElement
    const secondTask = secondTitle.closest(
      ".sidebar-conversation-item"
    ) as HTMLElement
    const thirdTask = thirdTitle.closest(
      ".sidebar-conversation-item"
    ) as HTMLElement

    expect(
      firstTask.compareDocumentPosition(secondTask) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      secondTask.compareDocumentPosition(thirdTask) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    const keyboardActivator = within(firstTask).getByRole("button", {
      name: `使用键盘调整任务“${conversations[1]!.title}”，当前第 1 位`,
    })
    expect(keyboardActivator).toBeEnabled()
    expect(keyboardActivator).toHaveClass("sr-only")
    expect(keyboardActivator.querySelector("svg")).toBeNull()
    expect(firstTask).toHaveClass("cursor-grab")

    fireEvent.pointerEnter(firstTask)
    const pinButton = within(firstTask).getByRole("button", {
      name: /^(置顶|取消置顶)任务/u,
    })
    fireEvent.pointerDown(pinButton, {
      button: 0,
      clientX: 10,
      clientY: 10,
      isPrimary: true,
    })
    fireEvent.pointerMove(document, { clientX: 10, clientY: 20 })
    expect(firstTask).not.toHaveAttribute("data-dragging")
    fireEvent.pointerUp(document)
  })

  it("persists a task-order choice from the sidebar menu", async () => {
    const interaction = userEvent.setup()
    installApiMock()
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })

    await interaction.click(
      within(sidebar).getByRole("button", { name: "设置最近任务排序方式" })
    )
    const menu = await screen.findByRole("menu")
    expect(
      within(menu).getByRole("menuitemradio", { name: "最近更新" })
    ).toHaveAttribute("aria-checked", "true")
    await interaction.click(
      within(menu).getByRole("menuitemradio", { name: "手动排序" })
    )

    expect(readSidebarTaskSortModes("user-1").recent).toBe("manual")
  })

  it("shows an automation binding dialog instead of an inline error when unpinning", async () => {
    const task = {
      ...conversations[1]!,
      pinned_at: "2026-07-30T08:00:00.000Z",
    }
    const { requests } = installApiMock({
      conversationListResponse: () =>
        json({
          success: true,
          data: { items: [task], next_cursor: null },
        }),
      conversationPatchResponse: (_conversationId, body) => {
        if (body.pinned === false) {
          return json(
            {
              success: false,
              error_code: "AUTOMATION_TASK_IN_USE",
            },
            409
          )
        }
        throw new Error("Unexpected conversation patch")
      },
    })
    const interaction = userEvent.setup()
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })
    const taskItem = (await within(sidebar).findByText(task.title)).closest(
      ".sidebar-conversation-item"
    )
    expect(taskItem).not.toBeNull()
    await interaction.hover(taskItem as HTMLElement)

    await interaction.click(
      within(taskItem as HTMLElement).getByRole("button", {
        name: `取消置顶任务“${task.title}”`,
      })
    )
    const dialog = await screen.findByRole("dialog", {
      name: "无法取消置顶",
    })
    expect(
      within(dialog).getByText("该任务仍关联自动化，请先删除或重新绑定自动化。")
    ).toBeVisible()
    expect(
      within(sidebar).queryByText(
        "该任务仍关联自动化，请先删除或重新绑定自动化。"
      )
    ).not.toBeInTheDocument()
    expect(
      requests.some(
        (request) =>
          request.path === `/api/v1/conversations/${task.id}` &&
          request.method === "PATCH" &&
          JSON.stringify(request.body) === JSON.stringify({ pinned: false })
      )
    ).toBe(true)

    await interaction.click(
      within(dialog).getByRole("button", { name: "知道了" })
    )
    expect(
      screen.queryByRole("dialog", { name: "无法取消置顶" })
    ).not.toBeInTheDocument()
    expect(within(sidebar).getByRole("heading", { name: "置顶" })).toBeVisible()
  })

  it("removes the task menu and loads every active conversation into the recent list", async () => {
    const lastConversation = {
      ...conversations[0],
      id: "c4",
      title: "第二页任务",
    }
    const { requests } = installApiMock({
      conversationListResponse: (query) =>
        query.get("cursor") === "next-page"
          ? json({
              success: true,
              data: { items: [lastConversation], next_cursor: null },
            })
          : json({
              success: true,
              data: { items: conversations, next_cursor: "next-page" },
            }),
    })
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })

    expect(
      within(sidebar).queryByRole("link", { name: "任务" })
    ).not.toBeInTheDocument()
    expect(
      await within(sidebar).findByText(lastConversation.title)
    ).toBeVisible()

    await waitFor(() => {
      const listRequests = requests.filter(
        (request) => request.path === "/api/v1/conversations"
      )
      expect(listRequests).toHaveLength(2)
      expect(new URLSearchParams(listRequests[0]!.query).get("limit")).toBe(
        "100"
      )
      expect(new URLSearchParams(listRequests[0]!.query).get("archived")).toBe(
        "false"
      )
      expect(new URLSearchParams(listRequests[1]!.query).get("cursor")).toBe(
        "next-page"
      )
    })
  })

  it("returns to a new task when the brand logo is clicked", async () => {
    installApiMock()
    const interaction = userEvent.setup()
    renderApp("/automations")
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })

    await interaction.click(
      within(sidebar).getByRole("img", { name: "LinkSense" })
    )

    expect(
      await screen.findByRole("form", { name: "任务输入框" })
    ).toBeVisible()
  })

  it("keeps compact notification, search and collapse controls beside the logo", async () => {
    installApiMock()
    const interaction = userEvent.setup()
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })

    const brand = within(sidebar).getByRole("img", { name: "LinkSense" })
    const searchButton = within(sidebar).getByRole("button", {
      name: "搜索",
    })
    const collapseButton = within(sidebar).getByRole("button", {
      name: "折叠侧边栏",
    })
    const header = await screen.findByRole("banner")
    const notificationButton = await within(sidebar).findByRole("button", {
      name: "自动化通知",
    })
    const helpButton = within(sidebar).getByRole("button", { name: "使用帮助" })

    expect(notificationButton).toHaveAttribute("title", "自动化通知")
    expect(collapseButton).toHaveAttribute("title", "折叠侧边栏")
    expect(helpButton).toHaveAttribute("title", "使用帮助")
    expect(brand).toHaveClass("sidebar-brand-logo")
    expect(brand).toHaveAttribute(
      "src",
      expect.stringContaining("linksense-lockup-light.png")
    )
    const brandBar = brand.closest(".sidebar-brand-bar")
    expect(brand.closest("a")).toHaveAttribute("href", "/conversations/new")
    expect(brandBar).not.toHaveClass(
      "text-[length:var(--app-font-18)]"
    )
    expect(brandBar).not.toHaveClass(
      "text-[length:var(--app-font-15)]"
    )
    expect(brandBar).toContainElement(searchButton)
    expect(brandBar).toContainElement(collapseButton)
    expect(brandBar).toContainElement(notificationButton)
    expect(header).not.toContainElement(notificationButton)
    expect(notificationButton.closest(".sidebar-account-bar")).toBeNull()
    const headerActions = notificationButton.closest(".sidebar-header-actions")
    expect(headerActions).toHaveClass(
      "[&_button]:size-7",
      "[&_svg[data-design-icon]]:size-4"
    )
    expect(
      notificationButton.compareDocumentPosition(searchButton) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      searchButton.compareDocumentPosition(collapseButton) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      notificationButton.closest('[data-slot="shell-sidebar-actions"]')
    ).toHaveClass(
      "[&_button:hover]:bg-(--app-sidebar-hover)",
      "[&_button:active]:bg-(--app-sidebar-hover)"
    )
    expect(searchButton).toHaveClass("size-7", "bg-transparent")
    for (const button of [searchButton, helpButton]) {
      expect(button).toHaveClass(
        "hover:bg-(--app-sidebar-hover)",
        "active:bg-(--app-sidebar-hover)"
      )
    }
    expect(helpButton).toHaveClass("aria-expanded:bg-(--app-sidebar-hover)")
    expect(searchButton).toHaveAccessibleName("搜索")
    expect(
      searchButton.querySelector("[data-design-icon=search]")
    ).toHaveAttribute("aria-hidden", "true")
    expect(
      collapseButton.querySelector("[data-design-icon=sidebar]")
    ).toHaveClass("size-5")
    expect(collapseButton).toHaveClass("sidebar-collapse-control")
    expect(
      notificationButton.querySelector("[data-design-icon=notification]")
    ).toHaveClass("size-5")
    expect(helpButton.querySelector("[data-design-icon=help]")).toHaveClass(
      "size-4"
    )
    for (const button of [notificationButton, collapseButton, helpButton]) {
      expect(button.querySelector("[data-design-icon]")).toHaveAttribute(
        "aria-hidden",
        "true"
      )
    }
    expect(
      notificationButton.querySelector("[data-automation-unread-indicator]")
    ).not.toBeInTheDocument()

    await interaction.hover(searchButton)
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()
    await interaction.unhover(searchButton)
    await interaction.hover(collapseButton)
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()

    await interaction.click(searchButton)
    expect(await screen.findByRole("dialog", { name: "搜索" })).toBeVisible()
  })

  it.each(["mobile", "desktop"] as const)(
    "restricts the %s task list to vertical scrolling with long titles",
    async (layout) => {
      const longTitle = "移动端侧边栏长任务标题".repeat(20)
      installApiMock({
        conversationListResponse: () =>
          json({
            success: true,
            data: {
              items: [{ ...conversations[0], title: longTitle }],
              next_cursor: null,
            },
          }),
      })
      renderApp()
      if (layout === "mobile") {
        await userEvent
          .setup()
          .click(await screen.findByRole("button", { name: "打开导航" }))
      }
      const sidebar = await screen.findByRole(
        layout === "mobile" ? "dialog" : "complementary",
        { name: layout === "mobile" ? "LinkSense" : "LinkSense 导航" }
      )
      const title = await within(sidebar).findByText(longTitle)
      const scroller = title.closest(".sidebar-conversation-scroll")

      // JSDOM has no layout engine; assert the scroll and shrink constraints.
      expect(scroller).toHaveClass(
        "overflow-x-hidden!",
        "overflow-y-auto!",
        "min-w-0"
      )
      expect(scroller?.parentElement).toHaveClass("min-w-0", "overflow-hidden")
      expect(title).toHaveClass("min-w-0", "sidebar-conversation-title-fade")
      expect(
        within(sidebar).getByRole("link", { name: longTitle })
      ).toHaveAttribute("href", `/conversations/${conversations[0]!.id}`)
    }
  )

  it("shows running tasks and their actions together in the mobile task list", async () => {
    const media = window.matchMedia("(hover: none)")
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media,
      matches: query === "(hover: none)",
      media: query,
    }))
    installApiMock()
    const interaction = userEvent.setup()
    renderApp()
    await interaction.click(
      await screen.findByRole("button", { name: "打开导航" })
    )
    const sidebar = await screen.findByRole("dialog", { name: "LinkSense" })
    const link = await within(sidebar).findByRole("link", {
      name: conversations[0]!.title,
    })
    const item = link.closest(".sidebar-conversation-item")
    if (!(item instanceof HTMLElement)) throw new Error("Missing task row")

    expect(link).toHaveAttribute("aria-busy", "true")
    expect(item).toHaveAttribute("data-running", "true")
    const status = within(item).getByRole("status", { name: "执行中" })
    expect(status).toBeVisible()
    expect(status.querySelector("svg")).toHaveClass(
      "animate-spin",
      "[animation-duration:1.5s]"
    )
    expect(
      within(item).getByRole("button", { name: /^归档任务/u })
    ).toBeEnabled()
    expect(
      within(item).getByRole("button", {
        name: /^(置顶|取消置顶)任务/u,
      })
    ).toBeEnabled()
    expect(status).toBeInTheDocument()
    const completedLink = within(sidebar).getByRole("link", {
      name: conversations[1]!.title,
    })
    expect(completedLink).not.toHaveAttribute("aria-busy")
  })

  it("aligns the mobile navigation close control with the sidebar controls", async () => {
    installApiMock()
    const interaction = userEvent.setup()
    renderApp()

    await interaction.click(
      await screen.findByRole("button", { name: "打开导航" })
    )

    const sheet = await waitFor(() => {
      const content = document.querySelector('[data-slot="sheet-content"]')
      expect(content).toHaveClass("mobile-navigation-sheet")
      return content
    })
    if (!(sheet instanceof HTMLElement)) {
      throw new Error("Expected the mobile navigation sheet to render")
    }
    const closeButton = within(sheet).getByRole("button", { name: "关闭" })
    const searchButton = within(sheet).getByRole("button", { name: "搜索" })
    expect(closeButton).toHaveClass("mobile-navigation-close")
    expect(closeButton).not.toHaveClass("bg-secondary")
    expect(
      within(sheet).getByRole("button", { name: /自动化通知/ })
    ).toBeVisible()
    expect(
      document.querySelectorAll('[data-design-icon="notification"]')
    ).toHaveLength(1)
    expect(searchButton).toHaveAccessibleName("搜索")
    await interaction.click(closeButton)
    expect(screen.getByRole("button", { name: "自动化通知" })).toBeVisible()
  })

  it("shows feedback without navigating when the notification bell has no unread item", async () => {
    const { requests } = installApiMock()
    const interaction = userEvent.setup()
    renderApp()
    await screen.findByRole(
      "complementary",
      { name: "LinkSense 导航" },
      { timeout: 3_000 }
    )
    const notificationButton = await screen.findByRole("button", {
      name: "自动化通知",
    })

    await interaction.click(notificationButton)

    await waitFor(() =>
      expect(screen.getByText("暂无未读的自动化通知")).toBeVisible()
    )
    expect(
      screen.queryByRole("heading", { name: "自动化" })
    ).not.toBeInTheDocument()
    expect(
      requests.some(
        (request) =>
          request.path === "/api/v1/automations" && request.method === "GET"
      )
    ).toBe(false)
    expect(
      requests.some(
        (request) =>
          request.path ===
            "/api/v1/automations/completion-notifications/read" &&
          request.method === "POST"
      )
    ).toBe(false)
  })

  it.each(["desktop", "mobile"])(
    "opens the first unread notification's task from %s and clears the bell indicator",
    async (layout) => {
      const completedAt = "2026-07-31T01:02:03.000Z"
      const targetConversation = {
        ...conversations[1],
        id: "30000000-0000-4000-8000-000000000001",
        title: "自动化通知对应任务",
        has_unread_completion: true,
        has_automation: true,
      }
      const { requests } = installApiMock({
        conversationListResponse: () =>
          Promise.resolve(
            json({
              success: true,
              data: {
                items: [conversations[0], targetConversation],
                next_cursor: null,
              },
            })
          ),
        conversationDetailResponse: async (conversationId) =>
          json({
            success: true,
            data: {
              ...conversation,
              ...targetConversation,
              id: conversationId,
              messages: [
                {
                  id: `${conversationId}-message-1`,
                  role: "assistant",
                  content: "自动化通知对应任务已加载。",
                },
              ],
              turns: [],
              running_turn: null,
            },
          }),
        conversationPatchResponse: async (_conversationId, body) => {
          if (body.completion_read)
            targetConversation.has_unread_completion = false
          return json({
            success: true,
            data: {
              ...targetConversation,
              has_unread_completion: body.completion_read
                ? false
                : targetConversation.has_unread_completion,
            },
          })
        },
        automationCompletionNotification: {
          latest_unread: {
            conversation_id: targetConversation.id,
            completed_at: completedAt,
          },
        },
      })
      const interaction = userEvent.setup()
      renderApp()
      await screen.findByRole("complementary", {
        name: "LinkSense 导航",
      })
      if (layout === "mobile") {
        await interaction.click(
          screen.getByRole("button", { name: "打开导航" })
        )
        expect(
          await screen.findByRole("dialog", { name: "LinkSense" })
        ).toContainElement(
          screen.getByRole("button", { name: "自动化通知，有已完成的未读任务" })
        )
      }
      const notificationButton = await screen.findByRole("button", {
        name: "自动化通知，有已完成的未读任务",
      })
      const indicator = notificationButton.querySelector(
        "[data-automation-unread-indicator]"
      )

      expect(indicator).toBeInTheDocument()
      expect(indicator).toHaveClass("rounded-full", "bg-warning")

      await interaction.click(notificationButton)

      expect(
        await screen.findByText("自动化通知对应任务已加载。")
      ).toBeVisible()
      expect(
        screen.queryByRole("dialog", { name: "LinkSense" })
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole("heading", { name: "自动化" })
      ).not.toBeInTheDocument()
      await waitFor(() => {
        expect(
          requests.some(
            (request) =>
              request.path ===
                "/api/v1/automations/completion-notifications/read" &&
              request.method === "POST"
          )
        ).toBe(false)
        expect(
          requests.some(
            (request) =>
              request.path ===
                `/api/v1/conversations/${targetConversation.id}` &&
              request.method === "PATCH" &&
              JSON.stringify(request.body) ===
                JSON.stringify({ completion_read: true })
          )
        ).toBe(true)
        expect(
          screen
            .getByRole("button", { name: "自动化通知" })
            .querySelector("[data-automation-unread-indicator]")
        ).not.toBeInTheDocument()
      })
    }
  )

  it("clears the bell indicator when the unread task is opened directly", async () => {
    const targetConversation = {
      ...conversations[0],
      execution_status: "completed",
      has_unread_completion: true,
      has_automation: true,
    }
    const { requests } = installApiMock({
      conversationListResponse: () =>
        json({
          success: true,
          data: {
            items: [targetConversation, conversations[1]],
            next_cursor: null,
          },
        }),
      automationCompletionNotification: {
        latest_unread: {
          conversation_id: targetConversation.id,
          completed_at: "2026-07-31T01:02:03.000Z",
        },
      },
    })

    renderApp()
    await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })
    await waitFor(() => {
      expect(
        requests.some(
          (request) =>
            request.path === `/api/v1/conversations/${targetConversation.id}` &&
            request.method === "PATCH" &&
            JSON.stringify(request.body) ===
              JSON.stringify({ completion_read: true })
        )
      ).toBe(true)
      expect(
        screen
          .getByRole("button", { name: "自动化通知" })
          .querySelector("[data-automation-unread-indicator]")
      ).not.toBeInTheDocument()
    })
  })

  it("collapses the desktop sidebar and restores the mounted navigation", async () => {
    installApiMock()
    const interaction = userEvent.setup()
    const { container } = renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })

    await interaction.click(
      within(sidebar).getByRole("button", { name: "折叠侧边栏" })
    )

    const shell = container.querySelector(".app-shell")
    expect(shell).toHaveAttribute("data-sidebar-collapsed", "true")
    expect(sidebar).toHaveAttribute("aria-hidden", "true")
    expect(sidebar).toHaveAttribute("inert")
    expect(
      screen.queryByRole("complementary", { name: "LinkSense 导航" })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("separator", { name: "调整侧边栏宽度" })
    ).not.toBeInTheDocument()

    const expandButton = screen.getByRole("button", { name: "展开侧边栏" })
    expect(expandButton.closest(".app-main")).toHaveAttribute(
      "data-compact-top-bar",
      "true"
    )
    expect(expandButton).toHaveAttribute("aria-controls", "app-sidebar")
    expect(expandButton).toHaveAttribute("title", "展开侧边栏")
    expect(expandButton).toHaveClass("sidebar-collapse-control")
    expect(
      expandButton.querySelector("[data-design-icon=sidebarExpand]")
    ).toHaveClass("size-5")
    await interaction.hover(expandButton)
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()
    await interaction.click(expandButton)

    const restoredSidebar = screen.getByRole("complementary", {
      name: "LinkSense 导航",
    })
    expect(restoredSidebar).toBe(sidebar)
    expect(shell).not.toHaveAttribute("data-sidebar-collapsed")
    expect(sidebar).not.toHaveAttribute("aria-hidden")
    expect(sidebar).not.toHaveAttribute("inert")
    expect(
      screen.getByRole("separator", { name: "调整侧边栏宽度" })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "展开侧边栏" })
    ).not.toBeInTheDocument()
  })

  it("keeps all navigation below new task in the sidebar scroll area", async () => {
    installApiMock()
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })
    const taskScroller = sidebar.querySelector(".sidebar-conversation-scroll")
    const newTaskLink = within(sidebar).getByRole("link", { name: "新任务" })
    const automationLink = within(sidebar).getByRole("link", {
      name: "自动化",
    })
    const capabilitiesLink = within(sidebar).getByRole("link", {
      name: "应用与工具",
    })
    const knowledgeBasesLink = within(sidebar).getByRole("link", {
      name: "资料库",
    })
    expect(
      knowledgeBasesLink.querySelector("[data-design-icon=library]")
    ).toHaveAttribute("aria-hidden", "true")

    expect(taskScroller).not.toBeNull()
    expect(taskScroller?.contains(newTaskLink)).toBe(false)
    expect(taskScroller?.contains(automationLink)).toBe(true)
    expect(taskScroller?.contains(capabilitiesLink)).toBe(true)
    expect(taskScroller?.contains(knowledgeBasesLink)).toBe(true)
    expect(
      within(sidebar).queryByRole("link", { name: "组织记忆" })
    ).not.toBeInTheDocument()
    expect(taskScroller?.closest(".sidebar-conversation-region")).toHaveClass(
      "-mr-3"
    )
    expect(taskScroller).toHaveClass("pr-3.5")
    expect(taskScroller).not.toHaveClass("pr-0.5")
  })

  it("updates the sidebar fade as its content scrolls to either edge", async () => {
    installApiMock()
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })
    const taskScroller = sidebar.querySelector(".sidebar-conversation-scroll")
    const taskRegion = taskScroller?.closest(".sidebar-conversation-region")

    expect(taskScroller).not.toBeNull()
    expect(taskRegion).not.toBeNull()
    expect(taskRegion).not.toHaveClass("mt-2")
    expect(taskRegion).not.toHaveClass("mt-5")
    expect(taskRegion).not.toHaveAttribute("data-overflow-y-start")

    if (!(taskScroller instanceof HTMLElement)) {
      throw new Error("Expected the recent-task scroller to render")
    }
    Object.defineProperties(taskScroller, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 600 },
      clientWidth: { configurable: true, value: 240 },
      scrollWidth: { configurable: true, value: 240 },
    })
    taskScroller.scrollTop = 24
    fireEvent.scroll(taskScroller)
    expect(taskRegion).toHaveAttribute("data-overflow-y-start")
    expect(taskRegion).toHaveAttribute("data-overflow-y-end")

    taskScroller.scrollTop = 400
    fireEvent.scroll(taskScroller)
    expect(taskRegion).toHaveAttribute("data-overflow-y-start")
    expect(taskRegion).not.toHaveAttribute("data-overflow-y-end")

    taskScroller.scrollTop = 0
    fireEvent.scroll(taskScroller)
    expect(taskRegion).not.toHaveAttribute("data-overflow-y-start")
  })

  it("uses the design navigation typography hierarchy across app and settings shells", async () => {
    installApiMock()
    const interaction = userEvent.setup()
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })

    expect(within(sidebar).getByRole("button", { name: "搜索" })).toHaveClass(
      "size-7",
      "bg-transparent"
    )
    expect(
      within(sidebar).queryByRole("link", { name: "任务" })
    ).not.toBeInTheDocument()
    const newTaskLink = within(sidebar).getByRole("link", {
      name: "新任务",
    })
    const automationLink = within(sidebar).getByRole("link", {
      name: "自动化",
    })
    const pluginLink = within(sidebar).getByRole("link", {
      name: "应用与工具",
    })
    const knowledgeBaseLink = within(sidebar).getByRole("link", {
      name: "资料库",
    })
    expect(automationLink).toHaveAttribute("href", "/automations")
    expect(pluginLink).toHaveAttribute("href", "/capabilities")
    expect(knowledgeBaseLink).toHaveAttribute("href", "/knowledge-bases")
    expect(
      newTaskLink.compareDocumentPosition(automationLink) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      automationLink.compareDocumentPosition(pluginLink) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      pluginLink.compareDocumentPosition(knowledgeBaseLink) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      within(sidebar).queryByRole("link", { name: "已归档任务" })
    ).not.toBeInTheDocument()
    expect(within(sidebar).getByRole("heading", { name: "最近" })).toHaveClass(
      "font-normal",
      "text-xs"
    )
    expect(
      await within(sidebar).findByText(conversations[0]!.title)
    ).toHaveClass("font-normal", "text-[length:var(--app-ui-font-size)]")
    expect(sidebar.querySelector("time")).toBeNull()

    const accountTrigger = within(sidebar).getByRole("button", {
      name: "林晓",
    })
    expect(accountTrigger).toHaveClass("sidebar-user-button")
    expect(accountTrigger).toHaveClass("py-1.5")
    expect(accountTrigger.closest(".sidebar-account-bar")).toHaveClass(
      "-mx-4",
      "mt-1",
      "border-t",
      "border-border",
      "px-4",
      "min-h-14"
    )
    expect(accountTrigger.querySelector("svg")).toBeNull()
    expect(accountTrigger.querySelector('[data-slot="avatar"]')).toHaveClass(
      "sidebar-account-avatar",
      "size-7"
    )
    expect(
      within(accountTrigger).getByText("林晓", {
        selector: "span.block.truncate",
      })
    ).toHaveClass("font-normal", "text-[length:var(--app-ui-font-size)]")
    expect(within(accountTrigger).queryByText("管理员")).not.toBeInTheDocument()
    expect(
      within(accountTrigger).queryByText("lin@example.com")
    ).not.toBeInTheDocument()
    await interaction.click(accountTrigger)
    const settingsMenuItem = await screen.findByRole("menuitem", {
      name: "设置",
    })
    expect(screen.getByRole("menu")).toHaveClass(
      "w-max",
      "min-w-[min(var(--anchor-width),var(--app-popup-max-width),var(--available-width),calc(100vw-24px))]",
      "max-w-[min(var(--app-popup-max-width),var(--available-width),calc(100vw-24px))]"
    )
    expect(settingsMenuItem).toHaveClass(
      "font-medium",
      "text-[length:var(--app-ui-font-size)]"
    )
    expect(
      screen.getByRole("menu").querySelector('[data-slot="avatar"]')
    ).toHaveClass("sidebar-account-avatar", "size-6")
    const menu = screen.getByRole("menu")
    const accountName = within(menu).getByText("林晓", {
      selector: "span.truncate",
    })
    expect(accountName).toHaveClass(
      "font-semibold",
      "text-[length:var(--app-ui-font-size)]"
    )
    const quotaTitle = within(menu).getByText("额度")
    const quotaValues = within(menu).getByText("不限")
    expect(quotaTitle).toHaveClass("flex", "shrink-0", "items-center", "gap-2")
    const quotaIcon = quotaTitle.querySelector("svg")
    expect(quotaIcon).toHaveClass("lucide-gauge", "size-3.5", "shrink-0")
    expect(quotaIcon).toHaveAttribute("aria-hidden", "true")
    expect(quotaTitle.firstElementChild).toBe(quotaIcon)
    expect(quotaValues).toHaveClass(
      "min-w-0",
      "text-right",
      "text-[length:var(--app-font-11)]",
      "text-[var(--app-muted)]",
      "tabular-nums"
    )
    expect(quotaTitle.nextElementSibling).toBe(quotaValues)
    const quotaRemaining = quotaTitle.parentElement
    expect(quotaRemaining).toHaveAttribute("href", "/settings/quota")
    expect(quotaRemaining).toHaveClass(
      "account-menu-quota",
      "justify-between",
      "gap-2",
      "text-[length:var(--app-ui-font-size)]",
      "font-medium"
    )
    expect(accountName.parentElement).not.toContainElement(quotaRemaining)
    expect(
      quotaValues.compareDocumentPosition(settingsMenuItem) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()

    await interaction.click(settingsMenuItem)
    const settingsSidebar = await screen.findByRole("complementary", {
      name: "LinkSense 设置导航",
    })
    expect(
      within(settingsSidebar).getByRole("heading", { name: "个人" })
    ).toHaveClass("font-normal")
    const generalLink = within(settingsSidebar).getByRole("link", {
      name: "常规",
    })
    const generalLabel = within(generalLink).getByText("常规")
    expect(generalLink).toHaveClass("font-normal")
    expect(generalLabel).not.toHaveClass("font-semibold")
    const settingsNavigationLinks = settingsSidebar.querySelectorAll(
      ".settings-navigation-link"
    )
    expect(settingsNavigationLinks).toHaveLength(28)
    expect(settingsSidebar.querySelector('a[href="/settings/mask"]')).toBeNull()
    expect(
      within(settingsSidebar).getByRole("link", { name: "默认 Agent" })
    ).toHaveAttribute("href", "/admin/default-agent")
    expect(
      within(settingsSidebar).getByRole("link", { name: "组织记忆" })
    ).toHaveAttribute("href", "/admin/organization-memory")
    for (const [name, href] of [
      ["个人", "/settings/sensitive-data"],
      ["管理", "/admin/sensitive-data"],
    ]) {
      const group = within(settingsSidebar).getByRole("navigation", { name })
      expect(
        within(group).getByRole("link", { name: "数据安全" })
      ).toHaveAttribute("href", href)
    }
    settingsNavigationLinks.forEach((link) => {
      expect(
        link.querySelectorAll(":scope > span:not([data-design-icon])")
      ).toHaveLength(1)
      expect(
        link.querySelector(":scope > span:not([data-design-icon]) > span")
      ).toBeNull()
      expect(
        link.querySelector(":scope > [data-design-icon], :scope > svg")
      ).toHaveAttribute("aria-hidden", "true")
    })
    expect(
      within(settingsSidebar).queryByText("界面语言")
    ).not.toBeInTheDocument()
    expect(
      within(settingsSidebar).queryByText("姓名和头像")
    ).not.toBeInTheDocument()
    expect(
      within(settingsSidebar).queryByText("管理用户账号、角色和状态")
    ).not.toBeInTheDocument()
    expect(
      within(settingsSidebar).queryByRole("link", { name: "插件" })
    ).not.toBeInTheDocument()
    expect(
      within(settingsSidebar).getByRole("link", { name: "已归档任务" })
    ).toHaveAttribute("href", "/archived")
    expect(
      within(settingsSidebar).getByRole("link", { name: "插件中心" })
    ).toHaveAttribute("href", "/admin/capabilities")
    expect(
      within(settingsSidebar).getByRole("link", { name: "知识库" })
    ).toHaveAttribute("href", "/admin/knowledge-bases")
    expect(
      within(settingsSidebar).getByRole("link", { name: "连接器" })
    ).toHaveAttribute("href", "/admin/connectors")
    expect(
      within(settingsSidebar).queryByRole("link", { name: "知识库数据源" })
    ).not.toBeInTheDocument()
    expect(
      within(settingsSidebar).getByRole("link", { name: "模型设置" })
    ).toHaveAttribute("href", "/admin/models")
    expect(
      within(settingsSidebar).queryByRole("link", { name: "分享审批" })
    ).not.toBeInTheDocument()
  })

  it("opens personal quota usage from the unlimited account-menu quota", async () => {
    installApiMock()
    const interaction = userEvent.setup()
    renderApp()
    const sidebar = await screen.findByRole("complementary", {
      name: "LinkSense 导航",
    })

    await interaction.click(
      within(sidebar).getByRole("button", { name: "林晓" })
    )
    const quotaMenuItem = await screen.findByRole("menuitem", {
      name: /额度.*不限/u,
    })
    expect(quotaMenuItem).toHaveAttribute("href", "/settings/quota")

    await interaction.click(quotaMenuItem)

    expect(
      await screen.findByRole("heading", { level: 1, name: "额度使用" })
    ).toBeVisible()
  })

  it("revalidates the sidebar when the window regains focus", async () => {
    let createdElsewhere = false
    installApiMock({
      conversationListResponse: () =>
        json({
          success: true,
          data: {
            items: createdElsewhere
              ? [
                  {
                    ...conversations[1],
                    id: "c-focus-new",
                    title: "客户端新建的任务",
                    updated_at: new Date().toISOString(),
                  },
                  ...conversations,
                ]
              : conversations,
            next_cursor: null,
            total_count:
              conversations.length + (createdElsewhere ? 1 : 0),
          },
        }),
    })
    renderApp("/conversations/new")
    await screen.findByRole("link", { name: conversations[0]!.title })

    createdElsewhere = true
    fireEvent(window, new Event("focus"))

    expect(
      await screen.findByRole("link", { name: "客户端新建的任务" })
    ).toBeVisible()
  })
})
