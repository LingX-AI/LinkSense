import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"
import { supportedLocales } from "@linksense/shared"

import { bootstrapSchema } from "@/api/contracts"
import { AuthProvider } from "@/app/auth-context"
import { BootstrapContext } from "@/app/bootstrap-state"
import { telemetryMessages } from "@/features/admin/telemetry-messages"
import i18n from "@/i18n"
import { InitializePage } from "@/pages/initialize-page"

const bootstrap = bootstrapSchema.parse({
  initialized: false,
  system_name: "LinkSense",
  default_language: "zh-CN",
  initialization_credential_required: true,
  teams_sso: { status: "not_configured" },
  oidc: { status: "not_configured" },
})

const initializationResult = {
  user: {
    id: "00000000-0000-4000-8000-000000000001",
    email: "admin@example.com",
    name: "Administrator",
    avatar_object_key: null,
    role: "admin",
    status: "active",
    preferred_locale: "zh-CN",
    running_message_action: "queue",
    last_login_at: null,
    last_login_method: null,
    password_updated_at: "2026-09-01T08:00:00.000Z",
    created_at: "2026-09-01T08:00:00.000Z",
    updated_at: "2026-09-01T08:00:00.000Z",
  },
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

describe("InitializePage", () => {
  it.each(supportedLocales)(
    "marks all required initialization fields with red indicators in %s",
    async (locale) => {
      await i18n.changeLanguage(locale)
      renderPage()
      for (const id of [
        "initialization-credential",
        "admin-name",
        "admin-email",
        "admin-password",
        "admin-password-confirm",
      ]) {
        const label = document.querySelector(`label[for="${id}"]`)
        expect(label?.lastElementChild).toHaveTextContent("*")
        expect(label?.lastElementChild).toHaveClass("text-destructive")
        expect(label?.lastElementChild).toHaveAttribute("aria-hidden", "true")
      }
    }
  )

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN")
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it.each([...supportedLocales, "de-DE"] as const)(
    "shows the preselected choice and public links without a field preview in %s",
    async (locale) => {
      await i18n.changeLanguage(locale)
      renderPage(undefined, true)
      const selected = locale === "de-DE" ? "zh-CN" : locale
      const labels = telemetryMessages[selected]
      const language = selected === "zh-CN" ? "zh" : "en"
      const choice = screen.getByRole("checkbox", { name: labels.optIn })
      expect(choice).toBeChecked()
      expect(screen.queryByText(/linksense\.org/i)).not.toBeInTheDocument()
      expect(
        screen.queryByRole("button", { name: labels.preview })
      ).not.toBeInTheDocument()
      expect(screen.queryByText(labels.id)).not.toBeInTheDocument()
      for (const page of ["method", "privacy"] as const) {
        const link = screen.getByRole("link", { name: labels[page] })
        expect(link).toHaveAttribute("rel", "noopener noreferrer")
        expect(link).toHaveAttribute(
          "href",
          `https://linksense.org/stats/?lang=${language}&page=${page}`
        )
      }
    }
  )

  it.each([
    [undefined, false],
    [false, false],
    [true, false],
    [true, true],
  ] as const)(
    "submits the current choice only when supported (capability %s, enabled %s)",
    async (available, optIn) => {
      const request = vi.fn<typeof fetch>(async () =>
        json({ success: false, error_code: "VALIDATION_ERROR" }, 400)
      )
      vi.stubGlobal("fetch", request)
      const interaction = userEvent.setup()
      renderPage(undefined, available)
      const checkbox = screen.queryByRole("checkbox")
      if (available) {
        expect(checkbox).toHaveAccessibleName("参与 LinkSense 社区统计（可选）")
        expect(checkbox).toBeChecked()
        if (!optIn) await interaction.click(screen.getByRole("checkbox"))
        expect(request).not.toHaveBeenCalled()
      } else {
        expect(checkbox).toBeNull()
      }
      await fillValidInitializationForm(interaction)
      await interaction.click(
        screen.getByRole("button", { name: "创建管理员并继续" })
      )
      await screen.findByRole("alert")
      expect(request).toHaveBeenCalledTimes(1)
      const submitted = JSON.parse(String(request.mock.calls[0]?.[1]?.body))
      if (available) {
        expect(submitted.telemetry_opt_in).toBe(optIn)
        expect(checkbox).toHaveAttribute("aria-checked", String(optIn))
      } else {
        expect(submitted).not.toHaveProperty("telemetry_opt_in")
      }
    }
  )

  it("places the language selector at the page top right with the shared compact radius", () => {
    renderPage()
    const selector = screen.getByRole("combobox", { name: "界面语言" })
    expect(selector.closest("main")).toBeNull()
    expect(selector.parentElement).toHaveClass("justify-end", "shrink-0")
    expect(selector.closest(".account-access-theme")).toBeInTheDocument()
    expect(selector).toHaveClass("rounded-md")
    expect(selector).not.toHaveClass("rounded-lg", "rounded-full")
  })

  it("reports every invalid field inline and focuses the first one", async () => {
    const interaction = userEvent.setup()
    renderPage()
    const attribution = screen.getByRole("link", {
      name: "Powered by LinkSense",
    }).parentElement
    expect(attribution).toHaveAttribute("data-placement", "page")
    expect(attribution).toHaveClass(
      "[--attribution-inset:18px]",
      "pb-[var(--attribution-inset)]"
    )

    await interaction.click(
      screen.getByRole("button", { name: "创建管理员并继续" })
    )

    const credential = screen.getByLabelText(/^一次性初始化凭据\s*\*?$/u)
    expect(credential).toHaveFocus()
    expect(credential).toHaveAttribute("aria-invalid", "true")
    expect(screen.getByRole("textbox", { name: "管理员姓名" })).toHaveAttribute(
      "aria-invalid",
      "true"
    )
    expect(screen.getByRole("textbox", { name: "邮箱" })).toHaveAttribute(
      "aria-invalid",
      "true"
    )
    expect(screen.getByLabelText(/^新密码\s*\*?$/u)).toHaveAttribute(
      "aria-invalid",
      "true"
    )
    expect(screen.getByLabelText(/^确认新密码\s*\*?$/u)).toHaveAttribute(
      "aria-invalid",
      "true"
    )
  })

  it("initializes with a two-category password and accepts the returned user projection", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), window.location.origin).pathname
      if (path === "/api/v1/system/initialize") {
        return json(
          {
            success: true,
            data: initializationResult,
          },
          201
        )
      }
      if (path === "/api/v1/system/bootstrap") {
        return json({
          success: true,
          data: {
            initialized: true,
            system_name: "LinkSense",
            default_language: "zh-CN",
          },
        })
      }
      throw new Error(`Unexpected request: ${path}`)
    })
    vi.stubGlobal("fetch", fetchMock)
    const interaction = userEvent.setup()
    renderPage()

    await interaction.type(
      screen.getByLabelText(/^一次性初始化凭据\s*\*?$/u),
      "initialization-credential"
    )
    await interaction.type(
      screen.getByRole("textbox", { name: "管理员姓名" }),
      "Administrator"
    )
    await interaction.type(
      screen.getByRole("textbox", { name: "邮箱" }),
      "admin@example.com"
    )
    await interaction.type(
      screen.getByLabelText(/^新密码\s*\*?$/u),
      "example7"
    )
    await interaction.type(
      screen.getByLabelText(/^确认新密码\s*\*?$/u),
      "example7"
    )
    await interaction.click(
      screen.getByRole("button", { name: "创建管理员并继续" })
    )

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  })

  it("refreshes a fresh uninitialized bootstrap cache after creating the administrator", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 15_000 },
        mutations: { retry: false },
      },
    })
    queryClient.setQueryData(["system", "bootstrap"], bootstrap)
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), window.location.origin).pathname
      if (path === "/api/v1/system/initialize") {
        return json({ success: true, data: initializationResult }, 201)
      }
      if (path === "/api/v1/system/bootstrap") {
        return json({
          success: true,
          data: { ...bootstrap, initialized: true },
        })
      }
      throw new Error(`Unexpected request: ${path}`)
    })
    vi.stubGlobal("fetch", fetchMock)
    const interaction = userEvent.setup()
    renderPage(queryClient)
    await fillValidInitializationForm(interaction)

    await interaction.click(
      screen.getByRole("button", { name: "创建管理员并继续" })
    )

    await vi.waitFor(() =>
      expect(queryClient.getQueryData(["system", "bootstrap"])).toMatchObject({
        initialized: true,
      })
    )
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("preserves the administrator fields when initialization fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({ success: false, error_code: "INTERNAL_ERROR" }, 500)
      )
    )
    const interaction = userEvent.setup()
    renderPage()
    await fillValidInitializationForm(interaction)

    await interaction.click(
      screen.getByRole("button", { name: "创建管理员并继续" })
    )

    expect(await screen.findByRole("alert")).toHaveTextContent(
      i18n.t("errors.unknown")
    )
    expect(screen.getByRole("textbox", { name: "管理员姓名" })).toHaveValue(
      "Administrator"
    )
    expect(screen.getByRole("textbox", { name: "邮箱" })).toHaveValue(
      "admin@example.com"
    )
    expect(screen.getByLabelText(/^新密码\s*\*?$/u)).toHaveValue("Password1!")
    expect(screen.getByLabelText(/^确认新密码\s*\*?$/u)).toHaveValue(
      "Password1!"
    )
  })

  it("replaces an in-flight pre-initialization bootstrap read with a fresh successful read", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    queryClient.setQueryData(["system", "bootstrap"], bootstrap)
    let previousReadAborted = false
    const previousRead = queryClient
      .fetchQuery({
        queryKey: ["system", "bootstrap"],
        queryFn: ({ signal }) =>
          new Promise<typeof bootstrap>((resolve) => {
            signal.addEventListener("abort", () => {
              previousReadAborted = true
              resolve(bootstrap)
            })
          }),
      })
      .catch(() => undefined)
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), window.location.origin).pathname
      if (path === "/api/v1/system/initialize") {
        return json({ success: true, data: initializationResult }, 201)
      }
      if (path === "/api/v1/system/bootstrap") {
        return json({
          success: true,
          data: { ...bootstrap, initialized: true },
        })
      }
      throw new Error(`Unexpected request: ${path}`)
    })
    vi.stubGlobal("fetch", fetchMock)
    const interaction = userEvent.setup()
    renderPage(queryClient)
    await fillValidInitializationForm(interaction)

    await interaction.click(
      screen.getByRole("button", { name: "创建管理员并继续" })
    )

    try {
      await vi.waitFor(() =>
        expect(queryClient.getQueryData(["system", "bootstrap"])).toMatchObject(
          {
            initialized: true,
          }
        )
      )
      expect(previousReadAborted).toBe(true)
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      await queryClient.cancelQueries({ queryKey: ["system", "bootstrap"] })
      await previousRead
    }
  })
})

async function fillValidInitializationForm(
  interaction: ReturnType<typeof userEvent.setup>
) {
  await interaction.type(
    screen.getByLabelText(/^一次性初始化凭据\s*\*?$/u),
    "initialization-credential"
  )
  await interaction.type(
    screen.getByRole("textbox", { name: "管理员姓名" }),
    "Administrator"
  )
  await interaction.type(
    screen.getByRole("textbox", { name: "邮箱" }),
    "admin@example.com"
  )
  await interaction.type(screen.getByLabelText(/^新密码\s*\*?$/u), "Password1!")
  await interaction.type(
    screen.getByLabelText(/^确认新密码\s*\*?$/u),
    "Password1!"
  )
}

function renderPage(
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  }),
  telemetryAvailable?: boolean
) {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <BootstrapContext.Provider
          value={{
            bootstrap: {
              ...bootstrap,
              telemetry_available: telemetryAvailable,
            },
            isLoading: false,
            error: null,
            refetch: vi.fn(),
          }}
        >
          <AuthProvider>
            <InitializePage />
          </AuthProvider>
        </BootstrapContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>
  )
}
