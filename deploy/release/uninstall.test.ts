import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { embeddedScripts } from "./embedded-scripts.js"
import { previewUninstall, runEngine, runInteractiveAction } from "./engine.js"
import { failureDetails } from "./protocol.js"

const version = "v0.3.16"
const installDir = "/test/linksense"
const digest = "a".repeat(64)
const volumes = "linksense-postgres linksense-redis linksense-minio linksense-user-data linksense-elasticsearch linksense-tokenizer linksense-backups"
const networks = "linksense-internal linksense-worker-control linksense-worker-egress"
const preview = {
  version, edition: "core", install_dir: installDir,
  volumes, networks, scope_sha256: digest,
}
const core = { edition: "core", version } as const
const full = { edition: "full", version } as const
const ignore = () => {}

function stubCli(t: TestContext, script: string): void {
  const original = { ...embeddedScripts }
  const directory = process.env.LINKSENSE_INSTALL_DIR
  const token = process.env.LINKSENSE_MANAGER_PURGE
  process.env.LINKSENSE_INSTALL_DIR = installDir + "/"
  process.env.LINKSENSE_MANAGER_PURGE = digest
  embeddedScripts["linksense-host.sh"] = "#!/bin/sh\n"
  embeddedScripts["linksense-installer.sh"] = "#!/bin/sh\nexit 90\n"
  embeddedScripts["linksense-cli.sh"] = "#!/bin/sh\nset -eu\n" + script
  t.after(() => {
    for (const key of Object.keys(embeddedScripts)) delete embeddedScripts[key]
    Object.assign(embeddedScripts, original)
    if (directory === undefined) delete process.env.LINKSENSE_INSTALL_DIR
    else process.env.LINKSENSE_INSTALL_DIR = directory
    if (token === undefined) delete process.env.LINKSENSE_MANAGER_PURGE
    else process.env.LINKSENSE_MANAGER_PURGE = token
  })
}

test("uninstall data is retained by default even when a digest was inherited", async t => {
  stubCli(t, `
test "$*" = 'uninstall --keep-data'
test -z "\${LINKSENSE_MANAGER_PURGE:-}"
if IFS= read -r key; then exit 92; fi
`)
  assert.equal((await runEngine({ action: "uninstall" }, ignore)).code, 0)
  assert.equal((await runInteractiveAction({ action: "uninstall" }, ignore)).code, 0)
})

test("uninstall previews without confirming, then sends the exact explicit confirmation for that scope", async t => {
  stubCli(t, `
test "$*" = 'uninstall --purge'
test "$LINKSENSE_MANAGER_EVENTS" = 1
case "$LINKSENSE_MANAGER_PURGE" in
preview)
  if IFS= read -r unexpected; then exit 92; fi
  printf '%s\n' '${JSON.stringify(preview)}' ;;
${digest})
  cmp -s - /dev/fd/4 4<<'EOF'
purge
EOF
  printf '%s\n' 'cleanup 0 0 0' >&3 ;;
*) exit 93 ;;
esac
`)
  const result = await previewUninstall(core)
  assert.deepEqual(result, {
    code: 0,
    events: [],
    scope: { edition: "core", version, installDir, volumes: volumes.split(" "), networks: networks.split(" "), digest },
  })
  assert.equal((await runInteractiveAction({ ...core, action: "uninstall", purge: result.scope }, ignore)).code, 0)
})

test("uninstall refuses a mismatched, malformed or ambiguous scope", async t => {
  const lines = [
    { ...preview, edition: "full" },
    { ...preview, version: "v0.3.17" },
    { ...preview, install_dir: "/other/linksense" },
    { ...preview, install_dir: "/test/../linksense" },
    { ...preview, volumes: "linksense-postgres linksense-postgres" },
    { ...preview, volumes: "unrelated-volume" },
    { ...preview, networks: "linksense-internal\nlinksense-worker-control" },
    { ...preview, scope_sha256: "preview" },
    preview,
  ]
  stubCli(t, ":")
  for (const candidate of lines) {
    // The otherwise valid final candidate appears twice.
    const once = "printf '%s\\n' '" + JSON.stringify(candidate) + "'\n"
    embeddedScripts["linksense-cli.sh"] = "set -eu\ntest \"$LINKSENSE_MANAGER_PURGE\" = preview\n" +
      once.repeat(candidate === preview ? 2 : 1)
    const result = await previewUninstall(core)
    assert.equal(result.scope, undefined)
    assert.notEqual(result.code, 0)
    assert.deepEqual(failureDetails(result.events), { code: "invalid_config", reason: "uninstall" })
  }
})

test("uninstall reports a fresh scope failure without exposing the digest", async t => {
  stubCli(t, `
case "$LINKSENSE_MANAGER_PURGE" in
preview) printf '%s\n' '${JSON.stringify(preview)}' ;;
*)
  printf '%s\n' "changed scope $LINKSENSE_MANAGER_PURGE" >&2
  printf '%s\n' 'reason uninstall' 'failure invalid_config' >&3
  exit 1 ;;
esac
`)
  const prepared = await previewUninstall(core)
  assert.ok(prepared.scope)
  for (const target of [core, full]) {
    const result = await runInteractiveAction({ ...target, action: "uninstall", purge: prepared.scope }, ignore)
    assert.notEqual(result.code, 0)
    assert.deepEqual(failureDetails(result.events), { code: "invalid_config", reason: "uninstall" })
    assert.doesNotMatch(JSON.stringify(result.events), new RegExp(digest))
  }
})

test("simulation previews and confirms both editions without contacting the CLI", async t => {
  stubCli(t, "exit 91")
  for (const target of [core, full]) {
    const result = await previewUninstall({ ...target, simulate: true })
    assert.equal(result.code, 0)
    assert.ok(result.scope)
    const scope = result.scope
    assert.equal(scope.edition, target.edition)
    assert.equal(scope.version, version)
    assert.equal(scope.volumes.includes("linksense-tokenizer"), target.edition === "full")
    assert.equal(scope.networks.includes("linksense-knowledge-internal"), target.edition === "full")
    const applied = await runInteractiveAction({ ...target, action: "uninstall", purge: scope, simulate: true }, ignore)
    assert.equal(applied.code, 0)
    assert.deepEqual(applied.events, [{ type: "finish", ok: true }])
  }
})
