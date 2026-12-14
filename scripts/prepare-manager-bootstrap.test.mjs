import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash, generateKeyPairSync, sign } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { prepareBootstrap } from "./prepare-manager-bootstrap.mjs"

const sha = bytes => createHash("sha256").update(bytes).digest("hex")
const platforms = ["darwin-amd64", "darwin-arm64", "linux-amd64", "linux-arm64"]

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "ls-manager-trust-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  const publicFile = path.join(dir, "public.pem")
  writeFileSync(publicFile, key.publicKey.export({ type: "spki", format: "pem" }))
  const manifest = platforms.map(platform => {
    const name = `linksense-manager-${platform}.tar.gz`
    writeFileSync(path.join(dir, "linksense-manager"), `#!/bin/sh\necho "${platform} $*"\nexit 42\n`)
    execFileSync("tar", ["czf", name, "linksense-manager"], { cwd: dir, env: { ...process.env, COPYFILE_DISABLE: "1" } })
    return sha(readFileSync(path.join(dir, name))) + "  " + name + "\n"
  }).join("")
  function seal(data) {
    writeFileSync(path.join(dir, "SHA256SUMS"), data)
    writeFileSync(path.join(dir, "SHA256SUMS.sig"), sign("sha256", Buffer.from(data), key.privateKey))
  }
  seal(manifest)
  const bootstrap = path.join(dir, "install-manager.sh")
  const build = () => prepareBootstrap(dir, publicFile)
  return { dir, manifest, seal, bootstrap, build, key, publicFile }
}

test("the publisher accepts only a public signing key", async t => {
  const { key, publicFile, bootstrap, build } = fixture(t)
  writeFileSync(publicFile, key.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 })
  await assert.rejects(build, /public key/u)
  assert.equal(existsSync(bootstrap), false)
})

test("publisher refuses an invalid signature, incomplete matrix, changed bytes or preexisting bootstrap", async t => {
  const { dir, seal, manifest, build, bootstrap } = fixture(t)
  const sig = path.join(dir, "SHA256SUMS.sig")
  writeFileSync(sig, "invalid")
  await assert.rejects(build)
  seal(manifest + manifest)
  await assert.rejects(build)
  seal(manifest.split("\n").slice(1).join("\n"))
  await assert.rejects(build)
  seal(manifest)
  writeFileSync(path.join(dir, "linksense-manager-linux-amd64.tar.gz"), "changed")
  await assert.rejects(build)
  assert.equal(existsSync(bootstrap), false)
  const next = fixture(t)
  writeFileSync(next.bootstrap, "existing")
  await assert.rejects(next.build)
  assert.equal(readFileSync(next.bootstrap, "utf8"), "existing")
})

test("the verified bootstrap selects exactly one target, preserves arguments and refuses tampered input", async t => {
  const { dir, manifest, build, bootstrap } = fixture(t)
  const result = await build()
  assert.equal(result.root, sha(manifest))
  assert.equal(result.bootstrap, sha(readFileSync(bootstrap)))
  writeFileSync(path.join(dir, "uname"), `#!/bin/sh
case "$1" in -m) echo "$CPU";; -s) echo "$OS";; esac
`, { mode: 0o700 })
  writeFileSync(path.join(dir, "curl"), `#!/bin/sh
set -eu
[ "$1" = --proto ] && [ "$2" = '=https' ] || exit 5
while [ "$#" -gt 3 ]; do shift; done
[ "$2" = -o ] && [ "$1" = "$URL" ] || exit 7
cp "$ROOT/\${1##*/}" "$3"
`, { mode: 0o700 })
  const run = (platform, overrides = {}) => {
    const [os, cpu] = platform.split("-")
    return spawnSync("sh", [bootstrap, "--json", "plan", "core"], {
      encoding: "utf8", timeout: 5000, env: {
        PATH: dir + ":" + process.env.PATH, TMPDIR: dir, ROOT: dir, CPU: cpu === "amd64" ? "x86_64" : "arm64",
        OS: os === "darwin" ? "Darwin" : "Linux",
        URL: `https://linksense.org/manager/${result.root}/linksense-manager-${platform}.tar.gz`,
        ...overrides,
      },
    })
  }
  for (const platform of platforms) {
    const result = run(platform)
    assert.equal(result.status, 42, result.stderr)
    assert.equal(result.stdout.trim(), platform + " --json plan core")
  }
  for (const overrides of [{ CPU: "unsupported" }, { LINKSENSE_MANAGER_ORIGIN: "http://host" }, { LINKSENSE_MANAGER_ORIGIN: "https://user:token@host" }]) {
    const blocked = run("linux-amd64", overrides)
    assert.notEqual(blocked.status, 42)
    assert.doesNotMatch(blocked.stderr, /token/u)
  }
  writeFileSync(path.join(dir, "linksense-manager-linux-amd64.tar.gz"), "corrupt")
  assert.match(run("linux-amd64").stderr, /LS_MANAGER_digest/u)
  const script = readFileSync(bootstrap, "utf8")
  const changed = script.replace(manifest, manifest.replace(/[a-f0-9]/u, letter => letter === "0" ? "1" : "0"))
  assert.notEqual(script, changed)
  writeFileSync(bootstrap, changed)
  assert.match(run("darwin-arm64").stderr, /LS_MANAGER_signature/u)
  assert.equal(readdirSync(dir).some(name => name.startsWith("linksense-bootstrap.")), false)
})
