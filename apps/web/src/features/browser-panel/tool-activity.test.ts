// @vitest-environment node
import { describe, expect, it } from "vitest"

import type { NativeCodexItem } from "@/api/contracts"
import { isManagedBrowserCommandItem } from "./tool-activity"

function commandItem(
  command: string | undefined,
  actions: { command?: string }[] = []
): NativeCodexItem {
  return {
    type: "commandExecution",
    id: "command-1",
    status: "inProgress",
    commandActions: actions.map((action) => ({
      type: "unknown" as const,
      ...(action.command ? { command: action.command } : {}),
    })),
    ...(command ? { command } : {}),
  }
}

describe("managed browser command activity", () => {
  it.each([
    "linksense-browser open https://example.test/",
    "cd /tmp && linksense-browser goto https://example.test/",
  ])("recognizes the managed browser command %s", (command) => {
    expect(isManagedBrowserCommandItem(commandItem(command))).toBe(true)
  })

  it("recognizes the command inside a parsed command action", () => {
    expect(
      isManagedBrowserCommandItem(
        commandItem(undefined, [
          { command: "ls" },
          { command: "linksense-browser snapshot" },
        ])
      )
    ).toBe(true)
  })

  it.each([
    "command -v linksense-browser",
    "linksense-browser --help",
    "linksense-browser-helper open",
    "npm run build",
  ])("ignores %s", (command) => {
    expect(isManagedBrowserCommandItem(commandItem(command))).toBe(false)
  })

  it.each([
    ["linksense_managed_browser", "run_browser_command", "inProgress", true],
    ["linksense_managed_browser", "run_browser_command", "completed", true],
    ["linksense_managed_browser", "other_tool", "inProgress", false],
    ["user_other", "run_browser_command", "inProgress", false],
    ["linksense_core", "browser_use", "inProgress", false],
  ] as const)(
    "matches %s/%s (%s) only when it drives the managed browser",
    (server, tool, status, expected) => {
      expect(
        isManagedBrowserCommandItem({
          type: "mcpToolCall",
          id: "tool-1",
          server,
          tool,
          status,
        })
      ).toBe(expected)
    }
  )
})
