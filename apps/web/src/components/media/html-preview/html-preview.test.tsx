import {
  htmlPreviewAnnotationFocusMessageType,
  htmlPreviewAnnotationFramesMessageType,
} from "./html-preview-annotations"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { HtmlPreview } from "@/components/media/html-preview/html-preview"
import { htmlPreviewReadyMessageType } from "@/components/media/html-preview/html-preview-fit"
import {
  htmlPreviewAnnotationModeMessageType,
  htmlPreviewSelectionMessageType,
  htmlPreviewSelectionClearMessageType,
} from "@/components/media/html-preview/html-preview-selection"
import {
  htmlPreviewShellInitializeMessageType,
  htmlPreviewShellReadyMessageType,
} from "@/components/media/html-preview/html-preview-shell"
import type { HtmlSelection } from "@/components/media/html-preview/html-preview.types"
import i18n from "@/i18n"

beforeEach(async () => {
  await i18n.changeLanguage("zh-CN")
  document.documentElement.style.setProperty("--app-selection", "#0b73e0")
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  document.documentElement.style.removeProperty("--app-selection")
  delete document.documentElement.dataset.theme
})

function sendInteractionReady(frame: HTMLIFrameElement, deferredFit = false) {
  if (!frame.contentWindow) {
    throw new Error("HTML preview iframe window expected")
  }
  fireEvent(
    window,
    new MessageEvent("message", {
      source: frame.contentWindow,
      data: {
        type: htmlPreviewReadyMessageType,
        deferredFit,
        resourceState: "complete",
      },
    })
  )
}

function sendInteractionShellReady(
  frame: HTMLIFrameElement,
  previewId: string
) {
  if (!frame.contentWindow) {
    throw new Error("HTML preview iframe window expected")
  }
  fireEvent(
    window,
    new MessageEvent("message", {
      source: frame.contentWindow,
      data: { type: htmlPreviewShellReadyMessageType, previewId },
    })
  )
}

function sendSelection(
  frame: HTMLIFrameElement,
  selection: HtmlSelection | null
) {
  if (!frame.contentWindow) {
    throw new Error("HTML preview iframe window expected")
  }
  fireEvent(
    window,
    new MessageEvent("message", {
      source: frame.contentWindow,
      data: {
        type: htmlPreviewSelectionMessageType,
        selection,
        anchor: selection === null ? null : { right: 220, top: 20, bottom: 80 },
      },
    })
  )
}

const selectionAction = (onSubmit = vi.fn().mockResolvedValue(undefined)) => ({
  label: "问 LinkSense",
  shortcutLabel: "⌘I",
  promptLabel: "针对所选内容询问 LinkSense",
  placeholder: "描述修改",
  submitLabel: "发送",
  errorMessage: "发送失败",
  onSubmit,
})

describe("HTML preview", () => {
  it("keeps the same running frame while styles load beyond the startup timeout", async () => {
    vi.useFakeTimers()
    render(
      <HtmlPreview
        document={{
          status: "ready",
          content: new TextEncoder().encode("<p>Available content</p>"),
        }}
        fileName="slow-styles.html"
      />
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40)
    })
    const frame = screen.getByTestId(
      "html-preview-interaction-frame"
    ) as HTMLIFrameElement
    fireEvent(
      window,
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: { type: "linksense:html-preview:runtime-started" },
      })
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    expect(screen.getByTestId("html-preview-interaction-frame")).toBe(frame)
    expect(screen.getByRole("status")).toHaveTextContent("正在加载文档")
    expect(frame).toHaveAttribute("data-html-preview-attempt", "0")
  })

  it("shows available content and a retry warning when the resource wait expires", async () => {
    render(
      <HtmlPreview
        document={{
          status: "ready",
          content: new TextEncoder().encode("<p>Available content</p>"),
        }}
        fileName="slow-styles.html"
      />
    )
    const frame = (await screen.findByTestId(
      "html-preview-interaction-frame"
    )) as HTMLIFrameElement
    fireEvent(
      window,
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: {
          type: htmlPreviewReadyMessageType,
          deferredFit: false,
          resourceState: "timeout",
        },
      })
    )
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
    expect(screen.getByText("页面的部分内容仍在加载")).toBeVisible()
    expect(screen.getByRole("button", { name: "重试" })).toBeVisible()
    expect(screen.getByTestId("html-preview-interaction-frame")).toBe(frame)
  })

  it("clears a resource warning and starts a fresh frame immediately on explicit retry", async () => {
    render(
      <HtmlPreview
        document={{
          status: "ready",
          content: new TextEncoder().encode("<p>Available content</p>"),
        }}
        fileName="page.html"
      />
    )
    const first = (await screen.findByTestId(
      "html-preview-interaction-frame"
    )) as HTMLIFrameElement
    fireEvent(
      window,
      new MessageEvent("message", {
        source: first.contentWindow,
        data: {
          type: "linksense:html-preview:resource-error",
          resource: "style.css",
        },
      })
    )
    sendInteractionReady(first)
    expect(screen.getByText("页面的部分内容未能加载")).toBeVisible()
    fireEvent.click(screen.getByRole("button", { name: "重试" }))
    const next = screen.getByTestId(
      "html-preview-interaction-frame"
    ) as HTMLIFrameElement
    expect(next).not.toBe(first)
    sendInteractionReady(next)
    expect(screen.queryByText("页面的部分内容未能加载")).not.toBeInTheDocument()
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
  })

  it("releases the loading overlay if a running runtime does not report resource completion", async () => {
    vi.useFakeTimers()
    render(
      <HtmlPreview
        document={{
          status: "ready",
          content: new TextEncoder().encode("<p>Available content</p>"),
        }}
        fileName="page.html"
      />
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40)
    })
    const frame = screen.getByTestId(
      "html-preview-interaction-frame"
    ) as HTMLIFrameElement
    fireEvent(
      window,
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: { type: "linksense:html-preview:runtime-started" },
      })
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
    expect(screen.getByTestId("html-preview-interaction-frame")).toBe(frame)
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
    expect(screen.getByText("页面的部分内容仍在加载")).toBeVisible()
  })

  it("uses the resource entry directory and displays recoverable incomplete-content details", async () => {
    const retry = vi.fn()
    const source = {
      session_id: "a".repeat(64),
      entry_url: `/html-preview/${"a".repeat(64)}/pages/index.html`,
      html: "<h1>Content</h1>",
      expires_at: "2099-01-01T00:00:00.000Z",
      missing_resources: ["assets/style.css"],
    }
    render(
      <HtmlPreview
        document={{
          status: "ready",
          content: new TextEncoder().encode(source.html),
        }}
        source={source}
        fileName="page.html"
        onRetry={retry}
      />
    )
    const frame = await screen.findByTestId("html-preview-interaction-frame")
    expect(frame.getAttribute("src")).toContain(
      `${source.entry_url}?previewId=`
    )
    expect(frame).toHaveAttribute("referrerpolicy", "no-referrer")
    expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin")
    expect(screen.getByText("页面的部分内容未能加载")).toBeVisible()
    await userEvent.click(screen.getByText("查看未加载的文件"))
    expect(screen.getByText("assets/style.css")).toBeVisible()
    await userEvent.click(screen.getByRole("button", { name: "重试" }))
    expect(retry).toHaveBeenCalledOnce()
  })
  it("loads the complete interactive artifact and local selection runtime through the isolated shell", async () => {
    render(
      <HtmlPreview
        document={{
          status: "ready",
          content: new TextEncoder().encode(
            `<!doctype html>
              <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
              <style>@keyframes reveal { from { opacity: 0 } to { opacity: 1 } }</style>
              <script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4"></script>
              <button class="rounded-xl" style="animation: reveal 2s both" onclick="window.clicked = true">继续</button>
              <script type="module">import("https://cdn.jsdelivr.net/npm/motion@11.11.17/+esm")</script>`
          ),
        }}
        fileName="interactive.html"
        onClose={vi.fn()}
      />
    )

    const interactionFrame = (await screen.findByTestId(
      "html-preview-interaction-frame"
    )) as HTMLIFrameElement
    const previewId = new URL(
      interactionFrame.src,
      window.location.href
    ).searchParams.get("previewId")
    if (!interactionFrame.contentWindow || !previewId) {
      throw new Error("Isolated HTML preview shell expected")
    }
    const postMessage = vi.spyOn(interactionFrame.contentWindow, "postMessage")

    expect(interactionFrame).toHaveAttribute(
      "src",
      expect.stringContaining("/assistant-html-preview-shell.html?")
    )
    expect(interactionFrame).not.toHaveAttribute("srcdoc")

    sendInteractionShellReady(interactionFrame, previewId)

    expect(postMessage).toHaveBeenCalledWith(
      {
        type: htmlPreviewShellInitializeMessageType,
        previewId,
        html: expect.stringContaining('onclick="window.clicked = true"'),
      },
      "*"
    )
    const initializedMessage = postMessage.mock.calls[0]?.[0]
    if (
      typeof initializedMessage !== "object" ||
      initializedMessage === null ||
      !("html" in initializedMessage) ||
      typeof initializedMessage.html !== "string"
    ) {
      throw new Error("Initialized HTML preview document expected")
    }
    expect(initializedMessage.html).toContain("@keyframes reveal")
    expect(initializedMessage.html).toContain("animation: reveal 2s both")
    expect(initializedMessage.html).toContain(
      "https://fonts.googleapis.com/css2?family=Inter"
    )
    expect(initializedMessage.html).toContain(
      "https://cdn.jsdelivr.net/npm/motion@11.11.17/+esm"
    )
    expect(initializedMessage.html).toContain(
      "data-linksense-trusted-preview-runtime"
    )
    expect(initializedMessage.html).toContain("selecto.min")
    expect(initializedMessage.html).toContain(
      "https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4"
    )
    expect(initializedMessage.html).not.toContain("Content-Security-Policy")
  })

  it("enables annotation on the same live iframe without replacing the page", async () => {
    render(
      <HtmlPreview
        document={{
          status: "ready",
          content: new TextEncoder().encode(
            '<!doctype html><button onclick="window.clicked = true">继续</button>'
          ),
        }}
        fileName="interactive.html"
        selectionAction={selectionAction()}
        onClose={vi.fn()}
      />
    )

    const interactionFrame = (await screen.findByTestId(
      "html-preview-interaction-frame"
    )) as HTMLIFrameElement
    const postMessage = vi.spyOn(interactionFrame.contentWindow!, "postMessage")
    const interactionSandbox =
      interactionFrame.getAttribute("sandbox")?.split(/\s+/u) ?? []
    expect(interactionSandbox).toEqual(
      expect.arrayContaining([
        "allow-downloads",
        "allow-forms",
        "allow-modals",
        "allow-orientation-lock",
        "allow-pointer-lock",
        "allow-popups",
        "allow-popups-to-escape-sandbox",
        "allow-presentation",
        "allow-scripts",
        "allow-storage-access-by-user-activation",
      ])
    )
    expect(interactionSandbox).not.toContain("allow-same-origin")
    expect(interactionSandbox).not.toContain("allow-top-navigation")
    expect(interactionSandbox).not.toContain("allow-top-navigation-by-user-activation")
    expect(interactionSandbox).not.toContain("allow-top-navigation-to-custom-protocols")

    const modeButton = screen.getByRole("button", {
      name: "进入 HTML 标注模式",
    })
    expect(modeButton).toHaveClass(
      "bg-primary-action",
      "text-primary-foreground"
    )
    expect(modeButton).toBeDisabled()
    fireEvent.load(interactionFrame)
    sendInteractionReady(interactionFrame)
    await waitFor(() => expect(modeButton).not.toBeDisabled())
    await userEvent.click(modeButton)

    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: htmlPreviewAnnotationModeMessageType,
          enabled: true,
          selectionColor: "#0b73e0",
        },
        "*"
      )
    )
    expect(
      screen.getByRole("button", { name: "退出 HTML 标注模式" })
    ).toHaveAttribute("aria-pressed", "true")
    expect(modeButton).toHaveClass(
      "bg-primary-action",
      "text-primary-foreground"
    )
    expect(screen.getByTestId("html-preview-interaction-frame")).toBe(
      interactionFrame
    )
    expect(interactionFrame).toHaveAttribute("aria-hidden", "false")
    expect(
      screen.queryByTestId("html-preview-annotation-frame")
    ).not.toBeInTheDocument()
  })

  it.each([true, false])(
    "clears the iframe selection only after a successful submission (success=%s)",
    async (succeeds) => {
      const onSubmit = vi.fn(async () => {
        if (!succeeds) throw new Error("annotation_save_failed")
      })
      render(
        <HtmlPreview
          document={{
            status: "ready",
            content: new TextEncoder().encode(
              '<!doctype html><html><body><h1 id="hero">欢迎</h1></body></html>'
            ),
          }}
          fileName="landing.html"
          selectionAction={selectionAction(onSubmit)}
          onClose={vi.fn()}
        />
      )

      const frame = (await screen.findByTestId(
        "html-preview-interaction-frame"
      )) as HTMLIFrameElement
      if (!frame.contentWindow) throw new Error("Missing iframe window")
      const postMessage = vi.spyOn(frame.contentWindow, "postMessage")
      fireEvent.load(frame)
      sendInteractionReady(frame)
      await userEvent.click(
        screen.getByRole("button", { name: "进入 HTML 标注模式" })
      )
      sendSelection(frame, {
        elements: [
          {
            selector: "#hero",
            domPath: [0],
            tagName: "h1",
            id: "hero",
            classNames: [],
            text: "欢迎",
            outerHtml: '<h1 id="hero">欢迎</h1>',
            attributes: {},
            bounds: { x: 20, y: 20, width: 200, height: 60 },
          },
        ],
      })

      const askButton = await screen.findByRole("button", {
        name: /问 LinkSense/u,
      })
      await userEvent.click(askButton)
      await userEvent.type(
        screen.getByRole("textbox", { name: "针对所选内容询问 LinkSense" }),
        "改为英文"
      )
      await userEvent.click(screen.getByRole("button", { name: "发送" }))

      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          elements: [
            expect.objectContaining({
              selector: "#hero",
              tagName: "h1",
              text: "欢迎",
            }),
          ],
        }),
        "改为英文"
      )
      const clearMessage = {
        type: htmlPreviewSelectionClearMessageType,
        selectors: ["#hero"],
      }
      if (succeeds) {
        await waitFor(() =>
          expect(postMessage).toHaveBeenCalledWith(clearMessage, "*")
        )
        sendSelection(frame, null)
        expect(
          screen.queryByRole("button", { name: /问 LinkSense/u })
        ).toBeNull()
      } else {
        expect(await screen.findByRole("alert")).toBeVisible()
        expect(postMessage).not.toHaveBeenCalledWith(clearMessage, "*")
        expect(
          screen.getByRole("textbox", { name: "针对所选内容询问 LinkSense" })
        ).toHaveValue("改为英文")
      }
    }
  )

  it("draws one numbered frame for a saved annotation containing multiple elements", async () => {
    const content = new TextEncoder().encode(
      '<!doctype html><html><body><h1 id="hero">欢迎</h1><p id="caption">说明</p></body></html>'
    )
    const preview = () => (
      <HtmlPreview
        document={{
          status: "ready",
          content,
        }}
        fileName="landing.html"
        annotationMarkers={[
          {
            id: "draft-1",
            index: 1,
            selection: {
              elements: [
                {
                  selector: "#hero",
                  domPath: [0],
                  tagName: "h1",
                  id: "hero",
                  classNames: [],
                  text: "欢迎",
                  outerHtml: '<h1 id="hero">欢迎</h1>',
                  attributes: {},
                  bounds: { x: 20, y: 30, width: 200, height: 60 },
                },
                {
                  selector: "#caption",
                  domPath: [1],
                  tagName: "p",
                  classNames: [],
                  attributes: {},
                  bounds: { x: 20, y: 100, width: 200, height: 20 },
                },
              ],
            },
          },
        ]}
        onClose={vi.fn()}
      />
    )
    const { rerender } = render(preview())

    const interactionFrame = await screen.findByTestId<HTMLIFrameElement>(
      "html-preview-interaction-frame"
    )
    sendInteractionReady(interactionFrame)
    const postFrames = (
      left: number,
      top: number,
      width: number,
      height: number
    ) =>
      fireEvent(
        window,
        new MessageEvent("message", {
          source: interactionFrame.contentWindow,
          data: {
            type: htmlPreviewAnnotationFramesMessageType,
            frames: [
              {
                id: "draft-1",
                index: 1,
                left,
                top,
                width,
                height,
              },
            ],
          },
        })
      )
    expect(
      screen.queryByTestId("html-preview-annotation-overlay")
    ).not.toBeInTheDocument()
    postFrames(20, 30, 200, 90)
    const overlay = await screen.findByTestId("html-preview-annotation-overlay")
    const frame = overlay.querySelector<HTMLElement>(
      '[data-html-annotation-frame="draft-1"]'
    )
    expect(frame).toHaveStyle({
      left: "20px",
      top: "30px",
      width: "200px",
      height: "90px",
    })
    postFrames(40, 10, 300, 135)
    expect(frame).toHaveStyle({
      left: "40px",
      top: "10px",
      width: "300px",
      height: "135px",
    })
    expect(frame).toHaveTextContent("1")
    expect(
      overlay.querySelectorAll("[data-html-annotation-frame]")
    ).toHaveLength(1)
    expect(
      overlay.querySelectorAll(".office-annotation-number-bubble")
    ).toHaveLength(1)
    rerender(preview())
    expect(
      screen.getByTestId("html-preview-annotation-overlay")
    ).toContainElement(frame)
    expect(
      screen.queryByRole("button", { name: /问 LinkSense/u })
    ).not.toBeInTheDocument()
  })

  it("asks the isolated HTML preview to reveal a saved annotation", async () => {
    const documentState = {
      status: "ready" as const,
      content: new TextEncoder().encode(
        '<!doctype html><html><body><h1 id="hero">欢迎</h1></body></html>'
      ),
    }
    const marker = {
      id: "draft-focus",
      index: 1,
      selection: {
        elements: [
          {
            selector: "#hero",
            domPath: [0],
            tagName: "h1",
            id: "hero",
            classNames: [] as string[],
            text: "欢迎",
            outerHtml: '<h1 id="hero">欢迎</h1>',
            attributes: {},
            bounds: { x: 600, y: 900, width: 200, height: 60 },
          },
        ],
      },
    }
    render(
      <HtmlPreview
        document={documentState}
        fileName="locate.html"
        annotationMarkers={[marker]}
        annotationNavigation={{ id: marker.id, sequence: 1 }}
        onClose={vi.fn()}
      />
    )

    const interactionFrame = (await screen.findByTestId(
      "html-preview-interaction-frame"
    )) as HTMLIFrameElement
    if (!interactionFrame.contentWindow) {
      throw new Error("HTML preview iframe window expected")
    }
    const postMessage = vi.spyOn(interactionFrame.contentWindow, "postMessage")
    fireEvent.load(interactionFrame)
    sendInteractionReady(interactionFrame)

    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: htmlPreviewAnnotationFocusMessageType,
          selectors: ["#hero"],
        },
        "*"
      )
    )
  })

  it("keeps the same interactive page state when entering and exiting annotation", async () => {
    render(
      <HtmlPreview
        document={{
          status: "ready",
          content: new TextEncoder().encode(
            '<!doctype html><html><body data-current-slide="3"><button>继续</button></body></html>'
          ),
        }}
        fileName="slides.html"
        selectionAction={selectionAction()}
        onClose={vi.fn()}
      />
    )

    const interactionFrame = (await screen.findByTestId(
      "html-preview-interaction-frame"
    )) as HTMLIFrameElement & { currentSlide?: string }
    const postMessage = vi.spyOn(interactionFrame.contentWindow!, "postMessage")
    interactionFrame.currentSlide = "3"
    fireEvent.load(interactionFrame)
    sendInteractionReady(interactionFrame)

    await userEvent.click(
      screen.getByRole("button", { name: "进入 HTML 标注模式" })
    )
    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: htmlPreviewAnnotationModeMessageType,
          enabled: true,
          selectionColor: "#0b73e0",
        },
        "*"
      )
    )
    expect(screen.getByTestId("html-preview-interaction-frame")).toBe(
      interactionFrame
    )
    expect(interactionFrame.currentSlide).toBe("3")
    expect(interactionFrame).toHaveAttribute("aria-hidden", "false")

    document.documentElement.style.setProperty("--app-selection", "#5ca8ff")
    document.documentElement.dataset.theme = "dark"
    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: htmlPreviewAnnotationModeMessageType,
          enabled: true,
          selectionColor: "#5ca8ff",
        },
        "*"
      )
    )
    expect(screen.getByTestId("html-preview-interaction-frame")).toBe(
      interactionFrame
    )
    expect(interactionFrame.currentSlide).toBe("3")

    await userEvent.click(
      screen.getByRole("button", { name: "退出 HTML 标注模式" })
    )

    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: htmlPreviewAnnotationModeMessageType,
          enabled: false,
          selectionColor: "#5ca8ff",
        },
        "*"
      )
    )
    expect(screen.getByTestId("html-preview-interaction-frame")).toBe(
      interactionFrame
    )
    expect(interactionFrame.currentSlide).toBe("3")
    expect(interactionFrame).toHaveAttribute("aria-hidden", "false")
  })

  it("rebuilds a cold-start frame that initialized before layout became stable", async () => {
    render(
      <HtmlPreview
        document={{
          status: "ready",
          content: new TextEncoder().encode("<main>冷启动预览</main>"),
        }}
        fileName="cold-start.html"
        onClose={vi.fn()}
      />
    )

    const firstFrame = await screen.findByTestId(
      "html-preview-interaction-frame"
    )
    expect(firstFrame).toHaveAttribute("data-html-preview-attempt", "0")

    sendInteractionReady(firstFrame as HTMLIFrameElement, true)

    await waitFor(() => {
      const replacementFrame = screen.getByTestId(
        "html-preview-interaction-frame"
      )
      expect(replacementFrame).not.toBe(firstFrame)
      expect(replacementFrame).toHaveAttribute("data-html-preview-attempt", "1")
    })

    const replacementFrame = screen.getByTestId(
      "html-preview-interaction-frame"
    )
    sendInteractionReady(replacementFrame as HTMLIFrameElement)

    await waitFor(() =>
      expect(screen.queryByRole("status")).not.toBeInTheDocument()
    )
  })

  it("rebuilds an unacknowledged iframe once before showing a recoverable error", async () => {
    vi.useFakeTimers()
    render(
      <HtmlPreview
        document={{
          status: "ready",
          content: new TextEncoder().encode("<main>等待加载</main>"),
        }}
        fileName="delayed.html"
        onClose={vi.fn()}
      />
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(40)
    })
    const firstFrame = screen.getByTestId("html-preview-interaction-frame")
    expect(firstFrame).toHaveAttribute("data-html-preview-attempt", "0")
    expect(screen.getByRole("status")).toHaveTextContent("正在加载文档")

    act(() => {
      vi.advanceTimersByTime(1_500)
    })

    const secondFrame = screen.getByTestId("html-preview-interaction-frame")
    expect(secondFrame).not.toBe(firstFrame)
    expect(secondFrame).toHaveAttribute("data-html-preview-attempt", "1")

    act(() => {
      vi.advanceTimersByTime(1_500)
    })

    expect(screen.getByRole("alert")).toHaveTextContent("无法预览此文档")
    expect(screen.getByRole("button", { name: "重试" })).toBeVisible()
  })

  it("fails closed when the artifact bytes are not valid UTF-8", () => {
    render(
      <HtmlPreview
        document={{ status: "ready", content: new Uint8Array([0xc3, 0x28]) }}
        fileName="broken.html"
        onClose={vi.fn()}
      />
    )

    expect(screen.getByRole("alert")).toHaveTextContent("无法预览此文档")
    expect(
      screen.queryByTestId("html-preview-interaction-frame")
    ).not.toBeInTheDocument()
  })
})
