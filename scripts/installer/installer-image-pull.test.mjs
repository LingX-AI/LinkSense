import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { applicationImages } from "../release-image-inventory.mjs"

const helpers = readFileSync(new URL("../../deploy/release/linksense-host.sh", import.meta.url), "utf8")
const installer = readFileSync(new URL("../../deploy/release/linksense-installer.sh", import.meta.url), "utf8")
const digest = `sha256:${"a".repeat(64)}`
const image = `ghcr.io/lingx-ai/linksense-api@${digest}`
const acr = "linksense-registry.cn-shenzhen.cr.aliyuncs.com/rainbow/linksense"
const acrImage = `${acr}@${digest}`
const mirror = `mirror-a.example/lingx-ai/linksense-api@${digest}`
function fn(name) {
  const match = installer.match(new RegExp(`^${name}\\(\\) [\\{\\(]\\n[\\s\\S]*?^[\\}\\)]$`, "mu"))
  assert.ok(match, name)
  return match[0]
}
function directory(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "linksense-image-pull-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
// The helpers are too large for a single `sh -c` argument: Linux limits one
// argument string to 128 KiB (MAX_ARG_STRLEN) and exec fails with E2BIG, which
// spawnSync reports as a null status without any stderr. A script file has no
// such limit, so the bundled helpers and every fixture keep working as they grow.
function run(source, environment = {}, args = []) {
  const dir = mkdtempSync(path.join(tmpdir(), "linksense-image-pull-script-"))
  const script = path.join(dir, "fixture.sh")
  writeFileSync(script, `set -eu\n${helpers}\n${source}`)
  try {
    return spawnSync(process.env.LINKSENSE_TEST_SHELL ?? "/bin/sh", [script, ...args], {
      encoding: "utf8", timeout: 15000,
      env: {
        ...process.env,
        LINKSENSE_CLI_LANGUAGE: "en-US",
        LINKSENSE_IMAGE_MIRROR: "",
        LINKSENSE_PROXY_HINT: "off",
        ...environment,
      },
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
// A killed PTY client can linger as a zombie until the system reaps it, so
// assert that it never survives the attempt rather than that it is already
// gone the moment the pull helper returns.
async function assertProcessExited(pid) {
  const deadline = Date.now() + 10000
  for (;;) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if (error.code === "ESRCH") return
      throw error
    }
    if (Date.now() >= deadline) {
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" })
    }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}
const pulls = `
docker() { [ "$1:$2" = image:inspect ] && grep -Fqx "$3" "$DIR/cache" 2>/dev/null; }
host_pull_attempt() {
  echo "$1" >> "$DIR/pulls"
  case "$MODE" in
    interrupted) return 130 ;;
    credential)
      if [ "$1" = "$IMAGE" ]; then
        printf '%s\\n' 'exec: "docker-credential-missing": executable file not found' > "$3"
        return 1
      fi ;;
    failed) echo 'connection refused private-proxy-value' > "$3"; return 124 ;;
    wrong-digest) return 0 ;;
    acr-fail)
      case "\${1%%/*}" in
        linksense-registry.*) echo 'connection refused private-proxy-value' > "$3"; return 124 ;;
      esac ;;
  esac
  echo "$1" >> "$DIR/cache"
}
`

test("the company mirror is tried before the origin and its digest is reused", t => {
  const dir = directory(t)
  const workerDigest = `sha256:${"b".repeat(64)}`
  const result = run(`${pulls}
host_pull_image "$IMAGE"
echo "$HOST_PULLED_IMAGE"
IMAGE=ghcr.io/lingx-ai/linksense-worker@${workerDigest}
host_pull_image "$IMAGE"
echo "$HOST_PULLED_IMAGE"
`, { DIR: dir, MODE: "official", IMAGE: image })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.trim().split("\n"), [acrImage, `${acr}@${workerDigest}`])
  assert.deepEqual(readFileSync(path.join(dir, "pulls"), "utf8").trim().split("\n"), [
    acrImage, `${acr}@${workerDigest}`,
  ])
  assert.doesNotMatch(result.stdout + result.stderr, /private-proxy-value/u)
})

test("a successful company mirror never contacts the origin", t => {
  const dir = directory(t)
  const result = run(`${pulls}\nhost_pull_image "$IMAGE"`, {
    DIR: dir, MODE: "official", IMAGE: image,
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(readFileSync(path.join(dir, "pulls"), "utf8"), `${acrImage}\n`)
})

test("a failed company mirror falls back to the original registry", t => {
  const dir = directory(t)
  const result = run(`${pulls}\nhost_pull_image "$IMAGE"\necho "$HOST_PULLED_IMAGE"`, {
    DIR: dir, MODE: "acr-fail", IMAGE: image,
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), image)
  assert.deepEqual(readFileSync(path.join(dir, "pulls"), "utf8").trim().split("\n"), [acrImage, image])
})

test("a cached digest is reused without any pull", t => {
  const dir = directory(t)
  writeFileSync(path.join(dir, "cache"), `${acrImage}\n`)
  const result = run(`${pulls}\nhost_pull_image "$IMAGE"\necho "$HOST_PULLED_IMAGE"`, {
    DIR: dir, MODE: "official", IMAGE: image,
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), acrImage)
  assert.equal(existsSync(path.join(dir, "pulls")), false)
})

test("the company mirror pull does not require the origin credential helper", t => {
  const dir = directory(t)
  const result = run(`${pulls}\nhost_pull_image "$IMAGE"\necho "$HOST_PULLED_IMAGE"`, {
    DIR: dir, MODE: "credential", IMAGE: image,
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), acrImage)
})

test("a missing credential helper is reported after fallback and does not abort other network checks", t => {
  const dir = directory(t)
  const result = run(`${pulls}
host_network_request() { return 0; }
host_check_docker_credentials() { :; }
docker() { [ "$1" = info ]; }
host_pull_attempt() {
  printf '%s\\n' "$1" >> "$DIR/pulls"
  printf '%s\\n' 'exec: "docker-credential-missing": executable file not found' > "$3"
  return 1
}
DOCKER_CLI=docker
host_network_diagnostics https://release.example "$IMAGE" "docker.io/library/busybox@${digest}"
`, { DIR: dir, IMAGE: image, LINKSENSE_IMAGE_MIRROR: "off" })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /\[LS_HOST_credential\].*docker-credential-missing/u)
  assert.match(result.stdout, /FAIL.*docker-pull:docker\.io\/library\/busybox/u)
  assert.deepEqual(readFileSync(path.join(dir, "pulls"), "utf8").trim().split("\n"), [
    image, `docker.io/library/busybox@${digest}`,
  ])
})

test("an interrupted pull does not try the next registry", t => {
  const dir = directory(t)
  const result = run(`${pulls}\nhost_pull_image "$IMAGE"`, {
    DIR: dir, MODE: "interrupted", IMAGE: image,
  })
  assert.equal(result.status, 130, result.stderr)
  assert.equal(readFileSync(path.join(dir, "pulls"), "utf8"), `${acrImage}\n`)
})

test("disabling the company mirror pulls only from the origin", t => {
  const dir = directory(t)
  const result = run(`${pulls}\nhost_pull_image "$IMAGE"\necho "$HOST_PULLED_IMAGE"`, {
    DIR: dir, MODE: "official", IMAGE: image, LINKSENSE_IMAGE_MIRROR: "off",
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), image)
  assert.equal(readFileSync(path.join(dir, "pulls"), "utf8"), `${image}\n`)
})

test("a Docker resolver error buried after a long digest gets an actionable DNS hint", t => {
  const dir = directory(t)
  const result = run(`${pulls}
host_pull_attempt() {
  echo "failed to resolve reference $1: Head https://user:synthetic@example.org/v2/path/manifests/$1: dial tcp: lookup registry.example on [::1]:53: read: connection refused" > "$3"
  return 1
}
host_pull_image "$IMAGE"`, { DIR: dir, IMAGE: image })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /LS_HOST_pull_dns.*Docker.*DNS/u)
  assert.doesNotMatch(result.stderr, /synthetic/u)
})

test("failed pull output strips credentials before truncation and is omitted on filter error", t => {
  const dir = directory(t)
  for (const broken of [false, true]) {
    const result = run(`${pulls}
host_pull_attempt() {
  echo "connection refused https://user:synthetic@example.org/file?token=synthetic" > "$3"
  echo "Authorization: Bearer synthetic" >> "$3"
  return 1
}
${broken ? "host_redact_diagnostics() { cat; return 1; }" : ""}
host_pull_image "$IMAGE"`, { DIR: dir, IMAGE: image })
    assert.equal(result.status, 1, result.stderr)
    assert.doesNotMatch(result.stderr, /synthetic/u)
    assert.equal(result.stderr.includes("connection refused"), !broken)
  }
})

test("all failed sources report the fallback hint and never accept a missing digest", t => {
  for (const mode of ["failed", "wrong-digest"]) {
    const dir = directory(t)
    const result = run(`${pulls}\nhost_pull_image "$IMAGE"`, {
      DIR: dir, MODE: mode, IMAGE: image,
    })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /Unable to download.*Docker image/u)
    assert.match(result.stderr, /LINKSENSE_IMAGE_MIRROR=off/u)
    const attempts = readFileSync(path.join(dir, "pulls"), "utf8").trim().split("\n")
    assert.deepEqual(attempts, [acrImage, image])
    for (const reference of attempts) assert.ok(reference.endsWith(`@${digest}`))
    // Each failed source shows the tail of its own output, so that the cause can be read.
    const detail = new RegExp(`^Last lines of the Docker pull output \\(([^)]*)\\):\\n((?:  .*\\n)*)`, "gmu")
    const shown = [...result.stderr.matchAll(detail)].map(([, reference, lines]) => [reference, lines])
    if (mode === "failed") {
      assert.deepEqual(shown, [
        [acrImage, "  connection refused private-proxy-value\n"],
        [image, "  connection refused private-proxy-value\n"],
      ])
    } else {
      assert.deepEqual(shown, [], result.stderr)
    }
  }
})

test("a failed company mirror shows its output before the original registry succeeds", t => {
  const dir = directory(t)
  const result = run(`${pulls}\nhost_pull_image "$IMAGE"\necho "$HOST_PULLED_IMAGE"`, {
    DIR: dir, MODE: "acr-fail", IMAGE: image,
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), image)
  const shown = [...result.stderr.matchAll(/^Last lines of the Docker pull output \(([^)]*)\):\n((?:  .*\n)*)/gmu)]
    .map(([, reference, lines]) => [reference, lines])
  assert.deepEqual(shown, [[acrImage, "  connection refused private-proxy-value\n"]])
})

test("a failed pull shows the last lines of its output without escape sequences or blank lines", t => {
  const dir = directory(t)
  const result = run(`
docker() { return 1; }
host_pull_attempt() {
  {
    printf 'layer: Pulling fs layer\\r\\n'
    printf '\\033[1A\\033[2K\\rlayer: Downloading 50%% of 2MB\\r\\n'
    printf '\\r\\n'
    printf 'layer: Extracting\\r'
    printf '%s\\n' 'Error response from daemon: Get "https://registry.example/v2/": dial tcp: i/o timeout'
  } > "$3"
  return 1
}
host_pull_image "$IMAGE" "$(($(date +%s) + 600))"
`, { DIR: dir, IMAGE: image, LINKSENSE_IMAGE_MIRROR: "off" })
  assert.equal(result.status, 1, result.stderr)
  const detail = result.stderr.match(/^Last lines of the Docker pull output \([^)]*\):\n((?:  .*\n)*)/mu)
  assert.ok(detail, result.stderr)
  assert.equal(detail[1], [
    "  layer: Pulling fs layer",
    "  layer: Downloading 50% of 2MB",
    "  layer: Extracting",
    '  Error response from daemon: Get "https://registry.example/v2/": dial tcp: i/o timeout',
    "",
  ].join("\n"))
  assert.equal(result.stderr.includes("\r"), false)
})

test("all release images map to the company ACR repository by digest", () => {
  const { services } = JSON.parse(readFileSync(new URL("../../deploy/baselines/images.lock.json", import.meta.url), "utf8"))
  const references = [
    ...applicationImages.map(name => `ghcr.io/lingx-ai/linksense-${name}@${digest}`),
    ...Object.values(services),
  ]
  const result = run("for reference do host_image_mirrors \"$reference\"; done", {}, references)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.trim().split("\n"), references.map(reference => `${acr}@${reference.split("@")[1]}`))
  assert.doesNotMatch(result.stdout, /nju|dockerproxy|daocloud/u)
})

test("the company mirror can be disabled and mutable image tags fail before pulling", () => {
  const disabled = run("host_image_mirrors \"$IMAGE\"", {
    IMAGE: image, LINKSENSE_IMAGE_MIRROR: "off",
  })
  assert.equal(disabled.status, 0, disabled.stderr)
  assert.equal(disabled.stdout, "")

  const result = run(`host_pull_image ghcr.io/lingx-ai/linksense-api:latest`)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /image_digest/u)
})

test("a cached mirror digest is reused without network requests, but diagnostics still pull", t => {
  const dir = directory(t)
  writeFileSync(path.join(dir, "cache"), `${acrImage}\n`)
  const result = run(`${pulls}
host_pull_image "$IMAGE"
echo "$HOST_PULLED_IMAGE"
test ! -f "$DIR/pulls"
host_pull_image "$IMAGE" "$(($(date +%s) + 120))" probe
`, { DIR: dir, MODE: "official", IMAGE: image })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), acrImage)
  assert.deepEqual(readFileSync(path.join(dir, "pulls"), "utf8").trim().split("\n"), [acrImage])
})

for (const [edition, firstImages] of [
  ["core", ["IMAGE_LINKSENSE_WORKER", "IMAGE_LINKSENSE_API"]],
  ["full", ["IMAGE_DOCLING", "IMAGE_LINKSENSE_WORKER", "IMAGE_ELASTICSEARCH"]],
]) {
  test(`${edition} queues the largest images immediately after the host checks`, t => {
    const dir = directory(t)
    const result = run(`
${fn("release_image_keys")}
${fn("pull_release_images")}
ACTION=install
check_release_storage() { :; }
probe_host_runtime() { echo probe; }
ensure_full_host_map_count() { :; }
log_stage() { :; }
publish_tokenizer() { echo publish; }
pull_release_batch() { echo "$*"; }
pull_release_images`, { EDITION: edition, TMP_ROOT: dir })
    assert.equal(result.status, 0, result.stderr)
    const batches = result.stdout.trim().split("\n")
    const bulk = batches.pop().split(" ")
    assert.deepEqual(batches, ["IMAGE_BUSYBOX IMAGE_POSTGRES", "probe", ...(edition === "full" ? ["tokenizer", "publish"] : [])])
    assert.deepEqual(bulk.slice(0, firstImages.length), firstImages)
    const keys = [...batches[0].split(" "), ...bulk]
    assert.ok(keys.includes("IMAGE_GATEWAY"))
    assert.equal(keys.length, edition === "full" ? 13 : 11)
    assert.equal(new Set(keys).size, keys.length)
    assert.equal(keys.includes("IMAGE_ELASTICSEARCH"), edition === "full")
  })
}

const downloadStage = `
${[
  "pull_release_images", "pull_release_batch", "run_release_downloads", "pull_image", "reuse_installed_image", "download_tokenizer",
  "tokenizer_value", "download_verified", "verify_file", "sha256_file", "ensure_full_host_map_count", "cleanup", "on_exit", "fail",
].map(fn).join("\n")}
release_image_keys() { printf '%s\\n' IMAGE_BUSYBOX IMAGE_POSTGRES IMAGE_LINKSENSE_API IMAGE_WEB IMAGE_MIGRATE IMAGE_RUNNER IMAGE_WORKER; }
check_release_storage() { :; }
probe_host_runtime() { :; }
restore_pre_migration_upgrade() { :; }
PROGRAM=fixture
ACTION=upgrade
LAST_STAGE=download
DIAGNOSTICS_READY=false
UPGRADE_MIGRATION_STARTED=false
INSTALL_STARTED_EPOCH=
RELEASE_DOWNLOAD_JOBS=
TMP_ROOT=$DIR/temporary
INSTALL_DIR=$DIR/install
mkdir "$TMP_ROOT" "$INSTALL_DIR"
trap on_exit EXIT
trap 'exit 130' HUP INT TERM
`
const stageEnvironment = {
  IMAGE_BUSYBOX: `docker.io/library/busybox@sha256:${"f".repeat(64)}`,
  IMAGE_POSTGRES: `docker.io/library/postgres@sha256:${"1".repeat(64)}`,
  IMAGE_LINKSENSE_API: image,
  IMAGE_WEB: `ghcr.io/lingx-ai/linksense-web@sha256:${"b".repeat(64)}`,
  IMAGE_MIGRATE: `ghcr.io/lingx-ai/linksense-migrate@sha256:${"c".repeat(64)}`,
  IMAGE_RUNNER: `ghcr.io/lingx-ai/linksense-runner@sha256:${"d".repeat(64)}`,
  IMAGE_WORKER: `ghcr.io/lingx-ai/linksense-worker@sha256:${"e".repeat(64)}`,
  TOKENIZER_FILE_COUNT: "1",
  TOKENIZER_FILE_1_PATH: "tokenizer.json",
  TOKENIZER_FILE_1_URL: "https://huggingface.co/fixture/tokenizer.json",
  TOKENIZER_FILE_1_SIZE: "7",
  TOKENIZER_FILE_1_SHA256: createHash("sha256").update("fixture").digest("hex"),
}

test("image timings record verified cache, mirror and fallback costs without registry addresses", t => {
  const dir = directory(t)
  const result = run(`${downloadStage}
${pulls}
${fn("write_stage_timings")}
echo "$IMAGE_BUSYBOX" > "$DIR/cache"
MODE=success
pull_results=$TMP_ROOT/release-downloads
mkdir "$pull_results"
pull_index=0
pull_total=3
pull_release_batch IMAGE_BUSYBOX IMAGE_POSTGRES
MODE=acr-fail
pull_release_batch IMAGE_LINKSENSE_API
STAGE_TIMING_NAME=images
STAGE_TIMING_EPOCH=$(date +%s)
STAGE_TIMINGS=
write_stage_timings
cat "$INSTALL_DIR/install-timings.env"`, { ...stageEnvironment, DIR: dir, EDITION: "core" })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /^TIMINGS_STAGE_COUNT=1$/mu)
  for (const [role, source] of [["BUSYBOX", "cache"], ["POSTGRES", "mirror"], ["LINKSENSE_API", "origin"]]) {
    assert.match(result.stdout, new RegExp(`^TIMINGS_IMAGE_${role}_SOURCE=${source}$`, "mu"))
    assert.match(result.stdout, new RegExp(`^TIMINGS_IMAGE_${role}_SECONDS=[0-9]+$`, "mu"))
  }
  assert.doesNotMatch(result.stdout, /ghcr|aliyuncs|sha256|docker\.io/u)
})

// Each download finishes only once the given number of downloads has started,
// which proves both that every slot is used and that a freed slot is refilled.
const downloadSlots = 2
for (const edition of ["core", "full"]) {
  test(`${edition} fills ${downloadSlots} download slots, refills a free slot and returns the selected references`, t => {
    const dir = directory(t)
    const result = run(`${downloadStage}
fixture_work() {
  printf 'start %s\\n' "$1" >> "$DIR/trace"
  fixture_i=0
  while [ "$(grep -c '^start ' "$DIR/trace")" -lt "$2" ]; do
    fixture_i=$((fixture_i + 1))
    [ "$fixture_i" -lt 100 ] || fail "Download slots were not refilled."
    /bin/sleep 0.05
  done
  printf 'finish %s\\n' "$1" >> "$DIR/trace"
}
docker() { [ "$1:$2" = image:inspect ] && [ -f "$DIR/\${3##*@}" ]; }
host_pull_attempt() {
  case "$1" in
    *"@\${IMAGE_BUSYBOX##*@}"|*"@\${IMAGE_POSTGRES##*@}") ;;
    "$ACR_IMAGE") fixture_work "$1" ${downloadSlots + 1} ;;
    *) fixture_work "$1" ${downloadSlots} ;;
  esac
  touch "$DIR/\${1##*@}"
}
host_download() {
  fixture_work tokenizer ${downloadSlots}
  printf fixture > "$2"
}
pull_release_images
if [ "$EDITION" = full ]; then
  [ "$(cat "$TMP_ROOT/tokenizer/tokenizer.json")" = fixture ]
else
  [ ! -e "$TMP_ROOT/tokenizer" ]
fi
for release_key in $(release_image_keys); do
  eval "printf '%s\\n' \\"\\\${$release_key}\\""
done`, { ...stageEnvironment, DIR: dir, EDITION: edition, ACR_IMAGE: acrImage })
    assert.equal(result.status, 0, result.stderr)
    const expectedImages = Object.entries(stageEnvironment)
      .filter(([key]) => key.startsWith("IMAGE_"))
      .map(([, reference]) => `${acr}@${reference.split("@")[1]}`)
    assert.deepEqual(result.stdout.trim().split("\n"), expectedImages)
    const active = new Set()
    let maxActive = 0
    const started = []
    for (const line of readFileSync(path.join(dir, "trace"), "utf8").trim().split("\n")) {
      const [event, reference] = line.split(" ")
      if (event === "start") {
        active.add(reference)
        started.push(reference)
      } else {
        assert.ok(active.delete(reference), line)
      }
      maxActive = Math.max(maxActive, active.size)
    }
    assert.equal(started.slice(0, downloadSlots).includes("tokenizer"), edition === "full")
    assert.deepEqual(started.sort(), [...expectedImages.slice(2), ...(edition === "full" ? ["tokenizer"] : [])].sort())
    assert.equal(maxActive, downloadSlots)
    assert.equal(active.size, 0)
  })
}

// An upgrade starts the tokenizer download and the first image in the two
// download slots, so the fixtures below wait for that image's client to prove
// that both downloads are live at once.
const upgradeFirstImage = "IMAGE_LINKSENSE_API"
for (const [action, mode] of [
  ["upgrade", "signal"],
  ["upgrade", "image failure"],
  ["upgrade", "tokenizer size mismatch"],
  ["upgrade", "signal during PTY startup"],
  ["install", "signal"],
  ["install", "tokenizer size mismatch"],
]) {
  test(`${action}: ${mode} aborts the download stage and stops clients before releasing the lock`, t => {
    const dir = directory(t)
    const docker = path.join(dir, "docker")
    writeFileSync(docker, `#!/bin/sh
set -eu
case "$1" in
  image)
    case "$3" in "$IMAGE_BUSYBOX"|"$IMAGE_POSTGRES") exit 0 ;; esac
    exit 1 ;;
  pull)
    test -t 1
    printf '%s\\n' "$$" > "$DIR/client.\${2##*@}"
    if [ "$MODE" = "image failure" ] && [ "$2" = "$IMAGE_LINKSENSE_API" ]; then
      # Fail only once the tokenizer download is live in the other slot.
      until [ -s "$DIR/client.curl" ]; do /bin/sleep 0.05; done
      exit 1
    fi
    exec /bin/sleep 7 ;;
esac
exit 99
`, { mode: 0o755 })
    writeFileSync(path.join(dir, "curl"), `#!/bin/sh
set -eu
printf '%s\\n' "$1" >> "$DIR/requests"
printf '%s\\n' "$$" > "$DIR/client.curl"
if [ "$MODE" = "tokenizer size mismatch" ]; then
  if [ "$TEST_ACTION" = upgrade ]; then
    until [ -s "$DIR/client.\${${upgradeFirstImage}##*@}" ]; do /bin/sleep 0.05; done
  fi
  for target do :; done
  printf fixture > "$target"
  exit 0
fi
exec /bin/sleep 7
`, { mode: 0o755 })
    const result = run(`${downloadStage}
DOCKER_CLI=$DIR/docker
ACTION=$TEST_ACTION
probe_host_runtime() { probe_map_count=262144; touch "$DIR/probed"; }
log_stage() { :; }
publish_tokenizer() { touch "$DIR/published"; }
host_unlock_installation() {
  test -d "$TMP_ROOT" || printf 'early tmp cleanup\\n' >> "$DIR/escape"
  for client_file in "$DIR"/client.*; do
    [ -f "$client_file" ] || continue
    IFS= read -r client_pid < "$client_file"
    if kill -0 "$client_pid" 2>/dev/null; then printf 'live client %s\\n' "$client_file" >> "$DIR/escape"; fi
  done
  touch "$DIR/unlocked"
}
if [ "$MODE" = "signal during PTY startup" ]; then
  script() {
    touch "$DIR/pty-started"
    while [ -f "$LINKSENSE_PULL_ACTIVE" ]; do /bin/sleep 0.05; done
    exec "$REAL_SCRIPT" "$@"
  }
fi
case "$MODE" in
  signal)
    (
      until [ -s "$DIR/client.curl" ]; do /bin/sleep 0.05; done
      if [ "$ACTION" = upgrade ]; then
        until [ -s "$DIR/client.\${${upgradeFirstImage}##*@}" ]; do /bin/sleep 0.05; done
      fi
      kill -TERM "$$"
    ) & ;;
  'signal during PTY startup')
    # macOS Bash 3.2 can miss a shell-only SIGINT while waiting for a foreground command.
    (until [ -f "$DIR/pty-started" ]; do /bin/sleep 0.05; done
     kill -TERM "$$") & ;;
esac
if [ "$ACTION" = install ]; then
  touch "$INSTALL_DIR/install.pending"
fi
pull_release_images
touch "$DIR/activated"
`, {
      ...stageEnvironment,
      DIR: dir,
      PATH: `${dir}:${process.env.PATH}`,
      REAL_SCRIPT: "/usr/bin/script",
      LINKSENSE_IMAGE_MIRROR: "off",
      EDITION: mode === "signal during PTY startup" ? "core" : "full",
      TEST_ACTION: action,
      MODE: mode,
      TOKENIZER_FILE_1_SIZE: mode === "tokenizer size mismatch" ? "8" : stageEnvironment.TOKENIZER_FILE_1_SIZE,
    })
    const diagnostic = [result.error?.code, result.signal, result.stderr].filter(Boolean).join("\n")
    assert.equal(result.status, mode.startsWith("signal") ? 130 : 1, diagnostic)
    if (mode === "image failure") assert.match(result.stderr, /\[LS_HOST_pull\]/u)
    if (mode === "tokenizer size mismatch") assert.match(result.stderr, /Size mismatch for tokenizer file/u)
    if (mode === "signal during PTY startup") {
      assert.equal(existsSync(path.join(dir, "pty-started")), true)
      assert.deepEqual(readdirSync(dir).filter(file => file.startsWith("client.")), [])
    } else {
      assert.equal(existsSync(path.join(dir, "client.curl")), true)
      assert.equal(existsSync(path.join(dir, `client.${stageEnvironment[upgradeFirstImage].split("@")[1]}`)), action === "upgrade")
      assert.equal(readFileSync(path.join(dir, "requests"), "utf8").trim().split("\n").length, 1)
    }
    if (action === "install") {
      assert.equal(existsSync(path.join(dir, "probed")), true)
      assert.equal(existsSync(path.join(dir, "install", "install.pending")), true)
      assert.equal(existsSync(path.join(dir, "install", "install-state.env")), false)
      assert.equal(existsSync(path.join(dir, `client.${digest}`)), false)
    }
    assert.equal(existsSync(path.join(dir, "escape")), false)
    assert.equal(existsSync(path.join(dir, "unlocked")), true)
    assert.equal(existsSync(path.join(dir, "temporary")), false)
    assert.equal(existsSync(path.join(dir, "published")), false)
    assert.equal(existsSync(path.join(dir, "activated")), false)
  })
}

test("a standalone Docker pull cleans up only its own progress files", t => {
  const dir = directory(t)
  const unrelated = path.join(dir, "unrelated")
  mkdirSync(unrelated)
  writeFileSync(path.join(unrelated, "keep"), "untouched")
  const result = run(`
script() { :; }
unset HOST_PULL_PROGRESS_DIR
TMP_ROOT=$DIR
host_pull_attempt "$IMAGE" 3 "$DIR/pull.log"`, { DIR: dir, IMAGE: image, host_progress_file: unrelated })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(readFileSync(path.join(unrelated, "keep"), "utf8"), "untouched")
})

const waitForPullClient = `
fixture_wait_for_pull_client() {
  fixture_wait=0
  while [ ! -s "$DIR/client-pid" ]; do
    fixture_wait=$((fixture_wait + 1))
    [ "$fixture_wait" -lt 500 ] || return 1
    /bin/sleep 0.01
  done
}
`

// A lone pull keeps a fixed cap: nothing else can vouch for a source that prints nothing.
// Zero-byte, metadata-only and cached-layer lines are stopped by that cap only.
for (const [scenario, expected] of [["progress", 0], ["cursor-movement", 0], ["unterminated-progress", 0], ["extracting", 0], ["zero-bytes", 124], ["metadata", 124], ["cached-layer", 124], ["ignores-term", 124], ["transfer-limit", 124], ["failure", 1]]) {
  test(`the PTY watchdog handles ${scenario} without using metadata as downloaded bytes`, async t => {
    const dir = directory(t)
    const command = path.join(dir, "docker")
    writeFileSync(command, `#!/bin/sh
test -t 1 || exit 99
echo $$ > "$DIR/client-pid"
case "$SCENARIO" in
  progress) printf 'layer: Downloading [=>] 1kB/2MB\\r'; /bin/sleep 2; echo 'layer: Download complete' ;;
  cursor-movement)
    printf '\\033[1A\\033[2K\\rlayer: Downloading [=>] 1kB/2MB\\r\\033[1Blayer2: Verifying Checksum\\n'
    /bin/sleep 2
    echo 'layer: Download complete' ;;
  unterminated-progress) printf 'layer: Downloading 1kB/2MB'; /bin/sleep 2; echo 'layer: Download complete' ;;
  extracting) printf 'layer: Extracting 1 s\\r'; /bin/sleep 2; echo 'layer: Pull complete' ;;
  zero-bytes) echo 'layer: Downloading [>] 0B/2MB'; /bin/sleep 8 ;;
  metadata) echo 'layer: Pulling fs layer'; /bin/sleep 8 ;;
  cached-layer) echo 'layer: Pull complete'; /bin/sleep 8 ;;
  ignores-term) trap '' TERM HUP; while :; do :; done ;;
  transfer-limit) echo 'layer: Downloading 1kB/2MB'; while :; do :; done ;;
  failure) exit 1 ;;
esac
`, { mode: 0o755 })
    // Measure watchdog deadlines after the real PTY client is running, so
    // macOS process startup does not consume the fixture's one-second window.
    const result = run(`${waitForPullClient}
date() {
  if [ ! -f "$DIR/clock-started" ]; then
    fixture_wait_for_pull_client
    touch "$DIR/clock-started"
  fi
  command date "$@"
}
DOCKER_CLI="$DIR/docker"
host_pull_attempt "$IMAGE" ${scenario === "transfer-limit" ? 1 : 5} "$DIR/pull.log"`, {
      DIR: dir, SCENARIO: scenario, IMAGE: image,
    })
    assert.equal(result.status, expected, result.stderr)
    if (scenario === "progress" || scenario === "extracting") {
      assert.match(result.stderr, /Progress after \d+s: .*(Downloading|Extracting)/u)
    }
    if (scenario === "cursor-movement") {
      assert.match(result.stderr, /^Progress after \d+s: layer2: Verifying Checksum$/mu)
    }
    const pid = Number(readFileSync(path.join(dir, "client-pid"), "utf8").trim())
    await assertProcessExited(pid)
  })
}

// Inside a batch the cap becomes a stall budget shared by every concurrent pull.
// The pull under test prints nothing after its first line, like an image that is
// queued behind other downloads; the clock is scripted so the boundary is exact.
// Without the last case the first one would also pass if the shared clock were
// never read, because this pull's own last progress is older than the budget.
for (const [peerProgress, expected] of [[4, 0], [3, 124], [null, 124]]) {
  test(`a batched pull with no output of its own is ${expected === 0 ? "kept while a concurrent pull progressed 4s ago" : `stopped once no pull progressed for the whole 5s budget (peer ${peerProgress === null ? "absent" : `at +${peerProgress}s`})`}`, async t => {
    const dir = directory(t)
    const progress = path.join(dir, "progress")
    mkdirSync(progress)
    // The peer last reported progress at 100 + peerProgress; the clock reads 108.
    if (peerProgress !== null) writeFileSync(path.join(progress, "peer"), `${100 + peerProgress}\n`)
    writeFileSync(path.join(dir, "docker"), `#!/bin/sh
echo $$ > "$DIR/client-pid"
echo 'layer: Pulling fs layer'
until [ -f "$DIR/sample-progress" ]; do /bin/sleep 0.05; done
exec /bin/sleep 2
`, { mode: 0o755 })
    const result = run(`${waitForPullClient}
date() {
  if [ ! -f "$DIR/clock" ]; then
    touch "$DIR/clock"
    printf '100\\n'
  else
    fixture_wait_for_pull_client || exit 98
    touch "$DIR/sample-progress"
    printf '108\\n'
  fi
}
DOCKER_CLI="$DIR/docker"
HOST_PULL_PROGRESS_DIR="$DIR/progress"
host_pull_attempt "$IMAGE" 5 "$DIR/pull.log" "$((108 + 600))" || fixture_status=$?
echo "status=\${fixture_status:-0}"
`, { DIR: dir, IMAGE: image })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), `status=${expected}`)
    assert.deepEqual(readdirSync(progress), peerProgress === null ? [] : ["peer"])
    const pid = Number(readFileSync(path.join(dir, "client-pid"), "utf8").trim())
    await assertProcessExited(pid)
  })
}

// Docker redraws a downloading layer ten times a second even when no byte moves,
// and prints metadata for queued layers, so neither may keep a stalled batch alive.
for (const [scenario, expected] of [["redrawn", 124], ["moving", 0], ["deadline", 124]]) {
  test(`a batched pull printing ${scenario} progress lines is ${expected === 0 ? "kept" : "stopped"}`, async t => {
    const dir = directory(t)
    mkdirSync(path.join(dir, "progress"))
    writeFileSync(path.join(dir, "docker"), `#!/bin/sh
echo $$ > "$DIR/client-pid"
printf 'q: Pulling fs layer\\r\\n'
fixture_i=0
while [ ! -f "$DIR/release" ]; do
  fixture_i=$((fixture_i + 1))
  case "$SCENARIO" in
    # Redrawn ten times a second, like Docker, without a byte moving.
    redrawn) printf 'q: Downloading [=>                 ]  55.4kB/2MB\\r' ;;
    moving) printf 'q: Downloading [=>                 ]  %s.4kB/2MB\\r' "$fixture_i" ;;
    deadline) printf 'q: Downloading [=>                 ]  %s.4kB/2MB\\r' "$fixture_i" ;;
  esac
  /bin/sleep 0.1
done
`, { mode: 0o755 })
    const result = run(`${waitForPullClient}
date() {
  if [ ! -f "$DIR/clock" ]; then
    # Register the batch before launch, then advance simulated time only
    # once the PTY client is running, even on a busy host.
    echo 100 > "$DIR/clock"
  else
    fixture_wait_for_pull_client || exit 98
    echo $(( $(cat "$DIR/clock") + 2 )) > "$DIR/clock"
  fi
  cat "$DIR/clock"
}
DOCKER_CLI="$DIR/docker"
HOST_PULL_PROGRESS_DIR="$DIR/progress"
( /bin/sleep 7; touch "$DIR/release" ) &
host_pull_attempt "$IMAGE" 5 "$DIR/pull.log" "$DEADLINE" || fixture_status=$?
echo "status=\${fixture_status:-0}"
`, {
      DIR: dir, IMAGE: image, SCENARIO: scenario,
      // A deadline reached on the second reading stops a pull whose bytes keep moving.
      DEADLINE: scenario === "deadline" ? "104" : "708",
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), `status=${expected}`)
    assert.deepEqual(readdirSync(path.join(dir, "progress")), [])
    const pid = Number(readFileSync(path.join(dir, "client-pid"), "utf8").trim())
    await assertProcessExited(pid)
  })
}

test("a pull stopped by the watchdog shows the progress it stopped at", async t => {
  const dir = directory(t)
  writeFileSync(path.join(dir, "docker"), `#!/bin/sh
test -t 1 || exit 99
echo $$ > "$DIR/client-pid"
printf 'layer: Pulling fs layer\\r\\n'
printf 'layer: Downloading [=>                 ]  1kB/2MB\\r'
exec /bin/sleep 20
`, { mode: 0o755 })
  // A deadline three seconds away caps this lone attempt at three seconds.
  const result = run(`
docker() { return 1; }
DOCKER_CLI="$DIR/docker"
host_pull_image "$IMAGE" "$(($(date +%s) + 3))"
`, { DIR: dir, IMAGE: image, LINKSENSE_IMAGE_MIRROR: "off" })
  assert.equal(result.status, 1, result.stderr)
  const shown = [...result.stderr.matchAll(/^Last lines of the Docker pull output \(([^)]*)\):\n((?:  .*\n)*)/gmu)]
    .map(([, reference, lines]) => [reference, lines])
  assert.deepEqual(shown, [[image, "  layer: Pulling fs layer\n  layer: Downloading [=>                 ]  1kB/2MB\n"]])
  // The pull is reported as failed after its output has been shown.
  assert.ok(result.stderr.indexOf("Last lines of the Docker pull output") < result.stderr.search(/Unable to download.*Docker image/u))
  const pid = Number(readFileSync(path.join(dir, "client-pid"), "utf8").trim())
  await assertProcessExited(pid)
})

for (const check of [false, true]) {
  test(`disk preflight reserves only missing images for ${check ? "conversion --check" : "a fresh installation"}`, t => {
    const dir = directory(t)
    const result = run(`
${fn("check_release_storage")}
${fn("reuse_installed_image")}
release_image_keys() { echo IMAGE_BUSYBOX IMAGE_POSTGRES IMAGE_LINKSENSE_API; }
host_storage() { echo "limits=$2,$3"; }
docker() {
  case "$1:$2" in
    info:--format) echo "$DIR" ;;
    image:inspect) echo "$3" >> "$DIR/inspections"; test "$3" = "$IMAGE_POSTGRES" ;;
    *) return 1 ;;
  esac
}
check_release_storage
if [ "$LINKSENSE_CONVERT_CHECK" = true ]; then echo "count=$disk_uncached_images/$disk_target_images"; fi
`, { ...stageEnvironment, DIR: dir, HOST_OS: "Linux", EDITION: "full", ACTION: check ? "convert" : "install", LINKSENSE_CONVERT_CHECK: String(check), LINKSENSE_IMAGE_MIRROR: "off" })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /^limits=4202496,80256$/mu)
    assert.match(result.stderr, /2\/3.*4104 MiB.*80256/u)
    if (check) assert.match(result.stdout, /^count=2\/3$/mu)
    assert.deepEqual(readFileSync(path.join(dir, "inspections"), "utf8").trim().split("\n"), [
      stageEnvironment.IMAGE_BUSYBOX, stageEnvironment.IMAGE_POSTGRES, image,
    ])
  })
}

for (const [edition, missing, mib, inodes] of [
  ["core", "all", 12936, 292756],
  ["full", "all", 23432, 427756],
  ["full", "IMAGE_BUSYBOX", 2056, 10256],
  ["full", "IMAGE_DOCLING", 10240, 140000],
  ["core", "IMAGE_LINKSENSE_RUNNER", 3840, 90000],
  ["core", "IMAGE_LINKSENSE_WORKER", 6912, 100000],
  ["full", "none", 2048, 10000],
]) {
  test(`${edition} takes disk and inode reserves from missing roles (${missing}), ignoring inactive containerd`, t => {
    const result = run(`
${fn("check_release_storage")}
${fn("release_image_keys")}
for key in $(release_image_keys); do export "$key=$key"; done
reuse_installed_image() { return 1; }
host_image_mirrors() { :; }
host_cached_image() { [ "$MISSING" != all ] && [ "$1" != "$MISSING" ]; }
docker() { case "$3" in '{{.DockerRootDir}}') echo "$DIR" ;; '{{.Driver}}') echo overlay2 ;; *) exit 90 ;; esac; }
containerd() { echo "root = '$DIR'"; }
host_storage() { echo "$2 $3"; }
check_release_storage`, { DIR: directory(t), HOST_OS: "Linux", EDITION: edition, MISSING: missing })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), `${mib * 1024} ${inodes}`)
  })
}

for (const probe of ["check_full_cpu", "check_release_storage"]) {
  test(`${probe} uses the cached BusyBox alias without replacing the pinned origin`, t => {
    const dir = directory(t)
    const busybox = stageEnvironment.IMAGE_BUSYBOX
    const alias = `near.example/team/linksense@${busybox.split("@")[1]}`
    const result = run(`
${fn(probe)}
${fn("reuse_installed_image")}
${fn("pull_image")}
release_image_keys() { echo IMAGE_BUSYBOX; }
log() { :; }
docker() {
  case "$1:$2" in
    info:--format) echo "$DIR" ;;
    image:inspect) test "$3" = "$BUSYBOX_IMAGE" ;;
    run:--pull=never)
      printf '%s\\n' "$@" > "$DIR/args"
      case "$*" in *"df -Pk"*) printf 'blocks\\n/ x x 99999999\\ninodes\\n/ x x 99999999\\n' ;; esac ;;
    *) return 1 ;;
  esac
}
${probe}
echo "$IMAGE_BUSYBOX"`, {
      DIR: dir, EDITION: "full", LINKSENSE_PLATFORM: "linux-amd64", HOST_OS: "Darwin",
      ACTION: "repair", IMAGE_BUSYBOX: busybox, BUSYBOX_IMAGE: alias,
    })
    assert.equal(result.status, 0, result.stderr)
    assert.ok(readFileSync(path.join(dir, "args"), "utf8").split("\n").includes(alias))
    assert.equal(result.stdout.trim(), busybox)
  })
}

test("a cached installed alias evicted after preflight falls back to the original manifest digest", t => {
  const dir = directory(t)
  const result = run(`
${fn("check_release_storage")}
${fn("reuse_installed_image")}
${fn("pull_image")}
release_image_keys() { echo IMAGE_LINKSENSE_API; }
host_storage() { :; }
docker() {
  case "$1:$2" in
    info:--format) echo "$DIR" ;;
    image:inspect) test -f "$DIR/cached" && test "$3" = "$LINKSENSE_API_IMAGE" ;;
    *) return 1 ;;
  esac
}
touch "$DIR/cached"
check_release_storage
rm "$DIR/cached"
host_pull_image() { HOST_PULLED_IMAGE=$1; }
pull_image IMAGE_LINKSENSE_API
echo "$IMAGE_LINKSENSE_API"`, { DIR: dir, EDITION: "core", HOST_OS: "Linux", ACTION: "repair", IMAGE_LINKSENSE_API: image, LINKSENSE_API_IMAGE: mirror })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), image)
})

test("disk preflight counts exact mirror digests already cached before the runtime config was saved", t => {
  const dir = directory(t)
  writeFileSync(path.join(dir, "cache"), `${acrImage}\n`)
  const result = run(`
${fn("check_release_storage")}
${fn("reuse_installed_image")}
release_image_keys() { echo IMAGE_LINKSENSE_API; }
host_storage() { echo "$2 $3"; }
docker() {
  case "$1:$2" in
    info:--format) echo "$DIR" ;;
    image:inspect) grep -Fqx "$3" "$DIR/cache" ;;
    *) return 1 ;;
  esac
}
check_release_storage
echo "$IMAGE_LINKSENSE_API"
`, { DIR: dir, EDITION: "full", HOST_OS: "Linux", IMAGE_LINKSENSE_API: image })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /^2097152 10000$/mu)
  assert.ok(result.stdout.endsWith(`${image}\n`))
})

// Docker 29 can keep its images in a containerd root outside the default
// directory, so the space check has to follow the configured root (#140).
// A dump that cannot be read falls back to the default directory instead of
// skipping the check, so the custom root is not checked in those cases.
for (const [name, dump, exit, checksCustomRoot] of [
  ["a single-quoted root after a migration warning", "WARN[0000] migrated\nversion = 4\nroot = '$CUSTOM'\nstate = '/run/containerd'\n", 0, true],
  ["a double-quoted root", 'version = 4\nroot = "$CUSTOM"\n', 0, true],
  ["output without a root", "version = 4\nstate = '/run/containerd'\n", 0, false],
  ["a failed dump", "root = '$CUSTOM'\n", 1, false],
  ["a missing containerd command", null, 0, false],
]) {
  test(`disk preflight checks the containerd root from ${name}`, t => {
    const dir = directory(t)
    const customRoot = path.join(dir, "custom-root")
    mkdirSync(path.join(dir, "docker"))
    mkdirSync(customRoot)
    if (dump !== null) {
      writeFileSync(path.join(dir, "containerd"), `#!/bin/sh
[ "$1:$2" = config:dump ] || exit 2
printf '%s' "$DUMP"
exit "$EXIT"
`, { mode: 0o755 })
    }
    const result = run(`
${fn("check_release_storage")}
${fn("reuse_installed_image")}
release_image_keys() { echo IMAGE_LINKSENSE_API; }
host_storage() { echo "$1"; }
docker() {
  case "$1:$2" in
    info:--format) echo "$DIR/docker" ;;
    *) return 1 ;;
  esac
}
check_release_storage
`, {
      DIR: dir, EDITION: "full", HOST_OS: "Linux", IMAGE_LINKSENSE_API: image,
      PATH: `${dir}:${process.env.PATH}`,
      DUMP: dump === null ? "" : dump.replaceAll("$CUSTOM", customRoot),
      EXIT: String(exit),
    })
    assert.equal(result.status, 0, result.stderr)
    const checked = result.stdout.trim().split("\n")
    assert.equal(checked[0], path.join(dir, "docker"))
    assert.equal(checked.includes(customRoot), checksCustomRoot)
  })
}

for (const [edition, resume, failure] of [
  ["core", false, ""],
  ["full", false, ""],
  ["full", true, ""],
  ["core", false, "storage"],
  ["core", false, "busybox"],
  ["full", false, "storage"],
  ["full", false, "busybox"],
  ["full", true, "postgres"],
  ["full", false, "publish"],
  ["full", false, "bulk"],
]) {
  const outcome = failure === "publish"
    ? "resumes after tokenizer publication fails before bulk pulls"
    : failure === "bulk"
      ? "resumes after a bulk pull fails following successful tokenizer publication"
      : failure ? `stops before bulk pulls when ${failure} fails` : "probes the selected images before bulk pulls"
  test(`${edition} ${resume ? "resumed" : "fresh"} install ${outcome}`, t => {
    const dir = directory(t)
    const busybox = `docker.io/library/busybox@sha256:${"b".repeat(64)}`
    const postgres = `docker.io/library/postgres@sha256:${"c".repeat(64)}`
    const busyboxAcr = `${acr}@${busybox.split("@")[1]}`
    const postgresAcr = `${acr}@${postgres.split("@")[1]}`
    const busyboxLocal = busybox.replace("docker.io/library", "local.example/mirror")
    const postgresLocal = postgres.replace("docker.io/library", "local.example/mirror")
    const selectedBusybox = resume ? busyboxLocal : busyboxAcr
    const selectedPostgres = resume ? postgresLocal : postgres
    writeFileSync(path.join(dir, "cache"), resume ? `${busyboxLocal}\n${postgresLocal}\n` : "")
    const source = `
${[
  "install_action", "read_install_checkpoint", "pull_images", "pull_release_images", "pull_release_batch", "run_release_downloads", "pull_image", "reuse_installed_image",
  "check_release_storage", "probe_host_runtime", "probe_postgres_runtime", "ensure_full_host_map_count", "write_pending_state",
  "load_strict_env", "require_loaded_keys", "fail",
].map(fn).join("\n")}
record() { printf '%s\\n' "$*" >> "$DIR/trace"; }
log_stage() { record "$1"; }
release_image_keys() { printf '%s\\n' IMAGE_BUSYBOX IMAGE_LINKSENSE_API IMAGE_POSTGRES; }
verify_private_file() { test -f "$1"; }
verify_fresh_targets() { record fresh; }
validate_resource_budget() { record budget; }
write_env() { validate_resource_budget fresh; printf 'POSTGRES_PASSWORD=fixture\\n' > "$INSTALL_DIR/.env"; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; LINKSENSE_VERSION=$RELEASE_VERSION; LINKSENSE_EDITION=$EDITION; }
fetch_release_resources() { :; }
install_resources() { :; }
compose() { test "$*" = 'config --quiet'; }
host_storage() {
  if [ "$1" = "$DIR" ]; then record storage; fi
  [ "$FAILURE" != storage ] || host_fail storage fixture
}
docker() {
  case "$1:$2" in
    info:--format)
      case "$3" in '{{.DockerRootDir}}') printf '%s\\n' "$DIR" ;; *) echo true ;; esac ;;
    image:inspect) grep -Fqx "$3" "$DIR/cache" ;;
    create:--label)
      for arg do
        case "$arg" in
          *@"\${IMAGE_BUSYBOX#*@}") probe=busybox; reference=$arg ;;
          *@"\${IMAGE_POSTGRES#*@}") probe=postgres; reference=$arg ;;
        esac
      done
      record "create $reference"
      grep -Fqx "$reference" "$DIR/cache" || return 1
      [ "$FAILURE" != busybox ] || return 1
      printf '%s\\n' "$probe" ;;
    rm:*) : ;;
    *) return 99 ;;
  esac
}
host_bounded() {
  test "$3:$4" = start:--attach
  record "start $5"
  [ "$FAILURE:$5" != postgres:postgres ] || return 1
  printf '262144\\n'
}
host_pull_attempt() {
  record "pull $1"
  [ "$1" != "$POSTGRES_ACR" ] || return 124
  if [ "$FAILURE" = bulk ] && { [ "$1" = "$API_ACR" ] || [ "$1" = "$IMAGE_LINKSENSE_API" ]; }; then
    test -f "$DIR/tokenizer-published"
    return 124
  fi
  printf '%s\\n' "$1" >> "$DIR/cache"
}
download_tokenizer() { record tokenizer; }
write_and_activate_runtime_env() { record "activate $IMAGE_BUSYBOX $IMAGE_POSTGRES"; }
publish_tokenizer() {
  [ "$EDITION" = full ] || return 0
  test -f "$INSTALL_DIR/install.pending"
  test ! -e "$INSTALL_DIR/install-state.env"
  record "publish $IMAGE_BUSYBOX"
  if [ "$FAILURE" = publish ]; then
    printf 'fixture tokenizer publication failed\\n' >&2
    return 42
  fi
  touch "$DIR/tokenizer-published"
}
create_install_volumes() { record volumes; exit 0; }
HOST_OS=Linux
ACTION=install
INSTALL_DIR=$DIR/install
TMP_ROOT=$(mktemp -d "$DIR/temporary.XXXXXXXX")
RELEASE_DOWNLOAD_JOBS=
LINKSENSE_PLATFORM=linux-amd64
RELEASE_VERSION=v0.3.15
MANIFEST_SHA256=${"d".repeat(64)}
if [ "$RESUME" = true ]; then
  mkdir "$INSTALL_DIR"
  write_pending_state
  printf '%s\\n' "BUSYBOX_IMAGE=$BUSYBOX_LOCAL" "POSTGRES_IMAGE=$POSTGRES_LOCAL" > "$INSTALL_DIR/.env"
fi
install_action`
    const environment = {
      DIR: dir, EDITION: edition, RESUME: String(resume), FAILURE: failure,
      IMAGE_BUSYBOX: busybox, IMAGE_POSTGRES: postgres, IMAGE_LINKSENSE_API: image,
      BUSYBOX_LOCAL: busyboxLocal, POSTGRES_LOCAL: postgresLocal, POSTGRES_ACR: postgresAcr, API_ACR: acrImage,
    }
    const result = run(source, environment)
    assert.equal(result.status, failure === "publish" ? 42 : Number(Boolean(failure)), result.stderr)
    const trace = readFileSync(path.join(dir, "trace"), "utf8").trim().split("\n")
    const comesBefore = (first, second) => {
      assert.ok(trace.includes(first) && trace.indexOf(first) < trace.indexOf(second), trace.join("\n"))
    }
    comesBefore("budget", "storage")
    assert.equal(trace.filter(event => event === "storage").length, 1)
    const stageFour = trace.find(event => event.startsWith("Stage 4/7:"))
    if (failure === "publish" || failure === "bulk") {
      comesBefore("start postgres", stageFour)
      comesBefore(stageFour, "tokenizer")
      comesBefore("tokenizer", `publish ${selectedBusybox}`)
      if (failure === "publish") {
        assert.match(result.stderr, /fixture tokenizer publication failed/u)
        assert.ok(!trace.includes(`pull ${acrImage}`), trace.join("\n"))
      } else {
        assert.match(result.stderr, /\[LS_HOST_pull\]/u)
        comesBefore(`publish ${selectedBusybox}`, `pull ${acrImage}`)
        comesBefore(`pull ${acrImage}`, `pull ${image}`)
      }
      assert.equal(existsSync(path.join(dir, "tokenizer-published")), failure === "bulk")
      assert.ok(!trace.some(event => event === "volumes" || event.startsWith("activate ")), trace.join("\n"))
      const pending = path.join(dir, "install", "install.pending")
      const pendingBefore = readFileSync(pending, "utf8")
      assert.equal(existsSync(path.join(dir, "install", "install-state.env")), false)
      assert.equal(readFileSync(path.join(dir, "install", ".env"), "utf8"), "POSTGRES_PASSWORD=fixture\n")

      const retry = run(source, { ...environment, FAILURE: "" })
      assert.equal(retry.status, 0, retry.stderr)
      const retried = readFileSync(path.join(dir, "trace"), "utf8").trim().split("\n").slice(trace.length)
      assert.ok(!retried.includes("fresh"), retried.join("\n"))
      assert.deepEqual(retried.filter(event => /^(publish |pull |activate |volumes$)/u.test(event)), [
        `publish ${selectedBusybox}`,
        `pull ${acrImage}`,
        `activate ${selectedBusybox} ${selectedPostgres}`,
        "volumes",
      ])
      assert.equal(readFileSync(pending, "utf8"), pendingBefore)
    } else if (failure) {
      assert.match(result.stderr, new RegExp(`\\[LS_HOST_${{ storage: "storage", busybox: "probe", postgres: "postgres_runtime" }[failure]}\\]`, "u"))
      assert.equal(stageFour, undefined, trace.join("\n"))
      for (const event of [`pull ${acrImage}`, "tokenizer", "volumes"]) assert.ok(!trace.includes(event), trace.join("\n"))
      assert.ok(!trace.some(event => /^(activate|publish) /u.test(event)), trace.join("\n"))
      assert.ok(existsSync(path.join(dir, "install", "install.pending")))
      if (failure === "storage") assert.ok(!trace.some(event => /^(pull|create) /u.test(event)), trace.join("\n"))
      if (resume) assert.equal(readFileSync(path.join(dir, "install", ".env"), "utf8"), `BUSYBOX_IMAGE=${busyboxLocal}\nPOSTGRES_IMAGE=${postgresLocal}\n`)
    } else {
      comesBefore("storage", `create ${selectedBusybox}`)
      comesBefore(`create ${selectedBusybox}`, "start busybox")
      comesBefore("start busybox", `create ${selectedPostgres}`)
      comesBefore(`create ${selectedPostgres}`, "start postgres")
      comesBefore("start postgres", stageFour)
      comesBefore(stageFour, `pull ${acrImage}`)
      comesBefore(`pull ${acrImage}`, `activate ${selectedBusybox} ${selectedPostgres}`)
      comesBefore(`activate ${selectedBusybox} ${selectedPostgres}`, "volumes")
      if (edition === "full") {
        comesBefore(stageFour, "tokenizer")
        comesBefore("tokenizer", `publish ${selectedBusybox}`)
        comesBefore(`publish ${selectedBusybox}`, `pull ${acrImage}`)
        assert.equal(trace.filter(event => event.startsWith("publish ")).length, 1)
      } else {
        assert.ok(!trace.some(event => /^(tokenizer|publish )/u.test(event)), trace.join("\n"))
      }
      if (resume) {
        assert.deepEqual(trace.filter(event => event.startsWith("pull ")), [`pull ${acrImage}`])
      } else {
        comesBefore(`pull ${busyboxAcr}`, `create ${selectedBusybox}`)
        comesBefore(`pull ${postgresAcr}`, `pull ${postgres}`)
        comesBefore(`pull ${postgres}`, `create ${selectedPostgres}`)
        assert.equal(trace.filter(event => event.startsWith("pull ")).length, 4)
      }
    }
  })
}

for (const [action, installedEdition, edition] of [
  ["repair", "full", "full"],
  ["upgrade", "core", "core"],
  ["upgrade", "full", "full"],
  ["convert", "core", "full"],
  ["convert", "full", "core"],
]) {
  const outcomes = {
    success: "probes both pinned images before bulk downloads",
    busybox: "stops before bulk downloads and persisted changes if the BusyBox probe fails",
    postgres: "stops before bulk downloads and persisted changes if the PostgreSQL probe fails",
    bulk: "leaves the host map count and installed state alone if a bulk pull fails",
    "map-count": "checks the Full host map count at the existing configuration stage",
    check: "validates disk, backup and assets during --check without pulling images or switching editions",
    "check-disk": "blocks --check when target storage is insufficient",
    "check-backup": "blocks --check when the backup volume is too small",
    "check-dump": "blocks --check when PostgreSQL lacks temporary dump space",
    "check-stopped": "blocks --check without starting PostgreSQL when it is stopped",
    "check-checksum": "blocks --check when the tokenizer checksum is wrong",
    "check-bytes": "blocks --check when the tokenizer byte count is wrong",
    "check-cache": "blocks --check without pulling a missing probe image",
  }
  const scenarios = [
    "success", "busybox",
    ...(action === "repair" || (action === "upgrade" && edition === "core") ? ["postgres"] : []),
    ...(edition === "full" ? ["map-count"] : []),
    ...(action === "repair" ? ["bulk"] : []),
    ...(action === "convert" ? ["check"] : []),
    ...(action === "convert" && edition === "full" ? ["check-disk", "check-backup", "check-dump", "check-stopped", "check-checksum", "check-bytes", "check-cache"] : []),
  ]
  for (const scenario of scenarios) {
    test(`${edition} ${action} ${outcomes[scenario]}`, t => {
      const dir = directory(t)
      const { IMAGE_BUSYBOX: busybox, IMAGE_POSTGRES: postgres } = stageEnvironment
      const manifest = "a".repeat(64)
      const state = `STATE_FORMAT=2\nSTATE_EDITION=${installedEdition}\nSTATE_PLATFORM=linux-amd64\nSTATE_RELEASE_VERSION=v0.3.14\nSTATE_MANIFEST_SHA256=${manifest}\nSTATE_INSTALL_DIR=${path.join(dir, "install")}\nSTATE_INSTALLED_AT=2026-12-01T00:00:00Z\n`
      const cachedBusybox = busybox.replace("docker.io/library", "fixture.example/mirror")
      const runtime = `LINKSENSE_EDITION=${installedEdition}\nLINKSENSE_VERSION=v0.3.14\nBUSYBOX_IMAGE=${cachedBusybox}\nLINKSENSE_BACKUP_VOLUME=fixture-backups\n`
      const checkOnly = scenario.startsWith("check")
      const coreImages = {
        IMAGE_GATEWAY: `fixture.example/gateway@${digest}`,
        IMAGE_REDIS: `fixture.example/redis@${digest}`,
        IMAGE_MINIO: `fixture.example/minio@${digest}`,
        IMAGE_MINIO_CLIENT: `fixture.example/minio-client@${digest}`,
        ...Object.fromEntries(["WEB", "MIGRATE", "RUNNER", "WORKER"].map(role => [`IMAGE_LINKSENSE_${role}`, stageEnvironment[`IMAGE_${role}`]])),
        IMAGE_LINKSENSE_API: image,
        IMAGE_POSTGRES: postgres,
      }
      writeFileSync(path.join(dir, "state"), state)
      writeFileSync(path.join(dir, "runtime"), runtime)
      const result = run(`${downloadStage}
${[`${action}_action`, "load_upgrade_checkpoint",
  "load_strict_env", "require_loaded_keys", "version_ge", "compose_bounded", "release_image_keys",
  "check_release_storage", "check_upgrade_backup_storage", "probe_host_runtime", "probe_postgres_runtime"].map(fn).join("\n")}
record() { printf '%s\\n' "$*" >> "$DIR/trace"; }
log_stage() { LAST_STAGE=$1; }
verify_private_file() { test -f "$1"; }
load_runtime_env() { load_strict_env "$INSTALL_DIR/.env" runtime; }
verify_existing_volumes() { record "inspect volumes $EDITION"; }
check_full_conversion_targets() { :; }
configure_full_resources() { :; }
release_base() { printf https://release.example; }
fetch_manifest() {
  RELEASE_VERSION=$STATE_RELEASE_VERSION
  MANIFEST_SHA256=$STATE_MANIFEST_SHA256
  if [ "$ACTION" = upgrade ]; then
    RELEASE_VERSION=v0.3.15
    MANIFEST_SHA256=$TARGET_MANIFEST_SHA
  fi
}
validate_resource_budget() { record budget; }
check_full_cpu() { record "check CPU $EDITION"; }
fetch_release_resources() { record fetch; }
host_storage() {
  [ "$1" = "$DIR" ] || return 0
  case "$EDITION:$LINKSENSE_CONVERT_CHECK:$SCENARIO" in
    full:true:check-cache) test "$2 $3" = '23994368 427756' || return 99 ;;
    full:true:*) test "$2 $3" = '12845056 145000' || return 99 ;;
    core:true:*) test "$2 $3" = '2097152 10000' || return 99 ;;
    *:false:*) test "$2 $3" = '4661248 85256' || return 99 ;;
  esac
  record "storage $EDITION"
  [ "$SCENARIO" != check-disk ] || host_fail storage Docker_VM_fixture
}
validate_managed_volume() {
  test "$*" = "fixture-backups backups"
}
if [ "$LINKSENSE_CONVERT_CHECK" = false ]; then
  release_image_keys() { printf '%s\\n' IMAGE_BUSYBOX IMAGE_LINKSENSE_API IMAGE_POSTGRES; }
fi
docker() {
  case "$1:$2" in
    info:--format)
      case "$3" in '{{.DockerRootDir}}') printf '%s\\n' "$DIR" ;; *) printf 'true\\n' ;; esac ;;
    image:inspect) grep -Fqx "$3" "$DIR/cache" ;;
    run:--pull=never)
      test "$*" = "run --pull=never --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true --memory 64m --pids-limit 16 --mount type=volume,src=fixture-backups,dst=/backups,readonly,volume-nocopy $IMAGE_BUSYBOX sh -ec df -Pk /backups; df -Pi /backups" || return 99
      record "backup volume $EDITION"
      case "$SCENARIO" in check-backup) free=262143 ;; *) free=5000000 ;; esac
      printf 'blocks\\nvolume x x %s\\ninodes\\nvolume x x 12000\\n' "$free" ;;
    create:--label)
      for argument do
        case "$argument" in
          "$IMAGE_BUSYBOX") probe=busybox; reference=$argument ;;
          "$IMAGE_POSTGRES") probe=postgres; reference=$argument ;;
        esac
      done
      record "probe $probe"
      grep -Fqx "$reference" "$DIR/cache" || return 1
      [ "$SCENARIO:$probe" != busybox:busybox ] || return 1
      printf '%s\\n' "$probe" ;;
    rm:*) : ;;
    *) return 99 ;;
  esac
}
host_pull_attempt() {
  record "pull $1"
  [ "$SCENARIO:$1" != "bulk:$IMAGE_LINKSENSE_API" ] || return 124
  printf '%s\\n' "$1" >> "$DIR/cache"
}
host_bounded() {
  if [ "$2:$3" = docker:compose ]; then
    test "$1" = 30 || return 99
    shift 3
    test "$2:$4:$6" = "$INSTALL_DIR:$INSTALL_DIR/.env:$INSTALL_DIR/compose.common.yml" || return 99
    test "$8" = "$INSTALL_DIR/compose.$INSTALLED_EDITION.yml" && test -f "$8" || return 99
    shift 8
    test "$1 $2 $3 $4 $5" = 'exec -T postgres sh -ec' || return 99
    case "$6" in
      *pg_database_size*)
        record "database size $EDITION"
        [ "$SCENARIO" != check-stopped ] || return 1
        echo 1073741824 ;;
      *'df -Pk /tmp'*)
        record "temporary dump $EDITION"
        case "$SCENARIO" in check-dump) free=262143 ;; *) free=5000000 ;; esac
        printf 'blocks\\npostgres x x %s\\ninodes\\npostgres x x 12000\\n' "$free" ;;
      *) return 99 ;;
    esac
    return
  fi
  test "$3:$4" = start:--attach
  record "start $5"
  [ "$SCENARIO:$5" != postgres:postgres ] || return 1
  case "$SCENARIO" in bulk|map-count) printf '65530\\n' ;; *) printf '262144\\n' ;; esac
}
id() { test "$1" = -u; record map-count; printf '1000\\n'; }
sysctl() { record sysctl; return 99; }
host_download() {
  record tokenizer
  case "$SCENARIO" in check-checksum) printf corrupt > "$2" ;; *) printf fixture > "$2" ;; esac
}
snapshot_upgrade_configuration() { :; }
stop_upgrade_runtime() { record stop; }
create_upgrade_backup() { record backup; }
generate_full_conversion_secrets() { :; }
write_upgrade_pending() { record "pending $1"; touch "$INSTALL_DIR/upgrade.pending"; }
write_and_activate_runtime_env() { record config; printf 'changed\\n' > "$INSTALL_DIR/.env"; }
install_resources() { record resources; }
create_install_volumes() { record volumes; }
publish_tokenizer() {
  [ "$EDITION" != full ] || { test "$(cat "$TMP_ROOT/tokenizer/tokenizer.json")" = fixture; record publish; }
}
compose() { record "compose $*"; }
start_stack() { record services; exit 0; }
activate_release_services() { start_stack; }
HOST_OS=Linux
ACTION=$TEST_ACTION
UPGRADE_PENDING_EXISTED=false
DOCKER_CLI=docker
cp "$DIR/state" "$INSTALL_DIR/install-state.env"
cp "$DIR/runtime" "$INSTALL_DIR/.env"
touch "$INSTALL_DIR/compose.$INSTALLED_EDITION.yml"
touch "$DIR/cache"
if [ "$LINKSENSE_CONVERT_CHECK" = true ] && [ "$SCENARIO" != check-cache ]; then
  printf '%s\\n' "$CACHED_CORE_IMAGES" > "$DIR/cache"
fi
"\${ACTION}_action"`, {
        ...stageEnvironment, ...coreImages, IMAGE_DOCLING: `fixture.example/docling@${digest}`,
        IMAGE_ELASTICSEARCH: `fixture.example/elasticsearch@${digest}`,
        DIR: dir, TEST_ACTION: action, EDITION: edition, LINKSENSE_CONVERT_TO: edition,
        LINKSENSE_PLATFORM: "linux-amd64", LINKSENSE_CPU_QUOTA_MODE: "strict", LINKSENSE_IMAGE_MIRROR: "off",
        TARGET_MANIFEST_SHA: "b".repeat(64), SCENARIO: scenario, LINKSENSE_CONVERT_CHECK: String(checkOnly),
        INSTALLED_EDITION: installedEdition, CACHED_CORE_IMAGES: [cachedBusybox, ...Object.values(coreImages)].join("\n"),
        TOKENIZER_FILE_1_SIZE: scenario === "check-bytes" ? "8" : stageEnvironment.TOKENIZER_FILE_1_SIZE,
      })
      assert.equal(result.status, scenario === "success" || scenario === "check" ? 0 : 1, result.stderr)
      const trace = readFileSync(path.join(dir, "trace"), "utf8").trim().split("\n")
      assert.equal(readFileSync(path.join(dir, "install", "install-state.env"), "utf8"), state)
      const comesBefore = (first, second) => {
        assert.ok(trace.includes(first) && trace.indexOf(first) < trace.indexOf(second), trace.join("\n"))
      }
      const assertPreserved = () => {
        assert.equal(readFileSync(path.join(dir, "install", ".env"), "utf8"), runtime)
        assert.equal(existsSync(path.join(dir, "install", "upgrade.pending")), false)
      }
      comesBefore(`check CPU ${edition}`, "fetch")
      const storage = `storage ${edition}`
      const backup = [`database size ${installedEdition}`, `temporary dump ${installedEdition}`, `backup volume ${installedEdition}`]
      if (checkOnly) {
        const expected = [`inspect volumes ${installedEdition}`, "budget", `check CPU ${edition}`, "fetch", storage]
        if (scenario === "check-stopped") expected.push(backup[0])
        else if (!["check-disk", "check-cache"].includes(scenario)) expected.push(...backup)
        if (edition === "full" && ["check", "check-checksum", "check-bytes"].includes(scenario)) {
          expected.push("tokenizer")
          if (scenario === "check-checksum") expected.push("tokenizer", "tokenizer")
        }
        assert.deepEqual(trace, expected)
        assertPreserved()
        assert.deepEqual(readdirSync(path.join(dir, "install")).sort(), [".env", `compose.${installedEdition}.yml`, "install-state.env"])
        if (scenario === "check") {
          assert.match(result.stdout, new RegExp(`Conversion preflight passed.*11 cached locally and ${edition === "full" ? 2 : 0} to pull during conversion`, "u"))
        } else {
          assert.doesNotMatch(result.stdout, /Conversion preflight passed/u)
          const error = {
            "check-disk": /Docker_VM_fixture/u,
            "check-backup": /backups:\/backups available_kib=262143 required_kib=2359296/u,
            "check-dump": /postgres:\/tmp available_kib=262143 required_kib=2359296/u,
            "check-stopped": /\[LS_HOST_postgres_backup_size\].*query_exit=1/u,
            "check-checksum": /Checksum mismatch for tokenizer\.json/u,
            "check-bytes": /Size mismatch for tokenizer file tokenizer\.json/u,
            "check-cache": /LS_HOST_convert_check_image_missing/u,
          }[scenario]
          assert.match(result.stderr, error)
        }
        return
      }
      comesBefore("fetch", storage)
      comesBefore(`pull ${busybox}`, "probe busybox")
      comesBefore(`pull ${postgres}`, "probe busybox")
      if (scenario === "busybox" || scenario === "postgres") {
        assert.match(result.stderr, scenario === "busybox"
          ? /\[LS_HOST_probe\][^\n]*: create\n/u
          : /\[LS_HOST_postgres_runtime\][^\n]*: runtime\n/u)
        const pulls = trace.slice(trace.indexOf(storage) + 1, trace.indexOf("probe busybox"))
        assert.deepEqual(pulls.sort(), [`pull ${busybox}`, `pull ${postgres}`].sort())
        assert.deepEqual(trace.slice(trace.indexOf("probe busybox")), scenario === "busybox"
          ? ["probe busybox"]
          : ["probe busybox", "start busybox", "probe postgres", "start postgres"])
        assertPreserved()
      } else if (scenario === "bulk") {
        assert.match(result.stderr, /\[LS_HOST_pull\]/u)
        comesBefore("start postgres", `pull ${image}`)
        assert.ok(!trace.some(event => /^(map-count|sysctl|stop|backup|config|resources|publish|volumes|services|pending |compose )/u.test(event)), trace.join("\n"))
        assertPreserved()
      } else if (scenario === "map-count") {
        assert.match(result.stderr, /\[LS_HOST_sysctl\][^\n]*current=65530\n/u)
        comesBefore("start postgres", `pull ${image}`)
        comesBefore(`pull ${image}`, "map-count")
        if (action === "repair") {
          comesBefore("publish", "map-count")
          assert.ok(!trace.includes("services"), trace.join("\n"))
        } else {
          assert.ok(!trace.some(event => /^(stop|backup|config|resources|publish|volumes|services|pending |compose )/u.test(event)), trace.join("\n"))
          assertPreserved()
        }
      } else {
        comesBefore("start busybox", "probe postgres")
        comesBefore("start postgres", `pull ${image}`)
        comesBefore(`pull ${image}`, "config")
        if (edition === "full") {
          comesBefore("start postgres", "tokenizer")
          comesBefore("tokenizer", "config")
          comesBefore("config", "resources")
          comesBefore("resources", "publish")
          comesBefore("publish", "services")
          if (action === "repair") comesBefore("compose config --quiet", "publish")
        } else {
          assert.ok(!trace.includes("tokenizer") && !trace.includes("publish"), trace.join("\n"))
        }
        if (action !== "repair") {
          comesBefore(`pull ${image}`, "stop")
          for (const probe of backup) comesBefore(probe, "stop")
          comesBefore("stop", "backup")
          comesBefore("backup", "pending false")
          comesBefore("pending false", "config")
          comesBefore(edition === "full" ? "publish" : "config", "compose run --rm migrate")
          comesBefore("compose run --rm migrate", "services")
        }
      }
    })
  }
}

test("installed mirror references survive repair and reach the runtime without changing credentials", t => {
  const dir = directory(t)
  const writer = fn("write_runtime_env")
  const fixture = Object.fromEntries([...writer.matchAll(/\$([A-Z][A-Z_0-9]*)\b/gu)].map(match => [match[1], "fixture"]))
  writeFileSync(path.join(dir, ".env"), `POSTGRES_PASSWORD=keep-me\nLINKSENSE_API_IMAGE=${image}\n`)
  const result = run(`${pulls}
${fn("reuse_installed_image")}
${fn("pull_image")}
${fn("pull_images")}
${writer}
compose() { :; }
pull_release_images() { pull_image IMAGE_LINKSENSE_API; }
write_and_activate_runtime_env() { write_runtime_env; }
pull_images
`, {
    ...fixture,
    DIR: dir,
    INSTALL_DIR: dir,
    TMP_ROOT: dir,
    EDITION: "core",
    MODE: "mirror",
    IMAGE: image,
    IMAGE_LINKSENSE_API: image,
    RESOURCE_HOST_ADAPTATION_FORMAT: "1",
  })
  assert.equal(result.status, 0, result.stderr)
  const environment = readFileSync(path.join(dir, ".env"), "utf8")
  assert.ok(environment.includes(`LINKSENSE_API_IMAGE=${acrImage}\n`))
  assert.match(environment, /^POSTGRES_PASSWORD=keep-me$/mu)
  writeFileSync(path.join(dir, "cache"), `${acrImage}\n`)
  const cached = run(`${pulls}
${fn("reuse_installed_image")}
${fn("pull_image")}
pull_image IMAGE_LINKSENSE_API
echo "$IMAGE_LINKSENSE_API"
`, {
    DIR: dir,
    MODE: "failed",
    IMAGE: image,
    IMAGE_LINKSENSE_API: image,
    LINKSENSE_API_IMAGE: acrImage,
  })
  assert.equal(cached.status, 0, cached.stderr)
  assert.equal(cached.stdout.trim(), acrImage)
})

test("pre-migration rollback starts the previous image even when the target used a mirror", t => {
  const dir = directory(t)
  const previous = {
    LINKSENSE_EDITION: "core",
    LINKSENSE_API_IMAGE: image,
    LINKSENSE_WORKER_IMAGE_REVISION: digest,
    LINKSENSE_VERSION: "v0.3.13",
    LINKSENSE_CPU_QUOTA_MODE: "strict",
  }
  const target = {
    LINKSENSE_EDITION: "core",
    LINKSENSE_API_IMAGE: mirror,
    LINKSENSE_WORKER_IMAGE_REVISION: `sha256:${"b".repeat(64)}`,
    LINKSENSE_VERSION: "v0.3.14",
    LINKSENSE_CPU_QUOTA_MODE: "compatible",
  }
  const envFile = entries => Object.entries(entries).map(([key, value]) => `${key}=${value}\n`).join("")
  writeFileSync(path.join(dir, ".env"), envFile(target))
  writeFileSync(path.join(dir, "previous.env"), envFile(previous))
  writeFileSync(path.join(dir, "upgrade.pending"), "UPGRADE_MIGRATION_STARTED=false\n", { mode: 0o600 })
  const result = run(`${fn("restore_pre_migration_upgrade")}
${fn("load_strict_env")}
${fn("fail")}
mkdir "$DIR/previous"
cp "$DIR/previous.env" "$DIR/previous/.env"
ACTION=upgrade
EDITION=core
UPGRADE_RUNTIME_STOPPED=true
UPGRADE_CONFIG_CHANGED=true
UPGRADE_PENDING_EXISTED=false
UPGRADE_MIGRATION_STARTED=false
UPGRADE_PREVIOUS_DIR=$DIR/previous
UPGRADE_BACKUP_URI=
INSTALL_DIR=$DIR
docker() { test "$1" = ps; }
compose() {
  printf '%s\\n' "$*" >> "$DIR/compose-calls"
  case "$*" in
    'up -d --remove-orphans')
      for key in LINKSENSE_EDITION LINKSENSE_API_IMAGE LINKSENSE_WORKER_IMAGE_REVISION LINKSENSE_VERSION LINKSENSE_CPU_QUOTA_MODE; do
        value=$(eval "printf '%s' \\"\\\${$key:-}\\"")
        printf '%s=%s\\n' "$key" "$value"
      done > "$DIR/activated" ;;
    'up -d --no-deps --force-recreate gateway') : ;;
    *) return 1 ;;
  esac
}
wait_for_health() {
  test -s "$DIR/activated" && test -f "$INSTALL_DIR/upgrade.pending"
}
load_strict_env "$INSTALL_DIR/.env" runtime
restore_pre_migration_upgrade
`, { DIR: dir })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /previous LinkSense configuration was restored/u)
  assert.equal(readFileSync(path.join(dir, "activated"), "utf8"), envFile(previous))
  assert.equal(readFileSync(path.join(dir, ".env"), "utf8"), envFile(previous))
  assert.equal(readFileSync(path.join(dir, "compose-calls"), "utf8"), "up -d --remove-orphans\nup -d --no-deps --force-recreate gateway\n")
  assert.equal(existsSync(path.join(dir, "upgrade.pending")), false)
})
