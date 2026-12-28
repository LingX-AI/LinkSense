import {
  agentRuntimeActionSchema,
  type AgentRuntimeAction,
  type AgentRuntimeStatus,
} from "@linksense/shared"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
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

import { bootstrapSchema } from "@/api/contracts"
import { setAccessToken } from "@/api/session"
import { BootstrapContext } from "@/app/bootstrap-state"
import i18n from "@/i18n"
import { pendingResponse } from "@/test/pending-response"
import { agentRuntimeFixture as installed } from "./agent-runtime-fixture"
import { DefaultAgentSettingsPage } from "./default-agent-settings"

const latest = {
  version: "1.1.0",
  published_at: "2026-12-14T12:00:00.000Z",
  notes: "Update runtime. <script>unsafe()</script>",
  components: {
    ...installed.current.components,
    adapters: {
      ...installed.current.components.adapters,
      claude: "2.0.8",
      "ai-sdk": "1.0.8",
    },
    runtimes: {
      ...installed.current.components.runtimes,
      pi: "1.10.0",
      claude: "2.1.353",
      "ai-sdk": "7.1.15",
    },
  },
}
const updated = { version: latest.version, components: latest.components }
const completed: AgentRuntimeStatus = {
  ...installed,
  current: updated,
  previous: installed.current,
  history: [
    { action: "install", version: latest.version, at: latest.published_at },
  ],
}
function envelope(data: unknown) {
  return new Response(JSON.stringify({ success: true, data }), {
    headers: { "content-type": "application/json" },
  })
}

const harnessSettings = {
  effective: "codex",
  selected: "codex",
  available: ["codex", "pi", "dsh", "ai-sdk"],
  selection_required: false,
}

function renderRuntime(
  handle: (action?: AgentRuntimeAction) => Response | Promise<Response>,
  discover: () => Response | Promise<Response> = () => envelope(harnessSettings)
) {
  const requests: AgentRuntimeAction[] = []
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url).endsWith("/admin/ai-harness-settings")) return discover()
    if (String(url) !== "/api/v1/admin/agent-runtime")
      throw new Error("Unexpected request")
    if (init?.method !== "POST") return handle()
    const action = agentRuntimeActionSchema.parse(JSON.parse(String(init.body)))
    requests.push(action)
    return handle(action)
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <BootstrapContext.Provider
          value={{
            bootstrap: bootstrapSchema.parse({
              ai_harness: "codex",
              default_ai_harness_selection_required: false,
            }),
            isLoading: false,
            error: null,
            refetch: () => undefined,
          }}
        >
          <DefaultAgentSettingsPage />
        </BootstrapContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>
  )
  return requests
}

describe("Agent runtime updates", () => {
  beforeEach(async () => {
    setAccessToken("settings-access-token")
    await i18n.changeLanguage("zh-CN")
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("shows the saved default Agent while runtime availability is still being checked", async () => {
    const discovery = pendingResponse()
    renderRuntime(
      () => envelope(installed),
      () => discovery.promise
    )

    try {
      const codex = await screen.findByRole("radio", { name: "Codex" })
      expect(codex).toBeChecked()
      expect(screen.getByText(i18n.t("admin.aiHarness.current"))).toBeVisible()
      expect(screen.getByRole("radiogroup")).toHaveAttribute(
        "aria-busy",
        "true"
      )
      expect(
        screen.getByRole("button", { name: i18n.t("admin.aiHarness.save") })
      ).toBeDisabled()
      expect(
        screen.queryByText(i18n.t("admin.aiHarness.noneAvailable"))
      ).not.toBeInTheDocument()
    } finally {
      discovery.resolve(envelope(harnessSettings))
    }

    await waitFor(() =>
      expect(screen.getByRole("radiogroup")).not.toHaveAttribute("aria-busy")
    )
    await userEvent.setup().click(screen.getByRole("radio", { name: "Pi" }))
    expect(
      screen.getByRole("button", { name: i18n.t("admin.aiHarness.save") })
    ).toBeEnabled()
  })

  it("moves the checkmark with the pending choice while the saved Agent keeps its badge", async () => {
    renderRuntime(() => envelope(installed))
    const user = userEvent.setup()
    const codex = await screen.findByRole("radio", { name: "Codex" })
    const pi = screen.getByRole("radio", { name: "Pi" })
    const deepSeek = screen.getByRole("radio", { name: "DeepSeek Harness" })
    const group = screen.getByRole("radiogroup")
    const claude = screen.getByRole("radio", { name: "Claude Agent" })
    const aiSdk = screen.getByRole("radio", { name: "AI SDK" })
    expect(within(group).getAllByRole("radio")).toHaveLength(5)
    expect(aiSdk).toBeEnabled()
    expect(claude).toHaveAttribute("aria-disabled", "true")
    await user.click(claude)
    expect(claude).not.toBeChecked()
    expect(claude).toHaveAccessibleDescription(i18n.t("admin.aiHarness.unavailable"))

    function expectChecked(agent: HTMLElement) {
      expect(agent).toBeChecked()
      expect(group.querySelectorAll(".lucide-check")).toHaveLength(1)
      expect(agent.querySelector(".lucide-check")).toBeVisible()
    }

    expectChecked(codex)
    await user.click(screen.getByText("Pi"))
    expectChecked(pi)
    await user.keyboard("{ArrowRight}")
    expectChecked(deepSeek)
    expect(screen.getByText("当前默认 Agent").closest("label")).toContainElement(
      codex
    )
  })

  it("keeps Agent selection usable during an independent runtime failure and shows versions in read-only deployments", async () => {
    let initial = true
    renderRuntime(() => {
      if (initial) {
        initial = false
        return new Response(null, { status: 503 })
      }
      return envelope({ ...installed, supported: false })
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole("radio", { name: "Pi" }))
    expect(screen.getByRole("button", { name: "保存默认 Agent" })).toBeEnabled()
    await user.click(await screen.findByRole("button", { name: "重试" }))
    expect(
      await screen.findByText(i18n.t("admin.agentRuntime.readOnly"))
    ).toBeVisible()
    expect(
      screen.getByRole("radio", { name: "Pi" })
    ).toHaveAccessibleDescription(/1\.9\.0/)
    expect(screen.getByRole("radio", { name: "Pi" })).toBeChecked()
    expect(screen.queryByRole("switch")).toBeNull()
    expect(screen.queryByRole("button", { name: "立即检查" })).toBeNull()
  })

  it("checks on demand, shows only changed components, and follows a background update to completion", async () => {
    let started = false
    const requests = renderRuntime((action) => {
      if (action?.action === "check") return envelope({ ...installed, latest })
      if (action?.action === "install") {
        started = true
        return envelope({
          ...installed,
          latest,
          phase: "downloading",
          target: updated,
        })
      }
      return envelope(started ? completed : installed)
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole("button", { name: "立即检查" }))
    await user.click(await screen.findByRole("button", { name: "查看更新" }))
    expect(screen.getByText(latest.notes)).toBeVisible()
    expect(document.querySelector("script")).toBeNull()
    const table = within(screen.getByRole("table"))
    expect(table.getByRole("rowheader", { name: "Pi" })).toBeVisible()
    expect(table.queryByRole("rowheader", { name: "DeepSeek Harness" })).toBeNull()
    expect(table.getByText("1.10.0")).toBeVisible()
    expect(table.getByRole("rowheader", { name: "Claude Agent" })).toBeVisible()
    expect(table.getByText("2.1.353")).toBeVisible()
    expect(table.getByText("@ai-sdk/harness-claude-code")).toBeVisible()
    expect(table.getByText("2.0.8")).toBeVisible()
    expect(table.getByRole("rowheader", { name: "AI SDK" })).toBeVisible()
    expect(table.getByText("7.1.15")).toBeVisible()
    expect(table.getByText("@ai-sdk/harness-ai-sdk")).toBeVisible()
    expect(table.getByText("1.0.8")).toBeVisible()
    await user.click(
      screen.getByRole("button", { name: i18n.t("admin.agentRuntime.install") })
    )
    expect(
      await screen.findByText(
        i18n.t("admin.agentRuntime.phase.downloading", { version: "1.1.0" })
      )
    ).toBeVisible()
    expect(screen.getByRole("button", { name: "立即检查" })).toBeDisabled()
    expect(requests).toEqual([
      { action: "check" },
      { action: "install", version: "1.1.0" },
    ])
    await waitFor(
      () =>
        expect(
          screen.getByRole("radio", { name: "Pi" })
        ).toHaveAccessibleDescription(/1\.10\.0/),
      { timeout: 4000 }
    )
    expect(screen.getByRole("button", { name: "立即检查" })).toBeEnabled()
  })

  it("saves both preferences and turns off automatic installation when checks stop", async () => {
    const requests = renderRuntime((action) =>
      envelope(
        action?.action === "preferences"
          ? {
              ...installed,
              auto_check: action.auto_check,
              auto_install: action.auto_install,
            }
          : installed
      )
    )
    const user = userEvent.setup()
    const automatic = await screen.findByRole("switch", {
      name: i18n.t("admin.agentRuntime.autoInstall"),
    })
    const check = screen.getByRole("switch", {
      name: i18n.t("admin.agentRuntime.autoCheck"),
    })
    expect(check).toBeChecked()
    expect(automatic).not.toBeChecked()
    await user.click(automatic)
    await waitFor(() => expect(automatic).toBeChecked())
    await user.click(check)
    await waitFor(() => expect(check).not.toBeChecked())
    expect(automatic).not.toBeChecked()
    expect(automatic).toHaveAttribute("aria-disabled", "true")
    expect(requests).toEqual([
      { action: "preferences", auto_check: true, auto_install: true },
      { action: "preferences", auto_check: false, auto_install: false },
    ])
  })

  it("reports workers waiting to switch and blocks overlapping actions", async () => {
    const requests = renderRuntime(() =>
      envelope({
        ...completed,
        phase: "draining",
        remaining_workers: 2,
        target: updated,
        error: "drain_failed",
      })
    )
    expect(
      await screen.findByText(
        i18n.t("admin.agentRuntime.phase.draining", {
          version: latest.version,
          remaining: 2,
        })
      )
    ).toBeVisible()
    expect(screen.getByRole("alert")).toHaveTextContent(
      i18n.t("admin.agentRuntime.errors.drain_failed")
    )
    expect(screen.getByRole("button", { name: "立即检查" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "回退到 1.0.0" })).toBeDisabled()
    expect(requests).toEqual([])
  })

  it("requires confirmation before rolling back to the compatible version and preserves the history", async () => {
    const requests = renderRuntime((action) =>
      envelope(
        action
          ? {
              ...installed,
              history: [
                {
                  action: "rollback",
                  version: "1.0.0",
                  at: latest.published_at,
                },
                ...completed.history,
              ],
            }
          : completed
      )
    )
    const user = userEvent.setup()
    const rollback = await screen.findByRole("button", { name: "回退到 1.0.0" })
    await user.click(rollback)
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "取消",
      })
    )
    expect(requests).toEqual([])
    await user.click(rollback)
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "确认回退",
      })
    )
    await waitFor(() =>
      expect(requests).toEqual([{ action: "rollback", version: "1.0.0" }])
    )
    await user.click(screen.getByRole("button", { name: "更新记录" }))
    expect(await screen.findByText("已回退到 1.0.0")).toBeVisible()
    expect(screen.getByText("已更新到 1.1.0")).toBeVisible()
  })

  it("refreshes the target after a conflicting install instead of retrying it", async () => {
    let anotherAdminStarted = false
    const requests = renderRuntime((action) => {
      if (action?.action === "install") {
        anotherAdminStarted = true
        return new Response(
          JSON.stringify({ success: false, error_code: "CONFLICT" }),
          {
            status: 409,
            headers: { "content-type": "application/json" },
          }
        )
      }
      if (anotherAdminStarted)
        return envelope({ ...installed, phase: "verifying", target: updated })
      return envelope({ ...installed, latest })
    })
    const user = userEvent.setup()
    await user.click(
      await screen.findByRole("button", {
        name: i18n.t("admin.agentRuntime.install"),
      })
    )
    expect(
      await screen.findByText(
        i18n.t("admin.agentRuntime.phase.verifying", {
          version: latest.version,
        })
      )
    ).toBeVisible()
    expect(screen.getByRole("alert")).toHaveTextContent(
      i18n.t("errors.conflict")
    )
    expect(
      screen.queryByRole("button", {
        name: i18n.t("admin.agentRuntime.install"),
      })
    ).toBeNull()
    expect(requests).toEqual([{ action: "install", version: "1.1.0" }])
  })

  it("explains a rejected signature and lets the administrator check again", async () => {
    renderRuntime((action) =>
      envelope(
        action
          ? installed
          : { ...installed, phase: "failed", error: "invalid_signature" }
      )
    )
    const user = userEvent.setup()
    expect(await screen.findByRole("alert")).toHaveTextContent(
      i18n.t("admin.agentRuntime.errors.invalid_signature")
    )
    await user.click(screen.getByRole("button", { name: "立即检查" }))
    expect(await screen.findByText("已是最新版")).toBeVisible()
    expect(screen.queryByRole("alert")).toBeNull()
  })
})
