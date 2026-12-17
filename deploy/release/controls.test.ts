import assert from "node:assert/strict"
import test from "node:test"
import { screenCopy, supportedLocales } from "./i18n.js"
import { parseManagerEvent } from "./protocol.js"
import { simulatedHost } from "./home.js"
import { confirmationChoices, errorChoices, moveChoice } from "./controls.js"

test("uninstall never defaults to deleting data, even after preview", () => {
  assert.deepEqual(confirmationChoices("uninstall", false), ["keep", "cancel"])
  assert.deepEqual(confirmationChoices("uninstall", true), ["cancel", "purge"])
  assert.deepEqual(confirmationChoices("stop", false), ["execute", "cancel"])
  const host = { type: "status", code: "ready", edition: "full", version: "v1.0.0" } as const
  assert.equal(simulatedHost(host, "uninstall", "full").code, "retained")
  assert.deepEqual(simulatedHost(host, "uninstall", "full", undefined, true), { type: "status", code: "fresh" })
})

test("setup, recheck and edition selection are reachable with arrow keys", () => {
  assert.deepEqual(errorChoices("install"), ["recheck", "setup", "edition"])
  assert.deepEqual(errorChoices("download"), ["setup", "recheck", "edition"])
  assert.deepEqual(errorChoices("start", "engineFailed"), ["recheck", "edition"])
  assert.deepEqual(errorChoices("download", "waiting"), ["edition"])
  assert.equal(moveChoice(0, -1, 3), 2)
  assert.equal(moveChoice(2, 1, 3), 0)
})

test("overview keeps the trusted release identity and a translated probe result", () => {
  const base = { edition: "full", version: "v0.3.16", http_port: 18081 }
  for (const state of ["project-conflict-stopped", "project-conflict-running", "project-conflict", "docker-unavailable",
    "docker-context", "compose-unavailable", "invalid-runtime", "inventory-unavailable"]) {
    const event = parseManagerEvent(JSON.stringify({ ...base, state }), true)
    assert.deepEqual(event, { type: "status", code: state, edition: base.edition, version: base.version, port: 18081 })
    for (const locale of supportedLocales) assert.ok(screenCopy(locale).states[state], state)
  }
  assert.equal(parseManagerEvent(JSON.stringify({ ...base, state: "project-conflict-arbitrary" }), true), undefined)
  for (const key of ["keep", "purge", "purgeWarning", "kept", "purged", "conflictHelp", "refresh", "exit"] as const) {
    assert.equal(new Set(supportedLocales.map(locale => screenCopy(locale)[key])).size, 6, key)
  }
})
