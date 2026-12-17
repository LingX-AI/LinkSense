import assert from "node:assert/strict"
import test from "node:test"
import { createTestApp, text } from "tui"
import { busyLabel } from "./spinner.js"

test("busy labels animate while their operation is active", () => {
  const app = createTestApp({
    columns: 32,
    rows: 2,
    view(frame) {
      text(frame, 0, 0, busyLabel(frame, "Checking updates", false))
    },
  })
  const first = app.screen()
  assert.match(first.join("\n"), /⠋ Checking updates/)
  app.advance(100)
  assert.notDeepEqual(app.screen(), first)
})

test("busy labels keep a static marker when reduced motion is requested", () => {
  const app = createTestApp({
    columns: 32,
    rows: 2,
    view(frame) {
      text(frame, 0, 0, busyLabel(frame, "Checking updates", true))
    },
  })
  const first = app.screen()
  assert.match(first.join("\n"), /• Checking updates/)
  app.advance(100)
  assert.equal(app.frame.time, 0)
  assert.deepEqual(app.screen(), first)
})
