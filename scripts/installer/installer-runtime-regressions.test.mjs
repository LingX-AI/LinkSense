import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"

const installer = readFileSync(new URL("../../deploy/release/linksense-installer.sh", import.meta.url), "utf8")
const host = readFileSync(new URL("../../deploy/release/linksense-host.sh", import.meta.url), "utf8")
const x86V2Flags = "fpu cx8 cmov mmx fxsr sse sse2 syscall lm cx16 lahf_lm pni popcnt ssse3 sse4_1 sse4_2"
const cpuDockerStub = `
docker() {
  printf '%s\\n' "$@" >> "$CPU_TRACE"
  [ "$CPU_DOCKER_EXIT" -eq 0 ] || return "$CPU_DOCKER_EXIT"
  while [ "$1" != "$IMAGE_BUSYBOX" ]; do shift; done
  shift
  awk "$1" "$CPU_FIXTURE"
}
`
function shellFunction(name) {
  const match = `${installer}\n${host}`.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, "mu"))
  assert.ok(match, `${name} must exist`)
  return match[0]
}
function directory(t) {
  const value = mkdtempSync(path.join(tmpdir(), "linksense-installer-regression-"))
  t.after(() => rmSync(value, { recursive: true, force: true }))
  return value
}

function promotion(t, { scenario = "new", checking = false, cpus = 2, mode = "strict", settings = {} } = {}) {
  const root = directory(t)
  const stamp = "2026-12-07T00:00:00Z"
  const owner = createHash("sha256").update(`${root}\n${stamp}\n`).digest("hex")
  const digest = "a".repeat(64)
  const parked = ["parked", "replaced", "foreign-user", "foreign-label", "invalid-driver"].includes(scenario)
  const fullVolumes = "linksense-elasticsearch,linksense-tokenizer"
  const commonVolumes = "linksense-postgres,linksense-redis,linksense-minio,linksense-user-data,linksense-backups"
  const state = [
    "STATE_FORMAT=2", "STATE_EDITION=core", "STATE_RELEASE_VERSION=v0.3.16", "STATE_PLATFORM=linux-amd64",
    `STATE_INSTALL_DIR=${root}`, `STATE_INSTALLED_AT=${stamp}`, `STATE_MANIFEST_SHA256=${digest}`,
    `STATE_DATA_VOLUMES=${commonVolumes}${parked ? "," + fullVolumes : ""}`,
    ...(scenario === "replaced" ? ["STATE_FULL_VOLUME_LABELS=1"] : []), "",
    ...(scenario === "replaced-common" ? ["STATE_COMMON_VOLUME_LABELS=1"] : []),
  ].join("\n")
  writeFileSync(path.join(root, "install-state.env"), state)
  if (scenario.startsWith("resume")) {
    writeFileSync(path.join(root, "upgrade.pending"), [
      "UPGRADE_FORMAT=1", "UPGRADE_EDITION=full", "UPGRADE_PLATFORM=linux-amd64", "UPGRADE_FROM_VERSION=v0.3.16",
      "UPGRADE_TARGET_VERSION=v0.3.16", `UPGRADE_TARGET_MANIFEST_SHA256=${digest}`, "UPGRADE_BACKUP_URI=fixture",
      "UPGRADE_MIGRATION_STARTED=false", `UPGRADE_STARTED_AT=${stamp}`, "",
    ].join("\n"))
  }
  const env = `LINKSENSE_EDITION=core\nLINKSENSE_VERSION=v0.3.16\nLINKSENSE_CPU_QUOTA_MODE=${mode}\n` +
    Object.entries(settings).map(([k, v]) => `${k}=${v}\n`).join("")
  writeFileSync(path.join(root, ".env"), env)
  const writer = shellFunction("write_runtime_env")
  const fixture = Object.fromEntries([...writer.matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
  const result = spawnSync("sh", ["-s"], {
    encoding: "utf8",
    env: {
      ...fixture, PATH: "/usr/bin:/bin", HOST_OS: "Linux", ACTION: "convert", INSTALL_DIR: root, TMP_ROOT: root,
      EDITION: "full", LINKSENSE_CONVERT_TO: "full", LINKSENSE_PLATFORM: "linux-amd64", LINKSENSE_CONVERT_CHECK: String(checking),
      LINKSENSE_CLI_LANGUAGE: "en-US", SCENARIO: scenario, CORES: String(cpus), EXPECTED_OWNER: owner,
      PROGRAM: "fixture", TOKENIZER_REVISION: "b".repeat(40),
    },
    input: `
set -eu
${host}
${installer.slice(installer.indexOf("fail() {"), installer.indexOf("\n}", installer.indexOf("\nconvert_action() {")) + 2)}
UPGRADE_PENDING_EXISTED=false
record() { printf '%s\\n' "$*" >> "$INSTALL_DIR/trace"; }
log_stage() { :; }
verify_private_file() { :; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; }
host_completed_checkpoint() { return 1; }
verify_upgrade_backup() { :; }
validate_managed_volume() { :; }
fetch_manifest() { RELEASE_VERSION=$STATE_RELEASE_VERSION; MANIFEST_SHA256=$STATE_MANIFEST_SHA256; RESOURCE_HOST_ADAPTATION_FORMAT=1; }
release_base() { :; }
check_full_cpu() { :; }
fetch_release_resources() { :; }
check_release_storage() { disk_target_images=13; disk_uncached_images=0; }
check_upgrade_backup_storage() { :; }
pull_image() { :; }
download_tokenizer() { :; }
pull_release_images() { record fetched; }
ensure_full_host_map_count() { :; }
snapshot_upgrade_configuration() { :; }
stop_upgrade_runtime() { record stop; }
create_upgrade_backup() { :; }
write_upgrade_pending() { :; }
random_hex() { printf synthetic; }
install_resources() { :; }
compose() { record "$*"; exit 88; }
docker() {
  case "$1:$2" in
    info:--format) case "$3" in '{{.NCPU}}') echo "$CORES" ;; '{{.MemTotal}}') echo 25769803776 ;; *) exit 96 ;; esac ;;
    volume:ls)
      if [ "$SCENARIO" = list-error ]; then return 17; fi
      case "$SCENARIO" in
        parked|replaced|foreign-user|foreign-label|invalid-driver|resume-network|resume-foreign-network|resume-empty-network|resume-other-network) printf '%s\\n' linksense-elasticsearch linksense-tokenizer ;;
        unowned-tokenizer|bad-owner|inspect-error|colon-label) echo linksense-tokenizer ;;
        unowned-elasticsearch|resume|resume-partial-network) echo linksense-elasticsearch ;;
        late-volume) if [ -f "$INSTALL_DIR/trace" ]; then echo linksense-tokenizer; fi ;;
      esac
      if [ -f "$INSTALL_DIR/created" ]; then cat "$INSTALL_DIR/created"; fi ;;
    volume:inspect)
      for vol do :; done
      if [ "$SCENARIO:$vol" = "missing-common:linksense-postgres" ] && grep -Fqx stop "$INSTALL_DIR/trace" 2>/dev/null; then return 1; fi
      [ "$3" = --format ] || return 0
      case "$vol" in
        linksense-backups|linksense-user-data) printf '%s:local:null:linksense-production:critical:%s:::\\n' "$vol" "\${vol#linksense-}"; return ;;
        linksense-postgres|linksense-minio|linksense-redis)
          if [ "$SCENARIO:$vol" = "late-common:linksense-redis" ] && [ -f "$INSTALL_DIR/trace" ]; then
            printf '%s:local:null:linksense-production:critical:redis:other::\\n' "$vol"
          else printf '%s:local:null:\\n' "$vol"; fi
          return ;;
      esac
      if grep -Fqx "$vol" "$INSTALL_DIR/created" 2>/dev/null || [ "\${SCENARIO#resume}" != "$SCENARIO" ]; then
        printf '%s:local:null:linksense-production:critical:%s:%s::\\n' "$vol" "\${vol#linksense-}" "$EXPECTED_OWNER"
      else
        case "$SCENARIO" in
          inspect-error) printf '%s:local:null:\\n' "$vol"; return 19 ;;
          bad-owner) printf '%s:local:null:linksense-production:critical:tokenizer:wrong::\\n' "$vol" ;;
          colon-label) printf '%s:local:null:linksense-production:critical:tokenizer:%s:::::\\n' "$vol" "$EXPECTED_OWNER" ;;
          foreign-label) printf '%s:local:null:other:::::\\n' "$vol" ;;
          invalid-driver) printf '%s:nfs:null:\\n' "$vol" ;;
          *) printf '%s:local:null:\\n' "$vol" ;;
        esac
      fi ;;
    volume:create)
      for vol do :; done
      record "create $vol"
      case "$*" in *"com.linksense.installation=$EXPECTED_OWNER"*) : ;; *) return 97 ;; esac
      if [ "$SCENARIO" != race ]; then printf '%s\\n' "$vol" >> "$INSTALL_DIR/created"; fi ;;
    network:ls)
      case "$SCENARIO" in foreign-network|resume-*network) echo network-id ;; network-error) return 19 ;; esac ;;
    network:inspect)
      case "$SCENARIO" in
        resume-network|resume-partial-network|resume-empty-network|resume-other-network) echo 'linksense-knowledge-internal:linksense:knowledge-internal:true' ;;
        *) echo 'linksense-knowledge-internal:other:knowledge-internal:true' ;;
      esac ;;
    ps:*)
      case "$SCENARIO:$4" in
        foreign-user:*) echo 'other:elasticsearch' ;;
        resume-network:network=*) echo "linksense:api:$INSTALL_DIR" ;;
        resume-other-network:network=*) echo "linksense:api:/different" ;;
      esac ;;
    run:--rm) record publish ;;
    *) return 98 ;;
  esac
}
convert_action
`,
  })
  assert.equal(readFileSync(path.join(root, "install-state.env"), "utf8"), state)
  const trace = existsSync(path.join(root, "trace")) ? readFileSync(path.join(root, "trace"), "utf8") : ""
  return { ...result, trace, original: env, runtime: readFileSync(path.join(root, ".env"), "utf8") }
}

for (const scenario of [
  "unowned-elasticsearch", "unowned-tokenizer", "bad-owner", "replaced", "foreign-label", "colon-label",
  "invalid-driver", "foreign-user", "foreign-network", "list-error", "inspect-error", "network-error",
  "resume-foreign-network", "resume-partial-network", "resume-empty-network", "resume-other-network",
]) {
  test(`Core promotion blocks ${scenario} during both check and execution before stopping or writing`, t => {
    for (const checking of [true, false]) {
      const result = promotion(t, { scenario, checking })
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stderr, /linksense-(elasticsearch|tokenizer|knowledge-internal)/u)
      if (scenario.startsWith("unowned-")) assert.match(result.stderr, /docker volume inspect linksense-/u)
      assert.equal(result.runtime, result.original)
      assert.equal(result.trace, "")
    }
  })
}

test("Core promotion rechecks before stop and after an idempotent Docker create", t => {
  const late = promotion(t, { scenario: "late-volume" })
  assert.equal(late.status, 1, late.stderr)
  assert.equal(late.runtime, late.original)
  assert.equal(late.trace, "fetched\n")
  const race = promotion(t, { scenario: "race" })
  assert.equal(race.status, 1, race.stderr)
  assert.match(race.trace, /create linksense-elasticsearch/u)
  assert.doesNotMatch(race.trace, /publish/u)
})

test("conversion rechecks common identities before stopping and never creates a replacement after stopping", t => {
  for (const checking of [true, false]) {
    const conflict = promotion(t, { scenario: "replaced-common", checking })
    assert.equal(conflict.status, 1, conflict.stderr)
    assert.match(conflict.stderr, /linksense-postgres/u)
    assert.equal(conflict.trace, "")
    assert.equal(conflict.runtime, conflict.original)
  }
  const late = promotion(t, { scenario: "late-common" })
  assert.equal(late.status, 1, late.stderr)
  assert.match(late.stderr, /linksense-redis/u)
  assert.equal(late.trace, "fetched\n")
  assert.equal(late.runtime, late.original)
  const missing = promotion(t, { scenario: "missing-common" })
  assert.equal(missing.status, 1, missing.stderr)
  assert.match(missing.stderr, /linksense-postgres/u)
  assert.equal(missing.trace, "fetched\nstop\n")
})

test("Core installation labels all common volumes and verifies the same owner on resume", t => {
  const root = directory(t)
  const pending = path.join(root, "install.pending")
  const calls = path.join(root, "created")
  const run = mode => spawnSync("sh", ["-s"], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", INSTALL_DIR: root, ACTION: "install", EDITION: "core", MODE: mode },
    input: `
set -eu
${host}
${installer.slice(installer.indexOf("fail() {"), installer.indexOf("\n}", installer.indexOf("\nconvert_action() {")) + 2)}
LINKSENSE_PLATFORM=linux-arm64 RELEASE_VERSION=v0.3.16 MANIFEST_SHA256=fixture
if [ "$MODE" = new ]; then write_pending_state; else load_strict_env "$INSTALL_DIR/install.pending" state; fi
expected=$(host_installation_id "$STATE_STARTED_AT")
docker() {
  for volume_name do :; done
  case "$1:$2" in
    volume:ls) if [ -f "$INSTALL_DIR/created" ]; then cat "$INSTALL_DIR/created"; fi ;;
    volume:create)
      case "$*" in
        *"com.linksense.managed-by=linksense-production"*"com.linksense.persistence=critical"*"com.linksense.role=\${volume_name#linksense-}"*"com.linksense.installation=$expected"*) : ;;
        *) return 92 ;;
      esac
      printf '%s\\n' "$volume_name" >> "$INSTALL_DIR/created" ;;
    volume:inspect)
      if [ "$MODE:$volume_name" = "changed:linksense-minio" ]; then printf 'linksense-minio:local:null:\\n'; return; fi
      if [ "$MODE" = old ]; then
        case "$volume_name" in
          linksense-user-data|linksense-backups) printf '%s:local:null:linksense-production:critical:%s:::\\n' "$volume_name" "\${volume_name#linksense-}" ;;
          *) printf '%s:local:null:\\n' "$volume_name" ;;
        esac
        return
      fi
      printf '%s:local:null:linksense-production:critical:%s:%s::\\n' "$volume_name" "\${volume_name#linksense-}" "$expected" ;;
    ps:*) : ;;
    *) exit 91 ;;
  esac
}
create_install_volumes
`,
  })
  const creation = run("new")
  assert.equal(creation.status, 0, creation.stderr)
  const record = readFileSync(pending, "utf8")
  assert.match(record, /^STATE_COMMON_VOLUME_LABELS=1$/mu)
  const resume = run("resume")
  assert.equal(resume.status, 0, resume.stderr)
  const replaced = run("changed")
  assert.equal(replaced.status, 1, replaced.stderr)
  assert.match(replaced.stderr, /linksense-minio\/ownership/u)
  writeFileSync(pending, record.replace("STATE_COMMON_VOLUME_LABELS=1\n", ""))
  const legacy = run("old")
  assert.equal(legacy.status, 0, legacy.stderr)
  assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), [
    "linksense-postgres", "linksense-redis", "linksense-minio", "linksense-user-data", "linksense-backups",
  ])
})

for (const [scenario, created] of [["new", 2], ["resume", 1], ["resume-network", 0], ["parked", 0]]) {
  test(`Core promotion reuses only its own Full resources (${scenario})`, t => {
    const result = promotion(t, { scenario })
    assert.equal(result.status, 88, result.stderr)
    assert.equal(result.trace.match(/create linksense-/gu)?.length ?? 0, created)
    assert.match(result.trace, /publish\nconfig --quiet/u)
  })
}

for (const [cpus, mode, expected] of [[1, "strict", 1], [2, "strict", 2], [4, "strict", 4], [8, "strict", 4], [2, "compatible", 0]]) {
  test(`first promotion uses fresh Full defaults on ${cpus} CPUs in ${mode} mode`, t => {
    const result = promotion(t, { cpus, mode })
    assert.equal(result.status, 88, result.stderr)
    assert.match(result.runtime, new RegExp(`^LINKSENSE_DOCLING_WORKER_CPUS=${expected}$`, "mu"))
    assert.equal(result.runtime.match(/^LINKSENSE_KB_\w+_CONCURRENCY=1$/gmu)?.length, 6)
    assert.match(result.runtime, /^LINKSENSE_ELASTICSEARCH_MEMORY_MB=2048$/mu)
  })
}

test("promotion preserves explicit Full resource limits and rejects invalid settings in preflight", t => {
  const legacy = promotion(t, { scenario: "parked" })
  assert.equal(legacy.status, 88, legacy.stderr)
  assert.match(legacy.runtime, /^LINKSENSE_ELASTICSEARCH_MEMORY_MB=0$/mu)
  assert.match(legacy.runtime, /^LINKSENSE_KB_PARSING_CONCURRENCY=4$/mu)
  const settings = { LINKSENSE_DOCLING_WORKER_CPUS: "1.5", LINKSENSE_KB_PARSING_CONCURRENCY: "3", LINKSENSE_ELASTICSEARCH_MEMORY_MB: "0" }
  const result = promotion(t, { scenario: "parked", settings })
  assert.equal(result.status, 88, result.stderr)
  for (const [key, value] of Object.entries(settings)) assert.ok(result.runtime.includes(`${key}=${value}\n`))
  for (const invalid of [
    { LINKSENSE_DOCLING_WORKER_CPUS: "5" }, { LINKSENSE_KB_PARSING_CONCURRENCY: "0" },
    { LINKSENSE_KB_CHUNKING_CONCURRENCY: "9007199254740992" }, { LINKSENSE_TOKENIZER_VOLUME: "another-volume" },
    { LINKSENSE_TOKENIZER_VOLUME: "" },
  ]) {
    const rejected = promotion(t, { checking: true, settings: invalid })
    assert.equal(rejected.status, 1, rejected.stderr)
    assert.equal(rejected.runtime, rejected.original)
    assert.equal(rejected.trace, "")
  }
})

for (const action of ["install", "repair", "upgrade"]) {
  test(`Full ${action} validates the Compose bindings before using the recorded volumes`, t => {
    const root = directory(t)
    const run = settings => {
      writeFileSync(path.join(root, ".env"), settings, { mode: 0o600 })
      return spawnSync("sh", ["-s"], {
        encoding: "utf8", env: { PATH: "/usr/bin:/bin", INSTALL_DIR: root, ACTION: action, EDITION: "full" },
        input: `
set -eu
${host}
${installer.slice(installer.indexOf("fail() {"), installer.indexOf("\n}", installer.indexOf("\nconvert_action() {")) + 2)}
STATE_EDITION=full STATE_INSTALLED_AT=2026-12-01T00:00:00Z STATE_STARTED_AT=2026-12-01T00:00:00Z
STATE_DATA_VOLUMES=linksense-postgres,linksense-redis,linksense-minio,linksense-user-data,linksense-backups,linksense-elasticsearch,linksense-tokenizer
load_strict_env "$INSTALL_DIR/.env" runtime
docker() {
  case "$1:$2" in
    volume:ls) printf '%s\\n' "$STATE_DATA_VOLUMES" | tr ',' '\\n' ;;
    volume:inspect)
      case "$5" in
        linksense-user-data|linksense-backups) echo "$5:local:null:linksense-production:critical:\${5#linksense-}:::" ;;
        linksense-*) echo "$5:local:null:" ;;
        *) exit 91 ;;
      esac ;;
    ps:*) : ;;
    *) exit 92 ;;
  esac
}
if [ "$ACTION" = install ]; then create_install_volumes; else verify_existing_volumes; fi
`,
      })
    }
    const legacy = run("")
    assert.equal(legacy.status, 0, legacy.stderr)
    for (const key of ["LINKSENSE_ELASTICSEARCH_VOLUME", "LINKSENSE_TOKENIZER_VOLUME", "LINKSENSE_KNOWLEDGE_NETWORK"]) {
      for (const value of ["another-instance", ""]) {
        const rejected = run(`${key}=${value}\n`)
        assert.equal(rejected.status, 1, `${key}=${value} ${rejected.stderr}`)
        assert.ok(rejected.stderr.includes(key), rejected.stderr)
      }
    }
  })
}

test("Full pending installs distinguish old unlabelled volumes from replacements", t => {
  const root = directory(t)
  const result = spawnSync("sh", ["-s"], {
    encoding: "utf8", env: { PATH: "/usr/bin:/bin", INSTALL_DIR: root },
    input: `
set -eu
${host}
${["check_install_volume", "check_full_users", "write_pending_state", "load_strict_env", "fail"].map(shellFunction).join("\n")}
EDITION=full ACTION=install LINKSENSE_PLATFORM=linux-arm64 RELEASE_VERSION=v0.3.16 MANIFEST_SHA256=fixture
docker() {
  case "$1:$2" in
    volume:ls) echo linksense-tokenizer ;;
    volume:inspect) echo "linksense-tokenizer:local:null:\${LABELS:-}" ;;
    ps:*) : ;;
    *) exit 99 ;;
  esac
}
STATE_STARTED_AT=2026-12-01T00:00:00Z
check_install_volume linksense-tokenizer required
write_pending_state
LABELS=linksense-production:critical:tokenizer:$(host_installation_id "$STATE_STARTED_AT")::
unset STATE_FULL_VOLUME_LABELS
load_strict_env "$INSTALL_DIR/install.pending" state
check_install_volume linksense-tokenizer required
echo resumed
unset LABELS
check_install_volume linksense-tokenizer required
`,
  })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stdout, /resumed/u)
  assert.match(result.stderr, /linksense-tokenizer\/ownership/u)
})

test("Core to Full conversion generates distinct Full secrets", () => {
  const result = spawnSync("sh", ["-c", `
set -eu
${shellFunction("generate_full_conversion_secrets")}
${shellFunction("configure_full_resources")}
${shellFunction("random_hex")}
EDITION=full
unset ELASTICSEARCH_ROOT_PASSWORD ELASTICSEARCH_PASSWORD DOCLING_SERVE_API_KEY LINKSENSE_ELASTICSEARCH_MEMORY_MB
configure_full_resources 2
generate_full_conversion_secrets
test -n "$ELASTICSEARCH_ROOT_PASSWORD"
test -n "$ELASTICSEARCH_PASSWORD"
test -n "$DOCLING_SERVE_API_KEY"
test "$ELASTICSEARCH_ROOT_PASSWORD" != "$ELASTICSEARCH_PASSWORD"
test "$LINKSENSE_ELASTICSEARCH_MEMORY_MB" = 2048
printf 'ok\\n'
`, "sh"], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), "ok")
})

test("conversion reuses the installed version and tokenizer revision for backup state", t => {
  const root = directory(t)
  const installDirectory = path.join(root, "install")
  mkdirSync(installDirectory)
  writeFileSync(path.join(installDirectory, "install-state.env"), [
    "STATE_FORMAT=2",
    "STATE_EDITION=core",
    "STATE_PLATFORM=linux-amd64",
    "STATE_RELEASE_VERSION=v0.3.15",
    `STATE_MANIFEST_SHA256=${"a".repeat(64)}`,
    `STATE_INSTALL_DIR=${installDirectory}`,
    "STATE_INSTALLED_AT=2026-12-06T00:00:00Z",
    `STATE_TOKENIZER_REVISION=${"b".repeat(40)}`,
    "",
  ].join("\n"))
  const result = spawnSync("sh", ["-c", `
set -eu
${shellFunction("convert_action")}
check_full_conversion_targets() { :; }
configure_full_resources() { :; }
log_stage() { :; }
verify_private_file() { :; }
load_strict_env() { . "$1"; }
require_loaded_keys() { :; }
load_runtime_env() { LINKSENSE_VERSION=$STATE_RELEASE_VERSION; LINKSENSE_EDITION=$STATE_EDITION; }
verify_existing_volumes() { :; }
release_base() { printf https://release.example; }
fetch_manifest() {
  RELEASE_VERSION=$CONVERT_FROM_VERSION
  MANIFEST_SHA256=$STATE_MANIFEST_SHA256
}
verify_upgrade_backup() { :; }
validate_resource_budget() { :; }
check_full_cpu() { :; }
fetch_release_resources() { :; }
pull_release_images() { :; }
ensure_full_host_map_count() { :; }
check_upgrade_backup_storage() { :; }
snapshot_upgrade_configuration() { :; }
stop_upgrade_runtime() { :; }
create_upgrade_backup() {
  test "$UPGRADE_FROM_VERSION" = "$CONVERT_FROM_VERSION"
  test "$UPGRADE_PREVIOUS_TOKENIZER_REVISION" = "$CONVERT_PREVIOUS_TOKENIZER_REVISION"
  printf 'conversion backup state ready\\n'
  exit 88
}
generate_full_conversion_secrets() { :; }
write_upgrade_pending() { :; }
fail() { printf '%s\\n' "$*" >&2; exit 1; }
INSTALL_DIR=$1
LINKSENSE_PLATFORM=linux-amd64
LINKSENSE_CONVERT_TO=full
LINKSENSE_CONVERT_CHECK=false
EDITION=full
UPGRADE_PENDING_EXISTED=false
UPGRADE_PREVIOUS_TOKENIZER_REVISION=
UPGRADE_BACKUP_URI=
convert_action
`, "sh", installDirectory], { encoding: "utf8" })
  assert.equal(result.status, 88, result.stderr)
  assert.match(result.stdout, /conversion backup state ready/u)
})

function maintenanceRun(t, {
  action = "upgrade", edition = "core", runtimeEdition = edition, pending = false,
  source = "v0.3.15", target = action === "upgrade" ? "v0.3.16" : source,
  runtimeVersion = source, checkpoint = {}, changedManifest = false, settings = {}, lostVolume = false, selector = "latest",
} = {}) {
  const root = directory(t)
  const destination = action === "convert" ? (edition === "core" ? "full" : "core") : edition
  const releaseSha = "a".repeat(64)
  const targetSha = source === target && !changedManifest ? releaseSha : "b".repeat(64)
  const write = (file, values) => {
    const text = Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join("")
    writeFileSync(path.join(root, file), text, { mode: 0o600 })
    return text
  }
  const state = write("install-state.env", {
    STATE_FORMAT: 2, STATE_EDITION: edition, STATE_PLATFORM: "linux-amd64", STATE_RELEASE_VERSION: source,
    STATE_MANIFEST_SHA256: releaseSha, STATE_INSTALL_DIR: root, STATE_INSTALLED_AT: "2026-11-01T01:01:01Z",
  })
  const runtime = write(".env", { LINKSENSE_VERSION: runtimeVersion, LINKSENSE_EDITION: runtimeEdition, ...settings })
  const saved = pending && write("upgrade.pending", {
    UPGRADE_FORMAT: 1, UPGRADE_EDITION: destination, UPGRADE_PLATFORM: "linux-amd64",
    UPGRADE_FROM_VERSION: source, UPGRADE_TARGET_VERSION: target, UPGRADE_TARGET_MANIFEST_SHA256: targetSha,
    UPGRADE_BACKUP_URI: `volume://linksense-backups/postgres/linksense-preupgrade-${source}-to-${target}-20261214T000000Z.dump`,
    UPGRADE_MIGRATION_STARTED: "true", UPGRADE_STARTED_AT: "2026-12-14T00:00:00Z", ...checkpoint,
  })
  const result = spawnSync("sh", ["-s"], {
    encoding: "utf8", timeout: 10000,
    env: {
      PATH: "/usr/bin:/bin", INSTALL_DIR: root, ACTION: action, EDITION: destination,
      LINKSENSE_CONVERT_TO: destination, LINKSENSE_PLATFORM: "linux-amd64", LINKSENSE_CLI_LANGUAGE: "en-US",
      TARGET_VERSION: target, TARGET_SHA: targetSha, LOST_VOLUME: String(lostVolume), RELEASE_SELECTOR: selector,
    },
    input: `set -eu
${host}
${installer.slice(installer.indexOf("fail() {"), installer.lastIndexOf('\ncase "\${1:-}" in'))}
INSTALL_OWNER_UID=$(id -u)
UPGRADE_PENDING_EXISTED=false
trace() { echo "$*" >> "$INSTALL_DIR/trace"; }
log_stage() { :; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; }
fetch_manifest() { RELEASE_VERSION=$TARGET_VERSION; MANIFEST_SHA256=$TARGET_SHA; RESOURCE_HOST_ADAPTATION_FORMAT=1; }
release_base() { :; }
check_full_conversion_targets() { :; }
verify_existing_volumes() {
  if [ "$LOST_VOLUME" = true ] && [ -f "$INSTALL_DIR/pulled" ]; then host_fail invalid_config missing_volume; fi
}
verify_upgrade_backup() { trace backup; }
validate_resource_budget() { :; }
check_full_cpu() { :; }
fetch_release_resources() { :; }
pull_release_images() { touch "$INSTALL_DIR/pulled"; }
ensure_full_host_map_count() { :; }
check_upgrade_backup_storage() { :; }
snapshot_upgrade_configuration() { :; }
docker() { test "$*" = 'info --format {{.NCPU}}' || exit 97; echo 2; }
stop_upgrade_runtime() { trace stop; exit 88; }
write_and_activate_runtime_env() { trace write; exit 88; }
trap 'printf "%s/%s/%s\\\\n" "\${LINKSENSE_DOCLING_WORKER_CPUS:-unset}" "\${LINKSENSE_ELASTICSEARCH_MEMORY_MB:-0}" "\${LINKSENSE_KB_CHUNKING_CONCURRENCY:-8}"' EXIT
"\${ACTION}_action"`,
  })
  assert.equal(readFileSync(path.join(root, "install-state.env"), "utf8"), state)
  assert.equal(readFileSync(path.join(root, ".env"), "utf8"), runtime)
  if (saved) assert.equal(readFileSync(path.join(root, "upgrade.pending"), "utf8"), saved)
  const trace = path.join(root, "trace")
  return { ...result, trace: existsSync(trace) ? readFileSync(trace, "utf8") : "" }
}

for (const action of ["upgrade", "convert"]) {
  test(`${action} rejects edition drift but can resume after the target environment has been written`, t => {
    const drift = maintenanceRun(t, { action, runtimeEdition: "full" })
    assert.equal(drift.status, 1, drift.stderr)
    assert.equal(drift.trace, "")
    const valid = maintenanceRun(t, {
      action, pending: true, runtimeEdition: action === "convert" ? "full" : "core",
      runtimeVersion: action === "convert" ? "v0.3.15" : "v0.3.16",
    })
    assert.equal(valid.status, 88, valid.stderr)
    assert.equal(valid.trace, "backup\nstop\n")
  })
  test(`${action} rejects invalid checkpoint fields before reading a backup or stopping services`, t => {
    for (const checkpoint of [
      { UPGRADE_PENDING_EXISTED: "false" }, { UPGRADE_MIGRATION_STARTED: "maybe" },
      { UPGRADE_STARTED_AT: "invalid" }, { UPGRADE_BACKUP_SHA256: "" }, { UPGRADE_UPDATE_CHECK_DISABLED: "false" },
    ]) {
      const result = maintenanceRun(t, { action, pending: true, checkpoint })
      assert.equal(result.status, 1, JSON.stringify(checkpoint) + result.stderr)
      assert.equal(result.trace, "")
    }
  })
}

test("a pending upgrade cannot authorize a downgrade or a changed same-version manifest", t => {
  for (const options of [{ target: "v0.3.14" }, { target: "v0.3.15", changedManifest: true }, { selector: "v0.3.17" }]) {
    const result = maintenanceRun(t, { pending: true, ...options })
    assert.equal(result.status, 1, result.stderr)
    assert.equal(result.trace, "")
  }
  const matching = maintenanceRun(t, { pending: true, target: "v0.3.16", selector: "v0.3.16" })
  assert.equal(matching.status, 88, matching.stderr)
  assert.equal(matching.trace, "backup\nstop\n")
})

test("a malformed installed version cannot enter backup names or diagnostics", t => {
  const result = maintenanceRun(t, { source: "synthetic-marker" })
  assert.equal(result.status, 1, result.stderr)
  assert.equal(result.trace, "")
  assert.doesNotMatch(result.stdout + result.stderr, /synthetic-marker/u)
})

for (const action of ["upgrade", "repair"]) {
  test(`${action} rechecks volumes after a long download before downtime or configuration changes`, t => {
    const result = maintenanceRun(t, { action, lostVolume: true })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /missing_volume/u)
    assert.equal(result.trace, "")
  })
  test(`Full ${action} bounds missing Docling quotas, preserves explicit quotas and refuses host overflow`, t => {
    const legacy = maintenanceRun(t, { action, edition: "full" })
    assert.equal(legacy.status, 88, legacy.stderr)
    assert.equal(legacy.stdout.trim(), "2/0/8")
    const settings = { LINKSENSE_DOCLING_WORKER_CPUS: "1.5", LINKSENSE_KB_CHUNKING_CONCURRENCY: "3" }
    const custom = maintenanceRun(t, { action, edition: "full", settings })
    assert.equal(custom.status, 88, custom.stderr)
    assert.equal(custom.stdout.trim(), "1.5/0/3")
    const invalid = maintenanceRun(t, { action, edition: "full", settings: { LINKSENSE_DOCLING_WORKER_CPUS: "5" } })
    assert.equal(invalid.status, 1)
    assert.equal(invalid.trace, "")
  })
}

test("successful lifecycle actions preserve unrelated upgrade and conversion history", t => {
  const root = directory(t)
  const result = spawnSync("sh", ["-c", `
set -eu
${shellFunction("write_success_state")}
date() { echo 2026-12-14T00:00:00Z; }
required_volumes() { printf 'linksense-postgres\\n'; }
recorded_full_volumes() { :; }
for action in repair upgrade convert; do
  INSTALL_DIR=$1/$action
  mkdir "$INSTALL_DIR"
  ACTION=$action
  EDITION=core
  LINKSENSE_PLATFORM=linux-amd64
  RELEASE_VERSION=v0.3.16
  MANIFEST_FORMAT=2
  MANIFEST_SHA256=fixture-manifest
  HTTP_PORT=18081
  RELEASE_RESOURCE_BASE=https://release.example
  RESOURCE_COMPOSE_COMMON_SHA256=fixture-common
  RESOURCE_COMPOSE_CORE_SHA256=fixture-core
  RESOURCE_GATEWAY_SHA256=fixture-gateway
  IMAGE_LINKSENSE_API=fixture-api
  IMAGE_LINKSENSE_WEB=fixture-web
  IMAGE_LINKSENSE_MIGRATE=fixture-migrate
  IMAGE_LINKSENSE_RUNNER=fixture-runner
  IMAGE_LINKSENSE_WORKER=fixture-worker
  IMAGE_POSTGRES=fixture-postgres
  IMAGE_REDIS=fixture-redis
  IMAGE_MINIO=fixture-minio
  IMAGE_MINIO_CLIENT=fixture-minio-client
  IMAGE_BUSYBOX=fixture-busybox
  IMAGE_GATEWAY=fixture-gateway
  STATE_INSTALLED_AT=2026-12-06T00:00:00Z
  STATE_PREVIOUS_RELEASE_VERSION=v0.3.14
  STATE_LAST_UPGRADE_BACKUP_URI=volume://linksense-backups/postgres/previous-upgrade.dump
  STATE_LAST_UPGRADE_AT=2026-12-06T00:00:00Z
  STATE_PREVIOUS_EDITION=full
  STATE_LAST_CONVERSION_BACKUP_URI=volume://linksense-backups/postgres/previous-conversion.dump
  STATE_LAST_CONVERSION_AT=2026-12-06T00:00:00Z
  STATE_LAST_PORT_CHANGE_AT=2026-12-07T00:00:00Z
  STATE_FULL_VOLUME_LABELS=1
  STATE_COMMON_VOLUME_LABELS=1
  UPGRADE_FROM_VERSION=v0.3.15
  UPGRADE_BACKUP_URI=volume://linksense-backups/postgres/current-upgrade.dump
  CONVERT_FROM_EDITION=core
  write_success_state '2026-12-06T00:00:00Z'
done
`, "sh", root], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  const state = action => readFileSync(path.join(root, action, "install-state.env"), "utf8")

  const expected = {
    repair: {
      STATE_PREVIOUS_RELEASE_VERSION: "v0.3.14",
      STATE_LAST_UPGRADE_BACKUP_URI: "volume://linksense-backups/postgres/previous-upgrade.dump",
      STATE_LAST_UPGRADE_AT: "2026-12-06T00:00:00Z",
      STATE_PREVIOUS_EDITION: "full",
      STATE_LAST_CONVERSION_BACKUP_URI: "volume://linksense-backups/postgres/previous-conversion.dump",
      STATE_LAST_CONVERSION_AT: "2026-12-06T00:00:00Z",
    },
    upgrade: {
      STATE_PREVIOUS_RELEASE_VERSION: "v0.3.15",
      STATE_LAST_UPGRADE_BACKUP_URI: "volume://linksense-backups/postgres/current-upgrade.dump",
      STATE_PREVIOUS_EDITION: "full",
      STATE_LAST_CONVERSION_BACKUP_URI: "volume://linksense-backups/postgres/previous-conversion.dump",
      STATE_LAST_CONVERSION_AT: "2026-12-06T00:00:00Z",
    },
    convert: {
      STATE_PREVIOUS_RELEASE_VERSION: "v0.3.14",
      STATE_LAST_UPGRADE_BACKUP_URI: "volume://linksense-backups/postgres/previous-upgrade.dump",
      STATE_LAST_UPGRADE_AT: "2026-12-06T00:00:00Z",
      STATE_PREVIOUS_EDITION: "core",
      STATE_LAST_CONVERSION_BACKUP_URI: "volume://linksense-backups/postgres/current-upgrade.dump",
    },
  }
  for (const [action, fields] of Object.entries(expected)) {
    const contents = state(action)
    const keys = contents.trim().split("\n").map(line => line.split("=")[0])
    assert.equal(new Set(keys).size, keys.length, `${action}: duplicate state key`)
    for (const [key, value] of Object.entries(fields)) {
      assert.match(contents, new RegExp(`^${key}=${value.replaceAll(".", "\\.")}$`, "mu"), `${action}: ${key}`)
    }
    assert.match(contents, /^STATE_LAST_PORT_CHANGE_AT=2026-12-07T00:00:00Z$/mu, `${action}: port change history`)
    assert.match(contents, /^STATE_FULL_VOLUME_LABELS=1$/mu, `${action}: volume ownership`)
    assert.match(contents, /^STATE_COMMON_VOLUME_LABELS=1$/mu, `${action}: common volume ownership`)
  }
  assert.match(state("upgrade"), /^STATE_LAST_UPGRADE_AT=2026-12-14T00:00:00Z$/mu)
  assert.match(state("convert"), /^STATE_LAST_CONVERSION_AT=2026-12-14T00:00:00Z$/mu)
})

test("a failed run prints the next step for its action", () => {
  const onExit = shellFunction("on_exit")
  for (const [action, key] of [
    ["install", "stage_hint_install"],
    ["repair", "stage_hint_repair"],
    ["upgrade", "stage_hint_upgrade"],
    ["convert", "stage_hint_convert"],
  ]) {
    const result = spawnSync("sh", ["-c", `
set -u
${onExit}
host_text() { printf '%s|%s\\n' "$1" "$2"; }
restore_pre_migration_upgrade() { :; }
cleanup() { :; }
PROGRAM=test
ACTION=$1
LAST_STAGE='Stage 4/7: pull immutable container images.'
INSTALL_STARTED_EPOCH=
DIAGNOSTICS_READY=false
UPGRADE_MIGRATION_STARTED=false
UPGRADE_BACKUP_URI=
false
on_exit
`, "sh", action], { encoding: "utf8" })
    assert.equal(result.status, 1)
    assert.match(result.stderr, new RegExp(`${key}\\|Stage 4/7`, "u"))
  }
})

for (const scenario of [
  { action: "repair", target: "core", installed: "core", parked: true },
  { action: "upgrade", target: "core", installed: "core", parked: true },
  { action: "convert", target: "core", installed: "full", parked: true },
  { action: "convert", target: "full", installed: "core", parked: true, missing: "linksense-elasticsearch" },
  { action: "convert", target: "full", installed: "core", parked: true, missing: "linksense-tokenizer" },
  { action: "convert", target: "full", installed: "core", parked: true, missing: "linksense-elasticsearch", afterPreflight: true },
  { action: "convert", target: "full", installed: "core", parked: false },
]) {
  const { action, installed, target, parked, missing, afterPreflight } = scenario
  test(`${action} ${installed} to ${target} ${missing ? `refuses to replace recorded ${missing}${afterPreflight ? " after preflight" : ""}` : parked ? "retains the Full volumes in trusted state" : "creates volumes on first promotion"}`, t => {
    const root = directory(t)
    const functions = ["required_volumes", "required_networks", "verify_existing_volumes", "create_install_volumes", "write_success_state", "fail",
      "check_install_volume", "common_data_volumes", "check_common_volumes", "check_full_bindings", "check_full_users",
      "host_check_data_volume", "host_installation_id", "host_sha256", "host_fail", "host_text"]
    for (const optional of ["full_data_volumes", "recorded_full_volumes", "full_volume_was_installed"]) {
      if (installer.includes(`\n${optional}() {\n`)) functions.push(optional)
    }
    const commonVolumes = "linksense-postgres,linksense-redis,linksense-minio,linksense-user-data,linksense-backups"
    const fullVolumes = "linksense-elasticsearch,linksense-tokenizer"
    const result = spawnSync("sh", ["-c", `
set -eu
${functions.map(shellFunction).join("\n")}
docker() {
  case "$1:$2" in
    volume:ls)
      if [ "$FIRST_PROMOTION" = true ]; then
        if [ -f "$INSTALL_DIR/created" ]; then cat "$INSTALL_DIR/created"; fi
      else
        full_data_volumes | grep -Fxv "$MISSING_VOLUME"
      fi ;;
    volume:inspect)
      if [ "$3" = --format ]; then
        [ "$5" != "$MISSING_VOLUME" ] || return 1
        printf '%s:local:null:linksense-production:critical:%s:%s::\\n' "$5" "\${5#linksense-}" "$(host_installation_id "$STATE_INSTALLED_AT")"
        return
      fi
      case "$3" in linksense-elasticsearch|linksense-tokenizer) [ "$3" != "$MISSING_VOLUME" ] || return 1 ;; esac
      if [ "$FIRST_PROMOTION" = true ]; then
        case "$3" in linksense-elasticsearch|linksense-tokenizer) return 1 ;; esac
      fi ;;
    volume:create) for vol do :; done; printf '%s\\n' "$vol" >> "$INSTALL_DIR/created" ;;
    ps:*) : ;;
    *) return 91 ;;
  esac
}
validate_managed_volume() { :; }
INSTALL_DIR=$1
ACTION=$2
STATE_EDITION=$3
STATE_INSTALLED_AT=2026-12-06T00:00:00Z
STATE_DATA_VOLUMES=$4
EDITION=$STATE_EDITION
MISSING_VOLUME=$5
FIRST_PROMOTION=$6
LINKSENSE_CONVERT_TO=$8
if [ "$7" = true ]; then MISSING_VOLUME=; fi
verify_existing_volumes
touch "$INSTALL_DIR/preflight-passed"
EDITION=$8
MISSING_VOLUME=$5
if [ "$ACTION:$EDITION" = convert:full ]; then create_install_volumes; fi
LINKSENSE_PLATFORM=linux-amd64
HTTP_PORT=18081
RELEASE_VERSION=v0.3.15
RELEASE_RESOURCE_BASE=
MANIFEST_FORMAT=2
MANIFEST_SHA256=fixture-manifest
RESOURCE_COMPOSE_CORE_SHA256=fixture-core
RESOURCE_COMPOSE_FULL_SHA256=fixture-full
RESOURCE_COMPOSE_COMMON_SHA256=fixture-common
RESOURCE_GATEWAY_SHA256=fixture-gateway
IMAGE_LINKSENSE_API=fixture-api IMAGE_LINKSENSE_WEB=fixture-web IMAGE_LINKSENSE_MIGRATE=fixture-migrate
IMAGE_LINKSENSE_RUNNER=fixture-runner IMAGE_LINKSENSE_WORKER=fixture-worker IMAGE_POSTGRES=fixture-postgres
IMAGE_REDIS=fixture-redis IMAGE_MINIO=fixture-minio IMAGE_MINIO_CLIENT=fixture-minio-client
IMAGE_BUSYBOX=fixture-busybox IMAGE_GATEWAY=fixture-gateway
IMAGE_ELASTICSEARCH=fixture-elasticsearch IMAGE_DOCLING=fixture-docling TOKENIZER_REVISION=fixture-tokenizer
UPGRADE_FROM_VERSION=v0.3.14
UPGRADE_BACKUP_URI=
CONVERT_FROM_EDITION=$STATE_EDITION
write_success_state '2026-12-06T00:00:00Z'
`, "sh", root, action, installed, parked ? `${commonVolumes},${fullVolumes}` : commonVolumes,
      missing ?? "", String(!parked), String(Boolean(afterPreflight)), target], { encoding: "utf8" })
    assert.equal(result.status, missing ? 1 : 0, result.stderr)
    assert.equal(existsSync(path.join(root, "preflight-passed")), !missing || Boolean(afterPreflight))
    const created = path.join(root, "created")
    const state = path.join(root, "install-state.env")
    if (missing) {
      assert.ok(result.stderr.includes(missing), result.stderr)
      assert.equal(existsSync(created), false)
      assert.equal(existsSync(state), false)
      return
    }
    assert.ok(readFileSync(state, "utf8").includes(`STATE_DATA_VOLUMES=${commonVolumes},${fullVolumes}\n`))
    assert.equal(readFileSync(state, "utf8").includes("STATE_FULL_VOLUME_LABELS=1\n"), !parked)
    if (parked) assert.equal(existsSync(created), false)
    else assert.equal(readFileSync(created, "utf8"), fullVolumes.replace(",", "\n") + "\n")
  })
}

for (const [state, removed] of [
  ["linksense-knowledge-internal:linksense:knowledge-internal:0", true],
  ["linksense-knowledge-internal:linksense:knowledge-internal:1", false],
  ["linksense-knowledge-internal:another-project:knowledge-internal:0", false],
  ["linksense-knowledge-internal:linksense:unrelated:0", false],
  ["", false],
]) {
  test(`knowledge network cleanup ${removed ? "removes" : "preserves"} ${state || "an absent network"}`, t => {
    const root = directory(t)
    const result = spawnSync("sh", ["-c", `
set -eu
${shellFunction("remove_empty_knowledge_network")}
docker() {
  case "$1:$2" in
    network:ls)
      [ "$*" = 'network ls --no-trunc --filter name=^linksense-knowledge-internal$ --format {{.ID}}' ] || return 91
      [ -z "$NETWORK_STATE" ] || printf 'fixture-network-id\\n' ;;
    network:inspect)
      [ "$5" = fixture-network-id ] || return 92
      printf '%s\\n' "$NETWORK_STATE" ;;
    network:rm)
      [ "$3" = fixture-network-id ] || return 93
      touch "$TRACE" ;;
    *) return 94 ;;
  esac
}
NETWORK_STATE=$1
TRACE=$2
COMPOSE_PROJECT_NAME=linksense
remove_empty_knowledge_network
`, "sh", state, path.join(root, "removed")], { encoding: "utf8" })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(existsSync(path.join(root, "removed")), removed)
  })
}

for (const recovery of [
  { source: "core", target: "full" },
  { source: "full", target: "core" },
  { source: "core", target: "full", failure: "activation" },
  { source: "core", target: "full", failure: "readiness" },
  { source: "core", target: "core", legacy: true },
  { source: "core", target: "core", drained: true, failure: "readiness" },
  { source: "core", target: "core", drained: true, cpuChange: true },
]) {
  test(`pre-migration recovery from ${recovery.target} to ${recovery.source}${recovery.legacy ? " with a legacy environment" : ""}${recovery.drained ? " before the pending checkpoint" : ""}${recovery.failure ? ` handles ${recovery.failure} failure` : ""}`, t => {
    const root = directory(t)
    const previous = path.join(root, "previous")
    mkdirSync(previous)
    const pending = path.join(root, "upgrade.pending")
    const sourceEnv = [
      `LINKSENSE_EDITION=${recovery.source}`,
      `LINKSENSE_VERSION=${recovery.legacy ? "v0.1.0" : "v0.3.15"}`,
      "LINKSENSE_API_IMAGE=fixture-source-api",
      ...(!recovery.legacy ? ["LINKSENSE_CPU_QUOTA_MODE=strict"] : []),
      "",
    ].join("\n")
    const targetEnv = `LINKSENSE_EDITION=${recovery.target}\nLINKSENSE_API_IMAGE=fixture-target-api\nLINKSENSE_CPU_QUOTA_MODE=compatible\n`
    writeFileSync(path.join(previous, ".env"), sourceEnv)
    writeFileSync(path.join(root, ".env"), recovery.drained ? sourceEnv : targetEnv)
    const functions = ["on_exit", "restore_pre_migration_upgrade", "release_image_keys", "activate_release_services", "load_strict_env", "read_key", "fail"]
    if (installer.includes("\nremove_empty_knowledge_network() {\n")) functions.push("remove_empty_knowledge_network")
    if (!recovery.drained) writeFileSync(pending, "UPGRADE_MIGRATION_STARTED=false\n")
    const result = spawnSync("sh", ["-c", `
set -eu
${functions.map(shellFunction).join("\n")}
host_text() { printf '%s\\n' "$*"; }
host_check_project_directory() { :; }
cleanup() { :; }
compose() {
  case "$*" in
    'up -d --remove-orphans')
      resolved_edition=\${LINKSENSE_EDITION:-$(read_key "$INSTALL_DIR/.env" LINKSENSE_EDITION)}
      resolved_image=\${LINKSENSE_API_IMAGE:-$(read_key "$INSTALL_DIR/.env" LINKSENSE_API_IMAGE)}
      printf '%s/%s/%s/%s\\n' "$EDITION" "$resolved_edition" "$resolved_image" "\${LINKSENSE_CPU_QUOTA_MODE:-strict}" > "$INSTALL_DIR/activation"
      [ "$RECOVERY_FAILURE" != activation ] ;;
    'up -d --no-deps --force-recreate gateway') : ;;
    *) return 1 ;;
  esac
}
wait_for_health() {
  printf 'checked\\n' > "$INSTALL_DIR/readiness"
  [ "$RECOVERY_FAILURE" != readiness ] || exit 31
}
docker() { [ "$*" = 'network ls --no-trunc --filter name=^linksense-knowledge-internal$ --format {{.ID}}' ]; }
PROGRAM=test
ACTION=$1
EDITION=$2
UPGRADE_PREVIOUS_EDITION=$3
INSTALL_DIR=$4
UPGRADE_PREVIOUS_DIR=$INSTALL_DIR/previous
UPGRADE_PREVIOUS_TOKENIZER_REVISION=
UPGRADE_RUNTIME_STOPPED=true
UPGRADE_CONFIG_CHANGED=$5
UPGRADE_PENDING_EXISTED=false
UPGRADE_MIGRATION_STARTED=false
UPGRADE_BACKUP_URI=$6
UPGRADE_BACKUP_VERIFIED=${String(!recovery.drained)}
RECOVERY_FAILURE=$7
LAST_STAGE=configuration
DIAGNOSTICS_READY=false
INSTALL_STARTED_EPOCH=
load_strict_env "$INSTALL_DIR/.env" runtime
${recovery.cpuChange ? "export LINKSENSE_CPU_QUOTA_MODE=compatible" : ""}
trap on_exit EXIT
exit 47
`, "sh", recovery.legacy || recovery.drained ? "upgrade" : "convert", recovery.target, recovery.source,
      root, String(!recovery.drained), recovery.drained ? "" : "volume://linksense-backups/postgres/fixture.dump",
      recovery.failure ?? ""], { encoding: "utf8" })
    assert.equal(result.status, 47, result.stderr)
    assert.equal(readFileSync(path.join(root, ".env"), "utf8"), sourceEnv)
    assert.equal(readFileSync(path.join(root, "activation"), "utf8").trim(), `${recovery.source}/${recovery.source}/fixture-source-api/strict`)
    assert.equal(existsSync(path.join(root, "readiness")), recovery.failure !== "activation")
    assert.equal(existsSync(pending), Boolean(recovery.failure && !recovery.drained))
    if (recovery.failure) {
      assert.match(result.stderr, /rollback_failed/u)
      assert.doesNotMatch(result.stderr, /configuration was restored/u)
    } else {
      assert.match(result.stderr, /configuration was restored/u)
    }
    if (!recovery.drained) assert.match(result.stderr, /volume:\/\/linksense-backups\/postgres\/fixture\.dump/u)
  })
}

for (const linkedPath of ["bin", "bin/upgrade.sh"]) {
  test(`upgrade configuration snapshot refuses a symbolic link at ${linkedPath}`, t => {
    const root = directory(t)
    const installDir = path.join(root, "install")
    const link = path.join(installDir, linkedPath)
    const target = path.join(root, "original")
    mkdirSync(path.dirname(link), { recursive: true })
    if (linkedPath === "bin") mkdirSync(target)
    const script = linkedPath === "bin" ? path.join(target, "upgrade.sh") : target
    writeFileSync(script, "original management script\n", { mode: 0o600 })
    symlinkSync(target, link)

    const result = spawnSync("sh", ["-c", `
set -eu
${["snapshot_upgrade_configuration", "management_script_paths", "upgrade_management_paths_safe", "host_fail", "host_text"].map(shellFunction).join("\n")}
ACTION=upgrade
EDITION=core
INSTALL_DIR=$1
TMP_ROOT=$2
snapshot_upgrade_configuration
`, "sh", installDir, root], { encoding: "utf8" })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /\[LS_HOST_invalid_config\]/u)
    assert.equal(existsSync(path.join(root, "previous")), false)
    assert.equal(readlinkSync(link), target)
    assert.equal(readFileSync(script, "utf8"), "original management script\n")
    assert.equal(statSync(script).mode & 0o777, 0o600)
  })
}

for (const [action, failure] of [
  ["upgrade", "minio-init"],
  ["convert", "minio-init"],
  ["upgrade", "migrate"],
]) {
  test(`${action} keeps management scripts bound to the installed configuration after ${failure} fails`, t => {
    const root = directory(t)
    const installDir = path.join(root, "install")
    const bin = path.join(installDir, "bin")
    const tmp = path.join(root, "temporary")
    const resources = path.join(tmp, "resources")
    mkdirSync(bin, { recursive: true })
    mkdirSync(resources, { recursive: true })

    const version = "v0.3.15"
    const sourceVersion = action === "upgrade" ? "v0.3.14" : version
    const targetEdition = action === "upgrade" ? "core" : "full"
    const targetRepair = `repair-${targetEdition}.sh`
    const sourceScripts = ["linksense-cli.sh", "repair-core.sh", "upgrade.sh", ...(action === "convert" ? ["convert.sh"] : [])]
    const targetScripts = ["linksense-cli.sh", targetRepair, "upgrade.sh", "convert.sh"]
    const sha256 = contents => createHash("sha256").update(contents).digest("hex")
    const script = (release, name) => `#!/bin/sh\nprintf '%s\\n' '${release} ${name}'\n`
    const manifest = release => `RELEASE_VERSION=${release}\n` + Object.entries({
      CLI: "linksense-cli.sh", REPAIR_CORE: "repair-core.sh", REPAIR_FULL: "repair-full.sh",
      UPGRADE: "upgrade.sh", ...(release === version ? { CONVERT: "convert.sh" } : {}),
    }).map(([role, name]) => `RESOURCE_${role}_SHA256=${sha256(script(release, name))}\n`).join("")
    const sourceManifest = manifest(sourceVersion)
    const targetManifest = manifest(version)
    const sourceSha = sha256(sourceManifest)
    const targetSha = sha256(targetManifest)
    const sourceState = `STATE_FORMAT=2\nSTATE_EDITION=core\nSTATE_PLATFORM=linux-amd64\nSTATE_RELEASE_VERSION=${sourceVersion}\nSTATE_MANIFEST_SHA256=${sourceSha}\nSTATE_INSTALL_DIR=${installDir}\nSTATE_INSTALLED_AT=2026-12-06T00:00:00Z\n`
    const environment = (edition, release) => `LINKSENSE_EDITION=${edition}\nLINKSENSE_VERSION=${release}\n`
    const writeScript = (name, contents, mode) => {
      writeFileSync(path.join(bin, name), contents)
      chmodSync(path.join(bin, name), mode)
    }
    for (const name of sourceScripts) writeScript(name, script(sourceVersion, name), 0o750)
    writeScript("keep-local", "local file\n", 0o600)
    for (const name of targetScripts) writeFileSync(path.join(resources, name), script(version, name))
    for (const name of [
      "LICENSE", "LICENSE-EXCEPTIONS.md", "ATTRIBUTION.md", "TRADEMARK.md", "NOTICE",
      "THIRD-PARTY-NOTICES.md", "compose.common.yml", `compose.${targetEdition}.yml`, "gateway.conf.template",
    ]) writeFileSync(path.join(resources, name), `target ${name}\n`)
    writeFileSync(path.join(installDir, ".env"), environment("core", sourceVersion), { mode: 0o600 })
    writeFileSync(path.join(installDir, "install-state.env"), sourceState, { mode: 0o600 })
    writeFileSync(path.join(installDir, "release-manifest.env"), sourceManifest)
    writeFileSync(path.join(installDir, "release-manifest.env.sha256"), `${sourceSha}  release-manifest.env\n`)
    writeFileSync(path.join(tmp, "release-manifest.env"), targetManifest)
    writeFileSync(path.join(tmp, "target.env"), environment(targetEdition, version))

    const result = spawnSync("sh", ["-c", `
set -eu
${["on_exit", "restore_pre_migration_upgrade", "snapshot_upgrade_configuration", "upgrade_management_paths_safe", "management_script_paths", "load_strict_env",
  "require_loaded_keys", "verify_private_file", "file_owner_uid", "file_mode", "fail", "version_ge",
  "upgrade_action", "convert_action", "install_resources", "write_upgrade_pending",
  "activate_release_services", "remove_empty_knowledge_network"].map(shellFunction).join("\n")}
host_check_project_directory() { :; }
INSTALL_OWNER_UID=$(id -u)
EDITION=$FIXTURE_EDITION
LINKSENSE_CONVERT_TO=$FIXTURE_EDITION
LINKSENSE_CONVERT_CHECK=false
LINKSENSE_PLATFORM=linux-amd64
UPGRADE_RUNTIME_STOPPED=false
UPGRADE_PENDING_EXISTED=false
UPGRADE_CONFIG_CHANGED=false
UPGRADE_MIGRATION_STARTED=false
UPGRADE_BACKUP_URI=
INSTALL_STARTED_EPOCH=
DIAGNOSTICS_READY=false
PROGRAM=test
log_stage() { LAST_STAGE=$1; }
log() { :; }
host_text() { printf '%s\\n' "$*"; }
cleanup() { :; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; }
release_base() { printf 'https://release.example'; }
fetch_manifest() { RELEASE_VERSION=v0.3.15; MANIFEST_SHA256=$FIXTURE_TARGET_SHA; }
${["verify_existing_volumes", "check_full_conversion_targets", "configure_full_resources", "validate_resource_budget", "check_full_cpu", "fetch_release_resources",
  "pull_release_images", "ensure_full_host_map_count", "check_upgrade_backup_storage", "generate_full_conversion_secrets",
  "create_install_volumes", "publish_tokenizer"].map(name => `${name}() { :; }`).join("\n")}
stop_upgrade_runtime() { UPGRADE_RUNTIME_STOPPED=true; }
create_upgrade_backup() { UPGRADE_BACKUP_URI=volume://linksense-backups/postgres/fixture.dump; UPGRADE_BACKUP_SHA256=$FIXTURE_TARGET_SHA; UPGRADE_BACKUP_VERIFIED=true; }
write_and_activate_runtime_env() {
  cp "$TMP_ROOT/target.env" "$INSTALL_DIR/.env"
  load_runtime_env
}
compose() {
  case "$*" in
    'config --quiet'|'up -d postgres redis minio'|'up -d --remove-orphans'|'up -d --no-deps --force-recreate gateway') : ;;
    'run --rm minio-init')
      cmp "$TMP_ROOT/release-manifest.env" "$INSTALL_DIR/release-manifest.env"
      for entry in linksense-cli.sh "repair-$EDITION.sh" upgrade.sh convert.sh; do
        cmp "$TMP_ROOT/resources/$entry" "$INSTALL_DIR/bin/$entry"
      done
      if [ "$ACTION" = convert ]; then
        test "$(file_mode "$INSTALL_DIR/bin/convert.sh")" = 750
      fi
      if [ "$FIXTURE_FAILURE" = minio-init ]; then return 47; fi ;;
    'run --rm migrate') return 47 ;;
    *) return 1 ;;
  esac
}
wait_for_health() {
  test -f "$INSTALL_DIR/upgrade.pending" || return 1
  touch "$INSTALL_DIR/readiness"
}
docker() { [ "$*" = 'network ls --no-trunc --filter name=^linksense-knowledge-internal$ --format {{.ID}}' ]; }
trap on_exit EXIT
"\${ACTION}_action"
`, "sh"], {
      encoding: "utf8",
      env: { ...process.env, ACTION: action, INSTALL_DIR: installDir, TMP_ROOT: tmp, FIXTURE_EDITION: targetEdition,
        FIXTURE_FAILURE: failure, FIXTURE_TARGET_SHA: targetSha },
    })
    assert.equal(result.status, 47, result.stderr)
    const rolledBack = failure === "minio-init"
    assert.equal(readFileSync(path.join(installDir, "install-state.env"), "utf8"), sourceState)
    assert.equal(readFileSync(path.join(installDir, ".env"), "utf8"), rolledBack ? environment("core", sourceVersion) : environment(targetEdition, version))
    assert.equal(readFileSync(path.join(installDir, "release-manifest.env"), "utf8"), rolledBack ? sourceManifest : targetManifest)
    assert.equal(readFileSync(path.join(installDir, "release-manifest.env.sha256"), "utf8"), `${rolledBack ? sourceSha : targetSha}  release-manifest.env\n`)
    const pending = path.join(installDir, "upgrade.pending")
    if (rolledBack) {
      assert.match(result.stderr, /configuration was restored/u)
      assert.equal(existsSync(pending), false)
    } else {
      assert.match(readFileSync(pending, "utf8"), /^UPGRADE_MIGRATION_STARTED=true$/mu)
      assert.match(result.stderr, /did not automatically roll back/u)
    }
    assert.equal(existsSync(path.join(installDir, "readiness")), rolledBack)
    const expectedScripts = rolledBack ? sourceScripts : targetScripts
    for (const name of new Set([...sourceScripts, ...targetScripts])) {
      const file = path.join(bin, name)
      if (expectedScripts.includes(name)) {
        assert.equal(readFileSync(file, "utf8"), script(rolledBack ? sourceVersion : version, name), name)
        assert.equal(statSync(file).mode & 0o777, rolledBack ? 0o750 : 0o755, name)
      } else assert.equal(existsSync(file), false, name)
    }
    assert.equal(readFileSync(path.join(bin, "keep-local"), "utf8"), "local file\n")
    assert.equal(statSync(path.join(bin, "keep-local")).mode & 0o777, 0o600)
  })
}

test("repair refuses to replace the state of a pending release operation", t => {
  const root = directory(t)
  const pending = path.join(root, "upgrade.pending")
  const pendingContents = "UPGRADE_EDITION=full\nUPGRADE_MIGRATION_STARTED=false\n"
  writeFileSync(pending, pendingContents)
  writeFileSync(path.join(root, "install-state.env"), [
    "STATE_FORMAT=2",
    "STATE_EDITION=core",
    "STATE_PLATFORM=linux-amd64",
    "STATE_RELEASE_VERSION=v0.3.15",
    `STATE_MANIFEST_SHA256=${"a".repeat(64)}`,
    `STATE_INSTALL_DIR=${root}`,
    "STATE_INSTALLED_AT=2026-12-06T00:00:00Z",
    "",
  ].join("\n"))
  const result = spawnSync("sh", ["-c", `
set -eu
${["repair_action", "load_strict_env", "require_loaded_keys", "fail"].map(shellFunction).join("\n")}
log_stage() { :; }
verify_private_file() { :; }
host_text() { printf '%s\\n' "$*"; }
load_runtime_env() { exit 88; }
EDITION=core
LINKSENSE_PLATFORM=linux-amd64
INSTALL_DIR=$1
repair_action
`, "sh", root], { encoding: "utf8" })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /operation_pending/u)
  assert.equal(readFileSync(pending, "utf8"), pendingContents)
})

for (const operation of ["start", "upgrade", "rollback"]) {
  for (const refreshFails of operation === "rollback" ? [false] : [false, true]) {
    test(`${operation} ${refreshFails ? "fails when the gateway cannot refresh" : "refreshes gateway routing after replacing the Web container"}`, t => {
      const root = directory(t)
      writeFileSync(path.join(root, "web"), "old-web-ip\n")
      writeFileSync(path.join(root, "gateway"), "old-web-ip\n")
      writeFileSync(path.join(root, ".env"), "LINKSENSE_EDITION=core\n", { mode: 0o600 })
      const helper = shellFunction("activate_release_services")
      const upgrade = shellFunction("upgrade_action")
      const activation = upgrade.slice(upgrade.indexOf('  log_stage "Stage 7/9:'), upgrade.indexOf('  log_stage "Stage 8/9:'))
      let action = activation
      if (operation === "start") action = "start_stack"
      if (operation === "rollback") action = "restore_pre_migration_upgrade"
      const result = spawnSync("sh", ["-c", `
set -eu
${helper}
${shellFunction("start_stack")}
prepare_harness_world() { :; }
host_check_project_directory() { :; }
${shellFunction("restore_pre_migration_upgrade")}
${shellFunction("load_strict_env")}
EDITION=core
compose() {
  printf '%s\\n' "$*" >> "$DIR/calls"
  case "$*" in
    'up -d --remove-orphans') echo replacement-web-ip > "$DIR/web" ;;
    'up -d --no-deps --force-recreate gateway')
      [ "$REFRESH_FAILS" = false ] || return 1
      cp "$DIR/web" "$DIR/gateway" ;;
  esac
}
log_stage() { :; }
write_and_activate_runtime_env() { :; }
install_resources() { :; }
publish_tokenizer() { :; }
write_upgrade_pending() { :; }
wait_for_health() { :; }
ACTION=upgrade
UPGRADE_RUNTIME_STOPPED=true
UPGRADE_MIGRATION_STARTED=false
UPGRADE_PENDING_EXISTED=false
UPGRADE_CONFIG_CHANGED=false
UPGRADE_PREVIOUS_DIR=
UPGRADE_BACKUP_URI=
INSTALL_DIR=$DIR
${action}
echo complete > "$DIR/completed"
`, "sh"], { encoding: "utf8", env: { ...process.env, DIR: root, REFRESH_FAILS: String(refreshFails) } })
      assert.equal(result.status, refreshFails ? 1 : 0, result.stderr)
      if (refreshFails) assert.throws(() => readFileSync(path.join(root, "completed")), { code: "ENOENT" })
      else assert.equal(readFileSync(path.join(root, "gateway"), "utf8"), readFileSync(path.join(root, "web"), "utf8"))
      const calls = readFileSync(path.join(root, "calls"), "utf8")
      assert.match(calls, /up -d --remove-orphans\nup -d --no-deps --force-recreate gateway/u)
      assert.doesNotMatch(calls, /down|prune|volume rm/u)
      if (operation === "start") {
        assert.equal(calls, "up -d --remove-orphans\nup -d --no-deps --force-recreate gateway\n")
      }
    })
  }
}

for (const scenario of [
  { name: "accepts all x86-64-v2 features", flags: x86V2Flags },
  { name: "accepts the SSE3 alias", flags: x86V2Flags.replace("pni", "sse3") },
  ...["cx16", "lahf_lm", "pni", "popcnt", "ssse3", "sse4_1", "sse4_2"].map(feature => ({
    name: `rejects missing ${feature}`,
    flags: x86V2Flags.split(" ").filter(flag => flag !== feature).join(" "),
    missing: feature === "pni" ? "sse3" : feature,
  })),
  { name: "rejects partial feature-name matches", flags: x86V2Flags.replace("popcnt", "popcnt_extra"), missing: "popcnt" },
  { name: "checks every virtual CPU", flags: x86V2Flags, secondFlags: x86V2Flags.replace("popcnt", ""), missing: "popcnt" },
  { name: "rejects an unreadable feature set", flags: null, probeFailed: true },
  { name: "reports Docker failures separately", flags: x86V2Flags, dockerExit: 125, probeFailed: true },
  { name: "does not check Core on amd64", edition: "core", skip: true },
  { name: "does not check Full on ARM64", platform: "linux-arm64", skip: true },
  { name: "does not check Core on ARM64", edition: "core", platform: "linux-arm64", skip: true },
]) {
  test(`Full CPU preflight ${scenario.name}`, t => {
    const root = directory(t)
    const trace = path.join(root, "docker.trace")
    const fixture = path.join(root, "cpuinfo")
    const records = ["processor : 0"]
    if (scenario.flags !== null) records.push(`flags : ${scenario.flags ?? x86V2Flags}`)
    if (scenario.secondFlags) records.push("processor : 1", `flags : ${scenario.secondFlags}`)
    writeFileSync(fixture, `${records.join("\n")}\n`)
    const result = spawnSync("sh", ["-c", `
set -eu
${shellFunction("fail")}
${shellFunction("check_full_cpu")}
${cpuDockerStub}
pull_image() { test "$1" = IMAGE_BUSYBOX; HOST_PULLED_IMAGE=$IMAGE_BUSYBOX; }
log() { :; }
EDITION=$1
LINKSENSE_PLATFORM=$2
IMAGE_BUSYBOX=fixture-busybox
check_full_cpu
`, "sh", scenario.edition ?? "full", scenario.platform ?? "linux-amd64"], {
      encoding: "utf8",
      env: { ...process.env, CPU_TRACE: trace, CPU_FIXTURE: fixture, CPU_DOCKER_EXIT: String(scenario.dockerExit ?? 0) },
    })
    assert.equal(result.status, scenario.missing || scenario.probeFailed ? 1 : 0, result.stderr)
    if (scenario.skip) {
      assert.throws(() => readFileSync(trace), { code: "ENOENT" })
    } else {
      const recorded = readFileSync(trace, "utf8")
      assert.match(recorded, /^run\n--pull=never\n--rm\n--network\nnone\n--read-only\n--cap-drop\nALL\n--security-opt\nno-new-privileges\n--entrypoint\nawk\nfixture-busybox\n/u)
      assert.match(recorded, /\n\/proc\/cpuinfo\n$/u)
      if (scenario.probeFailed) {
        assert.match(result.stderr, /Could not check CPU features inside Docker Engine/u)
        assert.doesNotMatch(result.stderr, /Missing CPU features/u)
      } else if (scenario.missing) {
        assert.match(result.stderr, /Full on linux\/amd64 requires x86-64-v2/u)
        assert.ok(result.stderr.includes(scenario.missing), result.stderr)
        assert.match(result.stderr, /Shut down.*VM.*host-passthrough/u)
        assert.match(result.stderr, /x86-64-v2-AES/u)
      }
    }
  })
}

for (const scenario of [
  { action: "install", format: 2, version: "v0.3.7" },
  { action: "repair", format: 2, version: "v0.3.7" },
  { action: "upgrade", format: 2, version: "v0.3.7" },
  { action: "upgrade", format: 1, version: "v0.1.0" },
]) {
  for (const supported of [false, true]) {
    test(`Full ${scenario.action} with state format ${scenario.format} ${supported ? "continues" : "stops before configuration changes"} after the CPU check`, t => {
      const root = directory(t)
      const installDirectory = path.join(root, "install")
      const stateFile = path.join(installDirectory, "install-state.env")
      const envFile = path.join(installDirectory, ".env")
      const state = [
        `STATE_FORMAT=${scenario.format}`,
        "STATE_EDITION=full",
        scenario.format === 2 ? "STATE_PLATFORM=linux-amd64" : null,
        `STATE_RELEASE_VERSION=${scenario.version}`,
        `STATE_MANIFEST_SHA256=${"a".repeat(64)}`,
        `STATE_INSTALL_DIR=${installDirectory}`,
        "STATE_INSTALLED_AT=2026-01-01T00:00:00Z",
        "",
      ].filter(line => line !== null).join("\n")
      const environment = `LINKSENSE_EDITION=full\nLINKSENSE_VERSION=${scenario.version}\n`
      if (scenario.action !== "install") {
        mkdirSync(installDirectory)
        writeFileSync(stateFile, state)
        writeFileSync(envFile, environment)
      }
      const fixture = path.join(root, "cpuinfo")
      writeFileSync(fixture, `flags : ${supported ? x86V2Flags : "fpu sse sse2"}\n`)
      const mainPosition = installer.lastIndexOf('\nif [ "$ACTION" = install ]; then')
      assert.ok(mainPosition > 0)
      const main = installer.slice(mainPosition)
      const result = spawnSync("sh", ["-c", `
set -eu
${["fail", "select_pending_release", "check_full_cpu", "load_strict_env", "require_loaded_keys", "version_ge", "repair_action", "upgrade_action"].map(shellFunction).join("\n")}
${cpuDockerStub}
pull_image() { test "$1" = IMAGE_BUSYBOX; HOST_PULLED_IMAGE=$IMAGE_BUSYBOX; }
log() { :; }
log_stage() { :; }
print_stage_timings() { :; }
write_stage_timings() { :; }
verify_private_file() { :; }
verify_existing_volumes() { :; }
validate_resource_budget() { :; }
load_runtime_env() { LINKSENSE_VERSION=$FIXTURE_VERSION; LINKSENSE_EDITION=full; }
release_base() { printf https://release.example; }
fetch_manifest() {
  RELEASE_VERSION=$FIXTURE_TARGET_VERSION
  MANIFEST_SHA256=$FIXTURE_MANIFEST_SHA
  IMAGE_BUSYBOX=fixture-busybox
}
fetch_release_resources() { printf 'release resources reached\\n'; exit 88; }
install_action() { printf 'installation changes reached\\n'; exit 88; }
EDITION=full
LINKSENSE_PLATFORM=linux-amd64
ACTION=$1
INSTALL_DIR=$2
UPGRADE_PENDING_EXISTED=false
${main}
`, "sh", scenario.action, installDirectory], {
        encoding: "utf8",
        env: {
          ...process.env,
          CPU_TRACE: path.join(root, "docker.trace"), CPU_FIXTURE: fixture, CPU_DOCKER_EXIT: "0",
          FIXTURE_VERSION: scenario.version,
          FIXTURE_TARGET_VERSION: scenario.action === "upgrade" ? "v0.3.8" : scenario.version,
          FIXTURE_MANIFEST_SHA: (scenario.action === "upgrade" ? "b" : "a").repeat(64),
        },
      })
      assert.equal(result.status, supported ? 88 : 1, result.stderr)
      if (supported) assert.match(result.stdout, /resources reached|changes reached/u)
      else {
        assert.match(result.stderr, /Full on linux\/amd64 requires x86-64-v2/u)
        assert.doesNotMatch(result.stdout, /resources reached|changes reached/u)
      }
      if (scenario.action === "install") assert.throws(() => readFileSync(stateFile), { code: "ENOENT" })
      else {
        assert.equal(readFileSync(stateFile, "utf8"), state)
        assert.equal(readFileSync(envFile, "utf8"), environment)
      }
    })
  }
}

for (const [current, required, accepted] of [
  ["v1.0.0", "v0.99.9", true],
  ["v0.99.9", "v1.0.0", false],
  ["v0.3.6", "v0.3.5", true],
  ["v0.3.5", "v0.3.6", false],
  ["v0.3.5", "v0.3.5", true],
  ["1.55", "1.45", true],
  ["2.24.3", "2.24.4", false],
]) {
  test(`version comparison ${current} >= ${required} is ${accepted}`, () => {
    const result = spawnSync("sh", ["-c", `${shellFunction("version_ge")}\nversion_ge "$1" "$2"`, "sh", current, required], { encoding: "utf8" })
    assert.equal(result.status, accepted ? 0 : 1, result.stderr)
  })
}

for (const [trustedState, expectedStatus] of [[true, 0], [false, 1]]) {
  test(`repeated installation ${trustedState ? "accepts" : "rejects"} an occupied LinkSense port ${trustedState ? "with" : "without"} trusted state`, t => {
    const installDirectory = directory(t)
    if (trustedState) writeFileSync(path.join(installDirectory, "install-state.env"), "STATE_FORMAT=2\n", { mode: 0o600 })
    const result = spawnSync("sh", ["-c", `
set -eu
${shellFunction("check_port")}
fail() { exit 1; }
docker() {
  case "$1" in
    ps) printf 'fixture-container linksense-gateway-1\\n' ;;
    inspect) printf 'linksense\\n' ;;
    *) exit 9 ;;
  esac
}
ss() { printf 'LISTEN 0 4096 0.0.0.0:18081 0.0.0.0:*\\n'; }
ACTION=install
HTTP_PORT=18081
INSTALL_DIR=$1
check_port
`, "sh", installDirectory], { encoding: "utf8" })
    assert.equal(result.status, expectedStatus, result.stderr)
  })
}

for (const [output, exitCode, accepted] of [
  ["Full release probe passed.", 0, true],
  ["", 0, false],
  ["Full release probe passed.", 1, false],
]) {
  test(`Full probe requires positive completion and a successful exit (${JSON.stringify(output)}, ${exitCode})`, t => {
    const root = directory(t)
    const result = spawnSync("sh", ["-c", `
set -eu
${shellFunction("run_full_release_probe")}
fail() { printf '%s\\n' "$*" >&2; exit 1; }
log() { printf '%s\\n' "$*"; }
compose() { printf '%s\\n' "$PROBE_OUTPUT"; return "$PROBE_EXIT"; }
compose_bounded() { shift; compose "$@"; }
EDITION=full
TMP_ROOT=$1
run_full_release_probe
`, "sh", root], { encoding: "utf8", env: { ...process.env, PROBE_OUTPUT: output, PROBE_EXIT: String(exitCode) } })
    assert.equal(result.status, accepted ? 0 : 1, result.stderr)
  })
}

const releaseDir = new URL("../../deploy/release", import.meta.url).pathname
test("Full probe failure surfaces a safe reason code in terminal, install-failure.env and diagnose", t => {
  const root = directory(t)
  const fixture = path.join(root, "probe.log")
  writeFileSync(fixture, [
    "Full release probe failed: stage=ocr_poll code=KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE cause=TimeoutError",
    "FULL_PROBE_FAILURE stage=ocr_poll code=KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE",
    "",
  ].join("\n"))
  const script = `
set -eu
${["run_full_release_probe", "fail", "on_exit", "restore_pre_migration_upgrade"].map(shellFunction).join("\n")}
host_text() { :; }
host_event() { :; }
host_transfer_cancelled() { return 1; }
cleanup() { :; }
log() { :; }
compose_bounded() { cat "$1"; return 1; }
PROGRAM=installer
ACTION=install
EDITION=full
TMP_ROOT="$2/tmp"
INSTALL_DIR="$2/install"
DIAGNOSTICS_READY=false
INSTALL_CHECKPOINT_READY=true
INSTALL_STARTED_EPOCH=100
LAST_STAGE="Stage 6/7: start services"
mkdir -m 700 "$TMP_ROOT" "$INSTALL_DIR"
printf 'STATE_FORMAT=2\\n' > "$INSTALL_DIR/install.pending"
chmod 600 "$INSTALL_DIR/install.pending"
date() { printf '130\\n'; }
compose_bounded() { cat "$PROBE_FIXTURE"; return 1; }
trap on_exit EXIT
run_full_release_probe
`
  const failed = spawnSync("sh", ["-c", script, "sh", releaseDir, root], {
    encoding: "utf8",
    env: { ...process.env, PROBE_FIXTURE: fixture, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
  })
  assert.equal(failed.status, 1, failed.stderr)
  assert.match(failed.stderr, /stage=ocr_poll/u)
  assert.match(failed.stderr, /KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE/u)

  const recordPath = path.join(root, "install", "install-failure.env")
  const record = readFileSync(recordPath, "utf8")
  assert.match(record, /^FAILED_STAGE=6$/mu)
  assert.match(record, /^FAILED_REASON_CODE=KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE$/mu)
  assert.equal(statSync(recordPath).mode & 0o777, 0o600)

  // Spoofed log lines with non-whitelisted lowercase stage names map stage to unknown.
  const spoofScript = script
    .replace("trap on_exit EXIT\nrun_full_release_probe", "run_full_release_probe")
    .replaceAll("PROBE_FIXTURE", "SPOOF_FIXTURE")
  const spoofFixture = path.join(root, "spoof.log")
  writeFileSync(spoofFixture, "FULL_PROBE_FAILURE stage=bogus_stage code=PROBE_OCR_TEXT_MISMATCH\n")
  const spoofRoot = directory(t)
  const spoof = spawnSync("sh", ["-c", spoofScript, "sh", releaseDir, spoofRoot], {
    encoding: "utf8",
    env: { ...process.env, SPOOF_FIXTURE: spoofFixture, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
  })
  assert.equal(spoof.status, 1, spoof.stderr)
  assert.match(spoof.stderr, /stage=unknown, code=PROBE_OCR_TEXT_MISMATCH/u)
  assert.doesNotMatch(spoof.stderr, /bogus_stage/u)

  const installDir = path.dirname(recordPath)
  writeFileSync(path.join(installDir, "install.pending"), [
    "STATE_FORMAT=2", "STATE_EDITION=full", "STATE_PLATFORM=linux-amd64",
    "STATE_RELEASE_VERSION=v0.3.16", `STATE_MANIFEST_SHA256=${"f".repeat(64)}`,
    "STATE_STARTED_AT=2026-12-14T00:00:00Z", "",
  ].join("\n"), { mode: 0o600 })
  writeFileSync(path.join(root, "uname"), `#!/bin/sh
case "$1" in -s) echo ${process.getuid() === 0 ? "Linux" : "Darwin"} ;; -m) echo x86_64 ;; esac
`, { mode: 0o700 })
  const diagnose = () => spawnSync("sh", [path.join(releaseDir, "linksense-installer.sh"), "--diagnose"], {
    encoding: "utf8", timeout: 10_000,
    env: {
      PATH: root + ":/usr/bin:/bin", HOME: root, LINKSENSE_INSTALL_ACTION: "install",
      LINKSENSE_INSTALL_EDITION: "full", LINKSENSE_INSTALL_DIR: installDir,
    },
  })
  const current = diagnose()
  assert.equal(current.status, 0, current.stderr)
  assert.match(current.stdout, /FAILED_REASON_CODE=KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE/u)

  const legacyRecord = "FAILED_STAGE=6\nELAPSED_SECONDS=30\nEXIT_CODE=1\n"
  writeFileSync(recordPath, legacyRecord)
  const legacy = diagnose()
  assert.equal(legacy.status, 0, legacy.stderr)
  assert.ok(legacy.stdout.includes(legacyRecord))
  assert.doesNotMatch(legacy.stdout, /FAILED_REASON_CODE/u)

  writeFileSync(recordPath, "FAILED_STAGE=synthetic\nFAILED_REASON_CODE=bad;id\nFAILED_REASON_CODE=lower_case\n")
  const tampered = diagnose()
  assert.equal(tampered.status, 0, tampered.stderr)
  assert.doesNotMatch(tampered.stdout + tampered.stderr, /synthetic|bad;id|lower_case/u)

  const guide = readFileSync(new URL("../../Install.md", import.meta.url), "utf8")
  assert.ok(guide.includes('sh "$setup_dir/install-full.sh" --diagnose'))
})

test("Full probe warm-up hint is localized in all six supported locales", () => {
  const locales = ["zh-CN", "en-US", "es-ES", "pt-BR", "fr-FR", "ja-JP"]
  const seen = new Set()
  for (const locale of locales) {
    const result = spawnSync("sh", ["-c", '. ./linksense-host.sh && host_text full_probe_warmup'], {
      cwd: releaseDir,
      encoding: "utf8",
      env: { ...process.env, LINKSENSE_CLI_LANGUAGE: locale },
    })
    assert.equal(result.status, 0, result.stderr)
    const text = result.stdout.trim()
    assert.ok(text.length > 10, `${locale} must provide a non-empty warm-up message`)
    assert.notEqual(text, "%s")
    seen.add(text)
  }
  assert.equal(seen.size, locales.length)
})
