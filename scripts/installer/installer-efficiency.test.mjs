import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"

const host = readFileSync(new URL("../../deploy/release/linksense-host.sh", import.meta.url), "utf8")
const installer = readFileSync(new URL("../../deploy/release/linksense-installer.sh", import.meta.url), "utf8")
const functions = installer.slice(installer.indexOf("cleanup() {"), installer.lastIndexOf('\ncase "\${1:-}" in'))
const hash = text => createHash("sha256").update(text).digest("hex")

function directory(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "linksense-entry-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function run(dir, script, env = {}) {
  return spawnSync("sh", ["-s"], {
    encoding: "utf8", timeout: 12000,
    env: { PATH: process.env.PATH, HOME: dir, DIR: dir, LINKSENSE_CLI_LANGUAGE: "en-US", ...env },
    input: `set -eu
${host}
ACTION=install EDITION=core PROGRAM=installer HOST_OS=Linux
TMP_ROOT=$(mktemp -d "$DIR/tmp.XXXXXXXX")
INSTALL_DIR=$DIR/install INSTALL_OWNER_UID=$(id -u)
LINKSENSE_PLATFORM=linux-amd64 RELEASE_VERSION=v0.3.16 MANIFEST_SHA256=${hash("manifest")}
LAST_STAGE=bootstrap INSTALL_STARTED_EPOCH= STAGE_TIMING_NAME= STAGE_TIMING_EPOCH= STAGE_TIMINGS=
DIAGNOSTICS_READY=false RELEASE_DOWNLOAD_JOBS=
UPGRADE_RUNTIME_STOPPED=false UPGRADE_MIGRATION_STARTED=false UPGRADE_BACKUP_URI=
HTTP_PORT=18081
${functions}
docker() { echo "unexpected docker" >&2; exit 99; }
compose() { return 1; }
${script}
`,
  })
}

for (const failure of ["budget", "url", "checkpoint"]) {
  test(`fresh installation can retry the same path after a ${failure} failure without taking over another directory`, t => {
    const dir = directory(t)
    const script = `
host_lock_installation
verify_fresh_targets() { :; }
host_available_memory_mib() { if [ "$BAD" = budget ]; then echo 1024; else echo 7000; fi; }
docker() { case "$3" in '{{.NCPU}}') echo 4 ;; '{{.MemTotal}}') echo 10737418240 ;; *) exit 99 ;; esac; }
if [ "$BAD" = url ]; then LINKSENSE_PUBLIC_BASE_URL=https://example.org/path; fi
if [ "$BAD" = checkpoint ]; then write_pending_state() { return 55; }; fi
write_and_activate_runtime_env() { printf 'private\\n' > "$INSTALL_DIR/.env"; chmod 0600 "$INSTALL_DIR/.env"; }
load_runtime_env() { :; }
fetch_release_resources() { exit 0; }
install_action`
    const result = run(dir, script, { BAD: failure })
    assert.notEqual(result.status, 0)
    if (failure === "budget") assert.match(result.stderr, /available_mib=1024 required_mib=3392 missing_mib=2368/u)
    assert.equal(existsSync(path.join(dir, "install")), false, result.stderr)
    assert.doesNotMatch(result.stderr, /--check-network|Stage Stage/u)
    assert.deepEqual(readdirSync(dir), [])
    const retry = run(dir, script, { BAD: "" })
    assert.equal(retry.status, 0, retry.stderr)
    for (const name of [".env", "install.pending"]) assert.equal(statSync(path.join(dir, "install", name)).mode & 0o777, 0o600)
    rmSync(path.join(dir, "install", "install.pending"))
    const existing = run(dir, script, { BAD: "" })
    assert.equal(existing.status, 1)
    assert.match(existing.stderr, /without a trusted/u)
    assert.equal(readFileSync(path.join(dir, "install", ".env"), "utf8"), "private\n")
  })
}

for (const failure of ["volume", "container", "network"]) {
  test(`fresh setup does not mistake failed ${failure} inventory for an empty Engine`, t => {
    const dir = directory(t)
    const result = run(dir, `
docker() {
  case "$1:$2" in
    volume:inspect|network:inspect) return 1 ;;
    volume:ls) [ "$FAILURE" != volume ] ;;
    network:ls) [ "$FAILURE" != network ] ;;
    ps:*) [ "$FAILURE" != container ] ;;
    *) exit 98 ;;
  esac
}
verify_fresh_targets
echo published`, { FAILURE: failure })
    assert.equal(result.status, 1, result.stderr)
    assert.doesNotMatch(result.stdout, /published/u)
  })
}

for (const scenario of ["legacy", "swapped", "custom", "mismatch", "alias-reset", "unlabelled-user", "unknown", "missing", "wrong-backup"]) {
  test(`an existing installation validates the actual storage roles before continuing (${scenario})`, t => {
    const dir = directory(t)
    const result = run(dir, `
ACTION=upgrade EDITION=full
STATE_EDITION=full STATE_INSTALLED_AT=2026-12-01T00:00:00Z
LINKSENSE_USER_DATA_VOLUME=linksense-user-data LINKSENSE_BACKUP_VOLUME=linksense-backups
if [ "$SCENARIO" = custom ] || [ "$SCENARIO" = mismatch ] || [ "$SCENARIO" = alias-reset ]; then
  LINKSENSE_USER_DATA_VOLUME=prior-users LINKSENSE_BACKUP_VOLUME=prior-snapshots
fi
STATE_DATA_VOLUMES=linksense-postgres,linksense-redis,linksense-minio,$LINKSENSE_USER_DATA_VOLUME,$LINKSENSE_BACKUP_VOLUME,linksense-elasticsearch,linksense-tokenizer
if [ "$SCENARIO" = mismatch ]; then LINKSENSE_BACKUP_VOLUME=other; fi
if [ "$SCENARIO" = alias-reset ]; then LINKSENSE_BACKUP_VOLUME=linksense-backups; fi
if [ "$SCENARIO" = unlabelled-user ]; then STATE_FORMAT=1 STATE_RELEASE_VERSION=v0.1.0; fi
docker() {
  if [ "$1" = ps ]; then return; fi
  [ "$1:$2" = volume:inspect ] || exit 97
  for name do :; done
  printf '%s\\n' "$name" >> "$DIR/seen"
  if [ "$SCENARIO:$name" = missing:linksense-postgres ]; then return 1; fi
  [ "$3" = --format ] || return 0
  case "$name" in
    prior-users|linksense-user-data) role=user-data ;;
    prior-snapshots|linksense-backups) role=backups ;;
    *) role= ;;
  esac
  case "$4" in
    '{{.Driver}}') echo local ;;
    '{{json .Options}}') echo null ;;
    *'{{.Name}}'*)
      labels=
      [ -z "$role" ] || labels=linksense-production:critical:$role:::
      case "$SCENARIO:$name" in
        swapped:linksense-tokenizer|unknown:linksense-postgres) labels=another:critical:postgres::: ;;
        unlabelled-user:linksense-user-data) labels= ;;
        wrong-backup:linksense-backups) labels=linksense-production:critical:backups:wrong:: ;;
      esac
      printf '%s:local:null:%s\\n' "$name" "$labels" ;;
    *managed-by*) echo linksense-production ;;
    *persistence*) echo critical ;;
    *role*) echo "$role" ;;
    *) exit 98 ;;
  esac
}
verify_existing_volumes
required_volumes`, { SCENARIO: scenario })
    assert.equal(result.status, ["legacy", "custom"].includes(scenario) ? 0 : 1, result.stderr)
    if (scenario === "custom") {
      const seen = readFileSync(path.join(dir, "seen"), "utf8")
      for (const names of [seen, result.stdout]) {
        assert.match(names, /prior-users\nprior-snapshots/u)
        assert.doesNotMatch(names, /linksense-(backups|user-data)/u)
      }
    }
  })
}

test("a repeated installation checks Web, service health and incomplete operations before reporting success", t => {
  const dir = directory(t)
  mkdirSync(path.join(dir, "install"))
  writeFileSync(path.join(dir, "install/install-state.env"), [
    "STATE_FORMAT=2", "STATE_EDITION=core", "STATE_PLATFORM=linux-amd64", "STATE_RELEASE_VERSION=v0.3.16",
    `STATE_MANIFEST_SHA256=${hash("manifest")}`, `STATE_INSTALL_DIR=${dir}/install`, "STATE_INSTALLED_AT=2026-01-01",
  ].join("\n"), { mode: 0o600 })
  for (const reason of ["healthy", "trailing-slashes", "web", "service", "pending"]) {
    if (reason === "pending") writeFileSync(path.join(dir, "install/upgrade.pending"), "interrupted\n", { mode: 0o600 })
    const result = run(dir, `
if [ "$REASON" = trailing-slashes ]; then INSTALL_DIR=$INSTALL_DIR///; fi
validate_install_dir
load_runtime_env() { LINKSENSE_PUBLIC_BASE_URL=https://example.org; LINKSENSE_VERSION=$RELEASE_VERSION; LINKSENSE_EDITION=$EDITION; }
curl() { for url do :; done; case "$url" in */health/ready) return 0 ;; *) test "$REASON" != web ;; esac; }
host_service_snapshot() { test "$REASON" != service; }
install_action`, { REASON: reason })
    assert.equal(result.status, ["healthy", "trailing-slashes"].includes(reason) ? 0 : 1, `${reason}: ${result.stdout} ${result.stderr}`)
  }
})

for (const existing of [false, true]) {
  test(`install ${existing ? "refreshes an existing gateway on resume" : "starts a new gateway only once"}`, t => {
    const dir = directory(t)
    const result = run(dir, `
docker() {
  case "$*" in
    'ps --all --filter label=com.docker.compose.project=linksense '*) ;;
    *) return 99 ;;
  esac
  if [ "$EXISTING" = true ]; then printf 'previous:%s\\n' "$INSTALL_DIR"; fi
}
compose() { echo "$*" >> "$DIR/calls"; }
activate_release_services`, { EXISTING: String(existing) })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n"), [
      "up -d --remove-orphans",
      ...(existing ? ["up -d --no-deps --force-recreate gateway"] : []),
    ])
  })
}

for (const operation of ["stop_upgrade_runtime", "activate_release_services"]) {
  test(`a different Compose project appearing before ${operation} is left untouched`, t => {
    const dir = directory(t)
    const result = run(dir, `
validate_install_dir
docker() { test "$1" = ps; printf '%s\\n' 'other:/unrelated'; }
wait_for_active_operations() { :; }
compose() { echo "$*" >> "$DIR/writes"; }
remove_installation_workers() { :; }
active_operation_count() { echo 0; }
${operation}`)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /working_dir/u)
    assert.equal(existsSync(path.join(dir, "writes")), false)
  })
}

test("the next tokenizer file uses the verified fallback, including across a cache hit", t => {
  const dir = directory(t)
  const files = {}
  for (const index of [1, 2, 3]) {
    const prefix = `TOKENIZER_FILE_${index}_`
    files[prefix+"PATH"] = `${index}.json`
    files[prefix+"URL"] = `https://huggingface.co/${index}`
    files[prefix+"SHA256"] = hash(String(index))
    files[prefix+"SIZE"] = "1"
  }
  const result = run(dir, `
EDITION=full TOKENIZER_FILE_COUNT=3
mkdir -p "$INSTALL_DIR/cache"
touch "$INSTALL_DIR/install.pending"
printf '2' > "$INSTALL_DIR/cache/$TOKENIZER_FILE_2_SHA256"
host_download() {
  echo "$1" >> "$DIR/trace"
  case "$1" in https://linksense.org/*) return 28 ;; esac
  printf %s "\${1##*/}" > "$2"
}
download_tokenizer`, files)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readFileSync(path.join(dir, "trace"), "utf8").trim().split("\n"),
    ["https://linksense.org/hf/1", "https://hf-mirror.com/1", "https://hf-mirror.com/3"])
})

test("two tokenizer mirrors sharing a host retain the exact verified path prefix", t => {
  const dir = directory(t)
  const result = run(dir, `
EDITION=full TOKENIZER_FILE_COUNT=2
LINKSENSE_HUGGINGFACE_MIRRORS='huggingface.co=assets.example/first;huggingface.co=assets.example/second'
TOKENIZER_FILE_1_PATH=a TOKENIZER_FILE_2_PATH=b
TOKENIZER_FILE_1_URL=https://huggingface.co/revision/a TOKENIZER_FILE_2_URL=https://huggingface.co/revision/b
TOKENIZER_FILE_1_SHA256=${hash("a")} TOKENIZER_FILE_2_SHA256=${hash("b")}
TOKENIZER_FILE_1_SIZE=1 TOKENIZER_FILE_2_SIZE=1
host_download() {
  echo "$1" >> "$DIR/trace"
  case "$1" in https://assets.example/second/*) printf %s "\${1##*/}" > "$2" ;; *) return 28 ;; esac
}
download_tokenizer`)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readFileSync(path.join(dir, "trace"), "utf8").trim().split("\n"), [
    "https://huggingface.co/revision/a", "https://assets.example/first/revision/a",
    "https://assets.example/second/revision/a", "https://assets.example/second/revision/b",
  ])
})

for (const [suffix, symlink] of [["error", true], ["error", false], ["part", true], ["part", false]]) {
  test(`a linked .${suffix} cache file (symlink=${symlink}) cannot overwrite unrelated data`, t => {
    const dir = directory(t)
    const result = run(dir, `
mkdir -p "$INSTALL_DIR/cache"
touch "$INSTALL_DIR/install.pending"
printf preserved > "$DIR/unrelated"
ln ${symlink ? "-s " : ""}"$DIR/unrelated" "$INSTALL_DIR/cache/$SHA.${suffix}"
curl() {
  for target do :; done
  printf downloaded > "$target"
}
download_verified https://example.org/file "$DIR/ready" "$SHA"`, { SHA: hash("downloaded") })
    assert.equal(readFileSync(path.join(dir, "unrelated"), "utf8"), "preserved")
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /LS_HOST_invalid_config/u)
    assert.equal(existsSync(path.join(dir, "ready")), false)
  })
}

test("a regular interrupted download still resumes and checks the completed file", t => {
  const dir = directory(t)
  const result = run(dir, `
mkdir -p "$INSTALL_DIR/cache"
touch "$INSTALL_DIR/install.pending"
printf down > "$INSTALL_DIR/cache/$SHA.part"
curl() {
  case "$*" in *'--continue-at -'*) : ;; *) return 90 ;; esac
  for target do :; done
  printf loaded >> "$target"
}
download_verified https://example.org/file "$DIR/ready" "$SHA"`, { SHA: hash("downloaded") })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(readFileSync(path.join(dir, "ready"), "utf8"), "downloaded")
})

for (const [scenario, initial, status, requests] of [
  ["unchanged partial after HTTP 416", "down", 0, ["resume", "full"]],
  ["already complete after HTTP 416", "downloaded", 0, ["resume"]],
  ["corrupt retry", "down", 1, ["resume", "full"]],
  ["corrupt fresh download", "", 1, ["full"]],
  ["cancelled retry", "down", 130, ["resume", "full"]],
  ["timeout on retry", "down", 1, ["resume", "full"]],
  ["timeout on fresh download", "", 1, ["full", "full", "full"]],
  ["checksum tool failure", "down", 74, ["resume"]],
]) {
  test(`single-source release download: ${scenario}`, t => {
    const dir = directory(t)
    const result = run(dir, `
mkdir -p "$INSTALL_DIR/cache"
touch "$INSTALL_DIR/install.pending"
if [ -n "$INITIAL" ]; then printf %s "$INITIAL" > "$INSTALL_DIR/cache/$SHA.part"; fi
sleep() { :; }
if [ "$SCENARIO" = "checksum tool failure" ]; then sha256_file() { return 74; }; fi
curl() {
  # curl 8.5 can return success on HTTP 416 without extending the file.
  case "$*" in *'--continue-at -'*) echo resume >> "$DIR/trace"; return 0 ;; esac
  echo full >> "$DIR/trace"
  for target do :; done
  case "$SCENARIO" in
    cancelled*) return 130 ;;
    timeout*) return 28 ;;
    corrupt*) printf broken > "$target" ;;
    *) printf downloaded > "$target" ;;
  esac
}
download_verified https://example.org/convert.sh "$DIR/ready" "$SHA"`,
    { INITIAL: initial, SCENARIO: scenario, SHA: hash("downloaded") })
    assert.deepEqual(readFileSync(path.join(dir, "trace"), "utf8").trim().split("\n"), requests)
    assert.equal(result.status, status, result.stderr)
    const cache = path.join(dir, "install/cache", hash("downloaded"))
    if (status === 0) {
      assert.equal(readFileSync(path.join(dir, "ready"), "utf8"), "downloaded")
      assert.equal(readFileSync(cache, "utf8"), "downloaded")
    } else {
      assert.equal(existsSync(path.join(dir, "ready")), false)
      if (scenario.startsWith("corrupt")) {
        assert.match(result.stderr, /Checksum mismatch/u)
        assert.equal(existsSync(cache), false)
      }
      if (scenario.startsWith("timeout")) {
        assert.match(result.stderr, /\[LS_HOST_download\]/u)
        assert.ok(result.stderr.includes(`curl_exit=28 attempts=${initial ? 1 : 3}`))
        assert.doesNotMatch(result.stderr, /tokenizer/iu)
      }
    }
  })
}

for (const [scenario, status, fullRequests] of [
  ["bad prefix", 0, 1],
  ["valid prefix", 0, 0],
  ["corrupt full response", 1, 1],
  ["rejected range then corrupt full response", 1, 1],
  ["cancelled retry", 130, 1],
  ["timed out retry", 1, 1],
  ["checksum tool failure", 74, 0],
]) {
  test(`tokenizer mirror resuming a partial download handles a ${scenario} without extra transfers`, t => {
    const dir = directory(t)
    const result = run(dir, `
mkdir -p "$INSTALL_DIR/cache"
touch "$INSTALL_DIR/install.pending"
sleep() { :; }
if [ "$SCENARIO" = "checksum tool failure" ]; then sha256_file() { return 74; }; fi
curl() {
  for target do :; done
  case "$*" in *'--continue-at -'*) mode=resume ;; *) mode=full ;; esac
  case "$*" in *origin.example*) source=origin ;; *) source=mirror ;; esac
  echo "$source $mode" >> "$DIR/trace"
  case "$source:$mode" in
    origin:full)
      if [ "$SCENARIO" = "valid prefix" ]; then printf pre; else printf bad; fi > "$target"
      return 18 ;;
    origin:resume) return 28 ;;
    mirror:resume)
      [ "$SCENARIO" != "rejected range then corrupt full response" ] || return 33
      printf fix >> "$target" ;;
    mirror:full)
      case "$SCENARIO" in
        "cancelled retry") return 130 ;;
        "timed out retry") return 28 ;;
        *corrupt*) printf broken > "$target" ;;
        *) printf prefix > "$target" ;;
      esac ;;
  esac
}
download_verified https://origin.example/file "$DIR/ready" "$SHA" https://mirror.example/file`,
    { SCENARIO: scenario, SHA: hash("prefix") })
    assert.deepEqual(readFileSync(path.join(dir, "trace"), "utf8").trim().split("\n"), [
      "origin full", "origin resume", "mirror resume", ...Array(fullRequests).fill("mirror full"),
    ])
    assert.equal(result.status, status, result.stderr)
    if (status === 0) {
      assert.equal(readFileSync(path.join(dir, "ready"), "utf8"), "prefix")
      assert.equal(readFileSync(path.join(dir, "install/cache", hash("prefix")), "utf8"), "prefix")
    } else {
      assert.equal(existsSync(path.join(dir, "ready")), false)
      if (scenario.includes("corrupt")) assert.match(result.stderr, /Checksum mismatch/u)
    }
  })
}

test("a stale cache check cannot authorize changed bytes copied into the release stage", t => {
  const dir = directory(t)
  const result = run(dir, `
mkdir -p "$INSTALL_DIR/cache"
touch "$INSTALL_DIR/install.pending"
printf valid > "$INSTALL_DIR/cache/$SHA"
cp() {
  printf changed > "$1"
  command cp "$@"
}
host_download() { return 99; }
download_verified https://example.org/file "$TMP_ROOT/resources" "$SHA"
touch "$DIR/approved"`, { SHA: hash("valid") })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /Checksum mismatch/u)
  assert.equal(existsSync(path.join(dir, "approved")), false)
})

test("a failed stage copy propagates even when the caller tests the download status", t => {
  const dir = directory(t)
  for (const mode of ["install", "convert"]) {
    const result = run(dir, `
ACTION=$MODE LINKSENSE_CONVERT_CHECK=true
mkdir -p "$INSTALL_DIR/cache"
touch "$INSTALL_DIR/install-state.env"
printf valid > "$INSTALL_DIR/cache/$SHA"
cp() { command cp "$@"; return 27; }
if download_verified https://example.org/file "$DIR/ready" "$SHA"; then exit 88; else exit "$?"; fi`,
    { MODE: mode, SHA: hash("valid") })
    assert.equal(result.status, 27, result.stderr)
  }
})

test("conversion preflight reuses verified files read-only and isolates corrupt entries", t => {
  const dir = directory(t)
  const result = run(dir, `
ACTION=convert LINKSENSE_CONVERT_CHECK=true
mkdir -p "$INSTALL_DIR/cache"
touch "$INSTALL_DIR/install-state.env"
printf verified > "$INSTALL_DIR/cache/$SHA"
host_download() { echo fetch >> "$DIR/calls"; printf verified > "$2"; }
download_verified https://example.org/file "$DIR/first" "$SHA"
test ! -f "$DIR/calls" || exit 91
printf invalid > "$INSTALL_DIR/cache/$SHA"
download_verified https://example.org/file "$DIR/second" "$SHA"
cmp "$DIR/first" "$DIR/second"`, { SHA: hash("verified") })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(readFileSync(path.join(dir, "calls"), "utf8"), "fetch\n")
  assert.equal(readFileSync(path.join(dir, "install/cache", hash("verified")), "utf8"), "invalid")
})

const resources = ["LICENSE", "LICENSE-EXCEPTIONS.md", "ATTRIBUTION.md", "TRADEMARK.md", "NOTICE", "THIRD-PARTY-NOTICES.md", "compose.common.yml", "compose.core.yml", "gateway.conf.template", "linksense-cli.sh", "repair-core.sh", "upgrade.sh", "convert.sh"]
const checksums = Object.fromEntries(["LICENSE", "LICENSE_EXCEPTIONS", "ATTRIBUTION", "TRADEMARK", "NOTICE", "THIRD_PARTY_NOTICES", "COMPOSE_COMMON", "COMPOSE_CORE", "GATEWAY", "CLI", "REPAIR_CORE", "UPGRADE", "CONVERT"].map((key,i) => [`RESOURCE_${key}_SHA256`, hash(resources[i])]))

test("legacy manifests accept missing optional host metadata but never borrow download identities from the environment", t => {
  const dir = directory(t)
  const lock = JSON.parse(readFileSync(new URL("../../deploy/release/tokenizer.lock.json", import.meta.url)))
  for (const file of [...resources, "compose.full.yml", "linksense-installer.sh", "install-core.sh", "install-full.sh", "repair-full.sh", ...lock.files]) {
    writeFileSync(path.join(dir, file), file)
  }
  const manifest = path.join(dir, "release-manifest.env")
  const images = ["LINKSENSE_API", "LINKSENSE_WEB", "LINKSENSE_MIGRATE", "LINKSENSE_RUNNER", "LINKSENSE_WORKER", "POSTGRES", "REDIS", "MINIO", "MINIO_CLIENT", "BUSYBOX", "GATEWAY", "ELASTICSEARCH", "DOCLING"]
  const generated = spawnSync(process.execPath, [path.join(import.meta.dirname, "../generate-release-manifest.mjs"), manifest, dir, dir], {
    encoding: "utf8",
    env: { RELEASE_VERSION: "v0.3.15", RELEASE_GIT_COMMIT: "a".repeat(40), RELEASE_BUILD_TIME: "2026-01-01T00:00:00Z", RELEASE_WORKFLOW_ID: "1",
      ...Object.fromEntries(images.map(key => [`IMAGE_${key}`, `registry.example/test@sha256:${hash(key)}`])) },
  })
  assert.equal(generated.status, 0, generated.stderr)
  const legacy = readFileSync(manifest, "utf8").replace(/^RESOURCE_(?:HOST_ADAPTATION_FORMAT|FULL_FRESH_MIN_MEMORY_GIB)=.*\n/gmu, "")
  const check = (contents, inherited = {}) => {
    writeFileSync(manifest, contents)
    writeFileSync(`${manifest}.sha256`, hash(contents))
    return run(dir, `
EDITION=full REQUIRED_DOCKER_API=1.45 REQUIRED_COMPOSE_VERSION=2.24.4 RELEASE_SELECTOR=latest
download() { cp "$DIR/\${1##*/}" "$2"; }
docker() { echo 21474836480; }
fetch_manifest https://example.org/release`, inherited)
  }
  const valid = check(legacy)
  assert.equal(valid.status, 0, valid.stderr)
  for (const key of ["RESOURCE_CLI_SHA256", "IMAGE_POSTGRES", "TOKENIZER_FILE_1_URL"]) {
    const line = legacy.split("\n").find(item => item.startsWith(key + "="))
    assert.ok(line)
    const missing = check(legacy.replace(line + "\n", ""), { [key]: line.slice(key.length + 1) })
    assert.equal(missing.status, 1, key)
    assert.ok(missing.stderr.includes(key))
  }
  const credentials = check(legacy.replace("TOKENIZER_FILE_1_URL=https://", "TOKENIZER_FILE_1_URL=https://user:synthetic@"))
  assert.equal(credentials.status, 1, credentials.stderr)
  assert.doesNotMatch(credentials.stderr, /synthetic/u)
  const embeddedBase = check(legacy.replace("RELEASE_ASSET_BASE_URL=https://", "RELEASE_ASSET_BASE_URL=https://user:synthetic@"))
  assert.equal(embeddedBase.status, 1, embeddedBase.stderr)
  assert.doesNotMatch(embeddedBase.stderr, /synthetic/u)
})

test("two names sharing one digest use one cache writer and both publish verified bytes", t => {
  const dir = directory(t)
  const result = run(dir, `
RELEASE_ASSET_BASE_URL=https://example.org/release
mkdir "$INSTALL_DIR"
touch "$INSTALL_DIR/install.pending"
host_download() {
  name=\${1##*/}
  echo "$name" >> "$DIR/trace"
  printf '%s' "$name" > "$2"
}
fetch_release_resources
cmp "$TMP_ROOT/resources/NOTICE" "$TMP_ROOT/resources/LICENSE"`, { ...checksums, RESOURCE_NOTICE_SHA256: hash("LICENSE") })
  assert.equal(result.status, 0, result.stderr)
  const requests = readFileSync(path.join(dir, "trace"), "utf8").trim().split("\n")
  assert.equal(requests.length, resources.length - 1)
  assert.equal(requests.includes("NOTICE"), false)
})

for (const interruption of ["signal", "curl error"]) {
  test(`release downloads reap all four curl clients before unlocking on ${interruption}`, t => {
    const dir = directory(t)
    writeFileSync(path.join(dir, "curl"), `#!/bin/sh
set -eu
echo "$$" >> "$DIR/clients"
case "$*" in
  */LICENSE\\ *)
    retries=0
    until [ "$(wc -l < "$DIR/clients")" -eq 4 ]; do
      retries=$((retries+1))
      [ "$retries" -lt 100 ] || exit 89
      /bin/sleep 0.03
    done
    if [ "$MODE" = signal ]; then kill -TERM "$INSTALLER_PID"; else exit 22; fi ;;
esac
exec /bin/sleep 8
`, { mode: 0o700 })
    const result = run(dir, `
export INSTALLER_PID=$$
RELEASE_ASSET_BASE_URL=https://example.org/release
mkdir "$INSTALL_DIR"
touch "$INSTALL_DIR/install.pending"
host_unlock_installation() {
  while read -r pid; do
    if kill -0 "$pid" 2>/dev/null; then touch "$DIR/live"; fi
  done < "$DIR/clients"
  touch "$DIR/unlocked"
}
fetch_release_resources
touch "$DIR/approved"`, { ...checksums, PATH: dir + ":" + process.env.PATH, MODE: interruption })
    assert.equal(result.status, interruption === "signal" ? 130 : 1, result.stderr)
    assert.equal(readFileSync(path.join(dir, "clients"), "utf8").trim().split("\n").length, 4)
    assert.equal(existsSync(path.join(dir, "unlocked")), true)
    assert.equal(existsSync(path.join(dir, "live")), false)
    assert.equal(existsSync(path.join(dir, "approved")), false)
  })
}

for (const corrupt of [false, true]) {
  test(`release downloads fill four available slots and ${corrupt ? "reject a corrupt asset" : "verify every asset before publication"}`, t => {
    const dir = directory(t)
    const result = run(dir, `
RELEASE_ASSET_BASE_URL=https://example.org/release
mkdir "$INSTALL_DIR"
touch "$INSTALL_DIR/install.pending"
host_download() {
  name=\${1##*/}
  echo "start $name" >> "$DIR/trace"
  tries=0
  while [ "$(grep -c '^start ' "$DIR/trace")" -lt 4 ]; do
    tries=$(( tries+1 )); [ "$tries" -lt 90 ] || exit 98
    /bin/sleep 0.02
  done
  if [ "$CORRUPT:$name" = true:LICENSE ]; then printf bad > "$2"; else printf '%s' "$name" > "$2"; fi
  echo "end $name" >> "$DIR/trace"
}
fetch_release_resources
cp -R "$TMP_ROOT/resources" "$DIR/verified"`, { ...checksums, CORRUPT: String(corrupt) })
    assert.equal(result.status, corrupt ? 1 : 0, result.stderr)
    if (corrupt) {
      assert.match(result.stderr, /Checksum mismatch/u)
      assert.equal(existsSync(path.join(dir, "verified")), false)
    } else {
      let running = 0, peak = 0
      for (const line of readFileSync(path.join(dir, "trace"), "utf8").trim().split("\n")) {
        running += line.startsWith("start ") ? 1 : -1
        peak = Math.max(peak, running)
      }
      assert.equal(peak, 4)
      assert.equal(running, 0)
      for (const file of resources) assert.equal(readFileSync(path.join(dir, "verified", file), "utf8"), file)
    }
  })
}

test("bootstrap time counts toward the total and progress is localized with a Chinese fallback", t => {
  const dir = directory(t)
  const labels = new Set()
  let chinese
  for (const locale of ["zh-CN", "en-US", "es-ES", "fr-FR", "pt-BR", "ja-JP", "unknown"]) {
    const result = run(dir, `
date() { echo 1797200010; }
LINKSENSE_BOOTSTRAP_STARTED_EPOCH=1797200000
log_stage "Stage 1" >/dev/null
test "$INSTALL_STARTED_EPOCH" = 1797200000 || exit 8
host_text checking_assets
host_text creating_services
host_text awaiting_health
host_text observing_services 30`, { LINKSENSE_CLI_LANGUAGE: locale })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /30/u)
    if (locale === "zh-CN") chinese = result.stdout
    if (locale === "unknown") assert.equal(result.stdout, chinese)
    labels.add(result.stdout)
  }
  assert.equal(labels.size, 6)
})

test("each bootstrap rejects credentials before passing a release URL to curl", t => {
  const dir = directory(t)
  writeFileSync(path.join(dir, "curl"), "#!/bin/sh\necho fetched >&2\nexit 95\n", { mode: 0o700 })
  for (const name of ["install-core", "install-full", "repair-core", "repair-full", "upgrade"]) {
    const result = spawnSync("sh", [path.join(import.meta.dirname, "../../deploy/install", name + ".sh")], {
      encoding: "utf8",
      env: { PATH: dir + ":" + process.env.PATH, LINKSENSE_RELEASE_BASE_URL: "https://name:synthetic@example.org/release" },
    })
    assert.equal(result.status, 64, name)
    assert.doesNotMatch(result.stderr, /synthetic|fetched/u)
  }
})

test("an interrupted install rejects a different protected runtime before writing release files", t => {
  const dir = directory(t)
  for (const mismatch of ["version", "edition"]) {
    const result = run(dir, `
mkdir -p "$INSTALL_DIR"
write_pending_state
load_runtime_env() {
  LINKSENSE_VERSION=$RELEASE_VERSION LINKSENSE_EDITION=$EDITION
  if [ "$MISMATCH" = version ]; then LINKSENSE_VERSION=v0.3.15; else LINKSENSE_EDITION=full; fi
}
validate_resource_budget() { :; }
fetch_release_resources() { exit 92; }
install_action`, { MISMATCH: mismatch })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /installation_identity/u)
  }
})

test("a trusted interrupted install pins the retry and diagnoses its last failure without Docker or secrets", t => {
  const dir = directory(t)
  const failed = run(dir, `
mkdir -m 700 "$INSTALL_DIR"
write_pending_state
printf "LINKSENSE_INITIALIZATION_TOKEN=synthetic\\n" > "$INSTALL_DIR/.env"
chmod 0600 "$INSTALL_DIR/.env"
load_runtime_env() { LINKSENSE_VERSION=$RELEASE_VERSION; LINKSENSE_EDITION=$EDITION; }
validate_resource_budget() { :; }
fetch_release_resources() { exit 52; }
install_action`)
  assert.equal(failed.status, 52, failed.stderr)
  const record = path.join(dir, "install/install-failure.env")
  assert.equal(statSync(record).mode & 0o777, 0o600)
  assert.doesNotMatch(readFileSync(record, "utf8"), /synthetic/u)
  const diagnostic = run(dir, `RELEASE_SELECTOR=v0.3.17
select_pending_release
echo "version=$RELEASE_SELECTOR"
diagnose_install`)
  assert.equal(diagnostic.status, 0, diagnostic.stderr)
  assert.match(diagnostic.stdout, /version=v0\.3\.16/u)
  assert.match(diagnostic.stdout, /install-core\.sh.*v0\.3\.16/u)
  assert.match(diagnostic.stdout, /FAILED_STAGE=3/u)
  assert.doesNotMatch(diagnostic.stdout + diagnostic.stderr, /synthetic|unexpected docker/u)
  const pinned = run(dir, `RELEASE_SELECTOR=v0.3.17
select_pending_release
echo "version=$RELEASE_SELECTOR"`, { LINKSENSE_VERSION: "v0.3.17" })
  assert.equal(pinned.stdout.trim(), "version=v0.3.17")
  writeFileSync(record, "FAILED_STAGE=synthetic\n")
  const tampered = run(dir, "diagnose_install")
  assert.doesNotMatch(tampered.stdout + tampered.stderr, /synthetic/u)
})

test("release origins omit paths and reject private or non-HTTPS addresses before download", t => {
  const dir = directory(t)
  const clean = run(dir, `host_public_release_origin https://example.org:8443/release`)
  assert.equal(clean.stdout.trim(), "https://example.org:8443")
  for (const value of ["https://user:synthetic@example.org/release", "https://example.org/?token=synthetic", "http://example.org", "https://example.org/path#synthetic"]) {
    const r = run(dir, `host_download() { echo fetched; exit 92; }; fetch_manifest "$LINKSENSE_RELEASE_BASE_URL"`, { LINKSENSE_RELEASE_BASE_URL: value })
    assert.equal(r.status, 1)
    assert.doesNotMatch(r.stdout+r.stderr, /synthetic|fetched/u)
  }
})
