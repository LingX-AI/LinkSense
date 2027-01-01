import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import test from "node:test"
import { stripVTControlCharacters } from "node:util"
import { embeddedScripts } from "./embedded-scripts.js"
import { runEngine, runInteractiveAction } from "./engine.js"
import { failureAdvice } from "./failures.js"
import { actionIds, copyFor, screenCopy, supportedLocales } from "./i18n.js"
import { approvedInstallation, failureDetails, parseManagerEvent, simulationEvents } from "./protocol.js"

test("the network error fills Apple Terminal and quitting restores the screen and mouse", { timeout: 10000 }, async ({ signal }) => {
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", String.raw`
    const { embeddedScripts } = await import("./embedded-scripts.ts")
    embeddedScripts["linksense-cli.sh"] = "echo '{\"state\":\"docker-unavailable\"}'\n"
    embeddedScripts["linksense-installer.sh"] = "echo 'network docker fail' >&3\nexit 1\n"
    Object.assign(process.stdin, { isTTY: true, setRawMode() {} })
    Object.assign(process.stdout, { isTTY: true, columns: 104, rows: 33 })
    process.argv.push("manager.ts", "--lang", "en-US")
    await import("./manager.ts")
  `], {
    cwd: import.meta.dirname, signal, stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, TERM: "xterm-256color", TERM_PROGRAM: "Apple_Terminal", COLORTERM: "truecolor", NO_COLOR: "", REDUCE_MOTION: "1" },
  })
  const exited = once(child, "close")
  const instruction = "→ " + failureAdvice("en-US", "docker_unreachable")[1].split(". ")[0]
  let output = ""
  let opened = false
  for await (const chunk of child.stdout.setEncoding("utf8")) {
    output += chunk
    if (!opened && output.includes(copyFor("en-US").actions.network.label)) {
      opened = true
      child.stdin.write("\x1b[<65;4;8M\x1b[<64;4;8M\x1b[<65;4;8M\r")
    }
    if (output.includes(instruction) && !child.stdin.writableEnded) child.stdin.end("q")
  }
  assert.deepEqual(await exited, [0, null])
  assert.ok(output.startsWith("\x1b[?1049h"), "the installer starts on the alternate screen")
  assert.ok(output.includes("\x1b[?1000h\x1b[?1006h"), "Apple Terminal is asked to send wheel reports")
  assert.ok(output.includes("\x1b[0;1;38;2;248;250;252;48;2;30;30;46mOperation failed"), "title uses light text on the dark background")
  assert.ok(output.includes("\x1b[0;38;2;248;250;252;48;2;30;30;46m" + instruction), "instructions use light text on the dark background")
  assert.ok(output.includes("\x1b[0;48;2;30;30;46m  "), "empty space uses the same dark background")
  assert.ok(output.includes("\x1b[1;1H\x1b[0;48;2;30;30;46m" + " ".repeat(104) + "\x1b[2;1H"), "the top row is a full-width dark margin")
  assert.ok(output.includes("\x1b[33;1H" + " ".repeat(104)), "the final terminal row is filled across the full width")
  assert.ok(output.includes("\x1b[?1000l"), "quitting releases mouse reporting")
  assert.ok(output.endsWith("\x1b[?1049l"), "quitting restores the shell screen")
})

test("creating diagnostics displays the full archive path on a narrow terminal", { timeout: 10000 }, async ({ signal }) => {
  const install = "/tmp/linksense-support"
  const archive = `${install}/diagnostics/linksense-diagnostics-20261217T081522Z-347.tar.gz`
  const overview = { state: "ready", edition: "full", version: "v0.3.16", http_port: 18081 }
  const cli = `
    case "$1 $2" in
      'status --overview') printf '%s\\n' '${JSON.stringify(overview)}' ;;
      'diagnose --json') printf '%s\\n' '${JSON.stringify({ archive })}' ;;
      'upgrade --check') ;;
      *) exit 1 ;;
    esac
  `
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", `
    const { embeddedScripts } = await import("./embedded-scripts.ts")
    embeddedScripts["linksense-cli.sh"] = ${JSON.stringify(cli)}
    Object.assign(process, { getuid: () => 0 })
    Object.assign(process.stdin, { isTTY: true, setRawMode() {} })
    Object.assign(process.stdout, { isTTY: true, columns: 44, rows: 13 })
    process.argv.push("manager.ts", "--lang", "en-US")
    await import("./manager.ts")
  `], {
    cwd: import.meta.dirname, signal, stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, LINKSENSE_INSTALL_DIR: install, TERM: "xterm-256color", REDUCE_MOTION: "1" },
  })
  const exited = once(child, "close")
  let output = ""
  let opened = false
  for await (const chunk of child.stdout.setEncoding("utf8")) {
    output += chunk
    if (!opened && output.includes(copyFor("en-US").actions.diagnose.label)) {
      opened = true
      child.stdin.write("\x1b[B".repeat(6) + "\r")
    }
    if (output.includes("enter Return home") && !child.stdin.writableEnded) child.stdin.end("q")
  }
  assert.deepEqual(await exited, [0, null])
  const visible = stripVTControlCharacters(output)
  assert.ok(visible.replace(/\s+/gu, "").includes(archive), "the full archive path is visible")
  assert.ok(visible.includes("Diagnostics archive saved"))
})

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

test("the update warning accepts only the fixed public code", () => {
  assert.deepEqual(parseManagerEvent("warning update_checks_unsupported"), { type: "warning", code: "update_checks_unsupported" })
  for (const line of ["warning unknown", "warning update_checks_unsupported extra", 'LINKSENSE_EVENT {"type":"warning","code":"update_checks_unsupported","message":"private"}']) {
    assert.equal(parseManagerEvent(line), undefined)
  }
})

const unsupportedRepair = String.raw`
  const { embeddedScripts } = await import("./embedded-scripts.ts")
  embeddedScripts["linksense-installer.sh"] = "echo private-marker >&2\necho 'warning update_checks_unsupported' >&3\n"
  process.argv.push("manager.ts", "--lang", "en-US")
`

test("repair reports the unsupported setting in plain and JSON output without exposing stderr", () => {
  for (const mode of ["--plain", "--json"]) {
    const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", `
      ${unsupportedRepair}
      process.argv.push("${mode}", "--yes", "repair")
      await import("./manager.ts")
    `], { cwd: import.meta.dirname, encoding: "utf8", timeout: 10000 })
    assert.equal(result.status, 0, result.stderr)
    assert.doesNotMatch(result.stdout + result.stderr, /private-marker/u)
    if (mode === "--plain") assert.equal(result.stderr.trim(), screenCopy("en-US").updateChecksUnsupported)
    else {
      const events = result.stdout.trim().split("\n").map(line => JSON.parse(line))
      assert.deepEqual(events.map(event => event.type), ["start", "warning", "finish"])
      assert.equal(events[1].code, "update_checks_unsupported")
      assert.equal(events[2].ok, true)
    }
  }
})

test("interactive repair shows the unsupported setting on a narrow completion screen", { timeout: 10000 }, async ({ signal }) => {
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", String.raw`
    ${unsupportedRepair}
    embeddedScripts["linksense-cli.sh"] = "echo '{\"state\":\"retained\",\"edition\":\"core\",\"version\":\"v0.3.16\",\"http_port\":18081}'\n"
    Object.assign(process, { getuid: () => 0 })
    Object.assign(process.stdin, { isTTY: true, setRawMode() {} })
    Object.assign(process.stdout, { isTTY: true, columns: 44, rows: 13 })
    await import("./manager.ts")
  `], {
    cwd: import.meta.dirname, signal, stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, TERM: "xterm-256color", REDUCE_MOTION: "1" },
  })
  const exited = once(child, "close")
  let output = ""
  let opened = false
  for await (const chunk of child.stdout.setEncoding("utf8")) {
    output += chunk
    if (!opened && output.includes(copyFor("en-US").actions.repair.label)) {
      opened = true
      child.stdin.write("\r\r")
    }
    if (output.includes("enter Return home") && !child.stdin.writableEnded) child.stdin.end("q")
  }
  assert.deepEqual(await exited, [0, null])
  const visible = stripVTControlCharacters(output)
  assert.ok(visible.includes("Operation complete"))
  assert.ok(visible.replace(/\s+/gu, "").includes(screenCopy("en-US").updateChecksUnsupported.replace(/\s+/gu, "")))
  assert.doesNotMatch(visible, /private-marker/u)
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
    assert.ok(copy.navigation.includes("L"))
    const screens = screenCopy(locale)
    assert.ok(screens.welcome)
    assert.ok(screens.updateFailed.includes("R"), locale)
    assert.ok(screens.confirmAction)
    assert.equal(screens.installSteps.length, 7)
    assert.ok(screens.installSteps.every(label => label.length > 0))
    assert.equal(screens.installSteps.length, new Set(screens.installSteps).size)
    assert.ok(screens.installed)
    assert.ok(screens.pending)
    assert.ok(screens.credentialHint)
    assert.ok(screens.updateChecksUnsupported, locale)
    assert.ok(screens.diagnosticsSaved, locale)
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
      ["echo 'warning update_checks_unsupported' >&3; echo installed >&3", true],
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

test("only diagnose forwards the CLI archive under the requested installation", async () => {
  const original = { ...embeddedScripts }
  const install = "/tmp/linksense-test"
  const archive = `${install}/diagnostics/linksense-diagnostics-20261217T081522Z-347.tar.gz`
  const previous = process.env.LINKSENSE_INSTALL_DIR
  try {
    process.env.LINKSENSE_INSTALL_DIR = install
    embeddedScripts["linksense-host.sh"] = "#!/bin/sh\n"
    for (const edition of ["core", "full"]) {
      const diagnostic = {
        archive, version: "v0.3.16", edition, pending: false, doctor_exit_status: 0, compose_ps_exit_status: 0,
        logs_included: false, extra: "private",
      }
      embeddedScripts["linksense-cli.sh"] = `#!/bin/sh
test "$2" = --json || exit 1
printf '%s\\n' '${JSON.stringify(diagnostic)}'
`
      const result = await runEngine({ action: "diagnose" }, () => {})
      assert.equal(result.code, 0)
      assert.deepEqual(result.events, [{ type: "archive", archive }])
      assert.deepEqual((await runEngine({ action: "status" }, () => {})).events, [])
      for (const invalid of [archive + ".invalid", archive.replace(install, "/other"),
        archive.replace("diagnostics/", "diagnostics/../"), archive.replace("diagnostics/", "other/"),
        archive.replace("diagnostics/", "diagnostics/nested/"), "private", null]) {
        assert.equal(parseManagerEvent(JSON.stringify({ ...diagnostic, archive: invalid }), false, install), undefined)
      }
    }
  } finally {
    if (previous === undefined) delete process.env.LINKSENSE_INSTALL_DIR
    else process.env.LINKSENSE_INSTALL_DIR = previous
    for (const key of Object.keys(embeddedScripts)) delete embeddedScripts[key]
    Object.assign(embeddedScripts, original)
  }
})

test("interrupting an installation waits for the installer to clean up the checkpoint lock", async () => {
  const original = { ...embeddedScripts }
  const listeners = process.listenerCount("SIGINT")
  try {
    embeddedScripts["linksense-installer.sh"] = `#!/bin/sh
trap 'exit 130' INT
trap 'echo port 18166 >&3' EXIT
echo 'image POSTGRES origin' >&3
sleep 0.2
`
    const result = await runEngine({ action: "install" }, event => {
      if (event.type === "image") process.emit("SIGINT", "SIGINT")
    })
    assert.equal(result.code, 130)
    assert.deepEqual(result.events.at(-1), { type: "port", port: 18166 })
    assert.equal(process.listenerCount("SIGINT"), listeners)
  } finally {
    for (const key of Object.keys(embeddedScripts)) delete embeddedScripts[key]
    Object.assign(embeddedScripts, original)
  }
})

test("an interactive installation can be cancelled with its abort signal", async () => {
  const original = { ...embeddedScripts }
  const listeners = process.listenerCount("SIGINT")
  try {
    embeddedScripts["linksense-installer.sh"] = `#!/bin/sh
trap 'exit 130' INT
trap 'echo port 18166 >&3' EXIT
echo 'image POSTGRES origin' >&3
sleep 0.2
`
    const controller = new AbortController()
    const result = await runInteractiveAction({ action: "install" }, event => {
      if (event.type === "image") controller.abort()
    }, { signal: controller.signal })
    assert.equal(result.code, 130)
    assert.deepEqual(result.events.at(-1), { type: "port", port: 18166 })
    assert.equal(process.listenerCount("SIGINT"), listeners)
  } finally {
    for (const key of Object.keys(embeddedScripts)) delete embeddedScripts[key]
    Object.assign(embeddedScripts, original)
  }
})

test("a simulated installation stops promptly when cancelled", async () => {
  const controller = new AbortController()
  const events: string[] = []
  const result = await runInteractiveAction({ action: "install", simulate: true }, event => {
    events.push(event.type)
    if (event.type === "stage") controller.abort()
  }, { signal: controller.signal })
  assert.equal(result.code, 130)
  assert.deepEqual(events, ["stage"])
  assert.ok(events.length < simulationEvents("core").length)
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

test("version-only release events require a valid tag and cannot approve an installation", () => {
  const release = parseManagerEvent('LINKSENSE_EVENT {"type":"release","version":"v0.3.16"}')
  assert.deepEqual(release, { type: "release", version: "v0.3.16" })
  assert.equal(approvedInstallation([release, { type: "port", port: 18083 }]), undefined)
  for (const version of ["0.3.16", "v0.010.0", "v0.3.16-rc.1", "v0.3.16 ", undefined, 16]) {
    assert.equal(parseManagerEvent(`LINKSENSE_EVENT ${JSON.stringify({ type: "release", version })}`), undefined)
  }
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

test("only verified update metadata reaches the home menu", () => {
  const update = { edition: "full", version: "v0.2.1", target: "v0.10.0", manifest_sha256: "a".repeat(64) }
  assert.deepEqual(parseManagerEvent(JSON.stringify(update)), { type: "update", ...update })
  for (const invalid of [{ target: "v0.1.9" }, { target: update.version }, { target: "v0.010.0" }, { target: "other" },
    { manifest_sha256: "unsafe" }, { edition: "other" }, { version: undefined }, { secret: "ignored" }]) {
    assert.equal(parseManagerEvent(JSON.stringify({ ...update, ...invalid })), undefined)
  }
})

test("recognizes only public failure reasons and never reflects arbitrary error text", () => {
  assert.deepEqual(parseManagerEvent("reason http_port"), { type: "reason", reason: "http_port" })
  assert.deepEqual(parseManagerEvent("failure invalid_config"), { type: "failure", message: "invalid_config" })
  for (const line of ["reason unknown_value", "reason http_port private", "failure private", "failure invalid_config private",
    'LINKSENSE_EVENT {"type":"failure","message":"not public"}']) assert.equal(parseManagerEvent(line), undefined)
})

test("an interrupted migration takes precedence over earlier configuration advice", () => {
  assert.deepEqual(failureDetails([{ type: "reason", reason: "volume" }, { type: "failure", message: "invalid_config" },
    { type: "failure", message: "migration_pending" }]), { code: "migration_pending" })
  assert.deepEqual(failureDetails([{ type: "network", source: "fail", code: "credentials" }]), { code: "credential" })
  assert.deepEqual(failureDetails([]), { code: "unknown" })
})

test("overview uses the configured public address only in interactive output", () => {
  const host = { state: "ready", edition: "core", version: "v1.0.0", http_port: 18081 }
  for (const url of ["https://app.example.org", "https://[::1]:8443", "https://user@example.org", "https://example.org/private", "http://host\n"]) {
    const line = JSON.stringify({ ...host, public_base_url: url })
    const event = parseManagerEvent(line, true)
    assert.ok(event?.type === "status")
    assert.equal(event.address, ["https://app.example.org", "https://[::1]:8443"].includes(url) ? url : undefined)
    assert.ok(!JSON.stringify(parseManagerEvent(line)).includes("address"))
  }
})

test("the selected upgrade pins the reviewed release and restart delegates to the CLI", async () => {
  const original = { ...embeddedScripts }
  try {
    const digest = "a".repeat(64)
    embeddedScripts["linksense-host.sh"] = "#!/bin/sh\n"
    embeddedScripts["linksense-cli.sh"] = '#!/bin/sh\ntest "$*" = restart\n'
    embeddedScripts["linksense-installer.sh"] = `#!/bin/sh
test "$LINKSENSE_INSTALL_ACTION:$LINKSENSE_VERSION:$LINKSENSE_MANAGER_MANIFEST" = "upgrade:v0.10.0:${digest}"
`
    assert.equal((await runEngine({ action: "upgrade", version: "v0.10.0", manifest: digest }, () => {})).code, 0)
    assert.equal((await runEngine({ action: "restart" }, () => {})).code, 0)
  } finally {
    for (const key of Object.keys(embeddedScripts)) delete embeddedScripts[key]
    Object.assign(embeddedScripts, original)
  }
})

test("a lookup cancelled during startup exits before the CLI can run", async () => {
  const lookup: { cancel?: () => void } = {}
  const query = runEngine({ action: "status", args: ["status", "--overview"], lookup }, () => {})
  assert.ok(lookup.cancel)
  lookup.cancel()
  const result = await query
  assert.equal(result.code, 1)
  assert.deepEqual(result.events, [])
  assert.equal(lookup.cancel, undefined)
})
