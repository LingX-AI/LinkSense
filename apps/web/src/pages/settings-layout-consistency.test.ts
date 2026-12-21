// @vitest-environment node

import appStyles from "@/index.css?raw"
import { describe, expect, it } from "vitest"

function cssRules(selector: string) {
  const escapedSelector = selector
    .trim()
    .split(/\s+/u)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
    .join("\\s+")
  return Array.from(
    appStyles.matchAll(
      new RegExp(`(?:^|\\n)\\s*${escapedSelector}\\s*\\{([^}]*)\\}`, "gu")
    )
  ).map((match) => match[1])
}

function lastCssRule(selector: string) {
  return cssRules(selector).at(-1)
}

function firstCssRule(selector: string) {
  return cssRules(selector)[0]
}

describe("settings center layout consistency", () => {
  it("uses the same 16px description-to-form spacing for personal settings", () => {
    for (const selector of [
      ".settings-form",
      ".personalization-instructions-form",
    ]) {
      expect(firstCssRule(selector)).toContain("margin-top: 16px;")
    }
  })

  it("lets the health section grid own spacing without legacy margins or title insets", () => {
    expect(firstCssRule(".health-summary")).not.toContain("margin-bottom")
    expect(firstCssRule(".docker-resource-section")).not.toContain(
      "padding-bottom"
    )
    expect(
      firstCssRule(".health-page .knowledge-section-heading")
    ).toBeUndefined()
    expect(
      firstCssRule(".docker-resource-section + .entity-list")
    ).toBeUndefined()
  })

  it("extends list row backgrounds through the card inset while preserving content alignment", () => {
    const rule = firstCssRule(".list-card-content > .entity-row")
    expect(rule).toContain("margin-inline: -16px;")
    expect(rule).toContain("padding-inline: 16px;")
  })

  it("uses a 16px gap without extra top padding between settings cards", () => {
    const rule = firstCssRule(
      '.settings-section + .settings-section[data-slot="settings-card"]'
    )
    expect(rule).toContain("margin-top: 16px;")
    expect(rule).toContain("padding-top: 0;")
  })

  it("excludes bordered settings cards from section divider backgrounds", () => {
    expect(
      firstCssRule(
        '.settings-section + .settings-section:not([data-slot="settings-card"])'
      )
    ).toContain(
      "background-image: linear-gradient(var(--app-divider), var(--app-divider));"
    )
    expect(
      cssRules(".settings-section + .settings-section").join("\n")
    ).not.toContain("background-image")
  })

  it("centers settings pages and keeps all administration pages at one width independent of the active tab", () => {
    expect(firstCssRule(":root")).toContain(
      "--app-settings-page-width: 1200px;"
    )
    for (const selector of [".settings-content", ".management-page"]) {
      expect(firstCssRule(selector)).toContain(
        "width: min(100%, var(--app-settings-page-width));"
      )
      expect(firstCssRule(selector)).toContain("margin-inline: auto;")
    }
    expect(firstCssRule(":root")).toContain(
      "--app-administration-page-width: 1440px;"
    )
    expect(firstCssRule(".settings-content-administration")).toContain(
      "--app-settings-page-width: var(--app-administration-page-width);"
    )
    expect(appStyles).not.toContain("data-content-width")
  })

  it("lets settings sections fill their shared page instead of imposing local widths", () => {
    for (const selector of [
      ".settings-section",
      ".settings-panel",
      ".settings-form",
      ".personalization-section",
      ".personalization-loading",
      ".channel-access-list",
      ".role-summary",
      ".role-permission-section",
    ]) {
      expect(firstCssRule(selector), selector).not.toMatch(/max-width:/u)
    }
  })

  it("uses one desktop and mobile inset for personal and administration pages", () => {
    const selector = ".settings-content :is(.settings-page, .management-page)"
    expect(firstCssRule(selector)).toContain("padding: 28px 28px 72px;")
    expect(lastCssRule(selector)).toContain("padding: 24px 16px 52px;")
  })

  it("keeps personal and administration page headers on the same rhythm", () => {
    expect(firstCssRule(".settings-page-header")).toContain(
      "margin-bottom: 24px;"
    )
    expect(firstCssRule(".management-header")).toContain("margin-bottom: 24px;")
  })

  it("uses the same section-title tier across setting page variants", () => {
    for (const selector of [
      ".settings-section h2",
      ".settings-panel h2",
      ".profile-section-heading h2",
    ]) {
      const rule = lastCssRule(selector)

      expect(rule).toContain("font-size: var(--app-ui-font-size);")
      expect(rule).toContain("font-weight: 600;")
      expect(rule).toContain("line-height: var(--app-line-20);")
    }
  })

  it("uses a 16px tab-to-content gap and prevents tab panels from overflowing", () => {
    expect(
      lastCssRule(
        '.settings-shell [data-slot="tabs"][data-orientation="horizontal"]'
      )
    ).toContain("gap: 16px;")
    expect(lastCssRule('.settings-shell [data-slot="tabs-content"]')).toContain(
      "min-width: 0;"
    )
  })

  it("aligns sidebar search and navigation rows to the same control height", () => {
    expect(lastCssRule(".settings-search-field input")).toContain(
      "height: var(--app-sidebar-row-height);"
    )
    expect(lastCssRule(".settings-navigation-link")).toContain(
      "min-height: var(--app-sidebar-row-height);"
    )
  })

  it("matches the account menu item padding and gap in settings navigation", () => {
    expect(firstCssRule(".settings-navigation-body")).toContain(
      "--app-sidebar-row-height: 32px;"
    )
    expect(firstCssRule(".settings-navigation-scroll")).toContain("gap: 4px;")
    expect(firstCssRule(".settings-navigation-group")).toContain("gap: 0;")
    expect(firstCssRule(".settings-navigation-group h2")).toContain(
      "min-height: 28px;"
    )
    expect(firstCssRule(".settings-navigation-group h2")).toContain(
      "padding: 4px 8px;"
    )
    expect(firstCssRule(".settings-navigation-group nav")).toContain("gap: 0;")
    expect(lastCssRule(".settings-navigation-link")).toContain(
      "padding: 6px 8px;"
    )
    expect(lastCssRule(".settings-navigation-link")).toContain("gap: 8px;")
  })

  it("keeps the settings controls fixed while only the navigation list scrolls", () => {
    expect(firstCssRule(".settings-sidebar")).toContain("overflow: hidden;")
    expect(firstCssRule(".settings-navigation-body")).toContain("height: 100%;")
    expect(firstCssRule(".settings-navigation-body")).toContain(
      "min-height: 0;"
    )
    expect(firstCssRule(".settings-navigation-header")).toContain("flex: none;")
    expect(firstCssRule(".settings-navigation-scroll")).toContain(
      "min-height: 0;"
    )
    expect(firstCssRule(".settings-navigation-scroll")).toContain("flex: 1;")
    expect(firstCssRule(".settings-navigation-scroll")).toContain(
      "overflow-y: auto;"
    )
  })

  it("lets the mobile drawer navigation fill its height without the old dropdown limit", () => {
    const navigationRules = cssRules(".settings-navigation-body").join("\n")
    expect(navigationRules).toContain("height: 100%;")
    expect(navigationRules).not.toContain("height: auto;")
    expect(navigationRules).not.toContain("max-height:")
    expect(
      firstCssRule('.settings-navigation-body[data-mobile-open="false"]')
    ).toBeUndefined()
  })
})
