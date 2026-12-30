import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"

const installer = readFileSync(new URL("../../deploy/release/linksense-installer.sh", import.meta.url), "utf8")
const host = readFileSync(new URL("../../deploy/release/linksense-host.sh", import.meta.url), "utf8")
const name = "linksense-preupgrade-v0.3.15-to-v0.3.16-20261214T000000Z.dump"
const worldName = name.replace(/\.dump$/u, "-world.dump")
const archive = Buffer.from("PGDMP\u0000binary\u0000payload\u0000end")
const sha = createHash("sha256").update(archive).digest("hex")
const worldArchive = Buffer.from("PGDMP\u0000world\u0000payload\u0000end")
const worldSha = createHash("sha256").update(worldArchive).digest("hex")

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "linksense-archive-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const volume = path.join(dir, "backups/postgres")
  mkdirSync(volume, { recursive: true })
  writeFileSync(path.join(dir, "source"), archive)
  writeFileSync(path.join(dir, "world-source"), worldArchive)
  // A table of contents can still be readable after the data stream is truncated.
  writeFileSync(path.join(dir, "pg_restore"), `#!/bin/sh
printf '%s\\n' "$*" >> "$DIR/validation"
for dump do :; done
test -s "$dump" || exit 1
if test "$1" = --list; then exit 0; fi
test "$1" = --file=/dev/null && test "$MODE" != corrupt && test "$(wc -c < "$dump")" -gt 5
`, { mode: 0o700 })
  writeFileSync(path.join(dir, "pg_dump"), `#!/bin/sh
source=source
if test -n "\${PGSERVICEFILE:-}"; then
  grep -qx 'host=world-db.example' "$PGSERVICEFILE" || exit 89
  grep -qx 'dbname=workflow' "$PGSERVICEFILE" || exit 90
  grep -qx 'sslmode=verify-full' "$PGSERVICEFILE" || exit 91
  grep -qx 'password=demo:credential' "$PGSERVICEFILE" || exit 92
  test "$MODE" != paired-world-failed || exit 93
  source=world-source
fi
for opt do case "$opt" in --file=*) cp "$DIR/$source" "\${opt#*=}" || exit 1;; esac; done
`, { mode: 0o700 })
  return {
    file: path.join(volume, name), worldFile: path.join(volume, worldName), volume, pending: path.join(dir, "upgrade.pending"),
    run(action, mode = "valid") {
      if (mode.startsWith("paired")) {
        writeFileSync(path.join(dir, ".env"), "WORKFLOW_POSTGRES_URL=postgresql://world:demo%3Acredential@world-db.example/workflow?sslmode=verify-full\n", { mode: 0o600 })
      }
      const script = `set -eu
${host}
${installer.slice(installer.indexOf("\non_exit()"), installer.indexOf("\ntrap on_exit EXIT"))}
${installer.slice(installer.indexOf("\nworld_backup_service()"), installer.indexOf("\nupgrade_management_paths_safe()"))}
export POSTGRES_USER=postgres POSTGRES_DB=postgres
TMP_ROOT=$DIR INSTALL_DIR=$DIR LINKSENSE_BACKUP_VOLUME=linksense-backups POSTGRES_IMAGE=postgres-test LINKSENSE_RUNNER_IMAGE=runner-test
UPGRADE_FROM_VERSION=v0.3.15 RELEASE_VERSION=v0.3.16 EDITION=core LINKSENSE_PLATFORM=linux-amd64
MANIFEST_SHA256=${sha} UPGRADE_STARTED_AT=2026-12-14T00:00:00Z
fail() { exit 1; }
restore_pre_migration_upgrade() { :; }
cleanup() { :; }
ACTION=upgrade LAST_STAGE=resume PROGRAM=installer DIAGNOSTICS_READY=false INSTALL_STARTED_EPOCH=
UPGRADE_BACKUP_URI= UPGRADE_MIGRATION_STARTED=false UPGRADE_BACKUP_VERIFIED=false
trap on_exit EXIT
validate_managed_volume() { test "$*" = 'linksense-backups backups'; }
date() { echo 20261214T000000Z; }
log() { echo "$*"; }
compose() {
  test "$1 $2 $3" = "exec -T postgres" || return 51
  shift 3
  case "$*" in *demo:credential*|*demo%3Acredential*) return 88 ;; esac
  # Run the original exporter with a private temp directory, then inject a transport error.
  export TMPDIR=$DIR
  "$@" >"$DIR/out" || return 52
  case "$MODE" in
    truncated) head -c 74 "$DIR/out"; return 42 ;;
    wrong_length) sed '1s/ [0-9][0-9]*$/ 100/' "$DIR/out" ;;
    source_error) cat "$DIR/out"; return 42 ;;
    changed) sed 's/payload/changed/' "$DIR/out" ;;
    *) cat "$DIR/out" ;;
  esac
}
compose_bounded() { shift; compose "$@"; }
docker() {
  test "$1" = run || return 53
  test "$MODE" != receiver_error || return 125
  case "$*" in
    *"--log-driver none "*)
      while test "$1" != "$LINKSENSE_RUNNER_IMAGE"; do shift; done
      shift
      node "$@"
      return
      ;;
  esac
  while test "$1" != "$POSTGRES_IMAGE"; do
    if test "$1" = -e; then shift; export "$1"; fi
    shift
  done
  shift
  if test "$1" = pg_restore; then pg_restore "$2" "$DIR$3"; return; fi
  case "$1" in sh|/bin/sh) shift;; esac
  test "$1" = -ec || return 54
  body=$(printf '%s' "$2" | sed 's|/backups|$DIR/backups|g')
  shift 2
  if test "$#" -eq 2; then case "$2" in /backups/postgres/*.dump) set -- "$1" "$DIR$2" ;; esac; fi
  sh -ec "$body" "$@"
}
${action === "create" ? "create_upgrade_backup" : `UPGRADE_BACKUP_URI=volume://linksense-backups/postgres/${name}
UPGRADE_MIGRATION_STARTED=true
if test "$MODE" = untrusted; then UPGRADE_BACKUP_URI=https://synthetic-marker@example.invalid/file; fi
${mode.startsWith("legacy") ? "unset UPGRADE_BACKUP_SHA256" : `UPGRADE_BACKUP_SHA256=${sha}`}
${mode === "paired-first-opt-in" ? "UPGRADE_WORLD_BACKUP_SHA256=" :
    mode.startsWith("paired") && mode !== "paired-legacy" ? `UPGRADE_WORLD_BACKUP_SHA256=${worldSha}` : ""}
verify_upgrade_backup`}
if test "$MODE" = legacy-stop; then exit 74; fi
write_upgrade_pending false
write_upgrade_pending true`
      return spawnSync("sh", ["-s"], {
        input: script, encoding: "utf8", timeout: 10000,
        env: { DIR: dir, MODE: mode, PATH: `${dir}:${process.env.PATH}`, LINKSENSE_CLI_LANGUAGE: "en-US" },
      })
    },
  }
}

for (const mode of ["truncated", "source_error", "receiver_error", "wrong_length", "corrupt", "changed"]) {
  test(`upgrade refuses to publish or checkpoint a failed backup (${mode})`, t => {
    const f = fixture(t)
    const result = f.run("create", mode)
    assert.equal(result.error, undefined)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /LS_HOST_postgres_backup/u)
    assert.doesNotMatch(result.stdout, /Validated/u)
    assert.deepEqual(readdirSync(f.volume), [])
    assert.equal(existsSync(f.pending), false)
  })
}

test("upgrade never replaces a previous backup on a timestamp collision", t => {
  const f = fixture(t)
  writeFileSync(f.file, "previous verified backup")
  const result = f.run("create")
  assert.equal(result.status, 1, result.stderr)
  assert.equal(readFileSync(f.file, "utf8"), "previous verified backup")
  assert.equal(existsSync(f.pending), false)
})

test("upgrade publishes exact bytes and pins their digest in both new and resumed checkpoints", t => {
  const f = fixture(t)
  for (const action of ["create", "resume"]) {
    const result = f.run(action)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(readFileSync(f.file), archive)
    assert.equal(statSync(f.file).mode & 0o777, 0o600)
    assert.ok(readFileSync(f.pending, "utf8").includes(`UPGRADE_BACKUP_SHA256=${sha}\n`))
  }
})

test("configured World and business backups share a timestamp and both must verify on resume", t => {
  const f = fixture(t)
  for (const action of ["create", "resume"]) {
    const result = f.run(action, "paired")
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(readFileSync(f.file), archive)
    assert.deepEqual(readFileSync(f.worldFile), worldArchive)
    assert.equal(statSync(f.worldFile).mode & 0o777, 0o600)
    assert.match(readFileSync(f.pending, "utf8"), new RegExp(`^UPGRADE_WORLD_BACKUP_SHA256=${worldSha}$`, "mu"))
    assert.doesNotMatch(result.stdout + result.stderr, /demo:credential|demo%3Acredential/u)
  }
  writeFileSync(f.worldFile, archive)
  const corrupt = f.run("resume", "paired")
  assert.equal(corrupt.status, 1, corrupt.stderr)
  assert.doesNotMatch(corrupt.stderr, /validated backup/u)
})

test("a failed World dump prevents writing an upgrade checkpoint", t => {
  const f = fixture(t)
  const failed = f.run("create", "paired-world-failed")
  assert.equal(failed.status, 1, failed.stderr)
  assert.equal(existsSync(f.pending), false)
  assert.equal(existsSync(f.worldFile), false)
})

test("World on resume requires an archive digest or an explicit pre-upgrade no-World marker", t => {
  const f = fixture(t)
  writeFileSync(f.file, archive)
  const unpaired = f.run("resume", "paired-legacy")
  assert.equal(unpaired.status, 1, unpaired.stderr)
  assert.equal(existsSync(f.pending), false)
  const optedInDuringUpgrade = f.run("resume", "paired-first-opt-in")
  assert.equal(optedInDuringUpgrade.status, 0, optedInDuringUpgrade.stderr)
  assert.match(readFileSync(f.pending, "utf8"), /^UPGRADE_WORLD_BACKUP_SHA256=$/mu)
})

test("resume rejects a different readable archive when its saved digest no longer matches", t => {
  const f = fixture(t)
  const different = Buffer.from("another valid archive")
  writeFileSync(f.file, different)
  writeFileSync(path.join(f.volume, "../../source"), different)
  const result = f.run("resume")
  assert.equal(result.status, 1, result.stderr)
  assert.doesNotMatch(result.stderr, /volume:\/\/|validated backup/u)
  assert.deepEqual(readFileSync(f.file), different)
  assert.equal(existsSync(f.pending), false)
})

test("resume reports a checkpoint URI only after full backup verification", t => {
  const f = fixture(t)
  const untrusted = f.run("resume", "untrusted")
  assert.equal(untrusted.status, 1)
  assert.doesNotMatch(untrusted.stderr + untrusted.stdout, /synthetic-marker|validated backup/u)
  writeFileSync(f.file, archive)
  const valid = f.run("resume", "legacy-stop")
  assert.equal(valid.status, 74, valid.stderr)
  assert.ok(valid.stderr.includes(`Backup: volume://linksense-backups/postgres/${name}`))
  assert.equal(existsSync(f.pending), false)
})

test("legacy checkpoints require a full read and gain a digest only after verification", t => {
  const f = fixture(t)
  writeFileSync(f.file, archive.subarray(0, 5))
  const invalid = f.run("resume", "legacy")
  assert.equal(invalid.status, 1, invalid.stderr)
  assert.equal(existsSync(f.pending), false)
  writeFileSync(f.file, archive)
  const valid = f.run("resume", "legacy")
  assert.equal(valid.status, 0, valid.stderr)
  assert.ok(readFileSync(f.pending, "utf8").includes(`UPGRADE_BACKUP_SHA256=${sha}\n`))
})
