import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

test("native manager packaging uses scriptc targets and keeps the archive contract", () => {
  const source = readFileSync(new URL("./package-install-manager.sh", import.meta.url), "utf8")
  assert.match(source, /pnpm --dir .*install --frozen-lockfile/u)
  assert.match(source, /SCRIPTC_TARGET=/u)
  assert.match(source, /linksense-manager-\$platform\.tar\.gz/u)
  assert.match(source, /SHA256SUMS/u)
  assert.doesNotMatch(source, /go build|go mod|GO-NOTICES/u)
})
