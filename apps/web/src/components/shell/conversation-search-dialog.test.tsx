import { useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter, useLocation } from "react-router-dom"

import { userSchema, type User } from "@/api/contracts"
import { setAccessToken } from "@/api/session"
import { AuthContext } from "@/app/auth-state"
import { ThemeProvider } from "@/app/theme-context"
import { ConversationSearchDialog } from "@/components/shell/conversation-search-dialog"
import i18n from "@/i18n"
import { CapabilityManagementPage } from "@/pages/capability-pages"
import { pendingResponse } from "@/test/pending-response"

const now = "2026-07-14T08:00:00.000Z"
const ownerPermissions = {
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
}

const searchResults = [
  {
    project_id: null,
    id: "conversation-1",
    title: "活动风险评估",
    archived: false,
    updated_at: now,
    execution_status: "running",
  },
  {
    project_id: null,
    id: "conversation-2",
    title: "整理项目会议纪要",
    archived: false,
    updated_at: "2026-07-13T08:00:00.000Z",
    execution_status: "completed",
  },
]

function envelope(data: unknown) {
  return new Response(JSON.stringify({ success: true, data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })
}

function SearchDialogHarness({
  showCapabilityPage,
  initiallyOpen,
}: {
  showCapabilityPage: boolean
  initiallyOpen: boolean
}) {
  const [open, setOpen] = useState(initiallyOpen)
  const location = useLocation()

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        重新打开搜索
      </button>
      <output data-testid="location">
        {location.pathname}
        {location.search}
      </output>
      <output data-testid="settings-return">
        {location.state?.settingsReturnTo}
      </output>
      <ConversationSearchDialog open={open} onOpenChange={setOpen} />
      {showCapabilityPage && location.pathname === "/capabilities" && (
        <CapabilityManagementPage />
      )}
    </>
  )
}

function renderSearchDialog(
  user: User | null = null,
  {
    showCapabilityPage = false,
    initialEntry = "/conversations/conversation-1",
    initiallyOpen = true,
  } = {}
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })

  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider
          value={{
            status: "authenticated",
            user,
            acceptSession: vi.fn(async () => {}),
            refreshUser: vi.fn(async () => {}),
            signOut: vi.fn(async () => {}),
          }}
        >
          <ThemeProvider>
            <SearchDialogHarness
              showCapabilityPage={showCapabilityPage}
              initiallyOpen={initiallyOpen}
            />
          </ThemeProvider>
        </AuthContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>
  )
}

function adminUserFixture() {
  return userSchema.parse({
    id: "20000000-0000-4000-8000-000000000009",
    name: "管理员",
    email: "admin@example.com",
    role: "admin",
    status: "active",
    registration_source: "organization_invitation",
  })
}

describe("conversation search dialog", () => {
  it("keeps development task indicators in search results", async () => {
    vi.stubGlobal(
      "fetch",
      createSearchFetchMock({
        conversations: [
          { ...searchResults[0], application_development_role: "development" },
          { ...searchResults[1], application_development_role: "preview" },
        ],
      })
    )
    renderSearchDialog()
    for (const [index, label] of [
      [0, "应用开发任务"],
      [1, "应用调试对话"],
    ] as const) {
      const icon = await screen.findByRole("img", { name: label })
      const option = icon.closest('[role="option"]')
      if (!(option instanceof HTMLElement))
        throw new Error("Missing task search result")
      expect(option).toHaveTextContent(searchResults[index]!.title)
      expect(
        icon.compareDocumentPosition(
          within(option).getByText(searchResults[index]!.title)
        ) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
    }
  })

  it("preserves Chinese text and does not select a result with the IME confirmation Enter", async () => {
    renderSearchDialog()
    const input = await screen.findByRole("combobox")
    await screen.findByText("活动风险评估")
    fireEvent.compositionStart(input)
    fireEvent.input(input, { target: { value: "hui" }, isComposing: true })
    expect(input).toHaveValue("hui")
    fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 })
    expect(screen.getByRole("dialog", { name: "搜索" })).toBeVisible()
    fireEvent.input(input, { target: { value: "会议" }, isComposing: true })
    fireEvent.compositionEnd(input, { data: "会议" })
    expect(input).toHaveValue("会议")
    await waitFor(() =>
      expect(
        vi.mocked(fetch).mock.calls.some(([url]) => {
          return (
            new URL(String(url), window.location.origin).searchParams.get(
              "search"
            ) === "会议"
          )
        })
      ).toBe(true)
    )
  })

  beforeEach(async () => {
    setAccessToken("conversation-search-access-token")
    await i18n.changeLanguage("zh-CN")
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: query === "(min-width: 768px)",
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))
    )
    vi.stubGlobal("fetch", createSearchFetchMock())
  })

  afterEach(() => {
    cleanup()
    setAccessToken(null)
    vi.unstubAllGlobals()
  })

  it.each([true, false])(
    "closes with Enter without navigating when results are available: %s",
    async (hasResults) => {
      vi.stubGlobal(
        "fetch",
        createSearchFetchMock({
          conversations: hasResults ? [searchResults[1]] : [],
          applications: [],
          automations: [],
          projects: [],
          knowledgeBases: [],
          artifacts: [],
          plugins: [],
          skills: [],
          mcpServers: [],
          connections: [],
        })
      )
      const interaction = userEvent.setup()
      renderSearchDialog()
      const dialog = await screen.findByRole("dialog", { name: "搜索" })
      if (hasResults) {
        await waitFor(() =>
          expect(
            within(dialog).getByRole("option", { name: "整理项目会议纪要" })
          ).toHaveAttribute("aria-selected", "true")
        )
      } else {
        await within(dialog).findByText("没有找到结果")
      }
      await waitFor(() =>
        expect(within(dialog).getByRole("combobox")).toHaveFocus()
      )
      await interaction.tab()
      expect(within(dialog).getByRole("button", { name: "关闭" })).toHaveFocus()
      await interaction.keyboard("{Enter}")
      await waitFor(() => expect(dialog).not.toBeInTheDocument())
      expect(screen.getByTestId("location")).toHaveTextContent(
        "/conversations/conversation-1"
      )
      await interaction.click(
        screen.getByRole("button", { name: "重新打开搜索" })
      )
      const reopened = await screen.findByRole("dialog", { name: "搜索" })
      await waitFor(() =>
        expect(within(reopened).getByRole("combobox")).toHaveFocus()
      )
      await interaction.tab()
      expect(
        within(reopened).getByRole("button", { name: "关闭" })
      ).toHaveFocus()
      await interaction.keyboard("{Escape}")
      await waitFor(() => expect(reopened).not.toBeInTheDocument())
    }
  )

  it("uses the compact grouped palette layout with localized metadata", async () => {
    renderSearchDialog()

    const dialog = await screen.findByRole("dialog", { name: "搜索" })
    expect(dialog).toHaveClass(
      "conversation-search-dialog",
      "max-w-[600px]!",
      "top-1/2",
      "-translate-y-1/2",
      "rounded-xl!"
    )
    expect(
      dialog.querySelector(".conversation-search-command")?.className
    ).toContain("[&_[data-slot=command-input-wrapper]]:p-0")
    expect(dialog.querySelector('[data-slot="command-list"]')).toHaveClass(
      "max-h-[min(60svh,22.5rem)]!"
    )

    const input = within(dialog).getByPlaceholderText(
      "搜索任务、应用、知识库、自动化、设置…"
    )
    await waitFor(() => expect(input).toHaveFocus())
    expect(input).toHaveClass("border-0", "bg-transparent", "outline-none")
    expect(input).toHaveAccessibleName("搜索")
    expect(dialog.querySelector('[data-design-icon="search"]')).toBeVisible()
    expect(within(dialog).getByRole("button", { name: "关闭" })).toBeVisible()
    for (const heading of ["任务", "知识库", "任务产物", "插件", "技能"]) {
      expect(
        await within(dialog).findByText(heading, {
          selector: "[cmdk-group-heading]",
        })
      ).toBeVisible()
    }

    const firstResult = (
      await within(dialog).findByText("活动风险评估")
    ).closest('[data-slot="command-item"]')
    expect(firstResult).toHaveClass(
      "conversation-search-result",
      "rounded-md!",
      "min-h-9",
      "gap-2"
    )
    expect(
      firstResult?.querySelector('[data-design-icon="message"]')
    ).toHaveClass("size-4")
    expect(firstResult?.querySelector("time")).toHaveAttribute("datetime", now)
    const knowledgeBaseResult = within(dialog)
      .getByText("多目录知识库")
      .closest('[data-slot="command-item"]')
    expect(knowledgeBaseResult).not.toBeNull()
    expect(
      knowledgeBaseResult?.querySelector('[data-design-icon="knowledge"]')
    ).toHaveClass("size-4")
    expect(
      within(knowledgeBaseResult as HTMLElement).getByText("多目录知识库")
    ).toHaveClass("truncate")
    expect(knowledgeBaseResult).toHaveTextContent("按目录管理的内部资料")
    expect(within(dialog).getByText("季度总结.pdf")).toBeVisible()
    expect(within(dialog).getByText("网页抓取插件")).toBeVisible()
    expect(within(dialog).getByText("PPT 生成技能")).toBeVisible()

    for (const [title, description] of [
      ["多目录知识库", "按目录管理的内部资料"],
      ["季度总结.pdf", "整理项目会议纪要"],
      ["网页抓取插件", "抓取网页内容并整理摘要"],
      ["PPT 生成技能", "生成可演示的 PPT 文稿"],
    ] as const) {
      const option = within(dialog).getByRole("option", { name: title })
      expect(option).toHaveClass("min-h-12", "rounded-md!", "gap-2")
      expect(
        option.querySelector('[data-slot="search-result-icon"]')
      ).toHaveClass("size-5", "shrink-0")
      expect(within(option).getByText(description)).toHaveAttribute(
        "title",
        description
      )
      expect(option).toHaveAccessibleDescription(
        expect.stringContaining(description)
      )
    }

    await userEvent
      .setup()
      .click(within(dialog).getByRole("button", { name: "关闭" }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  })

  it("searches every supported source and navigates to the selected result", async () => {
    const interaction = userEvent.setup()
    renderSearchDialog()

    const input = await screen.findByPlaceholderText(
      "搜索任务、应用、知识库、自动化、设置…"
    )
    await interaction.type(input, "总结")

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining("/api/v1/conversations?"),
        expect.anything()
      )
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining("/api/v1/knowledge-bases?"),
        expect.anything()
      )
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining("/api/v1/conversations/artifacts?"),
        expect.anything()
      )
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining("type=plugin"),
        expect.anything()
      )
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining("type=skill"),
        expect.anything()
      )
    })
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(([input]) =>
          String(input).includes("search=%E6%80%BB%E7%BB%93")
        )
    ).toBe(true)

    await interaction.click(screen.getByText("季度总结.pdf"))
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/knowledge-bases?tab=artifacts&search="
    )
    expect(
      screen.queryByRole("dialog", { name: "搜索" })
    ).not.toBeInTheDocument()

    await interaction.click(
      screen.getByRole("button", { name: "重新打开搜索" })
    )
    expect(
      await screen.findByPlaceholderText(
        "搜索任务、应用、知识库、自动化、设置…"
      )
    ).toHaveValue("")

    await interaction.click(await screen.findByText("PPT 生成技能"))
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/capabilities?section=skill&scope=personal&search="
    )
  })

  it("searches applications, automations, projects, MCP servers, and connectors", async () => {
    const interaction = userEvent.setup()
    renderSearchDialog()

    const dialog = await screen.findByRole("dialog", { name: "搜索" })
    for (const heading of ["应用", "自动化", "项目", "MCP", "连接器"]) {
      expect(
        await within(dialog).findByText(heading, {
          selector: "[cmdk-group-heading]",
        })
      ).toBeVisible()
    }
    expect(within(dialog).getByText("合同审查应用")).toBeVisible()
    expect(within(dialog).getByText("每日晨报")).toBeVisible()
    expect(within(dialog).getByText("日常工作")).toBeVisible()
    expect(within(dialog).getByText("代码检索 MCP")).toBeVisible()
    expect(within(dialog).getByText("Gmail")).toBeVisible()

    await interaction.click(within(dialog).getByText("合同审查应用"))
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/capabilities?section=application&scope=personal&app_search="
    )

    await interaction.click(
      screen.getByRole("button", { name: "重新打开搜索" })
    )
    await interaction.click(
      await within(
        await screen.findByRole("dialog", { name: "搜索" })
      ).findByText("每日晨报")
    )
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/automations?automation=70000000-0000-4000-8000-000000000001"
    )

    await interaction.click(
      screen.getByRole("button", { name: "重新打开搜索" })
    )
    await interaction.click(
      await within(
        await screen.findByRole("dialog", { name: "搜索" })
      ).findByText("代码检索 MCP")
    )
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/capabilities?section=mcp&scope=personal&search="
    )

    await interaction.click(
      screen.getByRole("button", { name: "重新打开搜索" })
    )
    await interaction.click(
      await within(
        await screen.findByRole("dialog", { name: "搜索" })
      ).findByText("日常工作")
    )
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/conversations/new"
    )

    await interaction.click(
      screen.getByRole("button", { name: "重新打开搜索" })
    )
    await interaction.click(
      await within(
        await screen.findByRole("dialog", { name: "搜索" })
      ).findByText("Gmail")
    )
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/capabilities?section=connector&scope=personal&connector=gmail"
    )
  })

  it("opens the correct application scope from publishing management and displays the selected application", async () => {
    const interaction = userEvent.setup()
    const application = applicationFixture({
      id: "60000000-0000-4000-8000-000000000002",
      name: "共享审查应用",
      is_owner: false,
      can_manage: false,
      access_source: "direct",
    })
    vi.stubGlobal(
      "fetch",
      createSearchFetchMock({
        applications: [applicationFixture(), application],
      })
    )
    renderSearchDialog(adminUserFixture(), {
      showCapabilityPage: true,
      initialEntry: "/capabilities?section=application",
      initiallyOpen: false,
    })
    await interaction.click(
      screen.getByRole("button", {
        name: i18n.t("marketplace.tabs.publishing"),
      })
    )
    await interaction.click(
      screen.getByRole("button", { name: "重新打开搜索" })
    )

    await interaction.click(
      await screen.findByRole("option", { name: application.name })
    )
    expect(screen.getByRole("tab", { name: "共享我的" })).toHaveAttribute(
      "aria-selected",
      "true"
    )
    expect(
      await screen.findByRole("article", { name: application.name })
    ).toBeVisible()

    await interaction.click(
      screen.getByRole("button", { name: "重新打开搜索" })
    )
    await interaction.click(
      await screen.findByRole("option", { name: applicationFixture().name })
    )
    expect(screen.getByRole("tab", { name: "我的应用" })).toHaveAttribute(
      "aria-selected",
      "true"
    )
    expect(
      await screen.findByRole("article", { name: applicationFixture().name })
    ).toBeVisible()
  })

  it("opens the selected site's library details from publishing management", async () => {
    const interaction = userEvent.setup()
    const site = siteFixture()
    vi.stubGlobal("fetch", createSearchFetchMock({ sites: [site] }))
    renderSearchDialog(adminUserFixture(), {
      showCapabilityPage: true,
      initialEntry: "/capabilities?section=application",
      initiallyOpen: false,
    })
    await interaction.click(
      screen.getByRole("button", {
        name: i18n.t("marketplace.tabs.publishing"),
      })
    )
    expect(
      screen.getByRole("heading", {
        name: i18n.t("marketplace.tabs.publishing"),
      })
    ).toBeVisible()
    await interaction.click(
      screen.getByRole("button", { name: "重新打开搜索" })
    )
    await interaction.type(await screen.findByRole("combobox"), site.slug)
    await interaction.click(
      await screen.findByRole("option", { name: site.name })
    )
    const dialog = await screen.findByRole("dialog", { name: site.name })
    expect(
      within(dialog).getByRole("link", {
        name: i18n.t("webSites.details.openStable"),
      })
    ).toHaveAttribute("href", site.url)
    await interaction.keyboard("{Escape}")
    expect(
      await screen.findByRole("tab", { name: i18n.t("webSites.title") })
    ).toHaveAttribute("aria-selected", "true")
    expect(
      screen.getByRole("textbox", { name: i18n.t("webSites.search") })
    ).toHaveValue(site.slug)
  })

  it("opens the selected connector from publishing management without authorizing it", async () => {
    const interaction = userEvent.setup()
    const fetchMock = createSearchFetchMock()
    vi.stubGlobal("fetch", fetchMock)
    renderSearchDialog(adminUserFixture(), {
      showCapabilityPage: true,
      initialEntry: "/capabilities?section=application",
      initiallyOpen: false,
    })
    await interaction.click(
      screen.getByRole("button", {
        name: i18n.t("marketplace.tabs.publishing"),
      })
    )
    await interaction.click(
      screen.getByRole("button", { name: "重新打开搜索" })
    )
    await interaction.click(
      await screen.findByRole("option", { name: "Gmail" })
    )
    expect(
      await screen.findByRole("dialog", { name: "Gmail" })
    ).toHaveTextContent("alice@example.com")
    expect(
      fetchMock.mock.calls.every(([url]) => !String(url).includes("/authorize"))
    ).toBe(true)
  })

  it("keeps independent results when the original five search sources fail", async () => {
    vi.stubGlobal(
      "fetch",
      createSearchFetchMock({ rejectOriginalSources: true })
    )
    renderSearchDialog()

    const dialog = await screen.findByRole("dialog", { name: "搜索" })
    expect(
      await within(dialog).findByRole("option", { name: "合同审查应用" })
    ).toBeVisible()
    expect(
      within(dialog).getByRole("option", { name: "每日晨报" })
    ).toBeVisible()
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument()
  })

  it.each([161, 241])(
    "matches a %s-character automation instruction without exceeding source limits",
    async (length) => {
      const phrase = "核".repeat(length)
      const fetchMock = createSearchFetchMock({
        automations: [
          automationFixture({ instruction: phrase }),
          automationFixture({
            id: "70000000-0000-4000-8000-000000000002",
            title: "另一项自动化",
          }),
        ],
      })
      vi.stubGlobal("fetch", fetchMock)
      renderSearchDialog()

      const input = await screen.findByRole("combobox")
      await screen.findByRole("option", { name: "另一项自动化" })
      fireEvent.input(input, { target: { value: phrase } })
      const result = await screen.findByRole("option", { name: "每日晨报" })
      expect(result).toHaveAccessibleDescription(
        expect.stringContaining(phrase)
      )
      expect(
        screen.queryByRole("option", { name: "另一项自动化" })
      ).not.toBeInTheDocument()
      expect(
        fetchMock.mock.calls.some(([input]) => {
          const url = new URL(String(input), window.location.origin)
          return (
            (url.searchParams.get("search")?.length ?? 0) >
            searchLimit(url.pathname)
          )
        })
      ).toBe(false)
    }
  )

  it("opens settings and preserves the task return location while remote requests are pending", async () => {
    const pending = pendingResponse()
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => (await pending.promise).clone())
    )
    renderSearchDialog(adminUserFixture())
    const input = await screen.findByRole("combobox")
    fireEvent.input(input, { target: { value: "角色" } })
    await userEvent.click(
      await screen.findByRole("option", { name: "角色与权限" })
    )
    expect(screen.getByTestId("location")).toHaveTextContent("/admin/roles")
    expect(screen.getByTestId("settings-return")).toHaveTextContent(
      "/conversations/conversation-1"
    )
    pending.resolve(envelope({ items: [], next_cursor: null }))
  })

  it("matches a personal MCP server by its full stdio command", async () => {
    vi.stubGlobal(
      "fetch",
      createSearchFetchMock({
        mcpServers: [
          mcpServerFixture({
            transport: "stdio",
            command: "node",
            args: ["local-search.mjs", "--workspace"],
            url: null,
          }),
        ],
      })
    )
    renderSearchDialog()
    const input = await screen.findByRole("combobox")
    fireEvent.input(input, {
      target: { value: "local-search.mjs --workspace" },
    })
    expect(
      await screen.findByRole("option", { name: "代码检索 MCP" })
    ).toBeVisible()
  })

  it("searches settings pages for administrators but hides admin pages from members", async () => {
    const interaction = userEvent.setup()
    const view = renderSearchDialog(adminUserFixture())
    const input = await screen.findByRole("combobox")
    await interaction.type(input, "角色")
    expect(
      await screen.findByRole("option", { name: "角色与权限" })
    ).toBeVisible()
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/conversations/conversation-1"
    )
    await interaction.click(screen.getByRole("option", { name: "角色与权限" }))
    expect(screen.getByTestId("location")).toHaveTextContent("/admin/roles")
    view.unmount()

    renderSearchDialog()
    const memberInput = await screen.findByRole("combobox")
    await interaction.type(memberInput, "角色")
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog", { name: "搜索" })).queryByRole(
          "option",
          { name: "角色与权限" }
        )
      ).not.toBeInTheDocument()
    )
  })

  it("keeps the empty result message visible outside hidden groups", async () => {
    vi.stubGlobal(
      "fetch",
      createSearchFetchMock({
        conversations: [],
        applications: [],
        automations: [],
        projects: [],
        knowledgeBases: [],
        artifacts: [],
        plugins: [],
        skills: [],
        mcpServers: [],
        connections: [],
      })
    )

    renderSearchDialog()

    const dialog = await screen.findByRole("dialog", { name: "搜索" })
    expect(await within(dialog).findByText("没有找到结果")).toBeVisible()
    expect(
      within(dialog).queryByText("任务", { selector: "[cmdk-group-heading]" })
    ).not.toBeInTheDocument()
  })
})

function createSearchFetchMock(
  overrides: Partial<{
    conversations: unknown[]
    applications: ReturnType<typeof applicationFixture>[]
    automations: unknown[]
    projects: unknown[]
    knowledgeBases: unknown[]
    artifacts: unknown[]
    plugins: unknown[]
    skills: unknown[]
    mcpServers: unknown[]
    connections: unknown[]
    sites: ReturnType<typeof siteFixture>[]
    rejectOriginalSources: boolean
  }> = {}
) {
  const conversations = overrides.conversations ?? searchResults
  const applications = overrides.applications ?? [applicationFixture()]
  const automations = overrides.automations ?? [automationFixture()]
  const projects = overrides.projects ?? [projectFixture()]
  const mcpServers = overrides.mcpServers ?? [mcpServerFixture()]
  const connections = overrides.connections ?? [connectionFixture()]
  const sites = overrides.sites ?? []
  const knowledgeBases = overrides.knowledgeBases ?? [knowledgeBaseFixture()]
  const artifacts = overrides.artifacts ?? [artifactFixture()]
  const plugins = overrides.plugins ?? [
    capabilityFixture({
      id: "50000000-0000-4000-8000-000000000001",
      name: "网页抓取插件",
      slug: "web-fetch-plugin",
      type: "plugin",
      description: "抓取网页内容并整理摘要",
    }),
  ]
  const skills = overrides.skills ?? [
    capabilityFixture({
      id: "50000000-0000-4000-8000-000000000002",
      name: "ppt-generation",
      display_name: "PPT 生成技能",
      slug: "ppt-generator",
      type: "skill",
      description: "生成可演示的 PPT 文稿",
    }),
  ]

  return vi.fn((input: RequestInfo | URL) => {
    const url = new URL(String(input), window.location.origin)
    const search = url.searchParams.get("search") ?? ""
    const limit = searchLimit(url.pathname)
    if (
      search.length > limit ||
      (overrides.rejectOriginalSources &&
        [
          "/api/v1/conversations",
          "/api/v1/conversations/artifacts",
          "/api/v1/knowledge-bases",
          "/api/v1/capabilities",
        ].includes(url.pathname))
    ) {
      return Promise.reject(new Error(`Search failed: ${url.pathname}`))
    }
    if (url.pathname === "/api/v1/conversations") {
      return Promise.resolve(
        envelope({ items: conversations, next_cursor: null })
      )
    }
    if (url.pathname === "/api/v1/applications") {
      const shared = url.searchParams.get("scope") === "shared"
      return Promise.resolve(
        envelope({
          items: shared
            ? applications.filter((app) => !app.is_owner)
            : applications,
          next_cursor: null,
        })
      )
    }
    if (url.pathname === "/api/v1/applications/catalog") {
      return Promise.resolve(
        envelope({
          items: applications
            .filter((app) => app.is_owner)
            .map((application) => ({
              type: "application",
              application,
              development: null,
            })),
          next_cursor: null,
        })
      )
    }
    if (url.pathname === "/api/v1/applications/distribution") {
      return Promise.resolve(envelope({ items: [] }))
    }
    if (url.pathname === "/api/v1/web-sites") {
      return Promise.resolve(
        envelope({
          items: sites.filter(
            (site) => site.name.includes(search) || site.slug.includes(search)
          ),
          next_cursor: null,
        })
      )
    }
    if (url.pathname === "/api/v1/automations") {
      return Promise.resolve(envelope({ items: automations }))
    }
    if (url.pathname === "/api/v1/projects") {
      return Promise.resolve(envelope(projects))
    }
    if (url.pathname === "/api/v1/mcp-servers") {
      return Promise.resolve(envelope({ items: mcpServers }))
    }
    if (url.pathname === "/api/v1/connections") {
      return Promise.resolve(envelope({ items: connections }))
    }
    if (url.pathname === "/api/v1/knowledge-bases") {
      return Promise.resolve(
        envelope({ items: knowledgeBases, next_cursor: null })
      )
    }
    if (url.pathname === "/api/v1/conversations/artifacts") {
      return Promise.resolve(envelope({ items: artifacts, next_cursor: null }))
    }
    if (url.pathname === "/api/v1/capabilities") {
      return Promise.resolve(
        envelope({
          items: url.searchParams.get("type") === "skill" ? skills : plugins,
          next_cursor: null,
        })
      )
    }
    return Promise.reject(new Error(`Unexpected request: ${url.pathname}`))
  })
}

function searchLimit(pathname: string) {
  if (pathname === "/api/v1/knowledge-bases") return 160
  if (
    [
      "/api/v1/conversations",
      "/api/v1/conversations/artifacts",
      "/api/v1/applications",
      "/api/v1/capabilities",
      "/api/v1/web-sites",
    ].includes(pathname)
  )
    return 240
  return Infinity
}

function siteFixture() {
  return {
    id: "a0000000-0000-4000-8000-000000000001",
    name: "团队动态站点",
    description: "团队动态和发布记录",
    slug: "team-news",
    status: "published",
    url_path: "/web/team-news",
    url: "https://public.example.test/web/team-news",
    conversation_id: applicationFixture().id,
    source_task_title: "团队动态",
    source_file_id: "a0000000-0000-4000-8000-000000000002",
    release_id: "a0000000-0000-4000-8000-000000000003",
    file_count: 1,
    size_bytes: 1_000,
    published_at: now,
    created_at: now,
    updated_at: now,
  }
}

function knowledgeBaseFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "10000000-0000-4000-8000-000000000001",
    name: "多目录知识库",
    description: "按目录管理的内部资料",
    source_type: "local",
    source_sync: null,
    lifecycle_status: "active",
    availability_status: "enabled",
    owner: { id: "20000000-0000-4000-8000-000000000001", name: "林晓" },
    is_owner: true,
    access_sources: [{ type: "owner" }],
    document_count: 9,
    ready_document_count: 9,
    storage_used_bytes: 4096,
    storage_reserved_bytes: 0,
    storage_quota_bytes: 10 * 1024 * 1024,
    permissions: ownerPermissions,
    archived_at: null,
    disabled_reason: null,
    created_at: now,
    updated_at: now,
    ...overrides,
  }
}

function artifactFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "30000000-0000-4000-8000-000000000001",
    conversation_id: "conversation-2",
    turn_id: "40000000-0000-4000-8000-000000000001",
    kind: "artifact",
    source: "agent_generated",
    status: "registered",
    filename: "季度总结.pdf",
    mime_type: "application/pdf",
    size_bytes: 4096,
    storage_backend: "minio",
    downloadable: true,
    created_at: now,
    updated_at: now,
    task: {
      id: "conversation-2",
      title: "整理项目会议纪要",
      archive_status: "active",
    },
    ...overrides,
  }
}

function capabilityFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "50000000-0000-4000-8000-000000000001",
    name: "网页抓取插件",
    slug: "web-fetch-plugin",
    type: "plugin",
    description: "抓取网页内容并整理摘要",
    status: "active",
    source_type: "local",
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
    created_at: now,
    updated_at: now,
    ...overrides,
  }
}

function applicationFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "60000000-0000-4000-8000-000000000001",
    owner: { id: "20000000-0000-4000-8000-000000000001", name: "林晓" },
    name: "合同审查应用",
    icon: { type: "preset", preset: "scale" },
    description: "审查合同的条款风险",
    kind: "standard",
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
    share_targets: [],
    dependencies_available: true,
    capabilities: [],
    knowledge_bases: [],
    mcp_servers: [],
    interactive_package: null,
    created_at: now,
    updated_at: now,
    ...overrides,
  }
}

function automationFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "70000000-0000-4000-8000-000000000001",
    title: "每日晨报",
    instruction: "汇总昨天的行业新闻",
    status: "active",
    conversation: {
      id: "40000000-0000-4000-8000-000000000002",
      title: "整理项目会议纪要",
      pinned_at: now,
    },
    schedule: {
      frequency: "daily",
      interval: 1,
      time_zone: "Asia/Shanghai",
      time: "09:00",
    },
    next_run_at: null,
    expires_on: null,
    last_run_at: null,
    last_run_status: null,
    last_error_code: null,
    model_preference: null,
    notification_target: null,
    created_at: now,
    updated_at: now,
    ...overrides,
  }
}

function projectFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "90000000-0000-4000-8000-000000000001",
    name: "日常工作",
    icon: "folder",
    color: "blue",
    created_at: now,
    updated_at: now,
    ...overrides,
  }
}

function mcpServerFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "80000000-0000-4000-8000-000000000001",
    is_builtin: false,
    name: "代码检索 MCP",
    status: "active",
    startup_timeout_seconds: 60,
    tool_timeout_seconds: 600,
    last_test_status: null,
    last_test_error_code: null,
    last_tested_at: null,
    last_used_at: null,
    created_at: now,
    updated_at: now,
    transport: "streamable_http",
    url: "https://mcp.example.com/mcp",
    command: null,
    args: [],
    environment_keys: [],
    auth_type: "none",
    api_key_header: null,
    has_credential: false,
    insecure_http_acknowledged: false,
    ...overrides,
  }
}

function connectionFixture(overrides: Record<string, unknown> = {}) {
  return {
    provider: "gmail",
    configured: true,
    status: "connected",
    access_mode: "read",
    account_name: "alice@example.com",
    connected_at: now,
    ...overrides,
  }
}
