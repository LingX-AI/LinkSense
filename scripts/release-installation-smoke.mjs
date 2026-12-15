import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { readFileSync, statfsSync } from "node:fs"
import { appendFile, chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { release, tmpdir, version } from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { verifyReleaseAssets } from "./publish-release.mjs"

const root = path.resolve(import.meta.dirname, "..")
const volumeNames = ["postgres", "redis", "minio", "user-data", "backups", "elasticsearch", "tokenizer"].map(name => `linksense-${name}`)
const networkNames = ["linksense-internal", "linksense-worker-control", "linksense-worker-egress", "linksense-knowledge-internal"]
const secretKey = /PASSWORD|SECRET|TOKEN|(?:^|_)KEY(?:_ID)?$|^DATABASE_URL$|^REDIS_URL$|^DOCLING_REDIS_URL$/u
const resourceKey = /^LINKSENSE_(?:CPU_QUOTA_MODE|(?:API|RUNNER|POSTGRES|REDIS|MINIO|WORKER|ELASTICSEARCH)_MEMORY_MB|(?:API|RUNNER)_NODE_OPTIONS|MAX_CONCURRENT_CONVERSATIONS|RUNNER_APP_SERVER_PROCESS_LIMIT|(?:CODEX_APP_SERVER|WORKER)_IDLE_TTL_SECONDS|KB_[A-Z]+_CONCURRENCY)$/u
const hash = value => createHash("sha256").update(value).digest("hex")

export async function readSystemCaBundle(paths = process.env.SSL_CERT_FILE
  ? [process.env.SSL_CERT_FILE]
  : ["/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt", "/etc/ssl/cert.pem"]) {
  for (const file of paths) {
    try { return await readFile(file) } catch (error) { if (error.code !== "ENOENT") throw error }
  }
  throw new Error("No system CA bundle found; set SSL_CERT_FILE to the trusted system bundle")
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
  const output = await run(binary, args, { cwd: root, env, timeout: 1800000 })
  const events = output.split(/\r?\n/u).map(line => {
    // Do not include untrusted output in assertion messages or JSON reports.
    let event
    try { event = JSON.parse(line) } catch { throw new Error("Expected one manager JSON event per line") }
    assert.ok(event?.action === action && typeof event.type === "string" && Number.isSafeInteger(event.elapsed_ms) && event.elapsed_ms >= 0, "Invalid manager event")
    return event
  })
  assert.ok(events[0].type === "start" && events.at(-1).type === "finish" && events.at(-1).exit_code === 0, "Manager did not finish successfully")
  assert.ok(!events.slice(1, -1).some(event => ["failure", "start", "finish"].includes(event.type)), "Interrupted manager operation")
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
  assert.ok(JSON.stringify(after.volumes) === JSON.stringify(before.volumes), "Persistent volumes were replaced")
  for (const [key, value] of Object.entries(before.resources ?? {})) assert.equal(after.resources[key], value, `Installed resource setting changed: ${key}`)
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

export function verifyInstalledContainers(containers, manifest, edition) {
  const roles = { api: "LINKSENSE_API", web: "LINKSENSE_WEB", runner: "LINKSENSE_RUNNER", migrate: "LINKSENSE_MIGRATE", "worker-image": "LINKSENSE_WORKER", "user-data-init": "BUSYBOX", postgres: "POSTGRES", redis: "REDIS", minio: "MINIO", "minio-init": "MINIO_CLIENT", gateway: "GATEWAY" }
  if (edition === "full") Object.assign(roles, { elasticsearch: "ELASTICSEARCH", "elasticsearch-init": "ELASTICSEARCH", "docling-api": "DOCLING", "docling-worker": "DOCLING" })
  const serviceName = container => container.Config.Labels["com.docker.compose.service"]
  assert.deepEqual(containers.map(serviceName).sort(), Object.keys(roles).sort(), "Installed services differ from the edition contract")
  for (const container of containers) {
    const service = serviceName(container)
    assert.equal(container.Config.Image, manifest[`IMAGE_${roles[service]}`], `Unexpected ${service} image`)
    if (["migrate", "minio-init", "user-data-init", "worker-image", "elasticsearch-init"].includes(service)) {
      assert.equal(container.State.Status, "exited", `${service} has not completed`)
      assert.equal(container.State.ExitCode, 0, `${service} failed`)
    } else assert.equal(container.State.Status, "running", `${service} is not running`)
    if (container.State.Health) assert.equal(container.State.Health.Status, "healthy", `${service} is unhealthy`)
  }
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

export function runSmokeCommand(command, args, { input, cwd, env = {}, timeout = 120000, interruptAfterImage = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: ["pipe", "pipe", "pipe"] })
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

export async function runInstallationSmoke({ assetDirectory, edition, reportDirectory, previousAssetDirectory }) {
  assert.ok(["core", "full"].includes(edition), "Edition must be core or full")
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
  const secrets = new Set()
  const assetServers = []
  let ownsInstallation = false
  let phase = "preflight"
  const report = {
    edition, architecture: process.arch, phases: [], success: false,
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
    const child = spawn(process.execPath, [path.join(root, "scripts/serve-release-assets.mjs"), assets, String(port), certificate, privateKey], { stdio: ["ignore", "pipe", "pipe"] })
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
    assert.ok(names.every(name => volumeNames.includes(name)), "Unexpected data volume")
    const volumes = JSON.parse(await docker(["volume", "inspect", ...names])).map(({ Name, CreatedAt, Mountpoint, Driver }) => ({ Name, CreatedAt, Mountpoint, Driver })).sort((a, b) => a.Name.localeCompare(b.Name))
    return { installedAt: state.STATE_INSTALLED_AT, secrets: Object.fromEntries(Object.entries(env).filter(([key]) => secretKey.test(key)).map(([key, value]) => [key, hash(value)])), resources: Object.fromEntries(Object.entries(env).filter(([key]) => resourceKey.test(key))), volumes }
  }
  const httpPort = await availablePort()
  const origin = `http://127.0.0.1:${httpPort}`
  async function request(route, { body, token, status = 200 } = {}) {
    const response = await fetch(`${origin}/api/v1${route}`, { method: body ? "POST" : "GET", headers: { ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) })
    assert.equal(response.status, status, `Unexpected status for ${route}`)
    return (await response.json()).data
  }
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
  }
  async function runtimeProbe(fixture, operation) {
    // Compare the database identity with the API response here. Only locally
    // generated identifiers belong on the Docker command line.
    const output = await compose(["exec", "-T", "api", "node", "--input-type=module", "-", operation, fixture.id], { input: await readFile(path.join(root, "scripts/fixtures/installed-runtime-probe.mjs")), timeout: 180000 })
    requireProbeCompletion(output, fixture.userId)
  }
  async function verifyInstallation(manifest, cpuMode = process.env.LINKSENSE_CPU_QUOTA_MODE ?? "strict") {
    const state = await readInstalled("install-state.env")
    const env = await readInstalled(".env")
    assert.equal(state.STATE_RELEASE_VERSION, manifest.RELEASE_VERSION)
    assert.equal(env.LINKSENSE_VERSION, manifest.RELEASE_VERSION)
    assert.equal((await stat(path.join(installDirectory, ".env"))).mode & 0o777, 0o600)
    let containers
    for (let attempt = 0; attempt < 150; attempt++) {
      containers = JSON.parse(await docker(["inspect", ...(await compose(["ps", "--all", "--quiet"])).split(/\s+/u)]))
      if (containers.every(container => !container.State.Health || container.State.Health.Status === "healthy")) break
      await delay(2000)
    }
    verifyInstalledContainers(containers, manifest, edition)
    if (manifest.RESOURCE_HOST_ADAPTATION_FORMAT === "1") {
      assert.equal(env.LINKSENSE_CPU_QUOTA_MODE, cpuMode)
      verifyInstalledResources(containers, env)
    }
    await request("/system/health/ready")
  }
  async function cleanupInstallation() {
    if (!ownsInstallation) return
    const containers = await docker(["ps", "--all", "--quiet", "--filter", "label=com.docker.compose.project=linksense"])
    if (containers) await docker(["rm", "--force", ...containers.split(/\s+/u)])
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
    report.host.compose = await docker(["compose", "version", "--short"])
    await checkDaemon()
    const manifest = await verifyAssets(assetDirectory, { version: process.env.RELEASE_VERSION, sourceSha: process.env.SOURCE_SHA, workflowUrl: process.env.RELEASE_WORKFLOW_ID })
    report.version = manifest.RELEASE_VERSION
    report.runtimeSourceSha = manifest.RELEASE_GIT_COMMIT
    report.images = Object.fromEntries(Object.entries(manifest).filter(([key]) => /^IMAGE_(?!.*_DIGEST$)/u.test(key)))
    await run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", privateKey, "-out", certificate], { quiet: true })
    await chmod(privateKey, 0o600)
    await writeFile(caBundle, Buffer.concat([await readSystemCaBundle(), Buffer.from("\n"), await readFile(certificate)]))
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
          const plan = await managed("plan")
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
    const before = await snapshot()
    await step("idempotent installation", async () => { await entry("install"); assertPreserved(before, await snapshot()); await runtimeProbe(fixture, "verify") })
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
          await verifyInstallation(manifest, mode)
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
    if (previousAssetDirectory) {
      const previous = await verifyAssets(previousAssetDirectory)
      assert.notEqual(previous.RELEASE_VERSION, manifest.RELEASE_VERSION, "Upgrade baseline must be an earlier published release")
      report.upgradeFrom = previous.RELEASE_VERSION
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
        await verifyInstallation(previous)
      })
      const legacy = await step("seed published-version persistence fixtures", seedAccount)
      await step("configure custom published-version resource limits", async () => {
        const file = path.join(installDirectory, ".env")
        const custom = { LINKSENSE_MAX_CONCURRENT_CONVERSATIONS: "7", LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT: "3", LINKSENSE_WORKER_MEMORY_MB: "6144", LINKSENSE_WORKER_IDLE_TTL_SECONDS: "77" }
        const existing = parseEnvironment(await readFile(file, "utf8"))
        await writeFile(file, Object.entries({ ...existing, ...custom }).map(([key, value]) => `${key}=${value}`).join("\n") + "\n", { mode: 0o600 })
      })
      const legacyBefore = await snapshot()
      await step("upgrade persisted published-version data", async () => {
        await entry("upgrade")
        await collectTimings("upgrade-from-published", "upgrade")
        await verifyInstallation(manifest)
        assertPreserved(legacyBefore, await snapshot())
        await verifyAccount(legacy)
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
      })
      await step("repair upgraded installation", async () => { await entry("repair"); await collectTimings("repair-after-published-upgrade", "repair"); assertPreserved(legacyBefore, await snapshot()); await runtimeProbe(legacy, "verify") })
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
  runInstallationSmoke({ assetDirectory: path.resolve(assetDirectory), edition, reportDirectory: path.resolve(reportDirectory), ...(previousAssetDirectory ? { previousAssetDirectory: path.resolve(previousAssetDirectory) } : {}) }).catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1 })
}
