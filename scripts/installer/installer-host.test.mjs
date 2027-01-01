import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"

const helpers = readFileSync(new URL("../../deploy/release/linksense-host.sh", import.meta.url), "utf8")
const installer = readFileSync(new URL("../../deploy/release/linksense-installer.sh", import.meta.url), "utf8")
const cli = readFileSync(new URL("../../deploy/release/linksense-cli.sh", import.meta.url), "utf8")
function fn(name) {
  const match = installer.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, "mu"))
  assert.ok(match, name)
  return match[0]
}
// Run from a file: Linux limits one `sh -c` argument to 128 KiB, and exec then
// fails with E2BIG before the shell starts. The bundled helpers are near that
// limit, so a larger argument string would silently lose every fixture.
function run(source, environment = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "linksense-host-script-"))
  const script = path.join(dir, "fixture.sh")
  writeFileSync(script, `set -eu\n${helpers}\n${source}`)
  try {
    return spawnSync("/bin/sh", [script], {
      encoding: "utf8", timeout: 10000, env: { ...process.env, LINKSENSE_CLI_LANGUAGE: "en-US", LINKSENSE_PROXY_HINT: "off", LINKSENSE_IMAGE_MIRROR: "", ...environment },
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
function directory(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "linksense-host-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test("obsolete telemetry settings are removed from generated runtime and state files", t => {
  const dir = directory(t)
  const fixture = Object.fromEntries([...fn("write_runtime_env").matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
  mkdirSync(path.join(dir, "resources"))
  writeFileSync(path.join(dir, ".env"), "LINKSENSE_TELEMETRY_DISABLED=true\nLINKSENSE_TELEMETRY_OWNER=legacy\nLINKSENSE_TELEMETRY_HOST_OS=linux\n")
  const result = run(`
${["write_pending_state", "write_and_activate_runtime_env", "load_strict_env", "write_runtime_env"].map(fn).join("\n")}
fail() { echo "$1" >&2; exit 1; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; }
touch "$TMP_ROOT/resources/compose.common.yml"
write_and_activate_runtime_env
! grep -q '^LINKSENSE_TELEMETRY_' "$INSTALL_DIR/.env" || exit 11
write_pending_state
load_strict_env "$INSTALL_DIR/install.pending" state
! grep -q 'TELEMETRY' "$INSTALL_DIR/install.pending"`, {
    ...fixture, TMP_ROOT: dir, INSTALL_DIR: dir, ACTION: "install", EDITION: "core", HOST_OS: "Darwin",
    LINKSENSE_TELEMETRY_HOST_OS: "linux", LINKSENSE_TELEMETRY_DISABLED: "false", LINKSENSE_PLATFORM: "linux-arm64",
    RELEASE_VERSION: "v0.3.17", MANIFEST_SHA256: "a".repeat(64), RESOURCE_HOST_ADAPTATION_FORMAT: "1",
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(statSync(path.join(dir, ".env")).mode & 0o777, 0o600)
})

test("obsolete pending opt-outs are ignored and no longer written", t => {
  const dir = directory(t)
  mkdirSync(path.join(dir, "resources"))
  const result = run(`
${["write_upgrade_pending", "load_strict_env"].map(fn).join("\n")}
fail() { exit 23; }
UPGRADE_FROM_VERSION=v0.3.16
UPGRADE_STARTED_AT=2026-12-07T00:00:00Z
UPGRADE_BACKUP_URI=volume://linksense-backups/postgres/backup.dump
UPGRADE_BACKUP_SHA256=$MANIFEST_SHA256
write_upgrade_pending false
! grep -q TELEMETRY "$INSTALL_DIR/upgrade.pending" || exit 11
printf 'UPGRADE_TELEMETRY_DISABLED=true\\n' >> "$INSTALL_DIR/upgrade.pending"
load_strict_env "$INSTALL_DIR/upgrade.pending" upgrade
write_upgrade_pending true
! grep -q TELEMETRY "$INSTALL_DIR/upgrade.pending"`, {
    TMP_ROOT: dir, INSTALL_DIR: dir, RELEASE_VERSION: "v0.3.17", LINKSENSE_PLATFORM: "linux-amd64", EDITION: "core",
    MANIFEST_SHA256: "a".repeat(64),
  })
  assert.equal(result.status, 0, result.stderr)
})

test("obsolete telemetry runtime keys are skipped without validation", t => {
  const dir = directory(t)
  const envFile = path.join(dir, ".env")
  const load = value => {
    writeFileSync(envFile, `LINKSENSE_TELEMETRY_${value}\n`)
    return run(`${fn("load_strict_env")}
fail() { exit 23; }
load_strict_env "$FILE" runtime`, { FILE: envFile }).status
  }
  for (const setting of ["DISABLED=true", "DISABLED=false", "HOST_OS=linux", "HOST_OS=macos", "HOST_OS=unknown", "OWNER=legacy"]) {
    assert.equal(load(setting), 0, setting)
  }
  for (const setting of ["DISABLED=", "DISABLED=0", "HOST_OS=darwin", "OWNER=other"]) assert.equal(load(setting), 0, setting)
  assert.notEqual(load("STATE_DIR=/tmp"), 0)
})

test("legacy telemetry volume checks reject foreign installations, projects and bind mounts", t => {
  const dir = directory(t)
  const result = run(`
docker() { printf '%s\\n' "linksense-telemetry:local:$options:linksense-production:critical:telemetry:$owner:$project:telemetry-data"; }
check() { host_check_data_volume linksense-telemetry installed "$1"; }
owner=$(host_installation_id installed)
project=linksense
options=null
check false
check true
project=foreign
! check false || exit 11
project=linksense
options=bind
! check false || exit 12
options=null
owner=$(host_installation_id other)
! check false || exit 13
! check true || exit 14
owner=legacy
! check false || exit 15
! check true || exit 16
owner=$(host_installation_id installed)
check true`, { INSTALL_DIR: dir })
  assert.equal(result.status, 0, result.stderr)
})

test("install state only carries forward previously recorded telemetry volumes", t => {
  const dir = directory(t)
  const fixture = Object.fromEntries([...fn("write_success_state").matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
  const result = run(`
${["write_success_state", "required_volumes", "common_data_volumes", "full_data_volumes", "recorded_full_volumes", "full_volume_was_installed", "required_networks"].map(fn).join("\n")}
docker() { echo linksense-telemetry; }
for ACTION in install repair upgrade convert; do
  write_success_state installed
  ! grep -q telemetry "$INSTALL_DIR/install-state.env" || exit 11
done
STATE_DATA_VOLUMES=linksense-postgres,linksense-redis,linksense-minio,linksense-user-data,linksense-backups,linksense-telemetry
docker() { return 1; }
for ACTION in repair upgrade convert; do
  write_success_state installed
  grep -Fxq "STATE_DATA_VOLUMES=$STATE_DATA_VOLUMES" "$INSTALL_DIR/install-state.env" || exit 12
done`, { ...fixture, INSTALL_DIR: dir, EDITION: "core", STATE_DATA_VOLUMES: "" })
  assert.equal(result.status, 0, result.stderr)
})

test("a requested or saved opt-out disables update checks when rewriting the runtime environment", t => {
  const dir = directory(t)
  const fixture = Object.fromEntries([...fn("write_runtime_env").matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
  mkdirSync(path.join(dir, "resources"))
  writeFileSync(path.join(dir, "resources/compose.common.yml"), readFileSync(new URL("../../deploy/release/compose.common.yml", import.meta.url)))
  const result = run(`
${fn("write_runtime_env")}
${fn("load_strict_env")}
fail() { exit 23; }
for ACTION in repair upgrade convert; do
  echo LINKSENSE_UPDATE_CHECK_DISABLED=false > "$INSTALL_DIR/.env"
  load_strict_env "$INSTALL_DIR/.env" runtime
  REQUESTED_UPDATE_CHECK_DISABLED=true
  write_runtime_env
  grep -Fxq LINKSENSE_UPDATE_CHECK_DISABLED=true "$INSTALL_DIR/.env" || exit 11
  load_strict_env "$INSTALL_DIR/.env" runtime
  REQUESTED_UPDATE_CHECK_DISABLED=false
  write_runtime_env
  grep -Fxq LINKSENSE_UPDATE_CHECK_DISABLED=true "$INSTALL_DIR/.env" || exit 12
done`, { ...fixture, INSTALL_DIR: dir, TMP_ROOT: dir, EDITION: "core" })
  assert.equal(result.status, 0, result.stderr)
})

test("an unsupported release warns without adding update settings rejected by its installed CLI", t => {
  const dir = directory(t)
  mkdirSync(path.join(dir, "resources"))
  writeFileSync(path.join(dir, "resources/compose.common.yml"), "services:\n  api:\n    environment:\n      NODE_ENV: production\n")
  const fixture = Object.fromEntries([...fn("write_runtime_env").matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
  const result = run(`
${["write_and_activate_runtime_env", "write_runtime_env", "load_strict_env"].map(fn).join("\n")}
fail() { exit 23; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; }
exec 3>&1
host_event warning unknown
host_event warning update_checks_unsupported extra
write_and_activate_runtime_env
! grep -q '^LINKSENSE_UPDATE_CHECK_DISABLED=' "$INSTALL_DIR/.env"`, {
    ...fixture, LINKSENSE_MANAGER_EVENTS: "1", INSTALL_DIR: dir, TMP_ROOT: dir, ACTION: "repair", EDITION: "core", RELEASE_VERSION: "v0.3.16", REQUESTED_UPDATE_CHECK_DISABLED: "true",
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /LINKSENSE_UPDATE_CHECK_DISABLED/u)
  assert.equal(result.stdout, "warning update_checks_unsupported\n")
})

for (const action of ["install", "upgrade", "convert"]) {
  test(`${action} resumes an explicit opt-out after checkpointing before the runtime rewrite`, t => {
    const dir = directory(t)
    const fixture = Object.fromEntries([...fn("write_runtime_env").matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
    const settings = {
      ...fixture, INSTALL_DIR: dir, TMP_ROOT: dir, ACTION: action, EDITION: "core", LINKSENSE_PLATFORM: "linux-amd64",
      RELEASE_VERSION: "v0.3.17", MANIFEST_SHA256: "a".repeat(64),
      STATE_RELEASE_VERSION: action === "convert" ? "v0.3.17" : "v0.3.16",
    }
    const save = run(`
${["write_pending_state", "write_upgrade_pending"].map(fn).join("\n")}
UPGRADE_FROM_VERSION=$STATE_RELEASE_VERSION
UPGRADE_STARTED_AT=2026-12-07T00:00:00Z
UPGRADE_BACKUP_URI=volume://linksense-backups/postgres/backup.dump
UPGRADE_BACKUP_SHA256=$MANIFEST_SHA256
if [ "$ACTION" = install ]; then write_pending_state; else write_upgrade_pending false; fi`, {
      ...settings, REQUESTED_UPDATE_CHECK_DISABLED: "true",
    })
    assert.equal(save.status, 0, save.stderr)
    mkdirSync(path.join(dir, "resources"))
    writeFileSync(path.join(dir, "resources/compose.common.yml"), readFileSync(new URL("../../deploy/release/compose.common.yml", import.meta.url)))
    writeFileSync(path.join(dir, ".env"), "LINKSENSE_UPDATE_CHECK_DISABLED=false\n")
    const resume = run(`
${["load_upgrade_checkpoint", "read_install_checkpoint", "load_strict_env", "require_loaded_keys", "write_runtime_env"].map(fn).join("\n")}
fail() { exit 23; }
verify_private_file() { :; }
if [ "$ACTION" = install ]; then read_install_checkpoint; else load_upgrade_checkpoint "$EDITION"; fi
load_strict_env "$INSTALL_DIR/.env" runtime
write_runtime_env
grep -Fxq LINKSENSE_UPDATE_CHECK_DISABLED=true "$INSTALL_DIR/.env"`, { ...settings, REQUESTED_UPDATE_CHECK_DISABLED: "false" })
    assert.equal(resume.status, 0, resume.stderr)
  })
}

test("an explicitly empty update check setting fails installer validation", () => {
  const result = spawnSync("/bin/sh", [path.join(import.meta.dirname, "../../deploy/release/linksense-installer.sh")], {
    encoding: "utf8", env: { ...process.env, LINKSENSE_INSTALL_ACTION: "invalid", LINKSENSE_UPDATE_CHECK_DISABLED: "" },
  })
  assert.match(result.stderr, /\[LS_HOST_invalid_config\].*LINKSENSE_UPDATE_CHECK_DISABLED/u)
})

test("bootstrap diagnostics never remove a container inherited from the caller", t => {
  const dir = directory(t)
  const pending = path.join(dir, "install.pending")
  writeFileSync(pending, [
    "STATE_FORMAT=2", "STATE_EDITION=core", "STATE_PLATFORM=linux-amd64",
    "STATE_RELEASE_VERSION=v0.3.16", `STATE_MANIFEST_SHA256=${"f".repeat(64)}`,
    "STATE_STARTED_AT=2026-12-14T00:00:00Z", "",
  ].join("\n"), { mode: 0o600 })
  writeFileSync(path.join(dir, "uname"), `#!/bin/sh
case "$1" in -s) echo ${process.getuid() === 0 ? "Linux" : "Darwin"} ;; -m) echo x86_64 ;; esac
`, { mode: 0o700 })
  writeFileSync(path.join(dir, "docker"), '#!/bin/sh\necho "$*" >> "$DIR/calls"\n', { mode: 0o700 })
  const result = spawnSync("/bin/sh", [path.join(import.meta.dirname, "../../deploy/release/linksense-installer.sh"), "--diagnose"], {
    encoding: "utf8", timeout: 10000,
    env: { DIR: dir, PATH: dir + ":/usr/bin:/bin", HOME: dir, HOST_PROBE_ID: "unrelated-service",
      LINKSENSE_INSTALL_ACTION: "install", LINKSENSE_INSTALL_EDITION: "core", LINKSENSE_INSTALL_DIR: dir },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /v0\.3\.16/u)
  assert.equal(existsSync(path.join(dir, "calls")), false)
})

test("diagnostics filter session headers, master keys and JSON credentials without hiding progress", () => {
  const result = run(`host_redact_diagnostics <<'LOG'
LINKSENSE_CREDENTIAL_MASTER_KEY=fixture-marker
Cookie: session=fixture-marker
Set-Cookie: session=fixture-marker
{"accessToken":"fixture-marker"}
{"refreshToken": "fixture-marker"}
{"clientSecret": "fixture-marker"}
{"userPassword":"fixture-marker"}
{"apiKey":"fixture-marker"}
Downloading 3 MB / 8 MB
LOG`)
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(result.stdout, /fixture-marker/u)
  assert.match(result.stdout, /Downloading 3 MB \/ 8 MB/u)
})

test("a tokenizer diagnostic rejects an authenticated manifest URL before printing or fetching it", () => {
  const result = run(`host_tokenizer_sources "https://name:fixture-marker@huggingface.co/model?download=true"`)
  assert.notEqual(result.status, 0)
  assert.doesNotMatch(result.stdout + result.stderr, /fixture-marker/u)
})

test("custom legacy storage is read only when the explicit role matches protected metadata and labels", () => {
  const result = run(`
docker() { printf '%s:local:null:linksense-production:critical:backups:::\\n' "$5"; }
host_check_data_volume prior-snapshots stamp true backups || exit 90
if host_check_data_volume linksense-redis stamp true backups; then exit 91; fi
if host_check_data_volume prior-snapshots stamp true user-data; then exit 92; fi
if host_check_data_volume prior-snapshots stamp true; then exit 93; fi
if host_check_data_volume 'name,other' stamp true backups; then exit 94; fi`, { INSTALL_DIR: "/installation" })
  assert.equal(result.status, 0, result.stderr)
})

test("the management CLI rejects a healthy API when the public Web endpoint is unavailable", () => {
  const ready = cli.match(/^ready\(\) \{\n[\s\S]*?^\}/mu)?.[0]
  assert.ok(ready)
  const result = run(`${ready}
local_url() { printf 'http://127.0.0.1:%s' "$1"; }
curl() { for endpoint in "$@"; do :; done; case "$endpoint" in */api/v1/system/health/ready) return 0 ;; *) return 22 ;; esac; }
ready 18081`)
  assert.equal(result.status, 22, result.stderr)
})

test("macOS opens the public URL after installation and other hosts do not", t => {
  const macDir = directory(t)
  const mac = run(`${fn("open_public_url")}
open() { printf 'opened:%s\\n' "$1" > "$DIR/opened"; }
HOST_OS=Darwin
LINKSENSE_PUBLIC_BASE_URL=http://192.0.2.10:18081
open_public_url`, { DIR: macDir })
  assert.equal(mac.status, 0, mac.stderr)
  assert.equal(readFileSync(path.join(macDir, "opened"), "utf8").trim(), "opened:http://192.0.2.10:18081")

  const linuxDir = directory(t)
  const linux = run(`${fn("open_public_url")}
open() { printf 'opened:%s\\n' "$1" > "$DIR/opened"; }
HOST_OS=Linux
LINKSENSE_PUBLIC_BASE_URL=http://192.0.2.10:18081
open_public_url`, { DIR: linuxDir })
  assert.equal(linux.status, 0, linux.stderr)
  assert.equal(existsSync(path.join(linuxDir, "opened")), false)
})

test("a minimal host without cmp is rejected before reading installation tools or modifying state", t => {
  const dir = directory(t)
  const result = run(`${fn("preflight")}
command() { case "$*" in '-v curl') return 0 ;; '-v cmp') return 1 ;; *) return 99 ;; esac; }
host_use_saved_tools() { touch "$DIR/mutated"; }
HOST_OS=Darwin
preflight`, { DIR: dir })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /LS_HOST_required_command.*cmp.*diffutils/u)
  assert.equal(existsSync(path.join(dir, "mutated")), false)
})

test("a host without PTY support is rejected before creating installation state", t => {
  const dir = directory(t)
  const result = run(`${fn("preflight")}
command() { case "$*" in '-v curl'|'-v cmp') return 0 ;; '-v script') return 1 ;; *) return 99 ;; esac; }
host_use_saved_tools() { touch "$DIR/mutated"; }
HOST_OS=Darwin
preflight`, { DIR: dir })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /LS_HOST_required_command.*script.*util-linux/u)
  assert.equal(existsSync(path.join(dir, "mutated")), false)
})

for (const [action, scenario] of [
  ["repair", "complete"],
  ["repair", "unsafe"],
  ["repair", "locked"],
  ["upgrade", "complete"],
  ["upgrade", "complete-with-backup-digest"],
  ["upgrade", "complete-with-world-backup"],
  ["upgrade", "complete-with-disabled-checks"],
  ["upgrade", "unsafe"],
  ["upgrade", "interrupted"],
  ["convert", "complete"],
  ["convert", "unsafe"],
  ["convert", "interrupted"],
  ["convert", "check"],
  ["convert", "interrupted-check"],
  ["convert", "interrupted-check-missing-image"],
]) {
  test(`${action} dispatch handles the ${scenario} checkpoint under the install lock`, t => {
    const dir = directory(t)
    const installDir = path.join(dir, "install")
    const pending = path.join(installDir, "upgrade.pending")
    mkdirSync(installDir)
    const version = "v0.3.15"
    const installed = "2026-12-04T00:00:00Z"
    const completed = "2026-12-06T00:01:00Z"
    const started = "2026-12-06T00:00:00Z"
    const digest = "a".repeat(64)
    const volumes = "linksense-backups"
    const converting = action === "convert"
    const interrupted = scenario.startsWith("interrupted")
    const checking = scenario === "check" || scenario.startsWith("interrupted-check")
    const missingImage = scenario === "interrupted-check-missing-image"
    const releasePostgres = `docker.io/library/postgres@sha256:${"d".repeat(64)}`
    const installedPostgres = releasePostgres.replace("docker.io/library", "fixture.example/mirror")
    const checkpointTarget = interrupted && !converting ? "v0.3.16" : version
    const checkpointSource = converting || interrupted ? version : "v0.3.14"
    const checkpointEdition = interrupted && converting ? "core" : "full"
    const checkpointDigest = checkpointTarget === version ? digest : "b".repeat(64)
    const backup = (from, to, stamp) => `volume://${volumes}/postgres/linksense-preupgrade-${from}-to-${to}-${stamp}.dump`
    const completedBackup = backup(converting ? version : "v0.3.14", version, "20261206T000005Z")
    const checkpointBackup = interrupted ? backup(checkpointSource, checkpointTarget, "20261206T000105Z") : completedBackup
    const contents = [
      "UPGRADE_FORMAT=1",
      `UPGRADE_EDITION=${checkpointEdition}`,
      "UPGRADE_PLATFORM=linux-amd64",
      `UPGRADE_FROM_VERSION=${checkpointSource}`,
      `UPGRADE_TARGET_VERSION=${checkpointTarget}`,
      `UPGRADE_TARGET_MANIFEST_SHA256=${checkpointDigest}`,
      `UPGRADE_BACKUP_URI=${checkpointBackup}`,
      ...(scenario.startsWith("complete-with-") ? [`UPGRADE_BACKUP_SHA256=${digest}`] : []),
      ...(scenario === "complete-with-world-backup" ? [`UPGRADE_WORLD_BACKUP_SHA256=${digest}`] : []),
      ...(scenario === "complete-with-disabled-checks" ? ["UPGRADE_UPDATE_CHECK_DISABLED=true"] : []),
      "UPGRADE_MIGRATION_STARTED=true",
      `UPGRADE_STARTED_AT=${interrupted ? completed : started}`,
      "",
    ].join("\n")
    writeFileSync(pending, contents, { mode: 0o600 })
    if (scenario === "unsafe") writeFileSync(pending, `${contents}UPGRADE_EDITION=core\n`)
    const original = readFileSync(pending, "utf8")
    writeFileSync(path.join(installDir, "install-state.env"), [
      "STATE_FORMAT=2",
      "STATE_EDITION=full",
      "STATE_PLATFORM=linux-amd64",
      `STATE_INSTALL_DIR=${installDir}`,
      `STATE_RELEASE_VERSION=${version}`,
      `STATE_MANIFEST_SHA256=${digest}`,
      `STATE_INSTALLED_AT=${installed}`,
      `STATE_LAST_SUCCESS_AT=${completed}`,
      ...(converting
        ? ["STATE_PREVIOUS_EDITION=core", `STATE_LAST_CONVERSION_BACKUP_URI=${completedBackup}`, `STATE_LAST_CONVERSION_AT=${completed}`]
        : ["STATE_PREVIOUS_RELEASE_VERSION=v0.3.14", `STATE_LAST_UPGRADE_BACKUP_URI=${completedBackup}`, `STATE_LAST_UPGRADE_AT=${completed}`]),
      "",
    ].join("\n"), { mode: 0o600 })
    writeFileSync(path.join(installDir, ".env"), [
      `LINKSENSE_EDITION=${checkpointEdition}`,
      "LINKSENSE_PLATFORM=linux-amd64",
      `LINKSENSE_VERSION=${checkpointTarget}`,
      `LINKSENSE_BACKUP_VOLUME=${volumes}`,
      `POSTGRES_IMAGE=${installedPostgres}`,
      ...(scenario === "complete-with-disabled-checks" ? ["LINKSENSE_UPDATE_CHECK_DISABLED=true"] : []),
      ...(scenario === "complete-with-world-backup" ? [
        "WORKFLOW_POSTGRES_URL=postgresql://world@world.invalid/world%5Ffixture",
        `WORKFLOW_POSTGRES_ENCRYPTION_KEYS=${JSON.stringify([{ id: "fixture", from: "2020-01-01T00:00:00Z", key: Buffer.alloc(32, 7).toString("base64") }])}`,
      ] : []),
      "",
    ].join("\n"), { mode: 0o600 })

    const start = installer.lastIndexOf('\nlog_stage "Stage 1: run the read-only host preflight."')
    assert.ok(start >= 0)
    const result = run(`
${["validate_install_dir", "file_owner_uid", "file_mode", "verify_private_file", "fail", "pull_image", "reuse_installed_image",
  "load_strict_env", "require_loaded_keys", "version_ge", "load_upgrade_checkpoint", "verify_upgrade_backup", "repair_action", "upgrade_action", "convert_action"].map(fn).join("\n")}
trap host_unlock_installation EXIT
log_stage() { :; }
resolve_http_port() { :; }
resolve_cpu_mode() { :; }
preflight() { test -f "$INSTALL_DIR.install-lock/owner"; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; }
verify_existing_volumes() { :; }
check_full_conversion_targets() { :; }
configure_full_resources() { :; }
validate_managed_volume() { test "$*" = 'linksense-backups backups'; }
docker() {
  case "$1:$2" in
    image:inspect)
      test "$LINKSENSE_CONVERT_CHECK" = true || return 99
      case "$3" in
        "$IMAGE_BUSYBOX") : ;;
        "$POSTGRES_IMAGE") test "$SCENARIO" != interrupted-check-missing-image ;;
        *) return 1 ;;
      esac ;;
    run:*)
      shift
      if [ "$LINKSENSE_CONVERT_CHECK" = true ]; then
        test "$1:$2" = '--pull=never:--read-only' || return 99
        shift 2
      fi
      test "$1 $2 $3 $4 $5 $6 $7 $8 $9" = "--rm --network none --mount type=volume,src=$LINKSENSE_BACKUP_VOLUME,dst=/backups,readonly,volume-nocopy --entrypoint /bin/sh $POSTGRES_IMAGE -ec" || return 99
      shift 9
      case "$1" in *'pg_restore --file=/dev/null'*) :;; *) return 99;; esac
      test "$2 $3" = "sh /backups/postgres/\${FIXTURE_BACKUP##*/}" || return 99
      test "$UPGRADE_MIGRATION_STARTED" = true && test -f "$INSTALL_DIR/upgrade.pending" || return 99
      printf '%s\\n' "$FIXTURE_DIGEST"
      printf 'resume-backup\\n' >> "$TRACE" ;;
    *) return 99 ;;
  esac
}
host_pull_attempt() { printf 'unexpected pull\\n' >> "$TRACE"; return 99; }
release_base() { printf 'https://release.example'; }
fetch_manifest() {
  RELEASE_VERSION=$FIXTURE_VERSION
  MANIFEST_SHA256=$FIXTURE_DIGEST
}
validate_resource_budget() { :; }
check_full_cpu() { :; }
check_release_storage() {
  printf 'storage %s\\n' "$EDITION" >> "$TRACE"
  disk_target_images=11
  disk_uncached_images=0
}
check_upgrade_backup_storage() { printf 'backup space %s\\n' "$EDITION" >> "$TRACE"; }
download_tokenizer() { test "$EDITION" = core; }
fetch_release_resources() {
  case "$SCENARIO" in
    complete|complete-with-*) test ! -e "$INSTALL_DIR/upgrade.pending" ;;
    check|interrupted*) test -f "$INSTALL_DIR/upgrade.pending" ;;
    *) exit 90 ;;
  esac
  printf 'resources\\n' >> "$TRACE"
  if [ "$LINKSENSE_CONVERT_CHECK" = false ]; then exit 88; fi
}
rm() {
  if [ "$*" = "-f $INSTALL_DIR/upgrade.pending" ]; then
    test "$HOST_LOCK_HELD" = true
    test "$(sed -n '1p' "$INSTALL_DIR.install-lock/owner")" = "$$"
    printf 'cleared\\n' >> "$TRACE"
  fi
  command rm "$@"
}
if [ "$SCENARIO" = locked ]; then
  (umask 077; mkdir "$INSTALL_DIR.install-lock")
  printf '%s\\n' "$PARENT_PID" "$(TZ=UTC LC_ALL=C ps -p "$PARENT_PID" -o lstart=)" > "$INSTALL_DIR.install-lock/owner"
fi
EDITION=full
HTTP_PORT=18081
LINKSENSE_PLATFORM=linux-amd64
INSTALL_OWNER_UID=$(id -u)
UPGRADE_PENDING_EXISTED=false
UPGRADE_PREVIOUS_TOKENIZER_REVISION=
${installer.slice(start)}`, {
      ACTION: action, INSTALL_DIR: installDir, TRACE: path.join(dir, "trace"), TMPDIR: dir,
      SCENARIO: scenario, PARENT_PID: String(process.pid), LINKSENSE_CONVERT_TO: "core",
      LINKSENSE_CONVERT_CHECK: String(checking), LINKSENSE_IMAGE_MIRROR: "off",
      IMAGE_BUSYBOX: `docker.io/library/busybox@sha256:${"e".repeat(64)}`, IMAGE_POSTGRES: releasePostgres,
      FIXTURE_VERSION: action === "upgrade" && !interrupted ? "v0.3.16" : checkpointTarget,
      FIXTURE_DIGEST: action === "upgrade" ? "b".repeat(64) : checkpointDigest,
      FIXTURE_BACKUP: checkpointBackup,
    })
    assert.equal(result.status, ["unsafe", "locked"].includes(scenario) || missingImage ? 1 : checking ? 0 : 88, result.stderr)
    assert.equal(existsSync(`${installDir}.install-lock`), scenario === "locked")
    const trace = path.join(dir, "trace")
    if (scenario.startsWith("complete")) {
      assert.equal(existsSync(pending), false)
      assert.equal(readFileSync(trace, "utf8"), "cleared\nresources\n")
    } else {
      assert.equal(readFileSync(pending, "utf8"), original)
      if (missingImage) {
        assert.match(result.stderr, /\[LS_HOST_convert_check_image_missing\]/u)
        assert.ok(result.stderr.includes(releasePostgres))
        assert.equal(existsSync(trace), false)
      } else if (scenario === "interrupted-check") {
        assert.equal(readFileSync(trace, "utf8"), "resume-backup\nresources\nstorage core\n")
      } else if (scenario === "check") assert.equal(readFileSync(trace, "utf8"), "resources\nstorage core\nbackup space full\n")
      else if (interrupted) assert.equal(readFileSync(trace, "utf8"), "resume-backup\nresources\n")
      else assert.equal(existsSync(trace), false)
    }
  })
}

for (const [value, status] of [["", 0], ["--max-old-space-size=1024", 0], ["bad value", 1], ["$(id)", 1]]) {
  test(`protected optional Node settings ${status === 0 ? "accept" : "reject"} ${JSON.stringify(value)}`, t => {
    const dir = directory(t)
    writeFileSync(path.join(dir, ".env"), `LINKSENSE_API_NODE_OPTIONS=${value}\nLINKSENSE_RUNNER_NODE_OPTIONS=\n`, { mode: 0o600 })
    const result = run(`${fn("load_strict_env")}\nfail() { echo "$*" >&2; exit 1; }\nload_strict_env "$DIR/.env" runtime`, { DIR: dir })
    assert.equal(result.status, status, result.stderr)
  })
}

test("runtime environment writing never persists an Agent selector", t => {
  const dir = directory(t)
  const writer = fn("write_runtime_env")
  const fixture = Object.fromEntries([...writer.matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
  const result = run(`${writer}\nwrite_runtime_env`, {
    ...fixture,
    INSTALL_DIR: dir,
    EDITION: "core",
    RESOURCE_HOST_ADAPTATION_FORMAT: "1",
    LINKSENSE_AI_HARNESS: "pi",
    LINKSENSE_INSTALLED_AI_HARNESS: "dsh",
  })
  assert.equal(result.status, 0, result.stderr)
  const generated = readFileSync(path.join(dir, ".env"), "utf8")
  assert.doesNotMatch(generated, /^LINKSENSE_(?:INSTALLED_)?AI_HARNESS=/mu)
})

test("runtime environment loading ignores legacy and caller Agent selectors", t => {
  const dir = directory(t)
  writeFileSync(path.join(dir, ".env"), "LINKSENSE_INSTALLED_AI_HARNESS=pi\n", { mode: 0o600 })
  const result = run(`unset LINKSENSE_AI_HARNESS LINKSENSE_INSTALLED_AI_HARNESS
${fn("load_strict_env")}
load_strict_env "$DIR/.env" runtime
printf '%s:%s\\n' "\${LINKSENSE_AI_HARNESS-unset}" "\${LINKSENSE_INSTALLED_AI_HARNESS-unset}"`, {
    DIR: dir,
    LINKSENSE_AI_HARNESS: "claude",
    LINKSENSE_INSTALLED_AI_HARNESS: "ai-sdk",
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), "unset:unset")
})

test("a resumed Full install rejects a redirected tokenizer binding while loading the protected environment", t => {
  const dir = directory(t)
  const writer = fn("write_runtime_env")
  const fixture = Object.fromEntries([...writer.matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
  writeFileSync(path.join(dir, ".env"), "LINKSENSE_TOKENIZER_VOLUME=other-tokenizer\n", { mode: 0o600 })
  const result = run(`${writer}
${["load_strict_env", "require_loaded_keys", "load_runtime_env", "check_full_bindings", "validate_http_origin"].map(fn).join("\n")}
fail() { echo "$*" >&2; exit 1; }
verify_private_file() { :; }
write_runtime_env
load_runtime_env`, {
    ...fixture, ACTION: "install", INSTALL_DIR: dir, EDITION: "full", HOST_OS: "Linux", RESOURCE_HOST_ADAPTATION_FORMAT: "1",
    LINKSENSE_CPU_QUOTA_MODE: "strict", HOST_CPU_QUOTA_MODE: "strict", LINKSENSE_PUBLIC_BASE_URL: "http://localhost", LINKSENSE_PUBLIC_SCHEME: "http",
    LINKSENSE_PLATFORM: "linux-amd64", docker_platform: "linux-amd64", docker_endpoint: "unix:///var/run/docker.sock",
    LINKSENSE_DOCKER_SOCKET_SOURCE: "/var/run/docker.sock", LINKSENSE_DOCKER_SOCKET_PATH: "/var/run/docker.sock",
  })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /LS_HOST_invalid_config.*LINKSENSE_TOKENIZER_VOLUME/u)
})

test("empty optional Node settings do not permit an empty runtime JWT secret", t => {
  const dir = directory(t)
  const writer = fn("write_runtime_env")
  const fixture = Object.fromEntries([...writer.matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
  const result = run(`${writer}
${fn("load_strict_env")}
${fn("require_loaded_keys")}
${fn("load_runtime_env")}
fail() { echo "$*" >&2; exit 1; }
verify_private_file() { :; }
write_runtime_env
load_runtime_env`, {
    ...fixture, INSTALL_DIR: dir, EDITION: "core", HOST_OS: "Linux", RESOURCE_HOST_ADAPTATION_FORMAT: "1",
    LINKSENSE_CPU_QUOTA_MODE: "strict", HOST_CPU_QUOTA_MODE: "strict", LINKSENSE_JWT_SECRET: "",
    LINKSENSE_PLATFORM: "linux-amd64", docker_platform: "linux-amd64", docker_endpoint: "unix:///var/run/docker.sock",
    LINKSENSE_DOCKER_SOCKET_SOURCE: "/var/run/docker.sock", LINKSENSE_DOCKER_SOCKET_PATH: "/var/run/docker.sock",
  })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /Required secret LINKSENSE_JWT_SECRET is missing/u)
})

test("macOS discovers per-user Docker tools without replacing an existing Docker CLI", t => {
  const dir = directory(t)
  const dockerBin = path.join(dir, ".docker/bin")
  mkdirSync(dockerBin, { recursive: true })
  writeFileSync(path.join(dir, "uname"), '#!/bin/sh\necho Darwin\n', { mode: 0o755 })
  writeFileSync(path.join(dockerBin, "docker"), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  writeFileSync(path.join(dockerBin, "docker-credential-desktop"), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const environment = { HOME: dir, PATH: dir }
  const discovered = run('echo "$DOCKER_CLI"\ncommand -v docker-credential-desktop', environment)
  assert.equal(discovered.status, 0, discovered.stderr)
  assert.equal(discovered.stdout, `${dockerBin}/docker\n${dockerBin}/docker-credential-desktop\n`)
  writeFileSync(path.join(dir, "docker"), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  assert.equal(run('echo "$DOCKER_CLI"', environment).stdout, `${dir}/docker\n`)
})

test("macOS checks the configured credential store without displaying credential data", t => {
  const dir = directory(t)
  writeFileSync(path.join(dir, "plutil"), `#!/bin/sh\nexec "${process.execPath}" "${dir}/plutil.cjs" "$@"\n`, { mode: 0o755 })
  writeFileSync(path.join(dir, "plutil.cjs"), `
const fs = require("node:fs");
const args = process.argv.slice(2);
try {
  const data = JSON.parse(fs.readFileSync(args.at(-1), "utf8"));
  if (args[0] === "-convert") process.exit(0);
  if (args[1] === "credHelpers") {
    if (!data.credHelpers || typeof data.credHelpers !== "object") process.exit(1);
    process.stdout.write(Object.keys(data.credHelpers).join("\\n"));
    process.exit(0);
  }
  if (typeof data.credsStore !== "string") process.exit(1);
  process.stdout.write(data.credsStore);
} catch { process.exit(1); }
`)
  writeFileSync(path.join(dir, "config.json"), JSON.stringify({ credsStore: "fixture-missing", auths: { secret: { auth: "private-value" } } }))
  const environment = { DOCKER_CONFIG: dir, PATH: `${dir}:${process.env.PATH}` }
  const result = run('HOST_OS=Darwin\nhost_check_docker_credentials', environment)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /docker-credential-fixture-missing/u)
  assert.doesNotMatch(result.stderr, /private-value/u)
  writeFileSync(path.join(dir, "docker-credential-osxkeychain"), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  writeFileSync(path.join(dir, "config.json"), JSON.stringify({
    credsStore: "fixture-missing",
    credHelpers: { "https://index.docker.io/v1/": "osxkeychain", "ghcr.io": "osxkeychain" },
  }))
  assert.equal(run('HOST_OS=Darwin\nhost_check_docker_credentials', environment).status, 0)
  writeFileSync(path.join(dir, "config.json"), JSON.stringify({ credsStore: "fixture-missing", credHelpers: {} }))
  assert.equal(run('HOST_OS=Darwin\nhost_check_docker_credentials', environment).status, 1)
  writeFileSync(path.join(dir, "config.json"), JSON.stringify({ auths: {} }))
  assert.equal(run('HOST_OS=Darwin\nhost_check_docker_credentials', environment).status, 0)
  writeFileSync(path.join(dir, "config.json"), JSON.stringify({ credsStore: null, optional: null }))
  assert.equal(run('HOST_OS=Darwin\nhost_check_docker_credentials', environment).status, 0)
})

test("network failures suggest a reachable local proxy", () => {
  const result = run(`
curl() { case "$*" in *127.0.0.1:7890*) return 0 ;; *) return 28 ;; esac; }
host_proxy_hint`, { LINKSENSE_PROXY_HINT: "auto" })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /127\.0\.0\.1:7890/u)
})

test("network diagnostics report both channels, honor a custom release source and redact proxy errors", t => {
  const dir = directory(t)
  const result = run(`
curl() { echo "$*" >> "$DIR/calls"; echo 'https://user:private-value@proxy.example' >&2; return 28; }
host_bounded() { shift; "$@"; }
docker() { case "$1" in info|pull) echo "$*" >> "$DIR/docker-calls"; return 0 ;; *) return 1 ;; esac; }
host_check_docker_credentials() { :; }
DOCKER_CLI=docker
host_network_diagnostics https://downloads.example/release hello-world:latest`, { DIR: dir })
  assert.equal(result.status, 1)
  assert.match(result.stdout, /FAIL.*terminal-release/u)
  assert.match(result.stdout, /PASS.*docker-pull/u)
  assert.doesNotMatch(result.stdout + result.stderr, /private-value/u)
  assert.match(readFileSync(path.join(dir, "calls"), "utf8"), /downloads.example\/release\/release-manifest.env/u)
  assert.doesNotMatch(readFileSync(path.join(dir, "calls"), "utf8"), /raw\.githubusercontent\.com/u)
  assert.match(readFileSync(path.join(dir, "docker-calls"), "utf8"), /pull hello-world:latest/u)
})

for (const scenario of [
  { edition: "full", origin: true, status: 0 },
  { edition: "full", origin: false, status: 1 },
  { edition: "full", origin: false, mirror: true, status: 0 },
  { edition: "core", origin: false, status: 0 },
]) {
  const { edition, origin, mirror, status } = scenario
  const behavior = edition === "core" ? "skip" : status === 0 ? "accept" : "report"
  test(`${edition} network diagnostics ${behavior} the tokenizer asset source`, t => {
    const dir = directory(t)
    const result = run(`
curl() {
  out= url=
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -o) out=$2; shift 2 ;;
      -*) shift ;;
      *) url=$1; shift ;;
    esac
  done
  printf '%s\\n' "$url" >> "$DIR/calls"
  case "$url" in
    */release-manifest.env)
      printf '%s\\n' 'TOKENIZER_FILE_COUNT=5' 'TOKENIZER_FILE_1_URL=https://huggingface.co/Qwen/Qwen3-Embedding-4B/resolve/revision/config.json?download=true' > "$out" ;;
    *hf-mirror.com*) [ "$MIRROR" = true ] ;;
    *huggingface.co*) [ "$ORIGIN" = true ] ;;
    *) return 1 ;;
  esac
}
host_bounded() { shift; "$@"; }
docker() { case "$1" in info|pull) return 0 ;; *) return 1 ;; esac; }
host_check_docker_credentials() { :; }
EDITION=$EDITION_FIXTURE
DOCKER_CLI=docker
host_network_diagnostics https://downloads.example/release hello-world:latest`,
      { DIR: dir, ORIGIN: String(origin), MIRROR: String(mirror === true), EDITION_FIXTURE: edition, LINKSENSE_HUGGINGFACE_MIRRORS: "" })
    assert.equal(result.status, status, result.stderr)
    const calls = readFileSync(path.join(dir, "calls"), "utf8")
    if (edition === "core") {
      assert.doesNotMatch(result.stdout, /terminal-tokenizer/u)
      assert.doesNotMatch(calls, /huggingface/u)
    } else if (status === 0) {
      assert.match(result.stdout, mirror ? /PASS.*terminal-tokenizer:hf-mirror\.com/u : /PASS.*terminal-tokenizer:huggingface\.co/u)
      assert.match(calls, /linksense\.org\/hf.*config\.json/u)
      if (mirror) assert.match(calls, /hf-mirror\.com.*config\.json/u)
      else assert.match(calls, /huggingface\.co.*config\.json/u)
    } else {
      assert.match(result.stdout, /FAIL.*terminal-tokenizer/u)
      assert.match(result.stdout, /Full tokenizer asset source is unreachable/u)
      assert.match(calls, /huggingface\.co.*config\.json/u)
    }
  })
}

test("tokenizer sources prefer the company mirror, then the manifest URL, then the host mirror", () => {
  const url = "https://huggingface.co/Qwen/Qwen3-Embedding-4B/resolve/revision/config.json?download=true"
  const defaulted = run(`host_tokenizer_sources '${url}'`, { LINKSENSE_HUGGINGFACE_MIRRORS: "" })
  assert.equal(defaulted.status, 0, defaulted.stderr)
  assert.deepEqual(defaulted.stdout.trim().split("\n"), [
    url.replace("huggingface.co", "linksense.org/hf"),
    url.replace("huggingface.co", "hf-mirror.com"),
    url,
  ])

  const configured = run(`host_tokenizer_sources '${url}'`, {
    LINKSENSE_HUGGINGFACE_MIRRORS: "huggingface.co=mirror.example/hf;example.test=other.example",
  })
  assert.equal(configured.status, 0, configured.stderr)
  assert.deepEqual(configured.stdout.trim().split("\n"), [
    url, "https://mirror.example/hf/Qwen/Qwen3-Embedding-4B/resolve/revision/config.json?download=true",
  ])

  const disabled = run(`host_tokenizer_sources '${url}'`, { LINKSENSE_HUGGINGFACE_MIRRORS: "off" })
  assert.deepEqual(disabled.stdout.trim().split("\n"), [url])

  const other = run("host_tokenizer_sources 'https://downloads.example/tokenizer/config.json'", { LINKSENSE_HUGGINGFACE_MIRRORS: "" })
  assert.deepEqual(other.stdout.trim().split("\n"), ["https://downloads.example/tokenizer/config.json"])

  const invalid = run(`host_tokenizer_sources '${url}'`, { LINKSENSE_HUGGINGFACE_MIRRORS: "HuggingFace=mirror.example" })
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /LS_HOST_invalid_config/u)
})

test("stage timing records every stage and reports elapsed minutes", () => {
  const result = run(`
${fn("format_duration")}
${fn("log_stage")}
${fn("print_stage_timings")}
log() { printf '%s\\n' "$*"; }
INSTALL_STARTED_EPOCH=
STAGE_TIMING_NAME=
STAGE_TIMING_EPOCH=
STAGE_TIMINGS=
date() { printf '%s\\n' "$CLOCK"; }
CLOCK=100
log_stage "Stage A"
CLOCK=160
log_stage "Stage B"
CLOCK=175
print_stage_timings`)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.trimEnd().split("\n"), [
    "Stage A (elapsed 0s)",
    "Stage B (elapsed 1m 00s)",
    "Stage timings:",
    "  Stage A: 1m 00s",
    "  Stage B: 15s",
    "Total elapsed: 1m 15s",
  ])
})

test("stage timings are persisted in a stable owner-only file", t => {
  const dir = directory(t)
  const result = run(`${fn("format_duration")}
${fn("log_stage")}
${fn("write_stage_timings")}
log() { :; }
INSTALL_DIR=$DIR/install
mkdir -p "$INSTALL_DIR"
ACTION=install
EDITION=core
RELEASE_VERSION=v0.1.0
INSTALL_STARTED_EPOCH=
STAGE_TIMING_NAME=
STAGE_TIMING_EPOCH=
STAGE_TIMINGS=
date() {
  case "$*" in
    *%Y-%m-%dT%H:%M:%SZ*) printf '2026-01-01T00:00:00Z' ;;
    *) printf '%s\\n' "$CLOCK" ;;
  esac
}
CLOCK=100
log_stage "Stage A"
CLOCK=160
log_stage "Stage B"
CLOCK=175
write_stage_timings
cat "$INSTALL_DIR/install-timings.env"
`, { DIR: dir })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.trimEnd().split("\n"), [
    "TIMINGS_FORMAT=1",
    "TIMINGS_ACTION=install",
    "TIMINGS_EDITION=core",
    "TIMINGS_RELEASE_VERSION=v0.1.0",
    "TIMINGS_STARTED_EPOCH=100",
    "TIMINGS_RECORDED_AT=2026-01-01T00:00:00Z",
    "TIMINGS_TOTAL_SECONDS=75",
    "TIMINGS_STAGE_1_NAME=Stage A",
    "TIMINGS_STAGE_1_SECONDS=60",
    "TIMINGS_STAGE_2_NAME=Stage B",
    "TIMINGS_STAGE_2_SECONDS=15",
    "TIMINGS_STAGE_COUNT=2",
  ])
  assert.equal(statSync(path.join(dir, "install", "install-timings.env")).mode & 0o777, 0o600)
})

test("Full install localizes its timing and readiness messages in all six locales and falls back to Chinese", t => {
  const install = `
${["install_action", "verify_service_stability", "run_full_release_probe", "format_duration", "log_stage", "print_stage_timings", "write_stage_timings", "on_exit", "log", "fail", "open_public_url"].map(fn).join("\n")}
PROGRAM=installer
ACTION=install
EDITION=full
RELEASE_VERSION=v0.1.0
INSTALL_DIR=$DIR/install
TMP_ROOT=$DIR
DIAGNOSTICS_READY=false
INSTALL_STARTED_EPOCH=
STAGE_TIMING_NAME=
STAGE_TIMING_EPOCH=
STAGE_TIMINGS=
date() { printf '%s\\n' "$CLOCK"; }
${["verify_fresh_targets", "install", "write_env", "load_runtime_env", "fetch_release_resources",
    "install_resources", "pull_images", "probe_host_runtime", "create_install_volumes", "publish_tokenizer",
    "start_stack", "activate_management_cli", "host_save_tools", "print_initialization_credential",
    "restore_pre_migration_upgrade", "cleanup"].map(name => `${name}() { :; }`).join("\n")}
write_pending_state() { STATE_STARTED_AT=fixture; touch "$INSTALL_DIR/install.pending"; }
write_stage_timings() { :; }
wait_for_health() { CLOCK=130; printf 'healthy\\n'; verify_service_stability; }
service_snapshot() { echo healthy; [ "$CLOCK" != 160 ] || touch "$DIR/window"; }
sleep() { CLOCK=$((CLOCK + $1)); }
compose_bounded() {
  for i in $(seq 1 100); do [ ! -f "$DIR/window" ] || break; /bin/sleep 0.01; done
  printf 'Full release probe passed.\\n'
  return "$PROBE_STATUS"
}
write_success_state() { CLOCK=175; }
CLOCK=100
trap on_exit EXIT
log_stage "Stage 1"
install_action`
  for (const [locale, stage, header, total, elapsed, ready] of [
    ["zh-CN", "Stage 1（已用时 0 秒）", "各阶段用时：", "总用时：1 分 15 秒", "已用时：60 秒", "基础健康检查已通过。"],
    ["en-US", "Stage 1 (elapsed 0s)", "Stage timings:", "Total elapsed: 1m 15s", "Elapsed: 60s", "Basic health checks passed."],
    ["es-ES", "Stage 1 (tiempo transcurrido: 0 s)", "Tiempos por etapa:", "Tiempo total: 1 min 15 s", "Tiempo transcurrido: 60 s", "Se han superado las comprobaciones básicas de estado."],
    ["pt-BR", "Stage 1 (tempo decorrido: 0 s)", "Tempos por etapa:", "Tempo total: 1 min 15 s", "Tempo decorrido: 60 s", "As verificações básicas de integridade foram concluídas com sucesso."],
    ["fr-FR", "Stage 1 (temps écoulé : 0 s)", "Durées par étape :", "Temps total : 1 min 15 s", "Temps écoulé : 60 s", "Les contrôles de santé de base ont réussi."],
    ["ja-JP", "Stage 1（経過時間：0秒）", "各ステージの所要時間：", "合計所要時間：1分15秒", "経過時間：60秒", "基本的なヘルスチェックに合格しました。"],
    ["unknown", "Stage 1（已用时 0 秒）", "各阶段用时：", "总用时：1 分 15 秒", "已用时：60 秒", "基础健康检查已通过。"],
  ]) {
    const environment = { DIR: directory(t), LINKSENSE_CLI_LANGUAGE: locale }
    const success = run(install, { ...environment, PROBE_STATUS: "0" })
    assert.equal(success.status, 0, success.stderr)
    assert.ok(success.stdout.includes(stage), `${locale}: ${success.stdout}`)
    assert.ok(success.stdout.includes(header), `${locale}: ${success.stdout}`)
    assert.ok(success.stdout.includes(total), `${locale}: ${success.stdout}`)
    const readiness = success.stdout.indexOf(ready)
    assert.ok(readiness > success.stdout.indexOf("healthy") && readiness < success.stdout.indexOf("Full release probe passed."), `${locale}: ${success.stdout}`)

    const failure = run(install, { ...environment, DIR: directory(t), PROBE_STATUS: "1" })
    assert.equal(failure.status, 1, failure.stderr)
    assert.match(failure.stderr, /FAILED: installer stopped during stage: Stage 6\/7/u)
    assert.ok(failure.stderr.includes(elapsed), `${locale}: ${failure.stderr}`)
    assert.doesNotMatch(failure.stdout, /successfully/u)
  }
})

for (const [mode, quota, memory, pids, status] of [
  ["strict", "true", "true", "true", 0],
  ["strict", "false", "true", "true", 1],
  ["compatible", "false", "true", "true", 0],
  ["compatible", "false", "false", "true", 1],
  ["compatible", "false", "true", "false", 1],
  ["disabled", "false", "true", "true", 1],
]) {
  test(`CPU mode=${mode}, quota=${quota}, memory=${memory}, pids=${pids} admits only the intended capabilities`, () => {
    const result = run(`
docker() {
  case "$3" in
    '{{.MemoryLimit}}') echo "$MEMORY" ;; '{{.PidsLimit}}') echo "$PIDS" ;;
    '{{.CPUCfsQuota}}'|'{{.CPUCfsPeriod}}') echo "$QUOTA" ;; *) exit 9 ;;
  esac
}
host_capabilities`, { LINKSENSE_CPU_QUOTA_MODE: mode, MEMORY: memory, PIDS: pids, QUOTA: quota })
    assert.equal(result.status, status, result.stderr)
    if (mode === "compatible") assert.match(result.stderr, /memory, PID and other isolation/u)
    if (mode === "strict" && quota === "false") assert.match(result.stderr, /LINKSENSE_CPU_QUOTA_MODE=compatible/u)
  })
}

for (const locale of ["zh-CN", "en-US", "es-ES", "pt-BR", "fr-FR", "ja-JP"]) {
  test(`host diagnostics have complete ${locale} translations with consistent interpolation`, () => {
    const keys = [...new Set([...helpers.matchAll(/^    (\w+):zh-CN\)/gmu)].map(match => match[1]))]
    for (const key of keys) {
      const template = helpers.match(new RegExp(`^    ${key}:${locale}\\) host_message='([^']*)'`, "mu"))
      const baseline = helpers.match(new RegExp(`^    ${key}:zh-CN\\) host_message='([^']*)'`, "mu"))
      assert.ok(template, `${locale}:${key}`)
      assert.deepEqual(template[1].match(/%(?:0\d+)?[ds]/gu), baseline[1].match(/%(?:0\d+)?[ds]/gu))
    }
    const result = run("host_text cpu_required", { LINKSENSE_CLI_LANGUAGE: locale })
    assert.equal(result.status, 0)
    assert.match(result.stdout, /LINKSENSE_CPU_QUOTA_MODE=compatible/u)
  })
}

test("CentOS 7 Docker guidance explains the unsupported distribution instead of suggesting unavailable dnf or the latest install script", () => {
  const result = run(`${fn("docker_help")}\nHOST_OS=Linux\nOS_ID=centos\nOS_VERSION_ID=7\ndocker_help`)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /CentOS 7/u)
  assert.match(result.stdout, /https:\/\/docs\.docker\.com\/engine\/install\/centos\//u)
  assert.doesNotMatch(result.stdout, /sudo dnf|sudo yum|https:\/\/get\.docker\.com/u)
})

for (const [mode, succeeds] of [["strict", true], ["strict", false], ["compatible", false]]) {
  test(`the PostgreSQL runtime probe ${succeeds ? "passes" : "blocks startup"} in ${mode} mode and cleans up without touching existing data`, t => {
    const dir = directory(t)
    const executable = path.join(dir, "docker")
    writeFileSync(executable, `#!/bin/sh
echo "$*" >> "$DIR/calls"
case "$1" in
  create) echo postgres-probe ;;
  start) echo 'Operation not permitted private-diagnostic'; exit "$PROBE_EXIT" ;;
  rm) : ;;
  *) exit 9 ;;
esac
`, { mode: 0o755 })
    const result = run(`
${fn("cleanup")}
${fn("probe_postgres_runtime")}
DOCKER_CLI=$DIR/docker
TMP_ROOT=$DIR/tmp
mkdir "$TMP_ROOT"
trap cleanup EXIT
host_bounded() { echo "deadline=$1" >> "$DIR/calls"; shift; "$@"; }
probe_postgres_runtime
touch "$DIR/started"
`, { DIR: dir, PROBE_EXIT: succeeds ? "0" : "1", LINKSENSE_CPU_QUOTA_MODE: mode, IMAGE_POSTGRES: "registry.example/postgres@sha256:fixture" })
    assert.equal(result.status, succeeds ? 0 : 1, result.stderr)
    assert.equal(existsSync(path.join(dir, "started")), succeeds)
    const calls = readFileSync(path.join(dir, "calls"), "utf8")
    assert.match(calls, /--network none --read-only --user postgres --cap-drop ALL/u)
    assert.match(calls, /--security-opt no-new-privileges=true/u)
    assert.match(calls, /--memory 256m --memory-swap 256m --pids-limit 64/u)
    assert.match(calls, /initdb.*\/tmp\/linksense-pg-probe/su)
    assert.match(calls, /deadline=60/u)
    assert.match(calls, /rm (?:-f )?-v postgres-probe/u)
    assert.doesNotMatch(calls, /--privileged|seccomp=unconfined|--volume|^create .* -v /mu)
    assert.doesNotMatch(result.stdout + result.stderr, /private-diagnostic/u)
    if (!succeeds) assert.match(result.stderr, /LS_HOST_postgres_runtime/u)
  })
}

test("HTTP/2 download failure retries with HTTP/1.1 and keeps TLS/redirect checks and a total request timeout", t => {
  const dir = directory(t)
  const result = run(`
curl() {
  echo "$*" >> "$DIR/calls"
  for arg in "$@"; do case "$arg" in *.part) target=$arg ;; esac; done
  if [ ! -f "$DIR/attempted" ]; then touch "$DIR/attempted"; return 92; fi
  echo verified > "$target"
}
sleep() { :; }
host_download https://example.test/file "$DIR/file"
cat "$DIR/file"`, { DIR: dir })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /verified/u)
  const calls = readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n")
  assert.equal(calls.length, 2)
  assert.doesNotMatch(calls[0], /--http1\.1/u)
  assert.match(calls[1], /--http1\.1/u)
  for (const call of calls) {
    assert.match(call, /--max-time 300/u)
    assert.match(call, /--proto-redir =https/u)
    assert.doesNotMatch(call, /--insecure| -k /u)
  }
})

for (const [exit, error, attempts] of [[28, "timeout", 3], [22, "HTTP 503", 3], [22, "HTTP 401", 1], [60, "certificate", 1]]) {
  test(`download error ${exit}/${error} is bounded to ${attempts} attempts and redacts the URL`, t => {
    const dir = directory(t)
    const result = run(`
curl() { echo attempt >> "$DIR/calls"; echo "$ERROR https://user:secret@example.test" >&2; return "$EXIT"; }
sleep() { :; }
host_download https://user:secret@example.test/file "$DIR/file"`, { DIR: dir, ERROR: error, EXIT: String(exit) })
    assert.equal(result.status, 1)
    assert.equal(readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n").length, attempts)
    assert.doesNotMatch(result.stderr, /secret|user:/u)
  })
}

test("worker ownership uses the Runner volume identity and rejects a failed hash", () => {
  const args = ["linksense-worker-control", "linksense-user-data"]
  const expected = createHash("sha256").update(JSON.stringify(["linksense-runner-storage-domain", args[0], "volume", args[1]])).digest("hex").slice(0, 32)
  const script = `${fn("worker_instance_key")}
LINKSENSE_WORKER_CONTROL_NETWORK=${args[0]} LINKSENSE_USER_DATA_VOLUME=${args[1]}
worker_instance_key`
  const normal = run(script)
  assert.equal(normal.status, 0)
  assert.equal(normal.stdout.trim(), expected)
  const failed = run(`sha256sum() { printf '%064d  -\\n' 1; return 1; }
${script}`)
  assert.notEqual(failed.status, 0)
  assert.equal(failed.stdout, "")
})

test("a successful HTTP response cannot mask a failed cache rename inside a conditional", t => {
  const dir = directory(t)
  const result = run(`
curl() { printf data > "$DIR/file.part"; }
mv() { return 23; }
if host_download https://example.test/file "$DIR/file" resume 1 quiet; then exit 99; fi
test ! -e "$DIR/file"`, { DIR: dir })
  assert.equal(result.status, 0, result.stderr)
})

test("failed digest commands cannot supply a plausible release checksum", () => {
  const result = run(`sha256sum() { printf '%064d  %s\\n' 1 "$1"; return 1; }
host_sha256 cached`)
  assert.notEqual(result.status, 0)
  assert.equal(result.stdout, "")
})

for (const status of [33, 36, 416]) test(`verified downloads restart when the server rejects a range with ${status}`, t => {
  const dir = directory(t)
  writeFileSync(path.join(dir, "file.part"), "partial")
  const result = run(`
curl() {
  echo "$*" >> "$DIR/calls"
  case "$*" in
    *'--continue-at -'*)
      if [ "$REJECT" = 416 ]; then echo "curl: (22) The requested URL returned error: 416" >&2; return 22; fi
      return "$REJECT" ;;
  esac
  echo complete > "$DIR/file.part"
}
sleep() { :; }
host_download https://example.test/file "$DIR/file" resume`, { DIR: dir, REJECT: String(status) })
  assert.equal(result.status, 0, result.stderr)
  const calls = readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n")
  assert.equal(calls.length, 2)
  assert.match(calls[0], /--continue-at -/u)
  assert.doesNotMatch(calls[1], /--continue-at/u)
  assert.equal(readFileSync(path.join(dir, "file"), "utf8"), "complete\n")
})

test("a new image without a measured storage reserve cannot silently contribute zero", () => {
  const result = run("host_image_reserve IMAGE_UNKNOWN")
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /LS_HOST_invalid_config.*image_reserve=IMAGE_UNKNOWN/u)
})

for (const [free, inodes, status] of [[1000, "100", 0], [999, "100", 1], [1000, "99", 1], [1000, "-", 0]]) {
  test(`storage preflight space=${free} inodes=${inodes} checks the actual Docker filesystem`, () => {
    const result = run(`
df() { echo 'Filesystem blocks used available capacity mounted'; case "$1" in -Pk) echo "disk 2000 0 $FREE 0% /docker" ;; -Pi) echo "disk 2000 0 $INODES 0% /docker" ;; *) exit 9 ;; esac; }
host_storage /docker 1000 100`, { FREE: String(free), INODES: inodes })
    assert.equal(result.status, status, result.stderr)
  })
}

for (const [name, mode] of [["free blocks", "blocks"], ["free inodes", "inodes"], ["invalid inode count", "invalid"]]) {
  test(`storage preflight rejects an incomplete ${name} measurement even with plausible numbers`, () => {
    const result = run(`
df() {
  echo 'Filesystem blocks used available capacity mounted'
  if [ "$1:$MODE" = -Pi:invalid ]; then echo 'filesystem 2000 0 broken 0% /'; return; fi
  echo 'filesystem 2000 0 2000 0% /'
  case "$1:$MODE" in -Pk:blocks|-Pi:inodes) return 1 ;; esac
}
host_storage /docker 1000 100`, { MODE: mode })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /\[LS_HOST_storage\].*unknown/u)
  })
}

test("disk shortages identify the affected filesystem, missing MiB and inodes, including Docker VM probes", () => {
  for (const [free, inodes, expected] of [[2047, 200, /missing_mib=1/u], [2048, 29, /missing_inodes=71/u]]) {
    const result = run(`
df() { exit 99; }
host_check_storage Docker_VM 2048 100 'blocks
/ x x ${free}
inodes
/ x x ${inodes}'`)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /LS_HOST_storage.*Docker_VM/u)
    assert.match(result.stderr, expected)
  }
})

test("bounded clients finish normally and hanging clients are terminated", () => {
  assert.equal(run("host_bounded 2 /bin/echo completed").stdout, "completed\n")
  const start = Date.now()
  const result = run("host_bounded 1 /bin/sleep 30")
  assert.notEqual(result.status, 0)
  assert.ok(Date.now() - start < 5000)
})

test("Linux and Darwin bounded clients use verified GNU timeout, preserve stdin and isolate manager events", t => {
  const dir = directory(t)
  const backup = Buffer.from([80, 71, 68, 77, 80, 0, 255])
  writeFileSync(path.join(dir, "backup"), backup)
  writeFileSync(path.join(dir, "timeout"), `#!/bin/sh
if (printf 'leaked\\n' >&3) 2>/dev/null; then exit 80; fi
if [ "$1" = --version ]; then
  cat >/dev/null
  echo "$TIMEOUT_VERSION"
  exit 0
fi
[ "$1 $2 $3 $4" = "--foreground -k 2 5" ] || exit 81
shift 4
echo bounded >> "$DIR/calls"
exec "$@"
`, { mode: 0o700 })
  const result = run(`
HOST_OS=Linux
PATH=$DIR:$PATH
export TIMEOUT_VERSION='timeout (GNU coreutils) 9.4'
exec 3>"$DIR/events"
host_bounded 5 /bin/cat < "$DIR/backup" > "$DIR/copy"
attempt=0
while [ "$attempt" -lt 24 ]; do
  status=0
  host_bounded 5 /bin/sh -c 'exit 7' </dev/null || status=$?
  [ "$status" = 7 ] || exit 82
  attempt=$((attempt + 1))
done
HOST_OS=Darwin
host_bounded 5 /bin/echo portable </dev/null
TIMEOUT_VERSION=BusyBox
host_bounded 5 /bin/echo fallback </dev/null
printf 'intact\\n' >&3
`, { DIR: dir })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, "portable\nfallback\n")
  assert.deepEqual(readFileSync(path.join(dir, "copy")), backup)
  assert.equal(readFileSync(path.join(dir, "events"), "utf8"), "intact\n")
  assert.equal(readFileSync(path.join(dir, "calls"), "utf8"), "bounded\n".repeat(26))
})

for (const status of [0, 7]) {
  test(`bounded clients preserve exit ${status} without waiting for their cancelled watchdogs`, t => {
    const dir = directory(t)
    writeFileSync(path.join(dir, "client"), '#!/bin/sh\nexit "$1"\n', { mode: 0o755 })
    const start = Date.now()
    const result = run(`
for attempt in 1 2 3 4 5 6 7 8 9 10; do
  status=0
  host_bounded 5 "$DIR/client" "$STATUS" || status=$?
  printf '%s\\n' "$status"
done
`, { DIR: dir, STATUS: String(status) })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, `${status}\n`.repeat(10))
    assert.ok(Date.now() - start < 3000)
  })
}

test("a failed parallel download prints Compose diagnostics and exits promptly", t => {
  const dir = directory(t)
  const start = performance.now()
  const result = run(`${fn("pull_release_images")}
${fn("pull_release_batch")}
${fn("run_release_downloads")}
${fn("ensure_full_host_map_count")}
${fn("on_exit")}
TMP_ROOT=$DIR
INSTALL_DIR=$DIR
INSTALL_STARTED_EPOCH=
PROGRAM=installer
ACTION=install
EDITION=core
LAST_STAGE='Stage 4/7'
touch "$INSTALL_DIR/compose.common.yml"
DIAGNOSTICS_READY=true
RELEASE_DOWNLOAD_JOBS=
release_image_keys() { printf '%s\\n' IMAGE_BUSYBOX IMAGE_POSTGRES IMAGE_LINKSENSE_API; }
check_release_storage() { :; }
probe_host_runtime() { :; }
log_stage() { LAST_STAGE=$1; }
pull_image() { case "$1" in IMAGE_LINKSENSE_API) exit 7 ;; *) HOST_PULLED_IMAGE=fixture-probe-image ;; esac; }
restore_pre_migration_upgrade() { :; }
compose() { test "$*" = ps && host_bounded 5 /bin/echo 'Compose diagnostics'; }
cleanup() { printf 'Installation lock released\\n' >&2; }
trap on_exit EXIT
trap 'exit 130' HUP INT TERM
pull_release_images`, { DIR: dir })
  assert.equal(result.status, 7, result.stderr)
  assert.match(result.stderr, /FAILED: installer stopped during stage: Stage 4\/7/u)
  assert.match(result.stderr, /Compose diagnostics[\s\S]*Installation lock released/u)
  assert.ok(performance.now() - start < 3000, "waited for the cancelled Compose watchdog")
})

test("bounded Docker clients preserve the PostgreSQL backup stream on standard input", t => {
  const dir = directory(t)
  writeFileSync(path.join(dir, "docker-cli"), `#!/bin/sh
if test "$2" = -i; then
  cat > "$DIR/backup.dump"
  test -s "$DIR/backup.dump" || exit 1
  printf '%s\\n' '${"a".repeat(64)}'
else
  for last do :; done
  test "$last" = '${"a".repeat(64)}'
fi
`, { mode: 0o700 })
  const result = run(`
${["create_upgrade_backup", "archive_upgrade_database"].map(fn).join("\n")}
TMP_ROOT=$DIR INSTALL_DIR=$DIR
DOCKER_CLI=$DIR/docker-cli
POSTGRES_IMAGE=fixture-postgres
LINKSENSE_BACKUP_VOLUME=fixture-backups
UPGRADE_FROM_VERSION=v0.3.6
RELEASE_VERSION=v0.3.7
validate_managed_volume() { :; }
log() { :; }
compose() { printf 'PGDMP\\000fixture\\377'; }
create_upgrade_backup`, { DIR: dir })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readFileSync(path.join(dir, "backup.dump")), Buffer.from([80, 71, 68, 77, 80, 0, ...Buffer.from("fixture"), 255]))
})

test("immutable cached resources are reused, but corrupt entries must be downloaded and checked", t => {
  const dir = directory(t)
  const result = run(`
${fn("sha256_file")}
${fn("verify_file")}
${fn("download_verified")}
fail() { echo "$*" >&2; exit 1; }
host_download() { echo downloaded >> "$DIR/calls"; printf valid > "$2"; }
ACTION=install
INSTALL_DIR=$DIR/install
TMP_ROOT=$DIR/tmp
mkdir "$INSTALL_DIR" "$TMP_ROOT"
touch "$INSTALL_DIR/install.pending"
printf valid > "$DIR/original"
sha=$(sha256_file "$DIR/original")
download_verified https://example.test/file "$DIR/first" "$sha"
download_verified https://example.test/file "$DIR/second" "$sha"
printf corrupt > "$INSTALL_DIR/cache/$sha"
download_verified https://example.test/file "$DIR/third" "$sha"
cmp "$DIR/first" "$DIR/second"
cmp "$DIR/second" "$DIR/third"`, { DIR: dir })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n").length, 2)
})

test("tokenizer downloads fall back to the next source and accept only the manifest checksum", t => {
  const dir = directory(t)
  const result = run(`
${fn("sha256_file")}
${fn("verify_file")}
${fn("download_verified")}
fail() { echo "fail:$*" >&2; exit 1; }
host_text() { :; }
host_fail() { echo "hostfail:$1" >&2; exit 1; }
host_download() {
  echo "$1" >> "$DIR/calls"
  case "$1" in
    *origin*) return 28 ;;
    *corrupt*) printf corrupt > "$2" ;;
    *) printf valid > "$2" ;;
  esac
}
ACTION=install
INSTALL_DIR=$DIR/install
TMP_ROOT=$DIR/tmp
mkdir "$INSTALL_DIR" "$TMP_ROOT"
touch "$INSTALL_DIR/install.pending"
printf valid > "$DIR/original"
sha=$(sha256_file "$DIR/original")
download_verified https://origin.test/file "$DIR/first" "$sha" https://corrupt.test/file https://good.test/file
cmp "$DIR/first" "$DIR/original"`, { DIR: dir })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n"), [
    "https://origin.test/file", "https://corrupt.test/file", "https://good.test/file",
  ])
})

test("a tokenizer mirror serving unverified bytes fails closed", t => {
  const dir = directory(t)
  const result = run(`
${fn("sha256_file")}
${fn("verify_file")}
${fn("download_verified")}
fail() { echo "fail:$*" >&2; exit 1; }
host_text() { :; }
host_fail() { echo "hostfail:$1" >&2; exit 1; }
host_download() { printf corrupt > "$2"; }
ACTION=install
INSTALL_DIR=$DIR/install
TMP_ROOT=$DIR/tmp
mkdir "$INSTALL_DIR" "$TMP_ROOT"
touch "$INSTALL_DIR/install.pending"
printf valid > "$DIR/original"
sha=$(sha256_file "$DIR/original")
download_verified https://origin.test/file "$DIR/first" "$sha" https://corrupt.test/file`, { DIR: dir })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Checksum mismatch/u)
  assert.equal(existsSync(path.join(dir, "first")), false)
})

test("tokenizer downloads fail closed after every source is unreachable", t => {
  const dir = directory(t)
  const sha = createHash("sha256").update("valid").digest("hex")
  const result = run(`
${fn("sha256_file")}
${fn("verify_file")}
${fn("download_verified")}
fail() { echo "fail:$*" >&2; exit 1; }
host_text() { echo "help:$1" >&2; }
host_fail() { echo "hostfail:$1" >&2; exit 1; }
host_download() { return 28; }
ACTION=install
INSTALL_DIR=$DIR/install
TMP_ROOT=$DIR/tmp
mkdir "$INSTALL_DIR" "$TMP_ROOT"
touch "$INSTALL_DIR/install.pending"
download_verified https://origin.test/file "$DIR/first" "$SHA" https://mirror.test/file`, { DIR: dir, SHA: sha })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /help:tokenizer_help/u)
  assert.match(result.stderr, /hostfail:download/u)
  assert.equal(existsSync(path.join(dir, "first")), false)
})

test("only a fresh installation without an explicit port or origin selects another port", t => {
  const dir = directory(t)
  for (const [action, requested, existing, status, port] of [["install", "", false, 0, 18082], ["install", "18081", false, 1, 18081], ["repair", "", true, 1, 18081]]) {
    const result = run(`
${fn("select_available_port")}
fail() { exit 1; }
check_port() { [ "$HTTP_PORT" != 18081 ] || fail occupied; }
ACTION=$ACTION_VALUE
REQUESTED_HTTP_PORT=$REQUESTED
HTTP_PORT=18081
INSTALL_DIR=$DIR/instance
[ "$EXISTING" != true ] || mkdir -p "$INSTALL_DIR"
select_available_port
echo "$HTTP_PORT"`, { DIR: dir, ACTION_VALUE: action, REQUESTED: requested, EXISTING: String(existing) })
    assert.equal(result.status, status, result.stderr)
    if (status === 0) assert.ok(result.stdout.endsWith(`${port}\n`))
  }
})

test("installer directory validation rejects a trailing symlink and multiline input", t => {
  const dir = directory(t)
  for (const target of ["$DIR/alias/", "$DIR/valid\nother"]) {
    const result = run(`
${fn("fail")}
${fn("validate_install_dir")}
mkdir -p "$DIR/store"
[ -L "$DIR/alias" ] || ln -s "$DIR/store" "$DIR/alias"
INSTALL_DIR="${target}"
validate_install_dir`, { DIR: dir })
    assert.equal(result.status, 1, result.stderr)
  }
})

test("the active Docker context wins over DOCKER_HOST and cannot redirect an operation after preflight", () => {
  const result = run(`
docker() { test "$1 $2" = 'context inspect'; echo 'unix:///run/selected.sock'; }
DOCKER_CONTEXT=selected DOCKER_HOST=unix:///run/ignored.sock
host_pin_docker_endpoint
test -z "\${DOCKER_CONTEXT:-}"
test "$DOCKER_HOST" = unix:///run/selected.sock`)
  assert.equal(result.status, 0, result.stderr)
})

test("deployment locks reject a live owner and are released after the operation", t => {
  const dir = directory(t)
  const result = run(`
INSTALL_DIR=$DIR/instance
host_lock_installation
if (host_lock_installation); then exit 9; fi
test -d "$HOST_LOCK_DIR"
host_unlock_installation
test ! -d "$HOST_LOCK_DIR"`, { DIR: dir })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /LS_HOST_locked/u)
})

test("trailing directory separators share one external instance lock without creating a fresh install directory", t => {
  const dir = directory(t)
  const result = run(`
INSTALL_DIR=$DIR/instance///
host_lock_installation
test ! -d "$DIR/instance"
if (INSTALL_DIR=$DIR/instance; host_lock_installation); then exit 9; fi
host_unlock_installation
test ! -d "$DIR/instance.install-lock"`, { DIR: dir })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /LS_HOST_locked/u)
})

test("installer reads mutable instance settings and tools only after acquiring its lock", t => {
  const dir = directory(t)
  const main = installer.slice(installer.indexOf('log_stage "Stage 1: run the read-only host preflight."'))
  const result = run(`
INSTALL_DIR=$DIR/instance
ACTION=repair
log_stage() { :; }
validate_install_dir() { :; }
resolve_http_port() { [ "\${HOST_LOCK_HELD:-false}" = true ]; }
resolve_cpu_mode() { [ "\${HOST_LOCK_HELD:-false}" = true ]; }
preflight() { [ "\${HOST_LOCK_HELD:-false}" = true ]; }
repair_action() { :; }
trap 'host_unlock_installation; [ -z "\${TMP_ROOT:-}" ] || rm -r "$TMP_ROOT"' EXIT
${main}`, { DIR: dir })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(existsSync(path.join(dir, "instance.install-lock")), false)
})

test("only a trusted stale lock can be recovered; foreign entries and symlinks remain untouched", t => {
  const dir = directory(t)
  for (const type of ["stale", "foreign", "symlink"]) {
    const result = run(`
INSTALL_DIR=$DIR/$TYPE
lock=$INSTALL_DIR.install-lock
mkdir -m 700 "$lock"
printf '99999999\nold process\n' > "$lock/owner"
case "$TYPE" in foreign) touch "$lock/foreign" ;; symlink) rm "$lock/owner"; ln -s "$DIR/target" "$lock/owner" ;; esac
host_lock_installation
host_unlock_installation`, { DIR: dir, TYPE: type })
    assert.equal(result.status, type === "stale" ? 0 : 1, result.stderr)
    if (type !== "stale") assert.ok(existsSync(`${dir}/${type}.install-lock`))
  }
})

for (const change of ["directory", "owner"]) {
  test(`a stale lock contender cannot reclaim a replaced ${change} with a live owner`, t => {
    const dir = directory(t)
    const result = run(`
INSTALL_DIR=$DIR/instance
lock=$INSTALL_DIR.install-lock
mkdir -m 700 "$lock"
printf '99999999\\nold process\\n' > "$lock/owner"
ln() {
  printf '%s\\n%s\\n' "$PPID" "$(TZ=UTC LC_ALL=C ps -p "$PPID" -o lstart=)" > "$DIR/winner"
  if [ "$CHANGE" = directory ]; then
    # Another contender completed recovery after our stale check, just before our claim.
    rm "$lock/owner" && rmdir "$lock" && mkdir -m 700 "$lock" || exit 91
    cp "$DIR/winner" "$lock/owner"
    command ln "$@"
  else
    # The owner file was replaced immediately after our claim.
    command ln "$@" || exit 92
    rm "$lock/owner" && cp "$DIR/winner" "$lock/owner"
  fi
}
host_lock_installation`, { DIR: dir, CHANGE: change })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /LS_HOST_locked/u)
    const lock = path.join(dir, "instance.install-lock")
    assert.equal(readFileSync(path.join(lock, "owner"), "utf8"), readFileSync(path.join(dir, "winner"), "utf8"))
    assert.equal(existsSync(path.join(lock, "recovering")), false)
  })
}

test("lock initialization failures leave no ownerless directory", t => {
  const dir = directory(t)
  for (const failure of ["ps", "write"]) {
    const result = run(`
INSTALL_DIR=$DIR/$FAILURE
ps() { [ "$FAILURE" != ps ] || return 1; command ps "$@"; }
printf() { [ "$FAILURE" != write ] || [ "\${2:-}" != "$$" ] || return 1; command printf "$@"; }
host_lock_installation`, { DIR: dir, FAILURE: failure })
    assert.equal(result.status, 1, result.stderr)
    assert.equal(existsSync(path.join(dir, `${failure}.install-lock`)), false, failure)
  }
})

test("private tools survive installer cleanup and tampered or linked tools are rejected", t => {
  const dir = directory(t)
  const result = run(`
INSTALL_DIR=$DIR/install
TMP_ROOT=$DIR/tmp
mkdir -p "$TMP_ROOT/tools" "$INSTALL_DIR"
printf '#!/bin/sh\necho private-tool\n' > "$TMP_ROOT/tools/docker-cli"
host_save_tools
rm -r "$TMP_ROOT"
host_use_saved_tools
docker version
printf corrupt >> "$DOCKER_CLI"
if (host_use_saved_tools); then exit 9; fi
rm "$DOCKER_CLI"
ln -s /bin/sh "$DOCKER_CLI"
if (host_use_saved_tools); then exit 9; fi`, { DIR: dir })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, "private-tool\n")
  assert.match(result.stderr, /docker\/checksum/u)
  assert.match(result.stderr, /docker\/type/u)
})

for (const [memory, kind, status] of [[16, "existing", 0], [14, "existing", 0], [9, "existing", 1], [24, "fresh", 1]]) {
  test(`Full ${kind} budget with absent legacy limits and ${memory} GiB ${status === 0 ? "passes" : "fails"} without imposing the new-install floor`, () => {
    const result = run(`
${fn("validate_resource_budget")}
${fn("host_available_memory_mib")}
EDITION=full
HOST_OS=Darwin
docker() { echo "$MEMORY_BYTES"; }
validate_resource_budget "$KIND"`, { MEMORY_BYTES: String(memory * 1024 ** 3), KIND: kind })
    assert.equal(result.status, status, result.stderr)
  })
}

test("memory detection rejects failing Docker queries and ambiguous or invalid byte counts", () => {
  for (const [bytes, exit] of [["10737418240", 1], ["1024\\n2048", 0], ["-1", 0], ["001024", 0], ["0", 0], ["9223372036854775808", 0]]) {
    const result = run(`${fn("host_available_memory_mib")}
HOST_OS=Darwin
docker() { printf '%b\\n' "$BYTES"; return "$EXIT"; }
host_available_memory_mib`, { BYTES: bytes, EXIT: String(exit) })
    assert.equal(result.status, 1, bytes)
    assert.match(result.stderr, /\[LS_HOST_memory\].*Docker_memory_unknown/u)
  }
})

test("Linux and Docker VM memory samples require one valid MemAvailable value and ignore swap", () => {
  for (const [sample, expected] of [
    ["MemTotal: 8800000 kB\nMemAvailable:   7424001 kB\nSwapFree: 1234567 kB", "7250"],
    ["MemAvailable: 0 kB", "0"], ["MemFree: 4194304 kB", null],
    ["MemAvailable: 1024 MB", null], ["MemAvailable: unknown kB", null],
    ["MemAvailable: 1024 kB\nMemAvailable: 2048 kB", null],
  ]) {
    const result = run(`printf '%s\\n' "$SAMPLE" | host_mem_available_mib`, { SAMPLE: sample })
    assert.equal(result.status, expected === null ? 1 : 0, sample)
    if (expected !== null) assert.equal(result.stdout.trim(), expected)
  }
})

test("Docker Desktop uses available memory inside the pinned image's VM, capped at Engine memory", () => {
  for (const [kib, exit, expected] of [[6291456, 0, "6144"], [18874368, 0, "12288"], [6291456, 1, null], ["bad", 0, null]]) {
    const result = run(`${fn("host_available_memory_mib")}
HOST_OS=Darwin ACTION=install
pull_image() { test "$*" = "IMAGE_BUSYBOX probe" || exit 98; HOST_PULLED_IMAGE=verified; }
docker() {
  case "$1" in
    info) echo 12884901888 ;;
    run)
      case "$*" in *"--pull=never"*"--network none"*"--read-only"*"--cap-drop ALL"*"verified"*"MemAvailable"*/proc/meminfo*) ;; *) return 99 ;; esac
      echo "MemAvailable: $KIB kB"; return "$EXIT" ;;
    *) return 99 ;;
  esac
}
host_available_memory_mib`, { KIB: String(kib), EXIT: String(exit) })
    assert.equal(result.status, expected === null ? 1 : 0, result.stderr)
    if (expected === null) assert.match(result.stderr, /LS_HOST_memory.*Docker_VM/u)
    else assert.equal(result.stdout.trim(), expected)
  }
})

test("resource budgets include configured services and reject oversized Node heaps", () => {
  const result = run(`${fn("host_available_memory_mib")}\n${fn("validate_resource_budget")}
EDITION=full
HOST_OS=Darwin
docker() { echo 25769803776; }
LINKSENSE_API_MEMORY_MB=2048
LINKSENSE_API_NODE_OPTIONS=--max-old-space-size=1536
LINKSENSE_RUNNER_MEMORY_MB=512
LINKSENSE_RUNNER_NODE_OPTIONS=--max-old-space-size=256
LINKSENSE_POSTGRES_MEMORY_MB=768
LINKSENSE_REDIS_MEMORY_MB=512
LINKSENSE_MINIO_MEMORY_MB=512
LINKSENSE_ELASTICSEARCH_MEMORY_MB=2048
validate_resource_budget fresh
LINKSENSE_API_NODE_OPTIONS=--max-old-space-size=2048
validate_resource_budget fresh`)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /API heap_mib=2048 limit_mib=2048/u)
})

for (const memory of [10, 12, 14]) {
  test(`legacy Full repair and upgrade retain the published admission floor at ${memory} GiB`, () => {
    const result = run(`${fn("validate_resource_budget")}
EDITION=full
docker() { echo "$MEMORY_BYTES"; }
validate_resource_budget existing`, { MEMORY_BYTES: String(memory * 1024 ** 3) })
    assert.equal(result.status, 0, result.stderr)
  })
}

for (const [workerMemory, warning] of [[12288, true], [4096, false]]) {
test(`resuming Full preserves its Worker limit and reports aggregate overcommit without blocking, worker=${workerMemory}`, t => {
  const dir = directory(t)
  writeFileSync(path.join(dir, "install.pending"), "", { mode: 0o600 })
  const result = run(`${fn("install_action")}
${fn("read_install_checkpoint")}
${fn("validate_resource_budget")}
verify_private_file() { :; }
load_strict_env() { :; }
require_loaded_keys() { :; }
load_runtime_env() { LINKSENSE_VERSION=$RELEASE_VERSION; LINKSENSE_EDITION=$EDITION; }
log_stage() { :; }
docker() { echo 25769803776; }
host_available_memory_mib() { echo 16384; }
fetch_release_resources() { touch "$DIR/resources-started"; exit 0; }
install_action`, {
    DIR: dir, INSTALL_DIR: dir, EDITION: "full", LINKSENSE_PLATFORM: "linux-amd64",
    STATE_FORMAT: "2", STATE_EDITION: "full", STATE_PLATFORM: "linux-amd64",
    RELEASE_VERSION: "v0.3.9", STATE_RELEASE_VERSION: "v0.3.9", MANIFEST_SHA256: "a".repeat(64), STATE_MANIFEST_SHA256: "a".repeat(64),
    STATE_STARTED_AT: "2026-10-15T00:00:00Z", RESOURCE_HOST_ADAPTATION_FORMAT: "1",
    LINKSENSE_API_MEMORY_MB: "2048", LINKSENSE_RUNNER_MEMORY_MB: "512", LINKSENSE_POSTGRES_MEMORY_MB: "768",
    LINKSENSE_REDIS_MEMORY_MB: "512", LINKSENSE_MINIO_MEMORY_MB: "512", LINKSENSE_ELASTICSEARCH_MEMORY_MB: "2048",
    LINKSENSE_WORKER_MEMORY_MB: String(workerMemory),
  })
  assert.equal(result.status, 0, result.stderr)
  if (warning) assert.match(result.stderr, /LS_HOST_memory_budget_warning/u)
  else assert.doesNotMatch(result.stderr, /LS_HOST_memory_budget_warning/u)
  assert.equal(existsSync(path.join(dir, "resources-started")), true)
})
}

for (const kind of ["fresh", "existing"]) {
  for (const [memoryBytes, available, accepted] of [[10 * 1024 ** 3 - 1, 9000, false], [10 * 1024 ** 3, 8192, true], [16 * 1024 ** 3, 12288, true]]) {
    test(`Full ${kind} keeps the 10 GiB Engine floor and warns about overcommit at ${memoryBytes} bytes`, () => {
      const result = run(`${fn("validate_resource_budget")}
EDITION=full
docker() { echo "$MEMORY_BYTES"; }
host_available_memory_mib() { echo "$AVAILABLE"; }
LINKSENSE_API_MEMORY_MB=2048
LINKSENSE_API_NODE_OPTIONS=--max-old-space-size=1536
LINKSENSE_RUNNER_MEMORY_MB=512
LINKSENSE_RUNNER_NODE_OPTIONS=--max-old-space-size=256
LINKSENSE_POSTGRES_MEMORY_MB=768
LINKSENSE_REDIS_MEMORY_MB=512
LINKSENSE_MINIO_MEMORY_MB=512
LINKSENSE_ELASTICSEARCH_MEMORY_MB=2048
LINKSENSE_WORKER_MEMORY_MB=4096
validate_resource_budget "$KIND"
printf '%s/%s/%s\\n' "$LINKSENSE_API_MEMORY_MB" "$LINKSENSE_ELASTICSEARCH_MEMORY_MB" "$LINKSENSE_WORKER_MEMORY_MB"`, { MEMORY_BYTES: String(memoryBytes), AVAILABLE: String(available), KIND: kind })
      assert.equal(result.status, accepted ? 0 : 1, result.stderr)
      if (accepted) {
        assert.match(result.stderr, /LS_HOST_memory_budget_warning/u)
        assert.equal(result.stdout, "2048/2048/4096\n")
      } else {
        assert.match(result.stderr, /required_mib=10240/u)
        assert.doesNotMatch(result.stderr, /LS_HOST_memory_budget_warning/u)
      }
    })
  }
}

for (const [kind, available, accepted] of [["fresh", 6144, true], ["fresh", 6143, false], ["existing", 0, true]]) {
  test(`Full ${kind} checks remaining RAM only before initial startup (${available} MiB)`, () => {
    const result = run(`${fn("validate_resource_budget")}
EDITION=full
docker() { echo 10737418240; }
host_available_memory_mib() { test "$KIND" = fresh || exit 98; echo "$AVAILABLE"; }
LINKSENSE_API_MEMORY_MB=2048
LINKSENSE_RUNNER_MEMORY_MB=512
LINKSENSE_POSTGRES_MEMORY_MB=768
LINKSENSE_REDIS_MEMORY_MB=512
LINKSENSE_MINIO_MEMORY_MB=512
LINKSENSE_ELASTICSEARCH_MEMORY_MB=2048
validate_resource_budget "$KIND"`, { AVAILABLE: String(available), KIND: kind })
    assert.equal(result.status, accepted ? 0 : 1, result.stderr)
    if (!accepted) assert.match(result.stderr, /available_mib=6143 required_mib=6144 missing_mib=1/u)
    else assert.match(result.stderr, /LS_HOST_memory_budget_warning/u)
  })
}

for (const [available, worker, expected] of [
  [7168, 4096, /LS_HOST_memory_budget_warning.*7168.*8192/u],
  [4096, 4096, /LS_HOST_memory_budget_warning.*4096.*8192/u],
  [4095, 4096, /available_mib=4095 required_mib=4096 missing_mib=1/u],
  [8192, 5120, /engine_mib=8192 required_mib=9216 missing_mib=1024/u],
]) {
  test(`Core checks services against free RAM and one on-demand Worker against Engine capacity (${available}, ${worker})`, () => {
    const result = run(`${fn("validate_resource_budget")}
EDITION=core
docker() { echo 8589934592; }
host_available_memory_mib() { echo "$AVAILABLE"; }
LINKSENSE_API_MEMORY_MB=1536
LINKSENSE_RUNNER_MEMORY_MB=512
LINKSENSE_POSTGRES_MEMORY_MB=512
LINKSENSE_REDIS_MEMORY_MB=256
LINKSENSE_MINIO_MEMORY_MB=512
validate_resource_budget fresh`, { AVAILABLE: String(available), LINKSENSE_WORKER_MEMORY_MB: String(worker) })
    assert.equal(result.status, available >= 4096 && worker === 4096 ? 0 : 1, result.stderr)
    assert.match(result.stderr, expected)
  })
}

for (const locale of ["zh-CN", "en-US", "es-ES", "pt-BR", "fr-FR", "ja-JP"]) {
  test(`preflight shows memory and cache-aware storage estimates in ${locale}`, () => {
    const result = run("host_text memory_plan 12288 7000 6144\nhost_text storage_plan 2 13 12544 145000", { LINKSENSE_CLI_LANGUAGE: locale })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /12288 MiB.*7000 MiB.*6144 MiB/u)
    assert.match(result.stdout, /2\/13.*12544 MiB.*145000/u)
    assert.doesNotMatch(result.stdout, /%s/u)
  })
  test(`Full overcommit warning in ${locale} includes both budgets and keeps the operation successful`, () => {
    const result = run('host_text memory_budget_warning 10240 21504', { LINKSENSE_CLI_LANGUAGE: locale })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /10240/u)
    assert.match(result.stdout, /21504/u)
    assert.ok(result.stdout.length > 50)
    assert.doesNotMatch(result.stdout, /%s/u)
  })
}

for (const [limit, status] of [[0, 0], [1024, 1], [2048, 0]]) {
  test(`Elasticsearch limit=${limit} MiB preserves unlimited legacy installs or leaves room for its fixed JVM heap`, () => {
    const result = run(`${fn("validate_resource_budget")}
EDITION=full
LINKSENSE_ELASTICSEARCH_MEMORY_MB=$LIMIT
docker() { echo 25769803776; }
validate_resource_budget`, { LIMIT: String(limit) })
    assert.equal(result.status, status, result.stderr)
  })
}

test("configuration regeneration preserves custom credentials, concurrency, limits and volumes and updates release-owned fields", t => {
  const dir = directory(t)
  const writer = fn("write_runtime_env")
  const fixture = Object.fromEntries([...writer.matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
  const previous = "LINKSENSE_VERSION=v0.3.6\nLINKSENSE_API_IMAGE=old-image\nLINKSENSE_INSTALLED_AI_HARNESS=pi\nLINKSENSE_MAX_CONCURRENT_CONVERSATIONS=7\nLINKSENSE_WORKER_MEMORY_MB=6144\nLINKSENSE_API_MEMORY_MB=3072\nLINKSENSE_API_NODE_OPTIONS=--max-old-space-size=2048\nPOSTGRES_USER=custom-user\nDATABASE_URL=custom-url\nLINKSENSE_CREDENTIAL_KEY_ID=custom-key\nLINKSENSE_USER_DATA_VOLUME=custom-volume\nLINKSENSE_KB_EMBEDDING_CONCURRENCY=3\nLINKSENSE_CPU_QUOTA_MODE=strict\n"
  writeFileSync(path.join(dir, ".env"), previous)
  const result = run(`${writer}\nwrite_runtime_env`, { ...fixture, RESOURCE_HOST_ADAPTATION_FORMAT: "1", INSTALL_DIR: dir, EDITION: "full", RELEASE_VERSION: "v0.3.7", IMAGE_LINKSENSE_API: "new-image", LINKSENSE_CPU_QUOTA_MODE: "compatible" })
  assert.equal(result.status, 0, result.stderr)
  const current = Object.fromEntries(readFileSync(path.join(dir, ".env"), "utf8").trim().split("\n").map(line => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]))
  for (const line of previous.trim().split("\n")) {
    const key = line.slice(0, line.indexOf("="))
    if ([
      "LINKSENSE_VERSION",
      "LINKSENSE_API_IMAGE",
      "LINKSENSE_CPU_QUOTA_MODE",
      "LINKSENSE_INSTALLED_AI_HARNESS",
    ].includes(key)) continue
    assert.equal(current[key], line.slice(key.length + 1), key)
  }
  assert.equal(current.LINKSENSE_INSTALLED_AI_HARNESS, undefined)
  assert.equal(current.LINKSENSE_VERSION, "v0.3.7")
  assert.equal(current.LINKSENSE_API_IMAGE, "new-image")
  assert.equal(current.LINKSENSE_CPU_QUOTA_MODE, "compatible")
  assert.equal(current.LINKSENSE_DOCLING_WORKER_CPUS, "0")
})

for (const cores of [1, 2, 3, 8]) {
  test(`Full compatible-to-strict upgrades cap Docling defaults to ${cores} available CPUs`, t => {
    const dir = directory(t)
    const writer = fn("write_runtime_env")
    const fixture = Object.fromEntries([...writer.matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
    const result = run(`${writer}
${fn("load_runtime_env")}
${fn("check_full_bindings")}
verify_private_file() { :; }
require_loaded_keys() { :; }
validate_http_origin() { :; }
load_strict_env() { COMPOSE_PROJECT_NAME=linksense; LINKSENSE_CPU_QUOTA_MODE=compatible; }
docker() { echo "$CORES"; }
for key in POSTGRES_PASSWORD REDIS_PASSWORD LINKSENSE_JWT_SECRET LINKSENSE_LOGIN_RATE_LIMIT_HMAC_SECRET LINKSENSE_PASSWORD_RESET_RATE_LIMIT_HMAC_SECRET LINKSENSE_CREDENTIAL_MASTER_KEY LINKSENSE_RUNNER_SHARED_SECRET LINKSENSE_INITIALIZATION_TOKEN MINIO_ROOT_PASSWORD MINIO_SECRET_KEY ELASTICSEARCH_ROOT_PASSWORD ELASTICSEARCH_PASSWORD DOCLING_SERVE_API_KEY; do
  eval "$key=synthetic"
done
load_runtime_env
write_runtime_env`, {
      ...fixture, CORES: String(cores), RESOURCE_HOST_ADAPTATION_FORMAT: "1", INSTALL_DIR: dir,
      EDITION: "full", HOST_CPU_QUOTA_MODE: "strict", HOST_OS: "Linux", docker_platform: "linux-amd64",
      LINKSENSE_PLATFORM: "linux-amd64", docker_endpoint: "unix:///var/run/docker.sock",
      LINKSENSE_DOCKER_SOCKET_SOURCE: "/var/run/docker.sock", LINKSENSE_DOCKER_SOCKET_PATH: "/var/run/docker.sock",
      LINKSENSE_PUBLIC_BASE_URL: "http://localhost", LINKSENSE_PUBLIC_SCHEME: "http",
    })
    assert.equal(result.status, 0, result.stderr)
    const environment = readFileSync(path.join(dir, ".env"), "utf8")
    assert.match(environment, /^LINKSENSE_DOCLING_API_CPUS=1$/mu)
    assert.match(environment, new RegExp(`^LINKSENSE_DOCLING_WORKER_CPUS=${Math.min(cores, 4)}$`, "mu"))
  })
}

for (const edition of ["core", "full"]) {
  test(`repairing an immutable v0.3.16 ${edition} bundle with host adaptation leaves World fields out of .env`, t => {
    const dir = directory(t)
    const writer = fn("write_runtime_env")
    const fixture = Object.fromEntries([...writer.matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
    mkdirSync(path.join(dir, "resources"))
    writeFileSync(path.join(dir, "resources/compose.common.yml"), "services:\n  runner:\n    image: old-runner\n")
    writeFileSync(path.join(dir, ".env"), "LINKSENSE_VERSION=v0.3.16\nPOSTGRES_PASSWORD=demo-db-credential\n")
    const result = run(`
${["ensure_harness_world_env", "write_and_activate_runtime_env", "load_strict_env", "write_runtime_env"].map(fn).join("\n")}
fail() { echo "$1" >&2; exit 1; }
random_hex() { echo generated >> "$INSTALL_DIR/secret-generation"; }
random_base64_32() { echo generated >> "$INSTALL_DIR/secret-generation"; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; }
write_and_activate_runtime_env`, {
      ...fixture, TMP_ROOT: dir, INSTALL_DIR: dir, EDITION: edition, RELEASE_VERSION: "v0.3.16",
      RESOURCE_HOST_ADAPTATION_FORMAT: "1", LINKSENSE_CPU_QUOTA_MODE: "strict", WORKFLOW_POSTGRES_MANAGED: "true", WORKFLOW_POSTGRES_PASSWORD: "", WORKFLOW_POSTGRES_URL: "", WORKFLOW_POSTGRES_ENCRYPTION_KEYS: "",
    })
    assert.equal(result.status, 0, result.stderr)
    const runtime = readFileSync(path.join(dir, ".env"), "utf8")
    assert.doesNotMatch(runtime, /^(WORKFLOW_POSTGRES_|LINKSENSE_HARNESS_WORLD_)/mu)
    assert.match(runtime, /^POSTGRES_PASSWORD=demo-db-credential$/mu)
    assert.match(runtime, /^LINKSENSE_CPU_QUOTA_MODE=strict$/mu)
    assert.equal(existsSync(path.join(dir, "secret-generation")), false)
  })

  test(`repairing a legacy ${edition} release keeps its runtime readable by the published repair engine`, t => {
    const dir = directory(t)
    const writer = fn("write_runtime_env")
    const fixture = Object.fromEntries([...writer.matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
    const previous = "LINKSENSE_VERSION=v0.3.6\nPOSTGRES_PASSWORD=kept-credential\nLINKSENSE_MAX_CONCURRENT_CONVERSATIONS=7\nLINKSENSE_USER_DATA_VOLUME=custom-volume\n"
    writeFileSync(path.join(dir, ".env"), previous)
    const legacy = readFileSync(new URL("../fixtures/pre-host-adaptation-env-parser.sh", import.meta.url), "utf8")
    const result = run(`${writer}
${legacy}
fail() { echo "$*" >&2; exit 1; }
write_runtime_env
load_strict_env "$INSTALL_DIR/.env" runtime
write_runtime_env
load_strict_env "$INSTALL_DIR/.env" runtime
echo "$POSTGRES_PASSWORD/$LINKSENSE_MAX_CONCURRENT_CONVERSATIONS/$LINKSENSE_USER_DATA_VOLUME"`, {
      ...fixture, INSTALL_DIR: dir, EDITION: edition, RELEASE_VERSION: "v0.3.6",
      RESOURCE_HOST_ADAPTATION_FORMAT: "0", LINKSENSE_CPU_QUOTA_MODE: "strict",
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, "kept-credential/7/custom-volume\n")
    assert.doesNotMatch(
      readFileSync(path.join(dir, ".env"), "utf8"),
      /^LINKSENSE_(?:INSTALLED_)?AI_HARNESS=/mu,
    )
  })
}

test("repair enables the managed World once and retains its URL and key ring on a second repair", t => {
  const dir = directory(t)
  const writer = fn("write_runtime_env")
  const fixture = Object.fromEntries([...writer.matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
  mkdirSync(path.join(dir, "resources"))
  writeFileSync(path.join(dir, "resources/compose.common.yml"), "services:\n  world-db-init:\n  world-init:\n")
  writeFileSync(path.join(dir, ".env"), "WORKFLOW_POSTGRES_MANAGED=true\nWORKFLOW_POSTGRES_URL=\nWORKFLOW_POSTGRES_ENCRYPTION_KEYS=\n", { mode: 0o600 })
  const result = run(`
${["ensure_harness_world_env", "write_and_activate_runtime_env", "load_strict_env", "write_runtime_env"].map(fn).join("\n")}
fail() { echo "$1" >&2; exit 1; }
random_hex() { printf '%064d\\n' 1; }
random_base64_32() { echo once >> "$INSTALL_DIR/key-generation"; printf '%s\\n' "$FIXTURE_KEY"; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; }
load_runtime_env
write_and_activate_runtime_env
cp "$INSTALL_DIR/.env" "$INSTALL_DIR/first"
write_and_activate_runtime_env
cmp "$INSTALL_DIR/first" "$INSTALL_DIR/.env"
compose() {
  case "$*" in
    "--profile world config --services") printf '%s\\n' world-db-init world-init ;;
    "--profile world run --rm world-db-init") echo database ;;
    "--profile world run --rm world-init") echo schema ;;
    *) exit 91 ;;
  esac
}
prepare_harness_world`, {
    ...fixture, TMP_ROOT: dir, INSTALL_DIR: dir, EDITION: "core", RELEASE_VERSION: "v0.3.17",
    RESOURCE_HOST_ADAPTATION_FORMAT: "1", FIXTURE_KEY: Buffer.alloc(32, 7).toString("base64"),
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, "database\nschema\n")
  assert.equal(readFileSync(path.join(dir, "key-generation"), "utf8"), "once\n")
  const runtime = readFileSync(path.join(dir, ".env"), "utf8")
  assert.match(runtime, /^WORKFLOW_POSTGRES_URL=postgresql:\/\/linksense_world:[a-f0-9]{64}@postgres:5432\/linksense_world$/mu)
  assert.match(runtime, /^WORKFLOW_POSTGRES_ENCRYPTION_KEYS=\[\{"id":"world-v1",/mu)
})

test("upgrade from a pre-World .env writes default managed World settings into .env", t => {
  const dir = directory(t)
  const writer = fn("write_runtime_env")
  const fixture = Object.fromEntries([...writer.matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
  mkdirSync(path.join(dir, "resources"))
  writeFileSync(path.join(dir, "resources/compose.common.yml"), "services:\n  world-db-init:\n  world-init:\n")
  writeFileSync(path.join(dir, ".env"), "LINKSENSE_VERSION=v0.3.16\nPOSTGRES_PASSWORD=existing-db-password\n", { mode: 0o600 })
  const result = run(`
${["ensure_harness_world_env", "write_and_activate_runtime_env", "load_strict_env", "write_runtime_env"].map(fn).join("\n")}
fail() { echo "$1" >&2; exit 1; }
random_hex() { printf '%064d\\n' 2; }
random_base64_32() { printf '%s\\n' "$FIXTURE_KEY"; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; }
load_runtime_env
write_and_activate_runtime_env
grep -Eq '^(WORKFLOW_POSTGRES_MANAGED=true|WORKFLOW_POSTGRES_(URL|ENCRYPTION_KEYS)=.+)$' "$INSTALL_DIR/.env"
`, {
    ...fixture, TMP_ROOT: dir, INSTALL_DIR: dir, EDITION: "core", RELEASE_VERSION: "v0.3.17",
    RESOURCE_HOST_ADAPTATION_FORMAT: "1", FIXTURE_KEY: Buffer.alloc(32, 5).toString("base64"),
    WORKFLOW_POSTGRES_MANAGED: "", WORKFLOW_POSTGRES_PASSWORD: "", WORKFLOW_POSTGRES_URL: "", WORKFLOW_POSTGRES_ENCRYPTION_KEYS: "", LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID: "",
  })
  assert.equal(result.status, 0, result.stderr)
  const runtime = readFileSync(path.join(dir, ".env"), "utf8")
  assert.match(runtime, /^WORKFLOW_POSTGRES_MANAGED=true$/mu)
  assert.match(runtime, /^WORKFLOW_POSTGRES_PASSWORD=[a-f0-9]{64}$/mu)
  assert.match(runtime, /^WORKFLOW_POSTGRES_URL=postgresql:\/\/linksense_world:[a-f0-9]{64}@postgres:5432\/linksense_world$/mu)
  assert.match(runtime, /^WORKFLOW_POSTGRES_ENCRYPTION_KEYS=\[\{"id":"world-v1",/mu)
  assert.match(runtime, /^LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID=linksense-harness-v1$/mu)
  assert.match(runtime, /^POSTGRES_PASSWORD=existing-db-password$/mu)
  assert.match(runtime, /^LINKSENSE_VERSION=v0.3.17$/mu)

  // A subsequent repair in a clean shell must reuse the persisted credentials.
  const second = run(`
${["ensure_harness_world_env", "write_and_activate_runtime_env", "load_strict_env", "write_runtime_env"].map(fn).join("\n")}
fail() { echo "$1" >&2; exit 1; }
random_hex() { exit 91; }
random_base64_32() { exit 92; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; }
load_runtime_env
write_and_activate_runtime_env
`, {
    ...fixture, TMP_ROOT: dir, INSTALL_DIR: dir, EDITION: "core", RELEASE_VERSION: "v0.3.17",
    RESOURCE_HOST_ADAPTATION_FORMAT: "1", FIXTURE_KEY: Buffer.alloc(32, 9).toString("base64"),
    WORKFLOW_POSTGRES_MANAGED: "", WORKFLOW_POSTGRES_PASSWORD: "", WORKFLOW_POSTGRES_URL: "", WORKFLOW_POSTGRES_ENCRYPTION_KEYS: "", LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID: "",
  })
  assert.equal(second.status, 0, second.stderr)
  assert.equal(readFileSync(path.join(dir, ".env"), "utf8"), runtime)
})

test("clean-shell opt-out is persisted as WORKFLOW_POSTGRES_MANAGED=false and survives repair", t => {
  const dir = directory(t)
  const writer = fn("write_runtime_env")
  const fixture = Object.fromEntries([...writer.matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
  mkdirSync(path.join(dir, "resources"))
  writeFileSync(path.join(dir, "resources/compose.common.yml"), "services:\n  world-db-init:\n  world-init:\n")
  writeFileSync(path.join(dir, ".env"), "LINKSENSE_VERSION=v0.3.16\nPOSTGRES_PASSWORD=existing-db-password\n", { mode: 0o600 })
  const functions = ["ensure_harness_world_env", "write_and_activate_runtime_env", "load_strict_env", "write_runtime_env"].map(fn).join("\n")
  const env = {
    ...fixture, TMP_ROOT: dir, INSTALL_DIR: dir, EDITION: "core", RELEASE_VERSION: "v0.3.17",
    RESOURCE_HOST_ADAPTATION_FORMAT: "1",
  }

  // Fresh install with MANAGED=false from the caller environment (no pre-existing MANAGED line).
  const first = run(`
${functions}
fail() { echo "$1" >&2; exit 1; }
random_hex() { exit 91; }
random_base64_32() { exit 92; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; }
write_and_activate_runtime_env
grep -Fxq WORKFLOW_POSTGRES_MANAGED=false "$INSTALL_DIR/.env"
if grep -Eq '^(WORKFLOW_POSTGRES_MANAGED=true|WORKFLOW_POSTGRES_(URL|ENCRYPTION_KEYS)=.+)$' "$INSTALL_DIR/.env"; then exit 93; fi
`, {
    ...env,
    WORKFLOW_POSTGRES_MANAGED: "false", WORKFLOW_POSTGRES_PASSWORD: "", WORKFLOW_POSTGRES_URL: "", WORKFLOW_POSTGRES_ENCRYPTION_KEYS: "", LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID: "",
  })
  assert.equal(first.status, 0, first.stderr)
  const written = readFileSync(path.join(dir, ".env"), "utf8")
  assert.match(written, /^WORKFLOW_POSTGRES_MANAGED=false$/mu)
  assert.doesNotMatch(written, /^WORKFLOW_POSTGRES_(URL|PASSWORD|ENCRYPTION_KEYS)=/mu)

  // Later repair launched from a clean shell without WORKFLOW_* variables keeps opt-out.
  const second = run(`
${functions}
fail() { echo "$1" >&2; exit 1; }
random_hex() { exit 91; }
random_base64_32() { exit 92; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; }
load_runtime_env
write_and_activate_runtime_env
grep -Fxq WORKFLOW_POSTGRES_MANAGED=false "$INSTALL_DIR/.env"
if grep -Eq '^(WORKFLOW_POSTGRES_MANAGED=true|WORKFLOW_POSTGRES_(URL|ENCRYPTION_KEYS)=.+)$' "$INSTALL_DIR/.env"; then exit 93; fi
`, {
    ...env,
    WORKFLOW_POSTGRES_MANAGED: "", WORKFLOW_POSTGRES_PASSWORD: "", WORKFLOW_POSTGRES_URL: "", WORKFLOW_POSTGRES_ENCRYPTION_KEYS: "", LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID: "",
  })
  assert.equal(second.status, 0, second.stderr)
  assert.equal(readFileSync(path.join(dir, ".env"), "utf8"), written)
})

test("explicit WORKFLOW_POSTGRES_MANAGED=false opt-out is preserved across upgrade .env rewrite", t => {
  const dir = directory(t)
  const writer = fn("write_runtime_env")
  const fixture = Object.fromEntries([...writer.matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
  mkdirSync(path.join(dir, "resources"))
  writeFileSync(path.join(dir, "resources/compose.common.yml"), "services:\n  world-db-init:\n  world-init:\n")
  writeFileSync(path.join(dir, ".env"), "LINKSENSE_VERSION=v0.3.16\nPOSTGRES_PASSWORD=existing-db-password\nWORKFLOW_POSTGRES_MANAGED=false\n", { mode: 0o600 })
  const result = run(`
${["ensure_harness_world_env", "write_and_activate_runtime_env", "load_strict_env", "write_runtime_env"].map(fn).join("\n")}
fail() { echo "$1" >&2; exit 1; }
random_hex() { exit 91; }
random_base64_32() { exit 92; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; }
load_runtime_env
write_and_activate_runtime_env
if grep -Eq '^(WORKFLOW_POSTGRES_MANAGED=true|WORKFLOW_POSTGRES_(URL|ENCRYPTION_KEYS)=.+)$' "$INSTALL_DIR/.env"; then exit 93; fi
`, {
    ...fixture, TMP_ROOT: dir, INSTALL_DIR: dir, EDITION: "core", RELEASE_VERSION: "v0.3.17",
    RESOURCE_HOST_ADAPTATION_FORMAT: "1",
    WORKFLOW_POSTGRES_MANAGED: "false", WORKFLOW_POSTGRES_PASSWORD: "", WORKFLOW_POSTGRES_URL: "", WORKFLOW_POSTGRES_ENCRYPTION_KEYS: "", LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID: "",
  })
  assert.equal(result.status, 0, result.stderr)
  const runtime = readFileSync(path.join(dir, ".env"), "utf8")
  assert.match(runtime, /^WORKFLOW_POSTGRES_MANAGED=false$/mu)
  assert.doesNotMatch(runtime, /^WORKFLOW_POSTGRES_(URL|PASSWORD|ENCRYPTION_KEYS)=/mu)
  assert.match(runtime, /^POSTGRES_PASSWORD=existing-db-password$/mu)
})

test("external World URL without MANAGED stays external during upgrade .env rewrite", t => {
  const dir = directory(t)
  const writer = fn("write_runtime_env")
  const fixture = Object.fromEntries([...writer.matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
  mkdirSync(path.join(dir, "resources"))
  writeFileSync(path.join(dir, "resources/compose.common.yml"), "services:\n  world-db-init:\n  world-init:\n")
  const externalUrl = "postgresql://linksense_world:external@world-db.example:5432/linksense_world"
  const externalKeys = JSON.stringify([{ id: "ext-v1", from: "2020-01-01T00:00:00.000Z", key: Buffer.alloc(32, 3).toString("base64") }])
  writeFileSync(path.join(dir, ".env"), `WORKFLOW_POSTGRES_URL=${externalUrl}\nWORKFLOW_POSTGRES_ENCRYPTION_KEYS=${externalKeys}\n`, { mode: 0o600 })
  const result = run(`
${["ensure_harness_world_env", "write_and_activate_runtime_env", "load_strict_env", "write_runtime_env"].map(fn).join("\n")}
fail() { echo "$1" >&2; exit 1; }
random_hex() { exit 91; }
random_base64_32() { exit 92; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; }
load_runtime_env
write_and_activate_runtime_env
`, {
    ...fixture, TMP_ROOT: dir, INSTALL_DIR: dir, EDITION: "core", RELEASE_VERSION: "v0.3.17",
    RESOURCE_HOST_ADAPTATION_FORMAT: "1",
    WORKFLOW_POSTGRES_MANAGED: "", WORKFLOW_POSTGRES_PASSWORD: "", LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID: "",
  })
  assert.equal(result.status, 0, result.stderr)
  const runtime = readFileSync(path.join(dir, ".env"), "utf8")
  assert.match(runtime, /^WORKFLOW_POSTGRES_MANAGED=false$/mu)
  assert.ok(runtime.includes(`WORKFLOW_POSTGRES_URL=${externalUrl}\n`), "External World URL must be preserved")
  assert.ok(runtime.includes(`WORKFLOW_POSTGRES_ENCRYPTION_KEYS=${externalKeys}\n`), "External key ring must be preserved")
})

test("persisted CPU mode is reused, and changing it requires an explicit upgrade", t => {
  const dir = directory(t)
  writeFileSync(path.join(dir, "install-state.env"), "")
  writeFileSync(path.join(dir, ".env"), "LINKSENSE_CPU_QUOTA_MODE=compatible\n")
  for (const [action, requested, status, expected] of [["repair", "", 0, "compatible"], ["repair", "strict", 1], ["upgrade", "strict", 0, "strict"]]) {
    const result = run(`${fn("resolve_cpu_mode")}\nverify_private_file() { :; }\nresolve_cpu_mode\necho "$LINKSENSE_CPU_QUOTA_MODE"`, { INSTALL_DIR: dir, ACTION: action, REQUESTED_CPU_QUOTA_MODE: requested })
    assert.equal(result.status, status, result.stderr)
    if (status === 0) assert.equal(result.stdout.trim(), expected)
  }
})

for (const [free, tmpInodes, volumeInodes, failure] of [
  [5000000, 50, 50, ""], [262143, 50, 50, "available_kib=262143"],
  [2359296, 50, 50, "required_kib=2359298"], [2359298, 50, 50, ""],
  [5000000, 0, 50, "postgres:/tmp available_inodes=0"],
  [5000000, 50, 1, "backups:/backups available_inodes=1"],
]) {
  test(`upgrade checks dump and backup filesystems before stopping writes, KiB=${free} inodes=${tmpInodes}/${volumeInodes}`, t => {
    const dir = directory(t)
    writeFileSync(path.join(dir, ".env"), "", { mode: 0o600 })
    const result = run(`
${fn("check_upgrade_backup_storage")}
LINKSENSE_BACKUP_VOLUME=fixture-backups
IMAGE_BUSYBOX=fixture-image
validate_managed_volume() { test "$*" = 'fixture-backups backups'; }
stats() { printf 'blocks\\ndisk x x %s\\ninodes\\ndisk x x %s\\n' "$FREE" "$1"; }
compose_bounded() { case "$*" in *pg_database_size*) echo 1073741825 ;; *) stats ${tmpInodes} ;; esac; }
docker() { stats ${volumeInodes}; }
check_upgrade_backup_storage`, { FREE: String(free), INSTALL_DIR: dir })
    assert.equal(result.status, failure ? 1 : 0, result.stderr)
    if (failure) {
      assert.match(result.stderr, /\[LS_HOST_storage\]/u)
      assert.ok(result.stderr.includes(failure), result.stderr)
    }
    assert.ok(installer.indexOf("check_upgrade_backup_storage\n") < installer.indexOf("stop_upgrade_runtime\n"))
  })
}

test("backup preflight distinguishes a failed PostgreSQL size probe from low disk space", () => {
  for (const [probeStatus, output, reason] of [
    [143, "1073741824", "query_exit=143"],
    [1, "", "query_exit=1"],
    [0, "invalid-size-response", "invalid_result"],
  ]) {
    const result = run(`
${fn("check_upgrade_backup_storage")}
LINKSENSE_BACKUP_VOLUME=fixture-backups
validate_managed_volume() { test "$*" = 'fixture-backups backups'; }
compose_bounded() {
  case "$*" in
    *pg_database_size*) printf '%s\\n' "$PROBE_OUTPUT"; return "$PROBE_STATUS" ;;
    *) printf 'unexpected temporary storage check\\n' >&2; return 99 ;;
  esac
}
docker() { printf 'unexpected backup volume check\\n' >&2; return 99; }
check_upgrade_backup_storage`, { PROBE_STATUS: String(probeStatus), PROBE_OUTPUT: output })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, new RegExp(`\\[LS_HOST_postgres_backup_size\\].*${reason}`, "u"))
    assert.doesNotMatch(result.stderr, /\[LS_HOST_storage\]|unexpected|invalid-size-response/u)
  }
})

test("a service snapshot uses one Compose query and one Docker inspection, rejecting partial output", t => {
  const dir = directory(t)
  for (const mode of ["healthy", "failed", "short", "wrong-id", "wrong-project"]) {
    const result = run(`
EDITION=core
compose() {
  echo ps >> "$DIR/trace"
  shift 3
  for service do echo "$service-1"; done
  echo api-2
}
docker() {
  echo inspect >> "$DIR/trace"
  shift 3
  for id do
    [ "$MODE:$id" != short:api-2 ] || continue
    service=\${id%-*}
    if [ "$MODE:$id" = wrong-id:api-2 ]; then id=unrelated-2; fi
    project=linksense
    if [ "$MODE:$id" = wrong-project:api-2 ]; then project=different; fi
    echo "$project $service $id started 0 true false healthy"
  done
  test "$MODE" != failed
}
host_service_snapshot`, { DIR: dir, MODE: mode })
    assert.equal(result.status, mode === "healthy" ? 0 : 1, result.stderr)
    if (mode === "healthy") {
      assert.match(result.stdout, /api api-2/u)
      assert.equal(readFileSync(path.join(dir, "trace"), "utf8"), "ps\ninspect\n")
    }
  }
})

// Translate the batched Docker boundary into individual fixture records.
const serviceBatch = `
compose() {
  [ "$*" != ps ] || return 0
  test "$1 $2 $3" = 'ps --all -q' || exit 88
  shift 3
  for service do service_ids ps --all -q "$service"; done
}
docker() {
  format=$3
  shift 3
  for id do
    printf 'linksense %s ' "\${id%-*}"
    service_state inspect --format "$format" "$id" || return 1
  done
}`

test("service snapshots check every replica and reject OOM, missing, starting and unhealthy services", () => {
  for (const state of ["healthy", "oom", "missing", "starting", "unhealthy", "stopped"]) {
    const result = run(`
EDITION=core
${serviceBatch}
service_ids() {
  for service in "$@"; do :; done
  if [ "$STATE" = missing ] && [ "$service" = api ]; then return; fi
  echo "$service-1"
  [ "$service" = api ] || return 0
  if [ "$STATE" = stopped ]; then case "$*" in *--all*) echo api-2 ;; esac
  else echo api-2; fi
}
service_state() {
  case "$STATE:$4" in
    oom:api-2) echo 'api-2 started 1 true true healthy' ;;
    starting:api-2) echo 'api-2 started 0 true false starting' ;;
    unhealthy:api-2) echo 'api-2 started 0 true false unhealthy' ;;
    stopped:api-2) echo 'api-2 started 0 false false healthy' ;;
    *) echo "$4 started 0 true false healthy" ;;
  esac
}
host_service_snapshot`, { STATE: state })
    assert.equal(result.status, state === "healthy" ? 0 : 1, result.stderr)
    if (state === "healthy") assert.match(result.stdout, /api api-2/u)
  }
})

for (const edition of ["core", "full"]) {
  test(`${edition} cannot report readiness while the API is healthy but the public Web gateway returns 502`, t => {
    const dir = directory(t)
    writeFileSync(path.join(dir, "clock"), "0\n")
    const result = run(`
${fn("wait_for_health")}
HTTP_PORT=18081
ELASTICSEARCH_ROOT_USERNAME=fixture
ELASTICSEARCH_ROOT_PASSWORD=fixture
date() { cat "$DIR/clock"; }
sleep() { clock=$(cat "$DIR/clock"); echo "$((clock + $1))" > "$DIR/clock"; }
curl() { for endpoint in "$@"; do :; done; case "$endpoint" in */api/v1/system/health/ready) return 0 ;; *) return 22 ;; esac; }
host_service_snapshot() { return 0; }
verify_service_stability() { echo ready > "$DIR/ready"; }
compose() { return 0; }
compose_bounded() { return 0; }
wait_for_health`, { DIR: dir, EDITION: edition })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /LS_HOST_stability.*readiness_deadline/u)
    assert.equal(existsSync(path.join(dir, "ready")), false)
  })

  for (const settles of [true, false]) {
    test(`${edition} readiness ${settles ? "waits for initial container health before the full stability window" : "times out when container health never leaves starting"}`, t => {
      const dir = directory(t)
      writeFileSync(path.join(dir, "clock"), "0\n")
      writeFileSync(path.join(dir, "gateway-health"), "starting\n")
      const result = run(`
${fn("service_snapshot")}
${fn("verify_service_stability")}
${fn("wait_for_health")}
TMP_ROOT=$DIR
HTTP_PORT=18081
ELASTICSEARCH_ROOT_USERNAME=fixture
ELASTICSEARCH_ROOT_PASSWORD=fixture
date() { cat "$DIR/clock"; }
sleep() {
  clock=$(cat "$DIR/clock")
  echo "$((clock + $1))" > "$DIR/clock"
  [ "$SETTLES" != true ] || echo healthy > "$DIR/gateway-health"
}
curl() { return 0; }
compose_bounded() { return 0; }
${serviceBatch}
service_ids() { for service in "$@"; do :; done; echo "$service-1"; }
service_state() {
  echo "$4" >> "$DIR/inspections"
  health=healthy
  [ "$4" != gateway-1 ] || health=$(cat "$DIR/gateway-health")
  echo "$4 started 0 true false $health"
}
wait_for_health`, { DIR: dir, EDITION: edition, SETTLES: String(settles) })
      if (settles) {
        assert.equal(result.status, 0, result.stderr)
        assert.equal(Number(readFileSync(path.join(dir, "clock"), "utf8")), 35)
        const inspections = readFileSync(path.join(dir, "inspections"), "utf8")
        assert.equal(inspections.match(/^gateway-1$/gmu)?.length, 9)
        assert.equal(inspections.includes("docling-worker-1"), edition === "full")
      } else {
        assert.equal(result.status, 1, result.stderr)
        assert.match(result.stderr, /LS_HOST_stability.*readiness_deadline/u)
        assert.equal(Number(readFileSync(path.join(dir, "clock"), "utf8")), 300)
      }
    })
  }
}

test("the initial-health probe still rejects unhealthy replicas even when another service is starting", () => {
  for (const state of ["oom", "missing", "unhealthy", "stopped"]) {
    const result = run(`
EDITION=full
${serviceBatch}
service_ids() {
  for service in "$@"; do :; done
  if [ "$STATE" = missing ] && [ "$service" = docling-worker ]; then return; fi
  echo "$service-1"
}
service_state() {
  case "$4:$STATE" in
    gateway-1:*) echo 'gateway-1 started 0 true false starting' ;;
    docling-worker-1:oom) echo 'docling-worker-1 started 0 true true healthy' ;;
    docling-worker-1:unhealthy) echo 'docling-worker-1 started 0 true false unhealthy' ;;
    docling-worker-1:stopped) echo 'docling-worker-1 started 0 false false healthy' ;;
    *) echo "$4 started 0 true false healthy" ;;
  esac
}
if host_service_snapshot readiness; then :; else echo 'still starting' >&2; fi`, { STATE: state })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /LS_HOST_stability.*docling-worker\/(?:unready|missing)/u)
    assert.doesNotMatch(result.stderr, /still starting/u)
  }
})

for (const [scenario, expected] of [
  ["success", 0], ["missing-marker", 1], ["error-after-marker", 1], ["late-restart", 1],
  ["restart", 1], ["interrupt", 130], ["early-error", 1], ["early-success", 0],
]) {
  test(`Full install overlaps the probe and stability checks safely on ${scenario}`, t => {
    const dir = directory(t)
    writeFileSync(path.join(dir, "probe"), `#!/bin/sh
echo "$$" > "$DIR/pid"
case "$SCENARIO" in
  early-error) exit 1 ;;
  early-success) echo 'Full release probe passed.'; exit 0 ;;
esac
for i in $(seq 1 200); do
  [ ! -f "$DIR/window" ] || break
  /bin/sleep 0.02
done
[ -f "$DIR/window" ] || exit 91
echo completed >> "$DIR/events"
[ "$SCENARIO" != missing-marker ] || exit 0
echo 'Full release probe passed.'
[ "$SCENARIO" != error-after-marker ]
`, { mode: 0o700 })
    const result = run(`
${["verify_service_stability", "run_full_release_probe", "compose_bounded", "on_exit", "log", "fail"].map(fn).join("\n")}
PROGRAM=installer
ACTION=install
EDITION=full
TMP_ROOT=$DIR
INSTALL_DIR=$DIR
DIAGNOSTICS_READY=false
INSTALL_STARTED_EPOCH=
LAST_STAGE=readiness
COMPOSE_CLI=$DIR/probe
CLOCK=0
date() { echo "$CLOCK"; }
sleep() {
  CLOCK=$((CLOCK + $1))
  case "$SCENARIO" in early-*) /bin/sleep 0.15 ;; esac
  if [ "$CLOCK" = 5 ]; then
    for i in $(seq 1 100); do [ ! -s "$DIR/pid" ] || break; /bin/sleep 0.01; done
    [ -s "$DIR/pid" ] || exit 92
    [ "$SCENARIO" != interrupt ] || kill -TERM "$$"
  fi
}
service_snapshot() {
  echo "snapshot $CLOCK" >> "$DIR/events"
  if [ "$SCENARIO:$CLOCK" = restart:5 ] || { [ "$SCENARIO" = late-restart ] && grep -q completed "$DIR/events"; }; then echo changed
  else echo stable; fi
  [ "$CLOCK" != 30 ] || touch "$DIR/window"
}
restore_pre_migration_upgrade() { :; }
cleanup() {
  if [ -s "$DIR/pid" ] && kill -0 "$(cat "$DIR/pid")" 2>/dev/null; then echo leaked >> "$DIR/events"; fi
  echo unlock >> "$DIR/events"
}
trap on_exit EXIT
trap 'exit 130' HUP INT TERM
verify_service_stability
echo publish >> "$DIR/events"`, { DIR: dir, SCENARIO: scenario })
    assert.equal(result.status, expected, result.stderr)
    const events = readFileSync(path.join(dir, "events"), "utf8")
    assert.doesNotMatch(events, /leaked/u)
    assert.equal(events.endsWith("unlock\n"), true)
    if (expected) assert.doesNotMatch(events, /publish/u)
    if (scenario === "success") {
      assert.equal(events, "snapshot 0\nsnapshot 5\nsnapshot 10\nsnapshot 15\nsnapshot 20\nsnapshot 25\nsnapshot 30\ncompleted\nsnapshot 30\npublish\nunlock\n")
    }
    if (scenario === "early-success") {
      assert.match(result.stdout, /Full release probe passed\./u)
      assert.match(events, /snapshot 30\npublish\nunlock\n$/u)
    }
    if (scenario.includes("restart")) assert.match(result.stderr, /container_state_changed/u)
    if (scenario === "missing-marker") assert.match(result.stderr, /without completing/u)
    if (scenario === "error-after-marker") assert.match(result.stderr, /probe failed/u)
    if (scenario === "early-error") {
      assert.match(result.stderr, /probe failed/u)
      assert.doesNotMatch(events, /snapshot 30/u)
    }
  })
}

test("Core installs and Full maintenance only observe stability during the 30-second window", t => {
  const result = run(`
${fn("verify_service_stability")}
TMP_ROOT=$DIR
date() { echo "$CLOCK"; }
sleep() { CLOCK=$((CLOCK + $1)); }
service_snapshot() { echo stable; }
run_full_release_probe() { exit 91; }
for ACTION in install repair upgrade convert; do
  if [ "$ACTION" = install ]; then EDITION=core; else EDITION=full; fi
  CLOCK=0
  verify_service_stability
  test "$CLOCK" = 30
done`, { DIR: directory(t) })
  assert.equal(result.status, 0, result.stderr)
})

test("the stability window fails when a previously ready container restarts", t => {
  const dir = directory(t)
  const result = run(`
${fn("verify_service_stability")}
TMP_ROOT=$DIR
date() { echo 1; }
sleep() { :; }
service_snapshot() { if [ -f "$DIR/services.before" ] && [ -s "$DIR/services.before" ]; then echo 'api started 1'; else echo 'api started 0'; fi; }
verify_service_stability`, { DIR: dir })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /container_state_changed/u)
})

test("service snapshots tolerate Docker inspect states without a healthcheck", () => {
  const result = run(`
EDITION=full
${serviceBatch}
service_ids() { for service in "$@"; do :; done; echo "$service-1"; }
service_state() {
  # Docker templates use missingkey=error; accessing absent State.Health fails.
  case "$3" in *'.State.Health'*) echo 'map has no entry for key "Health"' >&2; return 1 ;; esac
  echo "$4 started 0 true false none"
}
host_service_snapshot`)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /docling-worker docling-worker-1 started 0 true false none/u)
})

test("resource plans fall back to Simplified Chinese for unsupported languages", () => {
  const script = "host_text memory_plan 12288 7000 6144\nhost_text storage_plan 2 13 12544 145000"
  const chinese = run(script, { LINKSENSE_CLI_LANGUAGE: "zh-CN" })
  const fallback = run(script, { LINKSENSE_CLI_LANGUAGE: "xx" })
  assert.equal(fallback.status, 0)
  assert.match(chinese.stdout, /内存.*\n.*镜像/u)
  assert.equal(fallback.stdout, chinese.stdout)
})

for (const [edition, available, api, heap, budget] of [["core", 3392, 1280, 896, 7488], ["core", 7680, 1280, 896, 7488], ["core", 12288, 1536, 1024, 8192], ["full", 10240, 2048, 1536, 21504], ["full", 24576, 2048, 1536, 21504]]) {
  test(`${edition} fresh profile accepts ${available} MiB while preserving a 4 GiB Worker and a bounded Node heap`, () => {
    const result = run(`
${fn("configure_fresh_resources")}
${fn("write_env")}
${fn("configure_full_resources")}
${fn("validate_resource_budget")}
host_available_memory_mib() { echo memory-sample >&2; echo "$AVAILABLE"; }
docker() { case "$3" in '{{.NCPU}}') echo 2 ;; '{{.MemTotal}}') echo "$((ENGINE * 1024 * 1024))" ;; *) exit 9 ;; esac; }
random_hex() { printf fixture; }
detect_public_url() { echo http://localhost:18081; }
write_and_activate_runtime_env() { echo "$LINKSENSE_API_MEMORY_MB $LINKSENSE_API_NODE_OPTIONS $budget_mib $LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT $LINKSENSE_WORKER_CPUS \${LINKSENSE_ELASTICSEARCH_MEMORY_MB:-0}"; }
EDITION=$PROFILE
HOST_OS=Darwin
write_env`, { PROFILE: edition, AVAILABLE: String(available), ENGINE: String(Math.max(8192, available)) })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), `${api} --max-old-space-size=${heap} ${budget} 2 2 ${edition === "full" ? 2048 : 0}`)
    assert.equal(result.stderr.match(/memory-sample/gu)?.length, 1, "Profile and admission must use the same sample")
    if (budget > available) assert.match(result.stderr, /LS_HOST_memory_budget_warning/u)
  })
}

const mirrorDigest = `sha256:${"a".repeat(64)}`
const mirrorOrigin = `ghcr.io/lingx-ai/linksense-worker@${mirrorDigest}`

test("a nearby image mirror maps the pinned digest to one repository, including same-host aliases", () => {
  for (const repository of ["ghcr.io/other-team/nearby", "registry:5000/team_1/releases", "192.0.2.1:65535/release", "local.example/repo"]) {
    const result = run(`
host_image_mirrors
host_image_mirrors "$ORIGIN"
host_image_mirrors "$LINKSENSE_IMAGE_MIRROR@${mirrorDigest}"`,
    { LINKSENSE_IMAGE_MIRROR: repository, ORIGIN: mirrorOrigin })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, `${repository}@${mirrorDigest}\n`)
  }
})

test("a nearby image mirror keeps the previous default and off settings", () => {
  const company = run('host_image_mirrors "$IMAGE"', { IMAGE: mirrorOrigin })
  assert.equal(company.status, 0, company.stderr)
  assert.match(company.stdout, /linksense-registry\.cn-shenzhen\.cr\.aliyuncs\.com\/rainbow\/linksense@sha256:/u)
  for (const setting of ["auto", "off"]) {
    const result = run('host_image_mirrors\nhost_image_mirrors "$IMAGE"', { IMAGE: mirrorOrigin, LINKSENSE_IMAGE_MIRROR: setting })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, setting === "auto" ? company.stdout : "")
  }
})

test("a nearby image mirror rejects ambiguous registries, credentials, tags and malformed paths during preflight", () => {
  for (const invalid of [
    "https://registry.example/team/app", "http://registry.example/team/app", "user:fixture-marker@registry.example/app",
    "registry.example/team/app?token=fixture-marker", "registry.example/app#fixture-marker", "registry.example/app:latest",
    `registry.example/app@${mirrorDigest}`, "registry.example/app;local.example/app", "local.example/app\nother.example/app",
    "registry.example/team/../app", "registry.example/team/./app", "registry.example/team//app", "registry.example/app/",
    "registry.example/ App", "registry.example/_app", "registry.example/app-", "registry.example", "team/app", "on",
    "registry.:9/path", "-bad.example/path", "bad-.example/path", "registry..example/app", "bad_name.example/app",
    "registry.example:/app", "registry.example:0/app", "registry.example:65536/app", "registry.example:8443:443/app",
    "registry.example:443x/app", "registry.example/x%2fy", `registry.example/${"a".repeat(256)}`,
    "999.0.2.1:443/app", "127.1:5000/app", "192.0.002.1:5000/app", ":443/app", "/team/app",
  ]) {
    const result = run("host_image_mirrors", { LINKSENSE_IMAGE_MIRROR: invalid })
    assert.equal(result.status, 1, invalid)
    assert.match(result.stderr, /\[LS_HOST_invalid_config\].*LINKSENSE_IMAGE_MIRROR/u)
    assert.equal(result.stdout, "")
    assert.doesNotMatch(result.stderr, /fixture-marker/u)
  }
})

test("a nearby image mirror gives localized recovery guidance without reporting ACR as the configured source", () => {
  const messages = new Set()
  for (const locale of ["zh-CN", "en-US", "es-ES", "pt-BR", "fr-FR", "ja-JP", "unknown"]) {
    const result = run("host_text image_mirror_help", { LINKSENSE_CLI_LANGUAGE: locale, LINKSENSE_IMAGE_MIRROR: "local.example/team" })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /LINKSENSE_IMAGE_MIRROR=off/u)
    assert.doesNotMatch(result.stdout, /ACR/u)
    if (locale === "unknown") assert.equal(result.stdout, [...messages][0])
    else messages.add(result.stdout)
  }
  assert.equal(messages.size, 6)
})

test("a nearby image mirror is validated before any network diagnostic or Docker command", t => {
  const dir = directory(t)
  const result = run(`
host_network_request() { touch "$DIR/request"; return 1; }
docker() { touch "$DIR/request"; return 1; }
DOCKER_CLI=docker
host_network_diagnostics https://release.example --gateway`,
  { DIR: dir, LINKSENSE_IMAGE_MIRROR: "name:fixture-marker@registry.example/team" })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /\[LS_HOST_invalid_config\].*LINKSENSE_IMAGE_MIRROR/u)
  assert.doesNotMatch(result.stdout + result.stderr, /fixture-marker/u)
  assert.equal(existsSync(path.join(dir, "request")), false)
})

test("a nearby image mirror reuses a cached digest, probes it on request, and falls back to the pinned origin", t => {
  const dir = directory(t)
  const repository = "near.example:8443/linksense"
  const mirror = `${repository}@${mirrorDigest}`
  writeFileSync(path.join(dir, "cache"), mirror + "\n")
  const result = run(`
DOCKER_CLI=docker
TMP_ROOT=$DIR
host_network_request() { :; }
host_check_docker_credentials() { :; }
docker() {
  if [ "$1" = info ]; then return 0; fi
  [ "$1:$2" = image:inspect ] && grep -Fqx "$3" "$DIR/cache"
}
host_pull_attempt() {
  echo "$1" >> "$DIR/calls"
  if [ "$MODE" = fallback ] && [ "$1" != "$ORIGIN" ]; then return 1; fi
  echo "$1" >> "$DIR/cache"
}
MODE=offline
host_pull_image "$ORIGIN"
test "$HOST_PULLED_IMAGE" = "$MIRROR"
test ! -f "$DIR/calls"
MODE=probe
host_network_diagnostics https://release.example "$ORIGIN"
MODE=fallback
: > "$DIR/cache"
host_pull_image "$ORIGIN"
test "$HOST_PULLED_IMAGE" = "$ORIGIN"`,
  { DIR: dir, LINKSENSE_IMAGE_MIRROR: repository, MIRROR: mirror, ORIGIN: mirrorOrigin })
  assert.equal(result.status, 0, result.stderr)
  assert.ok(result.stdout.includes(`PASS docker-pull:${mirror}`))
  assert.deepEqual(readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n"), [mirror, mirror, mirrorOrigin])
})

for (const [behavior, attempts, status] of [["fallback", 2, 0], ["permanent", 2, 1], ["cached", 0, 0]]) {
  test(`image pulling falls back from the company mirror and retains verified cached images (${behavior})`, t => {
    const dir = directory(t)
    const reference = `registry.example/image@sha256:${"a".repeat(64)}`
    if (behavior === "cached") writeFileSync(path.join(dir, "cache"), `${reference}\n`)
    const result = run(`
log() { :; }
sleep() { :; }
TMP_ROOT=$DIR
docker() { [ "$1:$2" = image:inspect ] && grep -Fqx "$3" "$DIR/cache" 2>/dev/null; }
host_pull_attempt() {
  echo call >> "$DIR/calls"
  if [ "$BEHAVIOR" = permanent ]; then echo 'connection reset by peer' > "$3"; return 1; fi
  if [ "$(wc -l < "$DIR/calls")" -lt 2 ]; then echo 'connection reset by peer' > "$3"; return 1; fi
  echo "$1" >> "$DIR/cache"
}
host_pull_image registry.example/image@sha256:${"a".repeat(64)} 9999999999`, { DIR: dir, BEHAVIOR: behavior })
    assert.equal(result.status, status, result.stderr)
    assert.equal(existsSync(path.join(dir, "calls")) ? readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n").length : 0, attempts)
  })
}

test("new host metadata remains readable by the published strict manifest parser", t => {
  const dir = directory(t)
  const manifest = "MANIFEST_FORMAT=2\nRELEASE_VERSION=v0.3.7\nFULL_MIN_MEMORY_GIB=10\nRESOURCE_HOST_ADAPTATION_FORMAT=1\nRESOURCE_FULL_FRESH_MIN_MEMORY_GIB=24\n"
  writeFileSync(path.join(dir, "manifest"), manifest)
  const legacy = readFileSync(new URL("../fixtures/pre-host-adaptation-env-parser.sh", import.meta.url), "utf8")
  const result = run(`${legacy}\nfail() { echo "$*" >&2; exit 1; }\nload_strict_env "$DIR/manifest" manifest\necho "$FULL_MIN_MEMORY_GIB/$RESOURCE_FULL_FRESH_MIN_MEMORY_GIB/$RESOURCE_HOST_ADAPTATION_FORMAT"`, { DIR: dir })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, "10/24/1\n")
})
