import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { readFileSync, statfsSync } from "node:fs"
import { appendFile, chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { release, tmpdir, version } from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { harnessFixtureCancellation, harnessFixtureModel, harnessFixtureTurns, harnessModelCancelled, harnessModelReady } from "./fixtures/installed-harness-model.mjs"
import { verifyReleaseAssets } from "./publish-release.mjs"

const root = path.resolve(import.meta.dirname, "..")
const volumeNames = ["postgres", "redis", "minio", "user-data", "backups", "elasticsearch", "tokenizer", "telemetry"].map(name => `linksense-${name}`)
const networkNames = ["linksense-internal", "linksense-worker-control", "linksense-worker-egress", "linksense-knowledge-internal"]
const secretKey = /PASSWORD|SECRET|TOKEN|(?:^|_)KEY(?:_ID)?$|^DATABASE_URL$|^REDIS_URL$|^DOCLING_REDIS_URL$/u
const resourceKey = /^LINKSENSE_(?:CPU_QUOTA_MODE|(?:API|RUNNER|POSTGRES|REDIS|MINIO|WORKER|ELASTICSEARCH)_MEMORY_MB|(?:API|RUNNER)_NODE_OPTIONS|MAX_CONCURRENT_CONVERSATIONS|RUNNER_APP_SERVER_PROCESS_LIMIT|(?:CODEX_APP_SERVER|WORKER)_IDLE_TTL_SECONDS|KB_[A-Z]+_CONCURRENCY)$/u
const harnessKinds = ["codex", "pi", "dsh", "claude", "ai-sdk"]
const hash = value => createHash("sha256").update(value).digest("hex")

export async function readSystemCaBundle(paths = process.env.SSL_CERT_FILE
  ? [process.env.SSL_CERT_FILE]
  : ["/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt", "/etc/ssl/cert.pem"]) {
  for (const file of paths) {
    try { return await readFile(file) } catch (error) { if (error.code !== "ENOENT") throw error }
  }
  throw new Error("No system CA bundle found; set SSL_CERT_FILE to the trusted system bundle")
}

export async function createSmokeCertificates({ directory, certificate, privateKey, caBundle }) {
  // OpenSSL 4 rejects a self-signed leaf as a trust anchor in curl, so sign a
  // dedicated server certificate with a temporary CA and trust only that CA.
  const caKey = path.join(directory, "ca-key.pem")
  const caCert = path.join(directory, "ca.pem")
  const caConfig = path.join(directory, "ca-request.cnf")
  const csr = path.join(directory, "server.csr")
  const extensions = path.join(directory, "server-extensions.cnf")
  const openssl = args => execFileSync("openssl", args, { stdio: ["ignore", "pipe", "pipe"] })
  // Pass a minimal request config without default x509_extensions ([v3_ca]):
  // OpenSSL 1.1.1 appends -addext values on top of configured v3_ca extensions,
  // producing duplicate Basic Constraints that fail issuer verification (error 20).
  await writeFile(caConfig, "[req]\ndistinguished_name = dn\nprompt = no\n[dn]\nCN = LinkSense Smoke Test CA\n")
  openssl(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-config", caConfig, "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign", "-keyout", caKey, "-out", caCert])
  openssl(["req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-keyout", privateKey, "-out", csr])
  await writeFile(extensions, "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n")
  openssl(["x509", "-req", "-in", csr, "-CA", caCert, "-CAkey", caKey, "-CAcreateserial", "-days", "2", "-extfile", extensions, "-out", certificate])
  await chmod(privateKey, 0o600)
  await writeFile(caBundle, Buffer.concat([await readSystemCaBundle(), Buffer.from("\n"), await readFile(caCert)]))
}

export function administratorId(response) {
  const id = response?.user?.id
  if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(id)) {
    throw new Error("Invalid administrator identity")
  }
  return id
}

export function verificationPassword() {
  return `Qa9!${randomBytes(6).toString("hex")}`
}

export function publishedInstallationFixture(source) {
  const position = source.indexOf('log_stage "Stage 1: run the read-only host preflight."')
  assert.ok(position > 0, "Unsupported previous installer fixture")
  const install = /^install_action\(\) \{\n([\s\S]*?)^\}/mu.exec(source)
  assert.ok(install, "Missing install action in previous installer fixture")
  const tokenizerStep = /^  (prepare_tokenizer|publish_tokenizer)$/mu.exec(install[1])?.[1]
  // The candidate installation already verified the host's architecture and
  // socket. Preserve those identities while preparing the old persisted state.
  return `${source.slice(0, position)}
TMP_ROOT=$(mktemp -d)
docker_platform=$LINKSENSE_PLATFORM
docker_endpoint=unix://$LINKSENSE_DOCKER_SOCKET_SOURCE
fetch_manifest "$(release_base)"
fetch_release_resources
install -d -m 0700 "$INSTALL_DIR"
write_env
write_pending_state
load_runtime_env
install_resources
pull_images
create_install_volumes${tokenizerStep ? `\n${tokenizerStep}` : ""}
start_stack
activate_management_cli
write_success_state "$STATE_STARTED_AT"
`
}

export function parseEnvironment(source) {
  const result = Object.create(null)
  for (const line of source.split(/\r?\n/u)) {
    if (!line || line.startsWith("#")) continue
    const match = /^([A-Z][A-Z0-9_]*)=([^\r\n]*)$/u.exec(line)
    assert.ok(match && !Object.hasOwn(result, match[1]), "Invalid or duplicate environment entry")
    result[match[1]] = match[2]
  }
  return result
}

export function verifyReadyStatus(status, edition, version) {
  assert.equal(status.edition, edition)
  assert.equal(status.version, version)
  assert.equal(status.pending, false, "Installer returned with an unfinished operation")
  assert.equal(status.ready, true, "Installer returned before the instance was ready")
}

export function verifyManagerReady(events, edition, version, port) {
  const states = events.filter(event => event.type === "status")
  assert.ok(states.length === 1 && states[0].code === "ready" && states[0].edition === edition &&
    states[0].version === version && states[0].port === port, "Manager did not report the expected installation as ready")
}

export async function runManager(run, binary, action, edition, env) {
  const args = ["--json"]
  if (!["plan", "status", "check-convert"].includes(action)) args.push("--yes")
  args.push(action)
  if (["install", "plan", "convert", "check-convert"].includes(action)) args.push(edition)
  const output = await run(binary, args, { cwd: root, env, timeout: 1800000, quiet: action === "diagnose" })
  const events = output.split(/\r?\n/u).map(line => {
    // Do not include untrusted output in assertion messages or JSON reports.
    let event
    try { event = JSON.parse(line) } catch { throw new Error("Expected one manager JSON event per line") }
    assert.ok(event?.action === action && typeof event.type === "string" && Number.isSafeInteger(event.elapsed_ms) && event.elapsed_ms >= 0, "Invalid manager event")
    return event
  })
  assert.ok(events[0].type === "start" && events.at(-1).type === "finish" && events.at(-1).exit_code === 0, "Manager did not finish successfully")
  assert.ok(!events.slice(1, -1).some(event => ["failure", "start", "finish"].includes(event.type)), "Interrupted manager operation")
  if (action === "diagnose") {
    assert.ok(events.filter(event => event.type === "archive").length === 1, "Expected exactly one diagnostics archive")
  }
  if (action === "network") {
    const checks = events.filter(event => event.type === "network")
    const required = ["terminal", "docker", "credentials", "pull"]
    assert.ok(checks.length === required.length && required.every(code =>
      checks.some(event => event.code === code && event.source === "pass")), "Missing, duplicate or failed manager network checks")
  }
  return events
}

export function verifyManagerInstall(events, edition, images) {
  assert.ok(events.some(event => event.type === "stage" && event.step === 7 && event.total === 7), "Missing final installation stage")
  const expected = Object.keys(images).filter(key => edition === "full" || !["IMAGE_DOCLING", "IMAGE_ELASTICSEARCH"].includes(key))
  const verified = events.filter(event => event.type === "image")
  assert.ok(verified.length === expected.length && expected.every(key => verified.some(event =>
    "IMAGE_" + event.image === key && ["origin", "cache"].includes(event.source))), "Missing, duplicate or unexpected manager image")
  if (edition === "full") assert.ok(events.some(event => event.type === "probe" && event.code === "full"), "Missing Full capability probe")
}

export function resourcePeaks(samples) {
  const drop = key => samples[0][key] - Math.min(...samples.map(sample => sample[key]))
  return { samples: samples.length, memoryKiB: drop("availableKiB"), diskKiB: drop("diskKiB"), inodes: drop("inodes") }
}

function sampleResources(directory) {
  const disk = statfsSync(directory)
  const memory = /^MemAvailable:\s+(\d+) kB$/mu.exec(readFileSync("/proc/meminfo", "utf8"))
  assert.ok(memory, "Missing Linux memory availability")
  return { availableKiB: Number(memory[1]), diskKiB: Math.floor(disk.bavail * disk.bsize / 1024), inodes: disk.ffree }
}

export function installationBudget(edition, elapsedMs) {
  assert.ok(edition === "core" || edition === "full")
  assert.ok(Number.isFinite(elapsedMs) && elapsedMs >= 0)
  const limitMs = edition === "core" ? 300_000 : 600_000
  return { elapsedMs: Math.ceil(elapsedMs), limitMs, passed: elapsedMs <= limitMs }
}

export function parseInstallTimings(contents, action) {
  const timings = parseEnvironment(contents)
  assert.equal(timings.TIMINGS_FORMAT, "1")
  assert.equal(timings.TIMINGS_ACTION, action)
  assert.match(timings.TIMINGS_RELEASE_VERSION, /^v[0-9]+\.[0-9]+\.[0-9]+$/u)
  assert.match(timings.TIMINGS_TOTAL_SECONDS, /^[0-9]+$/u)
  const count = Number(timings.TIMINGS_STAGE_COUNT)
  assert.ok(Number.isInteger(count) && count > 0, "Install timing file has no stages")
  for (let index = 1; index <= count; index += 1) {
    assert.ok(timings[`TIMINGS_STAGE_${index}_NAME`], `Install timing stage ${index} has no name`)
    assert.match(timings[`TIMINGS_STAGE_${index}_SECONDS`], /^[0-9]+$/u, `Install timing stage ${index} is invalid`)
  }
  return timings
}

export function redactOutput(output, values) {
  let redacted = output
  for (const value of [...new Set(values)].filter(value => value.length >= 4).sort((a, b) => b.length - a.length)) {
    redacted = redacted.replaceAll(value, "[REDACTED]")
  }
  return redacted.replace(/(Bearer\s+)[^\s"']+/giu, "$1[REDACTED]")
}

export function assertPreserved(before, after) {
  assert.equal(after.installedAt, before.installedAt, "Original installation date changed")
  for (const [key, value] of Object.entries(before.secrets)) assert.ok(after.secrets[key] === value, `Protected setting changed: ${key}`)
  // Older releases have no telemetry volume. An upgrade may add it exactly once.
  const existing = before.volumes.some(volume => volume.Name === "linksense-telemetry")
    ? after.volumes : after.volumes.filter(volume => volume.Name !== "linksense-telemetry")
  assert.ok(JSON.stringify(existing) === JSON.stringify(before.volumes), "Persistent volumes were replaced")
  for (const [key, value] of Object.entries(before.resources ?? {})) assert.equal(after.resources[key], value, `Installed resource setting changed: ${key}`)
}

export function verifyDefaultWorldEnvironment(env) {
  assert.equal(env.WORKFLOW_POSTGRES_MANAGED, "true", "Fresh install and upgrade must enable the managed World by default")
  assert.ok(env.WORKFLOW_POSTGRES_PASSWORD, "Managed World password must be generated in .env")
  assert.ok(env.WORKFLOW_POSTGRES_URL, "Managed World URL must be generated in .env")
  assert.ok(env.WORKFLOW_POSTGRES_ENCRYPTION_KEYS, "Managed World encryption keys must be generated in .env")
}

export async function ensureInstalledAgentPackage(request, token, harness, { timeoutMs = 15 * 60_000, intervalMs = 1000 } = {}) {
  const expires = performance.now() + timeoutMs
  for (let start = true; ; start = false) {
    const progress = await request("/admin/ai-harness-settings/prepare", {
      method: "POST", token, body: { harness, start },
    })
    if (progress.status === "ready") return
    assert.equal(progress.status, "preparing", "Agent package preparation failed")
    assert.ok(performance.now() < expires, "Agent package preparation timed out")
    await delay(intervalMs)
  }
}

export function requireProbeCompletion(output, expectedUserId) {
  const lines = output.split(/\r?\n/u)
  const identities = lines.filter(line => line.startsWith("Administrator SHA256 "))
  assert.ok(identities.length === 1 && identities[0] === `Administrator SHA256 ${hash(expectedUserId)}`, "Administrator identity was not verified")
  assert.ok(lines.includes("Installed runtime persistence probe passed."), "A runtime probe exited without completing its checks")
}

export function assertCleanDaemon({ containers, volumes, networks }) {
  assert.equal(containers.trim(), "", "Installation smoke tests require an empty disposable Docker daemon")
  assert.equal(volumes.trim(), "", "Installation smoke tests refuse a Docker daemon with existing data volumes")
  assert.ok(networks.trim().split(/\s+/u).every(name => ["", "bridge", "host", "none"].includes(name)), "Installation smoke tests refuse existing custom networks")
}

function bootstrapHarness({ ai_harness: harness, initial_setup_required, default_ai_harness_selection_required }) {
  if (harness === undefined && initial_setup_required === undefined &&
      default_ai_harness_selection_required === undefined) return undefined
  assert.ok(harnessKinds.includes(harness), "The bootstrap agent runtime is invalid")
  return harness
}

export async function installedAgentBootstrap(request, installerTest) {
  // Source images can precede the signed Agent packages required for a real turn.
  if (installerTest?.localImages?.api) return undefined
  const bootstrap = await request("/system/bootstrap")
  return bootstrapHarness(bootstrap) === undefined ? undefined : bootstrap
}

export function verifyInstalledContainers(containers, manifest, edition, harness = "codex") {
  const roles = { api: "LINKSENSE_API", web: "LINKSENSE_WEB", runner: "LINKSENSE_RUNNER", migrate: "LINKSENSE_MIGRATE", "worker-image": "LINKSENSE_WORKER", "user-data-init": "BUSYBOX", postgres: "POSTGRES", redis: "REDIS", minio: "MINIO", "minio-init": "MINIO_CLIENT", gateway: "GATEWAY" }
  if (edition === "full") Object.assign(roles, { elasticsearch: "ELASTICSEARCH", "elasticsearch-init": "ELASTICSEARCH", "docling-api": "DOCLING", "docling-worker": "DOCLING" })
  const serviceName = container => container.Config.Labels["com.docker.compose.service"]
  assert.deepEqual(containers.map(serviceName).sort(), Object.keys(roles).sort(), "Installed services differ from the edition contract")
  for (const container of containers) {
    const service = serviceName(container)
    assert.equal(container.Config.Image, manifest[`IMAGE_${roles[service]}`], `Unexpected ${service} image`)
    if (service === "api" || service === "runner") {
      const selected = container.Config.Env?.filter(value => /^LINKSENSE_(?:INSTALLED_)?AI_HARNESS=/u.test(value)) ?? []
      assert.deepEqual(selected,
        manifest.RESOURCE_AI_HARNESS_FORMAT === "1" ? [`LINKSENSE_AI_HARNESS=${harness}`] : [],
        `${service} agent runtime must come from the saved system setting`)
    }
    if (["migrate", "minio-init", "user-data-init", "worker-image", "elasticsearch-init"].includes(service)) {
      assert.equal(container.State.Status, "exited", `${service} has not completed`)
      assert.equal(container.State.ExitCode, 0, `${service} failed`)
    } else assert.equal(container.State.Status, "running", `${service} is not running`)
    if (container.State.Health) assert.equal(container.State.Health.Status, "healthy", `${service} is unhealthy`)
  }
}

export function verifyTelemetryIsolation(containers, hostOS) {
  const directory = "/srv/linksense/telemetry"
  let replicas = 0
  for (const { Config, Mounts } of containers) {
    const mounts = Mounts.filter(mount => mount.Name === "linksense-telemetry" || mount.Destination === directory)
    if (Config.Labels["com.docker.compose.service"] !== "api") {
      assert.equal(mounts.length, 0, "Only the API may access telemetry state")
      continue
    }
    replicas++
    assert.ok(Config.Env.includes("LINKSENSE_TELEMETRY_DISABLED=true"), "Release tests must block telemetry on every API replica")
    assert.ok(Config.Env.includes(`LINKSENSE_TELEMETRY_HOST_OS=${hostOS}`), "Unexpected telemetry host")
    assert.ok(Config.Env.includes(`LINKSENSE_TELEMETRY_STATE_DIR=${directory}`), "Unexpected telemetry directory")
    assert.ok(mounts.length === 1 && mounts[0].Name === "linksense-telemetry" && mounts[0].Destination === directory && mounts[0].RW,
      "Missing writable API telemetry volume")
  }
  assert.ok(replicas > 0, "Missing API")
}

export async function verifyInstalledReadiness(request, harness, { allowPendingSetup = false } = {}) {
  await request("/system/health/ready")
  const bootstrap = await request("/system/bootstrap")
  if (!bootstrap.initialized) return
  const pending = bootstrap.initial_setup_required === true || bootstrap.default_ai_harness_selection_required === true
  if (pending && allowPendingSetup) return
  assert.ok(!pending, "The installation still requires Agent or model setup")
  assert.equal(bootstrapHarness(bootstrap) ?? "codex", harness, "The bootstrap agent runtime differs from the saved setting")
}

export async function configureInstalledHarness(request, token, harness, bootstrap, { requireSetup = false } = {}) {
  const current = bootstrapHarness(bootstrap)
  assert.ok(current, "The installed API does not expose Agent settings")
  const setup = bootstrap.initial_setup_required === true
  const selectionRequired = bootstrap.default_ai_harness_selection_required === true
  if (requireSetup) {
    assert.ok(setup, "Fresh administrator setup must still require model configuration")
    assert.equal(bootstrap.ai_harness, "codex", "Fresh installation must default to the durable Codex harness")
  }
  if (setup || selectionRequired || current !== harness) {
    await ensureInstalledAgentPackage(request, token, harness)
    const saved = await request("/admin/ai-harness-settings", { method: "PUT", token, body: { harness } })
    assert.equal(saved.selected, harness, "Administrator Agent selection was not retained")
    assert.equal(saved.selection_required, false, "Administrator Agent selection is still required")
  }
  return setup
}

export function verifyInstalledResources(containers, env) {
  const memoryKeys = { api: "API", runner: "RUNNER", postgres: "POSTGRES", redis: "REDIS", minio: "MINIO", elasticsearch: "ELASTICSEARCH" }
  for (const container of containers) {
    const service = container.Config.Labels["com.docker.compose.service"]
    if (memoryKeys[service]) assert.equal(container.HostConfig.Memory, Number(env[`LINKSENSE_${memoryKeys[service]}_MEMORY_MB`] ?? 0) * 1024 ** 2, `${service} memory budget differs from the installed configuration`)
    if (["api", "runner"].includes(service)) assert.ok(container.Config.Env.includes(`NODE_OPTIONS=${env[`LINKSENSE_${service.toUpperCase()}_NODE_OPTIONS`] ?? ""}`), `${service} Node heap configuration changed`)
    if (service === "runner") assert.ok(container.Config.Env.includes(`LINKSENSE_CPU_QUOTA_MODE=${env.LINKSENSE_CPU_QUOTA_MODE}`), "Runner CPU mode changed")
    if (["docling-api", "docling-worker"].includes(service)) {
      assert.equal(container.HostConfig.Memory, (service === "docling-api" ? 2048 : 8192) * 1024 ** 2, `${service} memory budget changed`)
      assert.equal(container.HostConfig.NanoCpus, Number(env[`LINKSENSE_${service.toUpperCase().replaceAll("-", "_")}_CPUS`]) * 1e9, `${service} CPU mode changed`)
    }
  }
}

export function verifyInstalledWorker(containers, manifest, harness) {
  assert.equal(containers.length, 1, "Expected exactly one Worker for the verification account")
  const [worker] = containers
  assert.equal(worker.Config.Image, manifest.IMAGE_LINKSENSE_WORKER, "The verification turn ran on an unexpected Worker image")
  assert.equal(worker.State.Status, "running", "The verification Worker's container is not running")
  assert.deepEqual(worker.Config.Env.filter(value => /^LINKSENSE_(?:INSTALLED_)?AI_HARNESS=/u.test(value)),
    manifest.RESOURCE_AI_HARNESS_FORMAT === "1" ? [`LINKSENSE_AI_HARNESS=${harness}`] : [],
    "The verification Worker's runtime must follow the selected conversation")
}

function assertHarnessReply(messages, turnId, reply) {
  assert.ok(messages.some(message => message.turn_id === turnId &&
    message.role === "assistant" && message.content_text === reply), "The expected model reply was not retained")
}

async function assertLiveHarnessText(request, conversationId, turnId, token) {
  const response = await request(`/conversations/${conversationId}/events`, { token, stream: true })
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream(?:;|$)/u)
  assert.ok(response.body, "The conversation event stream has no body")
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ""
  let received = 0
  let text = ""
  try {
    for (;;) {
      const { value, done } = await reader.read()
      assert.ok(!done, "The event stream ended without live assistant text from the active turn")
      received += value.length
      assert.ok(received <= 2 * 1024 * 1024, "Too many events before live assistant text")
      buffer += value
      let end
      // LinkSense emits LF-delimited frames with exactly one JSON data line.
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const line = buffer.slice(0, end).split("\n").find(line => line.startsWith("data: "))
        buffer = buffer.slice(end + 2)
        if (!line) continue
        const event = JSON.parse(line.slice(6))
        if (event?.conversation_id !== conversationId || event.turn_id !== turnId) continue
        const delta = event.event_type === "item/agentMessage/delta" ? event.payload?.params?.delta
          : event.event_type === "conversation.message.delta" && event.payload?.role === "assistant" ? event.payload.delta : null
        if (typeof delta === "string") text += delta
        if (text.includes(harnessFixtureCancellation.partial)) return
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export async function verifyHarnessTurns(request, token, harness, id, { afterFirstTurn, assertModelCancelled, legacyCodex = false } = {}) {
  const { id: conversationId, ai_harness: createdHarness } = await request("/conversations", { body: {}, token, status: 201 })
  assert.equal(createdHarness, harness, "The conversation agent differs from the requested installation")
  assert.match(conversationId, /^[0-9a-f-]{36}$/u)
  const conversation = `/conversations/${conversationId}`
  async function readConversation(signal) {
    const detail = await request(conversation, { token, signal })
    assert.equal(detail.conversation?.ai_harness, harness, "The conversation agent changed")
    return detail
  }
  const submitted = new Set()
  async function submit(prompt) {
    const { turn_id: turnId } = await request(`${conversation}/turns`, {
      body: { input_text: prompt, idempotency_key: randomUUID() }, token, status: 202,
    })
    assert.match(turnId, /^[0-9a-f-]{36}$/u)
    assert.ok(!submitted.has(turnId), "A new prompt reused a previously submitted turn ID")
    submitted.add(turnId)
    return turnId
  }
  async function waitForTerminal(turnId, status, timeout = 150000) {
    const signal = AbortSignal.timeout(timeout)
    for (;;) {
      const { turns, messages } = await readConversation(signal)
      const turn = turns.find(({ id }) => id === turnId)
      if (turn && turn.status !== "running") {
        assert.equal(turn.status, status, `Unexpected terminal state for the installed ${harness} runtime`)
        return { turn, messages }
      }
      await delay(500, undefined, { signal })
    }
  }
  let firstTurn
  for (const { prompt, reply } of harnessFixtureTurns(id)) {
    if (firstTurn && afterFirstTurn) {
      token = await afterFirstTurn()
      const { turns, messages } = await readConversation()
      const retained = turns.find(turn => turn.id === firstTurn.id)
      assert.equal(retained?.status, "completed", "The original completed turn was not retained")
      assert.equal(retained.codex_thread_id, firstTurn.codex_thread_id, "The original thread ID changed")
      assert.equal(retained.codex_turn_id, firstTurn.codex_turn_id, "The original native turn ID changed")
      assertHarnessReply(messages, firstTurn.id, firstTurn.reply)
    }
    if (firstTurn && assertModelCancelled) {
      const turnId = await submit(harnessFixtureCancellation.prompt)
      await assertLiveHarnessText(request, conversationId, turnId, token)
      const { turns } = await readConversation(AbortSignal.timeout(15000))
      assert.equal(turns.find(({ id }) => id === turnId)?.status, "running", "The assistant text did not arrive during execution")
      const receipt = await request(`${conversation}/turns/${turnId}/interrupt`, {
        method: "POST", token, status: 202, signal: AbortSignal.timeout(15000),
      })
      assert.equal(receipt.code, "TURN_INTERRUPT_REQUESTED")
      assert.equal(receipt.turn_id, turnId)
      await waitForTerminal(turnId, "interrupted", 30000)
      await assertModelCancelled()
    }
    const turnId = await submit(prompt)
    const { turn, messages } = await waitForTerminal(turnId, "completed")
    if (legacyCodex && harness === "codex") {
      assert.ok(turn.codex_thread_id && turn.codex_turn_id, "The legacy Codex turn has no native IDs")
      if (firstTurn) assert.equal(turn.codex_thread_id, firstTurn.codex_thread_id, "Codex did not continue its native thread")
    } else {
      assert.equal(turn.codex_thread_id, null)
      assert.equal(turn.codex_turn_id, null)
    }
    assertHarnessReply(messages, turnId, reply)
    firstTurn ??= { id: turnId, reply, codex_thread_id: turn.codex_thread_id, codex_turn_id: turn.codex_turn_id }
  }
}

export function runSmokeCommand(command, args, { input, cwd, env = {}, timeout = 120000, interruptAfterImage = false } = {}) {
  return new Promise((resolve, reject) => {
    const childEnvironment = { ...process.env, ...env, LINKSENSE_TELEMETRY_DISABLED: "true" }
    delete childEnvironment.LINKSENSE_TELEMETRY_HOST_OS
    delete childEnvironment.LINKSENSE_TELEMETRY_OWNER
    delete childEnvironment.LINKSENSE_AI_HARNESS
    delete childEnvironment.LINKSENSE_INSTALLED_AI_HARNESS
    const child = spawn(command, args, { cwd, env: childEnvironment, detached: true, stdio: ["pipe", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    let timedOut = false
    const limit = 2 * 1024 * 1024
    child.stdout.setEncoding("utf8").on("data", chunk => {
      stdout = (stdout + chunk).slice(-limit)
      if (interruptAfterImage && stdout.includes('"type":"image"')) {
        interruptAfterImage = false
        child.kill("SIGINT")
      }
    })
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-limit) })
    child.stdin.on("error", () => {})
    child.stdin.end(input)
    let forced
    const timer = setTimeout(() => {
      timedOut = true
      try { process.kill(-child.pid, "SIGTERM") } catch {}
      forced = setTimeout(() => { try { process.kill(-child.pid, "SIGKILL") } catch {} }, 10000)
    }, timeout)
    child.once("error", error => { clearTimeout(timer); reject(error) })
    child.once("close", code => { clearTimeout(timer); clearTimeout(forced); resolve({ code, stdout, stderr, timedOut }) })
  })
}

async function availablePort() {
  const server = createServer()
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve) })
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return port
}

export async function runInstallationSmoke({ assetDirectory, edition, reportDirectory, previousAssetDirectory, suite = "all" }) {
  assert.ok(["core", "full"].includes(edition), "Edition must be core or full")
  assert.ok(["all", "fresh", "upgrade"].includes(suite), "Invalid installation smoke suite")
  assert.ok(suite !== "upgrade" || previousAssetDirectory, "Upgrade-only acceptance requires previous release assets")
  const selectedHarness = process.env.LINKSENSE_SMOKE_AI_HARNESS ?? "codex"
  assert.ok(harnessKinds.includes(selectedHarness), "Invalid agent runtime for installation smoke")
  assert.equal(process.platform, "linux", "Use a disposable Linux test host")
  assert.equal(process.getuid(), 0, "Run this test as root on its disposable host")
  const mode = process.env.LINKSENSE_SMOKE_MANAGER ?? "false"
  assert.ok(["true", "false"].includes(mode), "LINKSENSE_SMOKE_MANAGER must be true or false")
  const manager = mode === "true" ? "./deploy/release/linksense-manager" : undefined
  if (manager) assert.ok((await lstat(path.join(root, manager))).isFile(), "Expected the built manager executable")
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-installation-smoke-"))
  const installDirectory = path.join(directory, "installation")
  await mkdir(reportDirectory, { recursive: true })
  const logPath = path.join(reportDirectory, `${edition}.log`)
  const certificate = path.join(directory, "certificate.pem")
  const privateKey = path.join(directory, "private-key.pem")
  const caBundle = path.join(directory, "ca-bundle.pem")
  // Place the model fixture script inside the smoke directory (under TMPDIR) so
  // both local dockerd and nested Docker daemons resolve the same bind source.
  const fixtureScript = path.join(directory, "installed-harness-model.mjs")
  await writeFile(fixtureScript, await readFile(path.join(root, "scripts/fixtures/installed-harness-model.mjs")), { mode: 0o644 })
  const secrets = new Set([installDirectory])
  const assetServers = []
  let ownsInstallation = false
  let phase = "preflight"
  const report = {
    edition, suite, aiHarness: selectedHarness, architecture: process.arch, phases: [], success: false,
    host: { platform: process.platform, kernel: release(), version: version(), runnerImage: process.env.ImageOS, runnerImageVersion: process.env.ImageVersion },
    sourceSha: process.env.GITHUB_SHA ?? process.env.SOURCE_SHA,
  }

  async function readInstalled(name) {
    return parseEnvironment(await readFile(path.join(installDirectory, name), "utf8"))
  }
  async function collectTimings(label, action = label) {
    const source = path.join(installDirectory, "install-timings.env")
    const contents = await readFile(source, "utf8")
    assert.equal((await stat(source)).mode & 0o777, 0o600, "Install timing file is not owner-only")
    const timings = parseInstallTimings(contents, action)
    await writeFile(path.join(reportDirectory, `${edition}-${label}-install-timings.env`), contents, { mode: 0o600 })
    report.timings ??= {}
    report.timings[label] = timings
    return timings
  }
  async function collectSecrets() {
    try {
      const env = await readInstalled(".env")
      for (const [key, value] of Object.entries(env)) if (secretKey.test(key)) secrets.add(value)
    } catch (error) { if (error.code !== "ENOENT") throw error }
  }
  async function run(command, args, { quiet = false, ...options } = {}) {
    const result = await runSmokeCommand(command, args, options)
    await collectSecrets()
    if (!quiet || result.code !== 0) {
      const output = [result.stdout, result.stderr].filter(Boolean).join("\n")
      await appendFile(logPath, `[${phase}] ${command}\n${redactOutput(output, secrets)}\n`)
    }
    assert.ok(result.code === 0 && !result.timedOut, `${phase}: ${command} ${result.timedOut ? "timed out" : "failed"}; see the redacted installation report`)
    return result.stdout.trim()
  }
  const docker = (args, options = {}) => run("docker", args, { quiet: true, ...options })
  const checkDaemon = async () => assertCleanDaemon({
    containers: await docker(["ps", "--all", "--quiet"]),
    volumes: await docker(["volume", "ls", "--quiet"]),
    networks: await docker(["network", "ls", "--format", "{{.Name}}"]),
  })
  const composeArgs = ["compose", "--project-directory", installDirectory, "--env-file", path.join(installDirectory, ".env"), "-f", path.join(installDirectory, "compose.common.yml"), "-f", path.join(installDirectory, `compose.${edition}.yml`)]
  const compose = (args, options) => docker([...composeArgs, ...args], options)
  async function step(name, action) {
    phase = name
    process.stdout.write(`[${edition}/${process.arch}] ${name}\n`)
    const result = await action()
    report.phases.push(name)
    return result
  }
  async function serveAssets(assets) {
    const port = await availablePort()
    const child = spawn(process.execPath, [path.join(root, "scripts/installer/serve-release-assets.mjs"), assets, String(port), certificate, privateKey], { stdio: ["ignore", "pipe", "pipe"] })
    assetServers.push(child)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Asset server startup timed out")), 10000)
      child.once("error", error => { clearTimeout(timer); reject(error) })
      child.once("exit", () => { clearTimeout(timer); reject(new Error("Asset server exited")) })
      child.stdout.once("data", () => { clearTimeout(timer); resolve() })
    })
    return `https://127.0.0.1:${port}`
  }
  async function verifyAssets(assets, expected = {}) {
    const manifest = parseEnvironment(await readFile(path.join(assets, "release-manifest.env"), "utf8"))
    verifyReleaseAssets({ assetDirectory: assets, version: expected.version ?? manifest.RELEASE_VERSION, sourceSha: expected.sourceSha ?? manifest.RELEASE_GIT_COMMIT, workflowUrl: expected.workflowUrl ?? manifest.RELEASE_WORKFLOW_ID })
    return manifest
  }
  async function snapshot() {
    const env = await readInstalled(".env")
    const state = await readInstalled("install-state.env")
    const names = state.STATE_DATA_VOLUMES.split(",")
    if (!names.includes("linksense-telemetry") && (await readFile(path.join(installDirectory, "compose.common.yml"), "utf8")).split("\n").includes("  telemetry-data:")) {
      names.push("linksense-telemetry")
    }
    assert.ok(names.every(name => volumeNames.includes(name)), "Unexpected data volume")
    const volumes = JSON.parse(await docker(["volume", "inspect", ...names])).map(({ Name, CreatedAt, Mountpoint, Driver }) => ({ Name, CreatedAt, Mountpoint, Driver })).sort((a, b) => a.Name.localeCompare(b.Name))
    return { installedAt: state.STATE_INSTALLED_AT, secrets: Object.fromEntries(Object.entries(env).filter(([key]) => secretKey.test(key)).map(([key, value]) => [key, hash(value)])), resources: Object.fromEntries(Object.entries(env).filter(([key]) => resourceKey.test(key))), volumes }
  }
  const httpPort = await availablePort()
  const origin = `http://127.0.0.1:${httpPort}`
  async function request(route, { body, method = body ? "POST" : "GET", token, status = 200, stream = false, signal = AbortSignal.timeout(120000) } = {}) {
    const response = await fetch(`${origin}/api/v1${route}`, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(stream ? { accept: "text/event-stream" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal })
    assert.equal(response.status, status, `Unexpected status for ${route}`)
    return stream ? response : (await response.json()).data
  }
  const verifyReadiness = (harness, allowPendingSetup = false) => verifyInstalledReadiness(request, harness, {
    allowPendingSetup: allowPendingSetup || Boolean(report.installerTest?.localImages?.api),
  })
  async function seedAccount() {
    const id = randomUUID()
    const account = { email: `release-${id}@example.org`, password: verificationPassword(), name: "Release verification" }
    secrets.add(account.password)
    await request("/system/initialize", { body: account, status: 403 })
    const env = await readInstalled(".env")
    const initialized = await request("/system/initialize", { body: { ...account, initialization_credential: env.LINKSENSE_INITIALIZATION_TOKEN }, status: 201 })
    const fixture = { id, userId: administratorId(initialized), account }
    await verifyAccount(fixture)
    await runtimeProbe(fixture, "seed")
    return fixture
  }
  async function verifyAccount(fixture) {
    await request("/admin/model-provider-settings", { status: 401 })
    const session = await request("/auth/login", { body: { email: fixture.account.email, password: fixture.account.password } })
    secrets.add(session.access_token)
    assert.ok(administratorId(session) === fixture.userId, "Administrator identity changed")
    assert.equal(session.user.role, "admin")
    await request("/admin/model-provider-settings", { token: session.access_token })
    const page = await fetch(origin, { signal: AbortSignal.timeout(15000) })
    assert.equal(page.status, 200, "The public Web page is unavailable through the gateway")
    assert.match(await page.text(), /<html/iu)
    return session.access_token
  }
  async function runtimeProbe(fixture, operation) {
    // Compare the database identity with the API response here. Only locally
    // generated identifiers belong on the Docker command line.
    const output = await compose(["exec", "-T", "api", "node", "--input-type=module", "-", operation, fixture.id], { input: await readFile(path.join(root, "scripts/fixtures/installed-runtime-probe.mjs")), timeout: 180000 })
    requireProbeCompletion(output, fixture.userId)
  }
  async function verifyInstallation(manifest, {
    cpuMode = process.env.LINKSENSE_CPU_QUOTA_MODE ?? "strict", harness = selectedHarness, allowPendingSetup = false, defaultWorld = true,
  } = {}) {
    const state = await readInstalled("install-state.env")
    const env = await readInstalled(".env")
    assert.equal(state.STATE_RELEASE_VERSION, manifest.RELEASE_VERSION)
    assert.equal(env.LINKSENSE_VERSION, manifest.RELEASE_VERSION)
    assert.equal(env.LINKSENSE_INSTALLED_AI_HARNESS,
      manifest.RESOURCE_AI_HARNESS_FORMAT === "1" ? harness : undefined,
      "Agent runtime configuration belongs to the system settings")
    assert.equal((await stat(path.join(installDirectory, ".env"))).mode & 0o777, 0o600)
    let containers
    for (let attempt = 0; attempt < 150; attempt++) {
      containers = JSON.parse(await docker(["inspect", ...(await compose(["ps", "--all", "--quiet"])).split(/\s+/u)]))
      if (containers.every(container => !container.State.Health || container.State.Health.Status === "healthy")) break
      await delay(2000)
    }
    verifyInstalledContainers(containers, manifest, edition, harness)
    const common = (await readFile(path.join(installDirectory, "compose.common.yml"), "utf8")).split("\n")
    if (common.includes("  telemetry-data:")) {
      if (env.LINKSENSE_TELEMETRY_OWNER !== undefined) {
        assert.equal(env.LINKSENSE_TELEMETRY_DISABLED, "true")
        assert.equal(env.LINKSENSE_TELEMETRY_HOST_OS, process.platform === "darwin" ? "macos" : "linux")
      }
      verifyTelemetryIsolation(containers, env.LINKSENSE_TELEMETRY_HOST_OS ?? "unknown")
      // A source-only installer fixture may use the pre-telemetry published API image.
      if (!report.installerTest || report.installerTest.localImages?.api) {
        for (const api of containers.filter(container => container.Config.Labels["com.docker.compose.service"] === "api")) {
          await docker(["exec", api.Id, "sh", "-ec", 'test "$(id -u)" != 0 && test -w "$LINKSENSE_TELEMETRY_STATE_DIR"'])
        }
      }
    }
    if (defaultWorld && common.includes("  world-init:")) {
      verifyDefaultWorldEnvironment(env)
    }
    if (manifest.RESOURCE_HOST_ADAPTATION_FORMAT === "1") {
      assert.equal(env.LINKSENSE_CPU_QUOTA_MODE, cpuMode)
      verifyInstalledResources(containers, env)
    }
    await verifyReadiness(harness, allowPendingSetup)
  }
  function installationWorkerFilters(env) {
    const instance = hash(JSON.stringify([
      "linksense-runner-storage-domain", env.LINKSENSE_WORKER_CONTROL_NETWORK, "volume", env.LINKSENSE_USER_DATA_VOLUME,
    ])).slice(0, 32)
    return ["--filter", "label=com.linksense.runner.managed=true", "--filter", `label=com.linksense.runner.instance=${instance}`]
  }
  async function verifyHarnessWorker(manifest, userId, harness) {
    const env = await readInstalled(".env")
    const workerIds = await docker(["ps", "--all", "--quiet", "--no-trunc", ...installationWorkerFilters(env),
      "--filter", `label=com.linksense.runner.owner-id=${userId}`])
    assert.ok(workerIds, "No Worker for the verification account")
    const ids = workerIds.split(/\s+/u)
    // Query only the fields under test; the Worker environment contains a callback credential.
    const format = '{{ $h := "" }}{{ range .Config.Env }}{{ $key := index (split . "=") 0 }}{{ if or (eq $key "LINKSENSE_AI_HARNESS") (eq $key "LINKSENSE_INSTALLED_AI_HARNESS") }}{{ $h = print $h . "\\n" }}{{ end }}{{ end }}[{{json .Config.Image}},{{json .State.Status}},{{json $h}}]'
    const workers = (await docker(["inspect", "--format", format, ...ids]))
      .split(/\r?\n/u).map(line => {
        const [Image, Status, config] = JSON.parse(line)
        return { Config: { Image, Env: config.split("\n").filter(Boolean) }, State: { Status } }
      })
    verifyInstalledWorker(workers, manifest, harness)
    return ids[0]
  }
  async function verifyHarnessExecution(manifest, fixture, harness, bootstrap, { previous = manifest, upgrade, fresh = false } = {}) {
    const env = await readInstalled(".env")
    const name = `linksense-model-fixture-${fixture.id}`
    const key = randomBytes(32).toString("hex")
    secrets.add(key)
    const id = await docker(["run", "--detach", "--pull", "never", "--name", name,
      "--read-only", "--user", "1000:1000", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
      "--network", env.LINKSENSE_INTERNAL_NETWORK, "--network", env.LINKSENSE_WORKER_EGRESS_NETWORK,
      "--mount", `type=bind,source=${fixtureScript},target=/tmp/model.mjs,readonly`,
      "--env", "LINKSENSE_FIXTURE_ID", "--env", "LINKSENSE_FIXTURE_KEY",
      "--entrypoint", "node", previous.IMAGE_LINKSENSE_API, "/tmp/model.mjs"],
    { env: { LINKSENSE_FIXTURE_ID: fixture.id, LINKSENSE_FIXTURE_KEY: key } })
    try {
      const deadline = performance.now() + 15000
      for (;;) {
        const logs = await docker(["logs", "--tail", "5", id])
        if (logs.split(/\r?\n/u).includes(harnessModelReady)) break
        assert.ok(performance.now() < deadline, "The isolated model fixture did not start")
        await delay(250)
      }
      const token = await verifyAccount(fixture)
      const alreadySelected = bootstrap.initial_setup_required !== true &&
        bootstrap.default_ai_harness_selection_required !== true &&
        bootstrapHarness(bootstrap) === harness
      const setup = await configureInstalledHarness(request, token, harness, bootstrap, {
        requireSetup: fresh && manifest.RESOURCE_AI_HARNESS_FORMAT !== "1",
      })
      // Startup initialization persists the Codex default without preparing its
      // package synchronously; ensure the package is ready before sending turns.
      if (alreadySelected) await ensureInstalledAgentPackage(request, token, harness)
      let durableStatus = null
      for (let attempt = 0; attempt < 60; attempt++) {
        durableStatus = (await request("/admin/health", { token }))?.runner_metadata?.durable_harness?.status ?? null
        if (durableStatus === "ready") break
        await delay(2000)
      }
      assert.equal(durableStatus, "ready", "durable_harness must report ready on the installed release")
      const { revision } = await request("/admin/model-provider-settings", { token })
      const saved = await request("/admin/model-provider-settings", {
        method: "PUT", token,
        body: {
          expected_revision: revision, default_model: harnessFixtureModel, title_model: harnessFixtureModel,
          providers: [{
            id: "release-fixture", provider: "openai_compatible", protocol_mode: "chat_completions_bridge",
            base_url: `http://${name}:4000/v1`, api_key: key,
            models: [{
              id: harnessFixtureModel, kind: "chat", display_name: "Installation fixture",
              enabled: true, context_window: 128000, supported_reasoning_efforts: ["medium"], default_reasoning_effort: "medium",
            }],
          }],
        },
      })
      if (setup) {
        await request("/admin/initial-setup/complete", {
          method: "POST", token, body: { harness, expected_revision: saved.settings.revision },
        })
        assert.equal((await request("/system/bootstrap")).initial_setup_required, false)
      }
      await verifyHarnessTurns(request, token, harness, fixture.id, {
        legacyCodex: previous.RESOURCE_AI_HARNESS_FORMAT === "1",
        afterFirstTurn: async () => {
          const originalWorkerId = await verifyHarnessWorker(previous, fixture.userId, harness)
          let nextToken = token
          if (upgrade) {
            nextToken = await upgrade()
          } else {
            const beforeRestart = await snapshot()
            await run("/usr/local/bin/linksense", ["restart"], { timeout: 300000 })
            assertPreserved(beforeRestart, await snapshot())
          }
          assert.equal(await docker(["ps", "--all", "--quiet", "--filter", `id=${originalWorkerId}`]), "",
            "The original Worker was not removed before continuing the conversation")
          return nextToken
        },
        assertModelCancelled: upgrade ? undefined : async () => {
          const deadline = performance.now() + 10000
          for (;;) {
            const logs = await docker(["logs", "--tail", "5", id], { timeout: 5000 })
            if (logs.split(/\r?\n/u).includes(harnessModelCancelled)) return
            assert.ok(performance.now() < deadline, "The model connection stayed open after interrupting the turn")
            await delay(250)
          }
        },
      })
      await verifyHarnessWorker(manifest, fixture.userId, harness)
    } finally {
      await docker(["rm", "--force", id])
    }
  }
  async function cleanupInstallation() {
    if (!ownsInstallation) return
    const containers = await docker(["ps", "--all", "--quiet", "--filter", "label=com.docker.compose.project=linksense"])
    if (containers) await docker(["rm", "--force", ...containers.split(/\s+/u)])
    const env = await readInstalled(".env").catch(error => {
      if (error.code === "ENOENT") return null
      throw error
    })
    if (env?.LINKSENSE_WORKER_CONTROL_NETWORK && env.LINKSENSE_USER_DATA_VOLUME) {
      const workers = await docker(["ps", "--all", "--quiet", ...installationWorkerFilters(env)])
      if (workers) await docker(["rm", "--force", ...workers.split(/\s+/u)])
    }
    for (const name of volumeNames) {
      if ((await docker(["volume", "ls", "--quiet", "--filter", `name=^${name}$`])).trim() === name) await docker(["volume", "rm", name])
    }
    for (const name of networkNames) {
      if ((await docker(["network", "ls", "--format", "{{.Name}}", "--filter", `name=^${name}$`])).trim() === name) await docker(["network", "rm", name])
    }
    const launcher = "/usr/local/bin/linksense"
    try { if ((await readFile(launcher, "utf8")).includes(installDirectory)) await rm(launcher) } catch (error) { if (error.code !== "ENOENT") throw error }
    await rm(installDirectory, { recursive: true, force: true })
    ownsInstallation = false
  }
  try {
    try { report.installerTest = JSON.parse(await readFile(path.join(assetDirectory, "installer-test.json"), "utf8")) } catch (error) { if (error.code !== "ENOENT") throw error }
    report.host.distribution = (await readFile("/etc/os-release", "utf8")).trim()
    report.host.docker = JSON.parse(await docker(["version", "--format", "{{json .}}" ]))
    if (suite === "upgrade") {
      assert.equal(report.host.docker.Server?.Os, "linux", "Upgrade fixture requires a Linux Docker daemon")
      assert.equal(report.host.docker.Server?.Arch, process.arch === "x64" ? "amd64" : process.arch, "Upgrade fixture requires a native Docker daemon")
    }
    report.host.compose = await docker(["compose", "version", "--short"])
    await checkDaemon()
    const manifest = await verifyAssets(assetDirectory, { version: process.env.RELEASE_VERSION, sourceSha: process.env.SOURCE_SHA, workflowUrl: process.env.RELEASE_WORKFLOW_ID })
    report.version = manifest.RELEASE_VERSION
    report.runtimeSourceSha = manifest.RELEASE_GIT_COMMIT
    report.images = Object.fromEntries(Object.entries(manifest).filter(([key]) => /^IMAGE_(?!.*_DIGEST$)/u.test(key)))
    await createSmokeCertificates({ directory, certificate, privateKey, caBundle })
    const base = await serveAssets(assetDirectory)
    const socket = process.env.DOCKER_HOST ?? await docker(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"])
    assert.ok(socket.startsWith("unix://"), "Installation tests require a local Unix socket")
    // Test the published origins; a public mirror must not mask a release that cannot be pulled.
    const environment = { LINKSENSE_IMAGE_MIRROR: "off", LINKSENSE_RELEASE_BASE_URL: base, LINKSENSE_VERSION: manifest.RELEASE_VERSION, LINKSENSE_INSTALL_DIR: installDirectory, LINKSENSE_HTTP_PORT: String(httpPort), CURL_CA_BUNDLE: caBundle, LINKSENSE_DOCKER_SOCKET_SOURCE: socket.slice(7), LINKSENSE_DOCKER_SOCKET_PATH: "/var/run/docker.sock" }
    async function managed(action, env = environment, target = edition) {
      const events = await runManager(run, manager, action, target, env)
      report.manager ??= []
      report.manager.push({ action, elapsedMs: events.at(-1).elapsed_ms })
      return events
    }
    async function entry(action, overrides = {}) {
      const env = { ...environment, ...overrides }
      const name = action === "upgrade" ? "upgrade.sh" : `${action}-${edition}.sh`
      const output = manager
        ? await managed(action, env)
        : await run("sh", [`./deploy/install/${name}`], { cwd: root, env, timeout: 1800000 })
      // Check the candidate immediately. The legacy fixture alone can still be converging.
      if (manager && !report.installerTest) {
        // Older released CLIs omit pending. The embedded CLI requires both
        // ready=true and pending=false before the manager can report ready.
        verifyManagerReady(await managed("status"), edition, manifest.RELEASE_VERSION, httpPort)
      } else {
        const status = await run(path.join(installDirectory, "bin", "linksense-cli.sh"), ["status", "--json"], { env: environment, quiet: true })
        verifyReadyStatus(JSON.parse(status), edition, manifest.RELEASE_VERSION)
      }
      return output
    }
    if (suite !== "upgrade") {
      await step("fresh installation", async () => {
        ownsInstallation = true
        const storage = await docker(["info", "--format", "{{.DockerRootDir}}"])
        const samples = [sampleResources(storage)]
        // Sample the disposable host through first readiness. These are observed
        // deltas including the engine, not the sum of container memory limits.
        let samplingError
        const timer = setInterval(() => {
          try { samples.push(sampleResources(storage)) } catch (error) { samplingError = error; clearInterval(timer) }
        }, 1000)
        // Include bootstrap and final state publication. A missed target must never interrupt a migration.
        try {
          const started = performance.now()
          if (manager) {
            const imageList = async () => (await docker(["image", "ls", "--all", "--digests", "--no-trunc", "--format", "{{.ID}} {{.Repository}} {{.Digest}}"])).split("\n").sort()
            const before = await imageList()
            const plan = await managed("plan", environment)
            assert.ok(plan.some(event => event.type === "release" && event.version === report.version), "Plan changed release")
            assert.ok(plan.some(event => event.type === "port" && event.port === httpPort), "Plan changed port")
            for (const type of ["memory", "startup", "storage", "images"]) assert.ok(plan.some(event => event.type === type), `Plan lacks ${type}`)
            assert.ok(!plan.some(event => ["image", "pull", "layer"].includes(event.type)), "Plan touched image transfers")
            await assert.rejects(lstat(installDirectory), { code: "ENOENT" })
            await checkDaemon()
            assert.deepEqual(await imageList(), before, "Plan changed the local image store")
          }
          const output = await entry("install")
          report.freshInstall = installationBudget(edition, performance.now() - started)
          if (samplingError) throw samplingError
          samples.push(sampleResources(storage))
          if (manager) verifyManagerInstall(output, edition, report.images)
          else if (edition === "full") assert.match(output, /Full release probe passed\./u)
        } finally {
          clearInterval(timer)
          report.resourcePeaks = resourcePeaks(samples)
        }
        await verifyInstallation(manifest)
        await collectTimings("install")
        const { passed, elapsedMs, limitMs } = report.freshInstall
        assert.ok(passed, `${edition} installation took ${elapsedMs} ms, exceeding ${limitMs} ms`)
      })
      const fixture = await step("initialize administrator and persistence fixtures", seedAccount)
      const bootstrap = await installedAgentBootstrap(request, report.installerTest)
      if (bootstrap) {
        await step("configure and continue the installed agent runtime after restart",
          () => verifyHarnessExecution(manifest, fixture, selectedHarness, bootstrap, { fresh: true }))
      }
      const before = await snapshot()
      await step("idempotent installation", async () => {
        await entry("install")
        await verifyReadiness(selectedHarness)
        assertPreserved(before, await snapshot())
        await runtimeProbe(fixture, "verify")
      })
      await step("repair stopped services and tokenizer permissions", async () => {
        await compose(["stop", "api"])
        if (edition === "full") await docker(["run", "--rm", "--network", "none", "-v", "linksense-tokenizer:/tokenizer", manifest.IMAGE_BUSYBOX, "sh", "-ec", "find /tokenizer -type f -exec chmod 0400 {} +"])
        await appendFile(path.join(installDirectory, `compose.${edition}.yml`), "\n# installation verification: repair must restore this file\n")
        const output = await entry("repair")
        if (manager) assert.ok(output.some(event => event.type === "image" && event.source === "cache"), "Repair did not reuse verified images")
        assert.ok((await readFile(path.join(installDirectory, `compose.${edition}.yml`))).equals(await readFile(path.join(assetDirectory, `compose.${edition}.yml`))), "Repair did not restore the release configuration")
        await verifyInstallation(manifest)
        await collectTimings("repair")
        assertPreserved(before, await snapshot())
        await verifyAccount(fixture)
        await runtimeProbe(fixture, "verify")
      })
      await step("same-version upgrade", async () => {
        const ids = await compose(["ps", "--quiet"])
        await entry("upgrade")
        assert.equal(await compose(["ps", "--quiet"]), ids, "Same-version upgrade restarted services")
        await verifyReadiness(selectedHarness)
        assertPreserved(before, await snapshot())
      })
      if (manifest.RESOURCE_HOST_ADAPTATION_FORMAT === "1") {
        const initialMode = process.env.LINKSENSE_CPU_QUOTA_MODE ?? "strict"
        for (const mode of [initialMode === "strict" ? "compatible" : "strict", initialMode]) {
          await step(`same-version CPU mode upgrade to ${mode}`, async () => {
            const modeBefore = await snapshot()
            delete modeBefore.resources.LINKSENSE_CPU_QUOTA_MODE
            delete modeBefore.resources.LINKSENSE_DOCLING_API_CPUS
            delete modeBefore.resources.LINKSENSE_DOCLING_WORKER_CPUS
            await entry("upgrade", { LINKSENSE_CPU_QUOTA_MODE: mode })
            await collectTimings("upgrade")
            await verifyInstallation(manifest, { cpuMode: mode })
            assertPreserved(modeBefore, await snapshot())
            await verifyAccount(fixture)
            await runtimeProbe(fixture, "verify")
          })
        }
      }
      if (manager) {
        // The network probe performs real pulls. Keep it outside the cold-install measurement.
        await step("check manager HTTPS access and Docker pulls", async () => {
          await managed("network")
          assertPreserved(before, await snapshot())
        })
        await step("diagnose and restart after a data-preserving uninstall", async () => {
          const diagnostics = await managed("diagnose")
          const archive = diagnostics.find(event => event.type === "archive")?.archive
          assert.ok(archive && path.dirname(archive) === path.join(installDirectory, "diagnostics"), "Unexpected manager diagnostics path")
          const info = await lstat(archive)
          assert.ok(info.isFile() && info.size > 0 && (info.mode & 0o777) === 0o600, "Expected a private diagnostics archive")
          await managed("uninstall")
          assert.equal(await compose(["ps", "--all", "--quiet"]), "", "Uninstall left service containers behind")
          assertPreserved(before, await snapshot())
          await managed("start")
          await verifyInstallation(manifest)
          verifyManagerReady(await managed("status"), edition, report.version, httpPort)
          assertPreserved(before, await snapshot())
          await verifyAccount(fixture)
          await runtimeProbe(fixture, "verify")
        })
        if (edition === "full") {
          await step("manager preserves data across Full to Core and back", async () => {
            for (const target of ["core", "full"]) {
              await managed("check-convert", environment, target)
              assertPreserved(before, await snapshot())
              const events = await managed("convert", environment, target)
              if (target === "full") assert.ok(events.some(event => event.type === "probe" && event.code === "full"))
              const status = await managed("status")
              assert.ok(status.some(event => event.type === "status" && event.edition === target && event.code === "ready"))
              assertPreserved(before, await snapshot())
              await verifyAccount(fixture)
            }
            await verifyInstallation(manifest)
            await runtimeProbe(fixture, "verify")
          })
        }
      }
      await cleanupInstallation()
      if (manager && edition === "core") {
        await step("manager interrupts after image verification and resumes from the pinned checkpoint", async () => {
          await checkDaemon()
          ownsInstallation = true
          const interrupted = await runSmokeCommand(manager, ["--json", "--yes", "install", edition], {
            cwd: root, env: environment, interruptAfterImage: true, timeout: 300000,
          })
          assert.equal(interrupted.code, 130, "Manager did not acknowledge the interruption")
          assert.equal((await readInstalled("install.pending")).STATE_RELEASE_VERSION, manifest.RELEASE_VERSION)
          await assert.rejects(lstat(installDirectory + ".install-lock"), { code: "ENOENT" })
          const events = await managed("resume", { ...environment, LINKSENSE_VERSION: "" })
          assert.ok(events.some(event => event.type === "image" && event.source === "cache"))
          await verifyInstallation(manifest)
          await assert.rejects(lstat(path.join(installDirectory, "install.pending")), { code: "ENOENT" })
        })
        await cleanupInstallation()
      }
    }
    if (suite !== "fresh" && previousAssetDirectory) {
      const previous = await verifyAssets(previousAssetDirectory)
      assert.notEqual(previous.RELEASE_VERSION, manifest.RELEASE_VERSION, "Upgrade baseline must be an earlier published release")
      const previousHarness = "codex"
      report.upgradeFrom = previous.RELEASE_VERSION
      report.upgradeAiHarness = previousHarness
      const previousBase = await serveAssets(previousAssetDirectory)
      await step("prepare published-version upgrade fixture", async () => {
        // The previous Full installer has known broken readiness/OCR checks.
        // Build a fixture with its unmodified images, schema, configuration and
        // state writer; this does not certify that old installer as successful.
        const source = await readFile(path.join(previousAssetDirectory, "linksense-installer.sh"), "utf8")
        const script = path.join(directory, "prepare-previous.sh")
        await writeFile(script, publishedInstallationFixture(source), { mode: 0o700 })
        ownsInstallation = true
        await run("sh", [script], { timeout: 1800000, env: { ...environment, LINKSENSE_RELEASE_BASE_URL: previousBase, LINKSENSE_VERSION: previous.RELEASE_VERSION, LINKSENSE_INSTALL_ACTION: "install", LINKSENSE_INSTALL_EDITION: edition } })
        await verifyInstallation(previous, { harness: previousHarness })
      })
      const legacy = await step("seed published-version persistence fixtures", seedAccount)
      await step("configure custom published-version resource limits", async () => {
        const file = path.join(installDirectory, ".env")
        const custom = { LINKSENSE_MAX_CONCURRENT_CONVERSATIONS: "7", LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT: "3", LINKSENSE_WORKER_MEMORY_MB: "6144", LINKSENSE_WORKER_IDLE_TTL_SECONDS: "77" }
        const existing = parseEnvironment(await readFile(file, "utf8"))
        await writeFile(file, Object.entries({ ...existing, ...custom }).map(([key, value]) => `${key}=${value}`).join("\n") + "\n", { mode: 0o600 })
      })
      const legacyBefore = await snapshot()
      const useInstalledUpgrade = previous.RELEASE_VERSION === "v0.3.16" && !manager
      const installedCli = path.join(installDirectory, "bin", "linksense-cli.sh")
      const upgrade = async () => {
        const enclosingPhase = phase
        const token = await step("upgrade persisted published-version data", async () => {
          if (useInstalledUpgrade) {
            await run(installedCli, ["upgrade", manifest.RELEASE_VERSION], { env: environment, timeout: 1800000 })
          } else {
            await entry("upgrade")
          }
          await collectTimings("upgrade-from-published", "upgrade")
          // An older installed CLI runs its bundled bin/upgrade.sh, which rewrites
          // .env with the legacy template; the newly installed CLI converges the
          // managed World on the following restart/start.
          await verifyInstallation(manifest, { harness: previousHarness, allowPendingSetup: true, defaultWorld: !useInstalledUpgrade })
          assertPreserved(legacyBefore, await snapshot())
          const token = await verifyAccount(legacy)
          await runtimeProbe(legacy, "verify")
          const env = await readInstalled(".env")
          // Restore the seeded database in a separate, networkless container. A
          // readable table of contents does not prove the data sections survived.
          await docker([
            "run", "--rm", "-i", "--pull=never", "--network", "none",
            "--mount", "type=volume,src=linksense-backups,dst=/backups,readonly,volume-nocopy",
            "--entrypoint", "sh", env.POSTGRES_IMAGE, "-ec", `
              IFS= read -r expected_admin
              test -n "$expected_admin"
              export PGHOST=/tmp PGUSER=postgres PGDATA=/tmp/restore-check
              gosu postgres initdb --auth-local=trust --auth-host=reject --no-sync >/dev/null
              gosu postgres pg_ctl -l /tmp/restore-check.log -o "-c listen_addresses= -k /tmp" -w start
              trap 'gosu postgres pg_ctl -m fast -w stop' EXIT
              n=0
              for file in /backups/postgres/*.dump; do
                test -s "$file"
                n=$((n + 1))
                db=restored_$n
                createdb "$db"
                pg_restore --exit-on-error --single-transaction --no-owner --no-privileges -d "$db" "$file" >/dev/null 2>&1
                test "$(psql -XAt -d "$db" -c "SELECT id FROM users WHERE role='admin'")" = "$expected_admin"
              done
            `,
          ], { input: legacy.userId + "\n" })
          return token
        })
        phase = enclosingPhase
        return token
      }
      await upgrade()
      if (useInstalledUpgrade) {
        await step("start the upgraded release with default World settings", async () => {
          await run(installedCli, ["stop"], { env: environment, timeout: 300000 })
          await run(installedCli, ["start"], { env: environment, timeout: 600000 })
          verifyDefaultWorldEnvironment(await readInstalled(".env"))
          await verifyInstallation(manifest, { harness: previousHarness, allowPendingSetup: true })
          assertPreserved(legacyBefore, await snapshot())
          await verifyAccount(legacy)
        })
      }
      const bootstrap = await installedAgentBootstrap(request, report.installerTest)
      if (bootstrap) {
        await step("configure and continue the upgraded agent runtime",
          () => verifyHarnessExecution(manifest, legacy, selectedHarness, bootstrap))
      }
      await step("repair upgraded installation", async () => {
        await entry("repair")
        await collectTimings("repair-after-published-upgrade", "repair")
        await verifyReadiness(selectedHarness)
        assertPreserved(legacyBefore, await snapshot())
        await runtimeProbe(legacy, "verify")
      })
    }
    report.success = true
  } catch (error) {
    report.failedPhase = phase
    report.error = redactOutput(error.message, secrets)
    throw new Error(report.error)
  } finally {
    try { await cleanupInstallation() } catch (error) {
      report.success = false
      report.failedPhase ??= "cleanup"
      report.error ??= redactOutput(error.message, secrets)
      throw new Error(report.error)
    } finally {
      for (const child of assetServers) child.kill("SIGTERM")
      await writeFile(path.join(reportDirectory, `${edition}.json`), JSON.stringify(report, null, 2) + "\n")
      await rm(directory, { recursive: true, force: true })
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [assetDirectory, edition, reportDirectory, previousAssetDirectory] = process.argv.slice(2)
  assert.ok(assetDirectory && edition && reportDirectory, "usage: release-installation-smoke.mjs <assets> <core|full> <reports> [previous-assets]")
  runInstallationSmoke({
    assetDirectory: path.resolve(assetDirectory), edition, reportDirectory: path.resolve(reportDirectory),
    previousAssetDirectory: previousAssetDirectory && path.resolve(previousAssetDirectory), suite: process.env.LINKSENSE_SMOKE_SUITE,
  }).catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1 })
}
