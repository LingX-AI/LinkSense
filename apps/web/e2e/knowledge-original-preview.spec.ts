import { expect, test } from "@playwright/test"
import { readFile } from "node:fs/promises"
import JSZip from "jszip"

import { createE2EAuthSession, E2E_ADMIN } from "./support/auth-fixture"

const citationId = "40000000-0000-4000-8000-000000000081"
const filename = "archive.xlsx"
const worksheetNames = ["Archive 2025", "Archive 2024"] as const
const spreadsheetMimeType =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
const spreadsheetNamespace =
  "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
const packageNamespace = "http://schemas.openxmlformats.org/package/2006"
const relationshipNamespace =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

async function createWorkbook() {
  const workbook = new JSZip()
  const sheets = worksheetNames.map((name, index) => ({
    name,
    id: index + 1,
    path: `worksheets/sheet${index + 1}.xml`,
  }))
  workbook.file(
    "[Content_Types].xml",
    `<Types xmlns="${packageNamespace}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
      ${sheets.map(({ path }) => `<Override PartName="/xl/${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}
    </Types>`
  )
  workbook.file(
    "_rels/.rels",
    `<Relationships xmlns="${packageNamespace}/relationships">
      <Relationship Id="rId1" Type="${relationshipNamespace}/officeDocument" Target="xl/workbook.xml"/>
    </Relationships>`
  )
  workbook.file(
    "xl/workbook.xml",
    `<workbook xmlns="${spreadsheetNamespace}" xmlns:r="${relationshipNamespace}">
      <sheets>${sheets.map(({ name, id }) => `<sheet name="${name}" sheetId="${id}" r:id="rId${id}"/>`).join("")}</sheets>
    </workbook>`
  )
  workbook.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="${packageNamespace}/relationships">
      ${sheets.map(({ id, path }) => `<Relationship Id="rId${id}" Type="${relationshipNamespace}/worksheet" Target="${path}"/>`).join("")}
    </Relationships>`
  )
  for (const { id, path } of sheets) {
    workbook.file(
      `xl/${path}`,
      `<worksheet xmlns="${spreadsheetNamespace}">
        <dimension ref="A1:A1"/>
        <sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Record ${id}</t></is></c></row></sheetData>
      </worksheet>`
    )
  }

  return workbook.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
}

for (const width of [390, 1440]) {
  test(`knowledge XLSX sheets can be clicked and original bytes downloaded at ${width}px`, async ({
    page,
  }) => {
    const xlsx = await createWorkbook()
    const citationPath = `/knowledge-citations/${citationId}`
    await page.setViewportSize({ width, height: 950 })
    await page.addInitScript((userId) => {
      sessionStorage.setItem(
        `linksense.browserNotifications.promptDismissed:${userId}`,
        "true"
      )
    }, E2E_ADMIN.id)
    await page.route("**/api/v1/**", (route) => {
      const path = new URL(route.request().url()).pathname.slice(
        "/api/v1".length
      )
      const ok = (data: unknown) =>
        route.fulfill({ json: { success: true, data } })

      if (path === "/system/bootstrap") {
        return ok({
          initialized: true,
          system_name: "LinkSense",
          default_language: "zh-CN",
        })
      }
      if (path === "/auth/refresh") return ok(createE2EAuthSession())
      if (path === "/me") return ok(E2E_ADMIN)
      if (path === "/me/personalization") {
        return ok({
          custom_instructions: "",
          memories_enabled: false,
          task_auto_naming: "first_message",
          show_reasoning: false,
        })
      }
      if (path === "/knowledge-bases/search-capability") {
        return ok({
          status: "available",
          reason_code: null,
          checked_at: "2026-07-11T08:00:00.000Z",
        })
      }
      if (path === citationPath) {
        return ok({
          status: "available",
          citation_id: citationId,
          citation_no: 1,
          summary: {
            knowledge_base_name: "Historical reports",
            document_name: filename,
            title_path: [],
            page_numbers: [],
          },
          parent_excerpt: "Historical source",
          original: { supported: true, renderer: "file" },
        })
      }
      if (path === `${citationPath}/events`) {
        return route.fulfill({
          contentType: "text/event-stream",
          body: ": keep-alive\n\n",
        })
      }
      if (
        path === `${citationPath}/original` ||
        path === `${citationPath}/download`
      ) {
        return route.fulfill({ body: xlsx, contentType: spreadsheetMimeType })
      }
      return ok(path === "/projects" ? [] : { items: [], next_cursor: null })
    })

    await page.goto(citationPath)
    await expect(page.getByRole("heading", { name: filename })).toBeVisible()
    await page.getByRole("tab", { name: "原文预览" }).click()
    const first = page.getByRole("button", {
      name: worksheetNames[0],
      exact: true,
    })
    const second = page.getByRole("button", {
      name: worksheetNames[1],
      exact: true,
    })
    await expect(first).toHaveAttribute("aria-pressed", "true")
    await second.click({ timeout: 5_000 })
    await expect(second).toHaveAttribute("aria-pressed", "true")
    await expect(first).toHaveAttribute("aria-pressed", "false")
    await first.press("Enter")
    await expect(first).toHaveAttribute("aria-pressed", "true")
    const search = page.getByRole("searchbox", { name: "搜索文档" })
    await search.click()
    await search.fill("Record 2")
    await search.press("Enter")
    await expect(page.getByText("1/1", { exact: true })).toBeVisible()
    await expect(second).toHaveAttribute("aria-pressed", "true")
    await page.getByRole("button", { name: "清除搜索" }).click()
    await expect(search).toHaveValue("")
    await page.getByRole("button", { name: "放大预览" }).click()
    await expect(page.getByText("110%", { exact: true })).toBeVisible()

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "下载原文件" }).click(),
    ])
    expect(download.suggestedFilename()).toBe(filename)
    expect(await readFile(await download.path())).toEqual(xlsx)
  })
}
