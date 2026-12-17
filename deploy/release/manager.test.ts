import assert from "node:assert/strict"
import test from "node:test"
import { actionIds, copyFor, screenCopy, supportedLocales } from "./i18n.js"
import { parseManagerEvent, simulationEvents } from "./protocol.js"

test("parses only the bounded manager event protocol", () => {
  assert.deepEqual(parseManagerEvent('LINKSENSE_EVENT {"type":"stage","name":"download","progress":0.5}'), { type: "stage", name: "download", status: undefined, progress: 0.5 })
  assert.equal(parseManagerEvent('{"type":"stage","name":"download"}'), undefined)
  assert.equal(parseManagerEvent('LINKSENSE_EVENT {"type":"unknown","value":"secret"}'), undefined)
  assert.deepEqual(parseManagerEvent("stage 2 7"), { type: "stage", name: "step-2", progress: 2 / 7 })
  assert.deepEqual(parseManagerEvent("installed"), { type: "finish", ok: true })
  assert.deepEqual(parseManagerEvent('{"status":"pending","credential":"0000000000000000000000000000000000000000000000000000000000000000"}'), { type: "credential", status: "pending", credential: "0000000000000000000000000000000000000000000000000000000000000000" })
  assert.equal(parseManagerEvent('{"status":"pending","credential":"secret"}'), undefined)
})

test("simulation creates a complete full-edition walkthrough without host access", () => {
  const events = simulationEvents("full")
  assert.equal(events.at(0)?.type, "stage")
  assert.equal(events.at(-1)?.type, "finish")
  assert.ok(events.some((event) => event.type === "images" && event.total === 6))
  assert.ok(events.some((event) => event.type === "credential" && event.credential))
  assert.equal(simulationEvents("full", "en-US", false).some((event) => event.type === "credential"), false)
})

test("interactive copy covers every supported locale and action", () => {
  for (const locale of supportedLocales) {
    const copy = copyFor(locale)
    for (const action of actionIds) {
      assert.ok(copy.actions[action].label)
      assert.ok(copy.actions[action].detail)
    }
    assert.ok(copy.simulationComplete)
    assert.ok(copy.navigation.includes("l"))
    const screens = screenCopy(locale)
    assert.ok(screens.welcome)
    assert.ok(screens.credentialHint)
    assert.ok(screens.languageTitle)
    const finish = simulationEvents("core", locale).at(-1)
    assert.equal(finish?.type, "finish")
    if (finish?.type === "finish") assert.equal(finish.message, copy.simulationComplete)
  }
})
