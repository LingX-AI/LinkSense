import assert from "node:assert/strict"
import test from "node:test"
import { embeddedScripts } from "./embedded-scripts.js"
import { runEngine, runInteractiveAction } from "./engine.js"
import { actionIds, copyFor, screenCopy, supportedLocales } from "./i18n.js"
import { approvedInstallation, parseManagerEvent, simulationEvents } from "./protocol.js"

test("parses only the bounded manager event protocol", () => {
  assert.deepEqual(parseManagerEvent('LINKSENSE_EVENT {"type":"stage","name":"download","progress":0.5}'), { type: "stage", name: "download", status: undefined, progress: 0.5 })
  assert.equal(parseManagerEvent('{"type":"stage","name":"download"}'), undefined)
  assert.equal(parseManagerEvent('LINKSENSE_EVENT {"type":"unknown","value":"secret"}'), undefined)
  assert.deepEqual(parseManagerEvent("stage 2 7"), { type: "stage", name: "step-2", step: 2, total: 7, progress: 1 / 7 })
  assert.equal(parseManagerEvent("stage 9 7"), undefined)
  assert.equal(parseManagerEvent("installed extra"), undefined)
  assert.deepEqual(parseManagerEvent("port 18166"), { type: "port", port: 18166 })
  assert.equal(parseManagerEvent("port 65536"), undefined)
  for (const type of ["memory", "startup", "storage"]) {
    assert.deepEqual(parseManagerEvent(`${type} 4096 3000`), { type, available: 4096, required: 3000 })
  }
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
    assert.ok(screens.confirmAction)
    assert.equal(screens.installSteps.length, 7)
    assert.ok(screens.installSteps.every(label => label.length > 0))
    assert.equal(screens.installSteps.length, new Set(screens.installSteps).size)
    assert.ok(screens.installed)
    assert.ok(screens.pending)
    assert.ok(screens.credentialHint)
    assert.ok(screens.languageTitle)
    const finish = simulationEvents("core", locale).at(-1)
    assert.equal(finish?.type, "finish")
    if (finish?.type === "finish") assert.equal(finish.message, copy.simulationComplete)
  }
})

test("only a newly completed installation can request a credential", async () => {
  const original = { ...embeddedScripts }
  try {
    const marker = "0".repeat(64)
    embeddedScripts["linksense-host.sh"] = "#!/bin/sh\n"
    embeddedScripts["linksense-cli.sh"] = `#!/bin/sh
test "$1" = credential || exit 1
printf '%s\\n' '{"status":"pending","credential":"${marker}"}'
`
    for (const [script, expected] of [
      ["echo installed >&3", true],
      ["echo 'already installed'", false],
      ["echo installed", false],
      ["echo 'installed extra' >&3", false],
      ["echo installed >&3; exit 1", false],
      ["echo 'failure probe' >&3; echo installed >&3", false],
    ] as const) {
      embeddedScripts["linksense-installer.sh"] = `#!/bin/sh\n${script}\n`
      const events: string[] = []
      await runInteractiveAction({ action: "install" }, event => events.push(event.type))
      assert.equal(events.includes("credential"), expected, script)
    }
    embeddedScripts["linksense-installer.sh"] = "#!/bin/sh\necho installed >&3\n"
    for (const action of ["upgrade", "repair", "resume", "convert", "credential"]) {
      const events: string[] = []
      await runInteractiveAction({ action }, event => events.push(event.type))
      assert.equal(events.includes("credential"), false)
    }
  } finally {
    for (const key of Object.keys(embeddedScripts)) delete embeddedScripts[key]
    Object.assign(embeddedScripts, original)
  }
})

test("trusted status reports installed version, edition and valid port without echoing private fields", async () => {
  const status = { state: "ready", version: "v0.3.16", edition: "core", http_port: 18081, public_base_url: "http://localhost:18081" }
  assert.deepEqual(parseManagerEvent(JSON.stringify(status)), { type: "status", code: "ready", version: status.version, edition: "core", port: 18081 })
  assert.deepEqual(parseManagerEvent('{"state":"fresh"}'), { type: "status", code: "fresh" })
  assert.equal(parseManagerEvent(JSON.stringify({ ...status, http_port: 70000 })), undefined)
  assert.equal(parseManagerEvent(JSON.stringify({ ...status, state: "invalid" })), undefined)
  assert.equal(parseManagerEvent(JSON.stringify({ ...status, version: "not-a-version" })), undefined)
  const cli = { ready: true, version: status.version, edition: status.edition, http_port: 18081 }
  assert.equal(parseManagerEvent(JSON.stringify(cli)), undefined)
  assert.deepEqual(parseManagerEvent(JSON.stringify({ ...cli, pending: false })), parseManagerEvent(JSON.stringify(status)))
})

test("real image completion and stage events come through intact even across partial reads", async () => {
  const original = { ...embeddedScripts }
  try {
    embeddedScripts["linksense-host.sh"] = "#!/bin/sh\n"
    embeddedScripts["linksense-cli.sh"] = "#!/bin/sh\n"
    embeddedScripts["linksense-installer.sh"] = `#!/bin/sh
printf 'images 2 2\\nimage BUSY' >&3
sleep 0.05
printf 'BOX cache\\nimage POSTGRES origin\\nstage 6 7\\n' >&3
`
    const result = await runEngine({ action: "install" }, () => {})
    assert.deepEqual(result.events.map(e => e.type), ["images", "image", "image", "stage"])
    assert.deepEqual(result.events[1], { type: "image", image: "BUSYBOX", source: "cache" })
    assert.equal(parseManagerEvent("image UNEXPECTED cache"), undefined)
    assert.equal(parseManagerEvent("image BUSYBOX unknown"), undefined)
  } finally {
    for (const key of Object.keys(embeddedScripts)) delete embeddedScripts[key]
    Object.assign(embeddedScripts, original)
  }
})

test("preflight keeps the exact approved release digest and port", () => {
  const digest = "b".repeat(64)
  const release = parseManagerEvent(`release v0.3.16 ${digest}`)
  assert.deepEqual(release, { type: "release", version: "v0.3.16", manifest_sha256: digest })
  assert.ok(release)
  const port = parseManagerEvent("port 18083")
  assert.ok(port)
  assert.deepEqual(approvedInstallation([port, release]), { version: "v0.3.16", manifest: digest, port: 18083 })
  assert.equal(approvedInstallation([port]), undefined)
  assert.equal(approvedInstallation([release]), undefined)
  assert.equal(approvedInstallation([port, release, port]), undefined)
  assert.equal(approvedInstallation([port, release], 18081), undefined)
  assert.equal(approvedInstallation([port, release], undefined, "v0.3.17"), undefined)
  assert.equal(approvedInstallation([port, release, { type: "failure", message: "port" }]), undefined)
  assert.equal(parseManagerEvent("release v0.3.16"), undefined)
  assert.equal(parseManagerEvent("release v0.3.16 invalid"), undefined)
  assert.equal(parseManagerEvent(`release v0.3.16 ${digest} extra`), undefined)
})

test("conversion passes the chosen target, while upgrade uses the installed edition", async () => {
  const original = { ...embeddedScripts }
  try {
    embeddedScripts["linksense-host.sh"] = "#!/bin/sh\n"
    embeddedScripts["linksense-cli.sh"] = "#!/bin/sh\n"
    embeddedScripts["linksense-installer.sh"] = `#!/bin/sh
case "$LINKSENSE_INSTALL_ACTION:$LINKSENSE_INSTALL_EDITION:$LINKSENSE_CONVERT_TO:$LINKSENSE_CONVERT_CHECK" in
  convert:full:full:true|convert:core:core:|upgrade:::) exit 0 ;;
  *) exit 1 ;;
esac
`
    for (const [action, edition] of [["check-convert", "full"], ["convert", "core"], ["upgrade", "core"]] as const) {
      const result = await runEngine({ action, edition }, () => {})
      assert.equal(result.code, 0, action)
    }
  } finally {
    for (const key of Object.keys(embeddedScripts)) delete embeddedScripts[key]
    Object.assign(embeddedScripts, original)
  }
})
