import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"

import type { BootstrapStatus } from "@/api/contracts"
import { setAccessToken } from "@/api/session"
import { BootstrapContext } from "@/app/bootstrap-state"
import i18n, { supportedLanguages, type SupportedLanguage } from "@/i18n"
import { formatDateTime } from "@/i18n/date"
import { AdminPages } from "@/pages/admin-pages"
import {
  expectRequiredLabel,
  formLabelPattern,
} from "@/features/admin/required-field-label.test-helper"

const checkedAt = "2026-07-11T08:43:00.000Z"
const healthStatus = {
  status: "unavailable",
  overall_status: "unavailable",
  readiness: "unready",
  checked_at: checkedAt,
  running_turn_count: 1,
  app_server_process_count: 2,
  concurrency_limit: 5,
  disk_usage: {
    status: "available",
    checked_at: checkedAt,
    total_bytes: 3 * 1024 ** 3,
    refreshing: false,
    categories: [
      { key: "user_data", used_bytes: 2 * 1024 ** 3, status: "available" },
      { key: "file_storage", used_bytes: 1024 ** 3, status: "available" },
    ],
  },
  docker_resource_usage: {
    status: "available",
    checked_at: checkedAt,
    reason_code: null,
    services: [
      {
        key: "api",
        service_type: "compose",
        status: "available",
        container_count: 2,
        running_container_count: 2,
        cpu_used_cores: 0.55,
        cpu_limit_cores: 4,
        cpu_limit_status: "limited",
        cpu_limit_usage_percent: 13.75,
        cpu_sampled_container_count: 2,
        memory_used_bytes: 256 * 1024 * 1024,
        memory_limit_bytes: 1024 * 1024 * 1024,
        memory_percent: 25,
        pids: 42,
        state: "running",
      },
      {
        key: "worker_pool",
        service_type: "worker_pool",
        status: "not_observed",
        container_count: 0,
        running_container_count: 0,
        cpu_used_cores: null,
        cpu_limit_cores: null,
        cpu_limit_status: "unavailable",
        cpu_limit_usage_percent: null,
        cpu_sampled_container_count: 0,
        memory_used_bytes: null,
        memory_limit_bytes: null,
        memory_percent: null,
        pids: null,
        state: null,
      },
    ],
  },
  components: {
    api: { status: "available", checked_at: checkedAt, reason_code: null },
    database: { status: "available", checked_at: checkedAt, reason_code: null },
    running_turn_capacity: {
      status: "available",
      checked_at: checkedAt,
      reason_code: null,
    },
    running_turn_recovery: {
      status: "not_observed",
      checked_at: checkedAt,
      reason_code: "RUNNING_TURN_RECOVERY_NOT_OBSERVED",
    },
    runner: { status: "available", checked_at: checkedAt, reason_code: null },
    workspace: {
      status: "available",
      checked_at: checkedAt,
      reason_code: null,
    },
    document_parsing: {
      status: "available",
      checked_at: checkedAt,
      reason_code: null,
    },
    knowledge_search_and_indexing: {
      status: "available",
      checked_at: checkedAt,
      reason_code: null,
    },
    rerank: {
      status: "unavailable",
      checked_at: checkedAt,
      reason_code: "RERANK_UNAVAILABLE",
    },
    minio: {
      status: "unavailable",
      checked_at: checkedAt,
      reason_code: "MINIO_UNAVAILABLE",
    },
    codex_app_server: {
      status: "available",
      checked_at: checkedAt,
      reason_code: null,
    },
    codex_home: {
      status: "available",
      checked_at: checkedAt,
      reason_code: null,
    },
    codex_home_root: {
      status: "available",
      checked_at: checkedAt,
      reason_code: null,
    },
  },
}

function renderHealth(options: { knowledgeEnabled?: boolean } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const bootstrap = {
    initialized: true,
    knowledge: { enabled: options.knowledgeEnabled ?? true },
  } as unknown as BootstrapStatus
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <BootstrapContext.Provider
          value={{
            bootstrap,
            isLoading: false,
            error: null,
            refetch: () => undefined,
          }}
        >
          <AdminPages page="health" />
        </BootstrapContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>
  )
}

function envelope(data: unknown) {
  return new Response(JSON.stringify({ success: true, data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })
}

describe("administrator health page", () => {
  beforeEach(() => {
    setAccessToken("health-access-token")
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = new URL(String(input), window.location.origin).pathname
        return Promise.resolve(
          envelope(
            path.endsWith("/admin/knowledge-maintenance/rebuild-all")
              ? null
              : healthStatus
          )
        )
      })
    )
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it("hides knowledge maintenance card and skips maintenance requests in Core", async () => {
    const calls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = new URL(String(input), window.location.origin).pathname
        calls.push(path)
        if (path.endsWith("/admin/knowledge-maintenance/rebuild-all")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                statusCode: 404,
                error: "Not Found",
                message: "Not Found",
              }),
              {
                status: 404,
                headers: { "content-type": "application/json" },
              }
            )
          )
        }
        return Promise.resolve(envelope(healthStatus))
      })
    )
    renderHealth({ knowledgeEnabled: false })
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="health-sections"]')
      ).not.toBeNull()
    )
    expect(
      screen.queryByRole("region", {
        name: i18n.t("health.knowledgeRebuild.title"),
      })
    ).toBeNull()
    expect(
      calls.some((p) =>
        p.endsWith("/admin/knowledge-maintenance/rebuild-all")
      )
    ).toBe(false)
    expect(screen.queryByText(i18n.t("errors.invalidResponse"))).toBeNull()
  })

  it("shows knowledge maintenance card and loads maintenance status when enabled", async () => {
    const calls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = new URL(String(input), window.location.origin).pathname
        calls.push(path)
        return Promise.resolve(envelope(healthStatus))
      })
    )
    renderHealth({ knowledgeEnabled: true })
    await screen.findByRole("region", {
      name: i18n.t("health.knowledgeRebuild.title"),
    })
    await waitFor(() =>
      expect(
        calls.some((p) =>
          p.endsWith("/admin/knowledge-maintenance/rebuild-all")
        )
      ).toBe(true)
    )
  })

  it.each([
    {
      language: "zh-CN",
      title: "系统健康状态",
      description: "只读查看 LinkSense 服务与受控目录的健康摘要。",
      overall: "总体状态",
      unavailable: "不可用",
      componentHealthy: "正常",
      resourceAvailable: "已观测",
      api: "API 服务",
      database: "数据库",
      runner: "Runner",
      workspace: "工作区根目录",
      capacity: "运行中 turn 容量",
      recovery: "运行中 turn 恢复",
      notObserved: "尚未观测",
      processes: "app-server 子进程",
      parsing: "知识库文档解析",
      search: "知识库检索与索引",
      rerank: "知识库检索结果重排",
      rerankReason: "检索结果重排不可用，请检查重排模型配置和服务状态。",
      resources: "服务资源占用",
      apiResource: "API 容器",
      workerResource: "Runner worker 池",
      cpuValue: "0.55 / 4 核 · 13.8%",
      memoryValue: "256 MB / 1 GB",
      containers: "2 / 2 个容器运行中",
      refresh: "刷新",
      hidden: ["MinIO", "Codex app-server", "CODEX_HOME 根目录"],
    },
    {
      language: "en-US",
      title: "System health",
      description:
        "Read-only summary of LinkSense services and managed directories.",
      overall: "Overall status",
      unavailable: "Unavailable",
      componentHealthy: "Healthy",
      resourceAvailable: "Observed",
      api: "API service",
      database: "Database",
      runner: "Runner",
      workspace: "Workspace root",
      capacity: "Running-turn capacity",
      recovery: "Running-turn recovery",
      notObserved: "Not observed",
      processes: "app-server processes",
      parsing: "Knowledge document parsing",
      search: "Knowledge search and indexing",
      rerank: "Knowledge result reranking",
      rerankReason:
        "Result reranking is unavailable. Check the reranking model configuration and service.",
      resources: "Service resource usage",
      apiResource: "API container",
      workerResource: "Runner worker pool",
      cpuValue: "0.55 / 4 vCPU · 13.8%",
      memoryValue: "256 MB / 1 GB",
      containers: "2 / 2 containers running",
      refresh: "Refresh",
      hidden: ["MinIO", "Codex app-server", "CODEX_HOME root"],
    },
  ] satisfies Array<{
    language: SupportedLanguage
    title: string
    description: string
    overall: string
    unavailable: string
    componentHealthy: string
    resourceAvailable: string
    api: string
    database: string
    runner: string
    workspace: string
    capacity: string
    recovery: string
    notObserved: string
    processes: string
    parsing: string
    search: string
    rerank: string
    rerankReason: string
    resources: string
    apiResource: string
    workerResource: string
    cpuValue: string
    memoryValue: string
    containers: string
    refresh: string
    hidden: string[]
  }>)(
    "hides internal infrastructure rows in $language while preserving the backend overall status",
    async ({
      language,
      title,
      description,
      overall,
      unavailable,
      componentHealthy,
      resourceAvailable,
      api,
      database,
      runner,
      workspace,
      capacity,
      recovery,
      notObserved,
      processes,
      parsing,
      search,
      rerank,
      rerankReason,
      resources,
      apiResource,
      workerResource,
      cpuValue,
      memoryValue,
      containers,
      refresh,
      hidden,
    }) => {
      await i18n.changeLanguage(language)
      renderHealth()

      expect(await screen.findByRole("heading", { name: title })).toBeVisible()
      expect(screen.getByRole("banner").closest(".health-page")).not.toBeNull()
      expect(screen.getByText(description)).toBeVisible()
      const refreshButton = screen.getByRole("button", { name: refresh })
      expect(refreshButton).toHaveClass("size-8")
      expect(refreshButton).toHaveClass("hover:bg-hover")
      expect(refreshButton).not.toHaveClass("bg-secondary")
      expect(refreshButton).not.toHaveTextContent(refresh)
      expect(refreshButton.querySelector("svg")).toBeInTheDocument()
      const apiHeading = await screen.findByRole("heading", { name: api })
      expect(apiHeading).toBeVisible()
      const componentCard = apiHeading.closest('[data-slot="card"]')
      expect(componentCard).toHaveClass("rounded-card", "border")
      const healthSections = componentCard?.parentElement
      expect(healthSections).toHaveAttribute("data-slot", "health-sections")
      expect(healthSections).toHaveClass("grid", "gap-6")
      const rebuildSection = healthSections?.querySelector(
        'section[aria-labelledby="knowledge-maintenance-title"]'
      )
      expect(rebuildSection).toHaveClass("grid", "gap-4")
      expect(
        rebuildSection?.querySelector('[data-slot="settings-section-header"]')
      ).not.toBeNull()
      expect(rebuildSection?.previousElementSibling).toBe(componentCard)
      expect(componentCard).toContainElement(
        screen.getByRole("heading", { name: database })
      )
      expect(
        componentCard?.querySelectorAll('[data-slot="separator"]').length
      ).toBeGreaterThan(0)
      expect(
        within(apiHeading.parentElement!).getByText(componentHealthy)
      ).toBeVisible()
      expect(screen.getByRole("heading", { name: database })).toBeVisible()
      expect(screen.getByRole("heading", { name: runner })).toBeVisible()
      expect(screen.getByRole("heading", { name: workspace })).toBeVisible()
      expect(screen.getByRole("heading", { name: capacity })).toBeVisible()
      expect(screen.getByRole("heading", { name: recovery })).toBeVisible()
      const notObservedBadges = screen.getAllByText(notObserved)
      expect(notObservedBadges.length).toBeGreaterThan(0)
      expect(notObservedBadges[0]!).toBeVisible()
      expect(screen.getByText(processes)).toBeVisible()
      expect(screen.getByRole("heading", { name: parsing })).toBeVisible()
      expect(
        screen.queryByRole("heading", {
          name: i18n.t("health.components.embedding_model"),
        })
      ).not.toBeInTheDocument()
      expect(screen.getByRole("heading", { name: search })).toBeVisible()
      expect(screen.getByRole("heading", { name: rerank })).toBeVisible()
      expect(screen.getByText(rerankReason)).toBeVisible()
      const resourceHeading = screen.getByRole("heading", { name: resources })
      expect(resourceHeading).toBeVisible()
      expect(
        within(resourceHeading.parentElement!).getByText(resourceAvailable)
      ).toBeVisible()
      expect(screen.getByRole("heading", { name: apiResource })).toBeVisible()
      expect(
        screen.getByRole("heading", { name: workerResource })
      ).toBeVisible()
      expect(screen.getByText(cpuValue)).toBeVisible()
      expect(screen.getByText(memoryValue)).toBeVisible()
      expect(screen.getByText(containers)).toBeVisible()
      expect(
        within(screen.getByLabelText(formLabelPattern(overall))).getByText(
          unavailable
        )
      ).toBeVisible()

      for (const hiddenLabel of hidden) {
        expect(
          screen.queryByText(hiddenLabel, { selector: "h2", exact: true })
        ).not.toBeInTheDocument()
      }
    }
  )

  it.each([
    ["available", null, "可用", "检查正常。"],
    [
      "not_configured",
      "KNOWLEDGE_MODEL_NOT_CONFIGURED",
      "未配置",
      "要创建和检索知识库，请在「模型设置」中选择嵌入模型。",
    ],
    [
      "unavailable",
      "KNOWLEDGE_EMBEDDING_UNAVAILABLE",
      "不可用",
      "嵌入模型不可用，请检查模型配置和服务状态。",
    ],
    [
      "unavailable",
      "EMBEDDING_DIMENSION_MISMATCH",
      "不可用",
      "嵌入模型输出维度与 Elasticsearch 向量索引维度不匹配",
    ],
  ] as const)(
    "shows the embedding model status and original probe time for %s (%s)",
    async (status, reasonCode, badge, message) => {
      await i18n.changeLanguage("zh-CN")
      const probedAt = "2026-07-11T08:42:00.000Z"
      vi.stubGlobal("fetch", async () =>
        envelope({
          ...healthStatus,
          components: {
            embedding_model: {
              status,
              checked_at: probedAt,
              reason_code: reasonCode,
            },
          },
        })
      )
      renderHealth()

      const heading = await screen.findByRole("heading", {
        name: "知识库嵌入模型",
      })
      const row = heading.closest("article")
      expect(row?.querySelector('[data-slot="badge"]')?.textContent).toBe(badge)
      expect(row).toHaveTextContent(message)
      expect(row).toHaveTextContent(formatDateTime(probedAt, "zh-CN"))
    }
  )

  it.each(supportedLanguages)(
    "localizes embedding diagnostics in %s with Chinese fallback",
    (lng) => {
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      if (lng !== "zh-CN") fallback.removeResourceBundle(lng, "translation")
      for (const key of [
        "health.components.embedding_model",
        "health.reasons.embedding_model_not_configured",
        "health.reasons.embedding_model_unavailable",
      ]) {
        const message = i18n.getResource(lng, "translation", key)
        expect(message, key).toBeTypeOf("string")
        const chinese = i18n.t(key, { lng: "zh-CN" })
        if (lng !== "zh-CN") expect(message, key).not.toBe(chinese)
        expect(fallback.t(key, { lng })).toBe(chinese)
      }
    }
  )

  it("shows the other health information immediately and adds disk usage after its background sample completes", async () => {
    await i18n.changeLanguage("zh-CN")
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        envelope({
          ...healthStatus,
          disk_usage: {
            status: "collecting",
            total_bytes: null,
            checked_at: null,
            refreshing: true,
            categories: [],
          },
        })
      )
      .mockImplementation(() => Promise.resolve(envelope(healthStatus)))
    vi.stubGlobal("fetch", fetchMock)
    renderHealth()
    expect(
      await screen.findByRole("heading", { name: "API 容器" })
    ).toBeVisible()
    expect(screen.getByText("并发上限")).toBeVisible()
    expect(
      screen.queryByRole("group", { name: "磁盘占用" })
    ).not.toBeInTheDocument()
    const refresh = screen.getByRole("button", { name: "刷新" })
    await userEvent.click(refresh)
    expect(await screen.findByRole("group", { name: "磁盘占用" })).toBeVisible()
    expect(
      within(screen.getByRole("group", { name: "磁盘占用" })).getByText("3 GB")
    ).toBeVisible()
  })

  it("uses the share of the CPU limit for the meter value and pressure level", async () => {
    await i18n.changeLanguage("zh-CN")
    const [observedService, unobservedService] =
      healthStatus.docker_resource_usage.services
    if (!observedService || !unobservedService) {
      throw new Error("Expected docker resource fixtures")
    }
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          envelope({
            ...healthStatus,
            docker_resource_usage: {
              ...healthStatus.docker_resource_usage,
              services: [
                observedService,
                {
                  ...observedService,
                  key: "runner",
                  cpu_used_cores: 2.6,
                  cpu_limit_usage_percent: 65,
                },
                {
                  ...observedService,
                  key: "web",
                  cpu_used_cores: 3.52,
                  cpu_limit_usage_percent: 88,
                },
                {
                  ...observedService,
                  key: "postgres",
                  cpu_used_cores: 4,
                  cpu_limit_usage_percent: 100,
                },
                {
                  ...observedService,
                  key: "redis",
                  cpu_used_cores: 0,
                  cpu_limit_cores: 0.5,
                  cpu_limit_usage_percent: 0,
                },
                unobservedService,
              ],
            },
          })
        )
      )
    )

    renderHealth()

    const api = await screen.findByRole("progressbar", {
      name: "CPU 0.55 / 4 核 · 13.8%",
    })
    expect(api).toHaveAttribute("data-usage-level", "low")
    expect(api).toHaveAttribute("aria-valuenow", "13.75")
    for (const [value, level, percent] of [
      ["2.6 / 4 核 · 65%", "medium", "65"],
      ["3.52 / 4 核 · 88%", "high", "88"],
      ["4 / 4 核 · 100%", "high", "100"],
      ["0 / 0.5 核 · 0%", "low", "0"],
    ]) {
      const meter = screen.getByRole("progressbar", { name: `CPU ${value}` })
      expect(meter).toHaveAttribute("data-usage-level", level)
      expect(meter).toHaveAttribute("aria-valuenow", percent)
    }
    const unobserved = screen.getByRole("progressbar", { name: "CPU —" })
    expect(unobserved).toHaveAttribute("data-usage-level", "unknown")
    expect(unobserved).not.toHaveAttribute("aria-valuenow")
  })

  it("shows CPU cores without a percentage when the limit or samples are incomplete", async () => {
    await i18n.changeLanguage("zh-CN")
    const observedService = healthStatus.docker_resource_usage.services[0]
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        envelope({
          ...healthStatus,
          docker_resource_usage: {
            ...healthStatus.docker_resource_usage,
            services: [
              {
                ...observedService,
                cpu_limit_cores: null,
                cpu_limit_status: "unlimited",
                cpu_limit_usage_percent: null,
              },
              {
                ...observedService,
                key: "runner",
                cpu_limit_cores: null,
                cpu_limit_status: "unavailable",
                cpu_limit_usage_percent: null,
              },
              {
                ...observedService,
                key: "worker_pool",
                service_type: "worker_pool",
                container_count: 5,
                running_container_count: 5,
                cpu_sampled_container_count: 3,
                cpu_limit_usage_percent: null,
              },
              {
                ...observedService,
                key: "postgres",
                container_count: 1,
                running_container_count: 1,
                cpu_used_cores: null,
                cpu_sampled_container_count: 0,
                cpu_limit_usage_percent: null,
              },
            ],
          },
        })
      )
    )

    renderHealth()

    for (const display of [
      "0.55 核 · 未设上限",
      "0.55 核 · 上限未知",
      "0.55 核 · 已采样 3/5",
      "— · 已采样 0/1",
    ]) {
      const meter = await screen.findByRole("progressbar", {
        name: `CPU ${display}`,
      })
      expect(meter).toHaveAttribute("data-usage-level", "unknown")
      expect(meter).not.toHaveAttribute("aria-valuenow")
    }
  })

  it.each([
    {
      language: "zh-CN" as const,
      title: "访问连接安全",
      message:
        "当前使用 HTTP，登录信息、任务内容和文件在传输过程中不会被加密。核心功能可以继续使用；通过公网访问前请配置 HTTPS。",
    },
    {
      language: "en-US" as const,
      title: "Connection security",
      message:
        "This site is using HTTP, so sign-in details, conversations, and files are not encrypted in transit. Core features remain available; configure HTTPS before exposing it to the internet.",
    },
  ])(
    "shows the HTTP transport warning in $language",
    async ({ language, title, message }) => {
      await i18n.changeLanguage(language)
      vi.stubGlobal(
        "fetch",
        vi.fn(() =>
          Promise.resolve(
            envelope({
              ...healthStatus,
              components: {
                ...healthStatus.components,
                public_url: {
                  status: "warning",
                  checked_at: checkedAt,
                  reason_code: "PUBLIC_URL_INSECURE",
                },
              },
            })
          )
        )
      )

      renderHealth()

      expect(await screen.findByRole("heading", { name: title })).toBeVisible()
      expect(screen.getByText(message)).toBeVisible()
      expect(
        screen.getByText(language === "zh-CN" ? "警告" : "Warning")
      ).toBeVisible()
    }
  )

  it.each([
    {
      language: "zh-CN" as const,
      message:
        "嵌入模型输出维度与 Elasticsearch 向量索引维度不匹配，请修正配置并手动重建向量索引。",
    },
    {
      language: "en-US" as const,
      message:
        "The embedding output dimension does not match the Elasticsearch vector-index dimension. Correct the configuration and manually rebuild the vector index.",
    },
  ])(
    "shows the explicit embedding dimension mismatch reason in $language",
    async ({ language, message }) => {
      await i18n.changeLanguage(language)
      vi.stubGlobal(
        "fetch",
        vi.fn(() =>
          Promise.resolve(
            envelope({
              ...healthStatus,
              components: {
                ...healthStatus.components,
                knowledge_search_and_indexing: {
                  status: "unavailable",
                  checked_at: checkedAt,
                  reason_code: "EMBEDDING_DIMENSION_MISMATCH",
                  summary: "Generic dependency failure",
                },
              },
            })
          )
        )
      )

      renderHealth()

      expect(await screen.findByText(message)).toBeVisible()
      expect(
        screen.queryByText("Generic dependency failure")
      ).not.toBeInTheDocument()
    }
  )

  it("requires a reason and confirms the fixed deployment-wide rebuild scope", async () => {
    await i18n.changeLanguage("zh-CN")
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), window.location.origin).pathname
      if (path.endsWith("/admin/knowledge-maintenance/rebuild-all")) {
        return Promise.resolve(
          envelope(
            init?.method === "POST"
              ? {
                  id: "rebuild-all-1",
                  status: "pending",
                  current_stage: "queued",
                  total_count: 0,
                  succeeded_count: 0,
                  failed_count: 0,
                  stable_error_code: null,
                }
              : null
          )
        )
      }
      return Promise.resolve(envelope(healthStatus))
    })
    vi.stubGlobal("fetch", fetchMock)
    const interaction = userEvent.setup()
    renderHealth()

    await interaction.click(
      await screen.findByRole("button", { name: "发起全量重建" })
    )
    expect(
      screen.getByText(/固定覆盖全部未删除文档，包括已归档知识库/)
    ).toBeVisible()
    expect(
      screen.getByText(/不会删除原始文件、Docling 解析结果或解析内容/)
    ).toBeVisible()

    const confirm = screen.getByRole("button", {
      name: "确认并开始重建",
    })
    expect(confirm).toBeDisabled()
    expectRequiredLabel(screen.getByRole("textbox", { name: "操作原因" }))
    await interaction.type(
      screen.getByLabelText(formLabelPattern("操作原因")),
      "嵌入模型已更换"
    )
    expect(confirm).toBeEnabled()
    await interaction.click(confirm)

    const request = fetchMock.mock.calls.find(([input, init]) => {
      const path = new URL(String(input), window.location.origin).pathname
      return (
        path.endsWith("/admin/knowledge-maintenance/rebuild-all") &&
        init?.method === "POST"
      )
    })
    expect(request).toBeDefined()
    expect(JSON.parse(String(request?.[1]?.body))).toEqual({
      reason: "嵌入模型已更换",
      confirmed: true,
    })
  })

  it("shows cleanup stage details and confirms a bounded bulk retry", async () => {
    await i18n.changeLanguage("zh-CN")
    const failedHealth = {
      ...healthStatus,
      cleanup_failure_summary: { total: 1, requires_attention: true },
      cleanup_failures: [
        {
          id: "database-runtime-01900000-0000-7000-8000-000000000099",
          conversation_id: "01900000-0000-7000-8000-000000000001",
          resource_type: "workspace",
          status: "failed",
          cleanup_stage: "stop_runtime",
          failed_at: checkedAt,
          reason_code: "CLEANUP_RUNTIME_ACTIVE",
          attempts_made: 8,
          max_attempts: 8,
        },
      ],
    }
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      void init
      const path = new URL(String(input), window.location.origin).pathname
      if (path.endsWith("/admin/health/cleanup/retry-all")) {
        return Promise.resolve(
          envelope({
            code: "CLEANUP_BULK_RETRY_REQUESTED",
            requested_count: 1,
            rejected_count: 0,
          })
        )
      }
      return Promise.resolve(
        envelope(
          path.endsWith("/admin/knowledge-maintenance/rebuild-all")
            ? null
            : failedHealth
        )
      )
    })
    vi.stubGlobal("fetch", fetchMock)
    const interaction = userEvent.setup()
    renderHealth()

    expect(await screen.findByText("已尝试 8 / 8 次")).toBeVisible()
    const cleanupSection = screen
      .getByRole("button", { name: "全部重试" })
      .closest("section")
    expect(cleanupSection).toHaveClass("grid", "gap-4")
    expect(cleanupSection?.parentElement).toHaveClass("grid", "gap-6")
    expect(cleanupSection?.nextElementSibling).toHaveAttribute(
      "aria-labelledby",
      "knowledge-maintenance-title"
    )
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === "P" &&
          element.textContent ===
            "正在安全结束目标任务运行 · 目标任务仍在运行，已保护其资源"
      )
    ).toBeVisible()
    await interaction.click(screen.getByRole("button", { name: "全部重试" }))
    expect(screen.getByText(/正在使用的目标任务会自动延后/)).toBeVisible()
    await interaction.click(screen.getByRole("button", { name: "全部重试" }))

    const request = fetchMock.mock.calls.find(([input, init]) => {
      const path = new URL(String(input), window.location.origin).pathname
      return (
        path.endsWith("/admin/health/cleanup/retry-all") &&
        init?.method === "POST"
      )
    })
    expect(request).toBeDefined()
    expect(JSON.parse(String(request?.[1]?.body))).toEqual({ confirmed: true })
  })
})
