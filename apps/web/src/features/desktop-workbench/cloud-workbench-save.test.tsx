import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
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

import { initializeDesktopHost } from "@/adapters/desktop/desktop-adapter"
import { beginLoginSession, getLoginSessionBoundary } from "@/api/session"
import { ThemeContext } from "@/app/theme-state"
import { NotificationCenter } from "@/components/feedback/notification-toast"
import i18n from "@/i18n"

import { CloudWorkbench } from "./cloud-workbench"

const native = vi.hoisted(() => ({
  save: vi.fn(),
  reveal: vi.fn(),
  cancel: vi.fn(),
  fetch: vi.fn(),
}))

vi.mock("@mygo-plugins/fetch", () => ({ fetch: native.fetch }))
vi.mock("mygo-runtime", () => ({ isMyGo: () => true }))
vi.mock("@/adapters/desktop/mygo", () => ({
  events: {
    desktopNotificationClick: { on: () => () => undefined },
  },
  Desktop: {
    info: async () => ({
      bridgeVersion: 1,
      serverUrl: "https://fixture.example",
      platform: "darwin",
      version: "0.1.0",
      desktopWorkbench: true,
    }),
    notificationsSupported: async () => false,
    saveCloudWorkbenchArtifact: native.save,
    revealArtifactDownload: native.reveal,
    cancelArtifactDownload: native.cancel,
  },
}))
vi.mock("@/features/conversations/use-conversation-events", () => ({
  useConversationEvents: () => ({ reconnectingWarningVisible: false }),
}))
vi.mock("@/features/conversations/conversation-office-preview", () => ({
  ConversationFilePreview: () => <p>Preview text</p>,
}))

const conversationId = "20000000-0000-4000-8000-000000000001"
const fileId = "40000000-0000-4000-8000-000000000001"
const suggestedName = "report.txt"
const savedName = "Renamed & saved.txt"
const handle = "a".repeat(43)
const savedLabel = () => i18n.t("taskArtifacts.saved", { name: savedName })
const finderLabel = () => i18n.t("taskArtifacts.showInFinder")
const artifactLabel = () => i18n.t("desktopWorkbench.artifacts")
const railQuery = "(min-width: 1184px)"

vi.mock("./cloud-conversations", async (original) => ({
  ...(await original<typeof import("./cloud-conversations")>()),
  listDesktopCloudConversations: async () => ({ items: [], next_cursor: null }),
  readDesktopCloudConversation: async () => ({
    id: conversationId,
    title: "Cloud chat",
    execution_status: "completed",
    files: [
      {
        id: fileId,
        name: suggestedName,
        kind: "artifact",
        mime_type: "text/plain",
        download_available: true,
      },
    ],
  }),
}))

function renderReader() {
  return render(
    <ThemeContext.Provider
      value={{
        theme: "light",
        setTheme: vi.fn(),
        uiFontSize: 14,
        setUiFontSize: vi.fn(),
      }}
    >
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <CloudWorkbench
            conversationId={conversationId}
            ownerId="cloud-owner"
            login={getLoginSessionBoundary()}
          />
          <NotificationCenter />
        </QueryClientProvider>
      </MemoryRouter>
    </ThemeContext.Provider>
  )
}

function findListSave() {
  return screen.findByRole("button", {
    name: i18n.t("desktopWorkbench.saveFile", { name: suggestedName }),
  })
}

function mockArtifactRailViewport(initiallyWide: boolean) {
  const original = window.matchMedia.bind(window)
  const rail = {
    ...original(railQuery),
    matches: initiallyWide,
  }
  const events = new EventTarget()
  rail.addEventListener = events.addEventListener.bind(events)
  rail.removeEventListener = events.removeEventListener.bind(events)
  vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    query === railQuery ? rail : original(query)
  )
  return (wide: boolean) =>
    act(() => {
      rail.matches = wide
      events.dispatchEvent(new Event("change"))
    })
}

function pendingSave() {
  let resolve: (receipt: unknown) => void = () => {
    throw new Error("Save fixture was not initialized")
  }
  const promise = new Promise<unknown>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

async function openPreview(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole("button", {
      name: i18n.t("desktopWorkbench.previewFile", { name: suggestedName }),
    })
  )
  const dialog = await screen.findByRole("dialog", { name: suggestedName })
  const preview = within(dialog)
  expect(await preview.findByText("Preview text")).toBeVisible()
  return preview
}

describe("Cloud workbench Save As", () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    native.reveal.mockResolvedValue(undefined)
    native.cancel.mockResolvedValue(undefined)
    beginLoginSession("sign-in")
    await i18n.changeLanguage("en-US")
    await initializeDesktopHost()
  })

  afterEach(() => {
    act(() => {
      beginLoginSession("sign-out")
    })
    cleanup()
    vi.restoreAllMocks()
  })

  it("cancels quietly and offers the actual saved name after the native stream finishes", async () => {
    const saving = pendingSave()
    native.save
      .mockReturnValueOnce(saving.promise)
      .mockResolvedValueOnce({ name: savedName, handle })
    const user = userEvent.setup()
    renderReader()
    const save = await findListSave()
    await user.click(save)
    expect(save).toBeDisabled()
    await user.click(save)
    expect(native.save).toHaveBeenCalledExactlyOnceWith(
      conversationId,
      fileId,
      suggestedName
    )
    await act(async () => saving.resolve(null))
    expect(save).toBeEnabled()
    expect(document.querySelector("[data-sonner-toast]")).toBeNull()
    expect(native.reveal).not.toHaveBeenCalled()

    await user.click(save)
    expect(await screen.findByText(savedLabel())).toBeVisible()
    const finder = await screen.findByRole("button", { name: finderLabel() })
    expect(native.reveal).not.toHaveBeenCalled()
    expect(native.fetch).not.toHaveBeenCalled()
    finder.focus()
    await user.keyboard("{Enter}")
    expect(native.reveal).toHaveBeenCalledExactlyOnceWith(handle)
  })

  it("shows a successful passive notification when the host has no Finder handle", async () => {
    native.save.mockResolvedValue({ name: savedName })
    const user = userEvent.setup()
    renderReader()
    await user.click(await findListSave())
    expect(await screen.findByText(savedLabel())).toBeVisible()
    expect(screen.queryByRole("button", { name: finderLabel() })).toBeNull()
    expect(native.reveal).not.toHaveBeenCalled()
  })

  it("keeps preview open and makes the Finder action reachable inside its keyboard scope", async () => {
    native.save
      .mockResolvedValueOnce({ name: savedName, handle })
      .mockResolvedValueOnce(null)
    const user = userEvent.setup()
    renderReader()
    const preview = await openPreview(user)
    const save = preview.getByRole("button", {
      name: i18n.t("desktopWorkbench.saveAs"),
    })
    await user.click(save)
    const finder = await preview.findByRole("button", { name: finderLabel() })
    expect(preview.getByRole("status")).toHaveTextContent(savedLabel())
    expect(document.querySelector("[data-sonner-toast]")).toBeNull()
    expect(native.reveal).not.toHaveBeenCalled()
    await user.click(save)
    await waitFor(() => expect(save).toBeEnabled())
    expect(preview.getByRole("status")).toHaveTextContent(savedLabel())
    const close = preview.getByRole("button", {
      name: i18n.t("officePreview.close"),
    })
    close.focus()
    await user.tab({ shift: true })
    expect(save).toHaveFocus()
    await user.tab({ shift: true })
    expect(finder).toHaveFocus()
    await user.keyboard("{Enter}")
    expect(native.reveal).toHaveBeenCalledExactlyOnceWith(handle)
    expect(save).toHaveFocus()
    expect(preview.queryByRole("button", { name: finderLabel() })).toBeNull()
    expect(preview.getByText("Preview text")).toBeVisible()
  })

  it("previews and saves in the wide rail, then returns focus to the file and panel toggle", async () => {
    mockArtifactRailViewport(true)
    native.save.mockResolvedValue({ name: savedName, handle })
    const user = userEvent.setup()
    renderReader()
    const toggle = await screen.findByRole("button", { name: artifactLabel() })
    const header = screen.getByRole("heading", { name: "Cloud chat" }).closest("header")
    if (!header) throw new Error("Missing task header")
    expect(within(header).getByText(i18n.t("desktopWorkbench.cloud"))).toBeVisible()
    expect(within(header).getByRole("status")).toHaveTextContent(
      i18n.t("statuses.completed")
    )
    const transcript = screen.getByText(i18n.t("desktopWorkbench.noMessages"))
    expect(toggle).toHaveAttribute("aria-expanded", "false")
    await user.click(toggle)
    expect(toggle).toHaveAttribute("aria-expanded", "true")
    const rail = document.getElementById("desktop-cloud-artifact-rail")
    if (!rail) throw new Error("Missing artifact rail")
    const panel = within(rail)
    expect(panel.getByRole("heading", { name: artifactLabel() })).toHaveFocus()
    const card = panel.getByRole("button", {
      name: i18n.t("desktopWorkbench.previewFile", { name: suggestedName }),
    })
    card.focus()
    await user.keyboard("{Enter}")
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(transcript).toBeVisible()
    expect(await panel.findByText("Preview text")).toBeVisible()
    const back = panel.getByRole("button", {
      name: i18n.t("desktopWorkbench.backToArtifacts"),
    })
    expect(back).toHaveFocus()
    const save = panel.getByRole("button", {
      name: i18n.t("desktopWorkbench.saveAs"),
    })
    expect(save.closest("header")).toContainElement(back)
    await user.click(save)
    expect(native.save).toHaveBeenCalledExactlyOnceWith(
      conversationId,
      fileId,
      suggestedName
    )
    const finder = await panel.findByRole("button", { name: finderLabel() })
    expect(panel.getByRole("status")).toHaveTextContent(savedLabel())
    expect(native.reveal).not.toHaveBeenCalled()
    await user.click(finder)
    expect(native.reveal).toHaveBeenCalledExactlyOnceWith(handle)
    expect(save).toHaveFocus()

    await user.keyboard("{Escape}")
    expect(panel.queryByText("Preview text")).toBeNull()
    expect(card).toHaveFocus()
    await user.click(
      panel.getByRole("button", {
        name: i18n.t("desktopWorkbench.closeArtifacts"),
      })
    )
    expect(toggle).toHaveAttribute("aria-expanded", "false")
    expect(toggle).toHaveFocus()
  })

  it("moves the open preview between the rail and dialog when the window resizes", async () => {
    const resize = mockArtifactRailViewport(true)
    const user = userEvent.setup()
    const previewLabel = i18n.t("desktopWorkbench.previewFile", {
      name: suggestedName,
    })
    renderReader()
    const toggle = await screen.findByRole("button", { name: artifactLabel() })
    await user.click(toggle)
    const rail = document.getElementById("desktop-cloud-artifact-rail")
    if (!rail) throw new Error("Missing artifact rail")
    const panel = within(rail)
    const card = panel.getByRole("button", { name: previewLabel })
    await user.click(card)
    expect(await panel.findByText("Preview text")).toBeVisible()

    resize(false)
    const dialog = await screen.findByRole("dialog", { name: suggestedName })
    expect(card).not.toBeInTheDocument()
    const close = within(dialog).getByRole("button", {
      name: i18n.t("officePreview.close"),
    })
    expect(await within(dialog).findByText("Preview text")).toBeVisible()
    await waitFor(() => expect(close).toHaveFocus())

    resize(true)
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(await panel.findByText("Preview text")).toBeVisible()
    const back = panel.getByRole("button", {
      name: i18n.t("desktopWorkbench.backToArtifacts"),
    })
    await waitFor(() => expect(back).toHaveFocus())
    await user.click(back)
    expect(panel.getByRole("button", { name: previewLabel })).toHaveFocus()
  })

  it("returns focus to the transcript file when closing the narrow preview", async () => {
    mockArtifactRailViewport(false)
    const user = userEvent.setup()
    renderReader()
    const file = await screen.findByRole("button", {
      name: i18n.t("desktopWorkbench.previewFile", { name: suggestedName }),
    })
    const preview = await openPreview(user)
    const close = preview.getByRole("button", {
      name: i18n.t("officePreview.close"),
    })
    await waitFor(() => expect(close).toHaveFocus())
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await waitFor(() => expect(file).toHaveFocus())
  })

  it("releases a late completed receipt if the account already signed out", async () => {
    const saving = pendingSave()
    native.save.mockReturnValue(saving.promise)
    const user = userEvent.setup()
    renderReader()
    await user.click(await findListSave())
    act(() => {
      beginLoginSession("sign-out")
    })
    await act(async () => saving.resolve({ name: savedName, handle }))

    expect(native.cancel).toHaveBeenCalledExactlyOnceWith(handle)
    expect(screen.queryByText(savedLabel())).toBeNull()
    expect(screen.queryByRole("button", { name: finderLabel() })).toBeNull()
    expect(native.reveal).not.toHaveBeenCalled()
  })

  it("rejects a native receipt that contains a filesystem path", async () => {
    native.save.mockResolvedValue({
      name: "/fixture/private/renamed.txt",
      handle,
    })
    const user = userEvent.setup()
    renderReader()
    await user.click(await findListSave())
    expect(
      await screen.findByText(
        i18n.t("desktopWorkbench.saveFailed").replace(/\.$/u, "")
      )
    ).toBeVisible()
    expect(screen.queryByText(/fixture\/private/)).toBeNull()
    expect(screen.queryByRole("button", { name: finderLabel() })).toBeNull()
  })
})
