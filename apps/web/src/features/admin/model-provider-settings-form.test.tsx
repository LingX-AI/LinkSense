import {
  expectRequiredLabel,
  formLabelPattern,
} from "@/features/admin/required-field-label.test-helper"
import { updateModelProviderSettingsSchema } from "@linksense/shared"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ModelProviderSettings } from "@/api/contracts"
import { ModelProviderSettingsFormHarness } from "./model-provider-settings-form.test-helper"
import i18n, { supportedLanguages } from "@/i18n"

async function expandAdvanced(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getByRole("button", { name: i18n.t("modelSetup.advanced") })
  )
}

const settings: ModelProviderSettings = {
  management_enabled: true,
  configured: true,
  revision: 3,
  providers: [
    {
      id: "provider-1",
      name: "Primary",
      provider: "openai_compatible",
      provider_project: null,
      provider_location: null,
      base_url: "https://models.example.test/v1",
      protocol_mode: "native_responses",
      api_key_configured: true,
      models: [
        {
          id: "model-a",
          display_name: "Model A",
          kind: "chat",
          enabled: true,
          input_price_per_million: "0",
          cached_input_price_per_million: "0",
          output_price_per_million: "0",
          supports_image_input: false,
          context_window: null,
          supported_reasoning_efforts: ["medium"],
          default_reasoning_effort: "medium",
        },
      ],
    },
  ],
  default_model: "model-a",
  memory_extraction_model: null,
  title_model: "model-a",
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function renderModels(value = settings) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={queryClient}>
      <ModelProviderSettingsFormHarness settings={value} />
    </QueryClientProvider>
  )
  return queryClient
}

function settingsWithExtraChannel(name: string): ModelProviderSettings {
  const [primary] = settings.providers
  if (!primary) throw new Error("Missing fixture")
  return {
    ...settings,
    providers: [
      { ...primary, id: "provider-extra", name, models: [] },
      primary,
    ],
  }
}

function installSaveMock(initial = settings, detectContext = false) {
  let saved = initial
  const requests: Array<Record<string, unknown>> = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init?: RequestInit) => {
      if (String(url).endsWith("/discover"))
        return new Response(
          JSON.stringify({
            success: true,
            data: { status: "supported", models: [], truncated: false },
          }),
          { headers: { "content-type": "application/json" } }
        )
      const input = updateModelProviderSettingsSchema.parse(
        JSON.parse(String(init?.body))
      )
      requests.push(input)
      saved = {
        ...saved,
        configured: true,
        revision: saved.revision + 1,
        default_model: input.default_model,
        title_model: input.title_model ?? input.default_model,
        memory_extraction_model: input.memory_extraction_model ?? null,
        providers: input.providers.map((provider) => {
          const { api_key: apiKey, ...connection } = provider
          return {
            ...connection,
            name: provider.name ?? null,
            protocol_mode: provider.protocol_mode ?? "native_responses",
            api_key_configured:
              Boolean(apiKey) ||
              saved.providers.some(
                (previous) =>
                  previous.id === provider.id && previous.api_key_configured
              ),
            models: provider.models.map((model) =>
              model.kind === "chat" && detectContext
                ? { ...model, context_window: model.context_window ?? 150000 }
                : model
            ),
          }
        }),
      }
      return new Response(
        JSON.stringify({
          success: true,
          data: { code: "SYSTEM_SETTINGS_UPDATED", settings: saved },
        }),
        { headers: { "content-type": "application/json" } }
      )
    })
  )
  return requests
}

describe("ModelProviderSettingsForm", () => {
  it.each(supportedLanguages)(
    "creates and saves a channel over ordinary HTTP in %s without changing existing channels",
    async (language) => {
      const getRandomValues = vi.fn(crypto.getRandomValues.bind(crypto))
      vi.stubGlobal("crypto", { getRandomValues })
      await i18n.changeLanguage(language)
      const requests = installSaveMock()
      renderModels()
      const user = userEvent.setup()

      await user.click(
        screen.getByRole("button", {
          name: i18n.t("admin.modelProvider.addProvider"),
        })
      )
      const dialog = screen.getByRole("dialog", {
        name: i18n.t("admin.modelProvider.addProvider"),
      })
      const channelName = "Local network channel"
      await user.type(
        within(dialog).getByRole("textbox", {
          name: formLabelPattern(i18n.t("admin.modelProvider.providerName")),
        }),
        channelName
      )
      await user.type(
        within(dialog).getByRole("textbox", {
          name: formLabelPattern(i18n.t("admin.modelProvider.baseUrl")),
        }),
        "https://models.example.test/v1"
      )
      await user.type(
        within(dialog).getByLabelText(formLabelPattern("API_KEY")),
        "synthetic-http-regression-key"
      )
      await user.click(
        within(dialog).getByRole("button", {
          name: i18n.t("admin.modelProvider.saveProvider", {
            name: channelName,
          }),
        })
      )

      await waitFor(() => expect(requests).toHaveLength(1))
      const saved = updateModelProviderSettingsSchema.parse(requests[0])
      expect(saved.expected_revision).toBe(settings.revision)
      expect(saved.providers[0]?.id).toBe(settings.providers[0]?.id)
      expect(saved.default_model).toBe(settings.default_model)
      expect(saved.providers[1]?.id).toMatch(
        /^provider-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
      )
      expect(saved.providers[1]?.name).toBe(channelName)
      expect(getRandomValues).toHaveBeenCalled()
      await waitFor(() => expect(dialog).not.toBeInTheDocument())
    }
  )

  it.each([true, false])(
    "requires a default model only when conversation models exist (%s)",
    (hasModels) => {
      renderModels(
        hasModels
          ? settings
          : {
              ...settings,
              default_model: null,
              title_model: null,
              providers: settings.providers.map((provider) => ({
                ...provider,
                models: [],
              })),
            }
      )
      if (!hasModels) {
        expect(
          screen.queryByRole("combobox", {
            name: i18n.t("admin.modelProvider.defaultModel"),
          })
        ).not.toBeInTheDocument()
        return
      }
      expectRequiredLabel(
        screen.getByRole("combobox", {
          name: i18n.t("admin.modelProvider.defaultModel"),
        }),
        hasModels
      )
      for (const key of ["titleModel", "memoryExtractionModel"]) {
        expectRequiredLabel(
          screen.getByRole("combobox", {
            name: i18n.t(`admin.modelProvider.${key}`),
          }),
          false
        )
      }
    }
  )

  it.each(["zh-CN", "en-US", "de-DE"])(
    "saves and clears the extraction model in %s",
    async (language) => {
      await i18n.changeLanguage(language)
      const requests = installSaveMock()
      renderModels()
      const user = userEvent.setup()
      const label = i18n.t("admin.modelProvider.memoryExtractionModel")
      const save = i18n.t("admin.modelProvider.saveModelSelections")
      expect(screen.getByRole("combobox", { name: label })).toHaveTextContent(
        i18n.t("admin.modelProvider.memoryUseTaskModel")
      )
      await user.click(screen.getByRole("combobox", { name: label }))
      await user.click(await screen.findByRole("option", { name: "Model A" }))
      await user.click(screen.getByRole("button", { name: save }))
      await waitFor(() =>
        expect(requests[0]).toMatchObject({
          memory_extraction_model: "model-a",
        })
      )
      await waitFor(() =>
        expect(screen.getByRole("button", { name: save })).toBeDisabled()
      )
      await user.click(screen.getByRole("combobox", { name: label }))
      await user.click(
        await screen.findByRole("option", {
          name: i18n.t("admin.modelProvider.memoryUseTaskModel"),
        })
      )
      await user.click(screen.getByRole("button", { name: save }))
      await waitFor(() =>
        expect(requests[1]).toMatchObject({ memory_extraction_model: null })
      )
    }
  )

  beforeEach(async () => {
    await i18n.changeLanguage("en-US")
  })

  it("keeps channel actions immediately after the channel selector in the same control row", () => {
    renderModels()
    const selector = screen.getByRole("combobox", {
      name: i18n.t("admin.modelProvider.currentChannel"),
    })
    const add = screen.getByRole("button", { name: "Add model" })
    const more = screen.getByRole("button", { name: "Channel actions" })
    const row = selector.parentElement
    expect(row).toHaveClass("flex", "items-center")
    expect(row).toContainElement(add)
    expect(row).toContainElement(more)
    expect(
      selector.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      add.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(add.parentElement).toHaveClass("shrink-0")
  })

  it.each([
    {
      locale: "zh-CN",
      table: "模型列表",
      edit: "编辑模型 Model A",
      modelKind: "对话模型",
      apiKeyConfigured: true,
      channelSummary:
        "当前渠道通过 OpenAI 兼容 / vLLM 接入，已添加 1 个模型，且密钥已配置",
      priceUnit: "，价格单位为美元 / 百万 Token。",
      priceHeader: "输入 / 输入命中缓存 / 输出单价",
    },
    {
      locale: "en-US",
      table: "Models",
      edit: "Edit model Model A",
      modelKind: "Chat model",
      apiKeyConfigured: false,
      channelSummary:
        "This channel connects through OpenAI-compatible / vLLM and includes 1 model. No API key is configured yet",
      priceUnit: ". Prices are shown in USD / 1M tokens.",
      priceHeader: "Input / cached input / output price",
    },
    {
      locale: "de-DE",
      table: "模型列表",
      edit: "编辑模型 Model A",
      modelKind: "对话模型",
      apiKeyConfigured: true,
      channelSummary:
        "当前渠道通过 OpenAI 兼容 / vLLM 接入，已添加 1 个模型，且密钥已配置",
      priceUnit: "，价格单位为美元 / 百万 Token。",
      priceHeader: "输入 / 输入命中缓存 / 输出单价",
    },
  ])(
    "shows a compact catalog with $locale translations or fallback",
    async ({
      locale,
      table,
      edit,
      modelKind,
      apiKeyConfigured,
      channelSummary,
      priceUnit,
      priceHeader,
    }) => {
      await i18n.changeLanguage(locale)
      renderModels({
        ...settings,
        providers: settings.providers.map((provider) => ({
          ...provider,
          api_key_configured: apiKeyConfigured,
          models: provider.models.map((model) => ({
            ...model,
            input_price_per_million: "1.5",
            cached_input_price_per_million: "0.2",
            output_price_per_million: "4.5",
          })),
        })),
      })
      const catalog = screen.getByRole("table", { name: table })
      expect(catalog.parentElement).toHaveClass(
        "rounded-card",
        "border",
        "border-[color:var(--app-border)]",
        "bg-card"
      )
      expect(
        within(catalog).getByRole("columnheader", { name: priceHeader })
      ).toBeVisible()
      expect(
        within(catalog).getByRole("cell", { name: "1.5 / 0.2 / 4.5" })
      ).toBeVisible()
      const modelRow = within(catalog).getByRole("row", { name: "Model A" })
      expect(modelRow).toBeVisible()
      const modelKindBadge = within(modelRow)
        .getByText(modelKind)
        .closest('[data-slot="badge"]')
      expect(modelKindBadge).toHaveAttribute("data-variant", "ghost")
      expect(modelKindBadge).not.toHaveClass("bg-secondary")
      const channelGroup = screen.getByRole("group", { name: "Primary" })
      const channelSummaryLabel = within(channelGroup).getByText(channelSummary)
      const priceUnitLabel = within(channelGroup).getByText(priceUnit)
      expect(priceUnitLabel).toHaveClass("whitespace-nowrap")
      expect(channelSummaryLabel.parentElement).toBe(
        priceUnitLabel.parentElement
      )
      expect(channelSummaryLabel.parentElement).toHaveClass(
        "leading-relaxed",
        "text-muted-foreground"
      )
      expect(channelSummaryLabel.parentElement?.textContent).toBe(
        `${channelSummary}${priceUnit}`
      )
      expect(within(catalog).getByText("model-a")).toBeVisible()
      expect(within(catalog).queryByRole("textbox")).not.toBeInTheDocument()
      expect(
        screen.queryByLabelText(formLabelPattern("Base URL"))
      ).not.toBeInTheDocument()
      await userEvent.setup().click(screen.getByRole("button", { name: edit }))
      expect(screen.getByRole("dialog", { name: edit })).toBeVisible()
    }
  )

  it("uses the plural channel summary when multiple models are configured", async () => {
    await i18n.changeLanguage("en-US")
    const channel = settings.providers[0]
    const model = channel?.models[0]
    if (!channel || !model) {
      throw new Error("Expected the model settings fixture to include a model")
    }

    renderModels({
      ...settings,
      providers: [
        {
          ...channel,
          models: [
            model,
            {
              ...model,
              id: "model-b",
              display_name: "Model B",
            },
          ],
        },
      ],
    })

    expect(
      screen.getByText(
        "This channel connects through OpenAI-compatible / vLLM and includes 2 models. The API key is configured"
      )
    ).toBeVisible()
  })

  it.each([
    {
      locale: "zh-CN",
      modelActions: "模型 Model A 的操作",
      channelActions: "渠道操作",
      modelLabel: "删除模型",
      channelLabel: "删除渠道",
      editLabel: "编辑渠道",
    },
    {
      locale: "en-US",
      modelActions: "Actions for model Model A",
      channelActions: "Channel actions",
      modelLabel: "Delete model",
      channelLabel: "Delete channel",
      editLabel: "Edit channel",
    },
    {
      locale: "de-DE",
      modelActions: "模型 Model A 的操作",
      channelActions: "渠道操作",
      modelLabel: "删除模型",
      channelLabel: "删除渠道",
      editLabel: "编辑渠道",
    },
  ])(
    "uses short, single-line deletion menu labels in $locale",
    async ({
      locale,
      modelActions,
      channelActions,
      modelLabel,
      channelLabel,
      editLabel,
    }) => {
      await i18n.changeLanguage(locale)
      renderModels()
      const user = userEvent.setup()
      await user.click(screen.getByRole("button", { name: modelActions }))
      const deleteModel = await screen.findByRole("menuitem", {
        name: modelLabel,
      })
      expect(deleteModel).toHaveTextContent(modelLabel)
      expect(deleteModel).not.toHaveTextContent("Model A")
      expect(deleteModel).toHaveClass("whitespace-nowrap")
      await user.keyboard("{Escape}")
      await user.click(screen.getByRole("button", { name: channelActions }))
      const deleteChannel = await screen.findByRole("menuitem", {
        name: channelLabel,
      })
      expect(deleteChannel).toHaveTextContent(channelLabel)
      expect(deleteChannel).not.toHaveTextContent("Primary")
      expect(deleteChannel).toHaveClass("whitespace-nowrap")
      const editChannel = screen.getByRole("menuitem", { name: editLabel })
      expect(screen.getAllByRole("menuitem")[0]).toBe(editChannel)
      expect(
        screen.queryByRole("button", { name: editLabel })
      ).not.toBeInTheDocument()
      await user.click(editChannel)
      expect(
        await screen.findByRole("dialog", { name: editLabel })
      ).toBeVisible()
    }
  )

  it.each([
    ...supportedLanguages.map((locale) => ({ locale, name: "" })),
    { locale: "en-US", name: "  " },
  ])(
    "deletes legacy model channel '$name' with a localized confirmation in $locale",
    async ({ locale, name }) => {
      await i18n.changeLanguage(locale)
      const initial = settingsWithExtraChannel(name)
      const request = vi.fn(async () =>
        Response.json({
          success: true,
          data: {
            code: "SYSTEM_SETTINGS_UPDATED",
            settings: { ...settings, revision: initial.revision + 1 },
          },
        })
      )
      vi.stubGlobal("fetch", request)
      renderModels(initial)
      const user = userEvent.setup()
      await user.click(
        screen.getByRole("button", {
          name: i18n.t("admin.modelProvider.channelActions"),
        })
      )
      await user.click(
        await screen.findByRole("menuitem", {
          name: i18n.t("admin.modelProvider.deleteProvider"),
        })
      )
      const fallback = i18n.t("admin.modelProvider.providerTitle", { index: 1 })
      const dialog = screen.getByRole("dialog", {
        name: i18n.t("admin.modelProvider.deleteProviderTitle", {
          name: fallback,
        }),
      })
      await user.click(
        within(dialog).getByRole("button", { name: i18n.t("common.delete") })
      )

      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      )
      expect(request).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/\/admin\/model-provider-settings\/providers$/u),
        expect.objectContaining({
          method: "DELETE",
          body: JSON.stringify({
            expected_revision: initial.revision,
            provider_id: "provider-extra",
          }),
        })
      )
      expect(screen.getByRole("group", { name: "Primary" })).toBeVisible()
    }
  )

  it("dismisses channel deletion when refreshed settings no longer contain the target", async () => {
    const initial = settingsWithExtraChannel("Secondary")
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { success: false, error_code: "CONFLICT" },
          { status: 409 }
        )
      )
    )
    const queryClient = new QueryClient()
    function view(value: ModelProviderSettings) {
      return (
        <QueryClientProvider client={queryClient}>
          <ModelProviderSettingsFormHarness settings={value} />
        </QueryClientProvider>
      )
    }
    const { rerender } = render(view(initial))
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Channel actions" }))
    await user.click(
      await screen.findByRole("menuitem", { name: "Delete channel" })
    )
    const dialog = screen.getByRole("dialog", {
      name: "Delete model channel “Secondary”?",
    })
    const confirm = within(dialog).getByRole("button", { name: "Delete" })
    await user.click(confirm)
    expect(await within(dialog).findByRole("alert")).toBeVisible()
    expect(confirm).toBeEnabled()

    rerender(view({ ...settings, revision: initial.revision + 1 }))

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(screen.getByRole("group", { name: "Primary" })).toBeVisible()
  })

  it("saves channel connection settings before adding any models", async () => {
    const empty: ModelProviderSettings = {
      ...settings,
      configured: false,
      revision: 0,
      providers: [],
      default_model: null,
      title_model: null,
    }
    const requests = installSaveMock(empty)
    renderModels(empty)
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Add model channel" }))
    const dialog = screen.getByRole("dialog", { name: "Add model channel" })
    expect(
      within(dialog).queryByLabelText(formLabelPattern("Model ID"))
    ).not.toBeInTheDocument()
    expect(
      within(dialog).queryByLabelText(formLabelPattern("Display name"))
    ).not.toBeInTheDocument()
    expect(
      within(dialog).queryByRole("combobox", { name: "Model type" })
    ).not.toBeInTheDocument()
    expect(
      within(dialog).queryByText("Add the first model")
    ).not.toBeInTheDocument()
    await user.type(
      within(dialog).getByLabelText(formLabelPattern("Channel name")),
      "Primary"
    )
    await user.type(
      within(dialog).getByLabelText(formLabelPattern("Base URL")),
      "https://models.example.test/v1"
    )
    await user.type(
      within(dialog).getByLabelText(formLabelPattern("API_KEY")),
      "test-key"
    )
    await user.click(
      within(dialog).getByRole("button", { name: "Save model channel Primary" })
    )
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(requests[0]).toMatchObject({
      providers: [{ name: "Primary", models: [] }],
      default_model: null,
      title_model: null,
    })
    expect(screen.getByText("No models in this channel")).toBeVisible()
    const emptyChannelSummary = within(
      screen.getByRole("group", { name: "Primary" })
    ).getByText(
      "This channel connects through OpenAI-compatible / vLLM and includes 0 models. The API key is configured"
    )
    expect(emptyChannelSummary.parentElement?.textContent).toBe(
      "This channel connects through OpenAI-compatible / vLLM and includes 0 models. The API key is configured."
    )
    expect(screen.queryByText(/Prices are shown in/)).not.toBeInTheDocument()
    expect(
      screen.queryByRole("combobox", { name: "Conversation default model" })
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Add model" }))
    await user.click(
      screen.getByRole("button", { name: "Enter a model manually" })
    )
    await user.type(
      screen.getByLabelText(formLabelPattern("Model ID")),
      "model-a"
    )
    await user.type(
      screen.getByLabelText(formLabelPattern("Display name")),
      "Model A"
    )
    await user.click(screen.getByRole("button", { name: "Save model Model A" }))
    expect(await screen.findByRole("row", { name: "Model A" })).toBeVisible()
    expect(requests[1]).toMatchObject({
      expected_revision: 1,
      providers: [{ models: [{ id: "model-a" }] }],
      default_model: "model-a",
      title_model: "model-a",
    })
  })

  it("opens channel connection fields in a centered shared dialog and saves only those fields", async () => {
    const requests = installSaveMock()
    renderModels()
    const user = userEvent.setup()
    expect(
      screen.queryByRole("button", { name: "Connection settings" })
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Channel actions" }))
    await user.click(
      await screen.findByRole("menuitem", { name: "Edit channel" })
    )
    const panel = screen.getByRole("dialog", { name: "Edit channel" })
    expect(panel).toHaveAttribute("data-slot", "dialog-content")
    expect(panel).toHaveClass(
      "top-1/2",
      "left-1/2",
      "sm:max-w-2xl",
      "max-h-[calc(100dvh-2rem)]"
    )
    const provider = within(panel).getByRole("combobox", {
      name: "Model provider",
    })
    const baseUrl = within(panel).getByLabelText(formLabelPattern("Base URL"))
    const providerField = provider.closest('[data-slot="field"]')
    expect(providerField?.parentElement).toBe(
      baseUrl.closest('[data-slot="field"]')?.parentElement
    )
    expect(providerField?.parentElement).toHaveClass("sm:grid-cols-2")
    expect(
      within(panel).queryByLabelText(formLabelPattern("Model ID"))
    ).not.toBeInTheDocument()
    await user.clear(baseUrl)
    await user.type(baseUrl, "https://models-2.example.test/v1")
    expect(
      within(panel).getByRole("button", { name: "Save model channel Primary" })
    ).toBeDisabled()
    await user.type(
      within(panel).getByLabelText(formLabelPattern("API_KEY")),
      "replacement-key"
    )
    expect(requests).toHaveLength(0)
    await user.click(
      within(panel).getByRole("button", { name: "Save model channel Primary" })
    )
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      expected_revision: 3,
      providers: [
        {
          id: "provider-1",
          base_url: "https://models-2.example.test/v1",
          api_key: "replacement-key",
          models: [{ id: "model-a" }],
        },
      ],
      default_model: "model-a",
      title_model: "model-a",
    })
  })

  it("cancels a new model locally and does not include it in a later channel save", async () => {
    const requests = installSaveMock()
    renderModels()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Add model" }))
    await user.click(screen.getByRole("button", { name: "Cancel" }))
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(requests).toHaveLength(0)
    expect(
      screen.queryByRole("button", { name: "Connection settings" })
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Channel actions" }))
    await user.click(
      await screen.findByRole("menuitem", { name: "Edit channel" })
    )
    await user.click(
      screen.getByRole("button", { name: "Save model channel Primary" })
    )
    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]).toMatchObject({
      providers: [{ models: [{ id: "model-a" }] }],
    })
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    await user.click(screen.getByRole("button", { name: "Add model" }))
    await user.click(
      screen.getByRole("button", { name: "Enter a model manually" })
    )
    await user.type(
      screen.getByLabelText(formLabelPattern("Model ID")),
      "model-b"
    )
    await user.type(
      screen.getByLabelText(formLabelPattern("Display name")),
      "Model B"
    )
    await user.click(screen.getByRole("button", { name: "Save model Model B" }))
    expect(await screen.findByRole("row", { name: "Model B" })).toBeVisible()
    expect(requests[1]).toMatchObject({
      providers: [{ models: [{ id: "model-a" }, { id: "model-b" }] }],
    })
  })

  it("fills detected context length after saving and allows a manual override", async () => {
    const requests = installSaveMock(settings, true)
    renderModels()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Edit model Model A" }))
    await expandAdvanced(user)
    expect(
      screen.getByLabelText(formLabelPattern("Model context length"))
    ).toHaveValue("")
    await user.click(screen.getByRole("button", { name: "Save model Model A" }))
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(requests[0]).toMatchObject({
      providers: [{ models: [{ context_window: null }] }],
    })
    await user.click(screen.getByRole("button", { name: "Edit model Model A" }))
    await expandAdvanced(user)
    const context = screen.getByLabelText(
      formLabelPattern("Model context length")
    )
    expect(context).toHaveValue("150000")
    await user.clear(context)
    await user.type(context, "128000")
    await user.click(screen.getByRole("button", { name: "Save model Model A" }))
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1]).toMatchObject({
      expected_revision: 4,
      providers: [{ models: [{ context_window: 128000 }] }],
    })
  })

  it("fills context length shortcuts and marks the selected value", async () => {
    renderModels()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Edit model Model A" }))
    await expandAdvanced(user)
    const context = screen.getByLabelText(
      formLabelPattern("Model context length")
    )
    await user.clear(context)

    await user.click(screen.getByRole("button", { name: "1M" }))
    expect(context).toHaveValue("1000000")
    expect(screen.getByRole("button", { name: "1M" })).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    expect(screen.getByRole("button", { name: "128K" })).toHaveAttribute(
      "aria-pressed",
      "false"
    )

    await user.click(screen.getByRole("button", { name: "128K" }))
    expect(context).toHaveValue("128000")
    expect(screen.getByRole("button", { name: "128K" })).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    expect(screen.getByRole("button", { name: "1M" })).toHaveAttribute(
      "aria-pressed",
      "false"
    )
  })

  it.each(["0", "-1", "1.5", "9007199254740992"])(
    "blocks the invalid context length %s",
    async (value) => {
      const fetchMock = vi.fn()
      vi.stubGlobal("fetch", fetchMock)
      renderModels()
      const user = userEvent.setup()
      await user.click(
        screen.getByRole("button", { name: "Edit model Model A" })
      )
      await expandAdvanced(user)

      await user.type(
        screen.getByLabelText(formLabelPattern("Model context length")),
        value
      )
      expect(
        screen.getByText(
          "Enter an integer greater than 0, or leave blank to auto-detect."
        )
      ).toBeVisible()
      expect(
        screen.getByRole("button", { name: "Save model Model A" })
      ).toBeDisabled()
      expect(fetchMock).not.toHaveBeenCalled()
    }
  )

  it("requires confirmation to discard edits and restores the saved values on reopening", async () => {
    renderModels()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Edit model Model A" }))
    await user.type(
      screen.getByLabelText(formLabelPattern("Display name")),
      " changed"
    )
    await user.click(screen.getByRole("button", { name: "Cancel" }))
    expect(
      screen.getByRole("dialog", { name: "Discard unsaved changes?" })
    ).toBeVisible()
    await user.click(screen.getByRole("button", { name: "Discard changes" }))
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    await user.click(screen.getByRole("button", { name: "Edit model Model A" }))
    expect(screen.getByLabelText(formLabelPattern("Display name"))).toHaveValue(
      "Model A"
    )
  })

  it("does not submit unsaved global selections when saving one model", async () => {
    const first = settings.providers[0]
    const model = first?.models[0]
    if (!first || !model) throw new Error("Missing fixture")
    const data = {
      ...settings,
      providers: [
        {
          ...first,
          models: [model, { ...model, id: "model-b", display_name: "Model B" }],
        },
      ],
    }
    const requests = installSaveMock(data)
    renderModels(data)
    const user = userEvent.setup()
    await user.click(
      screen.getByRole("combobox", { name: "Conversation default model" })
    )
    await user.click(await screen.findByRole("option", { name: "Model B" }))
    await user.click(screen.getByRole("button", { name: "Edit model Model A" }))
    await user.type(
      screen.getByLabelText(formLabelPattern("Display name")),
      " updated"
    )
    await user.click(
      screen.getByRole("button", { name: "Save model Model A updated" })
    )
    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]).toMatchObject({
      default_model: "model-a",
      title_model: "model-a",
      providers: [
        {
          models: [
            { display_name: "Model A updated" },
            { display_name: "Model B" },
          ],
        },
      ],
    })
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(
      screen.getByRole("combobox", { name: "Conversation default model" })
    ).toHaveTextContent("Model B")
  })

  it("saves model and channel ordering and invalidates composer preferences", async () => {
    const first = settings.providers[0]
    const model = first?.models[0]
    if (!first || !model) throw new Error("Missing fixture")
    const data = {
      ...settings,
      providers: [
        {
          ...first,
          models: [model, { ...model, id: "model-b", display_name: "Model B" }],
        },
        {
          ...first,
          id: "provider-2",
          name: "Secondary",
          models: [{ ...model, id: "model-c", display_name: "Model C" }],
        },
      ],
    }
    const requests = installSaveMock(data)
    const queryClient = renderModels(data)
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const user = userEvent.setup()
    await user.click(
      screen.getByRole("button", { name: "Actions for model Model B" })
    )
    await user.click(await screen.findByRole("menuitem", { name: "Move up" }))
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("row")
          .slice(1)
          .map((row) => row.getAttribute("aria-label"))
      ).toEqual(["Model B", "Model A"])
    )
    expect(requests[0]).toMatchObject({
      providers: [
        { models: [{ id: "model-b" }, { id: "model-a" }] },
        { models: [{ id: "model-c" }] },
      ],
    })
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["me", "model-preference"],
    })
    await user.click(screen.getByRole("button", { name: "Channel actions" }))
    await user.click(
      await screen.findByRole("menuitem", { name: "Move channel down" })
    )
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1]).toMatchObject({
      expected_revision: 4,
      providers: [{ id: "provider-2" }, { id: "provider-1" }],
    })
  })

  it("keeps the saved order after a failed reorder and displays the error", async () => {
    const first = settings.providers[0]
    const model = first?.models[0]
    if (!first || !model) throw new Error("Missing fixture")
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ success: false, error_code: "CONFLICT" }),
            { status: 409, headers: { "content-type": "application/json" } }
          )
      )
    )
    renderModels({
      ...settings,
      providers: [
        {
          ...first,
          models: [model, { ...model, id: "model-b", display_name: "Model B" }],
        },
      ],
    })
    const user = userEvent.setup()
    await user.click(
      screen.getByRole("button", { name: "Actions for model Model B" })
    )
    await user.click(await screen.findByRole("menuitem", { name: "Move up" }))
    expect(await screen.findByRole("alert")).toBeVisible()
    expect(
      screen
        .getAllByRole("row")
        .slice(1)
        .map((row) => row.getAttribute("aria-label"))
    ).toEqual(["Model A", "Model B"])
  })

  it("disables editing, availability, and sorting in read-only mode", () => {
    renderModels({ ...settings, management_enabled: false })
    for (const name of [
      "Add model channel",
      "Channel actions",
      "Add model",
      "Edit model Model A",
      "Actions for model Model A",
      "Reorder model Model A",
    ]) {
      expect(screen.getByRole("button", { name })).toBeDisabled()
    }
    expect(
      screen.getByRole("switch", {
        name: "Available in conversations: Model A",
      })
    ).toHaveAttribute("aria-disabled", "true")
  })
})
