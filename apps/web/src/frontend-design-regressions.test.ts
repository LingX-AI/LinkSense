import adminKnowledgeSource from "@/pages/admin-knowledge-base-page.tsx?raw"
import adminUsageSource from "@/pages/admin-usage-page.tsx?raw"
import alertDialogSource from "@/components/ui/alert-dialog.tsx?raw"
import { applicationWorkspaceScope } from "@/features/applications/application-workspace-scope"
import applicationExternalAccessSource from "@/features/applications/application-external-access-page.tsx?raw"
import authSource from "@/pages/auth-pages.tsx?raw"
import automationSource from "@/pages/automation-pages.tsx?raw"
import dialogSource from "@/components/ui/dialog.tsx?raw"
import initializeSource from "@/pages/initialize-page.tsx?raw"
import knowledgeBaseSource from "@/pages/knowledge-base-pages.tsx?raw"
import productLogoSource from "@/components/brand/product-logo.tsx?raw"
import sheetSource from "@/components/ui/sheet.tsx?raw"
import appStyles from "@/index.css?raw"
import { expectThemeColor } from "@/test/theme-color"
import { describe, expect, it } from "vitest"

import { enUS } from "@/i18n/en-US"
import { zhCN } from "@/i18n/zh-CN"

describe("frontend design regressions", () => {
  it("suppresses browser clear controls for all inputs", () => {
    expect(appStyles).toMatch(
      /input::-webkit-search-cancel-button\s*\{[^}]*appearance:\s*none;[^}]*display:\s*none;/u
    )
    expect(appStyles).toMatch(/input::-ms-clear\s*\{[^}]*display:\s*none;/u)
  })

  it("contains scroll chaining in every modal surface", () => {
    expect(dialogSource).toContain("overscroll-contain")
    expect(alertDialogSource).toContain("overscroll-contain")
    expect(sheetSource).toContain("overscroll-contain")
  })

  it("uses links for navigation to known destinations", () => {
    expect(applicationExternalAccessSource).toMatch(
      /<Link\s+to=\{applicationCenterReturnTo\}/u
    )
    expect(knowledgeBaseSource).toMatch(/<Link\s+to="\/knowledge-bases"/u)
  })

  it("keeps list and analytics view state in URL parameters", () => {
    expect(adminKnowledgeSource).toContain('searchParams.get("cursor")')
    expect(adminUsageSource).toContain('searchParams.get("user_search")')
    expect(adminUsageSource).toContain('"tab",')
    expect(automationSource).toContain('"status",')
    expect(knowledgeBaseSource).toContain('"kb_filter",')
    expect(
      applicationWorkspaceScope(new URLSearchParams("app_scope=center"))
    ).toBe("center")
  })

  it.each([
    ["", true, "owned"],
    ["app_scope=owned", true, "owned"],
    ["app_scope=shared", true, "shared"],
    ["app_scope=center", true, "center"],
    ["app_scope=unknown", true, "owned"],
    ["app_scope=center", false, "owned"],
    ["app_scope=shared", false, "owned"],
  ] as const)(
    "resolves application category %s with organization sharing=%s to %s",
    (search, sharingEnabled, expected) => {
      expect(
        applicationWorkspaceScope(new URLSearchParams(search), sharingEnabled)
      ).toBe(expected)
    }
  )

  it("provides stable authentication field names and email input hints", () => {
    expect(authSource).toContain('name="email"')
    expect(authSource).toContain('name="password"')
    expect(authSource).toContain("spellCheck={false}")
    expect(initializeSource).toContain('name="new-password-confirmation"')
    expect(initializeSource).toContain("spellCheck={false}")
  })

  it("reserves product logo space and prioritizes its loading", () => {
    expect(productLogoSource).toContain('width="960"')
    expect(productLogoSource).toContain('height="180"')
    expect(productLogoSource).toContain('fetchPriority="high"')
  })

  it("matches the documented shell dimensions and semantic theme tokens", () => {
    expect(appStyles).toContain("--app-sidebar-width: 272px")
    expect(appStyles).toContain("--conversation-top-bar-height: 66px")
    expect(appStyles).toMatch(/:root\s*\{[^}]*--sidebar:\s*#f7f8fa;/u)
    expectThemeColor("light", "--app-sidebar", "--ls-sidebar", "#f7f8fa")
    expectThemeColor("dark", "--app-canvas", "--ls-canvas", "#141414")
    expectThemeColor("dark", "--app-sidebar", "--ls-sidebar", "#202020")
  })

  it("uses a real ellipsis in progress copy", () => {
    expect(JSON.stringify(enUS)).not.toContain("...")
    expect(JSON.stringify(zhCN)).not.toContain("...")
    expect(enUS.automation.runNowLoading).toBe("Running automation…")
    expect(zhCN.conversation.inlineHtmlPreview.generating).toBe(
      "正在生成交互组件…"
    )
  })
})
