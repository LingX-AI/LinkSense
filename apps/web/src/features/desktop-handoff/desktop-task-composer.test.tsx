import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ApiError } from "@/api/client"
import { getLoginSessionBoundary } from "@/api/session"
import i18n, { supportedLanguages } from "@/i18n"
import {
  desktopTaskKeys,
  readDesktopReceipt,
  readDesktopTask,
  sendDesktopFollowup,
} from "./desktop-task-api"
import { DesktopTaskComposer } from "./desktop-task-composer"
import { desktopHandoffMessages } from "./messages"

vi.mock("./desktop-task-api", { spy: true })

const taskId = "6d178a43-f7d9-4605-9351-762b855b6705"
const accountId = "account-1"
const followup = "Please summarize the last run."

function renderComposer(blockedReason?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const loginSessionBoundary = getLoginSessionBoundary()
  const draftKey = [
    ...desktopTaskKeys.draft(accountId, taskId),
    loginSessionBoundary,
  ]
  function component(reason?: string, allowDraftWhileBlocked = false) {
    return (
      <QueryClientProvider client={client}>
        <DesktopTaskComposer
          accountId={accountId}
          taskId={taskId}
          loginSessionBoundary={loginSessionBoundary}
          blockedReason={reason}
          allowDraftWhileBlocked={allowDraftWhileBlocked}
        />
      </QueryClientProvider>
    )
  }
  const view = render(component(blockedReason))
  return {
    rerender: (reason?: string, allowDraftWhileBlocked?: boolean) =>
      view.rerender(component(reason, allowDraftWhileBlocked)),
    cachedDraft: () => client.getQueryData(draftKey),
  }
}

beforeEach(async () => {
  await i18n.changeLanguage("en-US")
  vi.resetAllMocks()
})

afterEach(cleanup)

describe("local task Web follow-up", () => {
  it("keeps the draft read-only while the original computer is offline or waiting for approval", () => {
    const view = renderComposer()
    const input = screen.getByRole("textbox", { name: "Follow-up message" })
    fireEvent.change(input, { target: { value: followup } })

    view.rerender("The computer is offline.")
    expect(input).toHaveAttribute("readonly")
    expect(input).toHaveValue(followup)
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled()
    expect(screen.getByRole("status")).toHaveTextContent(
      "The computer is offline."
    )

    view.rerender("Waiting for approval on the original computer.")
    expect(input).toHaveAttribute("readonly")
    expect(
      screen.queryByRole("button", { name: "Approve" })
    ).not.toBeInTheDocument()
    expect(sendDesktopFollowup).not.toHaveBeenCalled()

    view.rerender()
    expect(input).not.toHaveAttribute("readonly")
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled()
  })

  it("keeps a draft editable during an online turn and enables sending when it finishes", async () => {
    const view = renderComposer()
    view.rerender("The original computer is working.", true)
    const input = screen.getByRole("textbox", { name: "Follow-up message" })
    const send = screen.getByRole("button", { name: "Send" })
    expect(input).not.toHaveAttribute("readonly")
    fireEvent.change(input, { target: { value: followup } })
    await waitFor(() => expect(input).toHaveValue(followup))
    expect(send).toBeDisabled()
    expect(sendDesktopFollowup).not.toHaveBeenCalled()

    view.rerender()
    expect(input).toHaveValue(followup)
    expect(send).toBeEnabled()
  })

  it("keeps one message pending until the original computer acknowledges it", async () => {
    vi.mocked(sendDesktopFollowup).mockImplementation(async (_task, id) => ({
      request_id: id,
      status: "pending",
    }))
    vi.mocked(readDesktopReceipt).mockImplementation(async (_task, id) => ({
      request_id: id,
      status: "accepted",
    }))
    const view = renderComposer()
    const input = screen.getByRole("textbox", { name: "Follow-up message" })
    fireEvent.change(input, { target: { value: followup } })
    const send = screen.getByRole("button", { name: "Send" })
    await waitFor(() => expect(send).toBeEnabled())
    fireEvent.click(send)

    expect(
      await screen.findByText(
        "Waiting for the original computer to receive your message…"
      )
    ).toBeVisible()
    expect(input).toHaveValue(followup)
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled()

    expect(
      await screen.findByText(
        "Received by the original computer.",
        {},
        { timeout: 3_000 }
      )
    ).toBeVisible()
    expect(input).toHaveValue("")
    expect(view.cachedDraft()).toEqual({ text: "", received: true })
    expect(sendDesktopFollowup).toHaveBeenCalledTimes(1)
    expect(readDesktopReceipt).toHaveBeenCalledTimes(1)
  })

  it("checks access and reuses the same request ID after an uncertain send", async () => {
    vi.mocked(sendDesktopFollowup)
      .mockRejectedValueOnce(
        new ApiError({ status: 0, errorCode: "NETWORK_UNAVAILABLE" })
      )
      .mockImplementationOnce(async (_task, id) => ({
        request_id: id,
        status: "accepted",
      }))
    vi.mocked(readDesktopReceipt).mockRejectedValueOnce(
      new ApiError({ status: 404, errorCode: "NOT_FOUND" })
    )
    vi.mocked(readDesktopTask).mockResolvedValueOnce({
      id: taskId,
      title: "Local task",
      status: "idle",
      device_name: "Office Mac",
      online: true,
      updated_at: "2026-12-12T00:00:00.000Z",
      messages: [],
      history_truncated: false,
    })
    renderComposer()
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: followup },
    })
    const send = screen.getByRole("button", { name: "Send" })
    await waitFor(() => expect(send).toBeEnabled())
    fireEvent.click(send)
    fireEvent.click(
      await screen.findByRole("button", { name: "Check delivery" })
    )

    expect(
      await screen.findByText(
        "The server did not record this message. You can send this request again."
      )
    ).toBeVisible()
    expect(readDesktopTask).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole("button", { name: "Send" }))

    expect(
      await screen.findByText("Received by the original computer.")
    ).toBeVisible()
    const [first, second] = vi.mocked(sendDesktopFollowup).mock.calls
    expect(second).toEqual(first)
    expect(first?.[2]).toBe(followup)
  })
})

describe("local task translations", () => {
  it.each(supportedLanguages)(
    "keeps the counter and all status labels localized in %s",
    (locale) => {
      const source = desktopHandoffMessages["en-US"]
      const messages = desktopHandoffMessages[locale]
      expect(Object.keys(messages)).toEqual(Object.keys(source))
      expect(Object.keys(messages.status)).toEqual(Object.keys(source.status))
      expect(
        i18n.getFixedT(locale)("desktopHandoff.count", {
          count: 12,
          limit: 32000,
        })
      ).toMatch(/12 \/ 32000/u)
      expect(
        i18n.getFixedT(locale)("desktopHandoff.status.waiting_for_approval")
      ).toBe(messages.status.waiting_for_approval)
    }
  )
})
