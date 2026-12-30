import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"

const script = path.join(import.meta.dirname, "../verify-voice-ffmpeg.sh")
const reference = `ghcr.io/lingx-ai/linksense-api@sha256:${"a".repeat(64)}`

test("the FFmpeg gate ties the upstream scan to the API digest and rejects findings and invalid or failed scans", t => {
  const directory = mkdtempSync(path.join(tmpdir(), "linksense-ffmpeg-scan-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(path.join(directory, "timeout"), '#!/bin/sh\nshift 2\nexec "$@"\n', { mode: 0o755 })
  writeFileSync(path.join(directory, "grype"), `#!/usr/bin/env node
const assert = require("node:assert/strict")
const fs = require("node:fs")
const args = process.argv.slice(2)
const cpe = args[2]
const version = cpe.split(":")[5]
assert.match(version, /^\\d+\\.\\d+(?:\\.\\d+)?$/)
assert.ok(args.includes("--fail-on") && args.includes("high"))
assert.match(fs.readFileSync(args[1], "utf8"), /require-update-check: true/)
assert.ok(!process.env.GRYPE_DB_AUTO_UPDATE)
const mode = process.env.SCAN_TEST_MODE
if (mode === "failed") process.exit(1)
if (mode === "missing") process.exit(0)
const high = { artifact: { name: "ffmpeg", version }, vulnerability: { severity: "High" } }
const report = {
  descriptor: { name: "grype", version: "0.121.3", db: { status: { valid: mode !== "invalid-db" }, providers: { nvd: { captured: "2026-12-07T00:25:45Z" } } } },
  source: { type: "cpe", target: mode === "wrong-source" ? "another-input" : cpe },
  matches: mode === "high" ? [high] : [],
}
const json = mode === "multiple" ? JSON.stringify({ ...report, matches: [high] }) + "\\n" : ""
fs.writeFileSync(args.find(arg => arg.startsWith("json=")).slice(5), json + JSON.stringify(report))
fs.writeFileSync(args.find(arg => arg.startsWith("cyclonedx-json=")).slice(15), JSON.stringify({
  bomFormat: "CycloneDX",
  components: [{ name: "ffmpeg", version: mode === "wrong-inventory" ? "0.0" : version, cpe }],
}))
`, { mode: 0o755 })
  const verify = (mode, image = reference) => spawnSync("bash", [script, "scan", image, directory], {
    timeout: 10_000, encoding: "utf8",
    env: { ...process.env, PATH: `${directory}:${path.dirname(process.execPath)}:${process.env.PATH}`, SCAN_TEST_MODE: mode, GRYPE_DB_AUTO_UPDATE: "false" },
  })
  const invalidReference = verify("clean", "linksense-api:tag")
  assert.equal(invalidReference.status, 1)
  assert.match(invalidReference.stderr, /Expected an immutable LinkSense API image digest/u)
  const inventory = path.join(directory, "ffmpeg-inventory.json")
  assert.equal(existsSync(inventory), false)
  for (const mode of ["clean", "missing", "high", "failed", "wrong-source", "invalid-db", "multiple", "wrong-inventory"]) {
    const result = verify(mode)
    assert.equal(result.status, mode === "clean" ? 0 : 1, `${mode}\n${result.stderr}\n${readFileSync(path.join(directory, "ffmpeg-grype.log"), "utf8")}`)
    const component = JSON.parse(readFileSync(inventory, "utf8"))
    assert.equal(component.image, reference)
    assert.equal(component.component, "ffmpeg")
    assert.match(component.sourceSha256, /^[a-f0-9]{64}$/u)
  }
})


test("voice smoke binds a traversable test directory into a read-only non-root image", t => {
  const directory = mkdtempSync(path.join(tmpdir(), "linksense-ffmpeg-mount-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(path.join(directory, "node"), '#!/bin/sh\nif [ "$2" = --generate ]; then printf fixture > "$3/audio.wav"; else exec "$SMOKE_TEST_NODE" "$@"; fi\n', { mode: 0o755 })
  writeFileSync(path.join(directory, "docker"), `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
assert.deepEqual(args.slice(0, 8), ['run', '--rm', '--network', 'none', '--read-only', '--user', '1000:1000', '--tmpfs']);
const mounts = args.filter((_, index) => args[index - 1] === '--mount');
assert.equal(mounts.length, 1);
const [type, src, destination, mode] = mounts[0].split(',');
assert.equal(type, 'type=bind');
assert.ok(src.startsWith('src='));
assert.equal(destination, 'dst=/app/test');
assert.equal(mode, 'readonly');
const source = src.slice('src='.length);
for (const name of ['.', 'integration']) assert.equal(fs.statSync(path.join(source, name)).mode & 0o005, 0o005);
for (const name of ['integration/voice-audio-ffmpeg.ts', 'audio.wav']) assert.equal(fs.statSync(path.join(source, name)).mode & 0o004, 0o004);
assert.ok(args.some(arg => arg.includes('node /app/test/integration/voice-audio-ffmpeg.ts --verify-image /app/test')));
`, { mode: 0o755 })
  const result = spawnSync("bash", ["-c", 'umask 077; exec bash "$@"', "smoke-test", script, "smoke", reference], {
    timeout: 10_000, encoding: "utf8",
    env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, SMOKE_TEST_NODE: process.execPath },
  })
  assert.equal(result.status, 0, result.stderr)
})
