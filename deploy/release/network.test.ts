import assert from "node:assert/strict"
import test from "node:test"
import { createTestApp } from "tui"
import { runEngine } from "./engine.js"
import { screenCopy, supportedLocales } from "./i18n.js"
import { drawNetworkCheck } from "./network.js"

test("simulation shows the network probes before finishing without host access", async () => {
  const result = await runEngine({ action: "network", simulate: true, edition: "full" }, () => {})
  assert.deepEqual(result.events.map(event => event.type === "network" ? event.code : event.type),
    ["terminal", "tokenizer", "docker", "credentials", "pull", "finish"])
})

test("a quiet network probe keeps animating until its view closes", () => {
  let checking = true
  const app = createTestApp({ view(frame) {
    if (checking) drawNetworkCheck(frame, frame.rect, screenCopy("en-US"), [], false)
  } })
  const initial = app.screen()
  assert.match(initial.join("\n"), /Checking network access/)
  app.advance(100)
  assert.notDeepEqual(app.screen(), initial)
  checking = false
  app.advance(100)
  const stopped = app.frame.time
  app.advance(100)
  assert.equal(app.frame.time, stopped)
})

test("reduced motion keeps actual probe results visible in all six languages", () => {
  for (const locale of supportedLocales) {
    const copy = screenCopy(locale)
    const app = createTestApp({ view(frame) {
      drawNetworkCheck(frame, frame.rect, copy, [
        { type: "network", code: "terminal", source: "pass" },
        { type: "network", code: "docker", source: "fail" },
      ], true)
    } })
    const first = app.screen()
    assert.ok(app.find(copy.checkingNetwork))
    assert.ok(app.find("✓ " + copy.probes.terminal))
    assert.ok(app.find("× " + copy.probes.docker))
    assert.equal(app.find(copy.probes.pull), null)
    const time = app.frame.time
    app.advance(100)
    assert.equal(app.frame.time, time)
    assert.deepEqual(app.screen(), first)
  }
})
