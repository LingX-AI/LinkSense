import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query"
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createInstance } from "i18next"
import { webSiteSchema, webSiteUpdateSchema } from "@linksense/shared"
import i18n from "@/i18n"
import { notify } from "@/components/feedback/notification"
import { OfficePreviewShell } from "@/components/media/office-preview/office-preview-shell"
import { pendingResponse } from "@/test/pending-response"
import { SiteLibrary } from "./site-library"
import { ConversationSiteCard } from "./conversation-site-card"
import { SiteDialog } from "./site-dialog"
import { SiteShareButton } from "./site-share-button"
import { webSitesEnUS, webSitesZhCN } from "./messages"

const id = "10000000-0000-4000-8000-000000000001"
const fileId = "20000000-0000-4000-8000-000000000001"
const site = webSiteSchema.parse({
  id,
  name: "山海集",
  description: "杂志",
  slug: "shanhai",
  status: "published",
  url_path: "/web/shanhai",
  conversation_id: id,
  source_task_title: "制作杂志",
  source_file_id: fileId,
  release_id: id,
  file_count: 3,
  size_bytes: 12000,
  published_at: "2026-09-17T09:00:00.000Z",
  created_at: "2026-09-17T09:00:00.000Z",
  updated_at: "2026-09-17T09:00:00.000Z",
})
const clients: QueryClient[] = []
function mount(
  element: React.ReactNode,
  url = "/capabilities?section=application&app_scope=sites"
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  clients.push(client)
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>{element}</MemoryRouter>
    </QueryClientProvider>
  )
}
function success(data: unknown) {
  return Response.json({ success: true, data })
}
async function choosePublishMode(mode: "newSite" | "updateExisting") {
  await userEvent.click(
    screen.getByRole("radio", { name: i18n.t(`webSites.${mode}`) })
  )
}
beforeEach(async () => {
  await i18n.changeLanguage("zh-CN")
})
afterEach(() => {
  cleanup()
  clients.splice(0).forEach((client) => client.clear())
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("website management", () => {
  it("keeps the custom slug link in details while rows open the stable application URL", async () => {
    const user = userEvent.setup()
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue()
    const url = `https://public.example.test/app/s/${id}`
    const aliasUrl = "https://public.example.test/web/drink-water"
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        success({
          items: [{ ...site, slug: "drink-water", url, alias_url: aliasUrl }],
          next_cursor: null,
        })
      )
    )
    mount(<SiteLibrary />)
    const row = await screen.findByRole("article", { name: site.name })
    expect(
      within(row).getByRole("link", { name: i18n.t("webSites.visit") })
    ).toHaveAttribute("href", url)
    expect(within(row).getByText("/web/drink-water")).toBeVisible()
    await user.click(
      within(row).getByRole("button", {
        name: i18n.t("webSites.copyNamed", { name: site.name }),
      })
    )
    expect(copy).toHaveBeenLastCalledWith(aliasUrl)
    await user.click(
      within(row).getByRole("button", {
        name: i18n.t("webSites.actions", { name: site.name }),
      })
    )
    expect(
      screen.queryByRole("dialog", { name: site.name })
    ).not.toBeInTheDocument()
    await user.keyboard("{Escape}")
    expect(
      within(row).getByRole("img", {
        name: `${i18n.t("webSites.dataCapabilityTitle")}. ${i18n.t("webSites.dataServiceDisconnected")}`,
      })
    ).toHaveAttribute("data-connected", "false")
    await user.click(within(row).getByText(site.description))
    const details = screen.getByRole("dialog", { name: site.name })
    expect(within(details).getByText(aliasUrl)).toBeVisible()
    expect(
      within(details).getByText(i18n.t("webSites.details.passcode"))
        .nextElementSibling
    ).toHaveTextContent(i18n.t("webSites.details.passcodeOff"))
    await user.click(
      within(details).getByRole("button", {
        name: i18n.t("webSites.details.copyAlias"),
      })
    )
    expect(copy).toHaveBeenLastCalledWith(aliasUrl)
    const openAlias = within(details).getByRole("link", {
      name: i18n.t("webSites.details.openAlias"),
    })
    expect(openAlias).toHaveAttribute("href", aliasUrl)
    expect(openAlias).toHaveAttribute("target", "_blank")
    expect(
      within(details).getByRole("link", {
        name: i18n.t("webSites.details.openStable"),
      })
    ).toHaveAttribute("href", url)
    // Visit actions consistently use the stable application address.
    expect(
      screen.getByRole("link", { name: i18n.t("webSites.visit") })
    ).toHaveAttribute("href", url)
  })

  it("shows an auto-generated slug alias while visiting the stable application URL", async () => {
    const slug = "30000000-0000-4000-8000-000000000001"
    const url = `https://public.example.test/app/s/${id}`
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        success({
          items: [
            {
              ...site,
              slug,
              url,
              alias_url: `https://public.example.test/web/${slug}`,
            },
          ],
          next_cursor: null,
        })
      )
    )
    mount(<SiteLibrary />)
    const row = await screen.findByRole("article", { name: site.name })
    expect(
      within(row).getByRole("link", { name: i18n.t("webSites.visit") })
    ).toHaveAttribute("href", url)
    expect(within(row).getByText(`/web/${slug}`)).toBeVisible()
  })

  it("shows whether an access passcode is enabled in publication details", async () => {
    const user = userEvent.setup()
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        success({
          items: [{ ...site, passcode_protected: true }],
          next_cursor: null,
        })
      )
    )
    mount(<SiteLibrary />)
    await user.click(await screen.findByRole("button", { name: site.name }))
    const details = screen.getByRole("dialog", { name: site.name })
    expect(
      within(details).getByText(i18n.t("webSites.details.passcode"))
        .nextElementSibling
    ).toHaveTextContent(i18n.t("webSites.details.passcodeOn"))
  })

  it("links to the analytics dashboard in publication details when enabled", async () => {
    const user = userEvent.setup()
    const analyticsUrl = "http://stats.example.test/sites/7"
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        success({
          items: [
            { ...site, analytics_enabled: true, analytics_url: analyticsUrl },
          ],
          next_cursor: null,
        })
      )
    )
    mount(<SiteLibrary />)
    await user.click(await screen.findByRole("button", { name: site.name }))
    const details = screen.getByRole("dialog", { name: site.name })
    expect(
      within(details).getByRole("link", {
        name: i18n.t("webSites.details.openAnalytics"),
      })
    ).toHaveAttribute("href", analyticsUrl)
  })

  it("does not require a custom slug when editing and keeps the current link when cleared", async () => {
    const fetch = vi.fn(async () => success(site))
    vi.stubGlobal("fetch", fetch)
    const close = vi.fn()
    mount(<SiteDialog action={{ kind: "edit", site }} onClose={close} />)
    const slug = screen.getByRole("textbox", {
      name: i18n.t("webSites.slug"),
    })
    expect(slug).not.toHaveAttribute("aria-required")
    await userEvent.clear(slug)
    await userEvent.click(
      screen.getByRole("button", { name: i18n.t("webSites.save") })
    )
    await waitFor(() => expect(close).toHaveBeenCalled())
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining(`/web-sites/${id}`),
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          name: site.name,
          description: site.description,
        }),
      })
    )
  })

  it("keeps the custom slug field blank for an auto-generated address", () => {
    mount(
      <SiteDialog
        action={{ kind: "edit", site: { ...site, slug: id } }}
        onClose={vi.fn()}
      />
    )
    expect(
      screen.getByRole("textbox", { name: i18n.t("webSites.slug") })
    ).toHaveValue("")
  })

  it("enables visitor analytics from the edit dialog", async () => {
    const fetch = vi.fn(async () =>
      success({
        ...site,
        analytics_enabled: true,
        analytics_url: "http://stats.example.test/sites/7",
      })
    )
    vi.stubGlobal("fetch", fetch)
    const close = vi.fn()
    mount(<SiteDialog action={{ kind: "edit", site }} onClose={close} />)
    await userEvent.click(
      screen.getByRole("switch", { name: i18n.t("webSites.analytics") })
    )
    await userEvent.click(
      screen.getByRole("button", { name: i18n.t("webSites.save") })
    )
    await waitFor(() => expect(close).toHaveBeenCalled())
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining(`/web-sites/${id}`),
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ analytics: true }),
      })
    )
  })

  it("keeps saved site settings when enabling visitor analytics fails", async () => {
    const saved = { ...site, name: "New name" }
    const message = "The analytics service is temporarily unavailable."
    const errorToast = vi
      .spyOn(notify, "error")
      .mockImplementation(() => "toast")
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(success(saved))
      .mockResolvedValueOnce(
        Response.json(
          {
            success: false,
            error_code: "WEB_SITE_ANALYTICS_UNAVAILABLE",
            message,
          },
          { status: 502 }
        )
      )
    vi.stubGlobal("fetch", fetch)
    const close = vi.fn()
    mount(<SiteDialog action={{ kind: "edit", site }} onClose={close} />)
    const name = screen.getByRole("textbox", { name: i18n.t("webSites.name") })
    await userEvent.clear(name)
    await userEvent.type(name, saved.name)
    await userEvent.click(
      screen.getByRole("switch", { name: i18n.t("webSites.analytics") })
    )
    await userEvent.click(
      screen.getByRole("button", { name: i18n.t("webSites.save") })
    )
    await waitFor(() => expect(close).toHaveBeenCalledWith(saved))
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining(`/web-sites/${id}`),
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ analytics: true }),
      })
    )
    expect(errorToast).toHaveBeenCalledWith(message)
  })

  it.each(["zh-CN", "en-US", "es-ES", "pt-BR", "fr-FR", "ja-JP"])(
    "opens site details without another request and restores keyboard focus in %s",
    async (locale) => {
      await i18n.changeLanguage(locale)
      const user = userEvent.setup()
      const url = `https://public.example.test/app/s/${id}`
      const aliasUrl = "https://public.example.test/web/shanhai"
      const fetch = vi.fn(async () =>
        success({
          items: [{ ...site, backend_id: id, url, alias_url: aliasUrl }],
          next_cursor: null,
        })
      )
      vi.stubGlobal("fetch", fetch)
      mount(<SiteLibrary />)
      const row = await screen.findByRole("article", { name: site.name })
      expect(
        within(row).getByRole("img", {
          name: `${i18n.t("webSites.dataCapabilityTitle")}. ${i18n.t("webSites.dataServiceConnected")}`,
        })
      ).toHaveAttribute("data-connected", "true")
      const trigger = within(row).getByRole("button", { name: site.name })
      await user.click(trigger)
      const dialog = screen.getByRole("dialog", { name: site.name })
      expect(within(dialog).getByText(aliasUrl)).toBeVisible()
      expect(within(dialog).getByText(url)).toBeVisible()
      expect(
        within(dialog).getByText(i18n.t("webSites.dataConnected"))
      ).toBeVisible()
      expect(
        within(dialog).getByRole("link", {
          name: site.source_task_title,
        })
      ).toHaveAttribute("href", `/conversations/${id}`)
      expect(dialog.querySelector("iframe")).toBeNull()
      expect(fetch).toHaveBeenCalledOnce()
      await user.keyboard("{Escape}")
      await waitFor(() => expect(dialog).not.toBeInTheDocument())
      expect(trigger).toHaveFocus()
    }
  )

  it.each(["row", "search"] as const)(
    "refreshes %s details after editing a slug",
    async (source) => {
      const user = userEvent.setup()
      const url = `https://public.example.test/app/s/${id}`
      let current = {
        ...site,
        url,
        alias_url: "https://public.example.test/web/shanhai",
      }
      const fetch = vi.fn(async (request: string, options?: RequestInit) => {
        if (options?.method === "PATCH") {
          const input = webSiteUpdateSchema.parse(
            JSON.parse(String(options.body))
          )
          current = {
            ...current,
            ...input,
            alias_url: `https://public.example.test/web/${input.slug ?? current.slug}`,
          }
          return success(current)
        }
        const search = new URL(
          request,
          window.location.origin
        ).searchParams.get("search")
        return success({
          items: !search || current.slug.includes(search) ? [current] : [],
          next_cursor: null,
        })
      })
      vi.stubGlobal("fetch", fetch)
      mount(
        <SiteLibrary />,
        source === "search"
          ? `/capabilities?section=application&app_scope=sites&site_search=shanhai&site=${id}`
          : undefined
      )
      if (source === "row")
        await user.click(await screen.findByRole("button", { name: site.name }))
      await user.click(
        within(
          await screen.findByRole("dialog", { name: site.name })
        ).getByRole("button", { name: i18n.t("webSites.edit") })
      )
      const edit = screen.getByRole("dialog", {
        name: i18n.t("webSites.dialog.edit"),
      })
      const slug = within(edit).getByRole("textbox", {
        name: i18n.t("webSites.slug"),
      })
      await user.clear(slug)
      await user.type(slug, "drink-water")
      await user.click(
        within(edit).getByRole("button", { name: i18n.t("webSites.save") })
      )
      await waitFor(() => expect(edit).not.toBeInTheDocument())
      const details = screen.getByRole("dialog", { name: site.name })
      expect(
        within(details).getByText("https://public.example.test/web/drink-water")
      ).toBeVisible()
      expect(within(details).getByText(url)).toBeVisible()
      expect(
        within(details).queryByText("https://public.example.test/web/shanhai")
      ).not.toBeInTheDocument()
      expect(
        fetch.mock.calls.filter(([, options]) => options?.method === "PATCH")
      ).toHaveLength(1)
    }
  )

  it("keeps legacy details usable without an alias or backend and shows a disabled site with its deleted source", async () => {
    const user = userEvent.setup()
    const legacy = { ...site, status: "disabled", conversation_id: null }
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => success({ items: [legacy], next_cursor: null }))
    )
    mount(<SiteLibrary />)
    await user.click(await screen.findByRole("button", { name: site.name }))
    const details = screen.getByRole("dialog", { name: site.name })
    expect(within(details).getByText(i18n.t("webSites.pageOnly"))).toBeVisible()
    expect(
      within(details).getByText(i18n.t("webSites.sourceDeleted"))
    ).toBeVisible()
    expect(
      within(details).getByText(
        new URL(site.url_path, window.location.origin).href
      )
    ).toBeVisible()
    expect(
      within(details).queryByText(i18n.t("webSites.details.alias"))
    ).not.toBeInTheDocument()
    expect(
      within(details).queryByRole("link", { name: i18n.t("webSites.visit") })
    ).not.toBeInTheDocument()
  })

  it("copies each address independently in details and returns to details when editing is cancelled", async () => {
    const user = userEvent.setup()
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue()
    const url = "https://legacy-app.apps.example.test"
    const aliasUrl = "https://public.example.test/web/shanhai"
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        success({
          items: [{ ...site, backend_id: id, url, alias_url: aliasUrl }],
          next_cursor: null,
        })
      )
    )
    mount(<SiteLibrary />)
    await user.click(await screen.findByRole("button", { name: site.name }))
    const details = screen.getByRole("dialog", { name: site.name })
    await user.click(
      within(details).getByRole("button", {
        name: i18n.t("webSites.details.copyAlias"),
      })
    )
    expect(copy).toHaveBeenLastCalledWith(aliasUrl)
    await user.click(
      within(details).getByRole("button", {
        name: i18n.t("webSites.details.copyStable"),
      })
    )
    expect(copy).toHaveBeenLastCalledWith(url)
    const editTrigger = within(details).getByRole("button", {
      name: i18n.t("webSites.edit"),
    })
    await user.click(editTrigger)
    const edit = screen.getByRole("dialog", {
      name: i18n.t("webSites.dialog.edit"),
    })
    await user.click(
      within(edit).getByRole("button", { name: i18n.t("webSites.cancel") })
    )
    await waitFor(() => expect(edit).not.toBeInTheDocument())
    expect(screen.getByRole("dialog", { name: site.name })).toBeVisible()
    expect(editTrigger).toHaveFocus()
  })

  it.each(["zh-CN", "en-US", "es-ES", "pt-BR", "fr-FR", "ja-JP"])(
    "separately displays page and backend capability without claiming reminder delivery in %s",
    async (locale) => {
      await i18n.changeLanguage(locale)
      const delivery = {
        ...site,
        turn_id: id,
        url: `https://apps.example.test/app/s/${id}`,
      }
      const { rerender } = render(
        <MemoryRouter>
          <ConversationSiteCard site={delivery} />
        </MemoryRouter>
      )
      expect(
        i18n.getResource(locale, "translation", "webSites.pageOnly")
      ).toBeTruthy()
      expect(
        i18n.getResource(locale, "translation", "webSites.dataConnected")
      ).toBeTruthy()
      expect(screen.getByText(i18n.t("webSites.pageOnly"))).toBeVisible()
      rerender(
        <MemoryRouter>
          <ConversationSiteCard site={{ ...delivery, backend_id: id }} />
        </MemoryRouter>
      )
      expect(screen.getByText(i18n.t("webSites.dataConnected"))).toBeVisible()
      expect(
        screen.queryByText(i18n.t("webSites.pageOnly"))
      ).not.toBeInTheDocument()
    }
  )
  it("opens the actual dynamic application URL from the row and publication dialog", async () => {
    const user = userEvent.setup()
    const copy = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined)
    const url = `https://${id}.apps.example.test`
    const dynamicSite = { ...site, backend_id: id, url }
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => success({ items: [dynamicSite], next_cursor: null }))
    )
    const library = mount(<SiteLibrary />)
    const row = await screen.findByRole("article", { name: site.name })
    expect(
      within(row).getByRole("link", { name: i18n.t("webSites.visit") })
    ).toHaveAttribute("href", url)
    library.unmount()
    mount(
      <SiteDialog
        action={{
          kind: "share",
          source: { conversationId: id, fileId, name: "index.html" },
        }}
        lookup={{ kind: "ready", site: dynamicSite }}
        onClose={vi.fn()}
      />
    )
    expect(
      await screen.findByRole("textbox", { name: i18n.t("webSites.url") })
    ).toHaveValue(url)
    await user.click(
      screen.getByRole("button", { name: i18n.t("webSites.copy") })
    )
    expect(copy).toHaveBeenLastCalledWith(url)
  })

  it("lets users open and copy a published local site and removes both actions when unpublished", async () => {
    const user = userEvent.setup()
    const copy = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined)
    const url = "http://localhost:5273/web/shanhai"
    const delivery = { ...site, turn_id: id, url }
    const { rerender } = render(
      <MemoryRouter>
        <ConversationSiteCard site={delivery} />
      </MemoryRouter>
    )
    const open = screen.getByRole("link", { name: "打开网站" })
    const manage = screen.getByRole("link", { name: i18n.t("webSites.title") })
    expect(manage).toHaveAttribute(
      "href",
      "/capabilities?section=application&app_scope=sites"
    )
    expect(
      manage.querySelector('svg[data-icon="inline-start"]')
    ).toHaveAttribute("aria-hidden", "true")
    expect(open).toHaveAttribute("href", url)
    expect(open).toHaveAttribute("target", "_blank")
    expect(open).toHaveAttribute("rel", "noopener noreferrer")
    expect(screen.getByText("仅在本机可访问")).toBeVisible()
    await user.click(screen.getByRole("button", { name: "复制链接" }))
    expect(copy).toHaveBeenCalledExactlyOnceWith(url)
    expect(screen.getByRole("status")).toHaveTextContent("链接已复制")
    rerender(
      <MemoryRouter>
        <ConversationSiteCard site={{ ...delivery, status: "disabled" }} />
      </MemoryRouter>
    )
    expect(screen.getByText("未发布")).toBeVisible()
    expect(
      screen.queryByRole("link", { name: "打开网站" })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "复制链接" })
    ).not.toBeInTheDocument()
  })
  it.each(["zh-CN", "en-US"])(
    "shows alias paths without exposing stable technical URLs in %s",
    async (language) => {
      await i18n.changeLanguage(language)
      const firstSite = {
        ...site,
        alias_url: "http://localhost/web/shanhai",
      }
      const secondSite = {
        ...site,
        id: fileId,
        name: "第二个站点",
        slug: "second",
        url_path: "/web/second",
        alias_url: "http://localhost/web/second",
      }
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          success({ items: [firstSite, secondSite], next_cursor: null })
        )
      )
      mount(<SiteLibrary />)
      const url = new URL(site.url_path, window.location.origin).href
      const cards = await screen.findAllByRole("listitem")
      expect(cards).toHaveLength(2)
      expect(cards.map((card) => within(card).getByRole("article"))).toEqual([
        screen.getByRole("article", { name: site.name }),
        screen.getByRole("article", { name: secondSite.name }),
      ])
      for (const [index, card] of cards.entries()) {
        const item = [firstSite, secondSite][index]!
        expect(within(card).queryByText(url)).not.toBeInTheDocument()
        expect(
          within(card).getByRole("button", {
            name: i18n.t("webSites.copyNamed", { name: item.name }),
          })
        ).toBeVisible()
        expect(
          within(card).getByText(new URL(item.alias_url).pathname)
        ).toBeVisible()
      }
    }
  )
  it("disables copy while pending and allows retry after a clipboard failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => success({ items: [site], next_cursor: null }))
    )
    const user = userEvent.setup()
    let rejectCopy: ((error: Error) => void) | undefined
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectCopy = reject
          })
      )
      .mockResolvedValue(undefined)
    const errorToast = vi.spyOn(notify, "error").mockReturnValue("copy-error")
    const successToast = vi.spyOn(notify, "success")
    mount(<SiteLibrary />)
    await user.click(await screen.findByRole("button", { name: site.name }))
    const details = screen.getByRole("dialog", { name: site.name })
    const copy = within(details).getByRole("button", {
      name: i18n.t("webSites.details.copyStable"),
    })
    await user.click(copy)
    expect(copy).toBeDisabled()
    expect(copy).toHaveAttribute("aria-busy", "true")
    await user.click(copy)
    expect(writeText).toHaveBeenCalledOnce()
    await act(async () => {
      rejectCopy?.(new Error("permission denied"))
    })
    expect(copy).toBeEnabled()
    expect(copy).toHaveAttribute("data-copy-state", "idle")
    expect(errorToast).toHaveBeenCalledWith(i18n.t("webSites.copyFailed"))
    await user.click(copy)
    expect(copy).toHaveAttribute("data-copy-state", "copied")
    expect(successToast).not.toHaveBeenCalled()
  })
  it("renders its empty state and sends search/status filters", async () => {
    const fetch = vi.fn(async () => success({ items: [], next_cursor: null }))
    vi.stubGlobal("fetch", fetch)
    mount(<SiteLibrary />)
    expect(await screen.findByText("还没有发布的站点")).toBeVisible()
    expect(
      screen
        .getByRole("combobox", { name: "发布状态" })
        .querySelector(".lucide-globe")
    ).not.toBeNull()
    await userEvent.type(
      screen.getByRole("textbox", { name: "搜索站点名称或链接" }),
      "journal"
    )
    await waitFor(() =>
      expect(fetch).toHaveBeenLastCalledWith(
        expect.stringContaining("search=journal"),
        expect.anything()
      )
    )
    await userEvent.click(screen.getByRole("combobox", { name: "发布状态" }))
    await userEvent.click(await screen.findByRole("option", { name: "未发布" }))
    await waitFor(() =>
      expect(fetch).toHaveBeenLastCalledWith(
        expect.stringContaining("status=disabled"),
        expect.anything()
      )
    )
  })
  it("shows an error and supports retry", async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(success({ items: [], next_cursor: null }))
    vi.stubGlobal("fetch", fetch)
    mount(<SiteLibrary />)
    await userEvent.click(await screen.findByRole("button", { name: "重试" }))
    expect(await screen.findByText("还没有发布的站点")).toBeVisible()
  })
  it("stops sharing and restores it through the same management record", async () => {
    let current = site
    const fetch = vi.fn(async (_url: string, options?: RequestInit) => {
      if (options?.method === "PATCH") {
        const body = JSON.parse(String(options.body))
        current = { ...current, status: body.status }
        return success(current)
      }
      return success({ items: [current], next_cursor: null })
    })
    vi.stubGlobal("fetch", fetch)
    mount(<SiteLibrary />)
    expect(await screen.findByRole("link", { name: "访问" })).toHaveAttribute(
      "href",
      "/web/shanhai"
    )
    await userEvent.click(screen.getByRole("button", { name: "管理 山海集" }))
    expect(
      await screen.findByRole("menuitem", { name: /^编辑$/ })
    ).toBeVisible()
    expect(
      screen.getByRole("menuitem", { name: "取消发布" }).querySelector("svg")
    ).toHaveAttribute("aria-hidden", "true")
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "取消发布" })
    )
    await waitFor(() =>
      expect(
        screen.queryByRole("link", { name: "访问" })
      ).not.toBeInTheDocument()
    )
    expect(fetch).toHaveBeenCalledWith(
      `/api/v1/web-sites/${id}`,
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ status: "disabled" }),
      })
    )
    await userEvent.click(screen.getByRole("button", { name: "管理 山海集" }))
    expect(
      (await screen.findByRole("menuitem", { name: "重新发布" })).querySelector(
        "svg"
      )
    ).toHaveAttribute("aria-hidden", "true")
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "重新发布" })
    )
    expect(await screen.findByRole("link", { name: "访问" })).toBeVisible()
  })
  it("validates custom slugs and creates a site with automatic UUID selection when left blank", async () => {
    const fetch = vi.fn(async (_url: string, options?: RequestInit) =>
      options?.method === "POST"
        ? success(site)
        : success({ items: [], next_cursor: null })
    )
    vi.stubGlobal("fetch", fetch)
    mount(
      <SiteDialog
        action={{
          kind: "share",
          source: { conversationId: id, fileId, name: "index.html" },
        }}
        onClose={vi.fn()}
      />
    )
    expect(screen.getByRole("dialog", { name: "发布为站点" })).toHaveClass(
      "sm:max-w-150",
      "max-w-[calc(100%-2rem)]"
    )
    expect(screen.getByRole("button", { name: "发布站点" })).toBeEnabled()
    expect(
      screen.getByRole("radiogroup", { name: "发布方式" })
    ).toHaveAttribute("data-slot", "radio-group")
    expect(
      screen.queryByRole("combobox", { name: "发布方式" })
    ).not.toBeInTheDocument()
    expect(screen.getByRole("radio", { name: "新建站点" })).toBeChecked()
    const nameInput = screen.getByRole("textbox", { name: "站点名称" })
    expect(
      document.querySelector(
        `label[for='${nameInput.id}'] span.text-destructive[aria-hidden='true']`
      )
    ).toHaveTextContent("*")
    const slugInput = screen.getByRole("textbox", { name: "自定义 Slug" })
    expect(
      document.querySelector(
        `label[for='${slugInput.id}'] span.text-destructive`
      )
    ).not.toBeInTheDocument()
    await userEvent.type(
      screen.getByRole("textbox", { name: "自定义 Slug" }),
      "../bad"
    )
    expect(screen.getByRole("button", { name: "发布站点" })).toBeDisabled()
    await userEvent.clear(screen.getByRole("textbox", { name: "自定义 Slug" }))
    await userEvent.click(screen.getByRole("button", { name: "发布站点" }))
    expect(
      await screen.findByRole("heading", { name: "站点已发布" })
    ).toBeVisible()
    expect(fetch).toHaveBeenCalledWith(
      "/api/v1/web-sites",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          conversation_id: id,
          file_id: fileId,
          name: "index",
          description: "",
        }),
      })
    )
    expect(screen.getByRole("textbox", { name: "站点链接" })).toHaveValue(
      "http://localhost/web/shanhai"
    )
  })
  it("uses the Figma form shell without a hero and preserves the localized editing controls", async () => {
    await i18n.changeLanguage("en-US")
    const close = vi.fn()
    const view = mount(
      <SiteDialog action={{ kind: "edit", site }} onClose={close} />
    )
    const dialog = screen.getByRole("dialog", { name: "Edit site" })
    expect(dialog).toBeVisible()
    expect(dialog).toHaveClass("sm:max-w-150")
    expect(dialog.querySelector('[data-slot="dialog-header"]')).toHaveClass(
      "items-start",
      "text-left"
    )
    expect(dialog.querySelector('[data-slot="dialog-footer"]')).toHaveClass(
      "sm:justify-end"
    )
    const nameInput = screen.getByRole("textbox", {
      name: i18n.t("webSites.name"),
    })
    expect(
      document.querySelector(
        `label[for='${nameInput.id}'] span.text-destructive[aria-hidden='true']`
      )
    ).toHaveTextContent("*")
    const slugInput = screen.getByRole("textbox", {
      name: i18n.t("webSites.slug"),
    })
    expect(slugInput).not.toHaveAttribute("aria-required")
    expect(
      document.querySelector(
        `label[for='${slugInput.id}'] span.text-destructive[aria-hidden='true']`
      )
    ).toBeNull()
    expect(
      view.container.ownerDocument.querySelector(
        '[data-slot="site-dialog-hero"]'
      )
    ).toBeNull()
    expect(screen.getByRole("button", { name: "Save" })).not.toHaveClass(
      "rounded-full"
    )
    await userEvent.click(screen.getByRole("button", { name: "Close" }))
    expect(close).toHaveBeenCalledOnce()
  })
  it("keeps editing open when a slug is taken and explains that old aliases remain usable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { success: false, error_code: "WEB_SITE_SLUG_TAKEN" },
          { status: 409 }
        )
      )
    )
    const close = vi.fn()
    mount(<SiteDialog action={{ kind: "edit", site }} onClose={close} />)
    await userEvent.type(
      screen.getByRole("textbox", { name: "自定义 Slug" }),
      "-changed"
    )
    await userEvent.click(screen.getByRole("button", { name: "保存" }))
    expect(await screen.findByRole("alert")).toHaveTextContent(
      i18n.t("errors.webSites.slugTaken")
    )
    expect(close).not.toHaveBeenCalled()
  })
  it.each(["published", "disabled"] as const)(
    "distinguishes source versions and keeps the address and %s state when publishing an update",
    async (status) => {
      const nextFileId = "20000000-0000-4000-8000-000000000002"
      const fetch = vi.fn(async (_url: string, options?: RequestInit) =>
        options?.method === "POST"
          ? success({ ...site, status, source_file_id: nextFileId })
          : success([
              {
                id: nextFileId,
                filename: "index.html",
                created_at: "2026-09-17T10:00:00.000Z",
              },
              {
                id: fileId,
                filename: "index.html",
                created_at: "2026-09-17T09:00:00.000Z",
              },
            ])
      )
      vi.stubGlobal("fetch", fetch)
      mount(
        <SiteDialog
          action={{ kind: "publish", site: { ...site, status } }}
          onClose={vi.fn()}
        />
      )
      expect(screen.getByRole("button", { name: "更新站点" })).toBeDisabled()
      const source = await screen.findByRole("combobox")
      expect(
        document.querySelector(
          `label[for='${source.id}'] span.text-destructive[aria-hidden='true']`
        )
      ).toHaveTextContent("*")
      await userEvent.click(await screen.findByRole("combobox"))
      const options = await screen.findAllByRole("option")
      expect(options[0]).toHaveTextContent("最新")
      expect(options[1]).toHaveTextContent("当前")
      await userEvent.click(options[0]!)
      await userEvent.click(screen.getByRole("button", { name: "更新站点" }))
      expect(
        await screen.findByRole("textbox", { name: "站点链接" })
      ).toHaveValue("http://localhost/web/shanhai")
      expect(
        screen.getByRole("heading", {
          name: "站点已更新",
        })
      ).toBeVisible()
      if (status === "disabled")
        expect(
          screen.getByText(
            "内容已更新，此站点仍未发布。可在“我的站点”中重新发布。"
          )
        ).toBeVisible()
      expect(fetch).toHaveBeenCalledWith(
        `/api/v1/web-sites/${id}/releases`,
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ file_id: nextFileId }),
        })
      )
    }
  )
  it.each(["zh-CN", "en-US"])(
    "updates a site from another task without creating a new link in %s",
    async (language) => {
      await i18n.changeLanguage(language)
      const sourceTaskId = "10000000-0000-4000-8000-000000000002"
      const incomingFileId = "20000000-0000-4000-8000-000000000002"
      const currentSite = {
        ...site,
        id: fileId,
        name: "当前任务站点",
        conversation_id: sourceTaskId,
        slug: "current",
        url_path: "/web/current",
      }
      const fetch = vi.fn(async (input: string, options?: RequestInit) => {
        if (options?.method === "POST")
          return success({
            ...site,
            conversation_id: sourceTaskId,
            source_file_id: incomingFileId,
          })
        const url = new URL(input, window.location.origin)
        return success({
          items: url.searchParams.has("conversation_id")
            ? [currentSite]
            : [site, currentSite],
          next_cursor: null,
        })
      })
      vi.stubGlobal("fetch", fetch)
      mount(
        <SiteDialog
          action={{
            kind: "share",
            source: {
              conversationId: sourceTaskId,
              fileId: incomingFileId,
              name: "redesigned.html",
            },
          }}
          onClose={vi.fn()}
        />
      )
      expect(
        screen.getByRole("button", { name: i18n.t("webSites.publish") })
      ).toBeEnabled()
      expect(
        screen.getByRole("radio", { name: i18n.t("webSites.newSite") })
      ).toBeChecked()
      await choosePublishMode("updateExisting")
      expect(
        screen.getByRole("button", { name: i18n.t("webSites.updateSite") })
      ).toBeDisabled()
      expect(
        screen.queryByPlaceholderText(i18n.t("webSites.search"))
      ).not.toBeInTheDocument()
      await userEvent.click(
        await screen.findByRole("combobox", {
          name: i18n.t("webSites.existingSite"),
        })
      )
      expect(
        (await screen.findByPlaceholderText(i18n.t("webSites.search"))).closest(
          '[data-slot="combobox-content"]'
        )
      ).not.toBeNull()
      const options = await screen.findAllByRole("option")
      expect(options).toHaveLength(2)
      expect(options[0]).toHaveTextContent(currentSite.name)
      expect(options[1]).toHaveTextContent(site.url_path)
      await userEvent.click(options[1]!)
      expect(
        screen.queryByPlaceholderText(i18n.t("webSites.search"))
      ).not.toBeInTheDocument()
      expect(
        screen.getByRole("textbox", { name: i18n.t("webSites.url") })
      ).toHaveValue("http://localhost/web/shanhai")
      expect(
        screen.queryByRole("textbox", { name: i18n.t("webSites.slug") })
      ).not.toBeInTheDocument()
      await userEvent.click(
        screen.getByRole("button", { name: i18n.t("webSites.updateSite") })
      )
      expect(
        await screen.findByRole("heading", {
          name: i18n.t("webSites.updatedTitle"),
        })
      ).toBeVisible()
      expect(
        screen.getByRole("textbox", { name: i18n.t("webSites.url") })
      ).toHaveValue("http://localhost/web/shanhai")
      expect(
        fetch.mock.calls.filter(([, options]) => options?.method === "POST")
      ).toEqual([
        [
          `/api/v1/web-sites/${id}/releases`,
          expect.objectContaining({
            body: JSON.stringify({ file_id: incomingFileId }),
          }),
        ],
      ])
    }
  )
  it("loads further targets, searches all owned sites, and preserves selection after an update fails", async () => {
    const later = {
      ...site,
      id: fileId,
      name: "旧站点",
      slug: "old-site",
      url_path: "/web/old-site",
    }
    const fetch = vi.fn(async (input: string, options?: RequestInit) => {
      if (options?.method === "POST")
        return Response.json(
          { success: false, error_code: "WEB_SITE_BUNDLE_INVALID" },
          { status: 400 }
        )
      const url = new URL(input, window.location.origin)
      if (url.searchParams.has("conversation_id"))
        return success({ items: [], next_cursor: null })
      if (
        url.searchParams.has("cursor") ||
        url.searchParams.get("search") === "old-site"
      )
        return success({ items: [later], next_cursor: null })
      if (url.searchParams.get("search"))
        return success({ items: [], next_cursor: null })
      return success({
        items: [site],
        next_cursor: `${site.updated_at}|${site.id}`,
      })
    })
    vi.stubGlobal("fetch", fetch)
    const close = vi.fn()
    mount(
      <SiteDialog
        action={{
          kind: "share",
          source: { conversationId: id, fileId, name: "new.html" },
        }}
        onClose={close}
      />
    )
    await choosePublishMode("updateExisting")
    const target = screen.getByRole("combobox", { name: "选择站点" })
    expect(
      document.querySelector(
        `label[for='${target.id}'] span.text-destructive[aria-hidden='true']`
      )
    ).toHaveTextContent("*")
    expect(target).toHaveAttribute("aria-required", "true")
    await userEvent.click(target)
    await userEvent.click(
      await screen.findByRole("button", { name: "加载更多" })
    )
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining("cursor="),
        expect.anything()
      )
    )
    await userEvent.click(
      await screen.findByRole("option", { name: /旧站点/u })
    )
    expect(close).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "选择站点" })
      ).toHaveAttribute("aria-expanded", "false")
    )
    await userEvent.click(screen.getByRole("combobox", { name: "选择站点" }))
    await userEvent.type(
      await screen.findByRole("combobox", { name: "搜索站点名称或链接" }),
      "missing"
    )
    expect(await screen.findByText(i18n.t("webSites.noResults"))).toBeVisible()
    await userEvent.clear(
      screen.getByRole("combobox", { name: "搜索站点名称或链接" })
    )
    await userEvent.type(
      screen.getByRole("combobox", { name: "搜索站点名称或链接" }),
      "old-site"
    )
    expect(screen.getByRole("button", { name: "更新站点" })).toBeDisabled()
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining("search=old-site"),
        expect.anything()
      )
    )
    await userEvent.click(
      await screen.findByRole("option", { name: /旧站点/u })
    )
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "选择站点" })
      ).toHaveAttribute("aria-expanded", "false")
    )
    await userEvent.click(screen.getByRole("combobox", { name: "选择站点" }))
    const reopenedSearch = await screen.findByRole("combobox", {
      name: "搜索站点名称或链接",
    })
    expect(reopenedSearch).toHaveValue("")
    await waitFor(() => expect(reopenedSearch).toHaveFocus())
    expect(close).not.toHaveBeenCalled()
    await userEvent.keyboard("{Escape}")
    expect(close).not.toHaveBeenCalled()
    expect(screen.getByRole("button", { name: "更新站点" })).toBeEnabled()
    await userEvent.click(screen.getByRole("button", { name: "更新站点" }))
    expect(await screen.findByRole("alert")).toHaveTextContent(
      i18n.t("errors.webSites.bundleInvalid")
    )
    expect(close).not.toHaveBeenCalled()
    expect(screen.getByRole("textbox", { name: "站点链接" })).toHaveValue(
      "http://localhost/web/old-site"
    )
    expect(screen.getByRole("button", { name: "更新站点" })).toBeEnabled()
  })
  it.each(["loading", "empty", "error", "populated"])(
    "dismisses only the site picker on Escape while targets are %s",
    async (state) => {
      let finishLoading: () => void = () => undefined
      const loading = new Promise<void>((resolve) => {
        finishLoading = resolve
      })
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          if (state === "loading") await loading
          if (state === "error") throw new Error("offline")
          return success({
            items: state === "populated" ? [site] : [],
            next_cursor: null,
          })
        })
      )
      const close = vi.fn()
      mount(
        <SiteDialog
          action={{
            kind: "share",
            source: { conversationId: id, fileId, name: "new.html" },
          }}
          onClose={close}
        />
      )
      await choosePublishMode("updateExisting")
      const target = screen.getByRole("combobox", { name: "选择站点" })
      await userEvent.click(target)
      const search = await screen.findByRole("combobox", {
        name: "搜索站点名称或链接",
      })
      await waitFor(() => expect(search).toHaveFocus())
      if (state === "empty")
        expect(
          await screen.findByText(i18n.t("webSites.noUpdateTargets"))
        ).toBeVisible()
      if (state === "error")
        expect(
          await screen.findByRole("button", { name: "重试" })
        ).toBeVisible()
      if (state === "populated")
        expect(
          await screen.findByRole("option", { name: /山海集/u })
        ).toBeVisible()

      try {
        await userEvent.keyboard("{Escape}")
        await waitFor(() =>
          expect(target).toHaveAttribute("aria-expanded", "false")
        )
        expect(close).not.toHaveBeenCalled()
        expect(screen.getByRole("dialog")).toBeVisible()
        await userEvent.keyboard("{Escape}")
        expect(close).toHaveBeenCalledOnce()
      } finally {
        await act(async () => finishLoading())
      }
    }
  )
  it("does not silently create a new site when target loading fails or the list is empty", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("offline"))
    vi.stubGlobal("fetch", fetch)
    mount(
      <SiteDialog
        action={{
          kind: "share",
          source: { conversationId: id, fileId, name: "new.html" },
        }}
        onClose={vi.fn()}
      />
    )
    await choosePublishMode("updateExisting")
    await userEvent.click(screen.getByRole("combobox", { name: "选择站点" }))
    const retry = await screen.findByRole("button", { name: "重试" })
    expect(screen.getByRole("button", { name: "更新站点" })).toBeDisabled()
    fetch.mockImplementation(async () =>
      success({ items: [], next_cursor: null })
    )
    await userEvent.click(retry)
    expect(
      await screen.findByText(i18n.t("webSites.noUpdateTargets"))
    ).toBeVisible()
    expect(screen.getByRole("button", { name: "更新站点" })).toBeDisabled()
    await userEvent.keyboard("{Escape}")
    await choosePublishMode("newSite")
    expect(screen.getByRole("textbox", { name: "站点名称" })).toHaveValue("new")
    expect(
      screen.queryByRole("textbox", { name: "搜索站点名称或链接" })
    ).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "发布站点" })).toBeEnabled()
    expect(
      fetch.mock.calls.every(([, options]) => options?.method !== "POST")
    ).toBe(true)
  })
  it("deletes only the site after displaying the task-preservation explanation", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal("fetch", fetch)
    const close = vi.fn()
    mount(<SiteDialog action={{ kind: "delete", site }} onClose={close} />)
    expect(
      screen.getByText(
        "站点及发布版本将永久删除，地址可被任何人重新使用。原任务和文件仍会保留。"
      )
    ).toBeVisible()
    await userEvent.click(screen.getByRole("button", { name: "删除站点" }))
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(fetch).toHaveBeenCalledWith(
      `/api/v1/web-sites/${id}`,
      expect.objectContaining({ method: "DELETE" })
    )
  })
  it.each(["zh-CN", "en-US"])(
    "keeps the delete dialog compact and left aligned with a readable long site name in %s",
    async (language) => {
      await i18n.changeLanguage(language)
      const fetch = vi.fn()
      vi.stubGlobal("fetch", fetch)
      const close = vi.fn()
      const name = "VeryLongSiteNameWithoutSpaces".repeat(6)
      mount(
        <SiteDialog
          action={{ kind: "delete", site: { ...site, name } }}
          onClose={close}
        />
      )
      const title = screen.getByRole("heading", {
        name: i18n.t("webSites.dialog.delete"),
      })
      expect(title.closest('[data-slot="dialog-header"]')).toHaveClass(
        "items-start",
        "text-left"
      )
      expect(title).toHaveClass("text-base")
      expect(screen.getByText(name)).toHaveClass("[overflow-wrap:anywhere]")
      const confirm = screen.getByRole("button", {
        name: i18n.t("webSites.delete"),
      })
      expect(confirm.closest('[data-slot="dialog-footer"]')).toHaveClass(
        "justify-end"
      )
      expect(confirm).toHaveClass("h-8")
      await userEvent.click(
        screen.getByRole("button", { name: i18n.t("webSites.cancel") })
      )
      expect(close).toHaveBeenCalledOnce()
      expect(fetch).not.toHaveBeenCalled()
    }
  )
  it("only exposes sharing for generated HTML artifacts", () => {
    const view = mount(
      <SiteShareButton
        conversationId={id}
        file={{
          id: fileId,
          name: "page.html",
          size: 10,
          download_available: false,
          kind: "attachment",
        }}
      />
    )
    expect(screen.queryByRole("button", { name: "发布为站点" })).toBeNull()
    view.unmount()
    mount(
      <SiteShareButton
        conversationId={id}
        file={{
          id: fileId,
          name: "page.html",
          size: 10,
          download_available: true,
          kind: "artifact",
        }}
      />
    )
    expect(screen.getByRole("button", { name: "发布为站点" })).toBeVisible()
  })
  it("checks the current site before showing a cached link when reopening", async () => {
    const pending = pendingResponse()
    let reopening = false
    const fetch = vi.fn(async (input: string, options?: RequestInit) => {
      expect(options?.method).toBe("GET")
      expect(
        new URL(input, window.location.origin).searchParams.get(
          "origin_file_id"
        )
      ).toBe(fileId)
      if (reopening) return pending.promise
      return success({ items: [site], next_cursor: null })
    })
    vi.stubGlobal("fetch", fetch)
    mount(
      <SiteShareButton
        conversationId={id}
        file={{
          id: fileId,
          name: "page.html",
          size: 10,
          download_available: true,
          kind: "artifact",
        }}
      />
    )
    await userEvent.click(screen.getByRole("button", { name: "发布为站点" }))
    expect(
      await screen.findByRole("heading", { name: "此网页已有站点" })
    ).toBeVisible()
    expect(screen.getByRole("textbox", { name: "站点链接" })).toHaveValue(
      "http://localhost/web/shanhai"
    )
    expect(
      screen.queryByRole("button", { name: "发布站点" })
    ).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "完成" }))
    reopening = true
    await userEvent.click(screen.getByRole("button", { name: "发布为站点" }))
    expect(
      screen.queryByRole("textbox", { name: "站点链接" })
    ).not.toBeInTheDocument()
    pending.resolve(success({ items: [site], next_cursor: null }))
    expect(
      await screen.findByRole("heading", { name: "此网页已有站点" })
    ).toBeVisible()
    expect(fetch).toHaveBeenCalledTimes(2)
  })
  it("shows an unpublished linked site and allows updating a different site", async () => {
    const unpublished = { ...site, status: "disabled" }
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => success({ items: [unpublished], next_cursor: null }))
    )
    mount(
      <SiteShareButton
        conversationId={id}
        file={{
          id: fileId,
          name: "page.html",
          size: 10,
          download_available: true,
          kind: "artifact",
        }}
      />
    )
    await userEvent.click(screen.getByRole("button", { name: "发布为站点" }))
    expect(
      await screen.findByRole("heading", { name: "此站点未发布" })
    ).toBeVisible()
    await userEvent.click(screen.getByRole("button", { name: "更新其他站点" }))
    expect(screen.getByRole("button", { name: "更新站点" })).toBeDisabled()
    expect(screen.getByRole("combobox", { name: "选择站点" })).toBeVisible()
  })
  it("opens the first-publish form when the HTML has no site", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => success({ items: [], next_cursor: null }))
    )
    mount(
      <SiteShareButton
        conversationId={id}
        file={{
          id: fileId,
          name: "page.html",
          size: 10,
          download_available: true,
          kind: "artifact",
        }}
      />
    )
    await userEvent.click(screen.getByRole("button", { name: "发布为站点" }))
    expect(
      await screen.findByRole("button", { name: "发布站点" })
    ).toBeEnabled()
  })
  it("keeps the publish form focused while rechecking the site on window focus", async () => {
    const user = userEvent.setup()
    const pending = pendingResponse()
    const fetch = vi
      .fn(() => pending.promise)
      .mockResolvedValueOnce(success({ items: [], next_cursor: null }))
    vi.stubGlobal("fetch", fetch)
    mount(
      <SiteShareButton
        conversationId={id}
        file={{
          id: fileId,
          name: "page.html",
          size: 10,
          download_available: true,
          kind: "artifact",
        }}
      />
    )
    await user.click(screen.getByRole("button", { name: "发布为站点" }))
    const name = await screen.findByRole("textbox", { name: "站点名称" })
    const publish = screen.getByRole("button", { name: "发布站点" })
    await user.type(name, " draft")
    act(() => focusManager.onFocus())
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(publish).toBeDisabled())
    expect(name).toHaveFocus()
    await user.paste(" 2")
    pending.resolve(success({ items: [], next_cursor: null }))
    await waitFor(() => expect(publish).toBeEnabled())
    expect(name).toHaveValue("page draft 2")
  })
  it("shows the created site's link when the same HTML is opened again after publishing", async () => {
    let published = false
    const fetch = vi.fn(async (_input: string, options?: RequestInit) => {
      if (options?.method === "POST") {
        published = true
        return success(site)
      }
      return success({ items: published ? [site] : [], next_cursor: null })
    })
    vi.stubGlobal("fetch", fetch)
    mount(
      <SiteShareButton
        conversationId={id}
        file={{
          id: fileId,
          name: "page.html",
          size: 10,
          download_available: true,
          kind: "artifact",
        }}
      />
    )
    await userEvent.click(screen.getByRole("button", { name: "发布为站点" }))
    await userEvent.click(
      await screen.findByRole("button", { name: "发布站点" })
    )
    expect(
      await screen.findByRole("heading", { name: "站点已发布" })
    ).toBeVisible()
    await userEvent.click(screen.getByRole("button", { name: "完成" }))
    await userEvent.click(screen.getByRole("button", { name: "发布为站点" }))
    expect(
      await screen.findByRole("heading", { name: "此网页已有站点" })
    ).toBeVisible()
    expect(screen.getByRole("textbox", { name: "站点链接" })).toHaveValue(
      "http://localhost/web/shanhai"
    )
    expect(
      fetch.mock.calls.filter(([, options]) => options?.method === "POST")
    ).toHaveLength(1)
  })
  it("shows a retryable error if the site lookup fails", async () => {
    let attempt = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        attempt += 1
        if (attempt === 1) throw new Error("offline")
        return success({ items: [site], next_cursor: null })
      })
    )
    mount(
      <SiteShareButton
        conversationId={id}
        file={{
          id: fileId,
          name: "page.html",
          size: 10,
          download_available: true,
          kind: "artifact",
        }}
      />
    )
    await userEvent.click(screen.getByRole("button", { name: "发布为站点" }))
    expect(await screen.findByRole("button", { name: "重试" })).toBeVisible()
    expect(
      screen.queryByRole("button", { name: "发布站点" })
    ).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "重试" }))
    expect(
      await screen.findByRole("heading", { name: "此网页已有站点" })
    ).toBeVisible()
  })
  it("renders the publishing dialog inside an expanded office preview", async () => {
    mount(
      <OfficePreviewShell
        document={{ status: "ready" }}
        fileName="page.html"
        mimeType="text/html"
        controls={
          <SiteShareButton
            conversationId={id}
            file={{
              id: fileId,
              name: "page.html",
              size: 10,
              download_available: true,
              kind: "artifact",
            }}
          />
        }
      >
        <div>preview</div>
      </OfficePreviewShell>
    )
    const preview = screen.getByRole("region", {
      name: "预览文档 page.html",
    })

    await userEvent.click(screen.getByRole("button", { name: "全屏预览文档" }))
    await userEvent.click(screen.getByRole("button", { name: "发布为站点" }))

    const dialog = screen.getByRole("dialog", { name: "发布为站点" })
    expect(preview).toHaveClass("office-preview-pane-expanded")
    expect(preview).toContainElement(
      dialog.closest<HTMLElement>('[data-slot="dialog-portal"]')
    )
  })
  it("keeps Chinese and English keys aligned and supports language fallback", async () => {
    const flatten = (value: object, prefix = ""): string[] =>
      Object.entries(value).flatMap(([key, content]) =>
        typeof content === "string"
          ? [`${prefix}${key}`]
          : flatten(content, `${prefix}${key}.`)
      )
    expect(flatten(webSitesZhCN)).toEqual(flatten(webSitesEnUS))
    const instance = createInstance()
    await instance.init({
      lng: "fr",
      fallbackLng: "zh-CN",
      resources: {
        "zh-CN": { translation: webSitesZhCN },
        "en-US": { translation: webSitesEnUS },
      },
    })
    expect(instance.t("title")).toBe("我的站点")
    await instance.changeLanguage("en-US")
    expect(instance.t("title")).toBe("My sites")
  })
})
