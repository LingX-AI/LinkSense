import assert from "node:assert/strict"
import test from "node:test"
import { createTestApp } from "tui"
import { copyFor, screenCopy, supportedLocales } from "./i18n.js"
import { drawPreflightChecks, nextPreflightPhase } from "./preflight.js"

const labels = ["Check host", "Verify release", "Edition: Core"]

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
    rows: 8,
    view(frame) {
      drawPreflightChecks(frame, 0, 0, 48, labels, status.running, status.phase, false)
    },
  })
  const first = app.screen().join("\n")
  assert.match(first, /⠋ Check host/)
  assert.match(first, /· Verify release/)
  assert.match(first, /· Edition: Core/)
  assert.match(first, /17%/)
  assert.match(first, /[▏▎▍▌▋▊▉█]/)
  app.advance(100)
  assert.notEqual(app.screen().join("\n"), first)

  status.phase = 1
  app.advance(1)
  const second = app.screen().join("\n")
  assert.match(second, /✓ Check host/)
  assert.match(second, /50%/)

  status.running = false
  app.advance(1)
  const completed = app.screen().join("\n")
  assert.match(completed, /✓ Check host/)
  assert.match(completed, /✓ Verify release/)
  assert.match(completed, /✓ Edition: Core/)
  assert.doesNotMatch(completed, /%|[▏▎▍▌▋▊▉█⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/)
  const stopped = app.frame.time
  app.advance(100)
  assert.equal(app.frame.time, stopped)
})

test("reduced motion keeps each translated preflight visible without animating", () => {
  for (const locale of supportedLocales) {
    const copy = copyFor(locale)
    const screen = screenCopy(locale)
    const localized = [screen.installSteps[0], screen.installSteps[1], `${copy.edition}: ${copy.core}`]
    const app = createTestApp({
      columns: 44,
      rows: 8,
      view(frame) {
        drawPreflightChecks(frame, 0, 0, 42, localized, true, 0, true)
      },
    })
    const text = app.screen().join("\n")
    assert.match(text, /• /)
    assert.ok(text.includes(localized[0]), locale)
    assert.ok(text.includes(localized[1]), locale)
    assert.ok(text.includes(localized[2]), locale)
    app.advance(100)
    assert.equal(app.frame.time, 0)
  }
})
