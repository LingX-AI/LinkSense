import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"

const release = path.resolve(import.meta.dirname, "../deploy/release")
const installer = path.join(release, "linksense-installer.sh")
const source = readFileSync(installer, "utf8")
const digest = "a".repeat(64)
const roles = "LINKSENSE_API LINKSENSE_MIGRATE LINKSENSE_WEB LINKSENSE_RUNNER LINKSENSE_WORKER POSTGRES REDIS MINIO MINIO_CLIENT BUSYBOX GATEWAY ELASTICSEARCH DOCLING".split(" ")
const resources = "LICENSE LICENSE_EXCEPTIONS ATTRIBUTION TRADEMARK NOTICE THIRD_PARTY_NOTICES COMPOSE_COMMON COMPOSE_CORE COMPOSE_FULL GATEWAY CLI INSTALLER_ENGINE INSTALL_CORE INSTALL_FULL REPAIR_CORE REPAIR_FULL UPGRADE CONVERT".split(" ")
const manifest = [
  "MANIFEST_FORMAT=2", "RELEASE_VERSION=v0.3.16", "RELEASE_EDITION_SUPPORT=core-full",
  "RELEASE_PLATFORMS=linux-amd64,linux-arm64", "RELEASE_ASSET_BASE_URL=https://release.example",
  "MIN_DOCKER_API=1.45", "MIN_DOCKER_COMPOSE=2.24.4", "CORE_MIN_MEMORY_GIB=8", "FULL_MIN_MEMORY_GIB=10",
  ...resources.map(name => `RESOURCE_${name}_SHA256=${digest}`),
  ...roles.flatMap(name => [`IMAGE_${name}=private.example/${name.toLowerCase().replaceAll("_", "-")}@sha256:${digest}`, `IMAGE_${name}_DIGEST=sha256:${digest}`]),
  "TOKENIZER_FILE_COUNT=1", `TOKENIZER_REVISION=${digest}`, "TOKENIZER_TOTAL_BYTES=1",
  "TOKENIZER_FILE_1_PATH=x", "TOKENIZER_FILE_1_URL=https://release.example/x",
  `TOKENIZER_FILE_1_SHA256=${digest}`, "TOKENIZER_FILE_1_SIZE=1", "",
].join("\n")
const checksum = createHash("sha256").update(manifest).digest("hex")

function directory(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "ls-ev-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function run(args, env = {}, input = "") {
  // Full plan previews run many native shell commands, even with Docker and curl fixtures.
  const result = spawnSync(process.env.LINKSENSE_TEST_SHELL ?? "/bin/sh", args, {
    cwd: release, encoding: "utf8", input, timeout: args.includes("--plan") ? 45_000 : 15_000, stdio: ["pipe", "pipe", "pipe", "pipe"],
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LINKSENSE_MANAGER_EVENTS: "1", LINKSENSE_PROXY_HINT: "off", ...env },
  })
  assert.ifError(result.error)
  return { ...result, events: (result.output[3] ?? "").split("\n").filter(Boolean) }
}

function shell(script, env, names = []) {
  const functions = names.map(name => {
    const match = source.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, "mu"))
    assert.ok(match, name)
    return match[0]
  })
  return run(["-s"], env, `set -eu\n. ./linksense-host.sh\n${functions.join("\n")}\n${script}\n`)
}

async function planFixture(t, host) {
  const dir = mkdtempSync(path.join(tmpdir(), "ls-ev-"))
  const socket = path.join(dir, "docker.sock")
  const server = createServer()
  await new Promise((resolve, reject) => server.on("error", reject).listen(socket, resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const file = (name, body) => writeFileSync(path.join(dir, name), "#!/bin/sh\n" + body + "\n", { mode: 0o700 })
  file("uname", 'case "$1" in -s) echo "$OS" ;; -m) echo x86_64 ;; esac')
  file("id", '[ "$OS" = Linux ] && echo 0 || echo ' + (process.getuid() || 501))
  file("ss", 'if [ -n "$LISTENER_PORT" ]; then echo "LISTEN 0 4 127.0.0.1:$LISTENER_PORT 0.0.0.0:* fixture-marker"; fi')
  file("df", 'printf "header\\nfs 0 0 33554432 0 /\\n"')
  file("docker", `
echo "$*" >> "$DIR/calls"
case "$1:$2:$3" in
  ps:--filter:publish=*) if [ "$3" = "publish=$CONTAINER_PORT" ]; then echo "fixture-id fixture-marker"; fi ;;
  inspect:--format:*) echo foreign ;;
  info::|ps:*|volume:ls:*|network:ls:*) ;;
  info:--format:'{{.OSType}}') echo linux ;;
  info:--format:'{{.Architecture}}') echo x86_64 ;;
  info:--format:'{{.DockerRootDir}}') echo "$DIR" ;;
  info:--format:'{{.Driver}}') echo overlay2 ;;
  info:--format:'{{.NCPU}}') echo 4 ;;
  info:--format:'{{.MemTotal}}') echo "\${MEMORY:-17179869184}" ;;
  info:--format:*) echo true ;;
  version:--format:*) echo 1.45 ;;
  compose:version:*) echo 2.24.4 ;;
  context:inspect:*) echo "unix://$DIR/docker.sock" ;;
  image:inspect:*busybox*) ;;
  image:inspect:*) exit 1 ;;
  *) echo unexpected >> "$DIR/calls"; exit 65 ;;
esac`)
  file("curl", `
echo curl >> "$DIR/calls"
while [ "$#" -gt 2 ]; do shift; done
[ "$1" = -o ] || exit 22
case "$2" in
  */release-manifest.env.part) cp "$DIR/manifest" "$2" ;;
  */release-manifest.env.sha256.part) cp "$DIR/checksum" "$2" ;;
  *) exit 22 ;;
esac`)
  writeFileSync(path.join(dir, "manifest"), manifest)
  writeFileSync(path.join(dir, "checksum"), checksum)
  mkdirSync(path.join(dir, "tmp"))
  const env = {
    DIR: dir, HOME: dir, TMPDIR: path.join(dir, "tmp"), PATH: dir + ":/usr/bin:/bin:/usr/sbin:/sbin", OS: host,
    LINKSENSE_INSTALL_ACTION: "install", LINKSENSE_INSTALL_EDITION: host === "Linux" ? "core" : "full",
    LINKSENSE_INSTALL_DIR: path.join(dir, "missing", "installation"), LINKSENSE_IMAGE_MIRROR: "off",
    LINKSENSE_RELEASE_BASE_URL: "https://release.example",
  }
  t.after(() => {
    assert.equal(existsSync(path.join(dir, "missing")), false)
    assert.deepEqual(readdirSync(env.TMPDIR), [])
    if (existsSync(path.join(dir, "calls"))) assert.doesNotMatch(readFileSync(path.join(dir, "calls"), "utf8"), /unexpected|^(pull|create|run|rm|start) /mu)
  })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return env
}

for (const host of ["Linux", "Darwin"]) {
  test(`${host} plan verifies immutable inputs and local cache without creating locks, pulling images or touching state`, async t => {
    const env = await planFixture(t, host)
    const result = host === "Linux" ? linuxPreview(env, 7000) : run([installer, "--plan"], env)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.events, [
      "stage 1 7", `memory 16384 ${host === "Linux" ? 8192 : 10240}`, "port 18081", "stage 2 7", `release v0.3.16 ${checksum}`, "stage 3 7",
      ...(host === "Linux" ? ["startup 7000 3392"] : []),
      host === "Linux" ? "images 10 11" : "images 12 13", host === "Linux" ? "storage 32768 11904" : "deferred storage",
    ])
  })

  test(`${host} manager plan honors the requested port and origin and only auto-selects when both are blank`, async t => {
    const env = await planFixture(t, host)
    const preview = options => host === "Linux" ? linuxPreview({ ...env, ...options }, 7000) : run([installer, "--plan"], { ...env, ...options })
    const origin = "https://fixture-marker.example:8443"
    const custom = { LINKSENSE_HTTP_PORT: "19090", LINKSENSE_PUBLIC_BASE_URL: origin }
    for (const conflict of [
      { LINKSENSE_HTTP_PORT: "19090", CONTAINER_PORT: "19090" },
      { LINKSENSE_PUBLIC_BASE_URL: origin, LISTENER_PORT: "18081" },
      { ...custom, LISTENER_PORT: "19090" },
    ]) {
      const result = preview(conflict)
      assert.equal(result.status, 1, result.stderr)
      assert.equal(result.events.at(-1), "failure port")
      assert.doesNotMatch(result.events.join("\n"), /fixture-marker|^port /mu)
      assert.doesNotMatch(readFileSync(path.join(env.DIR, "calls"), "utf8"), /^curl$/mu)
    }
    for (const [options, port] of [[custom, "19090"], [{ CONTAINER_PORT: "18081", LISTENER_PORT: "18082" }, "18083"]]) {
      const result = preview(options)
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(result.events.filter(line => line.startsWith("port ")), ["port " + port])
      assert.doesNotMatch(result.events.join("\n"), /fixture-marker|failure/u)
    }
  })
}

test("manager names invalid settings before installation, without returning their values", async t => {
  const env = await planFixture(t, "Darwin")
  for (const [key, value, reason] of [
    ["LINKSENSE_HTTP_PORT", "65536", "http_port"],
    ["LINKSENSE_HTTP_PORT", "fixture-marker", "http_port"],
    ["LINKSENSE_INSTALL_DIR", "fixture-marker", "install_dir"],
    ["LINKSENSE_IMAGE_MIRROR", "https://fixture-marker", "image_mirror"],
    ["LINKSENSE_CPU_QUOTA_MODE", "fixture-marker", "cpu_mode"],
    ["LINKSENSE_RELEASE_BASE_URL", "http://fixture-marker", "release_url"],
    ["LINKSENSE_AI_HARNESS", "fixture-marker", "ai_harness"],
  ]) {
    const result = run([installer, "--plan"], { ...env, [key]: value })
    assert.equal(result.status, 1, key)
    assert.deepEqual(result.events.slice(-2), ["reason " + reason, "failure invalid_config"], key)
    assert.doesNotMatch(result.events.join("\n"), /fixture-marker|65536/u)
  }
  const rejected = shell('host_event reason fixture_marker; host_event reason http_port extra; host_fail invalid_config fixture_marker')
  assert.equal(rejected.status, 1)
  assert.deepEqual(rejected.events, ["failure invalid_config"])
  for (const [trigger, reason] of [["Docker_credsStore", "credential"], ["Docker_NCPU", "docker"], ["docker_volume_list", "docker"]]) {
    const result = shell('host_fail invalid_config "$TRIGGER"', { TRIGGER: trigger })
    assert.equal(result.status, 1)
    assert.deepEqual(result.events, ["reason " + reason, "failure invalid_config"])
  }
  const api = shell('check_docker_api ""', {}, ["check_docker_api", "fail"])
  assert.equal(api.status, 1)
  assert.deepEqual(api.events, ["reason docker_api", "failure invalid_config"])
})

test("the manager reports an unsupported Agent choice when an older release lacks Claude", () => {
  const result = shell("validate_ai_harness_release", {
    RESOURCE_AI_HARNESS_FORMAT: "1", LINKSENSE_INSTALLED_AI_HARNESS: "claude",
  }, ["validate_ai_harness_release"])
  assert.equal(result.status, 1, result.stderr)
  assert.deepEqual(result.events, ["reason ai_harness", "failure invalid_config"])
})

test("manager rejects malformed public origins before locking, preflight or downloads in preview and execution", async t => {
  const env = await planFixture(t, "Darwin")
  for (const origin of [
    "https://fixture-marker.example\nhttps://other.example", "https://fixture-marker.example\n",
    "ftp://fixture-marker.example", "https://user:fixture-marker@example.org", "https://example.org/fixture-marker",
    "https://example.org?fixture-marker", "https://example.org#fixture-marker", "https://example.org:0", "http://[::1]:65536",
  ]) {
    for (const args of [["--plan"], []]) {
      const result = run([installer, ...args], { ...env, LINKSENSE_PUBLIC_BASE_URL: origin })
      assert.equal(result.status, 1, result.stderr)
      assert.deepEqual(result.events.slice(-2), ["reason public_url", "failure invalid_config"])
      assert.doesNotMatch(result.events.join("\n") + result.stderr, /fixture-marker/u)
      assert.equal(existsSync(path.join(env.DIR, "calls")), false)
    }
  }
})

function linuxPreview(env, availableMiB) {
  // Exercise the same Linux memory reader on machines without /proc.
  const script = path.join(env.DIR, "preview.sh")
  writeFileSync(script, source.replace("host_mem_available_mib < /proc/meminfo", 'host_mem_available_mib < "$DIR/meminfo"'))
  writeFileSync(path.join(env.DIR, "linksense-host.sh"), readFileSync(path.join(release, "linksense-host.sh")))
  writeFileSync(path.join(env.DIR, "meminfo"), `MemAvailable: ${availableMiB * 1024} kB\n`)
  return run([script, "--plan"], env)
}

test("Linux preview refuses a cold start with sufficient Docker allocation but insufficient free memory", async t => {
  const env = await planFixture(t, "Linux")
  for (const [edition, floor] of [["core", 3392], ["full", 6144]]) {
    const result = linuxPreview({ ...env, LINKSENSE_INSTALL_EDITION: edition }, floor - 1)
    assert.notEqual(result.status, 0)
    assert.deepEqual(result.events.slice(-2), [`startup ${floor - 1} ${floor}`, "failure memory"])
  }
})

test("a manager plan never treats an invalid checksum, low memory or unknown arguments as permission to install", async t => {
  const env = await planFixture(t, "Linux")
  for (const [args, extra] of [
    [["--plan", "unknown"], {}], [["--plan"], { LINKSENSE_INSTALL_ACTION: "repair" }],
    [["--plan"], { LINKSENSE_MANAGER_EVENTS: "" }],
  ]) {
    assert.notEqual(run([installer, ...args], { ...env, ...extra }).status, 0)
    assert.equal(existsSync(path.join(env.DIR, "calls")), false)
  }
  const low = run([installer, "--plan"], { ...env, MEMORY: "2147483648" })
  assert.notEqual(low.status, 0)
  assert.deepEqual(low.events, ["stage 1 7", "memory 2048 8192", "failure memory"])
  for (const pin of [digest, ""]) {
    if (!pin) writeFileSync(path.join(env.DIR, "checksum"), digest)
    const corrupt = run([installer, "--plan"], { ...env, LINKSENSE_MANAGER_MANIFEST: pin })
    assert.notEqual(corrupt.status, 0)
    assert.deepEqual(corrupt.events.slice(-2), ["reason checksum", "failure invalid_config"])
    assert.equal(corrupt.events.some(line => line.startsWith("release ")), false)
  }
})

test("execution rejects a changed digest of the approved version before pulling or creating state", async t => {
  const env = await planFixture(t, "Linux")
  env.LINKSENSE_INSTALL_DIR = path.join(env.DIR, "instance")
  env.LINKSENSE_VERSION = "v0.3.16"
  env.LINKSENSE_MANAGER_MANIFEST = checksum
  const changed = manifest.replace("private.example/gateway", "private.example/substitute")
  writeFileSync(path.join(env.DIR, "manifest"), changed)
  writeFileSync(path.join(env.DIR, "checksum"), createHash("sha256").update(changed).digest("hex"))
  const result = run([installer], env)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /LINKSENSE_MANAGER_MANIFEST/u)
  assert.deepEqual(result.events.slice(-2), ["reason checksum", "failure invalid_config"])
  assert.equal(existsSync(env.LINKSENSE_INSTALL_DIR), false)
  assert.equal(existsSync(env.LINKSENSE_INSTALL_DIR + ".install-lock"), false)
})

test("events stay off by default and a missing observer cannot interrupt the operation", () => {
  const script = 'PROGRAM=LinkSense; ACTION=convert; INSTALL_STARTED_EPOCH=; STAGE_TIMING_NAME=; log_stage "Stage 1: read"'
  for (const mode of ["", "true", "1"]) {
    const result = shell(script, { LINKSENSE_MANAGER_EVENTS: mode }, ["log", "format_duration", "log_stage"])
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.events, mode === "1" ? ["stage 1 9"] : [])
    assert.doesNotMatch(result.stdout, /stage 1 9/u)
  }
  const closed = shell("exec 3>&-; host_event stage 1 7; echo finished")
  assert.equal(closed.status, 0, closed.stderr)
  assert.equal(closed.stdout.trim(), "finished")
})

const stageFunctions = ["log", "format_duration", "log_stage"]
const stageSetup = `
PROGRAM=LinkSense
INSTALL_STARTED_EPOCH=
STAGE_TIMING_NAME=
STAGE_TIMINGS=
trap 'exit 130' HUP INT TERM`

test("a late cancellation from a slow manager cannot interrupt protected stages or disable child signals", t => {
  const dir = directory(t)
  for (const [action, stage, signal, mode, status] of [
    ["upgrade", "4/9", "TERM", "1", 130],
    ["upgrade", "5/9", "TERM", "1", 0],
    ["convert", "7/9", "INT", "1", 0],
    ["repair", "5/7", "HUP", "1", 0],
    ["install", "5/7", "TERM", "1", 0],
    ["upgrade", "5/9", "TERM", "", 130],
  ]) {
    const result = shell(`${stageSetup}
exec 3>"$DIR/events"
total=\${STAGE#*/}
log_stage "Stage 4/$total: download"
log_stage "Stage $STAGE: current"
# The manager is still processing the first event when it sends cancellation.
if [ "$LINKSENSE_MANAGER_EVENTS" = 1 ]; then
  read -r first < "$DIR/events"
  [ "$first" = "stage 4 $total" ]
fi
kill "-$SIGNAL" "$$"
child_status=0
sh -c 'trap "exit 73" "$SIGNAL"; kill "-$SIGNAL" "$$"; exit 1' || child_status=$?
[ "$child_status" -eq 73 ]`, { ACTION: action, STAGE: stage, SIGNAL: signal, DIR: dir, LINKSENSE_MANAGER_EVENTS: mode }, stageFunctions)
    assert.equal(result.status, status, `${action} ${stage} ${signal}: ${result.stderr}`)
  }
})

test("manager repair protects the first configuration write but still allows cancelling the download", t => {
  const dir = directory(t)
  writeFileSync(path.join(dir, "install-state.env"), "")
  for (const [when, status] of [["download", 130], ["write", 0]]) {
    const result = shell(`${stageSetup}
verify_private_file() { :; }
load_strict_env() {
  STATE_FORMAT=2 STATE_EDITION=core STATE_PLATFORM=linux-amd64 STATE_RELEASE_VERSION=v0.3.16
  STATE_MANIFEST_SHA256=$MANIFEST_SHA256 STATE_INSTALL_DIR=$INSTALL_DIR
}
require_loaded_keys() { :; }
load_runtime_env() { LINKSENSE_EDITION=$STATE_EDITION LINKSENSE_VERSION=$STATE_RELEASE_VERSION; }
validate_resource_budget() { :; }
verify_existing_volumes() { :; }
release_base() { :; }
fetch_manifest() { :; }
check_full_cpu() { :; }
fetch_release_resources() { :; }
pull_release_images() { if [ "$WHEN" = download ]; then kill -TERM "$$"; fi; }
write_and_activate_runtime_env() { kill -TERM "$$"; }
install_resources() { echo "resources written"; exit 0; }
repair_action`, {
      ACTION: "repair", WHEN: when, EDITION: "core", LINKSENSE_PLATFORM: "linux-amd64", INSTALL_DIR: dir, MANIFEST_SHA256: digest,
    }, [...stageFunctions, "repair_action"])
    assert.equal(result.status, status, result.stderr)
    assert.equal(result.events.at(-1), when === "download" ? "stage 4 7" : "stage 5 7")
    assert.equal(result.stdout.includes("resources written"), when === "write")
  }
})

test("Full readiness keeps the manager cancellation guard and returns the real probe status", t => {
  for (const status of [0, 45]) {
    const result = shell(`${stageSetup}
log_stage "Stage 6/7: readiness"
service_snapshot() { echo healthy; }
date() { if [ -f "$TMP_ROOT/window" ]; then echo 140; else echo 100; fi; }
sleep() { touch "$TMP_ROOT/window"; }
run_full_release_probe() {
  i=0
  while [ ! -f "$TMP_ROOT/window" ]; do
    i=$((i + 1))
    [ "$i" -le 100 ] || return 12
    /bin/sleep 0.01
  done
  /bin/sleep 0.05
  kill -TERM "$$"
  /bin/sleep 0.05
  return "$PROBE_STATUS"
}
verify_service_stability
kill -TERM "$$"`, { ACTION: "install", EDITION: "full", TMP_ROOT: directory(t), PROBE_STATUS: String(status) },
    [...stageFunctions, "verify_service_stability"])
    assert.equal(result.status, status, result.stderr)
  }
})

test("a disconnected event reader cannot interrupt execution or leak events to stdout", t => {
  const result = shell(`mkfifo "$DIR/events"
head -n 1 "$DIR/events" > "$DIR/seen" &
reader=$!
exec 3>"$DIR/events"
host_event stage 1 7
wait "$reader"
host_event stage 2 7
echo finished`, { DIR: directory(t) })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), "finished")
  assert.equal(result.stderr, "")
})

test("a failed preview never rewrites, cleans or unlocks an interrupted installation", async t => {
  const env = await planFixture(t, process.getuid() ? "Darwin" : "Linux")
  const dir = path.join(env.DIR, "interrupted")
  env.LINKSENSE_INSTALL_DIR = dir
  mkdirSync(dir)
  mkdirSync(dir + ".install-lock")
  const files = {
    [dir + ".install-lock/owner"]: "foreign-lock\n",
    [path.join(dir, "install.pending")]: [
      "STATE_FORMAT=2", "STATE_EDITION=" + env.LINKSENSE_INSTALL_EDITION, "STATE_PLATFORM=linux-amd64",
      "STATE_RELEASE_VERSION=v0.3.16", "STATE_MANIFEST_SHA256=" + digest, "STATE_STARTED_AT=2026-12-01T00:00:00Z", "",
    ].join("\n"),
    [path.join(dir, "upgrade.pending")]: "UPGRADE_FORMAT=1\n",
    [path.join(dir, "install-failure.env")]: "FAILED_STAGE=4\n",
    [path.join(dir, ".env")]: "LINKSENSE_HTTP_PORT=18088\nPOSTGRES_PASSWORD=fixture-marker\n",
  }
  for (const [file, content] of Object.entries(files)) writeFileSync(file, content, { mode: 0o600 })
  const result = run([installer, "--plan"], env)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /different release manifest/u)
  assert.ok(result.events.includes("port 18088"))
  assert.doesNotMatch(result.events.join("\n"), /fixture-marker|foreign-lock/u)
  assert.deepEqual(readdirSync(dir).sort(), [".env", "install-failure.env", "install.pending", "upgrade.pending"])
  for (const [file, content] of Object.entries(files)) assert.equal(readFileSync(file, "utf8"), content)
})

test("only public error codes and verified Full probes reach the manager", t => {
  const dir = directory(t)
  const failed = shell('host_fail storage "private.example?password=fixture-marker"')
  assert.equal(failed.status, 1)
  assert.deepEqual(failed.events, ["failure storage"])
  const script = `
log() { :; }
compose_bounded() { echo "$PROBE"; }
run_full_release_probe`
  for (const [edition, probe, status, events] of [
    ["full", "Full release probe passed.", 0, ["probe full"]],
    ["full", "fixture-marker", 1, ["failure probe"]],
    ["core", "Full release probe passed.", 0, []],
  ]) {
    const result = shell(script, { TMP_ROOT: dir, EDITION: edition, PROBE: probe }, ["run_full_release_probe", "fail"])
    assert.equal(result.status, status, result.stderr)
    assert.deepEqual(result.events, events)
  }
})

test("the manager distinguishes a missing installation from damaged state without probing Docker", async t => {
  const env = await planFixture(t, "Darwin")
  const dir = path.join(env.DIR, "instance")
  env.LINKSENSE_INSTALL_DIR = dir
  const cli = path.join(release, "linksense-cli.sh")
  for (const code of ["missing", "invalid_config"]) {
    if (code === "invalid_config") mkdirSync(dir)
    const status = run([cli, "status", "--json"], env)
    assert.notEqual(status.status, 0)
    const events = code === "missing" ? ["failure missing"] : ["reason missing_state", "failure invalid_config"]
    assert.deepEqual(status.events, events)
    const upgrade = run([installer], { ...env, LINKSENSE_INSTALL_ACTION: "upgrade", LINKSENSE_INSTALL_EDITION: "" })
    assert.notEqual(upgrade.status, 0)
    assert.deepEqual(upgrade.events, events)
    assert.equal(existsSync(path.join(env.DIR, "calls")), false)
  }
})

test("available memory shortfall stops before startup and emits a stable reason", () => {
  const result = shell(`host_engine_memory_bytes() { echo 17179869184; }
EDITION=full
LINKSENSE_API_MEMORY_MB=2048
LINKSENSE_RUNNER_MEMORY_MB=512
LINKSENSE_POSTGRES_MEMORY_MB=768
LINKSENSE_REDIS_MEMORY_MB=512
LINKSENSE_MINIO_MEMORY_MB=512
LINKSENSE_ELASTICSEARCH_MEMORY_MB=2048
validate_resource_budget fresh 1000`, {}, ["validate_resource_budget"])
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /available_mib=1000 required_mib=6144/u)
  assert.deepEqual(result.events, ["startup 1000 6144", "failure memory"])
})

test("network diagnostics combine results without disclosing registries or credentials", () => {
  const result = shell(`
DOCKER_CLI=docker
docker() { return 0; }
host_network_request() { return 0; }
host_check_docker_credentials() { return 1; }
host_pull_image() { [ "$1" = private.example/second ]; }
host_network_diagnostics https://release.example private.example/first private.example/second`)
  assert.equal(result.status, 1, result.stderr)
  assert.deepEqual(result.events, ["network terminal pass", "network docker pass", "network credentials fail", "network pull fail"])
})

test("mirror fallback and cache reuse emit a completion only after successful digest inspection", t => {
  const dir = directory(t)
  const script = `
docker() { [ "$1:$2" = image:inspect ] && grep -Fqx "$3" "$TMP_ROOT/cache" 2>/dev/null; }
host_pull_attempt() {
  [ "$1" = "$IMAGE_LINKSENSE_API" ] || return 124
  echo "$1" >> "$TMP_ROOT/cache"
}
pull_index=0
pull_total=1
pull_results=$TMP_ROOT
RELEASE_DOWNLOAD_JOBS=
ACTION=install
run_release_downloads 1 IMAGE_LINKSENSE_API`
  const env = { TMP_ROOT: dir, IMAGE_LINKSENSE_API: `private.example/api@sha256:${digest}` }
  const names = ["run_release_downloads", "pull_image", "reuse_installed_image"]
  const first = shell(script, env, names)
  assert.equal(first.status, 0, first.stderr)
  assert.deepEqual(first.events, ["pull LINKSENSE_API mirror", "pull LINKSENSE_API origin", "image LINKSENSE_API origin"])
  const retry = shell(script, env, names)
  assert.equal(retry.status, 0, retry.stderr)
  assert.deepEqual(retry.events, ["image LINKSENSE_API cache"])
})

test("layer telemetry accepts numeric downloads only and never exposes Docker output", () => {
  const result = shell(`
HOST_PULL_LABEL=DOCLING
host_progress_seen='abcdef123456: Downloading [=>   ]  1.5MB/3.25MB
123456abcdef: Downloading 512KiB/1MiB
abcd1234ef56: Extracting 1MB/2MB
label-secret: Downloading 1MB/2MB
111111111111: Downloading 5MB/3MB
333333333333: Downloading 1MB/3MB?password=secret'
host_report_layers
HOST_PULL_LABEL='private label'
host_report_layers`)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.events, ["layer DOCLING abcdef123456 1500000 3250000", "layer DOCLING 123456abcdef 524288 1048576"])
})

test("manager installation completion sends only a marker, never credential bytes", () => {
  const result = shell("print_initialization_credential", {
    LINKSENSE_PUBLIC_BASE_URL: "https://example.org",
    LINKSENSE_INITIALIZATION_TOKEN: "a".repeat(64),
  }, ["print_initialization_credential"])
  assert.equal(result.status, 0)
  assert.deepEqual(result.events, ["installed"])
  assert.equal(result.stdout + result.stderr, "")
})

test("resume routes only a unique pending operation and never falls through to a fresh install or latest upgrade", t => {
  const dir = directory(t)
  const state = path.join(dir, "install-state.env")
  const upgrade = path.join(dir, "upgrade.pending")
  const fresh = path.join(dir, "install.pending")
  const put = (file, body) => writeFileSync(file, body + "\n", { mode: 0o600 })
  const resolve = (action = "resume", completed = false) => shell(`
    INSTALL_OWNER_UID=$(id -u)
    host_completed_checkpoint() { ${completed}; }
    resolve_manager_target
    printf '%s/%s/%s\\n' "$ACTION" "$EDITION" "\${LINKSENSE_CONVERT_TO:-}"
  `, { INSTALL_DIR: dir, ACTION: action, EDITION: "" },
  ["file_owner_uid", "file_mode", "fail", "verify_private_file", "resolve_manager_target"])
  const blocked = () => assert.notEqual(resolve().status, 0)
  blocked()
  put(fresh, "STATE_EDITION=full")
  assert.equal(resolve().stdout.trim(), "install/full/")
  put(state, "STATE_EDITION=core")
  blocked()
  put(upgrade, "UPGRADE_EDITION=full")
  blocked()
  rmSync(fresh)
  assert.equal(resolve().stdout.trim(), "convert/full/full")
  put(upgrade, "UPGRADE_EDITION=core")
  assert.equal(resolve().stdout.trim(), "upgrade/core/")
  assert.notEqual(resolve("resume", true).status, 0)
  put(upgrade, "UPGRADE_EDITION=core\nUPGRADE_EDITION=full")
  blocked()
  rmSync(upgrade)
  blocked()
  assert.equal(resolve("repair").stdout.trim(), "repair/core/")
  assert.equal(readFileSync(state, "utf8"), "STATE_EDITION=core\n")
})

test("Docker setup only starts inactive local units and rechecks before making changes", t => {
  const dir = directory(t)
  const setup = path.join(release, "linksense-setup.sh")
  const stub = (name, body) => writeFileSync(path.join(dir, name), "#!/bin/sh\n" + body, { mode: 0o700 })
  stub("systemctl", `case "$1" in
    show) if [ "$3" = LoadState ]; then echo loaded; else echo "$UNIT"; fi ;;
    start) echo "$*" >> "$HOME/actions" ;;
    *) exit 2 ;;
  esac`)
  stub("timeout", 'shift; exec "$@"')
  stub("docker", 'echo "unix:///var/run/docker.sock"')
  stub("id", "echo 0")
  stub("uname", "echo Linux")
  const check = (action, extra = {}) => run([setup, action], { HOME: dir, PATH: dir + ":/usr/bin:/bin", UNIT: "inactive", ...extra })
  assert.equal(check("probe").stdout.trim(), "start")
  for (const extra of [{ UNIT: "active" }, { DOCKER_HOST: "tcp://remote.example" }, { DOCKER_CONTEXT: "remote" }, { UNIT: "activating" }]) {
    assert.equal(check("probe", extra).stdout.trim(), "")
    assert.notEqual(check("start", extra).status, 0)
  }
  assert.notEqual(check("install").status, 0)
  assert.equal(existsSync(path.join(dir, "actions")), false)
  assert.equal(check("start").status, 0)
  assert.equal(readFileSync(path.join(dir, "actions"), "utf8"), "start docker.service\n")
})

test("local layer mount errors survive registry fallback without disclosing the daemon output", () => {
  const result = shell(`host_pull_attempt() {
  printf '%s\\n' 'failed to mount /tmp/containerd-mount123: mount source: "overlay": invalid argument private-marker' > "$3"
  return 1
}
host_cached_image() { return 1; }
IMAGE_POSTGRES="docker.io/library/postgres@sha256:$DIGEST"
pull_image IMAGE_POSTGRES`, { DIGEST: digest }, ["pull_image", "reuse_installed_image"])
  assert.notEqual(result.status, 0)
  assert.deepEqual(result.events.filter(line => line.startsWith("failure")), ["failure docker_mount"])
  assert.doesNotMatch(result.events.join("\n"), /private-marker/u)
})
