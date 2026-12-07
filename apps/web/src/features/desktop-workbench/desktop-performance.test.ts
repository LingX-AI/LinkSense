import { afterEach, expect, it, vi } from "vitest"

const native = vi.hoisted(() => ({ report: vi.fn() }))

vi.mock("@/adapters/desktop/mygo", () => ({
  Desktop: { reportDesktopPerformance: native.report },
}))

afterEach(() => {
  vi.useRealTimers()
})

it("batches privacy-safe renderer counters and reports memory only when available", async () => {
  vi.useFakeTimers()
  native.report.mockResolvedValue(undefined)
  Object.defineProperty(performance, "memory", {
    configurable: true,
    value: { usedJSHeapSize: 64 << 20 },
  })
  const metrics = await import("./desktop-performance")

  metrics.recordDesktopInteractive()
  expect(native.report).toHaveBeenCalledTimes(1)
  expect(native.report).toHaveBeenLastCalledWith({
    rendererEpoch: expect.any(String),
    sequence: 1,
    interactive: true,
    rendererCommitCount: 0,
    transcriptItemHighWater: 0,
    animationFrameFallbackCount: 0,
    webViewMemoryHighWaterBytes: 64 << 20,
  })

  native.report.mockClear()
  metrics.recordDesktopRendererCommit("desktop-workbench", "update", 1, 1, 1, 1)
  metrics.recordDesktopRendererCommit(
    "desktop-workbench",
    "nested-update",
    1,
    1,
    1,
    1
  )
  metrics.recordDesktopTranscriptItemCount(1000)
  metrics.recordDesktopTranscriptItemCount(100)
  metrics.recordDesktopAnimationFrameFallback()
  metrics.recordDesktopAnimationFrameFallback()

  expect(native.report).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(250)
  expect(native.report).toHaveBeenCalledExactlyOnceWith({
    rendererEpoch: expect.any(String),
    sequence: 2,
    interactive: true,
    rendererCommitCount: 2,
    transcriptItemHighWater: 1000,
    animationFrameFallbackCount: 2,
    webViewMemoryHighWaterBytes: 64 << 20,
  })
})
