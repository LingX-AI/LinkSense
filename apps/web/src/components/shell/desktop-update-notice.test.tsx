import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  getDesktopUpdateRequired,
  reloadDesktopPage,
} from "@/adapters/desktop/desktop-adapter"
import i18n from "@/i18n"
import { DesktopUpdateNotice } from "./desktop-update-notice"

vi.mock("@/adapters/desktop/desktop-adapter", () => ({
  getDesktopUpdateRequired: vi.fn(),
  isMacDesktopHost: () => false,
  reloadDesktopPage: vi.fn(),
  subscribeDesktopUpdate: () => () => undefined,
}))
vi.mock("@/features/desktop-update/desktop-update-control", () => ({
  DesktopUpdateControl: ({
    trailingAction,
  }: {
    trailingAction: React.ReactNode
  }) => trailingAction,
}))

beforeEach(async () => {
  await i18n.changeLanguage("en-US")
  vi.mocked(getDesktopUpdateRequired).mockReturnValue(true)
  vi.mocked(reloadDesktopPage).mockReset()
})

afterEach(cleanup)

it("asks the native host to reload once and keeps the notice open on cancel", async () => {
  let finish: (() => void) | undefined
  vi.mocked(reloadDesktopPage).mockReturnValue(
    new Promise<void>((_resolve, reject) => {
      finish = () => reject(new Error("DESKTOP_ARTIFACT_DISCARD_CANCELED"))
    })
  )
  render(<DesktopUpdateNotice />)
  const button = screen.getByRole("button", { name: i18n.t("common.retry") })
  fireEvent.click(button)
  fireEvent.click(button)
  expect(reloadDesktopPage).toHaveBeenCalledTimes(1)
  expect(button).toHaveAttribute("aria-busy", "true")
  await act(async () => {
    finish?.()
  })
  expect(button).not.toHaveAttribute("aria-busy")
  expect(screen.getByRole("dialog")).toBeInTheDocument()
  expect(screen.queryByRole("alert")).not.toBeInTheDocument()
})

it.each([
  [
    "DESKTOP_ARTIFACT_SAVE_IN_PROGRESS",
    "Wait for the file to finish saving.",
  ],
  ["INTERNAL_TEST_ERROR", null],
])(
  "keeps the notice actionable when reload fails with %s",
  async (code, message) => {
    vi.mocked(reloadDesktopPage).mockRejectedValue(new Error(code))
    render(<DesktopUpdateNotice />)
    const button = screen.getByRole("button", { name: i18n.t("common.retry") })
    fireEvent.click(button)
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        message ?? i18n.t("errors.unknown")
      )
    )
    expect(button).not.toHaveAttribute("aria-busy")
    expect(screen.queryByText(code)).not.toBeInTheDocument()
  }
)

it("does not render a desktop retry notice in the browser", () => {
  vi.mocked(getDesktopUpdateRequired).mockReturnValue(false)
  render(<DesktopUpdateNotice />)
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  expect(reloadDesktopPage).not.toHaveBeenCalled()
})
