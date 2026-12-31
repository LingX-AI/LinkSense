import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import { selectAiHarnessSchema, type AiHarnessKind } from "@linksense/shared"
import { beginLoginSession } from "@/api/session"
import { telemetryFixture } from "@/features/admin/telemetry-fixture"
import i18n from "@/i18n"
import {
  authenticationSession,
  installApiMock,
  json,
  renderApp,
  setupApplicationTests,
} from "@/test/application/fixture"

function installSetupApi(
  options: {
    fresh?: boolean
    selected?: AiHarnessKind
    role?: "admin" | "user"
    locked?: boolean
    noModel?: boolean
    loginFails?: boolean
    download?: boolean
    telemetry?: boolean
  } = {}
) {
  const { fetchMock } = installApiMock({
    userOverride: { role: options.role ?? "admin" },
    refreshFails: options.fresh,
  })
  let initialized = !options.fresh
  let required = true
  let selected = options.selected ?? null
  const downloaded = new Set<AiHarnessKind>()
  const prepare = vi
    .fn<(input: unknown) => Promise<Response>>()
    .mockImplementation(async (input) => {
      downloaded.add((input as { harness: AiHarnessKind }).harness)
      return json({ success: true, data: { status: "ready" } })
    })
  const verify = vi.fn(async (body: unknown) => {
    expect(body).toEqual({ harness: selected, expected_revision: 2 })
    required = false
    return json({ success: true, data: { completed: true } })
  })
  const save = vi.fn(async (body: unknown) => {
    selected = selectAiHarnessSchema.parse(body).harness
    return settings()
  })
  const settings = () => {
    const available =
      options.download && !selected
        ? [...downloaded, "ai-sdk"]
        : ["codex", "pi", "dsh", "claude", "ai-sdk"]
    const downloadable =
      options.download && !selected
        ? (["codex", "pi", "dsh", "claude"] as AiHarnessKind[]).filter(
            (harness) => !downloaded.has(harness)
          )
        : []
    return json({
      success: true,
      data: {
        effective: selected ?? "codex",
        selected,
        selection_required: !selected,
        available,
        ...(downloadable.length > 0 ? { downloadable } : {}),
      },
    })
  }
  const reads: string[] = []
  const withdraw = vi.fn((body: unknown) => {
    expect(body).toEqual({ action: "disable", expected_revision: 1 })
    return json({ success: true, data: { ...telemetryFixture, revision: 2 } })
  })
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), window.location.origin).pathname
      reads.push(path)
      if (path === "/api/v1/system/bootstrap")
        return json({
          success: true,
          data: {
            initialized,
            telemetry_available: options.telemetry,
            initial_setup_required: initialized && required,
            default_ai_harness_selection_required: initialized && !selected,
            ai_harness: selected ?? "codex",
          },
        })
      if (path === "/api/v1/system/initialize") {
        initialized = true
        const { user } = authenticationSession("unused", "zh-CN", undefined)
        return json({ success: true, data: { user } }, 201)
      }
      if (path === "/api/v1/auth/login" && options.loginFails)
        return json(
          { success: false, error_code: "AUTH_INVALID_CREDENTIALS" },
          401
        )
      if (path === "/api/v1/admin/telemetry" && options.telemetry) {
        if (init?.method === "PATCH")
          return withdraw(JSON.parse(String(init.body)))
        return json({
          success: true,
          data: { ...telemetryFixture, enabled: true, status: "pending" },
        })
      }
      if (path === "/api/v1/admin/ai-harness-settings/prepare")
        return prepare(JSON.parse(String(init?.body)))
      if (path === "/api/v1/admin/ai-harness-settings")
        return init?.method === "PUT"
          ? save(JSON.parse(String(init.body)))
          : settings()
      if (path === "/api/v1/admin/model-provider-settings") {
        const response = await fetchMock(input, init)
        const { data } = await response.json()
        return json({
          success: true,
          data: {
            ...data,
            management_enabled: !options.locked,
            ...(options.noModel && {
              configured: false,
              providers: [],
              default_model: null,
            }),
          },
        })
      }
      if (
        path === "/api/v1/admin/initial-setup/complete" &&
        init?.method === "POST"
      )
        return verify(JSON.parse(String(init.body)))
      return fetchMock(input, init)
    }
  )
  return { reads, save, verify, prepare, withdraw }
}

const complete = async () => {
  const button = await screen.findByRole("button", {
    name: "测试连接并完成设置",
  })
  await waitFor(() => expect(button).toBeEnabled())
  return button
}
const agentStep = () => screen.findByRole("button", { name: "继续配置模型" })
const downloadAgent = () => screen.getByRole("button", { name: "下载 Agent" })

describe("first administrator setup", () => {
  setupApplicationTests()

  it("allows withdrawal after a failed model check without completing setup", async () => {
    const { verify, withdraw } = installSetupApi({
      selected: "codex",
      telemetry: true,
    })
    verify.mockResolvedValueOnce(
      json(
        { success: false, error_code: "MODEL_PROVIDER_CONNECTION_FAILED" },
        400
      )
    )
    const user = userEvent.setup()
    renderApp("/initial-setup")
    await user.click(await complete())
    expect(await screen.findByRole("alert")).toBeVisible()
    await user.click(screen.getByRole("button", { name: "撤回授权" }))
    expect(
      await screen.findByText(i18n.t("telemetry.status.off"))
    ).toBeVisible()
    expect(withdraw).toHaveBeenCalledTimes(1)
    expect(await complete()).toBeEnabled()
    expect(verify).toHaveBeenCalledTimes(1)
  })

  it("starts from the preselected durable Codex default without requiring an Agent selection step", async () => {
    const { save, verify } = installSetupApi({ selected: "codex" })
    const user = userEvent.setup()
    renderApp("/initial-setup")

    expect(
      await screen.findByRole("button", { name: "返回选择 Agent" })
    ).toBeVisible()
    expect(screen.queryByRole("radio")).toBeNull()
    expect(save).not.toHaveBeenCalled()

    await user.click(await complete())
    expect(verify).toHaveBeenCalledExactlyOnceWith({
      harness: "codex",
      expected_revision: 2,
    })
    expect(save).not.toHaveBeenCalled()
  })

  it("allows switching away from the preselected durable Codex default during initial setup", async () => {
    const { save, verify } = installSetupApi({ selected: "codex" })
    const user = userEvent.setup()
    renderApp("/initial-setup")

    await user.click(
      await screen.findByRole("button", { name: "返回选择 Agent" })
    )
    expect(await screen.findByRole("radio", { name: "Codex" })).toBeChecked()
    await user.click(screen.getByRole("radio", { name: "Pi" }))
    await user.click(await agentStep())

    expect(save).toHaveBeenCalledExactlyOnceWith({ harness: "pi" })
    await user.click(await complete())
    expect(verify).toHaveBeenCalledExactlyOnceWith({
      harness: "pi",
      expected_revision: 2,
    })
  })

  it("waits for the chosen package to pass verification before saving, with an explicit retry", async () => {
    const { prepare, save } = installSetupApi({ download: true })
    prepare.mockResolvedValueOnce(
      json({
        success: true,
        data: { status: "failed", error: "invalid_signature" },
      })
    )
    const user = userEvent.setup()
    renderApp("/initial-setup")
    await user.click(await screen.findByRole("radio", { name: "Pi" }))
    expect(
      screen.getByText(i18n.t("admin.aiHarness.downloadNotice"))
    ).toBeVisible()
    await user.click(downloadAgent())
    expect(await screen.findByRole("alert")).toBeVisible()
    expect(screen.getByRole("alert")).toHaveTextContent(
      i18n.t("admin.agentRuntime.errors.invalid_signature")
    )
    expect(save).not.toHaveBeenCalled()
    expect(prepare).toHaveBeenCalledExactlyOnceWith({
      harness: "pi",
      start: true,
    })
    await user.click(downloadAgent())
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
    const next = await agentStep()
    await waitFor(() => expect(next).toBeEnabled())
    await user.click(next)
    await complete()
    expect(save).toHaveBeenCalledExactlyOnceWith({ harness: "pi" })
  })

  it("verifies the Claude package before saving and requires a configured chat model", async () => {
    const { prepare, save, verify } = installSetupApi({ download: true, noModel: true })
    const user = userEvent.setup()
    renderApp("/initial-setup")
    const claude = await screen.findByRole("radio", { name: "Claude Agent" })
    expect(claude).toHaveAccessibleDescription(i18n.t("admin.aiHarness.claudeTasks"))
    await user.click(claude)
    const guidance = i18n.t("admin.aiHarness.claudeModel")
    expect(screen.getByText(guidance)).toBeVisible()
    await user.click(downloadAgent())
    await waitFor(() => expect(screen.queryByRole("button", { name: "下载 Agent" })).toBeNull())
    await user.click(await agentStep())
    expect(await screen.findByRole("button", { name: "测试连接并完成设置" })).toBeDisabled()
    expect(screen.getByText(guidance)).toBeVisible()
    expect(prepare).toHaveBeenCalledExactlyOnceWith({ harness: "claude", start: true })
    expect(save).toHaveBeenCalledExactlyOnceWith({ harness: "claude" })
    expect(verify).not.toHaveBeenCalled()
  })

  it("polls an in-progress download without starting it twice", async () => {
    const { prepare, save } = installSetupApi({ download: true })
    prepare.mockResolvedValueOnce(
      json({ success: true, data: { status: "preparing" } })
    )
    const user = userEvent.setup()
    renderApp("/initial-setup")
    await user.click(await screen.findByRole("radio", { name: "Pi" }))
    await user.click(downloadAgent())
    expect(save).not.toHaveBeenCalled()
    await waitFor(() => expect(prepare).toHaveBeenCalledTimes(2), {
      timeout: 5000,
    })
    expect(save).not.toHaveBeenCalled()
    const next = await agentStep()
    await waitFor(() => expect(next).toBeEnabled())
    await user.click(next)
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(prepare.mock.calls).toEqual([
      [{ harness: "pi", start: true }],
      [{ harness: "pi", start: false }],
    ])
  })

  it.each([false, true])(
    "creates the administrator and continues through password sign-in (fallback %s)",
    async (loginFails) => {
      const { reads } = installSetupApi({ fresh: true, loginFails })
      renderApp("/initialize")
      const user = userEvent.setup()
      await user.type(
        await screen.findByRole("textbox", { name: "管理员姓名" }),
        "Administrator"
      )
      await user.type(
        screen.getByRole("textbox", { name: "邮箱" }),
        "lin@example.com"
      )
      await user.type(screen.getByLabelText(/^新密码\s*\*?$/u), "Password1!")
      await user.type(
        screen.getByLabelText(/^确认新密码\s*\*?$/u),
        "Password1!"
      )
      await user.click(screen.getByRole("button", { name: "创建管理员并继续" }))
      if (loginFails) {
        expect(
          await screen.findByRole("button", { name: "登录" })
        ).toBeVisible()
        expect(reads).not.toContain("/api/v1/admin/ai-harness-settings")
      } else {
        expect(await agentStep()).toBeDisabled()
        expect(
          screen.getByRole("radio", { name: "DeepSeek Harness" })
        ).toBeVisible()
        expect(reads).not.toContain("/api/v1/admin/model-provider-settings")
      }
      expect(
        reads.filter((path) => path === "/api/v1/auth/login")
      ).toHaveLength(1)
      expect(JSON.stringify(window.localStorage)).not.toContain("Password1!")
    }
  )

  it("requires an available Agent, retains it on failure, tests only the saved model and enters a new task after success", async () => {
    const { save, verify } = installSetupApi()
    save.mockResolvedValueOnce(
      json({ success: false, error_code: "RUNNER_UNAVAILABLE" }, 503)
    )
    verify.mockResolvedValueOnce(
      json(
        { success: false, error_code: "MODEL_PROVIDER_CONNECTION_FAILED" },
        400
      )
    )
    const user = userEvent.setup()
    renderApp("/admin/users")
    expect(await agentStep()).toBeDisabled()
    await user.click(screen.getByRole("radio", { name: "Pi" }))
    await user.click(await agentStep())
    expect(await screen.findByRole("alert")).toBeVisible()
    expect(screen.getByRole("radio", { name: "Pi" })).toBeChecked()
    await user.click(await agentStep())
    await complete()
    await user.click(screen.getByRole("button", { name: "返回选择 Agent" }))
    expect(screen.getByRole("radio", { name: "Pi" })).toBeChecked()
    await user.click(await agentStep())
    expect(save).toHaveBeenCalledTimes(2)
    await user.click(await complete())
    expect(await screen.findByRole("alert")).toHaveTextContent(
      i18n.t("errors.modelProvider.connectionFailed")
    )
    expect(verify).toHaveBeenCalledExactlyOnceWith({
      harness: "pi",
      expected_revision: 2,
    })
    await user.click(await complete())
    expect(
      await screen.findByRole("textbox", { name: "任务输入框" })
    ).toBeVisible()
    expect(verify).toHaveBeenCalledTimes(2)
  })

  it.each([true, false])(
    "resumes at the saved Agent and blocks completion without a model (locked %s)",
    async (locked) => {
      const { verify } = installSetupApi({
        selected: "dsh",
        locked,
        noModel: true,
      })
      renderApp("/conversations/new")
      const add = await screen.findByRole("button", {
        name: i18n.t("admin.modelProvider.addProvider"),
      })
      expect(
        screen.getByRole("button", { name: "测试连接并完成设置" })
      ).toBeDisabled()
      if (locked) expect(add).toBeDisabled()
      else expect(add).toBeEnabled()
      expect(verify).not.toHaveBeenCalled()
    }
  )

  it("allows a preconfigured model with management disabled and ignores a response belonging to a previous login", async () => {
    const { verify } = installSetupApi({ selected: "codex", locked: true })
    let resolve!: (response: Response) => void
    verify.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done
        })
    )
    renderApp("/initial-setup")
    const user = userEvent.setup()
    await user.click(await complete())
    await waitFor(() => expect(verify).toHaveBeenCalledOnce())
    beginLoginSession("sign-out")
    resolve(json({ success: true, data: { completed: true } }))
    expect(await complete()).toBeEnabled()
    expect(
      screen.queryByRole("textbox", { name: "任务输入框" })
    ).not.toBeInTheDocument()
  })

  it("shows only a wait message and sign-out to non-administrators", async () => {
    const { reads } = installSetupApi({ role: "user" })
    const user = userEvent.setup()
    renderApp("/admin/default-agent")
    expect(await screen.findByText(i18n.t("initialize.waiting"))).toBeVisible()
    expect(screen.getByRole("button", { name: "退出登录" })).toBeEnabled()
    expect(
      reads.filter((path) => path.startsWith("/api/v1/admin/"))
    ).toHaveLength(0)
    await user.click(screen.getByRole("button", { name: "退出登录" }))
    const dialog = await screen.findByRole("dialog", { name: "退出登录？" })
    expect(reads).not.toContain("/api/v1/auth/logout")
    await user.click(within(dialog).getByRole("button", { name: "退出登录" }))
    expect(
      await screen.findByRole("heading", { name: "登录 LinkSense" })
    ).toBeVisible()
    expect(reads.filter((path) => path === "/api/v1/auth/logout")).toHaveLength(1)
  })

  it("skips setup on an upgrade without the new marker", async () => {
    const { requests } = installApiMock()
    renderApp("/initial-setup")
    expect(
      await screen.findByRole("textbox", { name: "任务输入框" })
    ).toBeVisible()
    expect(
      requests.some(({ path }) => path.includes("ai-harness-settings"))
    ).toBe(false)
  })
})
