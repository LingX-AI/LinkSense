import assert from "node:assert/strict"
import test from "node:test"
import { actionsFor, simulatedHost, simulationRelease, sameHost, upgradeFor, type Host } from "./home.js"
import { screenCopy, supportedLocales } from "./i18n.js"
import { parseManagerEvent } from "./protocol.js"

const installed: Host = { type: "status", code: "ready", edition: "full", version: "v0.2.1", port: 18081 }
const fresh: Host = { type: "status", code: "fresh" }
const update = { type: "update" as const, edition: "full" as const, version: "v0.2.1", target: "v0.10.0", manifest_sha256: "b".repeat(64) }

test("the menu follows the verified service inventory and hides unavailable operations", () => {
  assert.deepEqual(actionsFor(fresh), ["install", "doctor", "network"])
  assert.deepEqual(actionsFor({ type: "status", code: "unknown" }), ["doctor", "network"])
  for (const code of ["project-conflict", "project-conflict-stopped", "project-conflict-running"]) {
    assert.deepEqual(actionsFor({ ...installed, code }, true), ["status", "doctor", "network"])
  }
  for (const code of ["docker-unavailable", "docker-context", "compose-unavailable", "invalid-runtime", "inventory-unavailable"]) {
    assert.deepEqual(actionsFor({ ...installed, code }, true), ["status", "doctor", "network", "diagnose"])
  }
  for (const code of ["ready", "running", "starting", "stopped", "unknown", "pending", "retained", "legacy", "legacy-pending"]) {
    const host = { ...installed, code }
    const actions = actionsFor(host)
    for (const action of ["install", "credential", "upgrade"] as const) assert.ok(!actions.includes(action), code)
    assert.equal(actions.includes("start"), code === "stopped", code)
    assert.equal(actions.includes("stop"), ["ready", "running", "starting"].includes(code), code)
    assert.equal(actions.includes("restart"), ["ready", "running"].includes(code), code)
    assert.equal(actions.includes("uninstall"), ["ready", "running", "stopped"].includes(code), code)
    assert.equal(actions.includes("resume"), code.endsWith("pending"), code)
    assert.equal(actions.includes("convert"), ["ready", "running", "stopped"].includes(code), code)
    if (code === "retained") assert.equal(actions[0], "repair")
    if (code === "pending") assert.equal(actions[0], "resume")
    if (code === "unknown") assert.deepEqual(actions, ["status", "doctor", "network", "diagnose"])
    for (const locale of supportedLocales) assert.ok(screenCopy(locale).states[code], locale)
  }
})

test("upgrade is bound to one verified result for this installation and its exact digest", () => {
  const fact = parseManagerEvent(JSON.stringify({ edition: update.edition, version: update.version,
    target: update.target, manifest_sha256: update.manifest_sha256 }))
  assert.ok(fact)
  assert.deepEqual(upgradeFor(installed, [fact]), { version: update.target, manifest: update.manifest_sha256 })
  assert.ok(actionsFor(installed, true).includes("upgrade"))
  for (const code of ["pending", "retained", "unknown", "legacy-pending", "starting"]) {
    assert.ok(!actionsFor({ ...installed, code }, true).includes("upgrade"))
  }
  assert.ok(actionsFor({ ...installed, code: "legacy" }, true).includes("upgrade"))
  assert.equal(upgradeFor(installed, [update, update]), undefined)
  assert.equal(upgradeFor(installed, [{ ...update, edition: "core" }]), undefined)
  assert.equal(upgradeFor(installed, [{ ...update, version: "v0.2.2" }]), undefined)
  assert.equal(upgradeFor(installed, [update, { type: "failure", message: "download" }]), undefined)
  assert.equal(sameHost(installed, { ...installed }), true)
  for (const changed of [{ code: "stopped" }, { port: 8100 }, { edition: "core" as const }, { version: "v1.0.0" }]) {
    assert.equal(sameHost(installed, { ...installed, ...changed }), false)
  }
})

test("simulation remembers lifecycle, opposite edition, version and retained data", () => {
  let host = simulatedHost(fresh, "install", "full", 19000)
  assert.equal(host.edition, "full")
  assert.equal(host.port, 19000)
  assert.ok(actionsFor(host, !!simulationRelease(host)).includes("upgrade"))
  host = simulatedHost(host, "upgrade", "full")
  assert.equal(simulationRelease(host), undefined)
  host = simulatedHost(host, "stop", "full")
  assert.equal(host.code, "stopped")
  for (const action of ["start", "restart", "status"] as const) {
    host = simulatedHost(host, action, "full")
    assert.equal(host.code, "ready")
  }
  host = simulatedHost(host, "convert", "core")
  assert.equal(host.edition, "core")
  host = simulatedHost(host, "uninstall", "core")
  assert.equal(host.code, "retained")
  assert.equal(simulatedHost(host, "repair", "core").code, "ready")
})
