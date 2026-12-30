import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

test("native manager packaging uses scriptc targets and keeps the archive contract", () => {
  const source = readFileSync(new URL("./package-install-manager.sh", import.meta.url), "utf8")
  assert.match(source, /pnpm --dir .*install --frozen-lockfile/u)
  assert.match(source, /SCRIPTC_TARGET=/u)
  assert.match(source, /linksense-manager-\$platform\.tar\.gz/u)
  assert.match(source, /SHA256SUMS/u)
  assert.doesNotMatch(source, /node_modules\/\.pnpm\//u)
  assert.doesNotMatch(source, /go build|go mod|GO-NOTICES/u)
})

test("both Linux archives use a static runtime that matches the compiler", () => {
  const source = readFileSync(new URL("./package-install-manager.sh", import.meta.url), "utf8")
  const { devDependencies } = JSON.parse(readFileSync(new URL("../../deploy/release/package.json", import.meta.url), "utf8"))
  for (const [target, runtime] of [["x86_64", "x64"], ["aarch64", "arm64"]]) {
    assert.ok(source.includes(`target_triple=${target}-linux-musl`))
    assert.equal(devDependencies[`@scriptc/runtime-linux-${runtime}-musl`], devDependencies.scriptc)
    assert.equal(devDependencies[`@scriptc/runtime-darwin-${runtime}`], devDependencies.scriptc)
  }
})
