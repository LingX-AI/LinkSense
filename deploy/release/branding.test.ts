import assert from "node:assert/strict"
import test from "node:test"
import { createTestApp } from "tui"
import { drawBrandMark } from "./branding.js"

test("the full brand mark uses the home color and sweeps once before resting", () => {
  const app = createTestApp({
    columns: 40,
    rows: 10,
    view(frame) {
      drawBrandMark(frame, 0, 0)
    },
  })
  assert.equal(app.cell(1, 0).fg, "#438cff")
  let flashed = false
  for (let elapsed = 0; elapsed < 1_000; elapsed += 50) {
    app.advance(50)
    if (app.cell(1, 0).fg === "#f8fafc") flashed = true
  }
  assert.equal(flashed, true)
  const settled = app.frame.time
  app.advance(100)
  assert.equal(app.frame.time, settled)
})

test("the compact mark keeps the same palette and respects reduced motion", () => {
  const app = createTestApp({
    columns: 30,
    rows: 8,
    view(frame) {
      drawBrandMark(frame, 0, 0, true, true)
    },
  })
  assert.equal(app.cell(0, 0).text, " ")
  assert.equal(app.cell(2, 0).fg, "#438cff")
  assert.equal(app.screen().join("\n").includes("⠒⠒⠒⠖⣦⡖"), true)
  app.advance(200)
  assert.equal(app.frame.time, 0)
})
