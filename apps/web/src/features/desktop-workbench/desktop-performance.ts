import type { ProfilerOnRenderCallback } from "react"

import { Desktop } from "@/adapters/desktop/mygo"
import { createRandomUuid } from "@/lib/random-uuid"

const reportDelayMs = 250
const rendererEpoch = createRandomUuid()

let sequence = 0
let interactive = false
let rendererCommitCount = 0
let transcriptItemHighWater = 0
let animationFrameFallbackCount = 0
let webViewMemoryHighWaterBytes: number | undefined
let reportTimer: number | undefined

type PerformanceWithMemory = Performance & {
  memory?: { usedJSHeapSize?: number }
}

function boundedIncrement(value: number) {
  return Math.min(Number.MAX_SAFE_INTEGER, value + 1)
}

function sampleMemory() {
  const used = (performance as PerformanceWithMemory).memory?.usedJSHeapSize
  if (
    typeof used === "number" &&
    Number.isSafeInteger(used) &&
    used >= 0 &&
    (webViewMemoryHighWaterBytes === undefined ||
      used > webViewMemoryHighWaterBytes)
  )
    webViewMemoryHighWaterBytes = used
}

function reportDesktopPerformance() {
  if (reportTimer !== undefined) {
    window.clearTimeout(reportTimer)
    reportTimer = undefined
  }
  sampleMemory()
  sequence = boundedIncrement(sequence)
  void Desktop.reportDesktopPerformance({
    rendererEpoch,
    sequence,
    interactive,
    rendererCommitCount,
    transcriptItemHighWater,
    animationFrameFallbackCount,
    webViewMemoryHighWaterBytes: webViewMemoryHighWaterBytes ?? null,
  }).catch(() => undefined)
}

function scheduleDesktopPerformanceReport() {
  if (reportTimer !== undefined) return
  reportTimer = window.setTimeout(reportDesktopPerformance, reportDelayMs)
}

export function recordDesktopInteractive() {
  if (interactive) return
  interactive = true
  reportDesktopPerformance()
}

export const recordDesktopRendererCommit: ProfilerOnRenderCallback = () => {
  rendererCommitCount = boundedIncrement(rendererCommitCount)
  scheduleDesktopPerformanceReport()
}

export function recordDesktopTranscriptItemCount(count: number) {
  if (
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count <= transcriptItemHighWater
  )
    return
  transcriptItemHighWater = count
  scheduleDesktopPerformanceReport()
}

export function recordDesktopAnimationFrameFallback() {
  animationFrameFallbackCount = boundedIncrement(animationFrameFallbackCount)
  scheduleDesktopPerformanceReport()
}
