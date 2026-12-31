import { createAxeBuilder } from "./support/axe"
import { expect, test, type Page, type Route } from "@playwright/test"
import { readFile, writeFile } from "node:fs/promises"
import dayjs from "dayjs"
import { jsPDF } from "jspdf"
import JSZip from "jszip"
import {
  DESKTOP_HANDOFF_PATH,
  desktopHandoffFollowupSchema,
  type DesktopHandoffTask,
  type BrowserPanelRequest,
  updateVoiceTranscriptionSettingsSchema,
  voiceTranscriptionProviderDefinitions,
  type PublicKnowledgeCitation,
  type RichOutput,
} from "@linksense/shared"
import { expectPopupPadding } from "./support/popup-padding"
import { createScannedPdfFixture } from "./support/scanned-pdf-fixture"
import {
  richOutputExpansionMarkdown,
  richOutputFixtureMarkdown,
  richOutputReadingMarkdown,
  richOutputResourceFiles,
  richOutputResourceMarkdown,
} from "./support/rich-output-fixture"
import type { Conversation, ConversationFile } from "../src/api/contracts"
import { agentRuntimeFixture } from "../src/features/admin/agent-runtime-fixture"

import {
  createE2EAuthSession,
  E2E_ADMIN as ADMIN,
} from "./support/auth-fixture"

const NOW = "2026-07-11T08:00:00.000Z"
const AUDIT_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36"
const HEALTH_STATUS = {
  status: "unavailable",
  overall_status: "unavailable",
  readiness: "unready",
  checked_at: NOW,
  running_turn_count: 1,
  app_server_process_count: 2,
  concurrency_limit: 5,
  components: {
    api: { status: "available", checked_at: NOW, reason_code: null },
    database: { status: "available", checked_at: NOW, reason_code: null },
    runner: { status: "available", checked_at: NOW, reason_code: null },
    workspace: { status: "available", checked_at: NOW, reason_code: null },
    minio: {
      status: "unavailable",
      checked_at: NOW,
      reason_code: "MINIO_UNAVAILABLE",
    },
    codex_app_server: {
      status: "available",
      checked_at: NOW,
      reason_code: null,
    },
    codex_home: { status: "available", checked_at: NOW, reason_code: null },
    codex_home_root: {
      status: "available",
      checked_at: NOW,
      reason_code: null,
    },
  },
}

test.beforeEach(async ({ page }) => {
  await mockApi(page)
})

test("desktop handoff returns after sign-in and fits narrow and wide browsers", async ({
  page,
}) => {
  const task: DesktopHandoffTask = {
    id: "30000000-0000-4000-8000-000000000001",
    title: "整理选中文件夹",
    device_name: "Project".repeat(16),
    status: "interrupted",
    online: true,
    updated_at: NOW,
  }
  let synced = false
  let signedIn = false
  let anonymousRequests = 0
  const followups: string[] = []
  const tasks = `**${DESKTOP_HANDOFF_PATH}/tasks`
  await mockTaskHomeApi(page, "Long model name ".repeat(4).trim())
  await page.route("**/api/v1/auth/refresh", (route) =>
    signedIn
      ? ok(route, createE2EAuthSession())
      : route.fulfill({
          status: 401,
          json: { success: false, error_code: "AUTH_SESSION_EXPIRED" },
        })
  )
  await page.route("**/api/v1/auth/login", (route) => {
    signedIn = true
    return ok(route, createE2EAuthSession())
  })
  await page.route(tasks, (route) => {
    if (!signedIn) anonymousRequests++
    return ok(route, { items: synced ? [task] : [] })
  })
  await page.route(`${tasks}/${task.id}`, (route) =>
    ok(route, {
      ...task,
      history_truncated: false,
      messages: [{ id: "initial", role: "user", text: "先列出文件" }],
    })
  )
  await page.route(`${tasks}/${task.id}/events`, (route) =>
    route.fulfill({ contentType: "text/event-stream", body: ": connected\n\n" })
  )
  await page.route(`${tasks}/${task.id}/messages`, (route) => {
    expect(route.request().method()).toBe("POST")
    const { request_id, text } = desktopHandoffFollowupSchema.parse(
      route.request().postDataJSON()
    )
    followups.push(text)
    task.status = "running"
    return ok(route, { request_id, status: "accepted" })
  })

  await page.setViewportSize({ width: 320, height: 568 })
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.goto("/desktop-tasks")
  await expect(page).toHaveURL(/\/login$/u)
  await expectNoHorizontalOverflow(page)
  await page.getByLabel(/^邮箱\s*\*?$/u).fill(ADMIN.email)
  await page.getByLabel(/^密码\s*\*?$/u).fill("test-password")
  await page.getByRole("button", { name: "登录", exact: true }).click()
  await expect(page).toHaveURL(/\/desktop-tasks$/u)
  await expect(page.getByText("没有已同步的本机任务")).toBeVisible()
  expect(anonymousRequests).toBe(0)
  await page.getByRole("button", { name: "打开导航" }).click()
  const localTasks = page.getByRole("link", { name: "本机任务", exact: true })
  await localTasks.click()
  await expect(localTasks).toBeHidden()

  synced = true
  await page.reload()
  await page
    .getByRole("main")
    .getByRole("link", { name: /整理选中文件夹/u })
    .click()
  await expect(page.getByText("先列出文件")).toBeVisible()
  const prompt = page.getByRole("textbox", { name: "续聊消息" })
  const send = page.getByRole("button", { name: "发送", exact: true })
  await prompt.fill("继续整理")
  await expect(send).toBeEnabled()
  await expect(send).toBeInViewport({ ratio: 1 })
  await expect(
    page.getByRole("link", { name: "Powered by LinkSense" })
  ).toBeInViewport({ ratio: 1 })
  await expectNoHorizontalOverflow(page)
  const { violations } = await createAxeBuilder(page).include("main").analyze()
  expect(violations).toEqual([])
  await send.click()
  await expect(page.getByText("原电脑已接收消息。")).toBeVisible()
  await expect(page.getByText("运行中", { exact: true })).toBeVisible()
  await expect(prompt).toHaveValue("")
  await prompt.fill("等待完成")
  await expect(send).toBeDisabled()

  task.status = "interrupted"
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.reload()
  await expect(page.getByText("已中断", { exact: true })).toBeVisible()
  await prompt.fill("继续处理剩下的文件")
  await expect(send).toBeInViewport()
  await expectNoHorizontalOverflow(page)
  await send.click()
  await expect(page.getByText("原电脑已接收消息。")).toBeVisible()
  expect(followups).toEqual(["继续整理", "继续处理剩下的文件"])
})

test("goal-based application creation stays accessible on desktop and mobile", async ({
  page,
}) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await page.goto("/capabilities?section=application")
    await page
      .getByRole("button", { name: "创建应用", exact: true })
      .first()
      .click()
    await page
      .getByRole("dialog", { name: "创建应用", exact: true })
      .getByRole("button", { name: "用对话创建应用", exact: true })
      .click()
    const dialog = page.getByRole("dialog", {
      name: "用对话创建应用",
      exact: true,
    })
    await expect(dialog).toBeVisible()
    const goal = dialog.getByRole("textbox", { name: "你想实现什么？" })
    await expect(goal).toBeFocused()
    await expect(dialog.getByRole("textbox")).toHaveCount(1)
    await expect(dialog.getByRole("checkbox")).toHaveCount(0)
    await goal.fill("我想做一个喝水助手，先看页面，提醒稍后决定。")
    await expect(dialog.getByRole("button", { name: "开始对话" })).toBeEnabled()
    // Audit settled colors after entrance and disabled-opacity transitions.
    await dialog.evaluate(async (element) => {
      await Promise.allSettled(
        element
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished)
      )
    })
    await expectNoHorizontalOverflow(page)
    expect(
      (await createAxeBuilder(page).include('[role="dialog"]').analyze())
        .violations
    ).toEqual([])
    await page.screenshot({
      path: test.info().outputPath(`goal-creation-${width}.png`),
      animations: "disabled",
    })
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
  }
})

for (const entry of ["new", "existing"] as const) {
  test(`ordinary ${entry} conversation accepts application creation without choosing a builder`, async ({
    page,
  }) => {
    const conversationId = "20000000-0000-4000-8000-000000000001"
    await mockTaskHomeApi(page)
    await page.route(
      `**/api/v1/conversations/${conversationId}/model-preference`,
      (route) =>
        ok(route, {
          configured: true,
          models: [
            {
              id: "gpt-5.6-terra",
              display_name: "GPT-5.6 Terra",
              enabled: true,
              supported_reasoning_efforts: ["medium"],
              default_reasoning_effort: "medium",
            },
          ],
          default_model: "gpt-5.6-terra",
          selected_model: "gpt-5.6-terra",
          selected_reasoning_effort: "medium",
        })
    )
    const requests: Record<string, unknown>[] = []
    await page.route("**/api/v1/conversations", async (route) => {
      if (route.request().method() !== "POST") return route.fallback()
      return ok(route, {
        id: conversationId,
        title: "喝水助手",
        archive_status: "active",
        project_id: null,
        updated_at: NOW,
      })
    })
    await page.route(
      `**/api/v1/conversations/${conversationId}/turns`,
      async (route) => {
        requests.push(route.request().postDataJSON() as Record<string, unknown>)
        return ok(route, {
          turn_id: "60000000-0000-4000-8000-000000000001",
          accepted: true,
          status: "starting",
        })
      }
    )
    await page.goto(
      entry === "new"
        ? "/conversations/new"
        : `/conversations/${conversationId}`
    )
    const input = page.getByRole("textbox", { name: "任务输入框" })
    await expect(input).toBeVisible()
    const dismissNotifications = page.getByRole("button", {
      name: "暂时不用",
      exact: true,
    })
    if (await dismissNotifications.isVisible())
      await dismissNotifications.click()
    await input.fill("做一个喝水提醒小助手，先看效果，不要公开发布。")
    await page.getByRole("button", { name: "发送", exact: true }).click()
    await expect.poll(() => requests.length).toBe(1)
    expect(requests[0]?.input_text).toBe(
      "做一个喝水提醒小助手，先看效果，不要公开发布。"
    )
    expect(requests[0]?.priority_capability_ids ?? []).toEqual([])
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(page).toHaveURL(
      new RegExp(`/conversations/${conversationId}$`)
    )
  })
}

test.describe("sidebar project action layout", () => {
  test.use({ hasTouch: true })

  test("keeps long project titles and running indicators clear of both touch actions", async ({
    page,
  }) => {
    const projectId = "80000000-0000-4000-8000-000000000001"
    const projectName = "需要完整保留操作入口的超长项目名称和说明"
    const task = {
      id: "20000000-0000-4000-8000-000000000001",
      title: "运行中的项目任务",
      archive_status: "active",
      project_id: projectId,
      execution_status: "running",
      updated_at: NOW,
    }
    await mockTaskHomeApi(page)
    await page.route("**/api/v1/projects", (route) =>
      ok(route, [
        {
          id: projectId,
          name: projectName,
          icon: "folder",
          color: "default",
          created_at: NOW,
          updated_at: NOW,
        },
      ])
    )
    await page.route("**/api/v1/conversations?**", (route) =>
      ok(route, { items: [task], next_cursor: null })
    )
    await page.route(`**/api/v1/conversations/${task.id}`, (route) =>
      ok(route, {
        conversation: task,
        messages: [],
        turns: [{ id: "running-project-turn", status: "running" }],
        pending_requests: [],
        files: [],
        events: [],
        activities: [],
      })
    )
    await page.goto("/conversations/new")
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(
      true
    )
    const folder = page.getByRole("button", { name: projectName, exact: true })
    const title = folder.locator("span.truncate")
    const more = page.getByRole("button", {
      name: `${projectName}的更多操作`,
    })
    const create = page.getByRole("button", {
      name: `在项目“${projectName}”中新建任务`,
    })
    await expect(folder).toBeVisible()
    await expect(create).toBeVisible()
    const titleBounds = await title.boundingBox()
    const moreBounds = await more.boundingBox()
    expect(titleBounds!.x + titleBounds!.width).toBeLessThanOrEqual(
      moreBounds!.x
    )

    await folder.tap()
    const running = folder
      .locator("..")
      .getByRole("status", { name: "执行中", exact: true })
    await expect(running).toBeVisible()
    await expect(running).toHaveCSS("opacity", "1")
    const runningBounds = await running.boundingBox()
    const collapsedTitleBounds = await title.boundingBox()
    expect(runningBounds!.x + runningBounds!.width).toBeLessThanOrEqual(
      moreBounds!.x
    )
    expect(
      collapsedTitleBounds!.x + collapsedTitleBounds!.width
    ).toBeLessThanOrEqual(runningBounds!.x)
  })
})

async function openRichOutputConversation(
  page: Page,
  content = richOutputFixtureMarkdown,
  files: readonly ConversationFile[] = [],
  citations?: readonly PublicKnowledgeCitation[]
) {
  const conversationId = "20000000-0000-4000-8000-000000000001"
  await page.route(`**/api/v1/conversations/${conversationId}`, (route) =>
    ok(route, {
      conversation: {
        id: conversationId,
        title: "富内容测试",
        archive_status: "active",
        project_id: null,
        execution_status: "completed",
        updated_at: NOW,
      },
      draft: null,
      messages: [
        {
          id: "rich-output-answer",
          role: "assistant",
          turn_id: "rich-turn",
          phase: "final_answer",
          content,
          knowledge_citations: citations,
          created_at: NOW,
        },
      ],
      turns: [
        {
          id: "rich-turn",
          status: "completed",
          started_at: NOW,
          completed_at: NOW,
        },
      ],
      pending_requests: [],
      files,
      events: [],
      activities: [],
    })
  )
  await page.goto(`/conversations/${conversationId}`)
}

for (const [width, theme] of [
  [1440, "light"],
  [390, "dark"],
] as const) {
  test(`rich AI output opens a recorded evidence source by keyboard at ${width}px`, async ({
    page,
  }, testInfo) => {
    const prose = "先用小范围试点验证流程，再评估扩大覆盖范围。"
    const citation: PublicKnowledgeCitation = {
      citation_id: "40000000-0000-4000-8000-000000000081",
      citation_no: 1,
      summary: {
        knowledge_base_name: "实施资料库",
        document_name: "试点管理手册.pdf",
        title_path: ["实施计划", "试点要求"],
        page_numbers: [2, 4],
      },
      anchors: [{ occurrence_no: 1, after_offset_utf16: prose.length }],
    }
    const output: RichOutput = {
      version: 1,
      summary: prose,
      spec: {
        root: "result",
        elements: {
          result: {
            type: "Panel",
            props: { title: "试点建议" },
            children: ["evidence"],
          },
          evidence: {
            type: "Evidence",
            props: {
              title: "查看试点依据",
              detail: "先验证核心流程，扩大覆盖范围前须另行评估。",
              citations: [1, 99],
            },
          },
        },
      },
    }
    await page.addInitScript(
      (mode) => localStorage.setItem("linksense.theme", mode),
      theme
    )
    await page.setViewportSize({ width, height: 900 })
    await page.route("**/api/v1/knowledge-bases/search-capability", (route) =>
      ok(route, { status: "available", reason_code: null, checked_at: NOW })
    )
    const previewPath = `/knowledge-citations/${citation.citation_id}`
    let requestedPreview = false
    await page.route(`**/api/v1${previewPath}`, (route) => {
      requestedPreview = true
      return ok(route, {
        status: "available",
        citation_id: citation.citation_id,
        citation_no: citation.citation_no,
        summary: citation.summary,
        parent_excerpt: "试点通过后，须重新评估全团队推广成本。",
        original: { supported: false, renderer: null },
      })
    })
    await page.route(`**/api/v1${previewPath}/events`, (route) =>
      route.fulfill({
        contentType: "text/event-stream",
        body: ": keepalive\n\n",
      })
    )
    await openRichOutputConversation(
      page,
      `${prose}\n\n\`\`\`json-render\n${JSON.stringify(output)}\n\`\`\``,
      [],
      [citation]
    )
    await page.getByRole("button", { name: "关闭会话侧栏" }).click()

    const result = page.getByTestId("assistant-rich-output")
    const disclosure = result.getByRole("button", { name: "查看试点依据" })
    const source = result.getByRole("link", { name: /试点管理手册\.pdf/u })
    await expect(source).toHaveCount(0)
    await disclosure.focus()
    await page.keyboard.press("Enter")
    await expect(source).toBeVisible()
    await expect(source).toHaveAccessibleDescription(
      "实施计划 / 试点要求 · 第 2, 4 页"
    )
    await expect(result.getByRole("link")).toHaveCount(1)
    expect(requestedPreview).toBe(false)
    await page.keyboard.press("Tab")
    await expect(source).toBeFocused()
    expect(
      await result.evaluate(
        (element) => element.scrollWidth <= element.clientWidth
      )
    ).toBe(true)
    const { violations } = await createAxeBuilder(page)
      .include('[data-testid="assistant-rich-output"]')
      .analyze()
    expect(violations).toEqual([])
    await result.screenshot({
      path: testInfo.outputPath("rich-output-evidence.png"),
    })
    await page.keyboard.press("Enter")
    await expect(page).toHaveURL(new RegExp(`${previewPath}$`, "u"))
    await expect(
      page.getByRole("heading", { name: "试点管理手册.pdf" })
    ).toBeVisible()
    await expect(
      page.getByText("试点通过后，须重新评估全团队推广成本。")
    ).toBeVisible()
    expect(requestedPreview).toBe(true)
  })
}

async function mockRichOutputResources(page: Page) {
  const conversationId = "20000000-0000-4000-8000-000000000001"
  await page.route("**/rich-gallery-preview.png", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64"
      ),
    })
  )
  await page.route(
    `**/api/v1/conversations/${conversationId}/files/*/preview`,
    (route) =>
      ok(route, {
        url: "http://127.0.0.1:4173/rich-gallery-preview.png",
        expires_at: "2099-07-14T10:49:00.000Z",
        filename: "design-a.png",
      })
  )
  await page.route(
    `**/api/v1/conversations/${conversationId}/files/*/content`,
    (route) =>
      route.fulfill({
        contentType: "text/plain",
        body: "Rich output file preview.",
      })
  )
  await page.route(
    `**/api/v1/conversations/${conversationId}/files/*/download`,
    (route) =>
      route.fulfill({
        contentType: "text/plain",
        body: "Rich output file preview.",
      })
  )
}

for (const [width, theme] of [
  [1440, "light"],
  [390, "light"],
  [1440, "dark"],
] as const) {
  test(`rich AI output previews and downloads authorized resources at ${width}px in ${theme} mode`, async ({
    page,
  }, testInfo) => {
    await page.addInitScript(
      (mode) => localStorage.setItem("linksense.theme", mode),
      theme
    )
    await page.setViewportSize({ width, height: 1000 })
    await mockRichOutputResources(page)
    const fileRequests: string[] = []
    page.on("request", (request) => {
      if (request.url().includes("/files/")) fileRequests.push(request.url())
    })
    await openRichOutputConversation(
      page,
      richOutputResourceMarkdown,
      richOutputResourceFiles
    )
    const answer = page.getByRole("article", { name: "助手回复" })
    const result = page.getByTestId("assistant-rich-output")
    await expect(result).toBeVisible()
    await page.getByRole("button", { name: "关闭会话侧栏" }).click()
    await result
      .getByRole("figure")
      .filter({ hasText: "设计方案 A" })
      .scrollIntoViewIfNeeded()
    const preview = result.getByRole("button", { name: "预览图片 设计方案 A" })
    await expect(preview).toBeEnabled()
    await expect(
      result.getByText("此文件不可用，可能已被移除或无权访问。")
    ).toBeVisible()
    await expect(
      answer.getByRole("button", { name: "下载 design-a.png", exact: true })
    ).toHaveCount(1)
    await expect(
      answer.getByRole("button", { name: "下载 analysis.txt", exact: true })
    ).toHaveCount(1)
    await preview.focus()
    await preview.press("Enter")
    await expect(page.getByRole("dialog")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(preview).toBeFocused()

    const download = page.waitForEvent("download")
    await result
      .getByRole("button", { name: "下载 analysis.txt", exact: true })
      .click()
    expect((await download).suggestedFilename()).toBe("analysis.txt")
    await result
      .getByRole("button", { name: /预览文件 analysis\.txt/u })
      .click()
    const documentPreview = page.getByLabel("预览文档 analysis.txt", {
      exact: true,
    })
    await expect(documentPreview).toBeVisible()
    await expect(documentPreview).toContainText("Rich output file preview.")
    await documentPreview
      .getByRole("button", { name: "关闭文档预览", exact: true })
      .click()
    expect(fileRequests.some((url) => url.includes("000000000073"))).toBe(false)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true)
    const { violations } = await createAxeBuilder(page)
      .include('[data-testid="assistant-rich-output"]')
      .analyze()
    expect(violations).toEqual([])
    await page.screenshot({
      path: testInfo.outputPath("rich-output-resources.png"),
    })
  })
}

test("rich AI output preserves automatic resource access when its renderer cannot load", async ({
  page,
}) => {
  await mockRichOutputResources(page)
  await page.route("**/assets/assistant-rich-output-renderer-*.js", (route) =>
    route.abort()
  )
  await openRichOutputConversation(
    page,
    richOutputResourceMarkdown,
    richOutputResourceFiles
  )
  await expect(
    page.getByText("此结果暂时无法展示。你仍可阅读回答正文。")
  ).toBeVisible()
  await expect(
    page
      .getByRole("article", { name: "助手回复" })
      .getByRole("button", { name: "下载 analysis.txt", exact: true })
  ).toBeEnabled()
  await expect(page.getByText(/已移除的候选/)).toBeVisible()
})

for (const [width, theme] of [
  [1440, "light"],
  [390, "light"],
  [1440, "dark"],
] as const) {
  test(`rich AI output supports local interactions at ${width}px in ${theme} mode`, async ({
    page,
  }) => {
    await page.addInitScript(
      (mode) => localStorage.setItem("linksense.theme", mode),
      theme
    )
    await page.setViewportSize({ width, height: 1000 })
    await openRichOutputConversation(page)
    const result = page.getByTestId("assistant-rich-output")
    await expect(result).toBeVisible()
    await expect(
      result.locator(".recharts-bar-rectangle").first()
    ).toBeAttached()
    await result.getByRole("button", { name: "查看分析依据" }).click()
    await expect(result.getByText(/三个团队的数据分别为/)).toBeVisible()
    await result.getByRole("radio", { name: "完整建设" }).click()
    await expect(
      result.getByText("在需求清晰后统一建设完整流程。")
    ).toBeVisible()
    await result.getByRole("button", { name: "数据表", exact: true }).click()
    await expect(result.getByRole("table", { name: "团队数据" })).toBeVisible()
    await result.getByRole("button", { name: "数值 (项)" }).click()
    await expect(result.locator("th[aria-sort=ascending]")).toHaveText(
      "数值 (项)"
    )
    await expect(result.getByText("暂无数据", { exact: true })).toBeVisible()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true)
    const { violations } = await createAxeBuilder(page)
      .include('[data-testid="assistant-rich-output"]')
      .analyze()
    expect(violations).toEqual([])
  })
}

for (const [width, input] of [
  [1440, "pointer"],
  [390, "keyboard"],
] as const) {
  test(`rich AI output preserves scroll position on radio selection by ${input} at ${width}px`, async ({
    page,
  }) => {
    await page.addInitScript((userId) => {
      sessionStorage.setItem(
        `linksense.browserNotifications.promptDismissed:${userId}`,
        "true"
      )
    }, ADMIN.id)
    await page.setViewportSize({ width, height: 1200 })
    const context = "用于滚动测试的上下文段落。\n\n".repeat(25)
    await openRichOutputConversation(
      page,
      `${context}${richOutputFixtureMarkdown}`
    )
    const result = page.getByTestId("assistant-rich-output")
    const selection = result.getByRole("radiogroup", { name: "比较实施方式" })
    await expect(selection).toBeInViewport({ ratio: 1 })
    const scroll = page.locator(".conversation-scroll")
    await expect
      .poll(() =>
        scroll.evaluate(
          (viewport) =>
            viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop
        )
      )
      .toBeLessThanOrEqual(1)
    const { scrollTop, scrollHeight } = await scroll.evaluate((viewport) => ({
      scrollTop: viewport.scrollTop,
      scrollHeight: viewport.scrollHeight,
    }))
    expect(scrollTop).toBeGreaterThan(100)

    if (input === "pointer") {
      await selection.getByText("完整建设", { exact: true }).click()
    } else {
      await selection
        .getByRole("radio", { name: "先做验证" })
        .press("ArrowRight")
    }
    const selectedRadio = selection.getByRole("radio", { name: "完整建设" })
    await expect(selectedRadio).toBeChecked()
    await expect(selectedRadio).toBeFocused()
    await expect
      .poll(() => scroll.evaluate((viewport) => viewport.scrollHeight))
      .toBeGreaterThan(scrollHeight)
    await expect
      .poll(async () =>
        Math.abs(
          (await scroll.evaluate((viewport) => viewport.scrollTop)) - scrollTop
        )
      )
      .toBeLessThanOrEqual(1)
  })
}

for (const [width, theme] of [
  [1440, "light"],
  [390, "dark"],
] as const) {
  test(`rich AI output expands common content and filters data at ${width}px in ${theme} mode`, async ({
    page,
  }, testInfo) => {
    await page.addInitScript((mode) => {
      localStorage.setItem("linksense.theme", mode)
      localStorage.setItem("linksense.taskOverviewOpen", "false")
    }, theme)
    await page.setViewportSize({ width, height: 1000 })
    await openRichOutputConversation(page, richOutputExpansionMarkdown)
    const result = page.getByTestId("assistant-rich-output")
    await expect(result.getByRole("region", { name: "关键信息" })).toBeVisible()
    if (width === 1440) {
      expect(
        await result.evaluate(
          (element) => element.getBoundingClientRect().width
        )
      ).toBeGreaterThan(600)
    }
    const timeline = result.getByRole("region", { name: "事件时间线" })
    await expect(timeline.getByRole("listitem")).toHaveCount(2)
    await expect(timeline.getByRole("list")).toHaveCSS(
      "list-style-type",
      "none"
    )
    await expect(
      result.getByRole("region", { name: "建议步骤" }).getByRole("listitem")
    ).toHaveCount(2)
    await expect(result.getByText("+2 项", { exact: true })).toBeVisible()
    const chart = result.getByRole("region", { name: "多系列堆叠柱图" })
    await expect(chart.locator(".recharts-bar")).toHaveCount(2)
    await chart.getByRole("button", { name: "数据表", exact: true }).click()
    await expect(chart.getByRole("table")).toBeVisible()
    await expect(
      chart.getByRole("columnheader", { name: "已处理 (项)" })
    ).toBeVisible()
    const line = result.getByRole("region", { name: "多系列折线图" })
    await expect(line.locator(".recharts-line")).toHaveCount(2)
    await line.locator(".recharts-line-dot").first().hover()
    await expect(
      line.getByText("已处理: 12.123456 项", { exact: true })
    ).toBeVisible()
    await line.locator(".recharts-line-dot").nth(1).hover()
    await expect(line.getByText("已处理: 0 项", { exact: true })).toBeVisible()
    await expect(
      line.getByText("待核对: 暂无数据", { exact: true })
    ).toBeVisible()

    const filter = result.getByRole("searchbox", { name: "筛选可筛选明细" })
    await filter.fill("第二组")
    const table = result.getByRole("table", { name: "可筛选明细" })
    await expect(table.getByRole("row")).toHaveCount(2)
    await expect(result.getByText("显示 1 / 3 行")).toBeVisible()
    await expect(
      table.getByRole("cell", { name: "0", exact: true })
    ).toBeVisible()
    await filter.fill("不存在")
    await expect(result.getByText("没有匹配的数据。")).toBeVisible()
    await filter.fill("")
    await table.getByRole("button", { name: "日期", exact: true }).click()
    await expect(table.getByRole("row").nth(1)).toContainText("第二组")
    await expect(
      table.getByRole("button", { name: "日期", exact: true })
    ).toBeFocused()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true)
    const { violations } = await createAxeBuilder(page)
      .include('[data-testid="assistant-rich-output"]')
      .analyze()
    expect(violations).toEqual([])
    await result
      .getByRole("region", { name: "关键信息" })
      .scrollIntoViewIfNeeded()
    await page.screenshot({
      path: testInfo.outputPath("rich-output-expanded.png"),
    })
  })
}

for (const [width, theme] of [
  [1440, "light"],
  [390, "dark"],
] as const) {
  test(`rich AI output keeps the reading position and temporary checks across views at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.addInitScript(
      ({ mode, userId }) => {
        localStorage.setItem("linksense.theme", mode)
        localStorage.setItem("linksense.taskOverviewOpen", "false")
        sessionStorage.setItem(
          `linksense.browserNotifications.promptDismissed:${userId}`,
          "true"
        )
      },
      { mode: theme, userId: ADMIN.id }
    )
    await page.setViewportSize({ width, height: 1100 })
    await openRichOutputConversation(
      page,
      `${"这里是报告的背景说明。\n\n".repeat(30)}${richOutputReadingMarkdown}\n\n${"附录：本段用于留出阅读空间。\n\n".repeat(13)}`
    )
    const result = page.getByTestId("assistant-rich-output")
    const tablist = result.getByRole("tablist", { name: "阅读视图" })
    const summary = tablist.getByRole("tab", { name: "摘要与主要结论" })
    const preparation = tablist.getByRole("tab", { name: "交付准备及逐项核对" })
    const limits = tablist.getByRole("tab", { name: "数据口径与使用限制" })
    const scroll = page.locator(".conversation-scroll")
    await expect(tablist).toBeInViewport({ ratio: 1 })
    await expect(summary).toHaveAttribute("aria-selected", "true")
    await expect
      .poll(() =>
        scroll.evaluate(
          (element) =>
            element.scrollHeight - element.clientHeight - element.scrollTop
        )
      )
      .toBeLessThanOrEqual(1)
    const top = await scroll.evaluate((element) => element.scrollTop)
    const startingHeight = await scroll.evaluate(
      (element) => element.scrollHeight
    )
    expect(top).toBeGreaterThan(100)
    const expectScrollUnchanged = () =>
      expect
        .poll(() =>
          scroll.evaluate(
            (element, initialTop) => Math.abs(element.scrollTop - initialTop),
            top
          )
        )
        .toBeLessThanOrEqual(1)

    if (width === 390) {
      await expect
        .poll(() =>
          tablist.evaluate(
            (element) => element.scrollWidth - element.clientWidth
          )
        )
        .toBeGreaterThan(0)
      await summary.press("ArrowRight")
      await expect(preparation).toBeFocused()
      await expect(summary).toHaveAttribute("aria-selected", "true")
      await preparation.press("Enter")
    } else {
      await preparation.click()
    }
    await expect(preparation).toHaveAttribute("aria-selected", "true")
    await expect(preparation).toBeFocused()
    await expect
      .poll(() => scroll.evaluate((element) => element.scrollHeight))
      .toBeGreaterThan(startingHeight)
    await expectScrollUnchanged()

    const disclosure = result.getByRole("button", { name: "查看核对要求" })
    await expect(disclosure).toHaveAttribute("aria-expanded", "false")
    const foldedHeight = await scroll.evaluate(
      (element) => element.scrollHeight
    )
    if (width === 390) await disclosure.press("Space")
    else await disclosure.click()
    await expect(disclosure).toHaveAttribute("aria-expanded", "true")
    await expect(disclosure).toBeFocused()
    await expect
      .poll(() => scroll.evaluate((element) => element.scrollHeight))
      .toBeGreaterThan(foldedHeight)
    await expectScrollUnchanged()
    const source = result.getByRole("checkbox", { name: "确认资料来源" })
    await expect(source).toHaveAccessibleDescription("与原始文件核对。")
    if (width === 390) await source.press("Space")
    else await result.getByText("确认资料来源", { exact: true }).click()
    await expect(source).toBeChecked()
    await expectScrollUnchanged()
    await disclosure.press("Enter")
    await expect(disclosure).toHaveAttribute("aria-expanded", "false")
    await expect(disclosure).toBeFocused()
    await expect(source).toHaveCount(0)
    await expectScrollUnchanged()

    await preparation.press("ArrowRight")
    await expect(limits).toBeFocused()
    await limits.press("Space")
    await expect(
      result.getByRole("tabpanel", { name: "数据口径与使用限制" })
    ).toHaveText("本次不包含跨季度数据。")
    await preparation.press("Enter")
    await summary.press("Enter")
    await preparation.press("Enter")
    await expect(preparation).toBeFocused()
    await expectScrollUnchanged()
    await disclosure.click()
    await expect(source).toBeChecked()
    await expectScrollUnchanged()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true)
    const { violations } = await createAxeBuilder(page)
      .include('[data-testid="assistant-rich-output"]')
      .analyze()
    expect(violations).toEqual([])
    await page.screenshot({
      path: testInfo.outputPath("rich-output-reading.png"),
    })

    await page.reload()
    await result.getByRole("tab", { name: "交付准备及逐项核对" }).press("Enter")
    await disclosure.press("Enter")
    await expect(source).not.toBeChecked()
  })
}

test("rich AI output keeps the answer and readable data if the renderer cannot load", async ({
  page,
}) => {
  await page.route("**/assets/assistant-rich-output-renderer-*.js", (route) =>
    route.abort()
  )
  await openRichOutputConversation(page)
  await expect(
    page.getByText("此结果暂时无法展示。你仍可阅读回答正文。")
  ).toBeVisible()
  await expect(
    page.getByText("这是分析结论，下面可以查看依据、比较方案并核对数据。")
  ).toBeVisible()
  await expect(page.getByText(/团队 A: 12 项/)).toBeVisible()
  await expect(page.getByTestId("assistant-rich-output")).toHaveCount(0)
})

for (const width of [1440, 390]) {
  test(`task reference picker contains long task titles at ${width}px`, async ({
    page,
  }) => {
    const titles = [
      "很长的中文任务标题".repeat(16),
      "long-unbroken-task-title".repeat(10),
    ]
    await page.route("**/api/v1/conversations?**", (route) =>
      ok(route, {
        items: titles.map((title, index) => ({
          id: `20000000-0000-4000-8000-00000000000${index + 2}`,
          title,
          archive_status: "active",
          project_id: null,
          execution_status: "completed",
          updated_at: NOW,
        })),
        next_cursor: null,
      })
    )
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/conversations/20000000-0000-4000-8000-000000000001")
    await page.getByRole("button", { name: "添加内容", exact: true }).click()
    await page.getByText("引用其他任务", { exact: true }).click()
    const picker = page.locator('[data-slot="popover-content"]').filter({
      has: page.getByRole("textbox", { name: "搜索任务" }),
    })
    await expect(picker).toBeVisible()

    for (const title of titles) {
      const checkbox = picker.getByRole("checkbox", { name: title })
      const text = picker.getByText(title, { exact: true })
      await expect(checkbox).toBeVisible()
      const bounds = await text.boundingBox()
      const pickerBounds = await picker.boundingBox()
      expect(pickerBounds!.x).toBeGreaterThanOrEqual(0)
      expect(pickerBounds!.x + pickerBounds!.width).toBeLessThanOrEqual(width)
      expect(bounds!.x).toBeGreaterThanOrEqual(pickerBounds!.x)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(
        pickerBounds!.x + pickerBounds!.width
      )
      expect(
        await text.evaluate(
          (element) =>
            element.scrollWidth <= element.clientWidth &&
            element.scrollHeight <= element.clientHeight
        )
      ).toBe(true)
      await checkbox.click()
      await expect(checkbox).toBeChecked()
    }
    await expect(picker.getByText("已选择 2 / 3 个任务")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(
      page.getByRole("textbox", { name: "任务输入框" })
    ).toBeFocused()
  })
}

test("automation editor floats without resizing the page and keeps its actions reachable", async ({
  page,
}) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/automations")
    const workspace = page.getByTestId("automation-workspace")
    await expect(page.getByRole("region", { name: "建议" })).toBeVisible()
    const workspaceBounds = await workspace.boundingBox()
    const create = page.getByRole("button", { name: "新建自动化", exact: true })
    await create.click()
    const editor = page.getByRole("dialog", { name: "新建自动化" })
    await expect(editor).toBeVisible()
    await editor.evaluate((element) =>
      Promise.all(
        element.getAnimations().map((animation) => animation.finished)
      )
    )
    await expect(editor).toHaveCSS("position", "fixed")
    expect(await workspace.boundingBox()).toEqual(workspaceBounds)
    expect(
      await workspace.locator("..").getAttribute("data-has-office-preview")
    ).toBeNull()
    const bounds = await editor.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBeGreaterThanOrEqual(16)
    expect(bounds!.y).toBe(16)
    expect(bounds!.x + bounds!.width).toBe(width - 16)
    expect(bounds!.y + bounds!.height).toBe(884)
    await expect(
      editor.getByRole("textbox", { name: "自动化标题" })
    ).toBeFocused()
    await expect(
      editor.getByRole("button", { name: "创建", exact: true })
    ).toBeInViewport()
    await editor.locator("form").evaluate((form) => {
      const body = form.parentElement!
      body.scrollTop = body.scrollHeight
    })
    await expect(
      editor.getByRole("button", { name: "创建", exact: true })
    ).toBeInViewport()
    await page.screenshot({
      path: test.info().outputPath(`automation-floating-editor-${width}.png`),
      animations: "disabled",
    })
    await page.keyboard.press("Escape")
    await expect(editor).toHaveCount(0)
    await expect(create).toBeFocused()
    expect(await workspace.boundingBox()).toEqual(workspaceBounds)

    await page.getByRole("button", { name: "使用“每日简报”模板" }).click()
    await expect(
      editor.getByRole("textbox", { name: "自动化标题" })
    ).toHaveValue("每日简报")
    await editor.getByRole("button", { name: "取消", exact: true }).click()
    await expect(editor).toHaveCount(0)
    expect(await workspace.boundingBox()).toEqual(workspaceBounds)
  }
})

for (const width of [1440, 390]) {
  test(`workspace Figma layouts keep controls reachable at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.route(
      "**/api/v1/knowledge-bases/creation-capability*",
      (route) =>
        ok(route, {
          status: "ready",
          checks: {
            object_storage: "available",
            document_parsing: "available",
            embedding_model: "available",
            search_and_indexing: "available",
          },
          checked_at: NOW,
        })
    )
    await page.route("**/api/v1/knowledge-bases/search-capability", (route) =>
      ok(route, { status: "available", reason_code: null, checked_at: NOW })
    )
    await page.route(
      (url) => url.pathname === "/api/v1/knowledge-bases",
      (route) =>
        ok(route, {
          items: [
            {
              id: "70000000-0000-4000-8000-000000000009",
              name: "Product knowledge",
              description: "Product guidance and research notes.",
              lifecycle_status: "active",
              availability_status: "enabled",
              owner: { id: ADMIN.id, name: ADMIN.name },
              is_owner: true,
              access_sources: [{ type: "owner" }],
              source_type: "local",
              document_count: 12,
              ready_document_count: 10,
              storage_used_bytes: 4096,
              storage_reserved_bytes: 0,
              storage_quota_bytes: 10485760,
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
              created_at: NOW,
              updated_at: NOW,
            },
          ],
          next_cursor: null,
        })
    )
    await page.route("**/api/v1/automations", (route) =>
      ok(route, {
        items: [
          {
            id: "70000000-0000-4000-8000-000000000001",
            title: "Daily briefing",
            instruction: "Summarize updates",
            status: "active",
            conversation: {
              id: "20000000-0000-4000-8000-000000000001",
              title: "Source task",
              pinned_at: NOW,
            },
            schedule: {
              frequency: "daily",
              interval: 1,
              time: "09:00",
              time_zone: "Asia/Shanghai",
            },
            next_run_at: NOW,
            expires_on: null,
            last_run_at: null,
            last_run_status: null,
            last_error_code: null,
            model_preference: null,
            created_at: NOW,
            updated_at: NOW,
          },
        ],
      })
    )
    await page.goto("/automations")
    await expect(page.getByRole("table", { name: "自动化" })).toBeVisible()
    if (width === 1440) {
      const header = page.getByRole("banner")
      const titleBounds = await header
        .getByRole("heading", { level: 1 })
        .boundingBox()
      const descriptionBounds = await header.locator("p").boundingBox()
      const actionBounds = await header
        .getByRole("button", { name: "新建自动化", exact: true })
        .boundingBox()
      expect(
        descriptionBounds!.y - titleBounds!.y - titleBounds!.height
      ).toBeCloseTo(8, 1)
      expect(actionBounds!.y - titleBounds!.y).toBeCloseTo(4, 1)
    }
    const templates = page.getByRole("region", { name: "建议" })
    const cardBoxes = await templates.locator("li").evaluateAll((cards) =>
      cards.map((card) => {
        const { x, y, width, height } = card.getBoundingClientRect()
        return { x, y, width, height }
      })
    )
    expect(cardBoxes).toHaveLength(3)
    // Templates render as full-width rows: 72px tall beside the wide
    // workspace and 137px once their text wraps in the narrow column.
    const templateMinHeight = width === 1440 ? 72 : 137
    expect(cardBoxes.every((card) => card.height >= templateMinHeight)).toBe(
      true
    )
    expect(cardBoxes.every((card) => card.x === cardBoxes[0].x)).toBe(true)
    expect(cardBoxes[1].y).toBeGreaterThan(cardBoxes[0].y)
    expect(cardBoxes[2].y).toBeGreaterThan(cardBoxes[1].y)
    await expectNoHorizontalOverflow(page)
    await page.screenshot({
      path: test.info().outputPath(`automations-${width}.png`),
      animations: "disabled",
    })
    await page.getByRole("button", { name: "使用“每日简报”模板" }).click()
    await expect(
      page.getByRole("textbox", { name: "自动化标题" })
    ).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await page.screenshot({
      path: test.info().outputPath(`automation-editor-${width}.png`),
      animations: "disabled",
    })

    await page.goto("/capabilities?section=plugin&scope=personal")
    await page.getByRole("button", { name: "添加插件", exact: true }).click()
    const importDialog = page.getByRole("dialog")
    await expect(importDialog).toHaveCSS("border-left-width", "0px")
    await expect(importDialog).toHaveCSS("padding", "24px")
    await expect(importDialog.locator('[data-slot="dialog-title"]')).toHaveCSS(
      "font-size",
      "18px"
    )
    await expect(importDialog.locator('[data-slot="dialog-title"]')).toHaveCSS(
      "line-height",
      "26px"
    )
    await expect(importDialog.locator('input[type="file"]')).toBeAttached()
    await expect(
      importDialog.locator('input[type="file"]').locator("..")
    ).toHaveCSS("border-top-style", "dashed")
    expect((await importDialog.boundingBox())!.width).toBeLessThanOrEqual(600)
    await expectNoHorizontalOverflow(page)
    await page.screenshot({
      path: test.info().outputPath(`plugin-import-${width}.png`),
      animations: "disabled",
    })
    await page.keyboard.press("Escape")

    for (const route of [
      "/capabilities?section=application",
      "/capabilities?section=skill&scope=personal",
      "/capabilities?section=connector",
      "/capabilities?section=mcp",
      "/knowledge-bases",
      "/knowledge-bases?tab=artifacts",
      "/capabilities?section=application&app_scope=sites",
    ]) {
      await page.goto(route)
      await expect(
        page.getByRole("heading", { level: 1 }).first()
      ).toBeVisible()
      await expectNoHorizontalOverflow(page)
    }
    await page.goto("/capabilities?section=application")
    await page
      .getByRole("button", { name: "创建应用", exact: true })
      .first()
      .click()
    const creationDialog = page.getByRole("dialog", { name: "创建应用" })
    await expect(creationDialog).toBeVisible()
    await creationDialog.evaluate((element) =>
      Promise.all(
        element.getAnimations().map((animation) => animation.finished)
      )
    )
    expect((await creationDialog.boundingBox())!.width).toBeLessThanOrEqual(600)
    for (const name of ["用对话创建应用", "创建普通应用", "导入交互式应用"]) {
      const action = creationDialog.getByRole("button", { name })
      expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(72)
    }
    await expect(
      creationDialog.locator('[data-slot="application-creation-illustration"]')
    ).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
    await page.screenshot({
      path: test.info().outputPath(`application-create-${width}.png`),
      animations: "disabled",
    })
    await page.keyboard.press("Escape")

    await page.route("**/api/v1/web-sites**", (route) =>
      ok(route, {
        items: [
          {
            id: "70000000-0000-4000-8000-000000000002",
            name: "Figma site",
            description: "Test publication",
            slug: "figma-site",
            status: "published",
            url_path: "/web/figma-site",
            conversation_id: "20000000-0000-4000-8000-000000000001",
            source_task_title: "Source task",
            source_file_id: "70000000-0000-4000-8000-000000000003",
            release_id: "70000000-0000-4000-8000-000000000004",
            file_count: 3,
            size_bytes: 12000,
            published_at: NOW,
            created_at: NOW,
            updated_at: NOW,
          },
        ],
        next_cursor: null,
      })
    )
    await page.goto("/knowledge-bases?tab=sites")
    await expect(page).toHaveURL(
      /\/capabilities\?section=application&app_scope=sites$/u
    )
    await expect(page.getByRole("tab", { name: "我的站点" })).toHaveAttribute(
      "aria-selected",
      "true"
    )
    await page.getByRole("button", { name: "管理 Figma site" }).click()
    await page.getByRole("menuitem", { name: "编辑", exact: true }).click()
    const siteDialog = page.getByRole("dialog", { name: "编辑站点" })
    await expect(siteDialog).toBeVisible()
    expect((await siteDialog.boundingBox())!.width).toBeLessThanOrEqual(600)
    await expect(
      siteDialog.locator('[data-slot="site-dialog-hero"]')
    ).toHaveCount(0)
    for (const name of ["站点名称", "简介", "自定义 Slug"]) {
      await expect(siteDialog.getByRole("textbox", { name })).toBeVisible()
    }
    await expect(
      siteDialog.getByRole("button", { name: "保存" })
    ).toBeInViewport()
    await expectNoHorizontalOverflow(page)
    await page.screenshot({
      path: test.info().outputPath(`site-edit-${width}.png`),
      animations: "disabled",
    })
    await page.keyboard.press("Escape")

    await page.goto("/knowledge-bases")
    await expect(
      page.getByRole("link", { name: "Product knowledge" })
    ).toBeVisible()
    await expect(
      page
        .getByRole("banner")
        .getByRole("button", { name: "创建知识库", exact: true })
    ).toBeVisible()
    if (width === 1440) {
      await expect(
        page.locator(".knowledge-card-list > div").first()
      ).toHaveCSS("height", "40px")
      const tabsBounds = await page
        .getByRole("tablist", { name: "资料库内容" })
        .boundingBox()
      const searchBounds = await page
        .locator(".knowledge-library-search")
        .boundingBox()
      expect(searchBounds!.y - tabsBounds!.y - tabsBounds!.height).toBe(16)
    }
    await expectNoHorizontalOverflow(page)
    await page.screenshot({
      path: test.info().outputPath(`knowledge-library-${width}.png`),
      animations: "disabled",
    })
    await page.getByRole("button", { name: "创建知识库", exact: true }).click()
    await expect(page.getByRole("dialog", { name: "创建知识库" })).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await page.screenshot({
      path: test.info().outputPath(`knowledge-create-${width}.png`),
      animations: "disabled",
    })
  })
}

test("resource picker popups respect the width limit and preserve long option text", async ({
  page,
}) => {
  const longName = "School data query and reporting guide ".repeat(3).trim()
  const longDescription =
    "Query authorized school data and use evidence to answer scoped questions. "
      .repeat(8)
      .trim()
  await mockTaskHomeApi(page, longName)
  await page.route("**/api/v1/capabilities?**", (route) =>
    ok(route, {
      items: [
        {
          id: "popup-width-guide",
          name: longName,
          slug: "popup-width-guide",
          type: "skill",
          description: longDescription,
          status: "active",
          source_type: "local",
          is_builtin: false,
          marketplace_listing_id: null,
          marketplace_release_id: null,
          logo_url: null,
          has_logo: false,
          manifest: null,
          risk_summary: null,
          preference_status: "enabled",
          can_manage: true,
          can_govern: false,
          can_select: true,
          is_owner: true,
          created_at: NOW,
          updated_at: NOW,
        },
      ],
      next_cursor: null,
    })
  )

  for (const width of [1440, 700, 375]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto("/capabilities?section=application")
    await page
      .getByRole("banner")
      .getByRole("button", { name: "创建应用", exact: true })
      .click()
    await page
      .getByRole("dialog", { name: "创建应用", exact: true })
      .getByRole("button", { name: "公共知识问答应用", exact: true })
      .click()
    const dialog = page.getByRole("dialog", { name: "创建公共知识问答应用" })
    await expect(dialog).toBeVisible()

    for (const { name, slot } of [
      { name: "Skill", slot: "combobox" },
      { name: "回答模型", slot: "select" },
    ]) {
      const trigger = dialog.getByRole("combobox", { name, exact: true })
      await expect(trigger).toBeEnabled()
      if (width === 700) {
        expect(
          await trigger.evaluate((element) => element.clientWidth)
        ).toBeGreaterThan(512)
      }
      await trigger.click()
      const popup = page.locator(`[data-slot="${slot}-content"]`)
      await expectPopupPadding(popup, `[data-slot="${slot}-item"]`)
      const bounds = await popup.evaluate((element) => ({
        width: element.getBoundingClientRect().width,
        available: Number.parseFloat(
          getComputedStyle(element).getPropertyValue("--available-width")
        ),
      }))
      expect(bounds.width).toBeLessThanOrEqual(
        Math.min(512, bounds.available) + 0.5
      )
      if (slot === "combobox") {
        const description = popup.getByText(longDescription, { exact: true })
        await expect(description).toHaveCSS("white-space", "normal")
        const textBounds = await description.evaluate((element) => ({
          width: element.clientWidth,
          scrollWidth: element.scrollWidth,
          height: element.clientHeight,
          lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
        }))
        expect(textBounds.scrollWidth).toBeLessThanOrEqual(textBounds.width)
        expect(textBounds.height).toBeGreaterThan(textBounds.lineHeight)
      }
      await page.keyboard.press("Escape")
    }
    await expectNoHorizontalOverflow(page)
  }
})

test("catalog scope follows the Figma geometry and installed rows remain continuous", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1284, height: 940 })
  await page.route("**/api/v1/capabilities?**", (route) =>
    ok(route, {
      items: ["linksense-browser", "linksense-document-reader"].map((key) => ({
        id: `builtin:capability:${key}`,
        name: key,
        slug: key,
        type: "skill",
        description: null,
        status: "active",
        source_type: "builtin",
        builtin_key: key,
        is_builtin: true,
        marketplace_listing_id: null,
        marketplace_release_id: null,
        logo_url: null,
        has_logo: false,
        manifest: null,
        risk_summary: null,
        preference_status: "enabled",
        can_manage: false,
        can_govern: false,
        can_select: false,
        can_delete: false,
        is_owner: false,
        created_at: null,
        updated_at: null,
      })),
      next_cursor: null,
    })
  )
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto("/capabilities?section=application&scope=personal")
    const list = page.getByRole("tablist", { name: "应用范围" })
    const indicator = list.locator('[data-slot="tabs-indicator"]')
    await expect(list).toHaveCSS("height", "37px")
    await expect(list).toHaveCSS("padding-block", "0px")
    await expect(list).toHaveCSS("padding-inline-start", "0px")
    await expect(list.getByRole("tab").first()).toHaveCSS("height", "36px")
    await expect(indicator).toHaveCSS("height", "2px")
    await expect(indicator).toHaveCSS("border-radius", "0px")
    await expect(indicator).toHaveCSS(
      "background-color",
      theme === "light" ? "rgb(8, 116, 255)" : "rgb(139, 182, 255)"
    )
    const [frames] = await Promise.all([
      list.evaluate(async (list) => {
        const frames: { x: number; inBounds: boolean }[] = []
        for (let index = 0; index < 45; index++) {
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve())
          )
          const indicator = list.querySelector('[data-slot="tabs-indicator"]')
          if (!indicator) continue
          const track = list.getBoundingClientRect()
          const active = indicator.getBoundingClientRect()
          frames.push({
            x: active.left - track.left,
            inBounds:
              active.left >= track.left - 1 &&
              active.right <= track.right + 1 &&
              active.top >= track.top - 1 &&
              active.bottom <= track.bottom + 1,
          })
        }
        return frames
      }),
      (async () => {
        for (const name of ["共享我的", "应用中心", "我的应用"]) {
          await list.getByRole("tab", { name, exact: true }).click()
        }
      })(),
    ])
    expect(frames.length).toBeGreaterThan(30)
    expect(frames.every((frame) => frame.inBounds)).toBe(true)
    expect(
      Math.max(...frames.map((frame) => frame.x)) -
        Math.min(...frames.map((frame) => frame.x))
    ).toBeGreaterThan(20)
    await expect(
      list.getByRole("tab", { name: "我的应用", exact: true })
    ).toHaveAttribute("aria-selected", "true")
    await page.screenshot({
      path: test.info().outputPath(`catalog-scope-${theme}.png`),
      animations: "disabled",
    })

    await page.goto("/capabilities?section=skill&scope=personal")
    const scope = page.getByRole("tablist", { name: "内容范围" })
    await expect(scope).toHaveCSS("height", "37px")
    await expect(scope.locator('[data-slot="tabs-indicator"]')).toHaveCSS(
      "height",
      "2px"
    )
    const rows = page.locator(
      ".capability-center-installed-grid .capability-library-row"
    )
    await expect(rows).toHaveCount(2)
    const gap = await rows.evaluateAll(
      (rows) =>
        rows[1].getBoundingClientRect().top -
        rows[0].getBoundingClientRect().bottom
    )
    expect(gap).toBe(0)
    await rows.nth(1).hover()
    await page.screenshot({
      path: test.info().outputPath(`installed-skill-row-${theme}.png`),
      animations: "disabled",
    })
  }
})

test("connector rows and detail dialog use the workspace design without changing authorization actions", async ({
  page,
}) => {
  await page.route("**/api/v1/connections", (route) =>
    ok(route, {
      items: [
        {
          provider: "onedrive",
          configured: true,
          status: "connected",
          access_mode: "read_write",
          account_name: "ui-check@example.test",
          connected_at: NOW,
        },
        {
          provider: "sharepoint",
          configured: true,
          status: "disconnected",
          access_mode: null,
          account_name: null,
          connected_at: null,
        },
      ],
    })
  )
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/capabilities?section=connector")
    const rows = page.getByRole("article")
    await expect(rows).toHaveCount(2)
    const boxes = await rows.evaluateAll((rows) =>
      rows.map((row) => row.getBoundingClientRect().toJSON())
    )
    expect(boxes[1].y).toBe(boxes[0].y + boxes[0].height)
    if (width === 1440) {
      expect(boxes[0].height).toBe(64)
      expect(boxes[1].height).toBe(64)
    }
    await expect(rows.first()).toHaveCSS("border-radius", "0px")
    await expectNoHorizontalOverflow(page)
    const details = page.getByRole("button", { name: "查看OneDrive详情" })
    await details.click()
    const dialog = page.getByRole("dialog", { name: "OneDrive" })
    await expect(dialog).toHaveAttribute("data-variant", "workspace")
    await expect(dialog.locator('[data-slot="dialog-title"]')).toHaveCSS(
      "font-size",
      "18px"
    )
    await expect(dialog.getByText("ui-check@example.test")).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await page.screenshot({
      path: test.info().outputPath(`connector-details-${width}.png`),
      animations: "disabled",
    })
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await expect(details).toBeFocused()
  }
})

test("remaining workspace states preserve retries, MCP rows and release review evidence", async ({
  page,
}) => {
  test.setTimeout(60_000)
  const releaseId = "40000000-0000-4000-8000-000000000071"
  const listing = {
    id: "30000000-0000-4000-8000-000000000071",
    publisher_id: ADMIN.id,
    publisher_name: ADMIN.name,
    type: "skill",
    slug: "reviewed-skill",
    status: "draft",
    current_release_id: null,
    suspended_by: null,
    suspended_at: null,
    suspension_reason: null,
    created_at: NOW,
    updated_at: NOW,
  }
  const release = {
    id: releaseId,
    listing_id: listing.id,
    source_capability_id: "20000000-0000-4000-8000-000000000071",
    release_number: 2,
    status: "rejected",
    name: "Reviewed skill",
    description: "Read-only review fixture",
    release_notes: "Keep existing installations.",
    logo_url: null,
    content_sha256: "a".repeat(64),
    manifest: {},
    risk_summary: {
      contains_mcp_server: false,
      contains_scripts: false,
      contains_external_connections: false,
      requires_environment_variables: false,
      requires_credentials: false,
      contains_dependency_download_commands: false,
      declared_environment_keys: [],
      dependency_commands: [],
    },
    submitted_by: ADMIN.id,
    reviewer_id: ADMIN.id,
    review_comment:
      "Clarify external-service access.\nExisting installations must remain usable.",
    submitted_at: NOW,
    reviewed_at: NOW,
    published_at: null,
    created_at: NOW,
    updated_at: NOW,
  }
  await page.route("**/api/v1/marketplace/mine", (route) =>
    ok(route, {
      items: [
        {
          listing,
          latest_release: release,
          current_release: null,
          install_count: 0,
        },
      ],
      next_cursor: null,
    })
  )
  await page.route(`**/api/v1/marketplace/releases/${releaseId}`, (route) =>
    ok(route, {
      listing,
      release,
      files: ["SKILL.md"],
      skill_content: "# Snapshot instructions",
    })
  )
  await page.route("**/api/v1/mcp-servers", (route) =>
    ok(route, {
      items: [
        {
          id: "70000000-0000-4000-8000-000000000071",
          is_builtin: false,
          name: "Workspace files",
          transport: "stdio",
          url: null,
          command: "node",
          args: ["server.js"],
          environment_keys: [],
          auth_type: "none",
          api_key_header: null,
          has_credential: false,
          status: "active",
          startup_timeout_seconds: 15,
          tool_timeout_seconds: 60,
          insecure_http_acknowledged: false,
          last_test_status: null,
          last_test_error_code: null,
          last_tested_at: null,
          last_used_at: null,
          created_at: NOW,
          updated_at: NOW,
        },
      ],
    })
  )

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    let failed = true
    let releaseQuery!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseQuery = resolve
    })
    await page.route("**/api/v1/connections", async (route) => {
      await gate
      if (failed) {
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            success: false,
            error_code: "CONNECTION_UNAVAILABLE",
            message: "Connection unavailable",
          }),
        })
      }
      return ok(route, {
        items: [
          {
            provider: "onedrive",
            configured: true,
            status: "reconnect_required",
            access_mode: "read_write",
            account_name: "ui-check@example.test",
            connected_at: NOW,
          },
        ],
      })
    })
    await page.goto("/capabilities?section=connector")
    try {
      await expect(
        page.locator('[role="status"] [data-slot="skeleton"]')
      ).toHaveCount(6)
      await page.screenshot({
        path: test.info().outputPath(`connector-loading-${width}.png`),
        animations: "disabled",
      })
    } finally {
      releaseQuery()
    }
    const error = page.getByRole("alert")
    await expect(error).toHaveCSS("min-height", "380px", { timeout: 15_000 })
    await expect(
      error.locator('[data-design-icon="status-error"]')
    ).toBeVisible()
    await page.screenshot({
      path: test.info().outputPath(`connector-error-${width}.png`),
      animations: "disabled",
    })
    failed = false
    await error.getByRole("button", { name: "重试", exact: true }).click()
    await expect(
      page.getByRole("article", { name: "OneDrive" }).getByText("需要重新授权")
    ).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await page.screenshot({
      path: test.info().outputPath(`connector-reconnect-${width}.png`),
      animations: "disabled",
    })

    await page.goto("/capabilities?section=mcp&scope=personal")
    const server = page
      .getByRole("region", { name: "个人MCP", exact: true })
      .getByRole("article", { name: "Workspace files" })
    await expect(server).toBeVisible()
    await expect(server).toHaveCSS("min-height", "64px")
    await expect(server.locator(".capability-logo")).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
    await page.screenshot({
      path: test.info().outputPath(`mcp-personal-${width}.png`),
      animations: "disabled",
    })

    await page.getByRole("button", { name: "我的发布", exact: true }).click()
    const publication = page.getByRole("article", { name: release.name })
    await expect(publication).toBeVisible()
    await publication.getByRole("button", { name: "操作", exact: true }).click()
    await page.getByRole("menuitem", { name: "查看", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: release.name })
    await expect(dialog.getByText(release.review_comment)).toBeVisible()
    await expect(dialog.locator("time")).toHaveCount(2)
    await expect(dialog.getByText(release.content_sha256)).toBeAttached()
    await expectNoHorizontalOverflow(page)
    await page.screenshot({
      path: test.info().outputPath(`release-review-${width}.png`),
      animations: "disabled",
    })
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
  }
})

for (const dismissBeforeLoad of [false, true]) {
  test(`a delayed new-task route preserves account menu focus when Escape is pressed ${dismissBeforeLoad ? "before" : "after"} the workspace loads`, async ({
    page,
  }) => {
    let release!: () => void
    const ready = new Promise<void>((resolve) => {
      release = resolve
    })
    let requested = false
    await page.route("**/assets/conversation-pages-*.js", async (route) => {
      requested = true
      await ready
      await route.continue()
    })
    try {
      await page.goto("/conversations/new", { waitUntil: "domcontentloaded" })
      await expect.poll(() => requested).toBe(true)
      const account = page.getByRole("button", { name: "Eli", exact: true })
      const menu = page.getByRole("menu", { name: "Eli", exact: true })
      await account.press("Enter")
      await expect(menu.getByRole("menuitem").first()).toBeFocused()
      if (dismissBeforeLoad) {
        await page.keyboard.press("Escape")
        await expect(account).toBeFocused()
      }
      release()
      await expect(
        page.getByRole("textbox", { name: "任务输入框" })
      ).toBeVisible()
      if (!dismissBeforeLoad) {
        await expect(menu.getByRole("menuitem").first()).toBeFocused()
        await page.keyboard.press("Escape")
      }
      await expect(account).toBeFocused()
      await page.keyboard.press("Enter")
      await expect(menu.getByRole("menuitem").first()).toBeFocused()
    } finally {
      release()
    }
  })
}

test("sidebar groups match the design through hover, keyboard focus, and sorting", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route("**/api/v1/conversations?**", (route) =>
    ok(route, {
      items: [
        {
          id: "20000000-0000-4000-8000-000000000001",
          title: "Q3 enrollment data",
          project_id: null,
          updated_at: NOW,
        },
        {
          id: "20000000-0000-4000-8000-000000000002",
          title: "Grade 10 syllabus",
          pinned_at: NOW,
          project_id: null,
          updated_at: NOW,
        },
      ],
      next_cursor: null,
    })
  )
  await page.goto("/conversations/20000000-0000-4000-8000-000000000001")
  const sidebar = page.getByRole("complementary", { name: "LinkSense 导航" })
  const section = sidebar.getByRole("region", { name: "最近", exact: true })
  const heading = section.getByRole("button", { name: "最近", exact: true })
  const sort = section.getByRole("button", { name: /排序/ })
  await page.mouse.move(1000, 70)
  await expect(heading).toHaveCSS("font-size", "12px")
  await expect(heading).toHaveCSS("font-weight", "400")
  await expect(heading).toHaveCSS("height", "28px")
  await expect(sort).toHaveCSS("opacity", "0")
  const row = section.getByRole("link", { name: "Q3 enrollment data" })
  await expect(row).toHaveCSS("height", "32px")
  await expect(
    sidebar.getByRole("link", { name: "Grade 10 syllabus" })
  ).toHaveCSS("height", "32px")
  await expect(row.locator("..")).toHaveCSS(
    "background-color",
    "color(srgb 0.0313726 0.454902 1 / 0.06)"
  )
  const navIcon = sidebar.locator('[data-design-icon="automations"]')
  await expect(navIcon).toHaveCSS("width", "14px")
  await expect(navIcon).toHaveCSS("mask-image", /url\(/)
  expect(
    await page
      .locator("html")
      .evaluate((element) =>
        getComputedStyle(element).getPropertyValue("--primary").trim()
      )
  ).toBe("#0874ff")
  await expect(row.getByText("Q3 enrollment data")).toHaveCSS(
    "font-weight",
    "400"
  )
  const bounds = await heading.boundingBox()
  await heading.hover()
  await expect(sort).toHaveCSS("opacity", "1")
  expect(await heading.boundingBox()).toEqual(bounds)
  await sort.click()
  const menu = page.getByRole("menu", { name: "设置最近任务排序方式" })
  await expect(menu).toBeVisible()
  await expect(menu.getByText("任务排序", { exact: true })).toBeVisible()
  await expect(sort).toHaveCSS("opacity", "1")
  await page.keyboard.press("Escape")
  await expect(sort).toBeFocused()
  await heading.click()
  await expect(row).toBeHidden()
  await heading.press("Enter")
  await expect(row).toBeVisible()
  await page.screenshot({ path: test.info().outputPath("sidebar-design.png") })
  await row.hover()
  const preview = page.locator(".sidebar-conversation-preview")
  await expect(preview).toBeVisible()
  const rowBounds = await row.boundingBox()
  await expect
    .poll(async () => {
      const rowRect = await row.boundingBox()
      const popupRect = await preview.boundingBox()
      return rowRect && popupRect
        ? Math.round((popupRect.x - rowRect.x - rowRect.width) * 10) / 10
        : null
    })
    .toBe(8)
  const previewBounds = await preview.boundingBox()
  if (!rowBounds || !previewBounds)
    throw new Error("Missing task preview bounds")
  expect(previewBounds.x - (rowBounds.x + rowBounds.width)).toBeCloseTo(8, 0)
  const actions = row.locator("..")
  const pin = actions.getByRole("button", {
    name: "置顶任务“Q3 enrollment data”",
  })
  const archive = actions.getByRole("button", {
    name: "归档任务“Q3 enrollment data”",
  })
  await expect(actions.locator(".sidebar-conversation-actions")).toHaveCSS(
    "opacity",
    "1"
  )
  await expect(actions.getByRole("button", { name: /更多操作/ })).toHaveCount(0)
  await pin.focus()
  await page.keyboard.press("Tab")
  await expect(archive).toBeFocused()
  await page.keyboard.press("Control+k")
  await expect(page.getByRole("dialog", { name: "搜索" })).toBeVisible()
  await page.keyboard.press("Escape")
  await page.keyboard.press("Meta+k")
  await expect(page.getByRole("dialog", { name: "搜索" })).toBeVisible()
  await page.keyboard.press("Escape")
  await sidebar.getByRole("button", { name: "搜索", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "搜索" })).toBeVisible()
})

for (const width of [1440, 390]) {
  test(`search shortcuts reach the app and settings at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/conversations/new")
    await expect(
      page.getByRole("textbox", { name: "任务输入框" })
    ).toBeVisible()
    if (width === 390) {
      await page.getByRole("button", { name: "打开导航", exact: true }).click()
      await page.getByRole("button", { name: "搜索", exact: true }).click()
      await expect(
        page.getByRole("dialog", { name: "搜索" }).getByRole("combobox")
      ).not.toBeFocused()
    }
    await page.keyboard.press("Control+k")
    const search = page.getByRole("dialog", { name: "搜索" })
    await expect(search).toBeVisible()
    await expect(search.getByRole("combobox")).toBeFocused()
    await page.keyboard.press("Escape")
    await page.goto("/settings/general")
    await expect(
      page.getByRole("heading", { name: "常规", exact: true })
    ).toBeVisible()
    await page.keyboard.press("Control+k")
    await expect(page.getByRole("textbox", { name: "搜索设置" })).toBeFocused()
    await page.getByRole("textbox", { name: "搜索设置" }).fill("常规")
    await expect(
      page.getByRole("link", { name: "常规", exact: true })
    ).toBeVisible()
    await expect(
      page.getByRole("link", { name: "个人资料", exact: true })
    ).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
  })
}

for (const width of [1440, 390]) {
  test(`application and site rows fit their controls at ${width}px`, async ({
    page,
  }) => {
    const applicationId = "50000000-0000-4000-8000-000000000001"
    const siteId = "50000000-0000-4000-8000-000000000003"
    const slug = "community-water-break-reminder-for-busy-teams"
    const publishedSite = {
      id: siteId,
      name: "Team water break reminder",
      description: "A shared reminder to take a break and drink water.",
      slug,
      url_path: `/app/s/${siteId}`,
      url: `https://example.test/app/s/${siteId}`,
      alias_url: `https://example.test/web/${slug}`,
      status: "published",
      conversation_id: null,
      source_task_title: "",
      source_file_id: siteId,
      release_id: siteId,
      file_count: 3,
      size_bytes: 12000,
      published_at: NOW,
      created_at: NOW,
      updated_at: NOW,
    }
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({
      colorScheme: width === 1440 ? "dark" : "light",
      reducedMotion: "reduce",
    })
    await page.route("**/api/v1/applications/catalog**", (route) =>
      ok(route, {
        items: [
          {
            type: "application",
            development: null,
            application: {
              id: applicationId,
              owner: { id: ADMIN.id, name: ADMIN.name },
              name: "Published research assistant",
              icon: { type: "preset", preset: "sparkles" },
              description:
                "A saved application with its original resources, permissions and actions.",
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
              created_at: NOW,
              updated_at: NOW,
            },
          },
          {
            type: "development",
            development: {
              id: "50000000-0000-4000-8000-000000000002",
              conversation_id: null,
              name: "Existing unpublished draft",
              capability_count: 0,
              knowledge_base_count: 0,
              mcp_server_count: 0,
              has_changes: true,
              updated_at: NOW,
            },
          },
        ],
        next_cursor: null,
      })
    )
    await page.route("**/api/v1/applications/distribution**", (route) =>
      ok(route, {
        items: [
          {
            application_id: applicationId,
            published_version_id: applicationId,
            published_version_number: "1.0.0",
            usage_modes: ["service"],
            installation: null,
            installed_application_id: null,
            service_installation: {
              installed_version_id: applicationId,
              installed_version_number: "1.0.0",
              available_version_id: applicationId,
              available_version_number: "1.0.0",
              update_available: false,
            },
          },
        ],
      })
    )
    await page.route("**/api/v1/web-sites**", (route) =>
      ok(route, {
        items: [
          publishedSite,
          {
            ...publishedSite,
            id: "50000000-0000-4000-8000-000000000004",
            name: "Archived field notes",
            description: "",
            slug: "field-notes",
            url_path: "/web/field-notes",
            url: "https://example.test/web/field-notes",
            alias_url: "https://example.test/web/field-notes",
            status: "disabled",
          },
        ],
        next_cursor: null,
      })
    )
    await page.goto("/capabilities")
    const published = page.getByRole("article", {
      name: "Published research assistant",
    })
    const draft = page.getByRole("article", {
      name: "Existing unpublished draft",
    })
    await expect(published).toBeVisible()
    await expect(draft).toBeVisible()
    for (const row of [published, draft]) {
      await expect(row).toHaveCSS("border-radius", "0px")
      await expect(row.getByRole("button").first()).toBeVisible()
    }
    await expect(published).toHaveCSS("border-bottom-width", "1px")
    await expect(
      published.getByRole("button", { name: "使用", exact: true })
    ).toBeVisible()
    const applicationActionStyle = await published
      .getByRole("button", { name: "使用", exact: true })
      .evaluate((element) => {
        const style = getComputedStyle(element)
        return {
          backgroundColor: style.backgroundColor,
          borderColor: style.borderColor,
          borderRadius: style.borderRadius,
          fontSize: style.fontSize,
          height: style.height,
          paddingLeft: style.paddingLeft,
          paddingRight: style.paddingRight,
        }
      })
    await expect(published.getByRole("list", { name: "应用资源" })).toHaveCount(
      0
    )
    const publishedBounds = await published.boundingBox()
    const draftBounds = await draft.boundingBox()
    if (!publishedBounds || !draftBounds)
      throw new Error("Missing application list rows")
    expect(draftBounds.x).toBeCloseTo(publishedBounds.x, 0)
    expect(draftBounds.width).toBeCloseTo(publishedBounds.width, 0)
    expect(draftBounds.y).toBeGreaterThanOrEqual(
      publishedBounds.y + publishedBounds.height - 1
    )
    await expectNoHorizontalOverflow(page)
    const contrast = await createAxeBuilder(page)
      .withRules(["color-contrast"])
      .analyze()
    expect(contrast.violations).toEqual([])
    await page.screenshot({
      path: test.info().outputPath(`application-design-rows-${width}.png`),
      animations: "disabled",
    })

    await page.getByRole("tab", { name: "我的站点" }).click()
    const site = page.getByRole("article", { name: publishedSite.name })
    const unpublished = page.getByRole("article", {
      name: "Archived field notes",
    })
    await expect(site.getByText(`/web/${slug}`)).toHaveCount(1)
    await expect(
      site.getByRole("button", {
        name: `复制 ${publishedSite.name} 的链接`,
      })
    ).toHaveCount(1)
    await expect(site.getByRole("link", { name: "访问" })).toHaveAttribute(
      "href",
      publishedSite.url
    )
    expect(
      await site.getByRole("link", { name: "访问" }).evaluate((element) => {
        const style = getComputedStyle(element)
        return {
          backgroundColor: style.backgroundColor,
          borderColor: style.borderColor,
          borderRadius: style.borderRadius,
          fontSize: style.fontSize,
          height: style.height,
          paddingLeft: style.paddingLeft,
          paddingRight: style.paddingRight,
        }
      })
    ).toEqual(applicationActionStyle)
    await expect(unpublished.getByRole("link", { name: "访问" })).toHaveCount(0)
    await expect(unpublished.getByText("未发布", { exact: true })).toBeVisible()
    await expect(
      site.getByRole("button", { name: `管理 ${publishedSite.name}` })
    ).toBeInViewport()
    await expectNoHorizontalOverflow(page)
    await page.screenshot({
      path: test.info().outputPath(`site-design-rows-${width}.png`),
      animations: "disabled",
    })

    const dataCapability = site.getByRole("img", {
      name: "页面应用. 未连接数据服务",
    })
    await expect(dataCapability).toHaveAttribute("data-connected", "false")
    await dataCapability.hover()
    const capabilityTooltip = page.getByRole("tooltip")
    await expect(
      capabilityTooltip.getByText("页面应用", { exact: true })
    ).toBeVisible()
    await expect(
      capabilityTooltip.getByText("未连接数据服务", { exact: true })
    ).toBeVisible()
    await page.mouse.move(0, 0)
    await expect(capabilityTooltip).toBeHidden()

    const title = site.getByRole("button", {
      name: publishedSite.name,
      exact: true,
    })
    await title.hover()
    await expect(title).toHaveCSS("text-decoration-line", "none")
    const details = page.getByRole("dialog", { name: publishedSite.name })
    await site.getByText(publishedSite.description).click()
    await expect(details.getByText(publishedSite.alias_url)).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(details).toBeHidden()
    await expect(title).toBeFocused()
    await title.press("Enter")
    await expect(details).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(details).toBeHidden()
  })
}

for (const theme of ["light", "dark"] as const) {
  test(`profile foreground colors preserve badge geometry and avatar contrast in ${theme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto("/settings/profile")
    const hero = page.locator(".profile-hero")
    await expect(hero).toBeVisible()
    const role = hero.locator('[data-slot="badge"]')
    await expect(role).toHaveCSS("height", "20px")
    await expect(role).toHaveCSS("text-decoration-line", "none")
    await expect(role).toHaveCSS("font-size", "12px")
    const contrast = await createAxeBuilder(page)
      .include(".profile-hero")
      .withRules(["color-contrast"])
      .analyze()
    expect(contrast.violations).toEqual([])
  })
}

test("design icon controls and selected navigation survive forced colors", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.emulateMedia({ forcedColors: "active" })
  await page.goto("/conversations/new")
  const sidebar = page.getByRole("complementary", { name: "LinkSense 导航" })
  const collapseIcon = sidebar.locator('svg[data-design-icon="sidebar"]')
  await expect(collapseIcon).toBeVisible()
  expect(
    await collapseIcon.evaluate((element) => {
      const { color, stroke } = getComputedStyle(element)
      return stroke === color
    })
  ).toBe(true)
  for (const name of ["automations", "plugins", "library"]) {
    const icon = sidebar.locator(`[data-design-icon="${name}"]`)
    await expect(icon).toHaveCSS("forced-color-adjust", "none")
    await expect(icon).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
    await expect(icon).toHaveCSS("mask-image", /url\(/)
  }
  await sidebar.getByRole("button", { name: "搜索", exact: true }).click()
  await page.keyboard.press("Escape")
  await sidebar.getByRole("button", { name: "项目", exact: true }).hover()
  await sidebar.getByRole("button", { name: "新建项目", exact: true }).click()
  await expect(
    page.getByRole("dialog").locator('[data-design-icon="close"]')
  ).toHaveCSS("forced-color-adjust", "none")
  await page.keyboard.press("Escape")
  await sidebar.getByRole("link", { name: "应用与工具" }).click()
  for (const variant of ["navigation", "subnavigation"]) {
    const list = page.locator(`[role="tablist"][data-variant="${variant}"]`)
    const selected = list.getByRole("tab", { selected: true })
    const inactive = list.getByRole("tab", { selected: false }).first()
    await expect(inactive).toBeVisible()
    const inactiveBorder = await inactive.evaluate(
      (element) => getComputedStyle(element).borderBottomColor
    )
    await expect(selected).not.toHaveCSS("border-bottom-color", inactiveBorder)
  }
  await page.screenshot({
    path: test.info().outputPath("design-forced-colors.png"),
  })
})

test("application segments remain reachable by keyboard at 390px", async ({
  page,
}) => {
  await page.route("**/api/v1/auth/refresh", (route) =>
    ok(route, createE2EAuthSession("en-US"))
  )
  await page.route("**/api/v1/me", (route) =>
    ok(route, { ...ADMIN, preferred_locale: "en-US", language: "en-US" })
  )
  await page.route("**/api/v1/web-sites**", (route) =>
    ok(route, { items: [], next_cursor: null })
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/capabilities?section=application")
  const list = page.getByRole("tablist", { name: "Application scope" })
  const owned = list.getByRole("tab", { name: "My applications" })
  const sites = list.getByRole("tab", { name: "My sites" })
  const center = list.getByRole("tab", { name: "Application center" })
  await expect(list).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  await expect(list.locator('[data-slot="tabs-indicator"]')).toBeVisible()
  await owned.press("ArrowRight")
  await expect(sites).toBeFocused()
  await expect(owned).toHaveAttribute("aria-selected", "true")
  await page.keyboard.press("Enter")
  await expect(sites).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("tabpanel", { name: "My sites" })).toBeVisible()

  await page.keyboard.press("End")
  await expect(center).toBeFocused()
  await expect(center).toBeInViewport({ ratio: 1 })
  await expect(center).toHaveCSS("outline-offset", "-1px")
  await page.keyboard.press("Space")
  await expect(center).toHaveAttribute("aria-selected", "true")
  await expect(center).toBeInViewport({ ratio: 1 })
  await expectNoHorizontalOverflow(page)
})

test("settings controls stack below their labels when their container is narrow", async ({
  page,
}) => {
  await page.route("**/api/v1/auth/refresh", (route) =>
    ok(route, createE2EAuthSession("en-US"))
  )
  await page.route("**/api/v1/me", (route) =>
    ok(route, { ...ADMIN, preferred_locale: "en-US", language: "en-US" })
  )
  await page.addInitScript(() =>
    localStorage.setItem("linksense.uiFontSize", "18")
  )
  await page.emulateMedia({ colorScheme: "dark" })
  await page.goto("/settings/general")
  await expect(page.locator("html")).toHaveAttribute("lang", "en-US")

  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 })
    for (const id of ["settings-language", "settings-running-message-action"]) {
      const control = page.locator(`#${id}`)
      await expect(control).toBeVisible()
      await expect
        .poll(() =>
          control.evaluate((element) => {
            const heading = document.getElementById(
              element.getAttribute("aria-labelledby") ?? ""
            )
            if (!heading?.parentElement?.parentElement) return null
            const text =
              heading.parentElement.parentElement.getBoundingClientRect()
            const input = element.getBoundingClientRect()
            const header = element
              .closest('[data-slot="settings-section-header"]')
              ?.getBoundingClientRect()
            const stacked = input.top >= text.bottom + 8
            return {
              stacked,
              fullWidth: header
                ? Math.abs(text.width - header.width) < 1 &&
                  Math.abs(input.width - header.width) < 1
                : false,
            }
          })
        )
        .toEqual({ stacked: width < 1440, fullWidth: width < 1440 })
    }
    await expectNoHorizontalOverflow(page)
    if (width === 320 || width === 1440) {
      await page.screenshot({
        path: test.info().outputPath(`settings-stacked-${width}.png`),
        fullPage: true,
      })
    }
  }

  await page
    .locator('[data-slot="card"]')
    .first()
    .evaluate((card) => {
      card.style.maxWidth = "480px"
    })
  const selector = page.locator("#settings-running-message-action")
  await expect
    .poll(() =>
      selector.evaluate((element) => {
        const heading = document.getElementById(
          "running-message-action-heading"
        )
        return heading
          ? element.getBoundingClientRect().top >
              heading.getBoundingClientRect().bottom
          : false
      })
    )
    .toBe(true)

  await page.goto("/settings/security")
  const password = page.locator("#current-password")
  await expect(password).toBeVisible()
  await password.evaluate((element) => {
    const group = element.closest<HTMLElement>(
      '[data-slot="settings-field-group"]'
    )
    if (!group) throw new Error("Expected a settings field group")
    group.style.maxWidth = "480px"
  })
  await expect
    .poll(() =>
      password.evaluate((element) => {
        const label = document.querySelector('label[for="current-password"]')
        return label
          ? element.getBoundingClientRect().top >
              label.getBoundingClientRect().bottom
          : false
      })
    )
    .toBe(true)
  await expectNoHorizontalOverflow(page)
})

test("new task keeps the design orb through hover, pause, and reduced motion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.emulateMedia({
    colorScheme: "dark",
    reducedMotion: "no-preference",
  })
  // The overview lane opens by default and covers the welcome banner's orb.
  await page.addInitScript(() =>
    localStorage.setItem("linksense.taskOverviewOpen", "false")
  )
  await page.goto("/conversations/new")
  const orb = page.locator(".conversation-welcome-icon")
  const artwork = orb.locator('svg[width="176"]')
  await expect(artwork).toBeVisible()
  await expect(artwork).toHaveAttribute("viewBox", "0 0 176 176")
  await expect(orb.locator("img")).toHaveCount(0)
  await expect(orb.locator("canvas")).toHaveCount(0)
  await expect(orb.locator("div[data-paused]")).toHaveCSS(
    "animation-name",
    /welcome-orb-drift/
  )
  const bounds = await orb.boundingBox()
  if (!bounds) throw new Error("Expected the design orb to be visible")
  await page.mouse.move(
    bounds.x + bounds.width * 0.68,
    bounds.y + bounds.height * 0.45
  )
  await expect(orb).toHaveAttribute("data-active", "true")
  await expect(orb.locator("line")).toHaveCount(4)
  const visual = orb.locator(":scope > div").first()
  await expect
    .poll(() =>
      visual.evaluate((node) =>
        Math.abs(new DOMMatrix(getComputedStyle(node).transform).m13)
      )
    )
    .toBeGreaterThan(0.02)
  await page.screenshot({
    path: test.info().outputPath("design-orb-hover.png"),
  })
  const pause = orb.getByRole("button")
  await pause.focus()
  await page.keyboard.press("Space")
  await expect(orb).toHaveAttribute("data-paused", "true")
  await expect(orb.locator("div[data-paused]")).toHaveCSS(
    "animation-play-state",
    "paused"
  )
  await page.emulateMedia({ reducedMotion: "reduce" })
  await expect(orb).toHaveAttribute("data-active", "false")
  await expect(orb.locator("div[data-paused]")).toHaveCSS(
    "animation-name",
    "none"
  )
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await expect(orb).toHaveAttribute("data-paused", "true")
  await pause.focus()
  await page.keyboard.press("Space")
  await expect(orb).toHaveAttribute("data-paused", "false")
  await page.mouse.move(bounds.x - 100, bounds.y)
  await expect(orb).toHaveAttribute("data-active", "false")
  await expect
    .poll(() =>
      visual.evaluate((node) =>
        Math.abs(new DOMMatrix(getComputedStyle(node).transform).m13)
      )
    )
    .toBeLessThan(0.001)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(orb).toBeHidden()
  await expectNoHorizontalOverflow(page)
})

for (const viewport of [
  { width: 1440, height: 1000, theme: "light" },
  { width: 390, height: 844, theme: "light" },
  { width: 1440, height: 1000, theme: "dark" },
] as const) {
  test(`adapted page families render without overflow at ${viewport.width}px in ${viewport.theme}`, async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await page.setViewportSize(viewport)
    await page.emulateMedia({ colorScheme: viewport.theme })
    const pageErrors: string[] = []
    page.on("pageerror", (error) => pageErrors.push(error.message))
    const routes = [
      "/automations",
      "/capabilities",
      "/knowledge-bases",
      "/settings/general",
      "/settings/profile",
      "/settings/quota",
      "/settings/personalization",
      "/settings/appearance",
      "/settings/security",
      "/settings/credentials",
      "/settings/mcp",
      "/settings/weixin",
      "/settings/feedback",
      "/archived",
      "/admin/users",
      "/admin/groups",
      "/admin/roles",
      "/admin/usage",
      "/admin/quotas",
      "/admin/capabilities",
      "/admin/knowledge-bases",
      "/admin/knowledge-sources",
      "/admin/audit",
      "/admin/feedback",
      "/admin/models",
      "/admin/settings",
      "/admin/health",
      "/admin/system-update",
    ]
    for (const route of routes) {
      await page.goto(route)
      await expect(
        page.getByRole("heading", { level: 1 }).first()
      ).toBeVisible()
      await expectNoHorizontalOverflow(page)
      if (
        [
          "/automations",
          "/capabilities",
          "/knowledge-bases",
          "/settings/profile",
          "/settings/appearance",
          "/settings/general",
          "/settings/security",
          "/admin/users",
        ].includes(route)
      ) {
        await page.screenshot({
          path: test
            .info()
            .outputPath(
              `${route.slice(1).replaceAll("/", "-")}-${viewport.width}-${viewport.theme}.png`
            ),
        })
      }
    }
    expect(pageErrors).toEqual([])
  })
}

for (const width of [1440, 390]) {
  test(`shared snapshot keeps its title and read-only notice accessible at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const id = "60000000-0000-4000-8000-000000000001"
    const conversationId = "20000000-0000-4000-8000-000000000001"
    await page.route(`**/api/v1/shared-conversations/${id}`, (route) =>
      ok(route, {
        id,
        conversation_id: conversationId,
        title: "项目研究摘要",
        url_path: `/share/${id}`,
        created_at: NOW,
        updated_at: NOW,
        snapshot: {
          conversation: {
            id: conversationId,
            title: "项目研究摘要",
            updated_at: NOW,
          },
          messages: [
            {
              id: "40000000-0000-4000-8000-000000000001",
              role: "user",
              content_text: "请总结本次项目研究。",
            },
            {
              id: "40000000-0000-4000-8000-000000000002",
              role: "assistant",
              phase: "final_answer",
              content_text: "研究结果已整理完成，建议按优先级推进后续工作。",
            },
          ],
          turns: [],
          files: [],
          activities: [],
          turn_file_change_counts: {},
        },
      })
    )
    await page.goto(`/share/${id}`)
    await expect(
      page.getByRole("heading", { name: "项目研究摘要", exact: true })
    ).toBeVisible()
    await expect(page.getByRole("log")).toContainText("研究结果已整理完成")
    await expect(
      page.getByText("这是会话快照，后续消息不会包含在内。", { exact: true })
    ).toBeVisible()
    await expect(
      page.getByRole("link", { name: "在 LinkSense 中继续" })
    ).toHaveAttribute("href", "/")
    await expect(page.getByRole("textbox")).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
    expect(
      (await createAxeBuilder(page).analyze()).violations.filter(
        (v) => v.impact === "critical" || v.impact === "serious"
      )
    ).toEqual([])
    await page.screenshot({
      path: test.info().outputPath(`shared-snapshot-${width}.png`),
    })
  })
}

test("long shared snapshots keep a bounded virtual list while scrolling", async ({
  page,
}) => {
  const id = "60000000-0000-4000-8000-000000000002"
  const conversationId = "20000000-0000-4000-8000-000000000001"
  await page.route(`**/api/v1/shared-conversations/${id}`, (route) =>
    ok(route, {
      id,
      conversation_id: conversationId,
      title: "Long shared snapshot",
      url_path: `/share/${id}`,
      created_at: NOW,
      updated_at: NOW,
      snapshot: {
        conversation: {
          id: conversationId,
          title: "Long shared snapshot",
          updated_at: NOW,
        },
        messages: Array.from({ length: 200 }, (_, index) => ({
          id: `40000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
          role: "user",
          content_text: `Shared message ${index}`,
        })),
        turns: [],
        files: [],
        activities: [],
        turn_file_change_counts: {},
      },
    })
  )
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/share/${id}`)
    const viewport = page.locator(".shared-conversation-main")
    const rows = page.locator("[data-conversation-row]")
    await expect(
      page.getByText("Shared message 0", { exact: true })
    ).toBeVisible()
    await expect.poll(() => rows.count()).toBeLessThan(30)
    await viewport.evaluate((element) => {
      element.scrollTop = element.scrollHeight
    })
    await expect(
      page.getByText("Shared message 199", { exact: true })
    ).toBeVisible()
    await expect.poll(() => rows.count()).toBeLessThan(30)
    await viewport.evaluate((element) => {
      element.scrollTop = 0
    })
    await expect(
      page.getByText("Shared message 0", { exact: true })
    ).toBeVisible()
    await expect.poll(() => rows.count()).toBeLessThan(30)
  }
})

for (const width of [2048, 390]) {
  test(`task header omits the browser panel at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/conversations/20000000-0000-4000-8000-000000000001")
    await expect(
      page.getByRole("textbox", { name: "任务输入框" })
    ).toBeVisible()
    await expect(
      page.getByRole("button", { name: "查看任务浏览器" })
    ).toHaveCount(0)
    await expect(
      page.getByRole("region", { name: "浏览器", exact: true })
    ).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
  })
}

test("a completed Plan browser MCP call opens a read-only preview", async ({
  page,
}) => {
  const conversationId = "30000000-0000-4000-8000-000000000047"
  const turnId = "40000000-0000-4000-8000-000000000047"
  await page.route(`**/api/v1/conversations/${conversationId}`, (route) =>
    ok(route, {
      conversation: {
        id: conversationId,
        title: "网页调查",
        collaboration_mode: "plan",
        execution_status: "completed",
        archive_status: "active",
        project_id: null,
        updated_at: NOW,
      },
      turns: [{ id: turnId, status: "completed", started_at: NOW }],
      events: [
        {
          id: "60000000-0000-4000-8000-000000000047",
          conversation_id: conversationId,
          turn_id: turnId,
          sequence_no: 1,
          visibility: "user_collapsed",
          sse_event_id: "plan-browser:1",
          event_type: "item/completed",
          created_at: NOW,
          payload: {
            schema_version: 2,
            source: "codex_app_server",
            method: "item/completed",
            params: {
              threadId: "thread-plan-browser",
              turnId,
              item: {
                id: "mcp-browser-1",
                type: "mcpToolCall",
                status: "completed",
                server: "linksense_managed_browser",
                tool: "run_browser_command",
              },
            },
          },
        },
      ],
    })
  )
  const actions: BrowserPanelRequest["action"][] = []
  await page.route(`**/api/v1/conversations/${conversationId}/browser`, (route) => {
    actions.push((route.request().postDataJSON() as BrowserPanelRequest).action)
    return ok(route, {
      mode: "agent",
      has_control: false,
      lease_expires_at: null,
      frame: {
        image:
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        width: 1,
        height: 1,
        url: "https://example.test",
        title: "调查中的页面",
      },
    })
  })
  await page.goto(`/conversations/${conversationId}`)
  await page.getByRole("button", { name: "查看任务浏览器" }).click()
  const panel = page.getByRole("region", { name: "浏览器", exact: true })
  const image = panel.getByRole("img", { name: "调查中的页面" })
  await expect(image).toBeVisible()
  await expect(panel.getByRole("button", { name: "接管浏览器" })).toHaveCount(0)
  await image.click()
  await panel.getByRole("button", { name: "关闭浏览器面板" }).click()
  await expect(panel).toHaveCount(0)
  expect(actions.length).toBeGreaterThan(0)
  expect([...new Set(actions)]).toEqual(["frame"])
})

async function installVoiceCaptureMock(page: Page) {
  await page.addInitScript(() => {
    const track = { stop() {} }
    const stream = {
      getTracks: () => [track],
      getAudioTracks: () => [track],
    } as unknown as MediaStream

    class FakeMediaRecorder {
      static isTypeSupported() {
        return true
      }

      readonly mimeType = "audio/webm"
      state: RecordingState = "inactive"
      ondataavailable: ((event: BlobEvent) => void) | null = null
      onerror: ((event: Event) => void) | null = null
      onstop: ((event: Event) => void) | null = null

      start() {
        this.state = "recording"
      }

      stop() {
        this.state = "inactive"
        this.onstop?.(new Event("stop"))
      }
    }

    const analyser = {
      fftSize: 1024,
      frequencyBinCount: 512,
      smoothingTimeConstant: 0,
      getByteTimeDomainData(samples: Uint8Array) {
        samples.forEach((_, index) => {
          samples[index] = index % 2 === 0 ? 144 : 112
        })
      },
      getByteFrequencyData(samples: Uint8Array) {
        samples.fill(180)
      },
      disconnect() {},
    } as unknown as AnalyserNode
    const source = {
      connect() {},
      disconnect() {},
    } as unknown as MediaStreamAudioSourceNode

    class FakeAudioContext {
      readonly state: AudioContextState = "running"
      readonly sampleRate = 48_000

      createAnalyser() {
        return analyser
      }

      createMediaStreamSource() {
        return source
      }

      resume() {
        return Promise.resolve()
      }

      close() {
        return Promise.resolve()
      }
    }

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve(stream) },
    })
    Object.defineProperty(window, "MediaRecorder", {
      configurable: true,
      value: FakeMediaRecorder,
    })
    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      value: FakeAudioContext,
    })
  })
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 320, height: 568 },
]) {
  test(`voice recording controls stay left of Send at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await installVoiceCaptureMock(page)
    await page.setViewportSize(viewport)
    await page.goto("/conversations/new")

    const input = page.getByRole("textbox", { name: "任务输入框" })
    await page.getByRole("button", { name: "语音输入" }).click()

    const actions = page.getByTestId("composer-primary-actions")
    const recordingPanel = page.getByTestId("voice-recording-panel")
    const stopVoice = page.getByRole("button", { name: "停止语音输入" })
    const send = page.getByRole("button", { name: "发送" })
    await expect(input).toBeVisible()
    await expect(page.getByText("正在连接麦克风…")).toHaveCount(0)
    await expect(recordingPanel).toBeVisible()
    await expect(
      recordingPanel.locator("[data-waveform-sample]").first()
    ).toBeVisible()

    const [actionsBox, recordingBox, stopBox, sendBox] = await Promise.all([
      actions.boundingBox(),
      recordingPanel.boundingBox(),
      stopVoice.boundingBox(),
      send.boundingBox(),
    ])
    expect(actionsBox).not.toBeNull()
    expect(recordingBox).not.toBeNull()
    expect(stopBox).not.toBeNull()
    expect(sendBox).not.toBeNull()
    expect(recordingBox!.x + recordingBox!.width).toBeLessThanOrEqual(
      sendBox!.x
    )
    expect(stopBox!.x + stopBox!.width).toBeLessThanOrEqual(sendBox!.x)
    expect(
      Math.abs(
        recordingBox!.y +
          recordingBox!.height / 2 -
          (sendBox!.y + sendBox!.height / 2)
      )
    ).toBeLessThanOrEqual(1)
    await expectNoHorizontalOverflow(page)
  })
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 2222, height: 1000 },
  { width: 1720, height: 900 },
  { width: 1721, height: 900 },
  { width: 1024, height: 768 },
  { width: 832, height: 970 },
  { width: 390, height: 844 },
  { width: 320, height: 568 },
]) {
  test(`new task welcome remains clear at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await mockTaskHomeApi(
      page,
      viewport.width === 320
        ? "Enterprise reasoning model with a long name"
        : undefined
    )
    await page.setViewportSize(viewport)
    await page.goto("/conversations/new")

    await expect(
      page.getByRole("heading", {
        name: "我们一起在 LinkSense 中做些什么？",
        exact: true,
      })
    ).toBeVisible()
    await expect(
      page.getByRole("heading", { name: "新任务", exact: true })
    ).toBeInViewport()
    await expect
      .poll(() =>
        page.locator(".conversation-scroll").evaluate((node) => node.scrollTop)
      )
      .toBe(0)
    if (viewport.width >= 1440) {
      await expect(page.locator(".conversation-welcome-icon")).toBeVisible()
    } else {
      await expect(page.locator(".conversation-welcome-icon")).toBeHidden()
    }
    await expect(
      page.getByText("还没有任务。可以直接从输入框开始。", {
        exact: true,
      })
    ).toHaveCount(0)
    await expectNoHorizontalOverflow(page)

    const scrollBox = await page.locator(".conversation-scroll").boundingBox()
    const controlsBox = await page
      .locator(".conversation-bottom-stack")
      .boundingBox()
    if (!scrollBox || !controlsBox)
      throw new Error("Expected the home task layout")
    expect(scrollBox.y + scrollBox.height).toBeLessThanOrEqual(controlsBox.y)
    await expectTaskHomeLayout(page)
    const cards = page
      .getByRole("group", { name: "常见任务建议" })
      .getByRole("button")
    await expect(cards).toHaveCount(4)
    if (viewport.width <= 1024) {
      const compactComposer = await page
        .locator(".composer-shell")
        .boundingBox()
      expect(compactComposer?.height).toBeLessThanOrEqual(160)
      for (const card of await cards.all()) {
        const cardBox = await card.boundingBox()
        expect(cardBox?.height).toBeLessThanOrEqual(136)
      }
    }
    await expect(
      page.getByRole("button", { name: "回到底部", exact: true })
    ).toHaveCount(0)
    const actionBoxes = await page
      .getByTestId("composer-primary-actions")
      .locator("button")
      .evaluateAll((buttons) =>
        buttons
          .filter((button) => button.getClientRects().length > 0)
          .map((button) => {
            const rect = button.getBoundingClientRect()
            return {
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
            }
          })
      )
    for (let i = 0; i < actionBoxes.length; i++) {
      for (let j = i + 1; j < actionBoxes.length; j++) {
        const a = actionBoxes[i]!
        const b = actionBoxes[j]!
        expect(
          a.right <= b.left + 1 ||
            b.right <= a.left + 1 ||
            a.bottom <= b.top + 1 ||
            b.bottom <= a.top + 1
        ).toBe(true)
      }
    }
    await page.screenshot({
      path: test.info().outputPath(`task-home-${viewport.width}.png`),
    })
    await cards.last().scrollIntoViewIfNeeded()
    await expect(cards.last()).toBeInViewport()
    await cards.last().click()
    await expect(
      page.getByRole("textbox", { name: "任务输入框" })
    ).not.toHaveValue("")
    const input = page.getByRole("textbox", { name: "任务输入框" })
    await input.fill("")
    const emptyHeight = (await input.boundingBox())?.height ?? 0
    await input.fill(
      Array.from(
        { length: 12 },
        (_, index) => `第 ${index + 1} 行：请整理项目资料，保留全部内容。`
      ).join("\n")
    )
    await expect
      .poll(async () => (await input.boundingBox())?.height ?? 0)
      .toBeGreaterThan(emptyHeight)
    expect((await input.boundingBox())?.height).toBeLessThanOrEqual(
      viewport.height * 0.25 + 2
    )
    await expect(
      page.getByRole("button", { name: "发送", exact: true })
    ).toBeInViewport()
    await input.fill("")
    await expect
      .poll(async () => (await input.boundingBox())?.height ?? 0)
      .toBeLessThanOrEqual(emptyHeight + 1)
  })
}

for (const viewport of [
  { width: 1440, height: 900, theme: "light" },
  { width: 390, height: 844, theme: "light" },
  { width: 1440, height: 900, theme: "dark" },
] as const) {
  test(`UI acceptance fixes keep header actions and single borders at ${viewport.width}px in ${viewport.theme}`, async ({
    page,
  }) => {
    await page.addInitScript((userId) => {
      sessionStorage.setItem(
        `linksense.browserNotifications.promptDismissed:${userId}`,
        "true"
      )
    }, ADMIN.id)
    await mockTaskHomeApi(page)
    await page.setViewportSize(viewport)
    await page.emulateMedia({ colorScheme: viewport.theme })
    await page.goto("/conversations/new")
    await expect(
      page.locator('[data-slot="powered-by-linksense"]')
    ).toHaveCount(0)
    const header = page.getByRole("banner")
    await expect(
      header.getByRole("button", { name: "自动化通知" })
    ).toHaveCount(0)
    const mobile = viewport.width < 768
    if (mobile) {
      await page.getByRole("button", { name: "打开导航", exact: true }).click()
    }
    const sidebar = page.locator(
      mobile ? ".mobile-navigation-sheet" : "#app-sidebar"
    )
    const notification = sidebar.getByRole("button", { name: "自动化通知" })
    await expect(notification).toBeInViewport()
    await expect(notification).toHaveCSS("width", "28px")
    await expect(notification.locator("[data-design-icon]")).toHaveCSS(
      "width",
      "16px"
    )
    await expect(sidebar.locator(".sidebar-brand-bar")).toHaveCSS(
      "border-bottom-width",
      "1px"
    )
    if (mobile) {
      await sidebar.getByRole("button", { name: "关闭", exact: true }).click()
    }
    const composer = page.locator(".composer-shell")
    const input = composer.getByRole("textbox", { name: "任务输入框" })
    await input.blur()
    await page.mouse.move(1, 1)
    const border = await composer.evaluate(
      (element) => getComputedStyle(element).borderColor
    )
    await composer.hover()
    await expect(composer).toHaveCSS("border-color", border)
    await input.focus()
    await expect(composer).toHaveCSS("border-color", border)
    await expect(composer).toHaveCSS("outline-style", "none")
    const card = page.locator(".conversation-starter-question").first()
    await card.hover()
    await expect(card).not.toHaveClass(/card-spotlight/u)
    await expect
      .poll(() =>
        card.evaluate((element) => {
          return {
            borderWidth: getComputedStyle(element).borderTopWidth,
            overlay: getComputedStyle(element, "::after").content,
          }
        })
      )
      .toEqual({
        borderWidth: "1px",
        overlay: "none",
      })
    await page.screenshot({
      path: test.info().outputPath("ui-acceptance-home.png"),
    })
    if (viewport.width >= 768) {
      const collapse = sidebar.getByRole("button", { name: "折叠侧边栏" })
      const iconColor = await collapse.evaluate(
        (element) => getComputedStyle(element).color
      )
      await collapse.hover()
      await expect(collapse).toHaveCSS("color", iconColor)
      await collapse.click()
      await expect(notification).not.toBeInViewport()
      await expect(
        header.getByRole("button", { name: "自动化通知" })
      ).toHaveCount(0)
      await page.getByRole("button", { name: "展开侧边栏" }).click()
      await expect(notification).toBeInViewport()
    }
    await page.goto("/automations")
    await expect(
      page.locator('[data-slot="page-top-bar"]').getByRole("button", {
        name: "自动化通知",
      })
    ).toHaveCount(0)
    if (mobile) {
      await page.getByRole("button", { name: "打开导航", exact: true }).click()
    }
    await expect(notification).toBeInViewport()
    await expectNoHorizontalOverflow(page)
  })
}

test("task composer follows the toolbar design while remaining usable on narrow screens", async ({
  page,
}) => {
  await mockTaskHomeApi(page)
  await page.route("**/api/v1/auth/refresh", (route) =>
    ok(route, createE2EAuthSession("en-US"))
  )
  await page.route("**/api/v1/me", (route) =>
    ok(route, { ...ADMIN, language: "en-US", preferred_locale: "en-US" })
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/conversations/new")

  const composer = page.locator(".composer-shell")
  const toolbar = composer.locator('[data-slot="composer-toolbar"]')
  const input = composer.getByRole("textbox", { name: "Task composer" })
  const add = toolbar.getByRole("button", { name: "Add content", exact: true })
  const workspace = toolbar.getByRole("combobox", { name: "Project" })
  const voice = toolbar.getByRole("button", { name: "Voice input" })
  const send = toolbar.getByRole("button", { name: "Send", exact: true })

  await expect(add).toHaveText("")
  await expect(add).toHaveCSS("padding-left", "6px")
  await expect(add).toHaveCSS("padding-right", "6px")
  await expect(add).toHaveCSS("margin-left", "-6px")
  await expect(add).toHaveCSS("margin-right", "-6px")
  await add.hover()
  await expect(add).toHaveCSS("background-color", "rgb(242, 246, 253)")
  await add.click()
  const knowledgeRow = page.getByRole("option", { name: "Knowledge" })
  await expect(knowledgeRow).toBeVisible()
  await expect(knowledgeRow).toHaveText("Knowledge")
  await expect(
    knowledgeRow.locator('[data-design-icon="knowledge"]')
  ).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("option", { name: "Knowledge" })).toHaveCount(0)
  await expect(workspace).toContainText("Public workspace")
  await expect(
    workspace.locator('[data-design-icon="chevron-down"]')
  ).toBeVisible()
  await expect(toolbar.locator('[data-slot="composer-separator"]')).toHaveCount(
    1
  )
  await expect(voice).toHaveCSS("width", "32px")
  await expect(send).toHaveCSS("width", "32px")
  await expect(send).toHaveAttribute("aria-disabled", "true")
  const sendDisabledColor = await composer.evaluate((element) => {
    const probe = document.createElement("span")
    probe.style.backgroundColor = "var(--app-send-disabled)"
    element.append(probe)
    const color = getComputedStyle(probe).backgroundColor
    probe.remove()
    return color
  })
  await expect(send).toHaveCSS("background-color", sendDisabledColor)
  await input.blur()
  await page.mouse.move(1, 1)
  const neutralBorder = await composer.evaluate(
    (element) => getComputedStyle(element).borderTopColor
  )
  await composer.hover()
  await expect(composer).toHaveCSS("border-top-color", neutralBorder)
  await input.focus()
  await expect(composer).toHaveCSS("border-top-color", neutralBorder)
  await input.fill("Review this document")
  await expect(send).toHaveAttribute("aria-disabled", "false")
  await expect(send).toHaveCSS("background-color", "rgb(8, 116, 255)")
  await page.screenshot({
    path: test.info().outputPath("composer-desktop.png"),
  })

  await page.setViewportSize({ width: 390, height: 844 })
  await expectNoHorizontalOverflow(page)
  await expect(add).toBeInViewport()
  await expect(voice).toBeInViewport()
  await expect(workspace).toBeInViewport()
  await expect(send).toBeInViewport()
  await page.screenshot({ path: test.info().outputPath("composer-mobile.png") })

  await page.setViewportSize({ width: 320, height: 568 })
  await expectNoHorizontalOverflow(page)
  await expect(add).toBeInViewport()
  await expect(voice).toBeInViewport()
  await expect(workspace).toBeInViewport()
  await expect(send).toBeInViewport()
  expect((await composer.boundingBox())?.height).toBeLessThanOrEqual(160)
})

test("speech-to-text model settings fetch and select an available model", async ({
  page,
}) => {
  let savedModel = "whisper-1"
  const settings = () => ({
    configured: true,
    revision: 2,
    enabled: true,
    provider: "openai_compatible",
    provider_options: { api_version: null },
    base_url: "https://speech.example.test/v1",
    api_key_configured: true,
    model: savedModel,
    providers: voiceTranscriptionProviderDefinitions,
  })
  await page.route("**/api/v1/admin/model-provider-settings", (route) =>
    ok(route, {
      management_enabled: true,
      configured: false,
      revision: 0,
      providers: [],
      default_model: null,
      title_model: null,
      memory_extraction_model: null,
    })
  )
  await page.route("**/api/v1/admin/voice-transcription-settings", (route) => {
    if (route.request().method() === "PUT") {
      savedModel =
        updateVoiceTranscriptionSettingsSchema.parse(
          route.request().postDataJSON()
        ).model ?? ""
      return ok(route, {
        code: "SYSTEM_SETTINGS_UPDATED",
        settings: settings(),
      })
    }
    return ok(route, settings())
  })
  await page.route(
    "**/api/v1/admin/voice-transcription-settings/discover",
    (route) =>
      ok(route, {
        status: "supported",
        truncated: false,
        models: [
          {
            id: "speech-test",
            display_name: "Speech test",
            context_window: null,
            supports_image_input: null,
          },
        ],
      })
  )
  await page.goto("/admin/models")
  await page.getByRole("tab", { name: "语音转文字模型" }).click()
  await page.getByRole("button", { name: "获取可用模型" }).click()
  const model = page.getByRole("combobox", { name: "语音转文字模型名称" })
  await model.fill("Speech test")
  await page.getByRole("option", { name: "Speech test (speech-test)" }).click()
  await expect(model).toHaveValue("speech-test")
  await page.getByRole("button", { name: "保存语音转文字模型" }).click()
  await expect.poll(() => savedModel).toBe("speech-test")
})

test("task suggestions follow the installed edition on desktop and mobile", async ({
  page,
}) => {
  await mockTaskHomeApi(page)
  let enabled = false
  await page.route("**/api/v1/system/bootstrap", (route) =>
    ok(route, {
      initialized: true,
      system_name: "LinkSense",
      default_language: "zh-CN",
      knowledge: { enabled },
    })
  )
  const group = page.getByRole("group", { name: "常见任务建议" })
  const cards = group.getByRole("button")
  const knowledge = group.getByRole("button", { name: /查询内部知识/u })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    enabled = false
    await page.goto("/conversations/new")
    await expect(cards).toHaveCount(3)
    await expect(knowledge).toHaveCount(0)
    const rows = await cards.evaluateAll((buttons) =>
      buttons.map((button) => Math.round(button.getBoundingClientRect().top))
    )
    expect(new Set(rows).size).toBe(width === 1440 ? 1 : 3)
    await expectNoHorizontalOverflow(page)

    enabled = true
    await page.reload()
    await expect(cards).toHaveCount(4)
    await knowledge.click()
    const composer = page.getByRole("textbox", { name: "任务输入框" })
    await expect(composer).toHaveValue(/^请基于我选择的知识库/u)
    await expect(composer).toBeFocused()
    await expectNoHorizontalOverflow(page)
  }
})

test("compact English task home keeps shortcuts and model controls readable", async ({
  page,
}) => {
  await mockTaskHomeApi(page)
  await page.route("**/api/v1/auth/refresh", (route) =>
    ok(route, createE2EAuthSession("en-US"))
  )
  await page.route("**/api/v1/me", (route) =>
    ok(route, { ...ADMIN, language: "en-US", preferred_locale: "en-US" })
  )
  await page.setViewportSize({ width: 832, height: 970 })
  await page.emulateMedia({ colorScheme: "dark" })
  await page.goto("/conversations/new")
  const composer = page.locator(".composer-shell")
  await expect(
    page.getByRole("textbox", { name: "Task composer" })
  ).toBeVisible()
  const composerBox = await composer.boundingBox()
  expect(composerBox?.height).toBeLessThanOrEqual(160)
  const cards = page
    .getByRole("group", { name: "Common task suggestions" })
    .getByRole("button")
  await expect(cards).toHaveCount(4)
  for (const card of await cards.all()) {
    await expect(card).toBeInViewport()
    expect((await card.boundingBox())?.height).toBeLessThanOrEqual(136)
  }
  await composer
    .getByRole("button", { name: "Choose model and reasoning effort" })
    .click()
  await expect(page.getByRole("dialog")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
  await page.screenshot({
    path: test.info().outputPath("task-home-compact-en-dark.png"),
  })
  for (const width of [1720, 1721, 2365]) {
    await page.setViewportSize({ width, height: 970 })
    await expectTaskHomeLayout(page)
  }
  await page.screenshot({
    path: test.info().outputPath("task-home-wide-en-dark.png"),
  })
})

async function expectTaskHomeLayout(page: Page): Promise<void> {
  const layout = await page
    .locator(".conversation-workspace")
    .evaluate((workspace) => {
      const welcome = workspace.querySelector(".conversation-welcome")
      const composer = workspace.querySelector(".composer-shell")
      const column = workspace.querySelector(".conversation-column")
      const scroller = workspace.querySelector(".conversation-scroll")
      const attribution = workspace.querySelector(".conversation-attribution")
      if (!welcome || !composer || !column || !scroller)
        throw new Error("Expected the task home and composer")
      const { left, right } = scroller.getBoundingClientRect()
      const railSpace = Number.parseFloat(
        getComputedStyle(scroller).paddingInlineEnd
      )
      return {
        readingCenter: (left + right - railSpace) / 2,
        column: column.getBoundingClientRect().toJSON(),
        welcome: welcome.getBoundingClientRect().toJSON(),
        composer: composer.getBoundingClientRect().toJSON(),
        attribution: attribution?.getClientRects().length
          ? attribution.getBoundingClientRect().toJSON()
          : null,
      }
    })
  expect(layout.welcome.width).toBeLessThanOrEqual(1112)
  expect(layout.composer.width).toBeLessThanOrEqual(1112)
  expect(
    Math.abs(layout.welcome.left - layout.composer.left)
  ).toBeLessThanOrEqual(1)
  expect(
    Math.abs(layout.welcome.right - layout.composer.right)
  ).toBeLessThanOrEqual(1)
  const columnCenter = (layout.column.left + layout.column.right) / 2
  expect(Math.abs(columnCenter - layout.readingCenter)).toBeLessThanOrEqual(1)
  expect(
    Math.abs((layout.composer.left + layout.composer.right) / 2 - columnCenter)
  ).toBeLessThanOrEqual(1)
  if (layout.attribution) {
    const mark = layout.attribution
    const composer = layout.composer
    expect(
      mark.right <= composer.left ||
        mark.left >= composer.right ||
        mark.bottom <= composer.top ||
        mark.top >= composer.bottom
    ).toBe(true)
  }
}

for (const theme of ["light", "dark"] as const) {
  test(`task home follows the design and keeps search usable in ${theme}`, async ({
    page,
  }) => {
    await mockTaskHomeApi(page)
    await page.emulateMedia({ colorScheme: theme })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto("/conversations/new")
    const cards = page
      .getByRole("group", { name: "常见任务建议" })
      .getByRole("button")
    await expect(cards).toHaveCount(4)
    const cardBoxes = await Promise.all(
      (await cards.all()).map((card) => card.boundingBox())
    )
    expect(cardBoxes).toHaveLength(4)
    const [firstCard, secondCard, thirdCard, fourthCard] = cardBoxes
    expect(firstCard).not.toBeNull()
    expect(secondCard).not.toBeNull()
    expect(thirdCard).not.toBeNull()
    expect(fourthCard).not.toBeNull()
    // The starter questions form top-aligned rows of two cards.
    expect(Math.abs(firstCard!.y - secondCard!.y)).toBeLessThan(1)
    expect(Math.abs(thirdCard!.y - fourthCard!.y)).toBeLessThan(1)
    expect(thirdCard!.y).toBeGreaterThan(firstCard!.y)
    await expect(
      page.getByRole("complementary", { name: "LinkSense 导航" })
    ).toHaveCSS("width", "272px")
    const results = await createAxeBuilder(page)
      .include("#main-content")
      .withTags(["wcag2a", "wcag2aa"])
      .analyze()
    expect(results.violations).toEqual([])
    await page.screenshot({
      path: test.info().outputPath(`task-home-${theme}.png`),
    })
    await page.getByRole("button", { name: "搜索", exact: true }).click()
    await expect(page.getByRole("dialog")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
  })
}

for (const viewport of [
  { width: 1440, height: 1024 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
  { width: 320, height: 568 },
]) {
  test(`settings and fixed roles remain usable at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport)
    await page.goto("/settings/general")
    await expect(
      page.getByRole("heading", { name: "常规", exact: true })
    ).toBeVisible()
    await expect(page.locator("main")).toHaveCount(1)
    await expect(
      page.getByRole("complementary", { name: "设置导航" })
    ).toBeVisible()
    await expectNoHorizontalOverflow(page)

    if (viewport.width < 768) {
      const navigation = page.getByRole("button", { name: "设置导航" })
      await navigation.click()
      await expect(page.getByRole("navigation", { name: "个人" })).toBeVisible()
      await expect(
        page.getByRole("link", { name: "常规", exact: true })
      ).toHaveCSS("height", "32px")
      await page.keyboard.press("Escape")
      await expect(navigation).toHaveAttribute("aria-expanded", "false")
    } else {
      await expect(
        page.getByRole("link", { name: "常规", exact: true })
      ).toHaveCSS("height", "32px")
      await page.getByRole("textbox", { name: "搜索设置" }).fill("安全")
      await expect(
        page.getByRole("link", { name: "账号安全", exact: true })
      ).toBeVisible()
      await expect(page.getByRole("link", { name: /个人资料/ })).toHaveCount(0)
    }

    await page.goto("/settings/appearance")
    await expect(
      page.getByRole("heading", { name: "外观", exact: true })
    ).toBeVisible()
    await expect(page.getByRole("radio")).toHaveCount(3)
    const uiFontSize = page.getByRole("spinbutton", { name: "UI 字号" })
    await expect(uiFontSize).toHaveValue("14")
    await uiFontSize.fill("18")
    await uiFontSize.blur()
    await expect(page.locator("html")).toHaveAttribute(
      "data-ui-font-size",
      "18"
    )
    await expectNoHorizontalOverflow(page)

    await page.goto("/capabilities")
    await expect(
      page.getByRole("heading", { name: "应用", exact: true })
    ).toBeVisible()
    await expect(
      page.getByRole("tab", { name: "应用", exact: true })
    ).toHaveAttribute("aria-selected", "true")
    await page.getByRole("tab", { name: "插件" }).click()
    await expect(
      page.getByText("还没有已安装的插件", { exact: true })
    ).toBeVisible()
    await expect(
      page.getByText("没有符合条件的个人插件", { exact: true })
    ).toBeVisible()
    await page.getByRole("tab", { name: "技能" }).click()
    await expect(
      page.getByText("还没有已安装的技能", { exact: true })
    ).toBeVisible()
    await expect(
      page.getByText("没有符合条件的个人技能", { exact: true })
    ).toBeVisible()
    await expectNoHorizontalOverflow(page)

    await page.goto("/archived")
    await expect(
      page.getByRole("heading", { name: "已归档任务", exact: true })
    ).toBeVisible()
    await expect(
      page.getByRole("textbox", { name: "搜索已归档任务的标题、消息或附件…" })
    ).toBeVisible()
    await expectNoHorizontalOverflow(page)

    await page.goto("/admin/roles")
    await expect(
      page.getByRole("heading", { name: "角色与权限", exact: true })
    ).toBeVisible()
    await expect(page.getByText("user", { exact: true })).toBeVisible()
    await expect(page.getByText("admin", { exact: true })).toBeVisible()
    await expect(
      page.getByRole("button", { name: /新增角色|创建角色/ })
    ).toHaveCount(0)
    await expect(
      page.getByRole("complementary", { name: "设置导航" })
    ).toBeVisible()
    await expect(
      page.getByRole("complementary", { name: "LinkSense 导航" })
    ).toHaveCount(0)

    if (viewport.width < 768) {
      await page.getByRole("button", { name: "设置导航" }).click()
    }
    await expect(page.getByRole("link", { name: /用户与用户组/ })).toBeVisible()
    await expectNoHorizontalOverflow(page)
  })
}

test("desktop sidebar reveals its resize handle, resizes, and restores the width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/conversations/new")

  const sidebar = page.getByRole("complementary", {
    name: "LinkSense 导航",
  })
  const resizeHandle = page.getByRole("separator", {
    name: "调整侧边栏宽度",
  })
  await expect(resizeHandle).toBeVisible()
  await expect(resizeHandle).toHaveCSS("cursor", "col-resize")
  expect(
    await resizeHandle.evaluate(
      (element) => getComputedStyle(element, "::after").opacity
    )
  ).toBe("0")
  expect(
    await resizeHandle.evaluate((element) => {
      const style = getComputedStyle(element, "::after")
      return { top: style.top, bottom: style.bottom }
    })
  ).toEqual({ top: "0px", bottom: "0px" })

  const handleBox = await resizeHandle.boundingBox()
  expect(handleBox).not.toBeNull()
  if (!handleBox) return

  const targetWidth =
    Number(await resizeHandle.getAttribute("aria-valuenow")) + 92
  const startX = handleBox.x + handleBox.width / 2
  const dragY = handleBox.y + 120
  await page.mouse.move(startX, dragY)
  await expect
    .poll(() =>
      resizeHandle.evaluate(
        (element) => getComputedStyle(element, "::after").opacity
      )
    )
    .toBe("0.35")

  await page.mouse.down()
  await page.mouse.move(startX + 92, dragY, { steps: 4 })
  await page.mouse.up()

  await expect(resizeHandle).toHaveAttribute(
    "aria-valuenow",
    String(targetWidth)
  )
  const resizedSidebarBox = await sidebar.boundingBox()
  expect(resizedSidebarBox?.width).toBeCloseTo(targetWidth, 0)
  expect(
    await page.evaluate(() =>
      window.localStorage.getItem("linksense.sidebarWidth")
    )
  ).toBe(String(targetWidth))

  await page.reload()
  await expect(resizeHandle).toHaveAttribute(
    "aria-valuenow",
    String(targetWidth)
  )
  const restoredSidebarBox = await sidebar.boundingBox()
  expect(restoredSidebarBox?.width).toBeCloseTo(targetWidth, 0)

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(resizeHandle).toBeHidden()
})

test("sidebars share the design palette and preserve distinct active states in both themes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/conversations/20000000-0000-4000-8000-000000000001")

  const appSidebar = page.getByRole("complementary", {
    name: "LinkSense 导航",
  })
  await expect(appSidebar).toHaveCSS(
    "background-color",
    "color(srgb 0.968627 0.972549 0.980392 / 0.68)"
  )
  await expect(
    appSidebar.locator(".sidebar-conversation-item.sidebar-link-active")
  ).toHaveCSS("background-color", "color(srgb 0.0313726 0.454902 1 / 0.06)")
  const capabilitiesLink = appSidebar.getByRole("link", { name: "应用与工具" })
  await capabilitiesLink.hover()
  await expect(capabilitiesLink).toHaveCSS(
    "background-color",
    "color(srgb 0.0313726 0.454902 1 / 0.045)"
  )

  await page.goto("/settings/general")
  const settingsSidebar = page.getByRole("complementary", {
    name: "设置导航",
  })
  await expect(settingsSidebar).toHaveCSS(
    "background-color",
    "rgb(247, 248, 250)"
  )
  await expect(
    settingsSidebar.locator(".settings-navigation-link-active")
  ).toHaveCSS("background-color", "color(srgb 0.0313726 0.454902 1 / 0.06)")
  const inactiveSettingsLink = settingsSidebar
    .locator(".settings-navigation-link:not(.settings-navigation-link-active)")
    .first()
  await inactiveSettingsLink.hover()
  await expect(inactiveSettingsLink).toHaveCSS(
    "background-color",
    "color(srgb 0.0313726 0.454902 1 / 0.045)"
  )

  await page.emulateMedia({ colorScheme: "dark" })
  await expect(settingsSidebar).toHaveCSS("background-color", "rgb(32, 32, 32)")
  await expect(
    settingsSidebar.locator(".settings-navigation-link-active")
  ).toHaveCSS("background-color", "color(srgb 0.545098 0.713726 1 / 0.14)")
  await inactiveSettingsLink.hover()
  await expect(inactiveSettingsLink).toHaveCSS(
    "background-color",
    "color(srgb 0.545098 0.713726 1 / 0.1)"
  )
})

test("account menu follows keyboard dismissal and routes to standalone settings", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/conversations/new")
  await expect(page.getByRole("textbox", { name: "任务输入框" })).toBeFocused()
  const accountTrigger = page.getByRole("button", { name: "Eli", exact: true })
  await accountTrigger.focus()
  await page.keyboard.press("Enter")
  const menu = page.getByRole("menu")
  const settingsItem = menu.getByRole("menuitem", { name: "设置" })
  await expect(settingsItem).toBeVisible()
  await expect(menu.getByRole("menuitem").first()).toBeFocused()
  await expect(menu.getByRole("menuitem", { name: "管理中心" })).toHaveCount(0)
  await expect(menu.getByRole("menuitem", { name: "个人设置" })).toHaveCount(0)
  await expect(menu.getByRole("menuitem", { name: "个人凭据" })).toHaveCount(0)
  await expect(menu.getByText("Eli", { exact: true })).toHaveCSS(
    "font-size",
    "14px"
  )
  await expect(menu.getByText("eli@example.com", { exact: true })).toHaveCount(
    0
  )
  await expect(menu.getByText("管理员", { exact: true })).toHaveCount(0)
  await expect(accountTrigger.getByText("管理员", { exact: true })).toHaveCount(
    0
  )
  await expect(settingsItem).toHaveCSS("font-size", "14px")
  await page.keyboard.press("Escape")
  await expect(accountTrigger).toBeFocused()

  await page.keyboard.press("Enter")
  await page.getByRole("menuitem", { name: "设置" }).click()
  await expect(page).toHaveURL(/\/settings\/general$/u)
  await expect(
    page.getByRole("heading", { name: "常规", exact: true })
  ).toBeVisible()
})

test("a pointer press outside the account menu focuses the task input", async ({
  page,
}) => {
  await page.goto("/conversations/new")
  const composer = page.getByRole("textbox", { name: "任务输入框" })
  await expect(composer).toBeFocused()
  await page.getByRole("button", { name: "Eli", exact: true }).click()
  const menu = page.getByRole("menu", { name: "Eli", exact: true })
  await expect(menu).toBeVisible()
  await composer.click()
  await expect(menu).toBeHidden()
  await expect(composer).toBeFocused()
})

test("clicking the account-menu quota opens personal quota usage", async ({
  page,
}) => {
  await page.goto("/conversations/new")
  await page.getByRole("button", { name: "Eli", exact: true }).click()
  const quota = page.getByRole("menuitem", { name: /额度/u })
  await expect(quota).toHaveAttribute("href", "/settings/quota")
  await quota.click()
  await expect(page).toHaveURL(/\/settings\/quota$/u)
  await expect(
    page.getByRole("heading", { level: 1, name: "额度使用" })
  ).toBeVisible()
  await expect(page.getByRole("menu")).toHaveCount(0)
})

test.describe("touch navigation", () => {
  test.use({ hasTouch: true })

  test("keeps 40px navigation targets and restores account focus inside the drawer", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/conversations/new")
    await page.getByRole("button", { name: "打开导航", exact: true }).tap()
    const drawer = page.getByRole("dialog", { name: "LinkSense" })
    for (const name of ["新任务", "自动化"]) {
      await expect(drawer.getByRole("link", { name, exact: true })).toHaveCSS(
        "height",
        "40px"
      )
    }
    const account = drawer.getByRole("button", { name: "Eli", exact: true })
    const menu = page.getByRole("menu", { name: "Eli", exact: true })
    await account.press("Enter")
    await expect(menu.getByRole("menuitem").first()).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(menu).toBeHidden()
    await expect(account).toBeFocused()

    await account.tap()
    await menu.getByRole("menuitem", { name: "设置" }).tap()
    await expect(page).toHaveURL(/\/settings\/general$/u)
    await page.getByRole("button", { name: "设置导航" }).tap()
    await expect(
      page.getByRole("link", { name: "常规", exact: true })
    ).toHaveCSS("height", "40px")
  })
})

test("200 percent zoom keeps settings controls available without page overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.goto("/settings/general")
  await page.evaluate(() => {
    document.documentElement.style.zoom = "2"
  })
  await expect(page.getByRole("combobox", { name: "语言" })).toBeVisible()
  await expect(page.getByRole("button", { name: "保存" })).toHaveCount(0)
  await expect(page.getByRole("textbox", { name: "搜索设置" })).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await page.goto("/settings/appearance")
  const uiFontSize = page.getByRole("spinbutton", { name: "UI 字号" })
  await uiFontSize.fill("18")
  await page.evaluate(() => {
    document.documentElement.style.zoom = "2"
  })
  await expect(uiFontSize).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test("language selection updates the interface and persists automatically", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/settings/general")

  const saveRequestPromise = page.waitForRequest(
    (request) =>
      request.method() === "PATCH" &&
      new URL(request.url()).pathname === "/api/v1/me"
  )
  await page.getByRole("combobox", { name: "语言" }).click()
  await page.getByRole("option", { name: "English" }).click()
  const saveRequest = await saveRequestPromise

  await expect(page.locator("html")).toHaveAttribute("lang", "en-US")
  await expect(
    page.getByRole("heading", { name: "General", exact: true })
  ).toBeVisible()
  await expect(
    page.getByRole("complementary", { name: "LinkSense settings navigation" })
  ).toBeVisible()
  expect(saveRequest.postDataJSON()).toEqual({ preferred_locale: "en-US" })
  await expect(page.getByText("Language preference saved.")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0)

  await page.reload()
  await expect(page.locator("html")).toHaveAttribute("lang", "en-US")
  await expect(
    page.getByRole("heading", { name: "General", exact: true })
  ).toBeVisible()

  await page.goto("/conversations/new")
  const sidebar = page.getByRole("complementary", {
    name: "LinkSense navigation",
  })
  const accountTrigger = sidebar.getByRole("button", {
    name: "Eli",
    exact: true,
  })
  await accountTrigger.click()
  const menu = page.getByRole("menu")
  const [sidebarBox, triggerBox, menuBox] = await Promise.all([
    sidebar.boundingBox(),
    accountTrigger.boundingBox(),
    menu.boundingBox(),
  ])
  expect(sidebarBox).not.toBeNull()
  expect(triggerBox).not.toBeNull()
  expect(menuBox).not.toBeNull()
  if (!sidebarBox || !triggerBox || !menuBox) return
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(
    sidebarBox.x + sidebarBox.width + 0.5
  )
  await expectNoHorizontalOverflow(page)

  await page.keyboard.press("Escape")
  await page.setViewportSize({ width: 320, height: 568 })
  await page.getByRole("button", { name: "Open navigation" }).click()
  await page.getByRole("button", { name: "Eli", exact: true }).click()
  const mobileMenu = page.getByRole("menu")
  await expect(mobileMenu).toBeVisible()
  await expect
    .poll(async () => (await mobileMenu.boundingBox())?.x ?? -1)
    .toBeGreaterThanOrEqual(12)
  await expect
    .poll(async () => {
      const box = await mobileMenu.boundingBox()
      return box ? box.x + box.width : Number.POSITIVE_INFINITY
    })
    .toBeLessThanOrEqual(308)
  await expectNoHorizontalOverflow(page)
})

test("appearance supports themes and a persistent UI font size without backend persistence", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.emulateMedia({ colorScheme: "dark" })
  const patchRequests: string[] = []
  page.on("request", (request) => {
    if (request.method() === "PATCH") patchRequests.push(request.url())
  })
  await page.goto("/settings/appearance")

  await expect(
    page.getByRole("heading", { name: "外观", exact: true })
  ).toBeVisible()
  const systemTheme = page.getByRole("radio", { name: "系统" })
  const lightTheme = page.getByRole("radio", { name: "浅色" })
  const darkTheme = page.getByRole("radio", { name: "深色" })
  const uiFontSize = page.getByRole("spinbutton", { name: "UI 字号" })
  const systemThemeLabel = page.locator('label[for="appearance-theme-system"]')
  const lightThemeLabel = page.locator('label[for="appearance-theme-light"]')
  await expect(systemTheme).toBeChecked()
  await expect(uiFontSize).toHaveValue("14")
  await expect(uiFontSize).toHaveAttribute("min", "12")
  await expect(uiFontSize).toHaveAttribute("max", "18")
  await expect(uiFontSize).toHaveAttribute("step", "1")
  await expect(page.locator("html")).toHaveClass(/dark/u)
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark")
  const systemThemePreview = systemThemeLabel.locator(
    ".appearance-theme-preview"
  )
  const selectedPreviewBorderColor = await systemTheme.evaluate(
    (radio) => getComputedStyle(radio).backgroundColor
  )
  await expect(systemThemeLabel).toHaveCSS(
    "border-left-color",
    selectedPreviewBorderColor
  )
  await expect(lightThemeLabel).not.toHaveCSS(
    "border-left-color",
    selectedPreviewBorderColor
  )
  await expect(systemThemePreview).toHaveCSS("box-shadow", "none")

  await uiFontSize.fill("12")
  await expect(page.locator("html")).toHaveAttribute("data-ui-font-size", "12")
  await expect(page.locator("html")).toHaveCSS("--app-ui-font-size", "12px")
  expect(
    await page.evaluate(() => localStorage.getItem("linksense.uiFontSize"))
  ).toBe("12")
  await expect(page.getByRole("link", { name: /外观/u })).toHaveCSS(
    "font-size",
    "12px"
  )

  await page.reload()
  await expect(uiFontSize).toHaveValue("12")
  await uiFontSize.fill("19")
  await uiFontSize.blur()
  await expect(uiFontSize).toHaveValue("18")
  await expect(page.locator("html")).toHaveAttribute("data-ui-font-size", "18")
  await expectNoHorizontalOverflow(page)

  await lightThemeLabel.click()
  await expect(lightTheme).toBeChecked()
  await expect(page.locator("html")).not.toHaveClass(/dark/u)
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")
  expect(
    await page.evaluate(() => localStorage.getItem("linksense.theme"))
  ).toBe("light")

  await page.emulateMedia({ colorScheme: "dark" })
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")

  await lightTheme.focus()
  await page.keyboard.press("ArrowRight")
  await expect(darkTheme).toBeChecked()
  await expect(page.locator("html")).toHaveClass(/dark/u)
  await page.emulateMedia({ colorScheme: "light" })
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark")

  await page.reload()
  await expect(page.getByRole("radio", { name: "深色" })).toBeChecked()
  await expect(page.locator("html")).toHaveClass(/dark/u)

  await systemThemeLabel.click()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")
  await page.emulateMedia({ colorScheme: "dark" })
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark")
  expect(
    await page.evaluate(() => localStorage.getItem("linksense.theme"))
  ).toBe("system")
  expect(patchRequests).toEqual([])
  await expect(page.getByRole("button", { name: "保存" })).toHaveCount(0)
  await expect(
    page.getByText(/强调色|自定义字体|透明|对比度|动态效果/u)
  ).toHaveCount(0)
  await expectNoHorizontalOverflow(page)

  const results = await createAxeBuilder(page).analyze()
  expect(
    results.violations.filter(
      (violation) =>
        violation.impact === "critical" || violation.impact === "serious"
    )
  ).toEqual([])

  await page.goto("/settings/general")
  const languageSave = page.waitForRequest(
    (request) =>
      request.method() === "PATCH" &&
      new URL(request.url()).pathname === "/api/v1/me"
  )
  await page.getByRole("combobox", { name: "语言" }).click()
  await page.getByRole("option", { name: "English" }).click()
  await languageSave
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto("/settings/appearance")
  await expect(
    page.getByRole("heading", { name: "Appearance", exact: true })
  ).toBeVisible()
  await expect(
    page.getByRole("spinbutton", { name: "UI font size" })
  ).toHaveValue("18")
  await expectNoHorizontalOverflow(page)

  await page.goto("/conversations/20000000-0000-4000-8000-000000000001")
  await expect(page.locator(".message-row").first()).toHaveCSS(
    "font-size",
    "18px"
  )
  await expect(page.locator("#app-sidebar .sidebar-link").first()).toHaveCSS(
    "font-size",
    "18px"
  )
  const composerPlaceholderStyle = await page
    .getByRole("textbox", { name: "Task composer" })
    .evaluate((element) => {
      const inputStyle = getComputedStyle(element)
      const placeholderStyle = getComputedStyle(element, "::placeholder")
      return {
        color: placeholderStyle.color,
        fontSize: placeholderStyle.fontSize,
        fontWeight: placeholderStyle.fontWeight,
        inputFontWeight: inputStyle.fontWeight,
      }
    })
  expect(composerPlaceholderStyle).toMatchObject({
    fontSize: "17px",
    fontWeight: "400",
    inputFontWeight: "400",
  })
  const placeholderTokenColor = await page
    .locator(".composer-shell")
    .evaluate((element) => {
      const probe = document.createElement("span")
      probe.style.color = "var(--placeholder-foreground)"
      element.append(probe)
      const color = getComputedStyle(probe).color
      probe.remove()
      return color
    })
  expect(composerPlaceholderStyle.color).toBe(placeholderTokenColor)
})

test("workspace labels and icons scale together without shrinking their rows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  for (const fontSize of ["12", "14", "18"]) {
    await page.goto("/settings/appearance")
    await page.getByRole("spinbutton", { name: "UI 字号" }).fill(fontSize)
    await page.goto("/conversations/new")
    const sidebar = page.getByRole("complementary", { name: "LinkSense 导航" })
    for (const name of ["自动化", "应用与工具", "资料库"]) {
      const link = sidebar.getByRole("link", { name, exact: true })
      await expect(link.getByText(name, { exact: true })).toHaveCSS(
        "font-size",
        `${fontSize}px`
      )
      await expect(link).toHaveCSS("height", "32px")
      const icon = link.locator("[data-design-icon]")
      await expect(icon).toHaveCSS("width", `${fontSize}px`)
      await expect(icon).toHaveCSS("height", `${fontSize}px`)
    }
  }
})

test("design icons follow the UI font size across the sidebar and conversation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  for (const [fontSize, iconSize] of [
    ["12", "14px"],
    ["14", "16px"],
    ["18", "20px"],
  ]) {
    await page.goto("/settings/appearance")
    await page.getByRole("spinbutton", { name: "UI 字号" }).fill(fontSize)
    await page.goto("/conversations/new")
    const sidebar = page.getByRole("complementary", { name: "LinkSense 导航" })
    const sidebarToggle = sidebar.locator('[data-design-icon="sidebar"]')
    await expect(sidebarToggle).toHaveCSS("width", "16px")
    await expect(sidebarToggle).toHaveCSS("height", "16px")
    for (const name of ["help", "notification", "search"]) {
      const icon = sidebar.locator(`[data-design-icon="${name}"]`)
      await expect(icon).toHaveCSS("width", "16px")
      await expect(icon).toHaveCSS("height", "16px")
    }
    const composer = page.locator(".composer-shell")
    const addIcon = composer.locator('[data-design-icon="composer-add"]')
    await expect(addIcon).toHaveCSS("width", "14px")
    await expect(addIcon).toHaveCSS("height", "14px")
    for (const name of ["workspace", "chevron-down", "microphone"]) {
      const icon = composer.locator(`[data-design-icon="${name}"]`).first()
      await expect(icon).toHaveCSS("width", iconSize)
      await expect(icon).toHaveCSS("height", iconSize)
    }
    const sendIcon = composer.locator('[data-design-icon="send"]')
    await expect(sendIcon).toHaveCSS("width", "18px")
    await expect(sendIcon).toHaveCSS("height", "18px")
    await composer.getByRole("button", { name: "添加内容" }).click()
    const knowledgeIcon = page.locator('[data-design-icon="knowledge"]')
    await expect(knowledgeIcon).toBeVisible()
    await expect(knowledgeIcon).toHaveCSS("width", "16px")
    await expect(knowledgeIcon).toHaveCSS("height", "16px")
    await page.keyboard.press("Escape")
    await page.goto("/conversations/20000000-0000-4000-8000-000000000001")
    for (const name of ["share", "overview"]) {
      const icon = page.locator(
        `.conversation-top-bar [data-design-icon="${name}"]`
      )
      const headerIconSize = "16px"
      await expect(icon).toHaveCSS("width", headerIconSize)
      await expect(icon).toHaveCSS("height", headerIconSize)
    }
  }
})

test("security password fields use independent visibility controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/settings/security")

  await expect(
    page.getByRole("heading", { name: "账号安全", exact: true })
  ).toBeVisible()
  const currentPassword = page.getByLabel(/^当前密码\s*\*?$/u)
  const newPassword = page.getByLabel(/^新密码\s*\*?$/u)
  const confirmation = page.getByLabel(/^确认新密码\s*\*?$/u)
  await currentPassword.fill("CurrentPass1!")
  await newPassword.fill("NextPass2!")
  await confirmation.fill("NextPass2!")

  await expect(currentPassword).toHaveAttribute("type", "password")
  await expect(newPassword).toHaveAttribute("type", "password")
  await expect(confirmation).toHaveAttribute("type", "password")
  await expect(page.getByRole("button", { name: "显示当前密码" })).toBeVisible()
  await expect(page.getByRole("button", { name: "显示新密码" })).toBeVisible()
  await expect(
    page.getByRole("button", { name: "显示确认新密码" })
  ).toBeVisible()

  await page.getByRole("button", { name: "显示当前密码" }).click()
  await expect(currentPassword).toHaveAttribute("type", "text")
  await expect(currentPassword).toHaveValue("CurrentPass1!")
  await expect(newPassword).toHaveAttribute("type", "password")
  await expect(confirmation).toHaveAttribute("type", "password")
  await expect(page.getByRole("button", { name: "隐藏当前密码" })).toBeVisible()
})

test("settings errors keep panel spacing and align the icon with the first text line", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/settings/profile")
  await page.getByRole("button", { name: "编辑名称" }).click()
  const dialog = page.getByRole("dialog", { name: "编辑名称" })
  await dialog.getByRole("textbox", { name: "名称" }).fill("One Updated")
  await dialog.getByRole("button", { name: "保存" }).click()

  const alert = dialog.getByRole("alert")
  await expect(alert).toContainText("无法连接服务，请检查网络后重试。")
  const panel = dialog.getByRole("textbox", { name: "名称" }).locator("..")
  const icon = alert.locator("svg").first()
  const description = alert.locator('[data-slot="alert-description"]')
  const [alertBox, panelBox, iconBox, descriptionBox] = await Promise.all([
    alert.boundingBox(),
    panel.boundingBox(),
    icon.boundingBox(),
    description.boundingBox(),
  ])

  expect(alertBox).not.toBeNull()
  expect(panelBox).not.toBeNull()
  expect(iconBox).not.toBeNull()
  expect(descriptionBox).not.toBeNull()
  if (!alertBox || !panelBox || !iconBox || !descriptionBox) return

  expect(panelBox.y - (alertBox.y + alertBox.height)).toBeGreaterThanOrEqual(
    15.5
  )
  const iconCenter = iconBox.y + iconBox.height / 2
  const firstLineCenter =
    descriptionBox.y + Math.min(descriptionBox.height, 20) / 2
  expect(Math.abs(iconCenter - firstLineCenter)).toBeLessThanOrEqual(1)
})

test("form controls and dropdown surfaces use partial radii", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/settings/general")
  const language = page.getByRole("combobox", { name: "语言" })

  await expect(language).toHaveCSS("border-radius", "6px")
  await expect(language).toHaveCSS("font-weight", "400")
  await expect(page.getByRole("button", { name: "保存" })).toHaveCount(0)
  await language.click()
  await expect(page.locator('[data-slot="select-content"]')).toHaveCSS(
    "border-radius",
    "8px"
  )
  await expect(page.getByRole("option").first()).toHaveCSS(
    "border-radius",
    "6px"
  )
  await expect(page.getByRole("option").first()).toHaveCSS("font-weight", "500")
})

test("navigation, menus, and tabs preserve the design typography hierarchy", async ({
  page,
}) => {
  const longTaskTitle =
    "请创建 artifacts/mcp-e2e-verification 中的完整任务并验证导入结果"
  const updatedAt = "2026-07-13T08:00:00.000Z"
  await page.route("**/api/v1/conversations?**", (route) =>
    ok(route, {
      items: [
        {
          id: "20000000-0000-4000-8000-000000000001",
          title: longTaskTitle,
          archive_status: "active",
          project_id: null,
          execution_status: "running",
          updated_at: updatedAt,
        },
      ],
      next_cursor: null,
    })
  )
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/conversations/new")
  const sidebar = page.getByRole("complementary", { name: "LinkSense 导航" })

  await expect(sidebar.getByRole("button", { name: "搜索" })).toHaveCSS(
    "width",
    "36px"
  )
  await expect(
    sidebar.getByRole("link", { name: "任务", exact: true })
  ).toHaveCount(0)
  await expect(
    sidebar.getByRole("link", { name: "应用与工具" })
  ).toHaveAttribute("href", "/capabilities")
  await expect(
    sidebar.getByRole("link", { name: "已归档", exact: true })
  ).toHaveCount(0)
  await expect(
    sidebar.getByRole("heading", { name: "最近", exact: true })
  ).toHaveCSS("font-weight", "400")
  const recentTask = sidebar
    .locator(".sidebar-conversation-item")
    .filter({ hasText: longTaskTitle })
  const recentTaskTitle = recentTask.getByText(longTaskTitle, { exact: true })
  const recentTaskLink = recentTask.locator("a").first()
  const taskStatus = recentTask.getByRole("status").first()
  const recentTaskActions = recentTask.locator(".sidebar-conversation-actions")

  await expect(recentTaskTitle).toHaveCSS("font-weight", "400")
  await expect(recentTaskTitle).toHaveCSS("overflow", "hidden")
  await expect(recentTaskTitle).toHaveCSS("white-space", "nowrap")
  await expect(recentTaskTitle).toHaveCSS("text-overflow", "clip")
  expect(
    await recentTaskTitle.evaluate((element) => {
      const style = getComputedStyle(element)
      return (
        style.getPropertyValue("mask-image") ||
        style.getPropertyValue("-webkit-mask-image")
      )
    })
  ).toContain("linear-gradient")
  expect(
    await recentTaskTitle.evaluate(
      (element) => element.scrollWidth > element.clientWidth
    )
  ).toBe(true)
  await expect(recentTaskLink).toHaveCSS("min-height", "32px")
  await expect(recentTask.locator("time")).toHaveCount(0)
  await expect(taskStatus).toBeVisible()
  await expect(taskStatus).toHaveCSS("opacity", "1")
  await expect(recentTaskActions).toHaveCSS("opacity", "0")
  await expect(recentTaskActions).toHaveCSS("gap", "normal")

  await recentTaskLink.hover()
  await expect(recentTaskActions).toHaveCSS("opacity", "1")
  await expect(recentTask.getByRole("button", { name: /归档任务/u })).toHaveCSS(
    "width",
    "28px"
  )
  await expect(
    recentTask.getByRole("button", { name: /删除任务/u })
  ).toHaveCount(0)

  await sidebar.getByRole("button", { name: "Eli", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "设置" })).toHaveCSS(
    "font-weight",
    "500"
  )
  await expect(page.getByRole("menuitem", { name: "设置" })).toHaveCSS(
    "font-size",
    "14px"
  )
  await page.getByRole("menuitem", { name: "设置" }).click()

  const settingsSidebar = page.getByRole("complementary", { name: "设置导航" })
  const personalHeading = settingsSidebar.getByRole("heading", {
    name: "个人",
  })
  await expect(personalHeading).toHaveCSS("font-weight", "400")
  await expect(personalHeading).toHaveCSS("font-size", "12px")
  await expect(
    settingsSidebar.getByRole("link", { name: "返回 LinkSense" })
  ).toHaveCSS("font-size", "14px")
  await expect(
    settingsSidebar.getByRole("textbox", { name: "搜索设置" })
  ).toHaveCSS("font-size", "14px")
  const generalLink = settingsSidebar.getByRole("link", {
    name: "常规",
    exact: true,
  })
  const settingsNavigationLabels = settingsSidebar.locator(
    ".settings-navigation-link > span"
  )
  await expect(settingsNavigationLabels).toHaveCount(
    await settingsSidebar.locator(".settings-navigation-link").count()
  )
  await expect(
    settingsSidebar.locator(".settings-navigation-link > span > span")
  ).toHaveCount(0)
  await expect(generalLink.locator("span")).toHaveCount(1)
  await expect(generalLink.locator("span")).toHaveCSS("font-weight", "400")
  await expect(generalLink).toHaveCSS("font-size", "14px")
  await expect(generalLink).toHaveCSS("min-height", "32px")
  await expect(generalLink).toHaveCSS("height", "32px")
  for (const description of [
    "界面语言",
    "姓名和头像",
    "管理用户账号、角色和状态",
  ]) {
    await expect(
      settingsSidebar.getByText(description, { exact: true })
    ).toHaveCount(0)
  }
  await expect(
    settingsSidebar.getByRole("link", { name: "插件", exact: true })
  ).toHaveCount(0)
  await expect(
    settingsSidebar.getByRole("link", { name: "已归档任务" })
  ).toHaveAttribute("href", "/archived")
  await expect(
    settingsSidebar.getByRole("link", { name: "插件中心" })
  ).toHaveAttribute("href", "/admin/capabilities")

  await page.goto("/capabilities")
  await expect(
    page.getByRole("complementary", { name: "LinkSense 导航" })
  ).toBeVisible()
  await expect(
    page.getByRole("complementary", { name: "设置导航" })
  ).toHaveCount(0)
  await expect(
    page.getByRole("heading", { name: "应用", exact: true })
  ).toBeVisible()
  await page.getByRole("tab", { name: "插件", exact: true }).click()
  await expect(page.getByRole("tab", { name: "插件" })).toHaveAttribute(
    "aria-selected",
    "true"
  )
  await expect(
    page.getByText("还没有已安装的插件", { exact: true })
  ).toBeVisible()
  await expect(
    page.getByText("没有符合条件的个人插件", { exact: true })
  ).toBeVisible()
  await page.getByRole("tab", { name: "技能" }).click()
  await expect(
    page.getByText("还没有已安装的技能", { exact: true })
  ).toBeVisible()
  await expect(
    page.getByText("没有符合条件的个人技能", { exact: true })
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await page.goto("/admin/capabilities")
  await expect(
    page.getByRole("complementary", { name: "设置导航" })
  ).toBeVisible()
  await expect(
    page.getByRole("heading", { name: "插件中心", exact: true })
  ).toBeVisible()
  await expect(page.getByRole("tab", { name: "插件" })).toHaveCount(0)
  await expect(page.getByRole("tab", { name: "技能" })).toHaveCount(0)

  await page.goto("/archived")
  await expect(
    page.getByRole("complementary", { name: "设置导航" })
  ).toBeVisible()
  await expect(
    page.getByRole("complementary", { name: "LinkSense 导航" })
  ).toHaveCount(0)
  await expect(
    page.getByRole("heading", { name: "已归档任务", exact: true })
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await page.goto("/admin/audit")
  await expect(page.locator('[data-slot="tabs-trigger"]').first()).toHaveCSS(
    "font-weight",
    "500"
  )
})

test("task message rail stays compact at rest and expands into a message preview", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/conversations/20000000-0000-4000-8000-000000000001")

  const messageNavigation = page.getByRole("navigation", {
    name: "任务消息导航",
  })
  await page.getByRole("button", { name: "关闭会话侧栏" }).click()
  await expect(messageNavigation).toBeVisible()
  const markers = messageNavigation.locator("button > span")
  await expect(markers).toHaveCount(2)
  const lineItems = messageNavigation.locator(
    'li[data-testid^="conversation-line-"]'
  )
  await expect(lineItems).toHaveCount(2)
  await expect(page.getByRole("dialog")).toHaveCount(0)

  await expect
    .poll(() =>
      lineItems.first().evaluate((element) => {
        const nextElement = element.nextElementSibling
        if (!nextElement) return Number.POSITIVE_INFINITY
        return (
          nextElement.getBoundingClientRect().top -
          element.getBoundingClientRect().top
        )
      })
    )
    .toBeLessThanOrEqual(10.5)

  await expect
    .poll(() =>
      markers
        .first()
        .evaluate((element) => element.getBoundingClientRect().width)
    )
    .toBeLessThanOrEqual(6.5)

  await messageNavigation
    .getByRole("button", { name: "分析项目参与度" })
    .hover()
  const preview = page.getByRole("dialog", { name: "分析项目参与度" })
  await expect(preview).toContainText("分析项目参与度")
  await expect(preview).toContainText("已完成参与度分析，并整理了异常团队。")
  await expect
    .poll(() =>
      markers
        .first()
        .evaluate((element) => element.getBoundingClientRect().width)
    )
    .toBeGreaterThanOrEqual(25)
  await expect
    .poll(() =>
      markers
        .first()
        .evaluate((element) => element.getBoundingClientRect().width)
    )
    .toBeLessThanOrEqual(26.5)
  await expect
    .poll(() =>
      markers
        .nth(1)
        .evaluate((element) => element.getBoundingClientRect().width)
    )
    .toBeGreaterThan(6.5)

  await page.mouse.move(1400, 80)
  await expect(preview).toHaveCount(0)
  await expect
    .poll(() =>
      markers
        .first()
        .evaluate((element) => element.getBoundingClientRect().width)
    )
    .toBeLessThanOrEqual(6.5)

  const conversationScroll = page.locator(".conversation-scroll")
  const targetMessage = page.locator("#conversation-message-message-user-2")
  await targetMessage.evaluate((element) => {
    element.style.marginTop = "1200px"
  })
  await messageNavigation.getByRole("button", { name: "补充改进建议" }).click()
  await expect
    .poll(() => conversationScroll.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0)
  await expect(targetMessage).toBeInViewport()
})

for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
]) {
  test(`100 historical messages load on scroll and keep navigation working (${viewport.name})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport)
    const conversationId = "20000000-0000-4000-8000-000000000001"
    const turns = Array.from({ length: 50 }, (_, index) => ({
      id: `history-turn-${index + 1}`,
      sequence_no: index + 1,
      status: "completed",
      created_at: dayjs(NOW).add(index, "minute").toISOString(),
      started_at: dayjs(NOW).add(index, "minute").toISOString(),
      completed_at: dayjs(NOW)
        .add(index, "minute")
        .add(4, "second")
        .toISOString(),
    }))
    const messages = turns.flatMap((turn) => [
      {
        id: `history-user-${turn.sequence_no}`,
        turn_id: turn.id,
        sequence_no: turn.sequence_no * 2 - 1,
        role: "user",
        content_text: `第 ${turn.sequence_no} 轮：请分析项目进展`,
        created_at: turn.created_at,
      },
      {
        id: `history-assistant-${turn.sequence_no}`,
        turn_id: turn.id,
        sequence_no: turn.sequence_no * 2,
        role: "assistant",
        phase: "final_answer",
        content_text: `第 ${turn.sequence_no} 轮分析结果。\n\n项目已完成需求梳理、方案评审和开发验证，当前进度符合预期。\n\n- 已完成：核心流程和数据检查。\n- 进行中：异常处理与交互细节。\n- 下一步：结合反馈安排下一轮验证。${"\n\n补充说明：本轮记录用于检查长对话的阅读体验。".repeat(turn.sequence_no % 3)}`,
        created_at: turn.completed_at,
      },
    ])
    expect(messages).toHaveLength(100)
    const requests: { around: number | null; count: number }[] = []
    const deliveredIds = new Set<string>()
    const pageErrors: string[] = []
    page.on("pageerror", (error) => pageErrors.push(error.message))
    await page.route(
      (url) => url.pathname === `/api/v1/conversations/${conversationId}`,
      async (route) => {
        const value = new URL(route.request().url()).searchParams.get(
          "around_turn"
        )
        const around = value === null ? null : Number(value)
        const pageStart =
          around === null
            ? turns.length - 20
            : Math.floor((around - 1) / 20) * 20
        const pageTurns = turns.slice(pageStart, pageStart + 20)
        const pageTurnIds = new Set(pageTurns.map((turn) => turn.id))
        const pageMessages = messages.filter((message) =>
          pageTurnIds.has(message.turn_id)
        )
        requests.push({ around, count: pageMessages.length })
        pageMessages.forEach((message) => deliveredIds.add(message.id))
        await ok(route, {
          conversation: {
            id: conversationId,
            title: "100 条历史消息滚动测试",
            archive_status: "active",
            project_id: null,
            execution_status: "completed",
            updated_at: NOW,
          },
          messages: pageMessages,
          turns,
          history: {
            scope_id: turns[0].id,
            turn_ids: [...pageTurnIds],
            index: turns.map((turn) => ({
              turn_id: turn.id,
              sequence_no: turn.sequence_no,
              message_id: `history-user-${turn.sequence_no}`,
              created_at: turn.created_at,
              has_content: true,
            })),
          },
          pending_requests: [],
          files: [],
          events: [],
        })
      }
    )

    await page.goto(`/conversations/${conversationId}`)
    if (viewport.name === "desktop") {
      await page.getByRole("button", { name: "关闭会话侧栏" }).click()
    }
    const scroller = page.locator(".conversation-scroll")
    const mountedMessages = page.locator(
      '.message-row[id^="conversation-message-history-"]'
    )
    const latestMessage = page.locator(
      "#conversation-message-history-assistant-50"
    )
    const navigation = page.getByRole("navigation", { name: "任务消息导航" })
    const activeIds = () =>
      navigation
        .locator('[aria-current="true"]')
        .evaluateAll((elements) =>
          elements.map((element) =>
            element
              .closest("li")
              ?.getAttribute("data-testid")
              ?.replace("conversation-line-", "")
          )
        )
    const visibleIds = () =>
      scroller.evaluate((element) => {
        const viewport = element.getBoundingClientRect()
        const workspace = element.closest(".conversation-workspace")
        const bottom =
          workspace
            ?.querySelector(".conversation-bottom-stack")
            ?.getBoundingClientRect().top ?? viewport.bottom
        const top =
          workspace
            ?.querySelector(".conversation-top-bar")
            ?.getBoundingClientRect().bottom ?? viewport.top
        return [
          ...element.querySelectorAll<HTMLElement>(
            '[data-conversation-row][data-loaded="true"]'
          ),
        ]
          .filter((row) => {
            const bounds = row.getBoundingClientRect()
            return (
              bounds.height > 0 &&
              bounds.bottom > Math.max(viewport.top, top) &&
              bounds.top < Math.min(viewport.bottom, bottom)
            )
          })
          .flatMap((row) =>
            (row.dataset.messageIds ?? "").split(" ").filter(Boolean)
          )
      })
    const expectVisibleHighlights = async () => {
      if (viewport.name !== "desktop") return
      await expect
        .poll(
          async () =>
            JSON.stringify(await activeIds()) ===
            JSON.stringify(await visibleIds())
        )
        .toBe(true)
      await expect(navigation.getByRole("button")).toHaveCount(50)
    }
    await expect(latestMessage).toBeInViewport()
    expect(requests).toEqual([{ around: null, count: 40 }])
    expect(await mountedMessages.count()).toBeLessThan(30)
    await expect(
      page.locator("#conversation-message-history-user-1")
    ).toHaveCount(0)
    await expectVisibleHighlights()
    if (viewport.name === "desktop") {
      await expect
        .poll(async () => (await activeIds()).length)
        .toBeGreaterThanOrEqual(2)
      // Jump directly to an unloaded exchange: intermediate pages stay unloaded.
      await navigation
        .getByRole("button", { name: "第 1 组问答", exact: true })
        .click()
    } else {
      const previousTop = await scroller.evaluate(
        (element) => element.scrollTop
      )
      await scroller.hover()
      await page.mouse.wheel(0, -650)
      await expect
        .poll(() => scroller.evaluate((element) => element.scrollTop))
        .toBeLessThan(previousTop)
      await scroller.evaluate((element) => {
        element.scrollTop = 0
      })
    }
    await expect(
      page.locator("#conversation-message-history-user-1")
    ).toBeInViewport()
    await expect.poll(() => requests.length).toBe(2)
    expect(requests).toEqual([
      { around: null, count: 40 },
      { around: 1, count: 40 },
    ])
    expect(deliveredIds.size).toBe(80)
    await expectVisibleHighlights()
    const previousVisible = await visibleIds()
    await scroller.hover()
    await page.mouse.wheel(0, 650)
    await expect.poll(visibleIds).not.toEqual(previousVisible)
    await expectVisibleHighlights()

    // Scroll into the gap between the two loaded windows. It loads that page,
    // without silently skipping the missing exchanges.
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight / 2
    })
    await expect.poll(() => requests.length).toBe(3)
    expect(requests).toEqual([
      { around: null, count: 40 },
      { around: 1, count: 40 },
      { around: 21, count: 40 },
    ])
    await expect(scroller.locator('[data-loaded="false"]')).toHaveCount(0)
    expect(deliveredIds.size).toBe(100)
    expect(await mountedMessages.count()).toBeLessThan(30)
    await expectVisibleHighlights()
    if (viewport.name === "desktop") {
      await expect
        .poll(async () => (await activeIds()).length)
        .toBeGreaterThanOrEqual(2)
      const target = page.locator("#conversation-message-history-user-10")
      await expect(target).toHaveCount(0)
      const marker = navigation.getByRole("button", {
        name: "第 10 轮：请分析项目进展",
        exact: true,
      })
      await marker.hover()
      await expect(
        page.getByRole("dialog", { name: "第 10 轮：请分析项目进展" })
      ).toContainText("第 10 轮分析结果")
      await marker.click()
      await expect(target).toBeInViewport()
      await expect
        .poll(async () => {
          const box = await target.boundingBox()
          const header = await page
            .locator(".conversation-top-bar")
            .boundingBox()
          return (box?.y ?? 0) - ((header?.y ?? 0) + (header?.height ?? 0))
        })
        .toBeGreaterThanOrEqual(0)
      await expect(marker).toHaveAttribute("aria-current", "true")
      await expectVisibleHighlights()
    }
    await page.keyboard.press("Escape")
    await page.mouse.click(viewport.width / 2, 120)
    const screenshot = `../../output/playwright/history-global-nav-${viewport.name}.png`
    await page.screenshot({ path: screenshot, fullPage: true })
    await testInfo.attach(`100 messages - ${viewport.name}`, {
      path: screenshot,
      contentType: "image/png",
    })
    const highlightedMessageIds =
      viewport.name === "desktop" ? await activeIds() : []
    await page.getByRole("button", { name: "回到底部" }).click()
    await expect(latestMessage).toBeInViewport()
    await expectVisibleHighlights()
    expect(await mountedMessages.count()).toBeLessThan(30)
    await expectNoHorizontalOverflow(page)
    expect(requests).toHaveLength(3)
    expect(pageErrors).toEqual([])
    const reportPath = `../../output/playwright/history-global-nav-${viewport.name}.json`
    await writeFile(
      reportPath,
      JSON.stringify(
        {
          viewport,
          requests,
          uniqueMessages: deliveredIds.size,
          navigationItems: await navigation.getByRole("button").count(),
          highlightedMessageIds,
          mountedMessages: await mountedMessages.count(),
          pageErrors,
        },
        null,
        2
      )
    )
    await testInfo.attach("history-pagination", {
      path: reportPath,
      contentType: "application/json",
    })
  })
}

test("long task follows new content without interrupting historical reading", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/conversations/20000000-0000-4000-8000-000000000001")

  const conversationScroll = page.locator(".conversation-scroll")
  const conversationColumn = page.locator(".conversation-column")
  const scrollToBottom = page.getByRole("button", { name: "回到底部" })
  const composer = page.locator(".composer-shell")
  const distanceFromBottom = () =>
    conversationScroll.evaluate((element) =>
      Math.max(
        0,
        element.scrollHeight - element.clientHeight - element.scrollTop
      )
    )
  const setConversationHeight = async (height: number) => {
    await conversationColumn.evaluate((element, nextHeight) => {
      element.style.minHeight = `${nextHeight}px`
    }, height)
    await expect
      .poll(() =>
        conversationColumn.evaluate(
          (element) => element.getBoundingClientRect().height
        )
      )
      .toBeGreaterThanOrEqual(height)
  }
  const wheelUp = async () => {
    await expect(conversationScroll).toBeVisible()
    const box = await conversationScroll.boundingBox()
    expect(box).not.toBeNull()
    if (!box) return
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, -900)
  }
  const expectButtonAboveComposer = async () => {
    const [buttonBox, composerBox] = await Promise.all([
      scrollToBottom.boundingBox(),
      composer.boundingBox(),
    ])
    expect(buttonBox).not.toBeNull()
    expect(composerBox).not.toBeNull()
    if (!buttonBox || !composerBox) return
    expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(composerBox.y)
  }

  await expect.poll(distanceFromBottom).toBeLessThanOrEqual(2)
  await setConversationHeight(4_200)
  await expect.poll(distanceFromBottom).toBeLessThanOrEqual(2)

  await wheelUp()
  await expect.poll(distanceFromBottom).toBeGreaterThan(500)
  await expect(scrollToBottom).toBeVisible()
  await expect(scrollToBottom).toHaveClass(
    /conversation-scroll-to-bottom-button/u
  )
  await expect(scrollToBottom).toHaveCSS("width", "40px")
  await expect(scrollToBottom).toHaveCSS("height", "40px")
  await expectButtonAboveComposer()

  const historicalScrollTop = await conversationScroll.evaluate(
    (element) => element.scrollTop
  )
  await setConversationHeight(4_800)
  expect(
    await conversationScroll.evaluate(
      (element, previousScrollTop) =>
        Math.abs(element.scrollTop - previousScrollTop),
      historicalScrollTop
    )
  ).toBeLessThanOrEqual(2)
  await expect(scrollToBottom).toBeVisible()

  await scrollToBottom.click()
  await expect.poll(distanceFromBottom).toBeLessThanOrEqual(2)
  await expect(scrollToBottom).toBeHidden()

  await setConversationHeight(5_400)
  await expect.poll(distanceFromBottom).toBeLessThanOrEqual(2)
  await expect(scrollToBottom).toBeHidden()

  await page.setViewportSize({ width: 320, height: 568 })
  await page.getByRole("button", { name: "关闭会话侧栏" }).click()
  await expect.poll(distanceFromBottom).toBeLessThanOrEqual(2)
  await wheelUp()
  await expect.poll(distanceFromBottom).toBeGreaterThan(500)
  await expect(scrollToBottom).toBeVisible()
  await expectButtonAboveComposer()
  await expectNoHorizontalOverflow(page)
})

test("composer aligns with the message container and uses a subtle border", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/conversations/20000000-0000-4000-8000-000000000001")

  const conversationColumn = page.locator(".conversation-column")
  const composer = page.locator(".composer-shell")
  const [conversationColumnBox, composerBox] = await Promise.all([
    conversationColumn.boundingBox(),
    composer.boundingBox(),
  ])

  expect(conversationColumnBox).not.toBeNull()
  expect(composerBox).not.toBeNull()
  expect(
    Math.abs(conversationColumnBox!.x - composerBox!.x)
  ).toBeLessThanOrEqual(1)
  expect(
    Math.abs(conversationColumnBox!.width - composerBox!.width)
  ).toBeLessThanOrEqual(1)
  await expect(composer).toHaveCSS("border-top-width", "1px")
  await expect(composer).toHaveCSS("border-top-color", "rgb(229, 232, 240)")
})

test("user and assistant messages use consistent typography and radius", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/conversations/20000000-0000-4000-8000-000000000001")

  await expect(page.locator(".conversation-top-bar h1")).toHaveCSS(
    "font-weight",
    "500"
  )
  const userMessage = page.getByRole("article", { name: "用户消息" }).first()
  const userMessageContent = userMessage.locator(".message-content")
  await expect(userMessageContent).toHaveCSS("font-weight", "400")
  await expect(userMessageContent).toHaveCSS("border-radius", "12px")
  const userMessageBox = await userMessageContent.boundingBox()
  expect(userMessageBox).not.toBeNull()
  expect(userMessageBox!.height).toBeLessThanOrEqual(52)
  const copyAction = userMessage.getByRole("button", { name: "复制消息" })
  const copyIcon = copyAction.locator("svg")
  await expect(copyAction).toHaveCSS("width", "28px")
  await expect(copyAction).toHaveCSS("height", "28px")
  await expect(copyIcon).toHaveCSS("width", "12px")
  await expect(copyIcon).toHaveCSS("height", "12px")
  await expect(copyIcon).toHaveAttribute("stroke-width", "1.5")
  await expect(
    page
      .getByRole("article", { name: "助手回复" })
      .first()
      .locator(".assistant-markdown")
  ).toHaveCSS("font-weight", "400")

  const titleActionsButton = page
    .locator(".conversation-title-actions")
    .getByRole("button", { name: "操作" })
  const titleActionsIcon = titleActionsButton.locator("svg")
  await expect(titleActionsIcon).toHaveCSS("color", "rgb(98, 110, 134)")
  await expect(titleActionsIcon).toHaveCSS("opacity", "0.7")
  await titleActionsButton.click()
  const archiveIcon = page
    .getByRole("menuitem", { name: "归档任务" })
    .locator("svg")
  const deleteIcon = page
    .getByRole("menuitem", { name: "删除任务" })
    .locator("svg")
  await expect(archiveIcon).toHaveCSS("width", "14px")
  await expect(archiveIcon).toHaveCSS("color", "rgb(98, 110, 134)")
  await expect(archiveIcon).toHaveCSS("opacity", "0.7")
  await expect(deleteIcon).toHaveCSS("width", "14px")
  await expect(deleteIcon).toHaveCSS("opacity", "0.7")
})

test("V2 keeps the follow-up draft when toggling the session rail without offering regeneration", async ({
  page,
}) => {
  const conversationId = "30000000-0000-4000-8000-000000000004"
  await mockCompletedConversation(page, conversationId, { ai_harness: "codex" })
  await mockModelPreference(
    page,
    `conversations/${conversationId}`,
    "GPT-5.6 Terra"
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/conversations/${conversationId}`)
  await page.getByRole("button", { name: "关闭会话侧栏" }).click()

  const userMessage = page.getByRole("article", { name: "用户消息" })
  await userMessage.hover()
  await expect(userMessage.getByRole("button", { name: "编辑消息" })).toHaveCount(0)
  const copy = userMessage.getByRole("button", { name: "复制消息" })
  await copy.focus()
  await expect(copy).toBeFocused()

  const input = page.getByRole("textbox", { name: "任务输入框" })
  const followup = "请把背景改成蓝色"
  await input.fill(followup)
  await page.getByRole("button", { name: "打开会话侧栏" }).click()
  await expect(input).toHaveValue(followup)
  await page.getByRole("button", { name: "关闭会话侧栏" }).click()
  await expect(input).toHaveValue(followup)
  await expect(
    page.getByRole("button", { name: "发送", exact: true })
  ).toBeEnabled()
  await expect(userMessage).toContainText("帮我生成一张小狗和可乐的图片")
})

test("session rail leaves room for messages and keeps the scrollbar at the workspace edge", async ({
  page,
}) => {
  const conversationId = "30000000-0000-4000-8000-000000000005"
  await mockCompletedConversation(page, conversationId, { responseDelayMs: 750 })
  await page.addInitScript(() => {
    window.localStorage.setItem("linksense.taskOverviewOpen", "false")
  })
  await page.setViewportSize({ width: 1696, height: 900 })
  await page.goto(`/conversations/${conversationId}`)

  const workspace = page.locator(".conversation-workspace")
  const conversation = page.locator(".conversation-column")
  const composer = page.locator(".composer-shell")
  const topBar = page.locator(".conversation-top-bar")
  const overview = page.getByRole("region", { name: "会话侧栏" })
  const openOverviewButton = topBar.getByRole("button", {
    name: "打开会话侧栏",
  })
  const closeOverviewButton = topBar.getByRole("button", {
    name: "关闭会话侧栏",
  })
  await expect(workspace).toHaveCSS("width", "1424px")
  await expect(openOverviewButton).toBeVisible()
  await expect(composer).toBeVisible()

  const measureHorizontalLayout = async () => {
    const [conversationBox, composerBox] = await Promise.all([
      conversation.boundingBox(),
      composer.boundingBox(),
    ])
    expect(conversationBox).not.toBeNull()
    expect(composerBox).not.toBeNull()
    return {
      conversation: { x: conversationBox!.x, width: conversationBox!.width },
      composer: { x: composerBox!.x, width: composerBox!.width },
    }
  }
  const closedLayout = await measureHorizontalLayout()

  const expectRoomForOverview = async () => {
    await expect(overview).toHaveCSS("width", "304px")
    await expect
      .poll(() =>
        overview.evaluate((rail) => {
          const workspace = rail.closest(".conversation-workspace")
          const scroller = workspace?.querySelector(".conversation-scroll")
          const chat = workspace?.querySelectorAll(
            ".conversation-column, .composer-shell"
          )
          if (!workspace || !scroller || chat?.length !== 2) return false
          const scrollRight = scroller.getBoundingClientRect().right
          const workspaceRight = workspace.getBoundingClientRect().right
          const railLeft = rail.getBoundingClientRect().left
          return (
            Math.abs(scrollRight - workspaceRight) <= 1 &&
            [...chat].every(
              (element) => element.getBoundingClientRect().right <= railLeft
            )
          )
        })
      )
      .toBe(true)
  }

  await openOverviewButton.click()
  await expectRoomForOverview()

  const firstUserMessage = page
    .getByRole("article", { name: "用户消息" })
    .first()
  const expectMessageActionsReachable = async () => {
    await firstUserMessage.hover()
    const copy = firstUserMessage.getByRole("button", { name: "复制消息" })
    await expect(copy).toBeInViewport({ ratio: 1 })
    await copy.click({ trial: true })
  }
  await expectMessageActionsReachable()

  await closeOverviewButton.click()
  await expect(overview).toHaveCount(0)
  expect(await measureHorizontalLayout()).toEqual(closedLayout)

  await page.setViewportSize({ width: 1663, height: 900 })
  const belowBreakpointLayout = await measureHorizontalLayout()
  await page.setViewportSize({ width: 1664, height: 900 })
  const atBreakpointLayout = await measureHorizontalLayout()

  for (const area of ["conversation", "composer"] as const) {
    expect(
      atBreakpointLayout[area].x - belowBreakpointLayout[area].x
    ).toBeCloseTo(0.5, 5)
    expect(atBreakpointLayout[area].width).toBeCloseTo(
      belowBreakpointLayout[area].width,
      5
    )
  }

  const cdp = await page.context().newCDPSession(page)
  for (const { viewportWidth, workspaceWidth, fontSize } of [
    { viewportWidth: 1492, workspaceWidth: "1220px", fontSize: 14 },
    { viewportWidth: 1440, workspaceWidth: "1168px", fontSize: 16 },
  ]) {
    await page.setViewportSize({ width: viewportWidth, height: 900 })
    await cdp.send("Page.setFontSizes", {
      fontSizes: { standard: fontSize },
    })
    await page.reload()
    await expect(workspace).toHaveCSS("width", workspaceWidth)
    await expect(openOverviewButton).toBeVisible()
    await expect(composer).toBeVisible()

    const compactClosedLayout = await measureHorizontalLayout()
    await openOverviewButton.click()
    await expectRoomForOverview()
    await expectMessageActionsReachable()
    await closeOverviewButton.click()
    await expect(overview).toHaveCount(0)
    expect(await measureHorizontalLayout()).toEqual(compactClosedLayout)
  }
})

test("session rail keeps context labels readable across window widths", async ({
  page,
}) => {
  const conversationId = "30000000-0000-4000-8000-000000000006"
  const model = "deepseek-v4.1-flash"
  await mockCompletedConversation(page, conversationId, {
    ai_harness: "claude",
    model_context_usage: {
      model,
      measurement_method: "provider",
      used_tokens: 22_141,
      model_context_window: null,
      updated_at: NOW,
      input_tokens: 22_000,
      cached_input_tokens: 0,
      output_tokens: 141,
      reasoning_output_tokens: 119,
    },
  })
  await page.route("**/api/v1/auth/refresh", (route) =>
    ok(route, createE2EAuthSession("en-US"))
  )
  await page.route("**/api/v1/me", (route) =>
    ok(route, { ...ADMIN, language: "en-US", preferred_locale: "en-US" })
  )
  await page.route(
    `**/api/v1/conversations/${conversationId}/model-preference`,
    (route) =>
      ok(route, {
        configured: true,
        models: [
          {
            id: model,
            display_name: "DeepSeek-V4.1-Flash",
            enabled: true,
            context_window: 1_000_000,
            supported_reasoning_efforts: ["medium"],
            default_reasoning_effort: "medium",
          },
        ],
        default_model: model,
        selected_model: model,
        selected_reasoning_effort: "medium",
      })
  )
  await page.route(
    `**/api/v1/conversations/${conversationId}/sources`,
    (route) => ok(route, { items: [] })
  )
  await page.addInitScript(() => {
    window.localStorage.setItem("linksense.taskOverviewOpen", "false")
  })
  await page.setViewportSize({ width: 1360, height: 900 })
  await page.goto(`/conversations/${conversationId}`)
  await page.getByRole("button", { name: "Open session rail" }).click()

  const rail = page.getByRole("region", { name: "Session rail" })
  const context = rail.getByRole("region", { name: "Context" })
  const labels = context.getByText(
    /^(Input|Cached input|Output|Reasoning|Free space)$/u
  )
  const usageSummary = context.getByText(/^(2% used|22\.1k \/ 1M)$/u)
  await expect(rail.getByText("No sources yet")).toBeVisible()
  await expect(labels).toHaveCount(5)
  await expect(usageSummary).toHaveCount(2)
  await expect(context.getByText("DeepSeek-V4.1-Flash")).toHaveCount(0)
  await expect(context.getByText("Provider reported")).toHaveCount(0)

  for (const width of [1360, 1440, 1800, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(rail).toHaveCSS("width", "304px")
    await expect(rail).toBeInViewport({ ratio: 1 })
    await expect
      .poll(() =>
        labels.evaluateAll((elements) =>
          elements.every((label) => label.scrollWidth <= label.clientWidth + 1)
        )
      )
      .toBe(true)
    await expect
      .poll(() =>
        usageSummary.evaluateAll((elements) =>
          elements.every(
            (value) =>
              value.clientHeight <=
              Number.parseFloat(getComputedStyle(value).lineHeight) + 1
          )
        )
      )
      .toBe(true)
  }

  await expect
    .poll(() =>
      rail.evaluate((element) => {
        const scroller = element
          .closest(".conversation-workspace")
          ?.querySelector(".conversation-scroll")
        return (
          scroller !== null &&
          scroller !== undefined &&
          scroller.getBoundingClientRect().top >= element.getBoundingClientRect().bottom
        )
      })
    )
    .toBe(true)
  await expect(
    page.getByRole("textbox", { name: "Task composer" })
  ).toBeVisible()

  const disclosure = context.getByRole("button", { name: "Context" })
  await disclosure.click()
  await expect(disclosure).toHaveAttribute("aria-expanded", "false")
  await expect(context.getByText("22.1k / 1M (2%)")).toBeVisible()
  await expect(labels).toHaveCount(0)
  await disclosure.click()
  await expect(labels).toHaveCount(5)
})

test("assistant artifact cards use a transparent surface with hover feedback", async ({
  page,
}) => {
  const conversationId = "30000000-0000-4000-8000-000000000003"
  const turnId = "turn-artifact-card"
  const filename = "500名学生模拟数据.xlsx"
  await page.route(
    `**/api/v1/conversations/${conversationId}/events*`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: ": keep-alive\n\n",
      })
  )
  await page.route(`**/api/v1/conversations/${conversationId}`, (route) =>
    ok(route, {
      conversation: {
        id: conversationId,
        title: "学生数据生成",
        archive_status: "active",
        project_id: null,
        execution_status: "completed",
        updated_at: NOW,
      },
      draft: null,
      messages: [
        {
          id: "message-artifact-request",
          role: "user",
          turn_id: turnId,
          content: "生成学生模拟数据",
          created_at: NOW,
        },
        {
          id: "message-artifact-answer",
          role: "assistant",
          turn_id: turnId,
          item_id: "agent-artifact-answer",
          phase: "final_answer",
          event_sequence_no: 2,
          content: "已生成并登记可下载的 Excel。",
          created_at: NOW,
        },
      ],
      turns: [
        {
          id: turnId,
          status: "completed",
          started_at: NOW,
          completed_at: NOW,
        },
      ],
      pending_requests: [],
      files: [
        {
          id: "artifact-card-file",
          filename,
          mime_type:
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          size_bytes: 90_522,
          kind: "artifact",
          turn_id: turnId,
          status: "available",
          created_at: NOW,
          downloadable: true,
        },
      ],
      events: [],
      activities: [],
    })
  )

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/conversations/${conversationId}`)

  const artifactCard = page
    .getByRole("article", { name: "助手回复" })
    .getByRole("button", { name: `下载 ${filename}` })
  await expect(artifactCard).toBeVisible()
  await page.mouse.move(0, 0)
  await expect(artifactCard).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  await expect(artifactCard).toHaveCSS("border-top-width", "1px")
  await expect(artifactCard).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)")

  await artifactCard.hover()
  // The shared ghost button transitions to the theme hover color. Checking
  // transparency immediately after hover could pass before that transition.
  await expect(artifactCard).toHaveCSS("background-color", "rgb(242, 246, 253)")
  await page.mouse.move(0, 0)
  await expect(artifactCard).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
})

test("read-only code artifacts open in the preview pane without annotation controls", async ({
  page,
}) => {
  const conversationId = "30000000-0000-4000-8000-000000000020"
  const turnId = "turn-code-preview"
  const fileId = "artifact-code-file"
  const filename = "server.ts"
  const content = "export const previewReady = true\n"

  await page.route(
    `**/api/v1/conversations/${conversationId}/events*`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: ": keep-alive\n\n",
      })
  )
  await page.route(
    `**/api/v1/conversations/${conversationId}/files/${fileId}/content`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/plain",
        body: content,
      })
  )
  await page.route(`**/api/v1/conversations/${conversationId}`, (route) =>
    ok(route, {
      conversation: {
        id: conversationId,
        title: "代码文件预览",
        archive_status: "active",
        project_id: null,
        execution_status: "completed",
        updated_at: NOW,
      },
      draft: null,
      messages: [
        {
          id: "message-code-request",
          role: "user",
          turn_id: turnId,
          content: "生成 TypeScript 示例",
          created_at: NOW,
        },
        {
          id: "message-code-answer",
          role: "assistant",
          turn_id: turnId,
          item_id: "agent-code-answer",
          phase: "final_answer",
          event_sequence_no: 2,
          content: "已生成可预览的代码文件。",
          created_at: NOW,
        },
      ],
      turns: [
        {
          id: turnId,
          status: "completed",
          started_at: NOW,
          completed_at: NOW,
        },
      ],
      pending_requests: [],
      files: [
        {
          id: fileId,
          filename,
          mime_type: "text/plain",
          size_bytes: content.length,
          kind: "artifact",
          turn_id: turnId,
          status: "available",
          created_at: NOW,
          downloadable: true,
        },
      ],
      events: [],
      activities: [],
    })
  )

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/conversations/${conversationId}`)
  await page.getByRole("button", { name: `预览文件 ${filename}` }).click()

  const preview = page.getByLabel(`预览文档 ${filename}`)
  await expect(preview.getByTestId("code-file-preview")).toBeVisible()
  await expect(preview.locator(".cm-content")).toContainText(
    "export const previewReady = true"
  )
  await expect(preview.getByRole("button", { name: "自动换行" })).toBeVisible()
  await expect(preview.getByText("问 LinkSense")).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

for (const width of [1440, 390]) {
  test(`PDF artifacts render text and scanned pages and contain malformed documents at ${width}px`, async ({
    page,
  }) => {
    const pdf = new jsPDF({ unit: "pt", format: [200, 200] })
    pdf.text("First page", 24, 40)
    pdf.addPage()
    pdf.text("Second page", 24, 40)
    const validPdf = Buffer.from(pdf.output("arraybuffer"))
    const malformedPdf = Buffer.from("%PDF-1.7\ninvalid document")
    const files = [
      { id: "artifact-pdf-valid", filename: "report.pdf", bytes: validPdf },
      {
        id: "artifact-pdf-scanned",
        filename: "scan.pdf",
        bytes: createScannedPdfFixture(),
      },
      {
        id: "artifact-pdf-invalid",
        filename: "malformed.pdf",
        bytes: malformedPdf,
      },
    ]

    for (const file of files) {
      await page.route(
        `**/api/v1/conversations/*/files/${file.id}/content`,
        (route) =>
          route.fulfill({ contentType: "application/pdf", body: file.bytes })
      )
    }
    await page.setViewportSize({ width, height: 900 })
    await openRichOutputConversation(
      page,
      "已生成报告。",
      files.map(({ id, filename, bytes }) => ({
        id,
        name: filename,
        filename,
        mime_type: "application/pdf",
        size_bytes: bytes.byteLength,
        kind: "artifact",
        turn_id: "rich-turn",
        status: "available",
        created_at: NOW,
        download_available: true,
      }))
    )
    await page.getByRole("button", { name: "关闭会话侧栏" }).click()

    await page.getByRole("button", { name: "预览文件 report.pdf" }).click()
    const preview = page.getByLabel("预览文档 report.pdf")
    const canvases = preview.getByTestId("pdf-file-preview").locator("canvas")
    await expect(canvases).toHaveCount(2)
    const workerPrefix = new URL("/assets/pdf.worker", page.url()).href
    await expect
      .poll(() =>
        page.workers().some((worker) => worker.url().startsWith(workerPrefix))
      )
      .toBe(true)
    for (const canvas of await canvases.all())
      await expect(canvas).toBeVisible()
    await expect(preview.locator(".react-pdf__Page__annotations")).toHaveCount(
      0
    )
    await expect(preview.locator(".react-pdf__Page__textContent")).toHaveCount(
      0
    )
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      preview.getByRole("button", { name: "下载文档 report.pdf" }).click(),
    ])
    expect(download.suggestedFilename()).toBe("report.pdf")
    expect(await readFile(await download.path())).toEqual(validPdf)
    await preview.getByRole("button", { name: "关闭文档预览" }).click()

    await page.getByRole("button", { name: "预览文件 scan.pdf" }).click()
    const scan = page.getByLabel("预览文档 scan.pdf")
    const scanCanvas = scan.getByTestId("pdf-file-preview").locator("canvas")
    await expect(scanCanvas).toBeVisible()
    // A dropped scan still produces a white canvas and a successful page load.
    await expect
      .poll(() =>
        scanCanvas.evaluate((canvas) => {
          if (!(canvas instanceof HTMLCanvasElement)) return false
          const context = canvas.getContext("2d")
          if (!context || !canvas.width || !canvas.height) return false
          const matches = (fraction: number, black: boolean) => {
            const { data } = context.getImageData(
              Math.floor(canvas.width * fraction),
              Math.floor(canvas.height * fraction),
              1,
              1
            )
            const [red, , , alpha] = data
            return alpha === 255 && red !== undefined && (black ? red < 32 : red > 223)
          }
          return matches(0.04, true) && matches(0.25, false) && matches(0.5, true)
        })
      )
      .toBe(true)
    await scan.getByRole("button", { name: "关闭文档预览" }).click()

    await page.getByRole("button", { name: "预览文件 malformed.pdf" }).click()
    const problem = page.getByLabel("预览文档 malformed.pdf").getByRole("alert")
    await expect(problem).toHaveText("无法渲染此 PDF。")
    await expect(page.getByRole("article", { name: "助手回复" })).toBeVisible()
    await expectNoHorizontalOverflow(page)
  })
}

test("audio artifacts use a short-lived source preview without annotation controls", async ({
  page,
}) => {
  const conversationId = "30000000-0000-4000-8000-000000000021"
  const turnId = "turn-audio-preview"
  const fileId = "artifact-audio-file"
  const filename = "briefing.wav"
  const previewUrl = "http://127.0.0.1:4173/artifact-audio.wav"
  const wav = Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x25, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
    0x66, 0x6d, 0x74, 0x20, 0x10, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
    0x40, 0x1f, 0x00, 0x00, 0x40, 0x1f, 0x00, 0x00, 0x01, 0x00, 0x08, 0x00,
    0x64, 0x61, 0x74, 0x61, 0x01, 0x00, 0x00, 0x00, 0x80,
  ])

  await page.route("**/artifact-audio.wav", (route) =>
    route.fulfill({
      status: 200,
      contentType: "audio/wav",
      body: wav,
    })
  )
  await page.route(
    `**/api/v1/conversations/${conversationId}/files/${fileId}/preview`,
    (route) =>
      ok(route, {
        url: previewUrl,
        expires_at: "2099-07-14T10:49:00.000Z",
        filename,
      })
  )
  await page.route(
    `**/api/v1/conversations/${conversationId}/events*`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: ": keep-alive\n\n",
      })
  )
  await page.route(`**/api/v1/conversations/${conversationId}`, (route) =>
    ok(route, {
      conversation: {
        id: conversationId,
        title: "音频文件预览",
        archive_status: "active",
        project_id: null,
        execution_status: "completed",
        updated_at: NOW,
      },
      draft: null,
      messages: [
        {
          id: "message-audio-request",
          role: "user",
          turn_id: turnId,
          content: "生成音频摘要",
          created_at: NOW,
        },
        {
          id: "message-audio-answer",
          role: "assistant",
          turn_id: turnId,
          item_id: "agent-audio-answer",
          phase: "final_answer",
          event_sequence_no: 2,
          content: "已生成可播放的音频文件。",
          created_at: NOW,
        },
      ],
      turns: [
        {
          id: turnId,
          status: "completed",
          started_at: NOW,
          completed_at: NOW,
        },
      ],
      pending_requests: [],
      files: [
        {
          id: fileId,
          filename,
          mime_type: "audio/wav",
          size_bytes: wav.byteLength,
          kind: "artifact",
          turn_id: turnId,
          status: "available",
          created_at: NOW,
          downloadable: true,
        },
      ],
      events: [],
      activities: [],
    })
  )

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/conversations/${conversationId}`)
  await page.getByRole("button", { name: `预览文件 ${filename}` }).click()

  const preview = page.getByLabel(`预览文档 ${filename}`)
  const audio = preview.getByTestId("audio-file-preview").locator("audio")
  await expect(audio).toBeVisible()
  await expect(audio).toHaveAttribute("preload", "metadata")
  await expect(audio.locator("source")).toHaveAttribute("src", previewUrl)
  await expect(preview.getByText("问 LinkSense")).toHaveCount(0)
})

test("ZIP artifacts open a safe, navigable directory preview", async ({
  page,
}) => {
  const conversationId = "30000000-0000-4000-8000-000000000019"
  const turnId = "turn-archive-preview"
  const fileId = "artifact-archive-file"
  const filename = "项目资料.zip"
  const zip = new JSZip()
  zip.file("README.md", "Archive preview")
  zip.file("docs/guide.txt", "Guide")
  const archive = await zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
  })

  await page.route(
    `**/api/v1/conversations/${conversationId}/events*`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: ": keep-alive\n\n",
      })
  )
  await page.route(
    `**/api/v1/conversations/${conversationId}/files/${fileId}/content`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/zip",
        body: Buffer.from(archive),
      })
  )
  await page.route(`**/api/v1/conversations/${conversationId}`, (route) =>
    ok(route, {
      conversation: {
        id: conversationId,
        title: "压缩包预览",
        archive_status: "active",
        project_id: null,
        execution_status: "completed",
        updated_at: NOW,
      },
      draft: null,
      messages: [
        {
          id: "message-archive-request",
          role: "user",
          turn_id: turnId,
          content: "生成压缩包",
          created_at: NOW,
        },
        {
          id: "message-archive-answer",
          role: "assistant",
          turn_id: turnId,
          item_id: "agent-archive-answer",
          phase: "final_answer",
          event_sequence_no: 2,
          content: "已生成可下载的压缩包。",
          created_at: NOW,
        },
      ],
      turns: [
        {
          id: turnId,
          status: "completed",
          started_at: NOW,
          completed_at: NOW,
        },
      ],
      pending_requests: [],
      files: [
        {
          id: fileId,
          filename,
          mime_type: "application/zip",
          size_bytes: archive.byteLength,
          kind: "artifact",
          turn_id: turnId,
          status: "available",
          created_at: NOW,
          downloadable: true,
        },
      ],
      events: [],
      activities: [],
    })
  )

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/conversations/${conversationId}`)
  await page.getByRole("button", { name: `预览压缩包 ${filename}` }).click()

  const preview = page.getByLabel(`预览文档 ${filename}`)
  await expect(preview.getByText("2 个文件 · 1 个文件夹")).toBeVisible()
  await expect(preview.locator(".archive-preview-list")).toContainText(
    "README.md"
  )
  await preview
    .locator(".archive-preview-list")
    .getByRole("button", { name: "docs" })
    .click()
  await expect(preview.locator(".archive-preview-list")).toContainText(
    "guide.txt"
  )
})

test("assistant image artifacts show a thumbnail and open the shared preview", async ({
  page,
}) => {
  const conversationId = "30000000-0000-4000-8000-000000000005"
  const turnId = "turn-image-artifact"
  const fileId = "40000000-0000-4000-8000-000000000005"
  const filename = "小狗和可乐.png"
  const previewUrl = "http://127.0.0.1:4173/artifact-preview.png"
  await page.route("**/artifact-preview.png", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64"
      ),
    })
  )
  await page.route(
    `**/api/v1/conversations/${conversationId}/files/${fileId}/preview`,
    (route) =>
      ok(route, {
        url: previewUrl,
        expires_at: "2099-07-14T10:49:00.000Z",
        filename,
      })
  )
  await page.route(
    `**/api/v1/conversations/${conversationId}/files/${fileId}/download`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "image/png",
        headers: {
          "content-disposition": `attachment; filename="${encodeURIComponent(filename)}"`,
        },
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64"
        ),
      })
  )
  await page.route(
    `**/api/v1/conversations/${conversationId}/events*`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: ": keep-alive\n\n",
      })
  )
  await page.route(`**/api/v1/conversations/${conversationId}`, (route) =>
    ok(route, {
      conversation: {
        id: conversationId,
        title: "图片产物预览",
        archive_status: "active",
        project_id: null,
        execution_status: "completed",
        updated_at: NOW,
      },
      draft: null,
      messages: [
        {
          id: "message-image-request",
          role: "user",
          turn_id: turnId,
          content: "生成一张图片",
          created_at: NOW,
        },
        {
          id: "message-image-answer",
          role: "assistant",
          turn_id: turnId,
          item_id: "agent-image-answer",
          phase: "final_answer",
          event_sequence_no: 2,
          content: "图片已生成。",
          created_at: NOW,
        },
      ],
      turns: [
        {
          id: turnId,
          status: "completed",
          started_at: NOW,
          completed_at: NOW,
        },
      ],
      pending_requests: [],
      files: [
        {
          id: fileId,
          filename,
          mime_type: "image/png",
          size_bytes: 235_520,
          kind: "artifact",
          turn_id: turnId,
          status: "available",
          created_at: NOW,
          downloadable: true,
        },
      ],
      events: [],
      activities: [],
    })
  )

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/conversations/${conversationId}`)

  const card = page.locator('[data-slot="generated-image"]')
  await expect(card).toBeVisible()
  const thumbnail = card.getByRole("button", { name: `预览图片 ${filename}` })
  await expect(thumbnail.locator("img")).toHaveAttribute("src", previewUrl)
  await expect(thumbnail.locator("img")).toHaveCSS("object-fit", "contain")
  const frame = card.locator('[data-slot="generated-image-frame"]')
  const frameBox = await frame.boundingBox()
  expect(frameBox).not.toBeNull()
  expect(frameBox!.height).toBeGreaterThan(100)
  expect(frameBox!.height).toBeLessThanOrEqual(512)
  const download = card.getByRole("button", { name: `下载 ${filename}` })
  await card.hover()
  await expect(download).toBeVisible()

  await thumbnail.click()
  const preview = page.getByRole("region", { name: `预览文档 ${filename}` })
  await expect(preview.getByRole("img", { name: filename })).toBeVisible()
  await expect(
    preview.getByRole("button", { name: `下载文档 ${filename}` })
  ).toBeVisible()
  await preview.getByRole("button", { name: "关闭文档预览" }).click()
  await expect(preview).toBeHidden()

  const downloadPromise = page.waitForEvent("download")
  await download.click()
  const downloadedArtifact = await downloadPromise
  expect(downloadedArtifact.suggestedFilename()).toBe(filename)

  await page.setViewportSize({ width: 320, height: 568 })
  await expect(card).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test("assistant inline images use authenticated previews and never request server-local paths", async ({
  page,
}) => {
  const conversationId = "30000000-0000-4000-8000-000000000015"
  const turnId = "turn-inline-image"
  const fileId = "40000000-0000-4000-8000-000000000015"
  const filename = "风格参考.png"
  const previewUrl = "http://127.0.0.1:4173/inline-image-preview.png"
  const serverLocalRequests: string[] = []
  let previewRequestCount = 0

  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/data/linksense/")) {
      serverLocalRequests.push(request.url())
    }
  })
  await page.route("**/inline-image-preview.png", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64"
      ),
    })
  )
  await page.route(
    `**/api/v1/conversations/${conversationId}/files/${fileId}/preview`,
    (route) => {
      previewRequestCount += 1
      return ok(route, {
        url: previewUrl,
        expires_at: "2099-07-14T10:49:00.000Z",
        filename,
      })
    }
  )
  await page.route(
    `**/api/v1/conversations/${conversationId}/events*`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: ": keep-alive\n\n",
      })
  )
  await page.route(`**/api/v1/conversations/${conversationId}`, (route) =>
    ok(route, {
      conversation: {
        id: conversationId,
        title: "消息内图片预览",
        archive_status: "active",
        project_id: null,
        execution_status: "completed",
        updated_at: NOW,
      },
      draft: null,
      messages: [
        {
          id: "message-inline-image-request",
          role: "user",
          turn_id: turnId,
          content: "展示生成的风格参考图",
          created_at: NOW,
        },
        {
          id: "message-inline-image-answer",
          role: "assistant",
          turn_id: turnId,
          item_id: "agent-inline-image-answer",
          phase: "final_answer",
          event_sequence_no: 2,
          content:
            `已生成：\n\n![风格参考](linksense-artifact:${fileId})\n\n` +
            "![旧路径](/data/linksense/codex-homes/private/theme.png)",
          created_at: NOW,
        },
      ],
      turns: [
        {
          id: turnId,
          status: "completed",
          started_at: NOW,
          completed_at: NOW,
        },
      ],
      pending_requests: [],
      files: [
        {
          id: fileId,
          filename,
          mime_type: "image/png",
          size_bytes: 128,
          kind: "artifact",
          turn_id: turnId,
          status: "available",
          created_at: NOW,
          downloadable: true,
        },
      ],
      events: [],
      activities: [],
    })
  )

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/conversations/${conversationId}`)

  await expect(page.getByRole("img", { name: "风格参考" })).toHaveAttribute(
    "src",
    previewUrl
  )
  await expect(
    page.getByRole("img", { name: "无法预览图片 旧路径" })
  ).toBeVisible()
  await expect(page.locator(".artifact-image-tile")).toHaveCount(0)
  expect(previewRequestCount).toBe(1)
  expect(serverLocalRequests).toEqual([])
})

test("expanded activity labels use compact medium typography", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/conversations/20000000-0000-4000-8000-000000000001")

  const summary = page.getByTestId("turn-summary-turn-1")
  await summary.getByRole("button", { name: "展开中间过程" }).click()
  const activityLabel = summary.getByText("工具调用已完成")
  await expect(activityLabel).toBeVisible()
  await expect(activityLabel).toHaveCSS("font-size", "14px")
  await expect(activityLabel).toHaveCSS("font-weight", "500")
  await expect(activityLabel).toHaveCSS("line-height", "20px")
  await expect(
    summary
      .locator(".activity-item-main")
      .filter({ hasText: "工具调用已完成" })
      .locator("svg")
  ).toHaveClass(/size-3\.5/)
})

test("expanded command detail wraps long commands safely", async ({ page }) => {
  const conversationId = "30000000-0000-4000-8000-000000000003"
  const command =
    "rsvg-convert -w 1400 -h 1000 temp/puppy_cola.svg -o artifacts/puppy_cola.png && file artifacts/puppy_cola.png && ls -lh artifacts/puppy_cola.png"
  const turnId = await mockNativeCommandConversation(
    page,
    conversationId,
    command
  )
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.goto(`/conversations/${conversationId}`)

  const summary = page.getByTestId(`turn-summary-${turnId}`)
  await summary.getByRole("button", { name: "展开中间过程" }).click()
  await summary
    .getByRole("button", {
      name: "展开“运行了一个命令”的详情",
    })
    .click()

  const detailRow = summary
    .locator(".native-activity-detail-lines > li")
    .filter({ hasText: command })
    .first()
  await expect(detailRow).toBeVisible()

  const alignment = await detailRow.evaluate((element) => {
    const text = element.querySelector<HTMLElement>(":scope > code")
    if (!text) throw new Error("Missing command detail content")

    const textRect = text.getBoundingClientRect()
    const lineHeight = Number.parseFloat(getComputedStyle(text).lineHeight)
    return {
      lineHeight,
      overflowWrap: getComputedStyle(text).overflowWrap,
      textHeight: textRect.height,
    }
  })

  expect(alignment.textHeight).toBeGreaterThan(alignment.lineHeight)
  expect(alignment.overflowWrap).toBe("anywhere")
})

test("commentary stays prominent until the final answer starts", async ({
  page,
}) => {
  const liveConversationId = "30000000-0000-4000-8000-000000000001"
  const finalConversationId = "30000000-0000-4000-8000-000000000002"
  await mockCommentaryConversation(page, liveConversationId, false)
  await mockCommentaryConversation(page, finalConversationId, true)

  await page.goto(`/conversations/${liveConversationId}`)
  const liveCommentary = page
    .locator(".process-commentary")
    .filter({ hasText: "正在检查演示文稿" })
    .locator(".assistant-markdown")
  await expect(liveCommentary).toHaveCSS("color", "rgb(37, 43, 73)")
  await expect(liveCommentary).toHaveCSS("font-weight", "500")

  await page.goto(`/conversations/${finalConversationId}`)
  const settledCommentary = page
    .locator(".process-commentary")
    .filter({ hasText: "正在检查演示文稿" })
    .locator(".assistant-markdown")
  await expect(settledCommentary).toHaveCSS("color", "rgb(98, 110, 134)")
  await expect(settledCommentary).toHaveCSS("font-weight", "500")

  const finalAnswer = page
    .getByRole("article", { name: "助手回复" })
    .locator(".assistant-markdown")
  await expect(finalAnswer).toHaveCSS("color", "rgb(37, 43, 73)")
  await expect(finalAnswer).toHaveCSS("font-weight", "400")
})

test("consecutive commentary paragraphs use a compact vertical rhythm", async ({
  page,
}) => {
  const conversationId = "30000000-0000-4000-8000-000000000006"
  await mockCommentaryConversation(page, conversationId, false)

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/conversations/${conversationId}`)

  const commentary = page.locator(".process-commentary")
  await expect(commentary).toHaveCount(2)
  const firstBox = await commentary.nth(0).boundingBox()
  const secondBox = await commentary.nth(1).boundingBox()
  expect(firstBox).not.toBeNull()
  expect(secondBox).not.toBeNull()
  if (firstBox && secondBox) {
    const gap = secondBox.y - (firstBox.y + firstBox.height)
    expect(gap).toBeGreaterThanOrEqual(7.5)
    expect(gap).toBeLessThanOrEqual(8.5)
  }
})

test("settings navigation has no item dividers while tables and menus keep necessary dividers", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/admin/roles")
  const table = page.locator('[data-slot="table"]').first()
  const headerCell = table.locator('[data-slot="table-head"]').first()
  const bodyCells = table.locator('[data-slot="table-cell"]')

  for (const [cell, height] of [
    [headerCell, "1px"],
    [bodyCells.first(), "0.5px"],
  ] as const) {
    const divider = await cell.evaluate((element) => {
      const style = window.getComputedStyle(element, "::after")
      return {
        backgroundColor: style.backgroundColor,
        height: style.height,
      }
    })
    expect(divider).toEqual({
      backgroundColor: "rgb(231, 234, 241)",
      height,
    })
  }
  expect(
    await bodyCells
      .last()
      .evaluate(
        (element) => window.getComputedStyle(element, "::after").display
      )
  ).toBe("none")

  const settingsSidebar = page.getByRole("complementary", { name: "设置导航" })
  const personalNavigation = settingsSidebar.getByRole("navigation", {
    name: "个人",
  })
  const administrationNavigation = settingsSidebar.getByRole("navigation", {
    name: "管理",
  })
  for (const navigation of [personalNavigation, administrationNavigation]) {
    await expect(navigation).toHaveCSS("row-gap", "0px")
    await expect(navigation).toHaveCSS("border-top-width", "0px")
    await expect(navigation).toHaveCSS("border-radius", "0px")
    await expect(navigation).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  }
  const activeLink = administrationNavigation.getByRole("link", {
    name: /角色与权限/,
  })
  await expect(activeLink).toHaveCSS("border-radius", "6px")
  await expect(activeLink).toHaveCSS(
    "background-color",
    "color(srgb 0.0313726 0.454902 1 / 0.06)"
  )
  expect(
    await settingsSidebar
      .locator(".settings-navigation-link")
      .evaluateAll((links) =>
        links.map((link) => window.getComputedStyle(link).backgroundImage)
      )
  ).toEqual(expect.arrayContaining(["none"]))
  expect(
    await settingsSidebar
      .locator(".settings-navigation-link")
      .evaluateAll((links) =>
        links.every(
          (link) => window.getComputedStyle(link).backgroundImage === "none"
        )
      )
  ).toBe(true)

  await page.goto("/conversations/new")
  await page.getByRole("button", { name: "Eli", exact: true }).click()
  const menuSeparator = page
    .locator('[data-slot="dropdown-menu-separator"]')
    .first()
  await expect(menuSeparator).toHaveCSS("height", "0.5px")
  await expect(menuSeparator).toHaveCSS(
    "background-color",
    "rgb(231, 234, 241)"
  )
})

test("settings exposes the administrator-only management section", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/conversations/new")
  await page.getByRole("button", { name: "Eli", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "管理中心" })).toHaveCount(0)
  await page.getByRole("menuitem", { name: "设置" }).click()

  await expect(page).toHaveURL(/\/settings\/general$/u)
  await expect(
    page.getByRole("complementary", { name: "设置导航" })
  ).toBeVisible()
  await expect(page.getByRole("link", { name: /用户与用户组/ })).toBeVisible()
  await expect(
    page.getByRole("complementary", { name: "LinkSense 导航" })
  ).toHaveCount(0)
})

test("personal credential management remains inside the settings shell", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/settings/credentials")

  const settingsSidebar = page.getByRole("complementary", { name: "设置导航" })
  const credentialLink = settingsSidebar.getByRole("link", {
    name: "插件凭据",
    exact: true,
  })
  await expect(settingsSidebar).toBeVisible()
  await expect(credentialLink).toHaveAttribute("aria-current", "page")
  await expect(
    page.getByRole("complementary", { name: "LinkSense 导航" })
  ).toHaveCount(0)
  await expect(page).toHaveURL(/\/settings\/credentials$/u)
  await expect(
    page.getByRole("heading", { name: "插件凭据", exact: true })
  ).toBeVisible()
  await expect(settingsSidebar).toBeVisible()
  await expect(credentialLink).toHaveAttribute("aria-current", "page")
  await expect(
    page.getByRole("complementary", { name: "LinkSense 导航" })
  ).toHaveCount(0)

  await page.goto("/credentials")
  await expect(page).toHaveURL(/\/settings\/credentials$/u)
  await expect(
    page.getByRole("complementary", { name: "设置导航" })
  ).toBeVisible()
  await expect(
    page.getByRole("complementary", { name: "LinkSense 导航" })
  ).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

test("credential editor uses a wider aligned desktop grid", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/settings/credentials")
  await page
    .locator(".management-actions")
    .getByRole("button", { name: "新增凭据" })
    .click()

  const dialog = page.getByRole("dialog", { name: "新增凭据" })
  await dialog.getByRole("button", { name: "添加配置项" }).click()
  const metrics = await dialog.evaluate((element) => {
    const dialogRect = element.getBoundingClientRect()
    const rows = Array.from(
      element.querySelectorAll<HTMLElement>(
        '[data-slot="credential-secret-row"]'
      )
    )
    return {
      dialogWidth: dialogRect.width,
      rows: rows.map((row) => {
        const rowRect = row.getBoundingClientRect()
        const inputs = row.querySelectorAll<HTMLInputElement>("input")
        const removeButton = row.querySelector<HTMLButtonElement>("button")
        const key = inputs[0]?.getBoundingClientRect()
        const secret = inputs[1]?.getBoundingClientRect()
        const remove = removeButton?.getBoundingClientRect()
        return {
          key: key && {
            x: key.x,
            y: key.y,
            width: key.width,
            height: key.height,
          },
          secret: secret && {
            x: secret.x,
            y: secret.y,
            width: secret.width,
            height: secret.height,
          },
          remove: remove && {
            x: remove.x,
            y: remove.y,
            width: remove.width,
            height: remove.height,
            right: remove.right,
            ariaLabel: removeButton?.getAttribute("aria-label"),
            text: removeButton?.textContent?.trim(),
            iconCount: removeButton?.querySelectorAll("svg").length,
          },
          rowRight: rowRect.right,
        }
      }),
    }
  })

  expect(metrics.dialogWidth).toBeGreaterThanOrEqual(640)
  expect(metrics.dialogWidth).toBeLessThanOrEqual(680)
  expect(metrics.rows).toHaveLength(2)
  for (const row of metrics.rows) {
    expect(row.key).toBeDefined()
    expect(row.secret).toBeDefined()
    expect(row.remove).toBeDefined()
    if (!row.key || !row.secret || !row.remove) continue
    expect(Math.abs(row.key.y - row.secret.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(row.key.y - row.remove.y)).toBeLessThanOrEqual(1)
    expect(row.remove.x).toBeGreaterThan(row.secret.x + row.secret.width)
    expect(Math.abs(row.remove.right - row.rowRight)).toBeLessThanOrEqual(1)
    expect(row.remove.ariaLabel).toBe("移除此配置项")
    expect(row.remove.text).toBe("")
    expect(row.remove.iconCount).toBe(1)
  }
  expect(
    Math.abs(metrics.rows[0]!.key!.x - metrics.rows[1]!.key!.x)
  ).toBeLessThanOrEqual(1)
  expect(
    Math.abs(metrics.rows[0]!.secret!.x - metrics.rows[1]!.secret!.x)
  ).toBeLessThanOrEqual(1)
})

test("credential editor stacks secret fields safely on a narrow viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto("/settings/credentials")
  await page
    .locator(".management-actions")
    .getByRole("button", { name: "新增凭据" })
    .click()

  const dialog = page.getByRole("dialog", { name: "新增凭据" })
  await dialog.getByRole("button", { name: "添加配置项" }).click()
  const metrics = await dialog.evaluate((element) => {
    const dialogRect = element.getBoundingClientRect()
    const rows = Array.from(
      element.querySelectorAll<HTMLElement>(
        '[data-slot="credential-secret-row"]'
      )
    )
    return {
      width: dialogRect.width,
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      overflowY: getComputedStyle(element).overflowY,
      rows: rows.map((row) => {
        const rowRect = row.getBoundingClientRect()
        const inputs = row.querySelectorAll<HTMLInputElement>("input")
        const removeButton = row.querySelector<HTMLButtonElement>("button")
        const key = inputs[0]?.getBoundingClientRect()
        const secret = inputs[1]?.getBoundingClientRect()
        const remove = removeButton?.getBoundingClientRect()
        return {
          keyBottom: key?.bottom,
          secretTop: secret?.top,
          removeRight: remove?.right,
          rowRight: rowRect.right,
        }
      }),
    }
  })

  expect(metrics.width).toBeLessThanOrEqual(288)
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1)
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight)
  expect(metrics.overflowY).toBe("auto")
  expect(metrics.rows).toHaveLength(2)
  for (const row of metrics.rows) {
    expect(row.keyBottom).toBeDefined()
    expect(row.secretTop).toBeDefined()
    if (row.keyBottom === undefined || row.secretTop === undefined) continue
    expect(row.secretTop).toBeGreaterThan(row.keyBottom)
    expect(row.removeRight).toBeDefined()
    if (row.removeRight !== undefined) {
      expect(Math.abs(row.removeRight - row.rowRight)).toBeLessThanOrEqual(1)
    }
  }
})

for (const width of [1440, 320]) {
  for (const section of ["users", "groups"] as const) {
    test(`user-management submission errors preserve content spacing in ${section} at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1024 })
      await page.route("**/api/v1/admin/**", async (route) => {
        const path = new URL(route.request().url()).pathname
        if (
          route.request().method() === "POST" &&
          (path === "/api/v1/admin/users" ||
            path === "/api/v1/admin/user-groups")
        ) {
          return route.fulfill({
            status: 400,
            contentType: "application/json",
            body: JSON.stringify({
              success: false,
              error_code: "VALIDATION_ERROR",
              message_key: "errors.validation",
              params: {
                reason:
                  "The submitted record contains invalid values. Check the name and email before retrying.",
              },
            }),
          })
        }
        if (path === "/api/v1/admin/user-groups") {
          return ok(route, { items: [], next_cursor: null })
        }
        return route.fallback()
      })
      await page.goto(`/admin/${section}`)
      const content = page.locator(
        section === "users"
          ? '[data-slot="user-management-filters"]'
          : ".empty-state"
      )
      await expect(content).toBeVisible()
      const initialOffset = await content.evaluate((element) => {
        const parent = element.parentElement
        if (!parent) throw new Error("Expected content inside a tab panel")
        return (
          element.getBoundingClientRect().top -
          parent.getBoundingClientRect().top
        )
      })
      expect(Math.abs(initialOffset)).toBeLessThanOrEqual(1)

      const title = section === "users" ? "创建用户" : "创建用户组"
      await page.getByRole("button", { name: title, exact: true }).click()
      const dialog = page.getByRole("dialog", { name: title, exact: true })
      await dialog
        .getByRole("textbox", { name: "名称", exact: true })
        .fill("Support")
      if (section === "users") {
        await dialog
          .getByRole("textbox", { name: "邮箱", exact: true })
          .fill("support@example.com")
      }
      await dialog.getByRole("button", { name: "保存", exact: true }).click()
      const panel = content.locator("..")
      const alert = panel.locator('[role="alert"]')
      await expect(alert).toContainText("提交内容无效，请检查后重试。")
      await expect(dialog.getByRole("alert")).toContainText(
        "提交内容无效，请检查后重试。"
      )
      await dialog.getByRole("button", { name: "取消", exact: true }).click()

      const [alertBox, contentBox] = await Promise.all([
        alert.boundingBox(),
        content.boundingBox(),
      ])
      if (!alertBox || !contentBox)
        throw new Error("Expected visible error and content")
      expect(
        contentBox.y - (alertBox.y + alertBox.height)
      ).toBeGreaterThanOrEqual(15.5)
      if (width === 320) {
        const descriptionBox = await alert
          .locator('[data-slot="alert-description"]')
          .boundingBox()
        expect(descriptionBox?.height).toBeGreaterThan(20)
      }

      await page.reload()
      await expect(content).toBeVisible()
      await expect(panel.getByRole("alert")).toHaveCount(0)
      const restoredOffset = await content.evaluate((element) => {
        const parent = element.parentElement
        if (!parent) throw new Error("Expected content inside a tab panel")
        return (
          element.getBoundingClientRect().top -
          parent.getBoundingClientRect().top
        )
      })
      expect(Math.abs(restoredOffset - initialOffset)).toBeLessThanOrEqual(1)
    })
  }
}

test("user management table vertically centers data cells", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/admin/users")

  await expect(
    page.getByRole("heading", { name: "用户与用户组", exact: true })
  ).toBeVisible()
  const userRow = page.getByRole("row").filter({ hasText: ADMIN.email })
  const dataCells = userRow.getByRole("cell")
  await expect(dataCells).toHaveCount(
    await page.getByRole("columnheader").count()
  )
  expect(
    await dataCells.evaluateAll((cells) =>
      cells
        .slice(1, -1)
        .every((cell) => getComputedStyle(cell).verticalAlign === "middle")
    )
  ).toBe(true)

  const roleCellCenterOffset = await dataCells.nth(1).evaluate((cell) => {
    const range = document.createRange()
    range.selectNodeContents(cell)
    const textRect = range.getBoundingClientRect()
    const cellRect = cell.getBoundingClientRect()
    return Math.abs(
      (textRect.top + textRect.bottom - cellRect.top - cellRect.bottom) / 2
    )
  })
  expect(roleCellCenterOffset).toBeLessThanOrEqual(1)
})

test("user editor protects the current administrator's group membership", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/admin/users")
  await page.getByRole("button", { name: "编辑" }).click()

  const dialog = page.getByRole("dialog", { name: "编辑用户" })
  await expect(
    dialog.getByRole("combobox", { name: "所属用户组" })
  ).toBeDisabled()
  await expect(dialog.getByRole("combobox", { name: "状态" })).toBeDisabled()
})

test("role summaries use aligned responsive rows without the fixed-role notice", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/admin/roles")

  await expect(
    page.getByRole("heading", { name: "角色与权限", exact: true })
  ).toBeVisible()
  await expect(page.getByText(/LinkSense 仅有 user 与 admin/)).toHaveCount(0)

  const cards = page.locator(".role-summary")
  const accountCounts = page.locator(".role-account-count")
  await expect(cards).toHaveCount(2)
  await expect(accountCounts).toHaveCount(2)
  const [cardBoxes, contentTopInsets, countBoxes] = await Promise.all([
    cards.evaluateAll((items) =>
      items.map((item) => {
        const box = item.getBoundingClientRect()
        return {
          top: box.top,
          bottom: box.bottom,
          left: box.left,
          right: box.right,
          height: box.height,
        }
      })
    ),
    cards.evaluateAll((items) =>
      items.map((item) => {
        const heading = item.querySelector("h2")
        if (!heading) throw new Error("Role heading is missing")
        return (
          heading.getBoundingClientRect().top - item.getBoundingClientRect().top
        )
      })
    ),
    accountCounts.evaluateAll((items) =>
      items.map((item) => {
        const box = item.getBoundingClientRect()
        return {
          top: box.top,
          bottom: box.bottom,
          left: box.left,
          right: box.right,
          height: box.height,
        }
      })
    ),
  ])
  expect(cardBoxes[0].bottom).toBeLessThanOrEqual(cardBoxes[1].top)
  expect(Math.abs(cardBoxes[0].left - cardBoxes[1].left)).toBeLessThanOrEqual(1)
  expect(
    Math.abs(contentTopInsets[0] - contentTopInsets[1])
  ).toBeLessThanOrEqual(1)
  expect(
    Math.abs(countBoxes[0].right - countBoxes[1].right)
  ).toBeLessThanOrEqual(1)
  for (const [index, count] of countBoxes.entries()) {
    expect(count.top).toBeGreaterThanOrEqual(cardBoxes[index].top)
    expect(count.bottom).toBeLessThanOrEqual(cardBoxes[index].bottom)
  }

  await page.setViewportSize({ width: 390, height: 844 })
  const mobileCardMetrics = await cards.evaluateAll((items) =>
    items.map((item) => {
      const cardBox = item.getBoundingClientRect()
      const accountCount = item.querySelector(".role-account-count")
      if (!accountCount) throw new Error("Role account count is missing")
      const countBox = accountCount.getBoundingClientRect()
      return {
        height: cardBox.height,
        countBottomInset: cardBox.bottom - countBox.bottom,
      }
    })
  )
  for (const card of mobileCardMetrics) {
    expect(card.height).toBeGreaterThan(0)
    expect(card.countBottomInset).toBeGreaterThanOrEqual(0)
  }
  await expectNoHorizontalOverflow(page)
  expect(
    Math.abs(
      mobileCardMetrics[0].countBottomInset -
        mobileCardMetrics[1].countBottomInset
    )
  ).toBeLessThanOrEqual(1)
})

for (const width of [1440, 320]) {
  test(`retained task pagination and complete timestamps remain reachable at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.route(
      "**/api/v1/admin/audit/retained-artifacts**",
      async (route) => {
        const cursor = new URL(route.request().url()).searchParams.get("cursor")
        return ok(route, {
          items: Array.from({ length: cursor ? 1 : 10 }, (_, index) => ({
            conversation_id: `20000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
            owner_id: ADMIN.id,
            owner_name: ADMIN.name,
            owner_email: ADMIN.email,
            artifact_count: 3,
            total_size_bytes: 4096,
            checksum_present: true,
            first_artifact_created_at: NOW,
            last_artifact_created_at: NOW,
            conversation_deleted_at: NOW,
          })),
          total_count: 11,
          next_cursor: cursor
            ? null
            : `${NOW}|20000000-0000-4000-8000-000000000010`,
        })
      }
    )
    await page.route("**/api/v1/admin/audit", (route) =>
      ok(route, { items: [], next_cursor: null })
    )
    await page.goto("/admin/audit")
    await page.getByRole("tab", { name: "已删除任务产物", exact: true }).click()
    await expect(page.getByText("第 1 / 2 页", { exact: true })).toBeVisible()
    const region = page.getByRole("region", {
      name: "已删除任务产物",
      exact: true,
    })
    await expect(region.getByRole("row")).toHaveCount(11)
    const metrics = await region.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      overflow: getComputedStyle(element).overflowY,
    }))
    expect(metrics.height).toBeLessThanOrEqual(385)
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight)
    expect(metrics.overflow).toBe("auto")
    const deletedTime = region.getByRole("row").nth(1).getByRole("cell").nth(5)
    await expect(deletedTime).toHaveText(dayjs(NOW).format("YYYY-MM-DD HH:mm"))
    expect(
      await deletedTime.evaluate(
        (element) => element.scrollWidth <= element.clientWidth
      )
    ).toBe(true)
    await region.focus()
    await page.keyboard.press("ArrowRight")
    await page.getByRole("button", { name: "下一页", exact: true }).click()
    await expect(page.getByText("第 2 / 2 页", { exact: true })).toBeVisible()
    await expect(
      page.getByRole("button", { name: "下一页", exact: true })
    ).toBeDisabled()
    await page.getByRole("button", { name: "上一页", exact: true }).click()
    await expect(page.getByText("第 1 / 2 页", { exact: true })).toBeVisible()
  })
}

test("audit settings remain usable without page-level horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.goto("/admin/audit")
  await expect(page.getByRole("heading", { name: "审计日志" })).toBeVisible()
  await expect(page.getByText("已导出审计日志")).toBeVisible()
  await expect(page.getByRole("alert")).toHaveCount(0)
  await expect(page.getByText(/此页只展示跨用户元数据/)).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

test("audit table does not render the user-agent column or value", async ({
  page,
}) => {
  await page.route("**/api/v1/admin/audit*", async (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        data: {
          items: [
            {
              id: "audit-with-user-agent",
              actor_name: "One.Liu",
              action: "user_profile_updated",
              target_type: "user",
              target_id: "user-1",
              result: "success",
              error_code: null,
              source_ip: "127.0.0.1",
              user_agent: AUDIT_USER_AGENT,
              metadata: {},
              created_at: NOW,
            },
          ],
          next_cursor: null,
        },
      }),
    })
  )
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/admin/audit")

  await expect(page.getByText("已更新个人资料")).toBeVisible()
  await expect(
    page.getByRole("columnheader", { name: "User-Agent" })
  ).toHaveCount(0)
  await expect(page.getByText(AUDIT_USER_AGENT, { exact: true })).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

test("audit error banner vertically centers its icon, copy, and retry action", async ({
  page,
}) => {
  await page.route("**/api/v1/admin/audit*", async (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        success: false,
        error_code: "NETWORK_UNAVAILABLE",
        message_key: "errors.networkUnavailable",
      }),
    })
  )
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/admin/audit")

  const alert = page.getByRole("alert")
  await expect(alert).toContainText("无法连接服务，请检查网络后重试。")
  const [alertBox, iconBox, descriptionBox, actionBox] = await Promise.all([
    alert.boundingBox(),
    alert.locator("svg").first().boundingBox(),
    alert.locator('[data-slot="alert-description"]').boundingBox(),
    alert.getByRole("button", { name: "重试" }).boundingBox(),
  ])

  expect(alertBox).not.toBeNull()
  expect(iconBox).not.toBeNull()
  expect(descriptionBox).not.toBeNull()
  expect(actionBox).not.toBeNull()
  if (!alertBox || !iconBox || !descriptionBox || !actionBox) return

  const alertCenter = alertBox.y + alertBox.height / 2
  for (const box of [iconBox, descriptionBox, actionBox]) {
    expect(Math.abs(box.y + box.height / 2 - alertCenter)).toBeLessThanOrEqual(
      1
    )
  }
})

test("system health reflects an embedding model configured after startup", async ({
  page,
}) => {
  let configured = false
  await page.route("**/api/v1/admin/health", (route) =>
    ok(route, {
      ...HEALTH_STATUS,
      components: {
        ...HEALTH_STATUS.components,
        embedding_model: {
          status: configured ? "available" : "not_configured",
          checked_at: NOW,
          reason_code: configured ? null : "KNOWLEDGE_MODEL_NOT_CONFIGURED",
        },
      },
    })
  )
  const row = page.getByRole("article").filter({
    has: page.getByRole("heading", { name: "知识库嵌入模型" }),
  })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    configured = false
    await page.goto("/admin/health")
    await expect(row).toContainText("未配置")
    await expect(row).toContainText("选择嵌入模型")
    await expectNoHorizontalOverflow(page)
    configured = true
    await page.getByRole("button", { name: "刷新", exact: true }).click()
    await expect(row).toContainText("检查正常")
    await expectNoHorizontalOverflow(page)
  }
})

test("system health hides internal infrastructure component rows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1024 })
  await page.goto("/admin/health")

  await expect(
    page.getByRole("heading", { name: "系统健康状态" })
  ).toBeVisible()
  const refreshButton = page.getByRole("button", { name: "刷新" })
  await expect(refreshButton).toHaveCSS("width", "32px")
  await expect(refreshButton).toHaveCSS("height", "32px")
  await expect(refreshButton).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  await expect(refreshButton).toHaveText("")
  await expect(
    page.getByText("只读查看 LinkSense 服务与受控目录的健康摘要。")
  ).toBeVisible()
  for (const visible of ["API 服务", "数据库", "Runner", "工作区根目录"]) {
    await expect(page.getByRole("heading", { name: visible })).toBeVisible()
  }
  await expect(page.getByText("app-server 子进程")).toBeVisible()
  await expect(page.getByLabel("总体状态").getByText("不可用")).toBeVisible()
  for (const hidden of ["MinIO", "Codex app-server", "CODEX_HOME 根目录"]) {
    await expect(
      page.getByRole("heading", { name: hidden, exact: true })
    ).toHaveCount(0)
  }
})

for (const [route, heading] of [
  ["/conversations/new", "我们一起在 LinkSense 中做些什么？"],
  ["/settings/general", "常规"],
  ["/settings/appearance", "外观"],
  ["/capabilities", "应用"],
  ["/archived", "已归档任务"],
  ["/admin/roles", "角色与权限"],
  ["/admin/health", "系统健康状态"],
] as const) {
  test(`has no critical or serious axe violations on ${route}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1024 })
    await page.goto(route)
    await expect(
      page.getByRole("heading", { name: heading, exact: true })
    ).toBeVisible()
    const results = await createAxeBuilder(page).analyze()
    expect(
      results.violations.filter(
        (violation) =>
          violation.impact === "critical" || violation.impact === "serious"
      )
    ).toEqual([])
  })
}

test("mobile settings keep the default Agent save button clear of the attribution link", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route("**/admin/agent-runtime", (route) =>
    ok(route, { ...agentRuntimeFixture, supported: false })
  )
  await page.route("**/admin/ai-harness-settings", (route) =>
    ok(route, {
      effective: "pi",
      selected: "pi",
      available: ["codex", "pi", "dsh"],
      selection_required: false,
    })
  )
  await page.goto("/admin/default-agent")
  await page.getByRole("radio", { name: "Pi" }).press("ArrowRight")
  const save = page.getByRole("button", { name: "保存默认 Agent" })
  const link = page.getByRole("link", { name: "Powered by LinkSense" })
  await expect(save).toBeEnabled()
  await page.evaluate(() => document.fonts.ready)
  const expectSeparateTargets = async () => {
    await save.evaluate((button) =>
      button.scrollIntoView({ block: "end", behavior: "instant" })
    )
    await expect(link).toBeInViewport({ ratio: 1 })
    await expect(save).toBeInViewport({ ratio: 1 })
    const bottom = await page
      .getByRole("main")
      .evaluate((main) => main.getBoundingClientRect().bottom)
    expect(
      await link.evaluate((a) => a.getBoundingClientRect().top)
    ).toBeGreaterThanOrEqual(bottom)
    await save.click({ position: { x: 50, y: 5 }, trial: true })
    await link.click({ trial: true })
    await expectNoHorizontalOverflow(page)
  }
  await expectSeparateTargets()

  // The sidebar opens at 768px, narrowing the form even in landscape.
  for (const viewport of [
    { width: 768, height: 844 },
    { width: 844, height: 390 },
    { width: 320, height: 568 },
  ]) {
    await page.setViewportSize(viewport)
    await expectSeparateTargets()
  }
})

for (const width of [1920, 390]) {
  test(`administration pages and model, usage and knowledge tabs share one content width at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 })
    const content = page.locator(".management-page")
    const measure = () =>
      content.evaluate((element) => {
        const { x, width } = element.getBoundingClientRect()
        return { x, width }
      })
    await page.goto("/admin/users")
    await expect(content).toBeVisible()
    const initial = await measure()
    if (width === 1920) expect(initial.width).toBe(1440)
    const expectSameWidth = async () => {
      await expect.poll(measure).toEqual(initial)
      await expectNoHorizontalOverflow(page)
    }
    for (const route of [
      "/admin/groups",
      "/admin/roles",
      "/admin/quotas",
      "/admin/capabilities",
      "/admin/settings",
      "/admin/health",
      "/admin/feedback",
      "/admin/audit",
      "/admin/system-update",
      "/admin/models",
    ]) {
      await page.goto(route)
      await expectSameWidth()
    }
    for (const name of ["语音转文字模型", "图片生成模型", "模型渠道"]) {
      await page.getByRole("tab", { name, exact: true }).click()
      await expectSameWidth()
    }
    await page.goto("/admin/usage")
    await expectSameWidth()
    await page.getByRole("tab", { name: "账单", exact: true }).click()
    await expectSameWidth()
    await page.getByRole("tab", { name: "用量统计", exact: true }).click()
    await expectSameWidth()
    await page.goto("/admin/knowledge-bases")
    await expectSameWidth()
    const knowledgeTabs = page.locator("#admin-knowledge-tabs")
    await knowledgeTabs.getByRole("tab").nth(1).click()
    await expect(page).toHaveURL(/\/admin\/knowledge-sources$/u)
    await expectSameWidth()
    await knowledgeTabs.getByRole("tab").nth(0).click()
    await expect(page).toHaveURL(/\/admin\/knowledge-bases$/u)
    await expectSameWidth()
  })
}

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`segmented route tabs keep page width and backgrounds local across rapid remounts with ${reducedMotion} motion`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1000 })
    await page.emulateMedia({ reducedMotion })
    await page.goto("/admin/users")
    const list = page.locator("#admin-users-groups-tabs")
    await expect(list).toHaveCSS("padding", "4px")
    await expect(list.locator('[data-slot="tabs-indicator"]')).toBeVisible()
    const tabPositions = await list.evaluate((track) => {
      const left = track.getBoundingClientRect().left
      return Array.from(
        track.querySelectorAll('[role="tab"]'),
        (tab) => tab.getBoundingClientRect().left - left
      )
    })
    await page.addStyleTag({
      content:
        '#admin-users-groups-tabs:has(> [role="tab"]:nth-child(2)[aria-selected="true"]) { margin-top: 120px; }',
    })
    const [frames] = await Promise.all([
      page.evaluate(async () => {
        const frames: {
          x: number
          y: number
          listY: number
          listX: number
          listWidth: number
          pageX: number
          pageWidth: number
          inBounds: boolean
        }[] = []
        for (let index = 0; index < 36; index++) {
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve())
          )
          const list = document.querySelector("#admin-users-groups-tabs")
          const background = list?.querySelector('[data-slot="tabs-indicator"]')
          const page = list?.closest(".management-page")
          if (list && background && page) {
            const track = list.getBoundingClientRect()
            const active = background.getBoundingClientRect()
            const content = page.getBoundingClientRect()
            frames.push({
              x: active.left - track.left,
              y: active.top - track.top,
              listY: track.top,
              listX: track.left,
              listWidth: track.width,
              pageX: content.left,
              pageWidth: content.width,
              inBounds:
                active.left >= track.left - 1 &&
                active.right <= track.right + 1 &&
                active.top >= track.top - 1 &&
                active.bottom <= track.bottom + 1,
            })
          }
        }
        return frames
      }),
      (async () => {
        for (const name of ["用户组", "用户", "用户组", "用户", "用户组"]) {
          await list.getByRole("tab", { name, exact: true }).click()
        }
      })(),
    ])
    await expect(page).toHaveURL(/\/admin\/groups$/u)
    const last = frames.at(-1)
    if (!last) throw new Error("Missing route animation frames")
    expect(frames.length).toBeGreaterThanOrEqual(30)
    expect(frames.filter((frame) => !frame.inBounds)).toEqual([])
    expect(frames.every((frame) => Math.abs(frame.y - last.y) < 1)).toBe(true)
    for (const key of ["listX", "listWidth", "pageX", "pageWidth"] as const) {
      expect(
        Math.max(...frames.map((frame) => frame[key])) -
          Math.min(...frames.map((frame) => frame[key])),
        `${key} must stay stable while switching administration tabs`
      ).toBeLessThan(1)
    }
    expect(
      Math.max(...frames.map((frame) => frame.listY)) -
        Math.min(...frames.map((frame) => frame.listY))
    ).toBeGreaterThan(80)
    expect(
      frames.some(({ x }) =>
        tabPositions.every((position) => Math.abs(x - position) > 2)
      )
    ).toBe(reducedMotion === "no-preference")
  })
}

async function expectNoHorizontalOverflow(page: Page) {
  const measure = () =>
    page.evaluate(() => ({
      body: document.body.scrollWidth,
      document: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
    }))
  // Viewport-sized popovers reflow a frame after setViewportSize; wait for the
  // settled layout before requiring the document to fit.
  await expect
    .poll(async () => {
      const widths = await measure()
      return (
        widths.body <= widths.viewport + 1 &&
        widths.document <= widths.viewport + 1
      )
    })
    .toBe(true)
  const widths = await measure()
  expect(widths.body).toBeLessThanOrEqual(widths.viewport + 1)
  expect(widths.document).toBeLessThanOrEqual(widths.viewport + 1)
}

async function mockCompletedConversation(
  page: Page,
  conversationId: string,
  {
    responseDelayMs = 0,
    ...details
  }: Pick<Conversation, "ai_harness" | "model_context_usage"> & {
    responseDelayMs?: number
  } = {}
) {
  const turnId = `turn-completed-${conversationId}`
  await page.route(
    `**/api/v1/conversations/${conversationId}/events*`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: ": keep-alive\n\n",
      })
  )
  await page.route(`**/api/v1/conversations/${conversationId}`, async (route) => {
    if (responseDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, responseDelayMs))
    }
    return ok(route, {
      conversation: {
        id: conversationId,
        title: "已完成的任务",
        archive_status: "active",
        project_id: null,
        execution_status: "completed",
        updated_at: NOW,
        ...details,
      },
      draft: null,
      messages: [
        {
          id: `message-user-${conversationId}`,
          role: "user",
          turn_id: turnId,
          content: "帮我生成一张小狗和可乐的图片",
          created_at: NOW,
        },
        {
          id: `message-final-${conversationId}`,
          role: "assistant",
          turn_id: turnId,
          item_id: `agent-final-${conversationId}`,
          phase: "final_answer",
          event_sequence_no: 2,
          content: "我会根据你的要求生成图片。",
          created_at: NOW,
        },
      ],
      turns: [
        {
          id: turnId,
          status: "completed",
          started_at: NOW,
          completed_at: NOW,
        },
      ],
      pending_requests: [],
      files: [],
      events: [],
      activities: [],
    })
  })
}

async function mockCommentaryConversation(
  page: Page,
  conversationId: string,
  finalAnswerStarted: boolean
) {
  await page.route(
    `**/api/v1/conversations/${conversationId}/events*`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: ": keep-alive\n\n",
      })
  )
  await page.route(`**/api/v1/conversations/${conversationId}`, (route) =>
    ok(route, {
      conversation: {
        id: conversationId,
        title: "演示文稿检查",
        archive_status: "active",
        project_id: null,
        execution_status: "running",
        updated_at: NOW,
      },
      draft: null,
      messages: [
        {
          id: `message-user-${conversationId}`,
          role: "user",
          turn_id: "turn-commentary-state",
          content: "检查演示文稿",
          created_at: NOW,
        },
        {
          id: `message-commentary-${conversationId}`,
          role: "assistant",
          turn_id: "turn-commentary-state",
          item_id: "agent-commentary",
          phase: "commentary",
          event_sequence_no: 1,
          content: "正在检查演示文稿",
          created_at: NOW,
        },
        {
          id: `message-commentary-follow-up-${conversationId}`,
          role: "assistant",
          turn_id: "turn-commentary-state",
          item_id: "agent-commentary-follow-up",
          phase: "commentary",
          event_sequence_no: 2,
          content: "正在整理检查结果",
          created_at: NOW,
        },
        ...(finalAnswerStarted
          ? [
              {
                id: `message-final-${conversationId}`,
                role: "assistant",
                turn_id: "turn-commentary-state",
                item_id: "agent-final",
                phase: "final_answer",
                event_sequence_no: 3,
                content: "最终答案正在生成",
                created_at: NOW,
              },
            ]
          : []),
      ],
      turns: [
        {
          id: "turn-commentary-state",
          status: "running",
          started_at: NOW,
          completed_at: null,
        },
      ],
      pending_requests: [],
      files: [],
      events: [],
      activities: [],
    })
  )
}

async function mockNativeCommandConversation(
  page: Page,
  conversationId: string,
  command: string
) {
  const turnId = "30000000-0000-4000-8000-000000000003"
  await page.route(
    `**/api/v1/conversations/${conversationId}/events*`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: ": keep-alive\n\n",
      })
  )
  await page.route(`**/api/v1/conversations/${conversationId}`, (route) =>
    ok(route, {
      conversation: {
        id: conversationId,
        title: "命令详情对齐",
        archive_status: "active",
        project_id: null,
        execution_status: "completed",
        updated_at: NOW,
      },
      draft: null,
      messages: [
        {
          id: `message-user-${conversationId}`,
          role: "user",
          turn_id: turnId,
          content: "生成并检查图片",
          created_at: NOW,
        },
        {
          id: `message-final-${conversationId}`,
          role: "assistant",
          turn_id: turnId,
          item_id: `agent-final-${conversationId}`,
          phase: "final_answer",
          event_sequence_no: 2,
          content: "图片检查完成。",
          created_at: NOW,
        },
      ],
      turns: [
        {
          id: turnId,
          status: "completed",
          started_at: NOW,
          completed_at: NOW,
        },
      ],
      pending_requests: [],
      files: [],
      events: [
        {
          id: "60000000-0000-4000-8000-000000000003",
          conversation_id: conversationId,
          turn_id: turnId,
          sequence_no: 1,
          visibility: "user_collapsed",
          sse_event_id: "conversation-native-command:1",
          event_type: "item/completed",
          created_at: NOW,
          payload: {
            schema_version: 2,
            source: "codex_app_server",
            method: "item/completed",
            params: {
              threadId: "thread-native-command",
              turnId,
              item: {
                id: "native-command-completed",
                type: "commandExecution",
                status: "completed",
                command,
                commandActions: [{ type: "unknown", command }],
              },
            },
          },
        },
      ],
      activities: [],
    })
  )
  return turnId
}

async function mockTaskHomeApi(page: Page, displayName = "GPT-5.6 Terra") {
  await page.route("**/api/v1/projects", (route) => ok(route, []))
  await mockModelPreference(page, "me", displayName)
}

async function mockModelPreference(
  page: Page,
  scope: "me" | `conversations/${string}`,
  displayName: string
) {
  await page.route(`**/api/v1/${scope}/model-preference`, (route) =>
    ok(route, {
      configured: true,
      models: [
        {
          id: "gpt-5.6-terra",
          display_name: displayName,
          enabled: true,
          supported_reasoning_efforts: ["medium"],
          default_reasoning_effort: "medium",
        },
      ],
      default_model: "gpt-5.6-terra",
      selected_model: "gpt-5.6-terra",
      selected_reasoning_effort: "medium",
    })
  )
}

async function mockApi(page: Page) {
  let currentLanguage = "zh-CN"
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api\/v1/u, "")
    if (path === "/system/bootstrap") {
      return ok(route, {
        initialized: true,
        system_name: "LinkSense",
        default_language: "zh-CN",
      })
    }
    if (path === "/auth/refresh") {
      return ok(route, createE2EAuthSession(currentLanguage))
    }
    if (path === "/me" && route.request().method() === "PATCH") {
      const body: unknown = route.request().postDataJSON()
      const preferredLocale =
        typeof body === "object" && body !== null && "preferred_locale" in body
          ? body.preferred_locale
          : undefined
      if (preferredLocale === "zh-CN" || preferredLocale === "en-US") {
        currentLanguage = preferredLocale
        return ok(route, {
          ...ADMIN,
          preferred_locale: currentLanguage,
          language: currentLanguage,
        })
      }
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          success: false,
          error_code: "NETWORK_UNAVAILABLE",
          message_key: "errors.networkUnavailable",
        }),
      })
    }
    if (path === "/me") {
      return ok(route, {
        ...ADMIN,
        preferred_locale: currentLanguage,
        language: currentLanguage,
      })
    }
    if (path === "/me/personalization") {
      return ok(route, {
        custom_instructions: "",
        memories_enabled: false,
        task_auto_naming: "first_message",
        show_reasoning: false,
      })
    }
    if (path === "/me/usage") {
      return ok(route, {
        generated_at: NOW,
        activity_period: {
          from: "2025-07-12",
          to: "2026-07-11",
          time_zone: "Asia/Shanghai",
        },
        token_coverage: { started_at: "2025-07-12T00:00:00.000Z" },
        metrics: {
          task_count: 84,
          turn_count: 120,
          request_count: 144,
          skill_usage_count: 12,
          token_usage: {
            total_tokens: "4200000",
            input_tokens: "3000000",
            cached_input_tokens: "1000000",
            output_tokens: "1200000",
            reasoning_output_tokens: "400000",
          },
        },
        peak_daily_tokens: "120000",
        active_days: 72,
        current_streak_days: 5,
        longest_streak_days: 12,
        daily_activity: Array.from({ length: 365 }, (_, index) => ({
          date: dayjs("2025-07-12").add(index, "day").format("YYYY-MM-DD"),
          total_tokens: String(index % 5 === 0 ? 0 : (index % 9) * 12000),
        })),
        models: [],
        skills: [],
      })
    }
    if (
      [
        "/applications",
        "/applications/catalog",
        "/application-center",
        "/application-center/mine",
        "/marketplace/installations",
        "/marketplace",
        "/knowledge-bases",
        "/conversation-artifacts",
        "/web-sites",
      ].includes(path)
    ) {
      return ok(route, { items: [], next_cursor: null })
    }
    if (
      [
        "/automations",
        "/automations/pinned-tasks",
        "/mcp-servers",
        "/connections",
      ].includes(path)
    ) {
      return ok(route, { items: [] })
    }
    if (path === "/auth/logout") return ok(route, {})
    if (path === "/voice/transcriptions/status") {
      return ok(route, { available: true })
    }
    if (
      path === "/me/model-preference" ||
      /^\/conversations\/[^/]+\/model-preference$/u.test(path)
    ) {
      return ok(route, {
        configured: false,
        models: [],
        default_model: null,
        selected_model: null,
        selected_reasoning_effort: null,
      })
    }
    if (path === "/admin/users") {
      return ok(route, {
        items: [
          {
            ...ADMIN,
            login_method: "password",
            group_count: 0,
            last_login_at: NOW,
          },
        ],
        next_cursor: null,
      })
    }
    if (path === "/admin/users/role-summary") {
      return ok(route, {
        items: [
          {
            role: "user",
            active_count: 18,
            disabled_count: 2,
            total_count: 20,
          },
          { role: "admin", active_count: 2, disabled_count: 0, total_count: 2 },
        ],
        next_cursor: null,
      })
    }
    if (path === "/admin/audit") {
      return ok(route, {
        items: [
          {
            id: "audit-without-target",
            actor_id: null,
            action: "audit_exported",
            target_type: null,
            target_id: null,
            result: "success",
            error_code: null,
            ip_address: null,
            user_agent: null,
            metadata: {},
            created_at: NOW,
          },
        ],
        next_cursor: null,
      })
    }
    if (path === "/projects") return ok(route, [])
    if (path === "/admin/health") return ok(route, HEALTH_STATUS)
    if (path === "/credentials" || path === "/credentials/bindings") {
      return ok(route, { items: [], next_cursor: null })
    }
    if (path === "/conversations/20000000-0000-4000-8000-000000000001/events") {
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: ": keep-alive\n\n",
      })
    }
    if (path === "/conversations/20000000-0000-4000-8000-000000000001") {
      return ok(route, {
        conversation: {
          id: "20000000-0000-4000-8000-000000000001",
          title: "项目数据分析",
          archive_status: "active",
          project_id: null,
          execution_status: "completed",
          updated_at: NOW,
        },
        draft: null,
        messages: [
          {
            id: "message-user-1",
            role: "user",
            content: "分析项目参与度\n\n\n",
          },
          {
            id: "message-assistant-1",
            role: "assistant",
            content: "已完成参与度分析，并整理了异常团队。",
          },
          {
            id: "message-user-2",
            role: "user",
            content: "补充改进建议",
          },
          {
            id: "message-assistant-2",
            role: "assistant",
            content: "建议优先跟进连续两周参与度下降的团队。",
          },
        ],
        turns: [{ id: "turn-1", status: "completed" }],
        pending_requests: [],
        files: [],
        events: [],
        activities: [
          {
            id: "activity-tool-completed",
            turn_id: "turn-1",
            type: "tool_completed",
            created_at: NOW,
          },
        ],
      })
    }
    if (path === "/conversations") {
      return ok(route, {
        items: [
          {
            id: "20000000-0000-4000-8000-000000000001",
            title: "项目数据分析",
            archive_status: "active",
            project_id: null,
            execution_status: "completed",
            updated_at: NOW,
          },
        ],
        next_cursor: null,
      })
    }
    if (path === "/capabilities") {
      return ok(route, { items: [], next_cursor: null })
    }
    if (path === "/marketplace/mine") {
      return ok(route, { items: [], next_cursor: null })
    }
    return route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({
        success: false,
        error_code: "NOT_FOUND",
        message_key: "errors.notFound",
      }),
    })
  })
}

function ok(route: Route, data: unknown) {
  return route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ success: true, data }),
  })
}
