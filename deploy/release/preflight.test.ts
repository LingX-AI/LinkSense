import assert from "node:assert/strict"
import test from "node:test"
import { createTestApp } from "tui"
import { copyFor, screenCopy, supportedLocales } from "./i18n.js"
import { drawPreflightProgress, nextPreflightPhase } from "./preflight.js"

const copy = copyFor("en-US")
const screen = screenCopy("en-US")

test("preflight events move through host, release and edition checks", () => {
  assert.equal(nextPreflightPhase(0, { type: "stage", name: "step-1", step: 1, total: 7 }), 0)
  assert.equal(nextPreflightPhase(0, { type: "stage", name: "step-2", step: 2, total: 7 }), 1)
  assert.equal(nextPreflightPhase(1, { type: "release", version: "v0.3.16" }), 2)
  assert.equal(nextPreflightPhase(2, { type: "port", port: 18081 }), 2)
})

test("a running preflight animates its active check and shows determinate progress", () => {
  const status = { running: true, phase: 0 }
  const app = createTestApp({
    columns: 50,
    rows: 9,
    view(frame) {
      drawPreflightProgress(frame, { x: 0, y: 0, columns: 50, rows: 9 }, copy, screen, {
        running: status.running, phase: status.phase, edition: copy.core, completeDetail: "LinkSense v0.3.16   http://localhost:18081",
      })
    },
  })
  const first = app.screen().join("\n")
  assert.match(first, /⠋ Checking · Core/)
  assert.match(first, /Stage 1\/3/)
  assert.ok(first.includes(`· ${screen.installSteps[1]}`))
  assert.ok(first.includes(`· ${copy.edition}: ${copy.core}`))
  assert.match(first, /17%/)
  assert.match(first, /[▏▎▍▌▋▊▉█]/)
  app.advance(100)
  assert.notEqual(app.screen().join("\n"), first)

  status.phase = 1
  app.advance(1)
  const second = app.screen().join("\n")
  assert.ok(second.includes(`✓ ${screen.installSteps[0]}`))
  assert.match(second, /Stage 2\/3/)
  assert.match(second, /50%/)

  status.running = false
  app.advance(1)
  const completed = app.screen().join("\n")
  assert.ok(completed.includes(`● ${screen.readyToInstall} · ${copy.core}`))
  assert.ok(completed.includes(`✓ ${screen.installSteps[0]}`))
  assert.ok(completed.includes(`✓ ${screen.installSteps[1]}`))
  assert.ok(completed.includes(`✓ ${copy.edition}: ${copy.core}`))
  assert.ok(completed.includes("LinkSense v0.3.16"))
  assert.match(completed, /100%/)
  const stopped = app.frame.time
  app.advance(100)
  assert.equal(app.frame.time, stopped)
})

test("reduced motion keeps each translated preflight visible without animating", () => {
  const previous = process.env.REDUCE_MOTION
  process.env.REDUCE_MOTION = "1"
  try {
  for (const locale of supportedLocales) {
    const copy = copyFor(locale)
    const screen = screenCopy(locale)
    const app = createTestApp({
      columns: 44,
      rows: 9,
      view(frame) {
        drawPreflightProgress(frame, { x: 0, y: 0, columns: 44, rows: 9 }, copy, screen, {
          running: true, phase: 0, edition: copy.core, completeDetail: "",
        })
      },
    })
    const text = app.screen().join("\n")
    assert.match(text, /• /)
    assert.ok(text.includes(screen.installSteps[0]), locale)
    assert.ok(text.includes(screen.installSteps[1]), locale)
    assert.ok(text.includes(`${copy.edition}: ${copy.core}`), locale)
    app.advance(100)
    assert.equal(app.frame.time, 0)
  }
  } finally {
    if (previous === undefined) delete process.env.REDUCE_MOTION
    else process.env.REDUCE_MOTION = previous
  }
})
