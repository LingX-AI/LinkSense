import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type {
  OrganizationMemoryEntry,
  OrganizationMemoryProposal,
  OrganizationMemoryWithdrawal,
} from "@linksense/shared"
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { setAccessToken } from "@/api/session"
import { ThemeProvider } from "@/app/theme-context"
import i18n, { supportedLanguages } from "@/i18n"
import { organizationMemoryMessages } from "@/features/organization-memory/messages"
import { OrganizationMemorySettingsSection } from "@/features/organization-memory/organization-memory-settings-section"
import { AdminOrganizationMemoryPage } from "@/pages/admin-organization-memory-page"

const entry: OrganizationMemoryEntry = {
  id: "2a873db6-29cd-4b89-8d56-6ea919ac3ef2",
  revision_id: "5efe4259-a8b1-4950-9841-54bfdacb4c45",
  title: "学校对外统一称呼",
  body: "**海川实验学校**",
  applies_to: "公开通知和家长邀请函",
  published_at: "2026-12-09T09:00:00.000Z",
}

const proposal: OrganizationMemoryProposal = {
  id: "7e857552-f1cc-428b-8a31-96a75a086b2e",
  entry_id: entry.id,
  base_revision_id: entry.revision_id,
  title: entry.title,
  body: "海川学校",
  applies_to: entry.applies_to,
  status: "pending",
  submitted_by: "dd5abd66-1f99-47ca-8f8c-7c88f262035d",
  submitted_by_name: "赵老师",
  submitted_at: "2026-12-09T10:00:00.000Z",
  reviewed_at: null,
  review_comment: null,
}
const withdrawal: OrganizationMemoryWithdrawal = {
  id: "bf61df84-fb4e-4fb4-8120-d8173feb1539",
  status: "pending",
  submitted_at: "2026-12-09T12:00:00.000Z",
  reviewed_at: null,
  review_comment: null,
}

type ListedProposal = OrganizationMemoryProposal & {
  withdrawal?: OrganizationMemoryWithdrawal | null
}

function mockRequests({
  enabled: initialEnabled = true,
  entries: initialEntries = [entry],
  deletableEntryIds = [],
  proposals: initialProposals = [],
}: {
  enabled?: boolean
  entries?: OrganizationMemoryEntry[]
  deletableEntryIds?: string[]
  proposals?: ListedProposal[]
} = {}) {
  let enabled = initialEnabled
  let entries = initialEntries
  let proposals = initialProposals
  const writes = vi.fn()
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(
        String(input),
        window.location.origin
      )
      const path = pathname.replace(/^\/api\/v1/u, "")
      const method = init?.method ?? "GET"
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined
      if (method !== "GET") writes(method, path, body)
      const response = (data: unknown) =>
        new Response(JSON.stringify({ success: true, data }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })

      if (
        method === "GET" &&
        (path === "/organization-memory" ||
          path === "/admin/organization-memory")
      ) {
        return response({
          enabled,
          entries,
          ...(path.startsWith("/admin/") && {
            deletable_entry_ids: entries
              .filter(({ id }) => deletableEntryIds.includes(id))
              .map(({ id }) => id),
          }),
        })
      }
      if (method === "GET" && path === "/organization-memory/proposals") {
        return response({
          proposals: proposals.map((item) => ({ withdrawal: null, ...item })),
        })
      }
      if (method === "GET" && path === "/admin/organization-memory/proposals") {
        return response({
          proposals: proposals
            .filter(
              (item) =>
                searchParams.get("scope") === "all" ||
                (item.status === "approved" &&
                  item.withdrawal?.status === "pending") ||
                (item.status === "pending" &&
                  item.withdrawal?.status !== "approved" &&
                  item.withdrawal?.status !== "pending")
            )
            .map((item) => ({ withdrawal: null, ...item })),
        })
      }
      if (
        method === "POST" &&
        path === `/organization-memory/proposals/${proposal.id}/withdrawals`
      ) {
        const requested = proposals.some(
          (item) => item.id === proposal.id && item.status === "approved"
        )
        const result: OrganizationMemoryWithdrawal = requested
          ? withdrawal
          : {
              ...withdrawal,
              status: "approved",
              reviewed_at: "2026-12-09T13:00:00.000Z",
            }
        proposals = proposals.map((item) =>
          item.id === proposal.id ? { ...item, withdrawal: result } : item
        )
        return response(result)
      }
      if (
        method === "POST" &&
        path ===
          `/admin/organization-memory/proposals/${proposal.id}/withdrawals/${withdrawal.id}/review`
      ) {
        const result: OrganizationMemoryWithdrawal = {
          ...withdrawal,
          status: body.decision === "approve" ? "approved" : "rejected",
          reviewed_at: "2026-12-09T13:00:00.000Z",
          review_comment: body.comment ?? null,
        }
        proposals = proposals.map((item) =>
          item.id === proposal.id ? { ...item, withdrawal: result } : item
        )
        return response(result)
      }
      if (
        method === "DELETE" &&
        (path === `/admin/organization-memory/proposals/${proposal.id}` ||
          path === `/organization-memory/proposals/${proposal.id}`)
      ) {
        proposals = proposals.filter((item) => item.id !== proposal.id)
        return new Response(null, { status: 204 })
      }
      const resubmitting =
        path === `/organization-memory/proposals/${proposal.id}/resubmit`
      if (
        method === "POST" &&
        (path === "/organization-memory/proposals" || resubmitting)
      ) {
        const submitted = {
          ...proposal,
          id: "ce1aae82-6673-45e1-a200-e2829cc54c96",
          ...body,
          applies_to: body.applies_to ?? null,
          entry_id: body.entry_id ?? null,
          base_revision_id: body.base_revision_id ?? null,
        }
        proposals = resubmitting
          ? proposals.map((item) =>
              item.id === proposal.id ? submitted : item
            )
          : [...proposals, submitted]
        return response(submitted)
      }
      if (
        method === "PATCH" &&
        path === "/admin/organization-memory/settings"
      ) {
        enabled = body.enabled
        return response({ enabled })
      }
      if (method === "POST" && path === "/admin/organization-memory/entries") {
        const published = {
          ...entry,
          title: body.title,
          body: body.body,
          applies_to: body.applies_to ?? null,
        }
        entries = entries.map((item) =>
          item.id === published.id ? published : item
        )
        return response(published)
      }
      if (
        method === "DELETE" &&
        path === `/admin/organization-memory/entries/${entry.id}`
      ) {
        entries = entries.filter(({ id }) => id !== entry.id)
        return new Response(null, { status: 204 })
      }
      if (
        method === "POST" &&
        path === `/admin/organization-memory/proposals/${proposal.id}/review`
      ) {
        const reviewed: OrganizationMemoryProposal = {
          ...proposal,
          status: body.decision === "approve" ? "approved" : "rejected",
          reviewed_at: "2026-12-09T11:00:00.000Z",
          review_comment: body.comment ?? null,
        }
        proposals = proposals.map((item) =>
          item.id === reviewed.id ? reviewed : item
        )
        return response(reviewed)
      }
      throw new Error(`Unexpected request ${method} ${path}`)
    })
  )
  return writes
}

function renderPage({ admin = false }: { admin?: boolean } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <ThemeProvider>
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          {admin ? (
            <AdminOrganizationMemoryPage />
          ) : (
            <OrganizationMemorySettingsSection />
          )}
        </QueryClientProvider>
      </MemoryRouter>
    </ThemeProvider>
  )
  return userEvent.setup()
}

describe("organization memory", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN")
    setAccessToken("test-access-token")
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    setAccessToken(null)
  })

  it("lets members find published content and request an update with its base revision", async () => {
    const writes = mockRequests()
    const user = renderPage()
    expect(await screen.findByText("海川实验学校")).toHaveProperty(
      "tagName",
      "STRONG"
    )
    const search = screen.getByRole("textbox", { name: "搜索组织记忆" })
    await user.type(search, "校训")
    expect(screen.getByText("没有找到匹配的记忆")).toBeInTheDocument()
    await user.clear(search)

    await user.click(screen.getByRole("button", { name: "修改" }))
    const dialog = screen.getByRole("dialog", { name: "修改组织记忆" })
    expect(dialog).toHaveAccessibleDescription(
      "修改经管理员批准后，将替换当前生效的内容。"
    )
    const body = within(dialog).getByRole("textbox", { name: "记忆内容" })
    expect(body).toHaveValue(entry.body)
    await user.clear(body)
    await user.type(body, proposal.body)
    await user.click(within(dialog).getByRole("button", { name: "提交修改" }))
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(writes).toHaveBeenCalledWith(
      "POST",
      "/organization-memory/proposals",
      {
        title: entry.title,
        body: proposal.body,
        applies_to: entry.applies_to,
        entry_id: entry.id,
        base_revision_id: entry.revision_id,
      }
    )
    expect(screen.getByText("海川实验学校")).toBeInTheDocument()
    await user.click(screen.getByRole("tab", { name: "我的更新请求" }))
    expect(await screen.findByText("待审批")).toBeInTheDocument()
    expect(screen.getByText(proposal.body)).toBeInTheDocument()
  })

  it("validates a new request and submits it without an entry or base revision", async () => {
    const writes = mockRequests({ entries: [] })
    const user = renderPage()
    await user.click(await screen.findByRole("button", { name: "提议新增" }))
    const dialog = screen.getByRole("dialog", { name: "提议新增" })
    await user.click(within(dialog).getByRole("button", { name: "提交申请" }))
    expect(
      within(dialog).getByText("请检查标题、记忆内容和适用场景。")
    ).toBeInTheDocument()
    expect(writes).not.toHaveBeenCalled()
    await user.type(
      within(dialog).getByRole("textbox", { name: "标题" }),
      "校训"
    )
    await user.type(
      within(dialog).getByRole("textbox", { name: "记忆内容" }),
      "求真务实"
    )
    await user.click(within(dialog).getByRole("button", { name: "提交申请" }))
    await waitFor(() =>
      expect(writes).toHaveBeenCalledWith(
        "POST",
        "/organization-memory/proposals",
        {
          title: "校训",
          body: "求真务实",
          applies_to: null,
        }
      )
    )
  })

  it("shows the disabled state while keeping the member's own review feedback available", async () => {
    mockRequests({
      enabled: false,
      proposals: [
        {
          ...proposal,
          status: "rejected",
          review_comment: "请附正式通知。",
          reviewed_at: "2026-12-09T11:00:00.000Z",
        },
      ],
    })
    const user = renderPage()
    expect(await screen.findByRole("note")).toHaveTextContent("组织记忆已停用")
    expect(screen.queryByText("海川实验学校")).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "提议新增" })
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole("tab", { name: "我的更新请求" }))
    expect(await screen.findByText("请附正式通知。")).toBeInTheDocument()
    expect(screen.getByText("已驳回")).toBeInTheDocument()
    const header = screen
      .getByRole("heading", { name: proposal.title })
      .closest("header")
    if (!header) throw new Error("Expected a request header")
    expect(within(header).getByText("提交时间")).toBeInTheDocument()
    expect(within(header).getByText("审批时间")).toBeInTheDocument()
    expect(
      within(header)
        .getAllByRole("time")
        .map((time) => time.getAttribute("datetime"))
    ).toEqual([proposal.submitted_at, "2026-12-09T11:00:00.000Z"])
  })

  it.each(["pending", "rejected"] as const)(
    "immediately withdraws a %s update after confirmation and reveals reapply and delete",
    async (status) => {
      const writes = mockRequests({ proposals: [{ ...proposal, status }] })
      const user = renderPage()
      await user.click(screen.getByRole("tab", { name: "我的更新请求" }))
      await user.click(await screen.findByRole("button", { name: "撤回更新" }))
      const dialog = screen.getByRole("dialog", { name: "撤回更新" })
      const confirmation = i18n.t(
        "organizationMemory.withdrawUpdateConfirmation",
        { title: proposal.title }
      )
      expect(dialog).toHaveAccessibleDescription(confirmation)
      expect(writes).not.toHaveBeenCalled()
      await user.click(within(dialog).getByRole("button", { name: "确认撤回" }))
      expect(await screen.findByText("已撤回")).toBeVisible()
      expect(
        screen.queryByRole("dialog", { name: "撤回更新" })
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole("button", { name: "撤回更新" })
      ).not.toBeInTheDocument()
      expect(screen.getByRole("button", { name: "重新申请" })).toBeEnabled()
      expect(screen.getByRole("button", { name: "删除更新请求" })).toBeEnabled()
      expect(writes).toHaveBeenCalledWith(
        "POST",
        `/organization-memory/proposals/${proposal.id}/withdrawals`,
        undefined
      )
      await user.click(screen.getByRole("tab", { name: "已生效" }))
      expect(await screen.findByText("海川实验学校")).toBeVisible()
    }
  )

  it("groups a pending modification with the active version of the same memory", async () => {
    const approved: ListedProposal = {
      ...proposal,
      id: entry.revision_id,
      base_revision_id: null,
      body: "海川实验学校",
      status: "approved",
      submitted_at: "2026-12-09T08:30:00.000Z",
      reviewed_at: entry.published_at,
    }
    mockRequests({
      proposals: [{ ...proposal, title: "学校对外新称呼" }, approved],
    })
    const user = renderPage()
    await user.click(screen.getByRole("tab", { name: "我的更新请求" }))
    expect(
      await screen.findByRole("heading", { name: "学校对外新称呼" })
    ).toBeVisible()
    expect(screen.getAllByRole("listitem")).toHaveLength(1)
    expect(screen.getByText("批准后替换当前生效版本")).toBeVisible()
    expect(screen.queryByText(approved.body)).not.toBeInTheDocument()

    const otherRequests = screen.getByRole("button", {
      name: "同一记忆的其他请求",
    })
    expect(otherRequests).toHaveAttribute("aria-expanded", "false")
    await user.click(otherRequests)
    expect(await screen.findByText(approved.body)).toBeVisible()
    const earlierVersion = screen
      .getByRole("heading", { name: approved.title })
      .closest("li")
    if (!earlierVersion) throw new Error("Earlier request was not rendered")
    expect(within(earlierVersion).getByText("已生效")).toBeVisible()
    expect(
      within(earlierVersion).getByRole("button", { name: "申请撤回" })
    ).toBeEnabled()
  })

  it("keeps same-title proposals for different memories separate", async () => {
    mockRequests({
      proposals: [
        proposal,
        {
          ...proposal,
          id: "b01838f7-8939-4580-9c1f-91efcd8c8e6f",
          entry_id: "ce1aae82-6673-45e1-a200-e2829cc54c96",
        },
      ],
    })
    const user = renderPage()
    await user.click(screen.getByRole("tab", { name: "我的更新请求" }))
    expect(
      await screen.findAllByRole("heading", { name: proposal.title })
    ).toHaveLength(2)
    expect(
      screen.queryByRole("button", { name: "同一记忆的其他请求" })
    ).not.toBeInTheDocument()
  })

  it("dismisses the withdrawal confirmation without changing the update request", async () => {
    const writes = mockRequests({
      proposals: [{ ...proposal, status: "approved" }],
    })
    const user = renderPage()
    await user.click(screen.getByRole("tab", { name: "我的更新请求" }))
    await user.click(await screen.findByRole("button", { name: "申请撤回" }))
    const dialog = screen.getByRole("dialog", { name: "申请撤回" })
    await user.click(within(dialog).getByRole("button", { name: "取消" }))
    expect(
      screen.queryByRole("dialog", { name: "申请撤回" })
    ).not.toBeInTheDocument()
    expect(screen.getByText("已批准")).toBeVisible()
    expect(screen.getByRole("button", { name: "申请撤回" })).toBeEnabled()
    expect(writes).not.toHaveBeenCalled()
  })

  it("offers member deletion of an approved update only after an administrator approves withdrawal", async () => {
    const writes = mockRequests({
      entries: [{ ...entry, revision_id: proposal.id }],
      proposals: [{ ...proposal, status: "approved" }],
    })
    const member = renderPage()
    await member.click(screen.getByRole("tab", { name: "我的更新请求" }))
    const request = await screen.findByRole("button", { name: "申请撤回" })
    expect(
      screen.queryByRole("button", { name: "删除更新请求" })
    ).not.toBeInTheDocument()
    await member.click(request)
    const confirmation = screen.getByRole("dialog", { name: "申请撤回" })
    expect(confirmation).toHaveAccessibleDescription(
      `要申请撤回「${proposal.title}」的更新吗？管理员批准撤回后，你可以删除这条请求。`
    )
    await member.click(
      within(confirmation).getByRole("button", { name: "提交撤回申请" })
    )
    expect(await screen.findByText("撤回待审核")).toBeVisible()
    expect(
      screen.queryByRole("button", { name: "删除更新请求" })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "重新申请" })
    ).not.toBeInTheDocument()

    cleanup()
    const administrator = renderPage({ admin: true })
    await administrator.click(screen.getByRole("tab", { name: "待审核的更新" }))
    await administrator.click(
      await screen.findByRole("button", { name: "审核撤回申请" })
    )
    const review = screen.getByRole("dialog", { name: proposal.title })
    expect(review).toHaveAccessibleDescription(/恢复上一条有效版本/u)
    await administrator.click(
      within(review).getByRole("button", { name: "批准撤回" })
    )
    expect(await screen.findByText("没有待审批的申请")).toBeVisible()

    cleanup()
    const owner = renderPage()
    await owner.click(screen.getByRole("tab", { name: "我的更新请求" }))
    expect(await screen.findByText("已撤回")).toBeVisible()
    expect(screen.getByRole("button", { name: "删除更新请求" })).toBeEnabled()
    expect(writes).toHaveBeenCalledWith(
      "POST",
      `/admin/organization-memory/proposals/${proposal.id}/withdrawals/${withdrawal.id}/review`,
      { decision: "approve" }
    )
  })

  it.each([true, false])(
    "resubmits the withdrawn request into the same list row with a published entry: %s",
    async (published) => {
      const withdrawn = { ...withdrawal, status: "approved" as const }
      const writes = mockRequests({
        entries: published ? [entry] : [],
        proposals: [
          {
            ...proposal,
            status: "approved",
            base_revision_id: null,
            withdrawal: withdrawn,
          },
        ],
      })
      const user = renderPage()
      await user.click(screen.getByRole("tab", { name: "我的更新请求" }))
      const actions = within(
        await screen.findByRole("group", { name: i18n.t("common.actions") })
      )
      const reapply = actions.getByRole("button", { name: "重新申请" })
      const remove = actions.getByRole("button", { name: "删除更新请求" })
      expect(actions.getAllByRole("button")).toEqual([reapply, remove])
      await user.click(reapply)
      const dialog = within(screen.getByRole("dialog", { name: "重新申请" }))
      expect(dialog.getByRole("textbox", { name: "标题" })).toHaveValue(
        proposal.title
      )
      expect(dialog.getByRole("textbox", { name: "记忆内容" })).toHaveValue(
        proposal.body
      )
      expect(
        dialog.getByRole("textbox", { name: "适用场景（选填）" })
      ).toHaveValue(proposal.applies_to)
      expect(writes).not.toHaveBeenCalled()
      await user.click(dialog.getByRole("button", { name: "提交申请" }))
      expect(await screen.findByText("待审批")).toBeVisible()
      expect(screen.queryByText("已撤回")).not.toBeInTheDocument()
      expect(
        screen.getAllByRole("heading", { name: proposal.title })
      ).toHaveLength(1)
      expect(writes).toHaveBeenCalledWith(
        "POST",
        `/organization-memory/proposals/${proposal.id}/resubmit`,
        {
          title: proposal.title,
          body: proposal.body,
          applies_to: proposal.applies_to,
          ...(published && {
            entry_id: entry.id,
            base_revision_id: entry.revision_id,
          }),
        }
      )
    }
  )

  it("confirms member deletion of a withdrawn request even when memory is disabled", async () => {
    const writes = mockRequests({
      enabled: false,
      proposals: [
        { ...proposal, withdrawal: { ...withdrawal, status: "approved" } },
      ],
    })
    const user = renderPage()
    await user.click(screen.getByRole("tab", { name: "我的更新请求" }))
    await user.click(
      await screen.findByRole("button", { name: "删除更新请求" })
    )
    const dialog = within(
      screen.getByRole("alertdialog", { name: "删除更新请求" })
    )
    expect(writes).not.toHaveBeenCalled()
    await user.click(dialog.getByRole("button", { name: "删除" }))
    expect(await screen.findByText("你还没有提交过申请")).toBeVisible()
    expect(writes).toHaveBeenCalledWith(
      "DELETE",
      `/organization-memory/proposals/${proposal.id}`,
      undefined
    )
    expect(
      screen.queryByRole("button", { name: "重新申请" })
    ).not.toBeInTheDocument()
  })

  it("lets a member finish an earlier pending withdrawal without administrator review", async () => {
    const writes = mockRequests({
      proposals: [{ ...proposal, withdrawal }],
    })
    const user = renderPage()
    await user.click(screen.getByRole("tab", { name: "我的更新请求" }))
    await user.click(await screen.findByRole("button", { name: "撤回更新" }))
    const dialog = within(screen.getByRole("dialog", { name: "撤回更新" }))
    await user.click(dialog.getByRole("button", { name: "确认撤回" }))
    expect(await screen.findByText("已撤回")).toBeVisible()
    expect(writes).toHaveBeenCalledWith(
      "POST",
      `/organization-memory/proposals/${proposal.id}/withdrawals`,
      undefined
    )
  })

  it("shows an icon-only delete button with a tooltip for a withdrawn request in administrator history", async () => {
    const writes = mockRequests({
      proposals: [
        {
          ...proposal,
          status: "approved",
          withdrawal: { ...withdrawal, status: "approved" },
        },
      ],
    })
    const user = renderPage({ admin: true })
    await user.click(screen.getByRole("tab", { name: "全部更新请求" }))
    expect(await screen.findByText("已撤回")).toBeVisible()
    const deleteButton = screen.getByRole("button", { name: "删除更新请求" })
    expect(deleteButton).toHaveTextContent(/^$/u)
    await user.hover(deleteButton)
    expect(await screen.findByRole("tooltip")).toHaveTextContent("删除更新请求")
    await user.click(deleteButton)
    const confirmation = within(
      screen.getByRole("alertdialog", { name: "删除更新请求" })
    )
    expect(writes).not.toHaveBeenCalled()
    await user.click(confirmation.getByRole("button", { name: "删除" }))
    expect(await screen.findByText("还没有更新请求")).toBeVisible()
    expect(writes).toHaveBeenCalledWith(
      "DELETE",
      `/admin/organization-memory/proposals/${proposal.id}`,
      undefined
    )
  })

  it("groups edit and delete for administrator-created entries and confirms before deleting", async () => {
    const other = {
      ...entry,
      id: "b01838f7-8939-4580-9c1f-91efcd8c8e6f",
      title: "部门名称",
    }
    const writes = mockRequests({
      entries: [entry, other],
      deletableEntryIds: [entry.id],
    })
    const user = renderPage({ admin: true })
    const row = within(await screen.findByRole("region", { name: entry.title }))
    const actions = within(
      row.getByRole("group", { name: i18n.t("common.actions") })
    )
    const edit = actions.getByRole("button", { name: "编辑" })
    const remove = actions.getByRole("button", { name: "删除记忆" })
    expect(actions.getAllByRole("button")).toEqual([edit, remove])
    expect(
      within(screen.getByRole("region", { name: other.title })).queryByRole(
        "button",
        { name: "删除记忆" }
      )
    ).not.toBeInTheDocument()
    await user.click(remove)
    let dialog = within(screen.getByRole("alertdialog", { name: "删除记忆" }))
    await user.click(dialog.getByRole("button", { name: "取消" }))
    expect(writes).not.toHaveBeenCalled()
    await user.click(remove)
    dialog = within(screen.getByRole("alertdialog", { name: "删除记忆" }))
    await user.click(dialog.getByRole("button", { name: "删除" }))
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: entry.title })
      ).not.toBeInTheDocument()
    )
    expect(writes).toHaveBeenCalledExactlyOnceWith(
      "DELETE",
      `/admin/organization-memory/entries/${entry.id}`,
      undefined
    )
    expect(screen.getByRole("region", { name: other.title })).toBeVisible()
  })

  it("shows only the proposed content when reviewing a new memory", async () => {
    const newProposal = { ...proposal, entry_id: null, base_revision_id: null }
    const writes = mockRequests({ proposals: [newProposal] })
    const user = renderPage({ admin: true })
    await user.click(screen.getByRole("tab", { name: "待审核的更新" }))
    await user.click(
      await screen.findByRole("button", { name: "审核更新请求" })
    )
    const dialog = within(
      screen.getByRole("dialog", { name: newProposal.title })
    )
    expect(dialog.getByText("新增记忆申请")).toBeVisible()
    expect(dialog.getByText(newProposal.body)).toBeVisible()
    expect(dialog.queryByText("当前内容")).not.toBeInTheDocument()
    expect(
      dialog.getByRole("textbox", { name: "审批意见（选填）" })
    ).not.toBeRequired()
    await user.click(dialog.getByRole("button", { name: "批准" }))
    expect(await screen.findByText("没有待审批的申请")).toBeInTheDocument()
    expect(writes).toHaveBeenCalledWith(
      "POST",
      `/admin/organization-memory/proposals/${proposal.id}/review`,
      { decision: "approve" }
    )
  })

  it("lets administrators prepare an edit while disabled and enable it for the organization", async () => {
    const writes = mockRequests({ enabled: false })
    const user = renderPage({ admin: true })
    const edit = await screen.findByRole("button", { name: "编辑" })
    const toggle = screen.getByRole("switch", { name: "启用组织记忆" })
    expect(toggle).not.toBeChecked()
    await user.click(edit)
    const dialog = screen.getByRole("dialog", { name: "编辑记忆" })
    const body = within(dialog).getByRole("textbox", { name: "记忆内容" })
    await user.clear(body)
    await user.type(body, "海川中学")
    await user.click(within(dialog).getByRole("button", { name: "发布" }))
    expect(await screen.findByText("海川中学")).toBeInTheDocument()
    expect(writes).toHaveBeenCalledWith(
      "POST",
      "/admin/organization-memory/entries",
      {
        title: entry.title,
        body: "海川中学",
        applies_to: entry.applies_to,
        entry_id: entry.id,
        base_revision_id: entry.revision_id,
      }
    )
    await user.click(toggle)
    await waitFor(() => expect(toggle).toBeChecked())
    expect(writes).toHaveBeenCalledWith(
      "PATCH",
      "/admin/organization-memory/settings",
      { enabled: true }
    )
  })

  it("compares current and proposed values before publishing an approved request", async () => {
    const writes = mockRequests({ enabled: false, proposals: [proposal] })
    const user = renderPage({ admin: true })
    await user.click(screen.getByRole("tab", { name: "待审核的更新" }))
    await user.click(
      await screen.findByRole("button", { name: "审核更新请求" })
    )
    const dialog = screen.getByRole("dialog", { name: proposal.title })
    expect(within(dialog).getByText("修改记忆申请")).toBeInTheDocument()
    expect(within(dialog).getByText("当前内容")).toBeInTheDocument()
    expect(within(dialog).getByText("海川实验学校")).toBeInTheDocument()
    expect(within(dialog).getByText("申请内容")).toBeInTheDocument()
    expect(within(dialog).getByText("海川学校")).toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "批准" }))
    expect(await screen.findByText("没有待审批的申请")).toBeInTheDocument()
    expect(writes).toHaveBeenCalledWith(
      "POST",
      `/admin/organization-memory/proposals/${proposal.id}/review`,
      { decision: "approve" }
    )
  })

  it("prevents approval of a superseded request and permits rejection with comments", async () => {
    const writes = mockRequests({
      proposals: [{ ...proposal, base_revision_id: proposal.id }],
    })
    const user = renderPage({ admin: true })
    await user.click(screen.getByRole("tab", { name: "待审核的更新" }))
    await user.click(
      await screen.findByRole("button", { name: "审核更新请求" })
    )
    const dialog = screen.getByRole("dialog", { name: proposal.title })
    expect(
      within(dialog).getByText(/这条记忆在提交后已更新/u)
    ).toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: "批准" })).toBeDisabled()
    await user.type(
      within(dialog).getByRole("textbox", { name: "审批意见（选填）" }),
      "请按最新版本重提。"
    )
    await user.click(within(dialog).getByRole("button", { name: "驳回" }))
    expect(await screen.findByText("没有待审批的申请")).toBeInTheDocument()
    expect(writes).toHaveBeenCalledWith(
      "POST",
      `/admin/organization-memory/proposals/${proposal.id}/review`,
      {
        decision: "reject",
        comment: "请按最新版本重提。",
      }
    )
  })

  it.each(supportedLanguages)(
    "registers all organization memory messages in %s",
    (locale) => {
      const expected = organizationMemoryMessages[locale]
      expect(Object.keys(expected).sort()).toEqual(
        Object.keys(organizationMemoryMessages["zh-CN"]).sort()
      )
      for (const [key, value] of Object.entries(expected)) {
        expect(
          i18n.getResource(locale, "translation", `organizationMemory.${key}`)
        ).toBe(value)
      }
      const t = i18n.getFixedT(locale)
      expect(
        t("organizationMemory.withdrawUpdateConfirmation", {
          title: proposal.title,
        })
      ).toContain(proposal.title)
      expect(
        t("organizationMemory.withdrawApprovedConfirmation", {
          title: proposal.title,
        })
      ).toContain(proposal.title)
    }
  )

  it("falls back to Chinese when the requested locale is unavailable", () => {
    expect(i18n.getFixedT("de-DE")("organizationMemory.title")).toBe("组织记忆")
    expect(i18n.getFixedT("de-DE")("settings.memory")).toBe("个人记忆")
  })

  it.each([
    ["zh-CN", "个人记忆"],
    ["en-US", "Personal memory"],
    ["es-ES", "Memoria personal"],
    ["pt-BR", "Memória pessoal"],
    ["fr-FR", "Mémoire personnelle"],
    ["ja-JP", "個人メモリ"],
  ])("labels personal memory separately in %s", (locale, label) => {
    const t = i18n.getFixedT(locale)
    expect(t("settings.memory")).toBe(label)
    expect(t("organizationMemory.title")).not.toBe(label)
  })
})
