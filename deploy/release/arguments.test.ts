import assert from "node:assert/strict"
import test from "node:test"
import { parseManagerArgs } from "./arguments.js"

test("real host changes require explicit approval and reject ambiguous commands", () => {
  for (const command of ["install core", "convert full", "upgrade", "resume", "repair", "start", "restart", "stop", "uninstall"]) {
    const args = command.split(" ")
    assert.equal(parseManagerArgs(args), undefined, command)
    assert.equal(parseManagerArgs(["--yes", ...args])?.action, args[0])
  }
  for (const args of ["--yes --dry-run uninstall", "--yes stop status", "--yes install", "--yes install wrong", "--port 65536 plan full", "--version stop", "--json --plain status", "--manifest invalid --yes install full", "--lang stop"]) {
    assert.equal(parseManagerArgs(args.split(" ")), undefined, args)
  }
  assert.equal(parseManagerArgs([])?.edition, "core")
  assert.equal(parseManagerArgs(["--simulate", "--lang", "ja-JP", "full"])?.edition, "full")
  assert.equal(parseManagerArgs(["--simulate", "install", "full"])?.simulate, true)
  assert.equal(parseManagerArgs(["--json", "plan", "core"])?.json, true)
  assert.equal(parseManagerArgs(["--json", "--yes", "network"])?.action, "network")
  assert.equal(parseManagerArgs(["--version", "v0.3.16", "--port", "18200", "--manifest", "1".repeat(64), "--yes", "install", "core"])?.port, 18200)
})
