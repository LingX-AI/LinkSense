import assert from "node:assert/strict"
import test from "node:test"
import { createTestApp } from "tui"
import { copyFor, screenCopy, supportedLocales } from "./i18n.js"
import { drawInstallProgress, type InstallProgressView } from "./install-progress.js"

const copy = copyFor("en-US")
const screen = screenCopy("en-US")
const spinner = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"

function progress(overrides: Partial<InstallProgressView> = {}): InstallProgressView {
  return {
    running: true,
    status: screen.installSteps[2],
    progress: 0.29,
    stage: "step-3",
    installStep: 3,
    imageCurrent: 0,
    imageTotal: 0,
    edition: copy.core,
    ...overrides,
  }
}

test("the install screen animates the active step and hides internal metrics", () => {
  const view = progress()
  const app = createTestApp({
    columns: 80,
    rows: 24,
    view(frame) {
      drawInstallProgress(frame, { x: 0, y: 0, columns: 80, rows: 24 }, copy, screen, view)
    },
  })
  const first = app.screen().join("\n")
  assert.ok(first.includes(copy.live))
  assert.ok(first.includes("29%"))
  assert.ok(first.includes(`${copy.stage} 3/7`))
  assert.ok(first.includes(screen.installSteps[2]))
  assert.equal([...first].some(char => spinner.includes(char)), true)
  for (const hidden of ["Layers", "Rate", "Events", "—"]) assert.equal(first.includes(hidden), false, hidden)
  app.advance(100)
  assert.notEqual(app.screen().join("\n"), first)
})

test("image progress uses a plain component count only while images are being pulled", () => {
  const view = progress({ installStep: 4, status: screen.installSteps[3], progress: 0.5, imageCurrent: 10, imageTotal: 11 })
  const app = createTestApp({
    columns: 80,
    rows: 24,
    view(frame) {
      drawInstallProgress(frame, { x: 0, y: 0, columns: 80, rows: 24 }, copy, screen, view)
    },
  })
  const shown = app.screen().join("\n")
  assert.ok(shown.includes(`${copy.metricImages} 10/11`))
  assert.equal(shown.includes("—"), false)

  view.installStep = 5
  app.advance(100)
  assert.equal(app.screen().join("\n").includes(`${copy.metricImages} 10/11`), false)
})

test("reduced motion keeps every locale readable and the active marker still", () => {
  const previous = process.env.REDUCE_MOTION
  process.env.REDUCE_MOTION = "1"
  try {
    for (const locale of supportedLocales) {
      const localeCopy = copyFor(locale)
      const localeScreen = screenCopy(locale)
      const view = progress({ edition: localeCopy.full, installStep: 3, status: localeScreen.installSteps[2], progress: 0.29 })
      const app = createTestApp({
        columns: 80,
        rows: 24,
        view(frame) {
          drawInstallProgress(frame, { x: 0, y: 0, columns: 80, rows: 24 }, localeCopy, localeScreen, view)
        },
      })
      const shown = app.screen().join("\n")
      assert.ok(shown.includes(localeCopy.live), locale)
      assert.ok(shown.includes(localeScreen.installSteps[2]), locale)
      assert.ok(shown.includes("•"), locale)
      app.advance(100)
      assert.equal(app.frame.time, 0)
    }
  } finally {
    if (previous === undefined) delete process.env.REDUCE_MOTION
    else process.env.REDUCE_MOTION = previous
  }
})
