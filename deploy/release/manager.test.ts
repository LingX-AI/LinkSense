import assert from "node:assert/strict"
import test from "node:test"
import { parseManagerEvent, simulationEvents } from "./protocol.js"

test("parses only the bounded manager event protocol", () => {
  assert.deepEqual(parseManagerEvent('LINKSENSE_EVENT {"type":"stage","name":"download","progress":0.5}'), { type: "stage", name: "download", status: undefined, progress: 0.5 })
  assert.equal(parseManagerEvent('{"type":"stage","name":"download"}'), undefined)
  assert.equal(parseManagerEvent('LINKSENSE_EVENT {"type":"unknown","value":"secret"}'), undefined)
  assert.deepEqual(parseManagerEvent("stage 2 7"), { type: "stage", name: "step-2", progress: 2 / 7 })
  assert.deepEqual(parseManagerEvent("installed"), { type: "finish", ok: true, message: "Installation completed" })
})

test("simulation creates a complete full-edition walkthrough without host access", () => {
  const events = simulationEvents("full")
  assert.equal(events.at(0)?.type, "stage")
  assert.equal(events.at(-1)?.type, "finish")
  assert.ok(events.some((event) => event.type === "images" && event.total === 6))
})
