import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"

const legal = ["LICENSE", "LICENSE-EXCEPTIONS.md", "ATTRIBUTION.md", "NOTICE", "TRADEMARK.md", "THIRD-PARTY-NOTICES.md"]

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), "linksense manager "))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const dir of ["scripts", "deploy/release", "dep", "runtime", "out"]) mkdirSync(path.join(root, dir), { recursive: true })
  for (const name of legal) writeFileSync(path.join(root, name), name)
  for (const name of ["dep/LICENSE.txt", "dep/NOTICE", "runtime/LICENSE", "runtime/PATENTS"]) writeFileSync(path.join(root, name), "notice for " + name)
  const script = path.join(root, "scripts/package-install-manager.sh")
  copyFileSync(path.join(import.meta.dirname, "package-install-manager.sh"), script)
  writeFileSync(path.join(root, "scripts/go"), `#!/bin/sh
set -eu
test "$CGO_ENABLED:$GOWORK:$GOPROXY" = "0:off:off"
case "$1" in
  env) case "$2" in GOROOT) echo "$FIXTURE/runtime" ;; GOVERSION) echo go1.26.12 ;; *) exit 1 ;; esac ;;
  mod) test "$2" = verify ;;
  list)
    printf 'test.example/ui-%s@v1.0.0\\t%s/dep\\n' "$GOOS" "$FIXTURE" "$GOOS" "$FIXTURE"
    test "$FAIL" != list ;;
  build)
    test "$GOOS-$GOARCH" != "$FAIL"
    test "$2 $3 $4 $5 $6" = "-mod=readonly -trimpath -buildvcs=false -ldflags=-s -w -o"
    printf '%s-%s' "$GOOS" "$GOARCH" > "$7" ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 })
  const run = (name, fail = "") => spawnSync("sh", [script, name], {
    cwd: path.join(root, "out"), encoding: "utf8", timeout: 20_000,
    env: { ...process.env, PATH: `${root}/scripts:${process.env.PATH}`, FIXTURE: root, FAIL: fail },
  })
  return { root, run, output: path.join(root, "out") }
}

test("packaging produces deterministic, checksummed archives with only the executable and notices for each target", t => {
  const { root, run, output } = fixture(t)
  for (const name of ["first", "next release"]) {
    const result = run(name)
    assert.equal(result.status, 0, result.stderr)
    utimesSync(path.join(root, "LICENSE"), 123, 123)
  }
  const directory = path.join(output, "first")
  const platforms = ["darwin-amd64", "darwin-arm64", "linux-amd64", "linux-arm64"]
  const names = platforms.map(target => `linksense-manager-${target}.tar.gz`)
  assert.deepEqual(readdirSync(directory).sort(), ["SHA256SUMS", ...names])
  const checksums = names.map((name, index) => {
    const bytes = readFileSync(path.join(directory, name))
    assert.ok(bytes.equals(readFileSync(path.join(output, "next release", name))))
    const dest = path.join(root, platforms[index])
    mkdirSync(dest)
    const unpack = spawnSync("tar", ["-xzf", path.join(directory, name), "-C", dest], { encoding: "utf8" })
    assert.equal(unpack.status, 0, unpack.stderr)
    assert.deepEqual(readdirSync(dest).sort(), ["linksense-manager", ...legal, "GO-NOTICES.txt"].sort())
    const binary = path.join(dest, "linksense-manager")
    assert.equal(readFileSync(binary, "utf8"), platforms[index])
    assert.ok(statSync(binary).mode & 0o100)
    for (const file of legal) assert.equal(readFileSync(path.join(dest, file), "utf8"), file)
    const notices = readFileSync(path.join(dest, "GO-NOTICES.txt"), "utf8")
    for (const file of ["dep/LICENSE.txt", "dep/NOTICE", "runtime/LICENSE", "runtime/PATENTS"]) assert.ok(notices.includes("notice for " + file))
    assert.equal(notices.split(`test.example/ui-${platforms[index].split("-")[0]}@v1.0.0`).length, 2)
    assert.ok(!notices.includes(root))
    return createHash("sha256").update(bytes).digest("hex") + "  " + name + "\n"
  })
  assert.equal(readFileSync(path.join(directory, "SHA256SUMS"), "utf8"), checksums.join(""))
})

test("packaging refuses existing output and dangling symlinks without disturbing unrelated files", t => {
  const { run, output } = fixture(t)
  mkdirSync(path.join(output, "existing"))
  writeFileSync(path.join(output, "existing/user"), "keep me")
  symlinkSync("missing", path.join(output, "link"))
  for (const name of ["existing", "link", "", ".", ".."]) assert.notEqual(run(name).status, 0)
  assert.equal(readFileSync(path.join(output, "existing/user"), "utf8"), "keep me")
  assert.deepEqual(readdirSync(output).sort(), ["existing", "link"])
  assert.ok(!existsSync(path.join(output, "missing")))
})

test("incomplete dependency enumeration, failed target builds and missing notices leave no release or staging directory", t => {
  const { root, run, output } = fixture(t)
  for (const failure of ["list", "linux-arm64"]) {
    assert.notEqual(run("release", failure).status, 0)
    assert.deepEqual(readdirSync(output), [])
  }
  const file = path.join(root, "dep/LICENSE.txt")
  rmSync(file)
  assert.notEqual(run("release").status, 0)
  symlinkSync("../LICENSE", file)
  assert.notEqual(run("release").status, 0)
  assert.deepEqual(readdirSync(output), [])
})
