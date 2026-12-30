import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

const repo = "ghcr.io/lingx-ai/linksense-worker"
const index = (...architectures) => JSON.stringify({
  schemaVersion: 2, manifests: architectures.map(architecture => ({ platform: { os: "linux", architecture } })),
})
const raw = index("amd64", "arm64")
const tested = repo + "@sha256:" + createHash("sha256").update(raw).digest("hex")

function promote(t, overrides = {}) {
  const bin = mkdtempSync(join(tmpdir(), "promote-image-"))
  t.after(() => rmSync(bin, { recursive: true, force: true }))
  const marker = join(bin, "created")
  const tool = (name, script) => writeFileSync(join(bin, name), "#!/bin/bash\nset -eu\n" + script, { mode: 0o755 })
  tool("docker", `
    if [[ $3 == create ]]; then
      [[ $4 == --tag && $5 == "$REF" && $6 == "$TESTED" ]]
      echo created >> "$MARKER"
    elif [[ $3 == inspect && \${!#} == "$REF" ]]; then
      if [[ -f "$MARKER" ]]; then printf %s "$AFTER"
      elif [[ -n "$ERROR" ]]; then echo "$ERROR" >&2; exit 1
      else printf %s "$CURRENT"; fi
    else exit 99; fi
  `)
  tool("curl", `
    if [[ \${!#} == https://ghcr.io/token* ]]; then echo '{"token":"test"}'; exit; fi
    [[ \${!#} == "https://ghcr.io/v2/lingx-ai/linksense-worker/manifests/$TAG" ]]
    while [[ $1 != -o ]]; do shift; done
    printf %s "$BODY" > "$2"
    printf %s "$STATUS"
  `)
  const env = {
    PATH: bin + ":" + process.env.PATH, MARKER: marker, CURRENT: raw, AFTER: raw, TESTED: tested,
    TAG: "v1.2.3", STATUS: "404", BODY: '{"errors":[{"code":"MANIFEST_UNKNOWN"}]}', ERROR: "", ...overrides,
  }
  const ref = repo + ":" + env.TAG
  if (env.ERROR === "missing") env.ERROR = "ERROR: " + ref + ": not found"
  const result = spawnSync("bash", ["scripts/release/promote-release-image.sh", ref, env.TESTED], {
    env: { ...env, REF: ref }, encoding: "utf8", timeout: 5000,
  })
  return { ...result, writes: existsSync(marker) ? readFileSync(marker, "utf8") : "" }
}

test("an identical multi-platform index is idempotent and a confirmed absent runtime tag is verified after creation", t => {
  const same = promote(t)
  assert.equal(same.status, 0, same.stderr)
  assert.equal(same.writes, "")
  const missing = promote(t, { TAG: "agent-runtime-v1.2.3", ERROR: "missing" })
  assert.equal(missing.status, 0, missing.stderr)
  assert.equal(missing.writes, "created\n")
  assert.notEqual(promote(t, { ERROR: "missing", AFTER: raw + " " }).status, 0)
})

test("failed lookups, malformed indexes and conflicting tags never authorize a registry write", t => {
  for (const invalid of [
    { ERROR: "permission denied" }, { ERROR: "request timeout" }, { ERROR: "token: not found" },
    { ERROR: "missing", BODY: "404 Not Found" }, { ERROR: "missing", STATUS: "403" },
    { ERROR: "missing", STATUS: "200" }, { ERROR: "missing", BODY: '{"errors":[{"code":"NAME_UNKNOWN"}]}' },
    { CURRENT: "{" }, { CURRENT: index("amd64") }, { CURRENT: raw + " " },
    { TESTED: tested.replace("worker", "api") }, { TESTED: repo + ":latest" },
  ]) {
    const result = promote(t, invalid)
    assert.notEqual(result.status, 0, JSON.stringify(invalid))
    assert.equal(result.writes, "")
  }
})

test("product promotion uses the dispatch guard even when publishing older frozen sources", () => {
  const product = readFileSync(".github/workflows/release.yml", "utf8")
  const runtime = readFileSync(".github/workflows/release-agent-runtime.yml", "utf8")
  assert.ok(product.includes('git show "$GITHUB_SHA:scripts/release/promote-release-image.sh"'))
  assert.ok(product.includes('bash "$RUNNER_TEMP/promote-release-image.sh" "$release_reference" "$tested_reference"'))
  assert.ok(runtime.includes('bash scripts/release/promote-release-image.sh "$ref" "$RUNTIME_IMAGE"'))
})
