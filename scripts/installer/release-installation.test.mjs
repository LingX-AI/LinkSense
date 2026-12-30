import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  access,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  stat,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { createServer } from "node:net"
import path from "node:path"
import test from "node:test"

const root = path.resolve(import.meta.dirname, "../..")
const releaseDirectory = path.join(root, "deploy/release")
const { parse: parseYaml } = createRequire(new URL("../../apps/api/package.json", import.meta.url))("yaml")

test("the release gateway preserves the public protocol reported by a reverse proxy", async () => {
  const gateway = await readFile(
    path.join(releaseDirectory, "gateway.conf.template"),
    "utf8",
  )

  assert.match(
    gateway,
    /map \$http_x_forwarded_proto \$linksense_forwarded_proto \{[\s\S]*default \$\{NGINX_EXTERNAL_SCHEME\};[\s\S]*~\*\^http\$ http;[\s\S]*~\*\^https\$ https;[\s\S]*\}/u,
  )
  // A top-level location's own proxy_pass is indented four spaces; nested
  // locations are indented further and must not stand in for the parent route.
  const proxyingLocations = [
    ...gateway.matchAll(/^ {2}location (.+?) \{([\s\S]*?)^ {2}\}$/gmu),
  ].filter(([, , body]) => /^ {4}proxy_pass /mu.test(body))
  assert.deepEqual(
    proxyingLocations.map(([, declaration]) => declaration).sort(),
    [
      "= /api/v1/local-browser/socket",
      "= /api/v1/browser-use/socket",
      "^~ /html-preview/",
      "^~ /app/",
      "^~ /web/",
      "/api/",
      "~ ^/linksense-(?:files|knowledge)(?:/|$)",
      "/",
    ].sort(),
  )
  for (const [, declaration, body] of proxyingLocations) {
    assert.match(
      body,
      /^ {4}proxy_set_header X-Forwarded-Proto \$linksense_forwarded_proto;$/mu,
      `location ${declaration} must forward the normalized public protocol`,
    )
  }
  assert.doesNotMatch(
    gateway,
    /proxy_set_header X-Forwarded-Proto \$\{NGINX_EXTERNAL_SCHEME\};/u,
  )
})

test("the installer checks the host before creating persistent state", async () => {
  const source = await readFile(
    path.join(releaseDirectory, "linksense-installer.sh"),
    "utf8",
  )
  assert.match(
    source,
    /log_stage "Stage 1: run the read-only host preflight\."\nvalidate_install_dir\nTMP_ROOT=\$\(mktemp -d\)\nhost_lock_installation\nif \[ "\$\{LINKSENSE_MANAGER_EVENTS:-\}" = 1 \]; then resolve_manager_target; fi\nresolve_http_port\nresolve_cpu_mode\npreflight/u,
  )
  assert.match(source, /REQUIRED_DOCKER_API=1\.45/u)
  assert.match(source, /REQUIRED_COMPOSE_VERSION=2\.24\.4/u)
  assert.match(source, /HTTP_PORT=\$\{REQUESTED_HTTP_PORT:-18081\}/u)
  assert.match(source, /LINKSENSE_HTTP_PORT must be an integer between 1 and 65535/u)
  assert.match(source, /STATE_HTTP_PORT/u)
  assert.doesNotMatch(source, /:2760\$/u)
  const host = await readFile(path.join(releaseDirectory, "linksense-host.sh"), "utf8")
  assert.match(host, /available_inodes=.*required_inodes=/u)
  assert.match(source, /host_check_storage Docker_VM/u)
  assert.match(source, /check_release_storage/u)
  assert.match(source, /LINKSENSE_PLATFORM=linux-arm64/u)
  assert.match(source, /LINKSENSE_MAX_CONCURRENT_CONVERSATIONS=\$\{LINKSENSE_MAX_CONCURRENT_CONVERSATIONS:-1\}/u)
  assert.match(source, /LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT=\$\{LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT:-2\}/u)
  assert.match(
    source,
    /HOST_OS" = Darwin[\s\S]*LINKSENSE_DOCKER_SOCKET_SOURCE=\/var\/run\/docker\.sock/u,
  )
  assert.match(source, /verify_existing_volumes/u)
  assert.match(source, /dist\/release\/full-installation-probe\.js/u)
  assert.match(
    source,
    /local_health_url="http:\/\/127\.0\.0\.1:\$HTTP_PORT\/api\/v1\/system\/health\/ready"/u,
  )
  assert.match(source, /verify_existing_volumes\(\) \{[^}]*check_common_volumes required/u)
  assert.match(source, /common_data_volumes\(\) \{[\s\S]*linksense-user-data linksense-backups/u)
  assert.match(source, /check_install_volume "\$volume" "\$common_mode"/u)
  assert.match(
    source,
    /--label com\.linksense\.managed-by=linksense-production/u,
  )
  assert.match(source, /--label com\.linksense\.persistence=critical/u)
  assert.match(source, /--label "com\.linksense\.role=\$\{volume_name#linksense-\}"/u)
  assert.match(source, /--label "com\.linksense\.installation=\$volume_owner"/u)
  assert.match(source, /check_install_volume "\$\{LINKSENSE_USER_DATA_VOLUME-linksense-user-data\}" "\$common_mode" user-data/u)
  assert.match(source, /check_install_volume "\$\{LINKSENSE_BACKUP_VOLUME-linksense-backups\}" "\$common_mode" backups/u)
  assert.match(source, /validate_managed_volume "\$LINKSENSE_BACKUP_VOLUME" backups/u)
  assert.match(source, /load_strict_env "\$INSTALL_DIR\/\.env" runtime/u)
  assert.match(
    source,
    /write_and_activate_runtime_env\(\) \{\n[\s\S]*?^  write_runtime_env\n  load_runtime_env\n\}/mu,
  )
  assert.match(
    source,
    /pull_release_images\n  verify_existing_volumes\n  log_stage "Stage 5\/7: [^"\n]+"\n  write_and_activate_runtime_env\n  install_resources/u,
  )
  assert.match(source, /Required Full secret \$required_secret is missing/u)
  assert.match(
    source,
    /if \[ -n "\$\{LINKSENSE_RELEASE_BASE_URL:-\}" \]; then\n    base=\$\{LINKSENSE_RELEASE_BASE_URL%\/\}\n  else\n    base=\$RELEASE_ASSET_BASE_URL/u,
  )
  assert.match(
    source,
    /for resource in LICENSE LICENSE-EXCEPTIONS\.md ATTRIBUTION\.md TRADEMARK\.md NOTICE THIRD-PARTY-NOTICES\.md compose\.common\.yml "compose\.\$EDITION\.yml" gateway\.conf\.template linksense-cli\.sh "repair-\$EDITION\.sh" upgrade\.sh convert\.sh/u,
  )
  assert.match(source, /RESOURCE_LICENSE_SHA256/u)
  assert.match(source, /LICENSE-EXCEPTIONS\.md\|ATTRIBUTION\.md\|TRADEMARK\.md\|NOTICE\|THIRD-PARTY-NOTICES\.md\)\s+rm -f "\$INSTALL_DIR\/\$previous_file"/u)
  assert.match(source, /RESOURCE_THIRD_PARTY_NOTICES_SHA256/u)
  assert.match(source, /RESOURCE_CLI_SHA256/u)
  assert.match(source, /RESOURCE_UPGRADE_SHA256/u)
  assert.match(source, /RESOURCE_CONVERT_SHA256/u)
  assert.match(source, /\[ "\$ACTION" != convert \]; then printf '%s\\n' bin\/convert\.sh/u)
  assert.match(source, /for resource in \$\(management_script_paths "\$EDITION"\); do\s+install -m 0755/u)
  assert.match(source, /activate_management_cli/u)
  assert.match(source, /STATE_RELEASE_BASE_URL=\$RELEASE_RESOURCE_BASE/u)
  assert.match(source, /\/usr\/local\/bin\/linksense/u)
  assert.match(source, /\$HOME\/\.local\/bin\/linksense/u)
  assert.match(source, /exec sudo --preserve-env=[^ ]+ env LINKSENSE_INSTALL_DIR=/u)
  assert.match(source, /LINKSENSE_CLI_LANGUAGE=/u)
  assert.match(source, /LINKSENSE_RELEASE_BASE_URL=/u)
  assert.doesNotMatch(source, /^\s*\. "\$INSTALL_DIR\/\.env"/mu)
  assert.doesNotMatch(source, /docker\s+(?:system\s+)?prune|compose\s+down\s+-v|volume\s+rm|reset --hard/iu)
})

test("conversion --check leaves the installed download cache untouched", async () => {
  const installer = await readFile(path.join(releaseDirectory, "linksense-installer.sh"), "utf8")
  const download = installerFunctions(installer, ["fail", "sha256_file", "verify_file", "download_verified"])
  const digest = createHash("sha256").update("fixture\n").digest("hex")
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-convert-cache-"))
  try {
    await writeFile(path.join(directory, "install-state.env"), "STATE_FORMAT=2\n")
    const result = spawnSync("sh", ["-s", "--", directory, digest], { cwd: releaseDirectory, encoding: "utf8", input: `
set -eu
. ./linksense-host.sh
${download}
host_download() { printf 'fixture\\n' > "$2"; }
INSTALL_DIR=$1
TMP_ROOT=$1/temporary
mkdir "$TMP_ROOT"
ACTION=convert
LINKSENSE_CONVERT_CHECK=true
download_verified https://example.invalid/fixture "$TMP_ROOT/downloaded" "$2"
test -f "$TMP_ROOT/downloaded"
test ! -e "$INSTALL_DIR/cache" || { echo 'preflight wrote the persistent cache' >&2; exit 1; }
LINKSENSE_CONVERT_CHECK=false
download_verified https://example.invalid/fixture "$TMP_ROOT/downloaded" "$2"
cmp "$INSTALL_DIR/cache/$2" "$TMP_ROOT/downloaded"
` })
    assert.equal(result.status, 0, result.stderr)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("memory preflight keeps Core and Full limits and explains Docker VM allocation on supported hosts", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-memory-"))
  const socketPath = path.join(directory, "docker.sock")
  const server = createServer()
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject)
      server.listen(socketPath, resolve)
    })
    const bin = path.join(directory, "bin")
    await mkdir(bin)
    await writeExecutable(path.join(bin, "uname"), '#!/bin/sh\ncase "$1" in -s) printf "%s\\n" "$LINKSENSE_TEST_OS" ;; -m) printf x86_64 ;; *) exit 64 ;; esac\n')
    await writeExecutable(path.join(bin, "id"), '#!/bin/sh\nprintf "%s\\n" "$LINKSENSE_TEST_UID"\n')
    await writeExecutable(path.join(bin, "docker"), `#!/bin/sh
case "$1:$2:$3" in
  info::) exit 0 ;;
  info:--format:'{{.OSType}}') printf linux ;;
  info:--format:'{{.Architecture}}') printf x86_64 ;;
  info:--format:'{{.MemTotal}}') printf '%s' "$LINKSENSE_TEST_MEMORY_BYTES" ;;
  info:--format:'{{.MemoryLimit}}'|info:--format:'{{.PidsLimit}}'|info:--format:'{{.CPUCfsQuota}}'|info:--format:'{{.CPUCfsPeriod}}') printf true ;;
  version:--format:*) printf 1.45 ;;
  compose:version:*) printf 2.24.4 ;;
  context:inspect:*) printf 'unix://%s' "$LINKSENSE_TEST_SOCKET" ;;
  ps:--all:--filter) exit 0 ;;
  *) exit 64 ;;
esac
`)
    const installer = await readFile(path.join(releaseDirectory, "linksense-installer.sh"), "utf8")
    const mainPosition = installer.indexOf('log_stage "Stage 1: run the read-only host preflight."')
    assert.ok(mainPosition > 0)
    const harness = path.join(directory, "memory-preflight.sh")
    await writeExecutable(harness, `${installer.slice(0, mainPosition)}read_os_release() { OS_ID=ubuntu; }\ncheck_port() { :; }\npreflight\n`)
    for (const hostOs of ["Darwin", "Linux"]) {
      for (const [edition, requiredGiB] of [["core", 8], ["full", 10]]) {
        const requiredKiB = requiredGiB * 1024 * 1024
        for (const memoryKiB of [8124776, requiredKiB - 1, requiredKiB]) {
          const result = spawnSync("/bin/sh", [harness], {
            encoding: "utf8",
            env: {
              HOME: directory,
              PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
              LINKSENSE_INSTALL_ACTION: "install",
              LINKSENSE_INSTALL_EDITION: edition,
              LINKSENSE_INSTALL_DIR: path.join(directory, "install"),
              LINKSENSE_TEST_OS: hostOs,
              LINKSENSE_TEST_UID: hostOs === "Linux" ? "0" : "501",
              LINKSENSE_TEST_SOCKET: socketPath,
              LINKSENSE_TEST_MEMORY_BYTES: String(memoryKiB * 1024),
            },
          })
          assert.equal(result.status, memoryKiB < requiredKiB ? 1 : 0, result.stderr)
          if (memoryKiB < requiredKiB) {
            assert.match(result.stderr, /Insufficient Docker Engine memory/u)
            assert.ok(result.stderr.includes(`${memoryKiB} KiB`), result.stderr)
            assert.ok(result.stderr.includes(`${requiredGiB} GiB`), result.stderr)
            assert.match(result.stderr, /not the host.*physical memory/u)
            assert.match(result.stderr, /docker info --format '\{\{\.MemTotal\}\}'/u)
            if (hostOs === "Darwin") assert.match(result.stderr, /Docker Desktop.*Settings.*Resources.*Memory/u)
          }
        }
      }
    }
    await assert.rejects(access(path.join(directory, "install")))
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve))
    await rm(directory, { recursive: true, force: true })
  }
})

test("the generated Linux management launcher elevates operations but handles help and syntax errors locally", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-launcher-"))
  try {
    const bin = path.join(directory, "bin")
    const installDirectory = path.join(directory, "install")
    const launcher = path.join(directory, "linksense")
    const trace = path.join(directory, "trace")
    await mkdir(bin)
    await mkdir(path.join(installDirectory, "bin"), { recursive: true })
    await writeExecutable(
      path.join(bin, "id"),
      '#!/bin/sh\nprintf "%s\\n" "${LINKSENSE_TEST_UID:-1000}"\n',
    )
    await writeExecutable(
      path.join(bin, "sudo"),
      '#!/bin/sh\nprintf "sudo %s\\n" "$*" >> "$LINKSENSE_TEST_TRACE"\n',
    )
    await writeExecutable(
      path.join(installDirectory, "bin", "linksense-cli.sh"),
      '#!/bin/sh\nprintf "cli language=%s args=%s\\n" "${LINKSENSE_CLI_LANGUAGE:-}" "$*" >> "$LINKSENSE_TEST_TRACE"\n',
    )

    const installer = await readFile(
      path.join(releaseDirectory, "linksense-installer.sh"),
      "utf8",
    )
    const functionStart = installer.indexOf("activate_management_cli() {")
    const functionEnd = installer.indexOf("\nvalidate_managed_volume() {", functionStart)
    assert.ok(functionStart > 0 && functionEnd > functionStart)
    const activateFunction = installer
      .slice(functionStart, functionEnd)
      .replace(
        "launcher_path=/usr/local/bin/linksense",
        `launcher_path=${launcher}`,
      )
      .replace("install -d -m 0755 /usr/local/bin", ":")
    const harness = path.join(directory, "generate-launcher.sh")
    await writeExecutable(
      harness,
      `#!/bin/sh
set -eu
HOST_OS=Linux
HOME=${directory}
INSTALL_DIR=${installDirectory}
TMP_ROOT=${directory}
log() { :; }
fail() { printf '%s\\n' "$*" >&2; exit 1; }
${activateFunction}
activate_management_cli
`,
    )
    execFileSync("/bin/sh", [harness])
    execFileSync("/bin/sh", ["-n", launcher])

    const userResult = spawnSync("/bin/sh", [launcher, "upgrade", "v0.3.0"], {
      encoding: "utf8",
      env: {
        ...process.env,
        LINKSENSE_CLI_LANGUAGE: "zh-CN",
        LINKSENSE_RELEASE_BASE_URL:
          "https://downloads.example/linksense-v0.3.0",
        LINKSENSE_IMAGE_MIRROR: "off",
        LINKSENSE_HUGGINGFACE_MIRRORS: "huggingface.co=mirror.example",
        LINKSENSE_TEST_TRACE: trace,
        PATH: `${bin}:/usr/bin:/bin`,
      },
    })
    assert.equal(userResult.status, 0, userResult.stderr)
    const userTrace = await readFile(trace, "utf8")
    assert.match(userTrace, /^sudo --preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,all_proxy,NO_PROXY,no_proxy env LINKSENSE_INSTALL_DIR=/mu)
    assert.match(userTrace, /LINKSENSE_CLI_LANGUAGE=zh-CN/u)
    assert.match(userTrace, /LINKSENSE_RELEASE_BASE_URL=https:\/\/downloads\.example\/linksense-v0\.3\.0/u)
    assert.match(userTrace, /LINKSENSE_IMAGE_MIRROR=off/u)
    assert.match(userTrace, /LINKSENSE_HUGGINGFACE_MIRRORS=huggingface\.co=mirror\.example/u)
    assert.match(userTrace, /linksense-cli\.sh upgrade v0\.3\.0/u)

    await writeFile(trace, "")
    const rootResult = spawnSync("/bin/sh", [launcher, "status"], {
      encoding: "utf8",
      env: {
        ...process.env,
        LINKSENSE_CLI_LANGUAGE: "en-US",
        LINKSENSE_TEST_TRACE: trace,
        LINKSENSE_TEST_UID: "0",
        PATH: `${bin}:/usr/bin:/bin`,
      },
    })
    assert.equal(rootResult.status, 0, rootResult.stderr)
    assert.match(await readFile(trace, "utf8"), /cli language=en-US args=status/u)

    const assets = path.join(directory, "assets")
    await mkdir(assets)
    execFileSync(process.execPath, [path.join(root, "scripts/installer/bundle-release-installers.mjs"), assets], {
      env: { ...process.env, RELEASE_VERSION: "v0.3.16" },
    })
    await cp(path.join(assets, "linksense-cli.sh"), path.join(installDirectory, "bin", "linksense-cli.sh"))
    execFileSync("/bin/sh", [harness])
    await writeFile(trace, "")
    const env = {
      PATH: `${bin}:/usr/bin:/bin`,
      LINKSENSE_CLI_LANGUAGE: "en-US",
      LINKSENSE_TEST_TRACE: trace,
      LINKSENSE_TEST_UID: "1000",
    }
    for (const [args, expected] of [
      [["restart", "--help"], "Usage: linksense restart"],
      [["uninstall", "--purge", "-h"], "Usage: linksense uninstall [--keep-data|--purge]"],
    ]) {
      const help = spawnSync("/bin/sh", [launcher, ...args], { encoding: "utf8", env })
      assert.equal(help.status, 0, help.stderr)
      assert.equal(help.stdout.trim(), expected)
    }
    const invalid = spawnSync("/bin/sh", [launcher, "status", "--bogus"], { encoding: "utf8", env })
    assert.equal(invalid.status, 64, invalid.stderr)
    assert.match(invalid.stderr, /Invalid command arguments: status/u)
    assert.equal(await readFile(trace, "utf8"), "")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("the generated macOS management launcher stays in the Docker Desktop user context", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-macos-launcher-"))
  try {
    const installDirectory = path.join(directory, "install")
    const trace = path.join(directory, "trace")
    await mkdir(path.join(installDirectory, "bin"), { recursive: true })
    await writeExecutable(
      path.join(installDirectory, "bin", "linksense-cli.sh"),
      '#!/bin/sh\nprintf "install=%s args=%s\\n" "$LINKSENSE_INSTALL_DIR" "$*" > "$LINKSENSE_TEST_TRACE"\n',
    )
    const installer = await readFile(
      path.join(releaseDirectory, "linksense-installer.sh"),
      "utf8",
    )
    const functionStart = installer.indexOf("activate_management_cli() {")
    const functionEnd = installer.indexOf("\nvalidate_managed_volume() {", functionStart)
    const activateFunction = installer.slice(functionStart, functionEnd)
    const harness = path.join(directory, "generate-launcher.sh")
    await writeExecutable(
      harness,
      `#!/bin/sh
set -eu
HOST_OS=Darwin
HOME=${directory}
PATH=/usr/bin:/bin
INSTALL_DIR=${installDirectory}
TMP_ROOT=${directory}
log() { :; }
fail() { printf '%s\\n' "$*" >&2; exit 1; }
${activateFunction}
activate_management_cli
`,
    )
    execFileSync("/bin/sh", [harness])
    const launcher = path.join(directory, ".local", "bin", "linksense")
    execFileSync("/bin/sh", ["-n", launcher])
    const result = spawnSync("/bin/sh", [launcher, "status"], {
      encoding: "utf8",
      env: { ...process.env, LINKSENSE_TEST_TRACE: trace },
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(
      await readFile(trace, "utf8"),
      `install=${installDirectory} args=status\n`,
    )
    assert.doesNotMatch(await readFile(launcher, "utf8"), /sudo/u)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("the installer validates custom ports and preserves an installed port", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-port-"))
  try {
    const bin = path.join(directory, "bin")
    const installDirectory = path.join(directory, "install")
    await mkdir(bin)
    await mkdir(installDirectory)
    await writeExecutable(
      path.join(bin, "id"),
      "#!/bin/sh\nprintf '%s\\n' 501\n",
    )
    await writeExecutable(
      path.join(bin, "uname"),
      "#!/bin/sh\ncase \"$1\" in -s) printf '%s\\n' Darwin ;; -m) printf '%s\\n' arm64 ;; *) exit 1 ;; esac\n",
    )
    const installer = await readFile(
      path.join(releaseDirectory, "linksense-installer.sh"),
      "utf8",
    )
    const mainPosition = installer.indexOf(
      'log_stage "Stage 1: run the read-only host preflight."',
    )
    const harness = path.join(directory, "port.sh")
    await writeExecutable(
      harness,
      `${installer.slice(0, mainPosition)}
verify_private_file() { :; }
resolve_http_port
printf '%s\\n' "$HTTP_PORT"
`,
    )
    const baseEnvironment = {
      ...process.env,
      HOME: directory,
      LINKSENSE_INSTALL_ACTION: "install",
      LINKSENSE_INSTALL_EDITION: "core",
      LINKSENSE_INSTALL_DIR: installDirectory,
      PATH: `${bin}:/usr/bin:/bin`,
    }

    const custom = spawnSync("/bin/sh", [harness], {
      encoding: "utf8",
      env: { ...baseEnvironment, LINKSENSE_HTTP_PORT: "19090" },
    })
    assert.equal(custom.status, 0, custom.stderr)
    assert.equal(custom.stdout.trim(), "19090")

    for (const invalidPort of ["0", "65536", "invalid"]) {
      const invalid = spawnSync("/bin/sh", [harness], {
        encoding: "utf8",
        env: { ...baseEnvironment, LINKSENSE_HTTP_PORT: invalidPort },
      })
      assert.notEqual(invalid.status, 0)
      assert.match(invalid.stderr, /between 1 and 65535/u)
    }

    await writeFile(
      path.join(installDirectory, "install-state.env"),
      "STATE_HTTP_PORT=23456\n",
      { mode: 0o600 },
    )
    const preserved = spawnSync("/bin/sh", [harness], {
      encoding: "utf8",
      env: baseEnvironment,
    })
    assert.equal(preserved.status, 0, preserved.stderr)
    assert.equal(preserved.stdout.trim(), "23456")

    const changed = spawnSync("/bin/sh", [harness], {
      encoding: "utf8",
      env: { ...baseEnvironment, LINKSENSE_HTTP_PORT: "19090" },
    })
    assert.notEqual(changed.status, 0)
    assert.match(changed.stderr, /dedicated port migration/u)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

for (const scenario of [
  { name: "Full installation accepts the public readiness response without private health details", edition: "full", apiReady: true, elasticsearchReady: true, doclingReady: true, success: true },
  { name: "Core installation accepts the public readiness response without checking Full services", edition: "core", apiReady: true, elasticsearchReady: false, doclingReady: false, success: true },
  { name: "Full installation rejects an API readiness failure before probing dependent services", edition: "full", apiReady: false, elasticsearchReady: true, doclingReady: true, success: false },
  { name: "Full installation rejects an unavailable Elasticsearch service despite a ready API", edition: "full", apiReady: true, elasticsearchReady: false, doclingReady: true, success: false },
  { name: "Full installation rejects an unavailable Docling service despite a ready API", edition: "full", apiReady: true, elasticsearchReady: true, doclingReady: false, success: false },
]) {
  test(scenario.name, async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "linksense-readiness-"))
    try {
      const bin = path.join(directory, "bin")
      const runtime = path.join(directory, "runtime")
      const trace = path.join(directory, "trace")
      await mkdir(bin)
      await mkdir(runtime)
      await writeFile(trace, "")
      await writeExecutable(path.join(bin, "id"), "#!/bin/sh\nprintf '%s\\n' 0\n")
      await writeExecutable(path.join(bin, "uname"), '#!/bin/sh\ncase "$1" in -s) printf "%s\\n" Linux ;; -m) printf "%s\\n" x86_64 ;; *) exit 1 ;; esac\n')
      await writeExecutable(path.join(bin, "sleep"), "#!/bin/sh\nexit 0\n")
      await writeExecutable(path.join(bin, "curl"), `#!/bin/sh
printf 'curl %s\\n' "$*" >> "$LINKSENSE_TEST_TRACE"
[ "$LINKSENSE_TEST_API_READY" = true ] || exit 22
output=
while [ "$#" -gt 0 ]; do
  if [ "$1" = -o ]; then output=$2; shift; fi
  shift
done
if [ -n "$output" ]; then
  printf '%s\\n' '{"success":true,"data":{"status":"available","readiness":"ready","checked_at":"2026-10-07T00:00:00Z"}}' > "$output"
else
  printf '%s\\n' '{"success":true,"data":{"status":"available","readiness":"ready","checked_at":"2026-10-07T00:00:00Z"}}'
fi
`)
      const installer = await readFile(path.join(releaseDirectory, "linksense-installer.sh"), "utf8")
      const mainPosition = installer.indexOf('log_stage "Stage 1: run the read-only host preflight."')
      assert.ok(mainPosition > 0)
      const harness = path.join(directory, "readiness.sh")
      await writeExecutable(harness, `${installer.slice(0, mainPosition)}
TMP_ROOT=$LINKSENSE_TEST_RUNTIME
compose() {
  printf 'compose %s\\n' "$*" >> "$LINKSENSE_TEST_TRACE"
  case "$1:\${2:-}:\${3:-}" in
    exec:-T:elasticsearch) [ "$LINKSENSE_TEST_ELASTICSEARCH_READY" = true ] ;;
    exec:-T:docling-api) [ "$LINKSENSE_TEST_DOCLING_READY" = true ] ;;
    ps::) return 0 ;;
    *) return 64 ;;
  esac
}
compose_bounded() { shift; compose "$@"; }
host_service_snapshot() { return 0; }
verify_service_stability() { :; }
wait_for_health
`)
      const result = spawnSync("/bin/sh", [harness], {
        encoding: "utf8",
        timeout: 10_000,
        env: {
          ...process.env,
          LINKSENSE_INSTALL_ACTION: "install",
          LINKSENSE_INSTALL_EDITION: scenario.edition,
          LINKSENSE_INSTALL_DIR: path.join(directory, "install"),
          LINKSENSE_TEST_TRACE: trace,
          LINKSENSE_TEST_RUNTIME: runtime,
          LINKSENSE_TEST_API_READY: String(scenario.apiReady),
          LINKSENSE_TEST_ELASTICSEARCH_READY: String(scenario.elasticsearchReady),
          LINKSENSE_TEST_DOCLING_READY: String(scenario.doclingReady),
          ELASTICSEARCH_ROOT_PASSWORD: "fixture-elasticsearch-password",
          PATH: `${bin}:/usr/bin:/bin`,
        },
      })
      if (scenario.success) assert.equal(result.status, 0, result.stderr)
      else {
        assert.equal(result.status, 1, result.stderr)
        assert.match(result.stderr, /LS_HOST_stability.*readiness_deadline/u)
      }
      const recorded = await readFile(trace, "utf8")
      assert.match(recorded, /\/api\/v1\/system\/health\/ready/u)
      const attempts = scenario.success ? 1 : 60
      assert.equal((recorded.match(/^curl .*\/api\/v1\/system\/health\/ready$/gmu) ?? []).length, attempts)
      assert.equal((recorded.match(/^curl .*http:\/\/127\.0\.0\.1:\d+\/$/gmu) ?? []).length, scenario.apiReady ? attempts : 0)
      if (scenario.edition === "full" && scenario.apiReady) {
        assert.match(recorded, /compose exec -T elasticsearch/u)
        if (scenario.elasticsearchReady) assert.match(recorded, /compose exec -T docling-api/u)
        else assert.doesNotMatch(recorded, /compose exec -T docling-api/u)
      } else {
        assert.doesNotMatch(recorded, /compose exec -T/u)
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
}

test("tokenizer publication makes privately downloaded model files readable and immutable for non-root services", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-tokenizer-permissions-"))
  try {
    const sourceDirectory = path.join(directory, "source")
    const volumeDirectory = path.join(directory, "volume")
    await mkdir(sourceDirectory, { mode: 0o700 })
    await mkdir(volumeDirectory, { mode: 0o755 })
    await writeFile(path.join(sourceDirectory, "config.json"), '{"model_type":"qwen3"}', { mode: 0o600 })
    const installer = await readFile(path.join(releaseDirectory, "linksense-installer.sh"), "utf8")
    const publisher = installer.match(/publish_tokenizer\(\)[\s\S]*?sh -ec '([\s\S]*?)' sh "\$TOKENIZER_REVISION"/u)
    assert.ok(publisher)
    const script = publisher[1]
      .replaceAll("/tokenizer", volumeDirectory)
      .replaceAll("/source", sourceDirectory)
      .replace("mv -Tf", "mv -f")
    const permissionEnv = { ...process.env, COPYFILE_DISABLE: "1" }
    execFileSync("/bin/sh", ["-ec", script, "sh", "fixture-revision"], { env: permissionEnv })

    const file = path.join(volumeDirectory, "current", "config.json")
    assert.equal(await readFile(file, "utf8"), '{"model_type":"qwen3"}')
    assert.equal((await stat(file)).mode & 0o777, 0o444)
    assert.equal((await stat(path.dirname(file))).mode & 0o777, 0o555)
  } finally {
    for (const revision of ["fixture-revision", ".staging"]) {
      const publishedDirectory = path.join(directory, "volume", "releases", revision)
      try {
        await chmod(publishedDirectory, 0o700)
      } catch (error) {
        if (error.code !== "ENOENT") throw error
      }
    }
    await rm(directory, { recursive: true, force: true })
  }
})

test("upgrade drains writes and creates a validated atomic database backup before migration", async () => {
  const source = await readFile(
    path.join(releaseDirectory, "linksense-installer.sh"),
    "utf8",
  )
  const stopIndex = source.indexOf("stop_upgrade_runtime\n")
  const backupIndex = source.indexOf("create_upgrade_backup\n", stopIndex)
  const pendingIndex = source.indexOf("write_upgrade_pending false\n", backupIndex)
  const migrationIndex = source.indexOf("compose run --rm migrate\n", pendingIndex)
  assert.ok(stopIndex > 0)
  assert.ok(backupIndex > stopIndex)
  assert.ok(pendingIndex > backupIndex)
  assert.ok(migrationIndex > pendingIndex)
  assert.match(source, /conversation_turn_start_intents/u)
  assert.match(source, /pg_dump[\s\S]*--format=custom[\s\S]*--no-owner[\s\S]*--no-privileges/u)
  assert.ok((source.match(/pg_restore --file=\/dev\/null/gu) ?? []).length >= 2)
  assert.match(source, /partial_path="\$\{final_path\}\.partial"[\s\S]*ln "\$partial_path" "\$final_path"/u)
  assert.match(source, /volume:\/\/\$LINKSENSE_BACKUP_VOLUME\/postgres\/\$backup_name/u)
  assert.match(source, /UPGRADE_MIGRATION_STARTED=true[\s\S]*write_upgrade_pending true[\s\S]*compose run --rm migrate/u)
  assert.match(
    source,
    /UPGRADE_CONFIG_CHANGED=true\n  write_and_activate_runtime_env\n  install_resources/u,
  )
  assert.match(source, /UPGRADE_PREVIOUS_TOKENIZER_REVISION[\s\S]*\/tokenizer\/current/u)
  assert.match(source, /Only the published v0\.1\.0 installation state can be upgraded from format 1/u)
  assert.match(source, /load_runtime_env "\$STATE_FORMAT"/u)
  assert.match(source, /did not automatically roll back images or the database/u)
  assert.doesNotMatch(source, /compose\s+down\s+-v|docker\s+volume\s+rm|docker\s+(?:system\s+)?prune/iu)
})

test("a healthy same-version upgrade refreshes a legacy Linux launcher without restarting services", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-upgrade-current-"))
  try {
    const bin = path.join(directory, "bin")
    const installDirectory = path.join(directory, "install")
    const installedCli = path.join(installDirectory, "bin", "linksense-cli.sh")
    const launcher = path.join(directory, "linksense")
    const cli = await readFile(path.join(releaseDirectory, "linksense-cli.sh"), "utf8")
    const legacyLauncher = `#!/bin/sh\n# LinkSense managed launcher; updated by install, repair, and upgrade.\nexec sudo env LINKSENSE_INSTALL_DIR=${installDirectory} ${installedCli} "$@"\n`
    await mkdir(bin)
    await mkdir(path.dirname(installedCli), { recursive: true, mode: 0o700 })
    await writeExecutable(launcher, legacyLauncher)
    await writeFile(
      path.join(installDirectory, "install-state.env"),
      "STATE_EDITION=core\n",
      { mode: 0o600 },
    )
    await writeExecutable(
      path.join(bin, "id"),
      "#!/bin/sh\nprintf '%s\\n' \"${MOCK_UID:-501}\"\n",
    )
    await writeExecutable(
      path.join(bin, "uname"),
      "#!/bin/sh\ncase \"$1\" in -s) printf '%s\\n' \"${MOCK_HOST:-Darwin}\" ;; -m) printf '%s\\n' arm64 ;; *) exit 1 ;; esac\n",
    )
    await writeExecutable(path.join(bin, "sudo"), "#!/bin/sh\nexit 73\n")
    const installer = await readFile(
      path.join(releaseDirectory, "linksense-installer.sh"),
      "utf8",
    )
    const mainPosition = installer.indexOf(
      'log_stage "Stage 1: run the read-only host preflight."',
    )
    const harness = path.join(directory, "upgrade-current.sh")
    await writeExecutable(
      harness,
      `${installer.slice(0, mainPosition).replaceAll("/usr/local/bin/linksense", launcher).replace("install -d -m 0755 /usr/local/bin", ":")}
verify_private_file() { :; }
load_strict_env() {
  STATE_FORMAT=2
  STATE_EDITION=core
  STATE_PLATFORM=linux-arm64
  STATE_RELEASE_VERSION=v0.1.0
  STATE_MANIFEST_SHA256=${"a".repeat(64)}
  STATE_INSTALL_DIR="$INSTALL_DIR"
  STATE_INSTALLED_AT=2026-01-01T00:00:00Z
}
require_loaded_keys() { :; }
docker() { printf '%s\\n' 17179869184; }
load_runtime_env() {
  LINKSENSE_EDITION=core
  LINKSENSE_VERSION=v0.1.0
  LINKSENSE_PUBLIC_BASE_URL=http://127.0.0.1:10080
}
verify_existing_volumes() { :; }
fetch_manifest() {
  RELEASE_VERSION=v0.1.0
  MANIFEST_SHA256=${"a".repeat(64)}
  RESOURCE_CLI_SHA256=${createHash("sha256").update(cli).digest("hex")}
}
curl() { :; }
host_service_snapshot() { printf 'snapshot checked\\n'; }
fetch_release_resources() { exit 88; }
TMP_ROOT=$(mktemp -d "${directory}/upgrade.XXXXXX")
upgrade_action
`,
    )
    const env = {
      ...process.env,
      HOME: directory,
      LINKSENSE_INSTALL_ACTION: "upgrade",
      LINKSENSE_INSTALL_DIR: installDirectory,
      LINKSENSE_CLI_LANGUAGE: "en-US",
      PATH: `${bin}:/usr/bin:/bin`,
    }
    const upgrade = (os, uid) => spawnSync("/bin/sh", [harness], {
      encoding: "utf8", env: { ...env, MOCK_HOST: os, MOCK_UID: uid },
    })
    const unchanged = upgrade("Darwin", "501")
    assert.equal(unchanged.status, 0, unchanged.stderr)
    assert.match(unchanged.stdout, /LinkSense core is already running the latest release v0\.1\.0/u)
    assert.doesNotMatch(unchanged.stdout, /PostgreSQL backup|Stage 4\/9/u)
    assert.equal(await readFile(launcher, "utf8"), legacyLauncher)

    const linkedCli = path.join(directory, "linked-cli.sh")
    await writeFile(linkedCli, cli, { mode: 0o755 })
    await symlink(linkedCli, installedCli)
    const linked = upgrade("Linux", "0")
    assert.notEqual(linked.status, 0, linked.stdout)
    assert.match(linked.stderr, /\[LS_HOST_invalid_config\]/u)
    assert.equal(await readFile(launcher, "utf8"), legacyLauncher)
    await rm(installedCli)

    await writeFile(installedCli, cli + "\n# modified fixture\n", { mode: 0o755 })
    const tampered = upgrade("Linux", "0")
    assert.notEqual(tampered.status, 0, tampered.stdout)
    assert.match(tampered.stderr, /Checksum mismatch/u)
    assert.equal(await readFile(launcher, "utf8"), legacyLauncher)

    await writeFile(installedCli, cli)
    const refreshed = upgrade("Linux", "0")
    assert.equal(refreshed.status, 0, refreshed.stderr)
    assert.doesNotMatch(refreshed.stdout, /PostgreSQL backup|Stage 4\/9/u)
    const help = spawnSync("/bin/sh", [launcher, "restart", "--help"], { encoding: "utf8", env })
    assert.equal(help.status, 0, help.stderr)
    assert.equal(help.stdout.trim(), "Usage: linksense restart")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("a successful install ends with a prominent initialization credential", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-credential-prompt-"))
  try {
    const bin = path.join(directory, "bin")
    await mkdir(bin)
    await writeExecutable(
      path.join(bin, "id"),
      "#!/bin/sh\nprintf '%s\\n' 0\n",
    )
    await writeExecutable(
      path.join(bin, "uname"),
      "#!/bin/sh\ncase \"$1\" in -s) printf '%s\\n' Linux ;; -m) printf '%s\\n' x86_64 ;; *) exit 1 ;; esac\n",
    )
    const installer = await readFile(
      path.join(releaseDirectory, "linksense-installer.sh"),
      "utf8",
    )
    const mainPosition = installer.indexOf(
      'log_stage "Stage 1: run the read-only host preflight."',
    )
    assert.ok(mainPosition > 0)
    const diagnosticsPosition = installer.lastIndexOf(
      'log "Diagnostics:',
      mainPosition,
    )
    const promptPosition = installer.lastIndexOf(
      "\n  print_initialization_credential\n",
      mainPosition,
    )
    assert.ok(diagnosticsPosition > 0)
    assert.ok(
      promptPosition > diagnosticsPosition,
      "the credential prompt must be the final installation output",
    )

    const harness = path.join(directory, "credential-prompt.sh")
    await writeExecutable(
      harness,
      `${installer.slice(0, mainPosition)}print_initialization_credential\n`,
    )
    const result = spawnSync("/bin/sh", [harness], {
      encoding: "utf8",
      env: {
        ...process.env,
        LINKSENSE_INSTALL_ACTION: "install",
        LINKSENSE_INSTALL_EDITION: "core",
        LINKSENSE_INITIALIZATION_TOKEN: "test-initialization-credential",
        LINKSENSE_PUBLIC_BASE_URL: "http://192.0.2.10:18081",
        PATH: `${bin}:/usr/bin:/bin`,
        TERM: "dumb",
      },
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(
      result.stdout,
      /ACTION REQUIRED: SAVE YOUR INITIALIZATION CREDENTIAL NOW/u,
    )
    assert.match(result.stdout, /LinkSense is ready at: http:\/\/192\.0\.2\.10:18081/u)
    assert.match(result.stdout, /^test-initialization-credential$/mu)
    assert.doesNotMatch(
      result.stdout,
      /initialization credential:\s*test-initialization-credential/iu,
    )
    assert.match(result.stdout, /create the first administrator/u)
    assert.match(result.stdout, /Do not share it/u)
    assert.match(result.stdout, /Future repair runs will not display it again/u)
    assert.match(
      result.stdout.trimEnd(),
      /========================================================================$/u,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("managed release volumes are labeled once and rejected when their identity is invalid", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-volume-contract-"))
  try {
    const bin = path.join(directory, "bin")
    const state = path.join(directory, "volume-exists")
    const trace = path.join(directory, "trace")
    await mkdir(bin)
    await writeExecutable(
      path.join(bin, "id"),
      "#!/bin/sh\nprintf '%s\\n' 0\n",
    )
    await writeExecutable(
      path.join(bin, "uname"),
      "#!/bin/sh\ncase \"$1\" in -s) printf '%s\\n' Linux ;; -m) printf '%s\\n' x86_64 ;; *) exit 1 ;; esac\n",
    )
    await writeExecutable(
      path.join(bin, "docker"),
      `#!/bin/sh
printf '%s\\n' "$*" >> "$LINKSENSE_TEST_TRACE"
case "$1:$2" in
  volume:ls)
    if [ -f "$LINKSENSE_TEST_STATE" ]; then printf '%s\\n' "$LINKSENSE_TEST_VOLUME"; fi ;;
  volume:inspect)
    [ "$3" = --format ] && [ "$5" = "$LINKSENSE_TEST_VOLUME" ] || exit 64
    if [ "\${LINKSENSE_TEST_LABEL_MODE:-valid}" = valid ]; then
      printf '%s:local:null:linksense-production:critical:user-data:%s::\\n' "$5" "$(cat "$LINKSENSE_TEST_STATE")"
    else
      printf '%s:local:null:\\n' "$5"
    fi
    ;;
  volume:create)
    printf '%s\\n' "$@" | sed -n 's/^com.linksense.installation=//p' > "$LINKSENSE_TEST_STATE"
    ;;
  ps:*) : ;;
  *) exit 64 ;;
esac
`,
    )
    const installer = await readFile(
      path.join(releaseDirectory, "linksense-installer.sh"),
      "utf8",
    )
    const mainPosition = installer.indexOf(
      'log_stage "Stage 1: run the read-only host preflight."',
    )
    assert.ok(mainPosition > 0)
    const harness = path.join(directory, "volume-contract.sh")
    await writeExecutable(
      harness,
      `${installer.slice(0, mainPosition)}STATE_COMMON_VOLUME_LABELS=1\ncheck_install_volume "$LINKSENSE_TEST_VOLUME" create\n`,
    )
    const environment = {
      ...process.env,
      LINKSENSE_INSTALL_ACTION: "install",
      LINKSENSE_INSTALL_EDITION: "core",
      LINKSENSE_TEST_STATE: state,
      LINKSENSE_TEST_TRACE: trace,
      LINKSENSE_TEST_VOLUME: "linksense-user-data",
      STATE_STARTED_AT: "2026-12-07T00:00:00Z",
      LINKSENSE_INSTALL_DIR: directory,
      PATH: `${bin}:/usr/bin:/bin`,
    }

    execFileSync("/bin/sh", [harness], { env: environment })
    execFileSync("/bin/sh", [harness], { env: environment })
    const recorded = await readFile(trace, "utf8")
    assert.equal((recorded.match(/^volume create /gmu) ?? []).length, 1)
    assert.match(recorded, /--driver local/u)
    assert.match(recorded, /--label com\.linksense\.managed-by=linksense-production/u)
    assert.match(recorded, /--label com\.linksense\.persistence=critical/u)
    assert.match(recorded, /--label com\.linksense\.role=user-data/u)
    assert.match(recorded, /--label com\.linksense\.installation=[a-f0-9]{64}/u)

    const invalid = spawnSync("/bin/sh", [harness], {
      encoding: "utf8",
      env: { ...environment, LINKSENSE_TEST_LABEL_MODE: "missing" },
    })
    assert.notEqual(invalid.status, 0)
    assert.match(
      `${invalid.stdout}${invalid.stderr}`,
      /linksense-user-data\/ownership .*docker volume inspect linksense-user-data/u,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("supported hosts map to the matching Linux container platform", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-platforms-"))
  try {
    const bin = path.join(directory, "bin")
    await mkdir(bin)
    await writeExecutable(
      path.join(bin, "uname"),
      `#!/bin/sh
case "$1" in
  -s) printf '%s\\n' "$LINKSENSE_TEST_OS" ;;
  -m) printf '%s\\n' "$LINKSENSE_TEST_ARCH" ;;
  *) exit 1 ;;
esac
`,
    )
    await writeExecutable(
      path.join(bin, "id"),
      "#!/bin/sh\nprintf '%s\\n' \"$LINKSENSE_TEST_UID\"\n",
    )
    const installer = await readFile(
      path.join(releaseDirectory, "linksense-installer.sh"),
      "utf8",
    )
    const mainPosition = installer.indexOf(
      'log_stage "Stage 1: run the read-only host preflight."',
    )
    const harness = path.join(directory, "platform.sh")
    await writeExecutable(
      harness,
      `${installer.slice(0, mainPosition)}printf '%s|%s\\n' "$LINKSENSE_PLATFORM" "$INSTALL_DIR"\n`,
    )

    for (const scenario of [
      { os: "Linux", arch: "x86_64", uid: "0", expected: "linux-amd64|/opt/linksense" },
      { os: "Linux", arch: "aarch64", uid: "0", expected: "linux-arm64|/opt/linksense" },
      { os: "Darwin", arch: "x86_64", uid: "501", expected: "linux-amd64|/Users/test/.linksense" },
      { os: "Darwin", arch: "arm64", uid: "501", expected: "linux-arm64|/Users/test/.linksense" },
    ]) {
      const result = spawnSync("/bin/sh", [harness], {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: "/Users/test",
          LINKSENSE_INSTALL_ACTION: "install",
          LINKSENSE_INSTALL_EDITION: "core",
          LINKSENSE_TEST_OS: scenario.os,
          LINKSENSE_TEST_ARCH: scenario.arch,
          LINKSENSE_TEST_UID: scenario.uid,
          PATH: `${bin}:/usr/bin:/bin`,
        },
      })
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout.trim(), scenario.expected)
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test(
  "preflight failures never create LinkSense state or run Docker mutations",
  async () => {
    const bundleDirectory = await mkdtemp(
      path.join(tmpdir(), "linksense-preflight-bundle-"),
    )
    try {
      execFileSync(
        process.execPath,
        [path.join(root, "scripts/installer/bundle-release-installers.mjs"), bundleDirectory],
        { env: { ...process.env, RELEASE_VERSION: "v0.1.0" } },
      )
      const bundled = path.join(bundleDirectory, "install-core.sh")
      const bundledSource = await readFile(bundled, "utf8")
      const discoveryCall = "\nhost_discover_docker_tools\n"
      assert.equal(bundledSource.split(discoveryCall).length - 1, 1)
      const isolated = path.join(bundleDirectory, "isolated-install-core.sh")
      // Tool discovery is tested separately; these fixtures own the complete
      // CLI inventory and must not discover the developer machine's Docker.
      await writeExecutable(isolated, bundledSource.replace(discoveryCall, "\n"))
      await Promise.all(
        [
          { name: "docker-missing", docker: null, message: /LS_HOST_tools/u },
          { name: "daemon-stopped", docker: "daemon-stopped", message: /Docker Desktop is stopped/u },
          { name: "engine-old", docker: "engine-old", message: /API 1\.44 is too old/u },
          { name: "engine-client-old", docker: "engine-client-old", os: "Linux", message: /(?:API 1\.43 is too old|LS_HOST_engine)/u },
          { name: "compose-missing", docker: "compose-missing", message: /LS_HOST_download/u },
          { name: "compose-old", docker: "compose-old", message: /LS_HOST_download/u },
        ].map(async (scenario) => {
          const directory = await mkdtemp(
            path.join(tmpdir(), "linksense-preflight-"),
          )
          try {
            const bin = path.join(directory, "bin")
            const installDirectory = path.join(directory, "install")
            const trace = path.join(directory, "trace")
            await mkdir(bin)
            await writeExecutable(
              path.join(bin, "id"),
              `#!/bin/sh\nprintf '%s\\n' ${scenario.os === "Linux" ? "0" : "501"}\n`,
            )
            await writeExecutable(
              path.join(bin, "uname"),
              `#!/bin/sh\ncase "$1" in -s) printf '%s\\n' ${scenario.os || "Darwin"} ;; -m) printf '%s\\n' x86_64 ;; *) exit 1 ;; esac\n`,
            )
            await writeExecutable(
              path.join(bin, "curl"),
              "#!/bin/sh\nprintf 'curl %s\\n' \"$*\" >> \"$LINKSENSE_TEST_TRACE\"\nexit 99\n",
            )
            await Promise.all(
              ["awk", "cmp", "script", "grep", "head", "tr", "sed", "dirname", "mktemp", "mkdir", "rm", "rmdir", "ps"].map((command) =>
                linkSystemCommand(command, bin),
              ),
            )
            if (scenario.docker !== null) {
              await writeExecutable(
                path.join(bin, "docker"),
                dockerPreflightStub(scenario.docker),
              )
            }
            const result = await spawnResult("/bin/sh", [isolated], {
              env: {
                HOME: directory,
                LINKSENSE_INSTALL_DIR: installDirectory,
                LINKSENSE_TEST_TRACE: trace,
                LINKSENSE_CLI_LANGUAGE: "en-US",
                PATH: bin,
              },
            })
            assert.notEqual(result.status, 0, scenario.name)
            assert.match(`${result.stdout}${result.stderr}`, scenario.message)
            await assert.rejects(access(installDirectory))
            const recorded = await readFile(trace, "utf8").catch(() => "")
            assert.doesNotMatch(
              recorded,
              /\b(?:pull|up|run|create|rm|prune|stop|restart)\b/iu,
            )
            if (scenario.name.startsWith("compose")) assert.match(recorded, /curl.*docker-compose-darwin-x86_64/u)
            else assert.doesNotMatch(recorded, /^curl /mu)
          } finally {
            await rm(directory, { recursive: true, force: true })
          }
        }),
      )
    } finally {
      await rm(bundleDirectory, { recursive: true, force: true })
    }
  },
)

test("Core and Full compose models expose only the gateway on the configured port", () => {
  const docker = spawnSync("docker", ["compose", "version"], {
    encoding: "utf8",
  })
  if (docker.status !== 0) return

  const core = renderCompose("core")
  const full = renderCompose("full")
  const coreServices = composeServices("core")
  const fullServices = composeServices("full")

  assert.deepEqual(
    coreServices.filter((service) =>
      ["elasticsearch", "elasticsearch-init", "docling-api", "docling-worker"].includes(
        service,
      ),
    ),
    [],
  )
  for (const service of [
    "elasticsearch",
    "elasticsearch-init",
    "docling-api",
    "docling-worker",
  ]) {
    assert.ok(fullServices.includes(service), `Full is missing ${service}`)
  }
  assert.match(core, /published: "18081"/u)
  assert.match(full, /published: "18081"/u)
  assert.match(renderCompose("core", { LINKSENSE_HTTP_PORT: "19090" }), /published: "19090"/u)
  assert.equal((core.match(/published:/gu) ?? []).length, 1)
  assert.equal((full.match(/published:/gu) ?? []).length, 1)
  assert.doesNotMatch(core, /DOCLING_SERVE_URL|LINKSENSE_KB_ELASTICSEARCH_URL/u)
  assert.doesNotMatch(core, /linksense-knowledge-internal/u)
  assert.match(full, /DOCLING_SERVE_URL/u)
  assert.match(full, /LINKSENSE_KB_ELASTICSEARCH_URL/u)
  assert.match(full, /name: linksense-knowledge-internal/u)
  assert.match(full, /internal: true/u)
})

test("release Compose does not receive or render Agent environment selectors", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-compose-harness-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const envFile = path.join(directory, ".env")
  for (const edition of ["core", "full"]) {
    for (const saved of [null, "pi"]) {
      await writeFile(envFile, saved ? `LINKSENSE_INSTALLED_AI_HARNESS=${saved}\n` : "", { mode: 0o600 })
      const env = {
        ...composeEnvironment(edition),
        LINKSENSE_AI_HARNESS: "dsh",
        LINKSENSE_INSTALLED_AI_HARNESS: "claude",
      }
      const args = composeArguments(edition, ["config", "--format", "json"])
      args.splice(1, 0, "--env-file", envFile)
      const { services } = JSON.parse(execFileSync("docker", args, { encoding: "utf8", env }))
      for (const service of ["api", "runner"]) {
        assert.equal(services[service].environment.LINKSENSE_AI_HARNESS, undefined, `${edition} ${service}`)
        assert.equal(services[service].environment.LINKSENSE_INSTALLED_AI_HARNESS, undefined, `${edition} ${service}`)
      }
    }
  }
})

test("Core and Full releases share edition and managed browser settings across API and Runner", () => {
  for (const edition of ["core", "full"]) {
    const { services } = JSON.parse(
      execFileSync("docker", composeArguments(edition, ["config", "--format", "json"]), {
        encoding: "utf8",
        env: { ...composeEnvironment(edition), LINKSENSE_MANAGED_BROWSER_ENABLED: "false" },
      })
    )
    for (const service of ["api", "runner"]) {
      assert.equal(services[service].environment.LINKSENSE_EDITION, edition, `${edition} ${service}`)
      assert.equal(services[service].environment.LINKSENSE_MANAGED_BROWSER_ENABLED, "false", `${edition} ${service}`)
    }
  }
})

test("the installer accepts an installed managed browser setting during repair and upgrade", async () => {
  const installer = await readFile(path.join(releaseDirectory, "linksense-installer.sh"), "utf8")
  const parser = installer.match(/^load_strict_env\(\) \{\n[\s\S]*?^\}/mu)
  assert.ok(parser)
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-managed-browser-"))
  try {
    const envFile = path.join(directory, ".env")
    const readSetting = () => spawnSync("sh", ["-c", `
set -eu
fail() { printf '%s\\n' "$*" >&2; exit 1; }
${parser[0]}
unset LINKSENSE_MANAGED_BROWSER_ENABLED
load_strict_env "$1" runtime
printf '%s\\n' "\${LINKSENSE_MANAGED_BROWSER_ENABLED:-true}"
`, "installer-fixture", envFile], { encoding: "utf8" })

    for (const [envText, expected] of [["LINKSENSE_EDITION=core\n", "true"],
      ["LINKSENSE_MANAGED_BROWSER_ENABLED=false\n", "false"]]) {
      await writeFile(envFile, envText, { mode: 0o600 })
      const result = readSetting()
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout.trim(), expected)
    }

    await writeFile(envFile, "LINKSENSE_MANAGED_BROWSER_ENABLED=no\n")
    const invalid = readSetting()
    assert.equal(invalid.status, 1)
    assert.match(invalid.stderr, /Invalid value for LINKSENSE_MANAGED_BROWSER_ENABLED/u)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("Core and Full keep distinct immutable server and client images with native readiness and initialization", () => {
  for (const edition of ["core", "full"]) {
    const environment = composeEnvironment(edition)
    const image = `docker.io/pgsty/silo@sha256:${"b".repeat(64)}`
    const client = `ghcr.io/lingx-ai/linksense-minio-client@sha256:${"c".repeat(64)}`
    environment.MINIO_IMAGE = image
    environment.MINIO_CLIENT_IMAGE = client
    const { services } = JSON.parse(
      execFileSync("docker",
        composeArguments(edition, ["config", "--format", "json"]),
        { encoding: "utf8", env: environment },
      ),
    )
    assert.equal(services.minio.image, image)
    assert.equal(services["minio-init"].image, client)
    assert.deepEqual(services.minio.healthcheck.test, ["CMD", "/usr/bin/silo", "healthcheck", "ready"])
    assert.deepEqual(services["minio-init"].entrypoint, ["/bin/sh", "-ec"])
    assert.match(services["minio-init"].command.join("\n"), /mcli mb --ignore-existing/u)
    assert.match(
      services["minio-init"].command.join("\n"),
      /mcli admin policy attach local readwrite/u,
    )
  }
})

test("release startup allows worker initialization to finish during slow cold installs", async () => {
  const compose = parseYaml(
    await readFile(
      path.join(releaseDirectory, "compose.common.yml"),
      "utf8",
    ),
  )

  assert.equal(
    compose.services.runner.environment.LINKSENSE_WORKER_READY_TIMEOUT_SECONDS,
    "${LINKSENSE_WORKER_READY_TIMEOUT_SECONDS:-180}",
  )
  assert.equal(
    compose.services.api.environment.LINKSENSE_WORKER_READY_TIMEOUT_SECONDS,
    "${LINKSENSE_WORKER_READY_TIMEOUT_SECONDS:-180}",
  )
  const installer = await readFile(
    path.join(releaseDirectory, "linksense-installer.sh"),
    "utf8",
  )
  assert.match(
    installer,
    /LINKSENSE_WORKER_READY_TIMEOUT_SECONDS=\$\{LINKSENSE_WORKER_READY_TIMEOUT_SECONDS:-180\}/u,
  )
})

test("Full enforces its configured Elasticsearch budget and keeps pre-change unlimited installations usable", () => {
  for (const limit of [undefined, "0", "2048"]) {
    const environment = composeEnvironment("full")
    delete environment.LINKSENSE_ELASTICSEARCH_MEMORY_MB
    if (limit !== undefined) environment.LINKSENSE_ELASTICSEARCH_MEMORY_MB = limit
    const { services } = JSON.parse(execFileSync("docker", composeArguments("full", ["config", "--format", "json"]), { encoding: "utf8", env: environment }))
    assert.equal(Number(services.elasticsearch.mem_limit ?? 0), Number(limit ?? 0) * 1024 ** 2)
  }
})

test("telemetry is private to the API, shared across replicas and scoped by Compose project", async () => {
  for (const file of ["docker-compose.yml", "deploy/release/compose.common.yml"]) {
    const { services, volumes } = parseYaml(await readFile(path.join(root, file), "utf8"))
    assert.equal(services.api.environment.LINKSENSE_TELEMETRY_DISABLED, "${LINKSENSE_TELEMETRY_DISABLED-false}")
    assert.equal(services.api.environment.LINKSENSE_TELEMETRY_STATE_DIR, "/srv/linksense/telemetry")
    assert.ok(services.api.volumes.includes("telemetry-data:/srv/linksense/telemetry"))
    for (const [service, config] of Object.entries(services)) {
      if (service !== "api") assert.doesNotMatch(JSON.stringify(config), /TELEMETRY_|telemetry-data/u)
    }
    if (file === "docker-compose.yml") {
      assert.equal(volumes["telemetry-data"], null, "Compose must generate a project-scoped volume name")
      assert.equal(services.api.environment.LINKSENSE_TELEMETRY_HOST_OS, "unknown")
    } else {
      assert.match(volumes["telemetry-data"].name, /^\$\{COMPOSE_PROJECT_NAME:\?[^}]+\}-telemetry$/u)
      assert.equal(services.api.environment.LINKSENSE_TELEMETRY_HOST_OS, "${LINKSENSE_TELEMETRY_HOST_OS:-unknown}")
    }
  }
  const production = await readFile(path.join(root, "deploy/compose/docker-compose.production.yml"), "utf8")
  assert.match(production, /^  api:\n(?:    [^\n]*\n)*?      - type: volume\n        source: telemetry-data\n        target: \/srv\/linksense\/telemetry$/mu)
  const runtime = await readFile(path.join(root, "deploy/docker/Dockerfile.api"), "utf8")
  assert.match(runtime, /install -d -m 0700 -o node -g node \/srv\/linksense\/telemetry[\s\S]+USER node/u)
})

test("rendered telemetry volumes isolate projects and keep both editions and the production stack consistent", () => {
  const example = path.join(root, ".env.example")
  for (const edition of ["core", "full", "production"]) {
    const names = new Set()
    for (const project of ["one", "two"]) {
      const env = edition === "production" ? { ...process.env, LINKSENSE_COMPOSE_ENV_FILE: example } : composeEnvironment(edition)
      const base = edition === "production" ? ["compose", "--env-file", example, "-f", path.join(root, "deploy/compose/docker-compose.production-stack.yml")] : composeArguments(edition)
      const config = JSON.parse(execFileSync("docker", [...base, "config", "--format", "json"], {
        encoding: "utf8",
        env: { ...env, COMPOSE_PROJECT_NAME: project, LINKSENSE_TELEMETRY_DISABLED: "true", LINKSENSE_TELEMETRY_HOST_OS: "macos" },
      }))
      const api = config.services.api
      assert.equal(api.environment.LINKSENSE_TELEMETRY_DISABLED, "true")
      assert.equal(api.environment.LINKSENSE_TELEMETRY_HOST_OS, edition === "production" ? "unknown" : "macos")
      assert.equal(api.volumes.find(volume => volume.target === "/srv/linksense/telemetry").source, "telemetry-data")
      names.add(config.volumes["telemetry-data"].name)
    }
    assert.equal(names.size, 2, edition)
  }
})

test("release compose treats existing business volumes as externally managed", async () => {
  const docker = spawnSync("docker", ["compose", "version"], {
    encoding: "utf8",
  })
  if (docker.status !== 0) return

  const commonSource = await readFile(
    path.join(releaseDirectory, "compose.common.yml"),
    "utf8",
  )
  assert.match(
    commonSource,
    /backup-data:\n\s+external: true\n\s+name: \$\{LINKSENSE_BACKUP_VOLUME\}/u,
  )

  for (const edition of ["core", "full"]) {
    const compose = JSON.parse(
      execFileSync(
        "docker",
        composeArguments(edition, ["config", "--format", "json"]),
        { encoding: "utf8", env: composeEnvironment(edition) },
      ),
    )
    for (const volume of [
      "linksense-postgres",
      "linksense-redis",
      "linksense-minio",
      "linksense-user-data",
      ...(edition === "full"
        ? ["linksense-elasticsearch", "linksense-tokenizer"]
        : []),
    ]) {
      const declaration = Object.values(compose.volumes).find(
        (candidate) => candidate.name === volume,
      )
      assert.ok(declaration, `${volume} must be declared`)
      assert.equal(
        declaration.external,
        true,
        `${volume} must remain outside the Compose lifecycle`,
      )
    }
  }
})

test("release Web waits for a healthy API before Nginx resolves its upstream", () => {
  const docker = spawnSync("docker", ["compose", "version"], {
    encoding: "utf8",
  })
  if (docker.status !== 0) return

  for (const edition of ["core", "full"]) {
    const compose = JSON.parse(
      execFileSync(
        "docker",
        composeArguments(edition, ["config", "--format", "json"]),
        { encoding: "utf8", env: composeEnvironment(edition) },
      ),
    )
    assert.deepEqual(compose.services.web.depends_on.api, {
      condition: "service_healthy",
      required: true,
    })
    assert.equal(
      compose.services.api.depends_on.web,
      undefined,
      "the startup dependency graph must remain acyclic",
    )
  }
})

test("release API receives the immutable installed LinkSense version", () => {
  const docker = spawnSync("docker", ["compose", "version"], {
    encoding: "utf8",
  })
  if (docker.status !== 0) return

  for (const edition of ["core", "full"]) {
    const compose = JSON.parse(
      execFileSync(
        "docker",
        composeArguments(edition, ["config", "--format", "json"]),
        { encoding: "utf8", env: composeEnvironment(edition) },
      ),
    )
    assert.equal(compose.services.api.environment.LINKSENSE_VERSION, "v0.1.0")
    assert.equal(compose.services.gateway.labels["com.linksense.release.version"], "v0.1.0")
  }
})

test("Full Docling logging excludes private task arguments from vendor JSON extras", () => {
  const compose = JSON.parse(execFileSync("docker", composeArguments("full", ["config", "--format", "json"]), {
    encoding: "utf8", env: composeEnvironment("full"),
  }))
  for (const name of ["docling-api", "docling-worker"]) {
    assert.equal(compose.services[name].environment.DOCLING_SERVE_LOG_FORMAT, "text")
  }
})

test("Full runs the official Docling image offline as a constrained non-root user", async () => {
  const compose = await readFile(
    path.join(releaseDirectory, "compose.full.yml"),
    "utf8",
  )
  assert.equal((compose.match(/user: "1001:0"/gu) ?? []).length, 2)
  assert.equal((compose.match(/no-new-privileges:true/gu) ?? []).length, 2)
  assert.equal((compose.match(/cap_drop:/gu) ?? []).length, 2)
  assert.match(compose, /HF_HUB_OFFLINE: "1"/u)
  assert.match(compose, /TRANSFORMERS_OFFLINE: "1"/u)
  assert.match(compose, /tokenizer-data:\$\{LINKSENSE_TOKENIZER_MOUNT_PATH\}:ro/u)
  assert.match(compose, /mem_limit: 8g/u)
  assert.match(compose, /pids_limit: 512/u)
})

test("every LinkSense release image contains the CPAL license and separate permissions", async () => {
  const [api, web, runner] = await Promise.all(
    ["deploy/docker/Dockerfile.api", "deploy/docker/Dockerfile.web", "deploy/docker/Dockerfile.runner"].map((filename) =>
      readFile(path.join(root, filename), "utf8"),
    ),
  )
  const licenseCopy =
    /COPY --chmod=0444 LICENSE \/usr\/share\/licenses\/linksense\/LICENSE/gu
  assert.equal((api.match(licenseCopy) ?? []).length, 2)
  assert.equal((web.match(licenseCopy) ?? []).length, 2)
  assert.equal((runner.match(licenseCopy) ?? []).length, 1)
  const baseline = await readFile(path.join(root, "deploy/baselines/Dockerfile.runtime"), "utf8")
  const stages = new Map(
    [...baseline.matchAll(/^FROM (\S+) AS (\S+)\n([\s\S]*?)(?=^FROM |\s*$\s*(?![\s\S]))/gmu)]
      .map(([, parent, stage, body]) => [stage, { parent, body }]),
  )
  assert.match(runner, /FROM \$\{BASELINE_WORKER_IMAGE\} AS worker/u)
  const supplementalCopy =
    /COPY --chmod=0444 LICENSE-EXCEPTIONS\.md ATTRIBUTION\.md TRADEMARK\.md NOTICE \/usr\/share\/licenses\/linksense\//gu
  assert.equal((api.match(supplementalCopy) ?? []).length, 2)
  assert.equal((web.match(supplementalCopy) ?? []).length, 2)
  assert.equal((runner.match(supplementalCopy) ?? []).length, 1)
  for (const runtime of ["node", "api", "worker", "web"]) {
    let contents = ""
    for (let stage = stages.get(runtime); stage; stage = stages.get(stage.parent)) {
      contents += stage.body
    }
    assert.ok(contents.match(licenseCopy), `${runtime} is missing the CPAL license`)
    assert.ok(contents.match(supplementalCopy), `${runtime} is missing the separate permissions`)
  }
})

test("release installation uses native hosted runners by default without requiring dedicated runner variables", async () => {
  const workflow = await readFile(path.join(root, ".github/workflows/release.yml"), "utf8")
  assert.doesNotMatch(workflow, /must name a disposable native runner|test -n "\$\{!runner_variable\}"/u)
  assert.match(workflow, /runner: \$\{\{ vars\.LINKSENSE_INSTALLATION_RUNNER_AMD64 \|\| 'ubuntu-24\.04' \}\}/u)
  assert.match(workflow, /runner: \$\{\{ vars\.LINKSENSE_INSTALLATION_RUNNER_ARM64 \|\| 'ubuntu-24\.04-arm' \}\}/u)
  const step = workflow.match(/      - name: Check memory on the disposable runner\n([\s\S]*?)(?=\n      -)/u)?.[1]
  assert.ok(step)
  const script = step.split("        run: |\n")[1]?.replace(/^          /gmu, "")
  assert.ok(script)
  for (const [edition, minimum] of [["core", 8], ["full", 10]]) {
    for (const memory of [minimum * 1024 ** 3 - 1, minimum * 1024 ** 3]) {
      const directory = await mkdtemp(path.join(tmpdir(), "linksense-runner-memory-"))
      try {
        const result = spawnSync("bash", ["-c", `set -euo pipefail\ndocker() { echo "$MEMORY_BYTES"; }\n${script}`], {
          cwd: directory,
          encoding: "utf8",
          env: { ...process.env, EDITION: edition, MEMORY_BYTES: String(memory), RUNNER_ENVIRONMENT: "github-hosted" },
        })
        assert.equal(result.status, memory < minimum * 1024 ** 3 ? 1 : 0, result.stderr)
        if (result.status !== 0) assert.match(result.stderr, new RegExp(`${minimum} GiB`, "u"))
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    }
  }
})

test("hosted installation runners keep SDKs only with verified disk and inode headroom", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-runner-disk-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const candidate = path.join(directory, "candidate.env")
  const previous = path.join(directory, "previous.env")
  for (const [file, digest] of [[candidate, "a"], [previous, "b"]]) {
    await writeFile(file, `IMAGE_BUSYBOX=example.org/busybox@sha256:${"c".repeat(64)}\nIMAGE_LINKSENSE_API=example.org/api@sha256:${digest.repeat(64)}\n`)
  }
  const neededKiB = (2048 + 8 + 2 * 2048) * 1024
  const neededInodes = 10000 + 256 + 2 * 70000
  await writeFile(path.join(directory, "docker"), `#!/bin/sh
    case "$*" in
      'info --format {{.DockerRootDir}}') echo /docker-store ;;
      'info --format {{.Driver}}') echo "$DRIVER" ;;
      *) exit 100 ;;
    esac
  `, { mode: 0o700 })
  const script = `
    sudo() {
      case "$1" in
        test) [[ "$*" == 'test -d /docker-store' || "$*" == 'test -d /containerd-store' ]] ;;
        containerd) echo 'root = "/containerd-store"' ;;
        env) shift 2; "$@" ;;
        rm) echo "SDK cleanup: $*" ;;
        sysctl) echo "sysctl: $*" ;;
        *) return 100 ;;
      esac
    }
    df() {
      case "$*" in
        '-Pk -- /docker-store') printf 'header\\ndev 99999999 1 %s 1%% /docker-store\\n' "$FREE_KIB"; test "$PROBE" != failed ;;
        '-Pi -- /docker-store'|'-Pi -- /containerd-store') printf 'header\\ndev 999999 1 %s 1%% %s\\n' "$FREE_INODES" "$3" ;;
        '-Pk -- /containerd-store') printf 'header\\ndev 99999999 1 %s 1%% /containerd-store\\n' "$CONTAINERD_KIB" ;;
        '-h /') echo 'root disk' ;;
        *) return 100 ;;
      esac
    }
    . "$SCRIPT" full "$REPORT" "$CANDIDATE" "$PREVIOUS"
  `
  const scenarios = [
    { name: "enough space and inodes on both stores", DRIVER: "overlayfs", cleanup: false },
    { name: "Docker root short on blocks", FREE_KIB: neededKiB - 1, cleanup: true },
    { name: "Docker root short on inodes", FREE_INODES: neededInodes - 1, cleanup: true },
    { name: "non-overlay2 driver has a separate low containerd root", DRIVER: "overlayfs", CONTAINERD_KIB: neededKiB - 1, cleanup: true },
    { name: "a failed probe prints misleading data", PROBE: "failed", cleanup: true },
    { name: "self-hosted with low disk", RUNNER_ENVIRONMENT: "self-hosted", FREE_KIB: 0, cleanup: false },
  ]
  for (const { name, cleanup, ...fixture } of scenarios) {
    const result = spawnSync("bash", ["-c", script], {
      cwd: root, encoding: "utf8",
      env: {
        ...process.env, PATH: `${directory}:${process.env.PATH}`, RUNNER_ENVIRONMENT: "github-hosted", PROBE: "ok", DRIVER: "overlay2",
        FREE_KIB: String(neededKiB), FREE_INODES: String(neededInodes), CONTAINERD_KIB: String(neededKiB),
        SCRIPT: path.join(root, "scripts/prepare-installation-host.sh"), REPORT: directory,
        CANDIDATE: candidate, PREVIOUS: previous, ...fixture,
      },
    })
    assert.equal(result.status, 0, `${name}: ${result.stderr}`)
    assert.equal(result.stdout.includes("SDK cleanup: rm -rf /usr/local/lib/android /usr/share/dotnet /opt/ghc /usr/local/.ghcup"), cleanup, `${name}: ${result.stdout}`)
    assert.match(result.stdout, /sysctl: sysctl -w vm.max_map_count=262144/u, name)
    assert.match(await readFile(path.join(directory, "disk.txt"), "utf8"), /\/docker-store/u, name)
    if (fixture.DRIVER === "overlayfs") assert.match(result.stdout, /\/containerd-store/u, name)
  }
})

test("the release workflow reuses verified main checks before promotion", async () => {
  const workflow = await readFile(
    path.join(root, ".github/workflows/release.yml"),
    "utf8",
  )
  const { jobs } = parseYaml(workflow)
  const images = jobs.images
  const execution = jobs["worker-image"]
  assert.deepEqual([...new Set(images.strategy.matrix.include.map(image => image.name))].sort(), ["api", "migrate", "web"])
  const build = images.steps.find(step => step.id === "build")
  assert.equal(
    build.with.tags,
    "ghcr.io/lingx-ai/linksense-${{ matrix.name }}:${{ needs.prepare.outputs.candidate_tag }}-${{ matrix.architecture }}",
  )
  for (const image of ["node", "api", "web", "worker"]) {
    assert.ok(build.with["build-args"].includes(`BASELINE_${image.toUpperCase()}_IMAGE=\${{ needs.prepare.outputs.baseline_${image} }}`))
  }
  const bake = execution.steps.find(step => step.id === "build")
  for (const image of ["node", "worker"]) {
    assert.equal(bake.env[`BASELINE_${image.toUpperCase()}_IMAGE`], `\${{ needs.prepare.outputs.baseline_${image} }}`)
  }
  assert.deepEqual(jobs["image-indexes"].needs, ["prepare", "images", "worker-image"])
  assert.match(workflow, /name: Publish release/u)
  assert.match(workflow, /workflow_dispatch:/u)
  assert.doesNotMatch(workflow, /push:\n\s+tags:/u)
  assert.match(workflow, /LINKSENSE_RELEASE_ACTOR/u)
  assert.match(workflow, /private\|public\)/u)
  assert.match(workflow, /actions: read/u)
  assert.match(workflow, /require_successful_workflow ci\.yml CI/u)
  assert.match(workflow, /require_successful_workflow security\.yml Security/u)
  assert.match(workflow, /\.head_sha == env\.TARGET_SHA/u)
  assert.match(workflow, /\.conclusion == "success"/u)
  assert.match(workflow, /require_successful_workflow ci\.yml CI push/u)
  assert.match(workflow, /require_successful_workflow security\.yml Security push,public,workflow_dispatch,schedule/u)
  assert.match(workflow, /\.event \| IN\(env\.WORKFLOW_EVENTS \| split\(","\)\[\]\)/u)
  assert.match(workflow, /\.name == "codeql" and \.conclusion == "success"/u)
  assert.match(workflow, /-f head_sha="\$SOURCE_SHA"/u)
  assert.match(workflow, /-f status=completed/u)
  assert.doesNotMatch(workflow, /^  verify:/mu)
  assert.doesNotMatch(workflow, /pnpm (?:install|test|typecheck|lint|build)/u)
  assert.doesNotMatch(workflow, /scripts\/security\/run-gitleaks\.sh/u)
  assert.match(workflow, /candidate-\$\{GITHUB_RUN_ID\}-\$\{GITHUB_RUN_ATTEMPT\}/u)
  assert.match(workflow, /packages: write/u)
  assert.match(workflow, /GITHUB_TOKEN/u)
  for (const step of [build, bake]) {
    assert.equal(step.with.sbom, true)
    assert.equal(step.with.provenance, "mode=min")
  }
  assert.match(workflow, /org\.opencontainers\.image\.source/u)
  assert.match(workflow, /Verify anonymous access to every LinkSense image/u)
  assert.match(workflow, /docker logout ghcr\.io/u)
  assert.match(workflow, /runs-on: \$\{\{ matrix\.runner \}\}/u)
  assert.match(workflow, /runner: ubuntu-24\.04-arm/u)
  assert.match(workflow, /platform: linux\/arm64/u)
  assert.match(workflow, /platforms: \$\{\{ matrix\.platform \}\}/u)
  assert.match(workflow, /image-indexes:/u)
  const loginActions = workflow.match(/docker\/login-action@[0-9a-f]{40}\b/gu) ?? []
  assert.equal(loginActions.length, 6)
  assert.equal(new Set(loginActions).size, 1)
  assert.match(workflow, /sh scripts\/prepare-release-inputs\.sh release-inputs/u)
  assert.match(workflow, /cd release-inputs && sha256sum -c SHA256SUMS/u)
  assert.match(workflow, /release-inputs\/identity\.env/u)
  assert.match(workflow, /release-inputs\/tokenizer release-assets/u)
  assert.match(workflow, /fail-fast: false/u)
  assert.doesNotMatch(workflow, /fail-fast: true/u)
  assert.match(build.with["cache-from"], /type=gha,scope=migrate-\{0\}/u)
  assert.equal(build.with["cache-to"], "type=gha,mode=min,scope=${{ matrix.name }}-${{ matrix.architecture }},timeout=2m,ignore-error=true")
  const uploads = Object.values(jobs).flatMap(job =>
    job.steps.filter(step => step.uses?.startsWith("actions/upload-artifact@")),
  )
  for (const { with: artifact } of uploads) {
    assert.equal(artifact.overwrite, true, artifact.name)
    assert.equal(artifact["if-no-files-found"], "error", artifact.name)
  }
  assert.doesNotMatch(workflow, /hardened-images:/u)
  assert.match(workflow, /pnpm --dir deploy\/baselines\/tools install --prod --frozen-lockfile --ignore-workspace/u)
  assert.match(workflow, /installation-smoke:/u)
  assert.doesNotMatch(workflow, /self-hosted|linksense-full-release/u)
  assert.match(workflow, /git show "\$GITHUB_SHA:scripts\/release\/merge-release-index\.sh"/u)
  assert.match(await readFile(path.join(root, "scripts/release/merge-release-index.sh"), "utf8"), /docker buildx imagetools create/u)
  assert.match(workflow, /node scripts\/publish-release\.mjs release-assets/u)
  assert.doesNotMatch(workflow, /gh release (?:create|upload|edit)/u)
  const assetsJob = workflow.split("\n  assets:")[1].split("\n  installation-smoke:")[0]
  assert.doesNotMatch(assetsJob, /curl |resolve-release-image\.sh/u)
  assert.doesNotMatch(workflow, /environment: public-release/u)
  assert.doesNotMatch(workflow, /attestations: write/u)
  assert.doesNotMatch(workflow, /actions\/attest-build-provenance/u)
  assert.doesNotMatch(workflow, /uses: [^\n]+@(v|main|master)\b/u)
})

test("CI scans secrets and keeps public-repository security gates on pull requests", async () => {
  const workflows = await Promise.all(
    ["ci.yml", "release.yml", "security.yml"].map((filename) =>
      readFile(path.join(root, ".github/workflows", filename), "utf8"),
    ),
  )
  const combined = workflows.join("\n")
  const security = parseYaml(workflows[2])
  for (const event of ["public", "workflow_dispatch", "pull_request", "schedule", "push"]) {
    assert.ok(Object.hasOwn(security.on, event))
  }
  assert.deepEqual(security.on.push.branches, ["main"])
  const { codeql, "dependency-review": review, "secret-scan": scan } = security.jobs
  assert.equal(scan.if, undefined)
  assert.ok(scan.steps.some(step => step.run === "scripts/security/run-gitleaks.sh" && !step.if))
  assert.equal(review.if, "github.event_name == 'pull_request' && github.event.repository.visibility == 'public'")
  assert.ok(review.steps.some(step => /^actions\/dependency-review-action@[0-9a-f]{40}$/u.test(step.uses)))
  assert.equal(codeql.if, "github.event.repository.visibility == 'public'")
  assert.ok(codeql.steps.some(step => /^github\/codeql-action\/analyze@[0-9a-f]{40}$/u.test(step.uses)))
  assert.doesNotMatch(combined, /uses: [^\n]+@(v|main|master)\b/u)
})

test("the secret scanner pins and verifies the downloaded Gitleaks binary", async () => {
  const source = await readFile(path.join(root, "scripts/security/run-gitleaks.sh"), "utf8")
  assert.match(source, /^GITLEAKS_VERSION=8\.30\.1$/mu)
  assert.match(source, /expected_sha256=[0-9a-f]{64}/u)
  assert.match(source, /github\.com\/gitleaks\/gitleaks\/releases\/download/u)
  assert.match(source, /--retry-all-errors/u)
  assert.match(source, /\[ "\$actual_sha256" = "\$expected_sha256" \]/u)
  assert.match(source, /gitleaks" git \\\n\s+--redact \\\n\s+--verbose/u)
  assert.match(source, /--log-opts=HEAD/u)
  execFileSync("sh", ["-n", path.join(root, "scripts/security/run-gitleaks.sh")])
})

test("the release manifest generator records immutable images and artifact hashes", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-manifest-"))
  try {
    // The helper path must be treated literally even when it resembles a shell expansion.
    const assetDirectory = path.join(directory, "assets $FIXTURE_SOURCE")
    await cp(releaseDirectory, assetDirectory, { recursive: true })
    await cp(path.join(root, "LICENSE"), path.join(assetDirectory, "LICENSE"))
    for (const file of ["LICENSE-EXCEPTIONS.md", "ATTRIBUTION.md", "TRADEMARK.md", "NOTICE", "THIRD-PARTY-NOTICES.md"]) {
      await cp(path.join(root, file), path.join(assetDirectory, file))
    }
    execFileSync(
      process.execPath,
      [path.join(root, "scripts/installer/bundle-release-installers.mjs"), assetDirectory],
      { env: { ...process.env, RELEASE_VERSION: "v0.1.0" } },
    )
    await chmod(path.join(assetDirectory, "linksense-installer.sh"), 0o755)
    const tokenizerLock = JSON.parse(
      await readFile(path.join(releaseDirectory, "tokenizer.lock.json"), "utf8"),
    )
    for (const filename of tokenizerLock.files) {
      await writeFile(path.join(directory, filename), `fixture:${filename}\n`)
    }
    const output = path.join(directory, "release-manifest.env")
    const digest = "a".repeat(64)
    const imageEnvironment = Object.fromEntries(
      [
        "LINKSENSE_API",
        "LINKSENSE_WEB",
        "LINKSENSE_MIGRATE",
        "LINKSENSE_RUNNER",
        "LINKSENSE_WORKER",
        "POSTGRES",
        "REDIS",
        "MINIO",
        "MINIO_CLIENT",
        "BUSYBOX",
        "GATEWAY",
        "ELASTICSEARCH",
        "DOCLING",
      ].map((key) => [
        `IMAGE_${key}`,
        `ghcr.io/example/${key.toLowerCase().replaceAll("_", "-")}@sha256:${digest}`,
      ]),
    )
    execFileSync(
      process.execPath,
      [
        path.join(root, "scripts/generate-release-manifest.mjs"),
        output,
        directory,
        assetDirectory,
      ],
      {
        env: {
          ...process.env,
          ...imageEnvironment,
          RELEASE_VERSION: "v0.1.0",
          RELEASE_GIT_COMMIT: "b".repeat(40),
          RELEASE_BUILD_TIME: "2026-08-27T00:00:00Z",
          RELEASE_WORKFLOW_ID: "https://github.com/LingX-AI/linksense/actions/runs/1",
        },
      },
    )
    const manifest = await readFile(output, "utf8")
    assert.match(manifest, /^MANIFEST_FORMAT=2$/mu)
    assert.match(manifest, /^CORE_MIN_MEMORY_GIB=8$/mu)
    assert.match(manifest, /^FULL_MIN_MEMORY_GIB=10$/mu)
    assert.match(manifest, /^RESOURCE_FULL_FRESH_MIN_MEMORY_GIB=10$/mu)
    assert.match(manifest, /^RESOURCE_HOST_ADAPTATION_FORMAT=1$/mu)
    assert.doesNotMatch(manifest, /^RESOURCE_(?:AI_HARNESS_FORMAT|CLAUDE_HARNESS|AI_SDK_HARNESS)=/mu)
    assert.match(manifest, /RELEASE_VERSION=v0\.1\.0/u)
    assert.doesNotMatch(manifest, /^(?:CORE|FULL)_MIN_DISK_GIB=/mu)
    assert.doesNotMatch(manifest, /^(?:CORE|FULL)_MIN_FREE_INODES=/mu)
    assert.match(
      manifest,
      /^RELEASE_PLATFORMS=linux-amd64,linux-arm64$/mu,
    )
    assert.match(manifest, new RegExp(`IMAGE_LINKSENSE_API=ghcr\\.io/example/linksense-api@sha256:${digest}`))
    assert.match(manifest, /TOKENIZER_REVISION=5cf2132abc99cad020ac570b19d031efec650f2b/u)
    assert.match(manifest, /TOKENIZER_FILE_5_SHA256=[0-9a-f]{64}/u)
    const license = await readFile(path.join(assetDirectory, "LICENSE"))
    assert.match(
      manifest,
      new RegExp(
        `RESOURCE_LICENSE_SHA256=${createHash("sha256").update(license).digest("hex")}`,
      ),
    )
    for (const [key, file] of [
      ["LICENSE_EXCEPTIONS", "LICENSE-EXCEPTIONS.md"],
      ["ATTRIBUTION", "ATTRIBUTION.md"],
      ["TRADEMARK", "TRADEMARK.md"],
      ["NOTICE", "NOTICE"],
      ["THIRD_PARTY_NOTICES", "THIRD-PARTY-NOTICES.md"],
    ]) {
      const content = await readFile(path.join(assetDirectory, file))
      assert.ok(manifest.includes(`RESOURCE_${key}_SHA256=${createHash("sha256").update(content).digest("hex")}`))
    }
    const commonCompose = await readFile(
      path.join(assetDirectory, "compose.common.yml"),
    )
    assert.match(
      manifest,
      new RegExp(
        `RESOURCE_COMPOSE_COMMON_SHA256=${createHash("sha256").update(commonCompose).digest("hex")}`,
      ),
    )
    const upgrade = await readFile(path.join(assetDirectory, "upgrade.sh"))
    assert.match(
      manifest,
      new RegExp(
        `RESOURCE_UPGRADE_SHA256=${createHash("sha256").update(upgrade).digest("hex")}`,
      ),
    )
    const convert = await readFile(path.join(assetDirectory, "convert.sh"))
    assert.match(
      manifest,
      new RegExp(
        `RESOURCE_CONVERT_SHA256=${createHash("sha256").update(convert).digest("hex")}`,
      ),
    )
    const cli = await readFile(path.join(assetDirectory, "linksense-cli.sh"))
    assert.match(
      manifest,
      new RegExp(
        `RESOURCE_CLI_SHA256=${createHash("sha256").update(cli).digest("hex")}`,
      ),
    )
    const installer = await readFile(path.join(releaseDirectory, "linksense-installer.sh"), "utf8")
    const functions = installerFunctions(installer, ["fail", "sha256_file", "verify_file", "load_strict_env", "require_loaded_keys", "fetch_manifest", "tokenizer_value"])
    const manifestCheck = path.join(directory, "manifest-check")
    await mkdir(manifestCheck)
    for (const [required, available, accepted, existing = false, freshMetadata = false, pending = false] of [["10", 10, true], ["10", 9, false], ["16", 16, true], ["16", 10, false], ["9", 16, false], ["", 16, false], ["010", 16, false], ["10", 9, false, false, true], ["10", 10, true, false, true], ["10", 10, true, true, true], ["10", 9, false, false, true, true], ["10", 10, true, false, true, true]]) {
      await rm(path.join(manifestCheck, "install"), { recursive: true, force: true })
      const metadata = freshMetadata ? manifest : manifest.replace(/^RESOURCE_(?:HOST_ADAPTATION_FORMAT|FULL_FRESH_MIN_MEMORY_GIB|AI_HARNESS_FORMAT|CLAUDE_HARNESS|AI_SDK_HARNESS)=.*\n/gmu, "")
      const fixture = metadata.replace(/^FULL_MIN_MEMORY_GIB=.*$/mu, `FULL_MIN_MEMORY_GIB=${required}`)
      await writeFile(output, fixture)
      await writeFile(`${output}.sha256`, `${createHash("sha256").update(fixture).digest("hex")}  release-manifest.env\n`)
      const result = spawnSync("sh", ["-s"], {
        cwd: assetDirectory, encoding: "utf8",
        env: { ...process.env, FIXTURE_SOURCE: directory, FIXTURE_TARGET: manifestCheck, FIXTURE_MEMORY: String(available * 1024 ** 3), FIXTURE_EXISTING: String(existing), FIXTURE_PENDING: String(pending) },
        input: `
set -eu
. ./linksense-host.sh
${functions}
download() { cp "$FIXTURE_SOURCE/\$(basename "$1")" "$2"; }
docker() { printf '%s\\n' "$FIXTURE_MEMORY"; }
TMP_ROOT=$FIXTURE_TARGET
INSTALL_DIR=$FIXTURE_TARGET/install
if [ "$FIXTURE_EXISTING" = true ]; then mkdir -p "$INSTALL_DIR"; touch "$INSTALL_DIR/install-state.env"; fi
if [ "$FIXTURE_PENDING" = true ]; then mkdir -p "$INSTALL_DIR"; touch "$INSTALL_DIR/install.pending"; fi
EDITION=full
LINKSENSE_PLATFORM=linux-amd64
REQUIRED_DOCKER_API=1.45
REQUIRED_COMPOSE_VERSION=2.24.4
RELEASE_SELECTOR=latest
fetch_manifest https://release.example
`,
      })
      assert.equal(result.status, accepted ? 0 : 1, `Full minimum ${required}, available ${available}: ${result.stderr}`)
      if (!accepted) assert.match(result.stderr, /host requirements|Docker Engine memory/u)
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("release image resolution requires one amd64 and one arm64 manifest", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-image-index-"))
  try {
    const bin = path.join(directory, "bin")
    const fixture = path.join(directory, "index.json")
    await mkdir(bin)
    await writeExecutable(
      path.join(bin, "docker"),
      "#!/bin/sh\ncat \"$LINKSENSE_TEST_INDEX\"\n",
    )
    const index = `${JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.index.v1+json",
      manifests: [
        {
          digest: `sha256:${"a".repeat(64)}`,
          platform: { os: "linux", architecture: "amd64" },
        },
        {
          digest: `sha256:${"b".repeat(64)}`,
          platform: { os: "linux", architecture: "arm64", variant: "v8" },
        },
      ],
    })}\n`
    await writeFile(fixture, index)
    const environment = {
      ...process.env,
      LINKSENSE_TEST_INDEX: fixture,
      PATH: `${bin}:/usr/bin:/bin:/opt/homebrew/bin`,
    }
    const output = execFileSync(
      "sh",
      [
        path.join(root, "scripts/resolve-release-image.sh"),
        "ghcr.io/lingx-ai/linksense-api:v0.1.0",
        "linux/amd64",
        "linux/arm64",
      ],
      { encoding: "utf8", env: environment },
    )
    assert.equal(
      output.trim(),
      `ghcr.io/lingx-ai/linksense-api@sha256:${createHash("sha256").update(index).digest("hex")}`,
    )

    await writeFile(
      fixture,
      `${JSON.stringify({
        schemaVersion: 2,
        manifests: [
          {
            digest: `sha256:${"a".repeat(64)}`,
            platform: { os: "linux", architecture: "amd64" },
          },
        ],
      })}\n`,
    )
    const missing = spawnSync(
      "sh",
      [
        path.join(root, "scripts/resolve-release-image.sh"),
        "ghcr.io/lingx-ai/linksense-api:v0.1.0",
        "linux/amd64",
        "linux/arm64",
      ],
      { encoding: "utf8", env: environment },
    )
    assert.notEqual(missing.status, 0)
    assert.match(missing.stderr, /must contain exactly one linux\/arm64 image/u)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("the public snapshot keeps AGENTS.md and excludes private planning material", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-snapshot-"))
  try {
    const source = path.join(directory, "private-source")
    const target = path.join(directory, "public-source")
    await mkdir(path.join(source, "requirements"), { recursive: true })
    await mkdir(path.join(source, "training"), { recursive: true })
    await mkdir(path.join(source, "output"), { recursive: true })
    await mkdir(path.join(source, "src"), { recursive: true })
    await writeFile(path.join(source, "AGENTS.md"), "public agent guidance\n")
    await writeFile(path.join(source, "LICENSE"), "CPAL-1.0\n")
    for (const file of ["LICENSE-EXCEPTIONS.md", "ATTRIBUTION.md", "TRADEMARK.md", "NOTICE", "THIRD-PARTY-NOTICES.md"]) {
      await writeFile(path.join(source, file), `${file}\n`)
    }
    await writeFile(path.join(source, "README.md"), "# LinkSense\n")
    await writeFile(path.join(source, "src/index.ts"), "export {}\n")
    await writeFile(path.join(source, "requirements/private.md"), "private\n")
    await writeFile(path.join(source, "training/private.md"), "private\n")
    await writeFile(path.join(source, "output/private.txt"), "private\n")
    await writeFile(path.join(source, "design-qa.md"), "private\n")
    execFileSync("git", ["init", "--quiet"], { cwd: source })
    execFileSync("git", ["add", "."], { cwd: source })

    execFileSync(
      "sh",
      [path.join(root, "scripts/release/create-public-snapshot.sh"), target],
      { cwd: source },
    )

    await access(path.join(target, "AGENTS.md"))
    await access(path.join(target, "LICENSE"))
    for (const file of ["LICENSE-EXCEPTIONS.md", "ATTRIBUTION.md", "TRADEMARK.md", "NOTICE", "THIRD-PARTY-NOTICES.md"]) {
      await access(path.join(target, file))
    }
    await access(path.join(target, "README.md"))
    await access(path.join(target, "src/index.ts"))
    for (const forbidden of [
      "requirements",
      "training",
      "output",
      "design-qa.md",
      ".git",
    ]) {
      await assert.rejects(access(path.join(target, forbidden)))
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("the public snapshot applies exclusions before the tar file list", async () => {
  const source = await readFile(
    path.join(root, "scripts/release/create-public-snapshot.sh"),
    "utf8",
  )
  const fileListPosition = source.indexOf("-T -")
  assert.ok(fileListPosition > 0)
  for (const exclusion of [
    "--exclude='requirements'",
    "--exclude='training'",
    "--exclude='design-qa.md'",
  ]) {
    const exclusionPosition = source.indexOf(exclusion)
    assert.ok(exclusionPosition >= 0)
    assert.ok(exclusionPosition < fileListPosition)
  }
})

test("workflows that install dependencies use the resolvable pinned pnpm setup action", async () => {
  const expectedReference =
    "pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115"
  for (const workflow of ["ci.yml", "contributors.yml", "security.yml", "release.yml", "maintain-baselines.yml", "verify-application-images.yml"]) {
    const source = await readFile(
      path.join(root, ".github/workflows", workflow),
      "utf8",
    )
    assert.match(source, new RegExp(expectedReference))
    assert.doesNotMatch(
      source,
      /pnpm\/action-setup@a7487c7e89a18df4991f222e4898a00d66ddda/u,
    )
  }
})

test("hosted workflows install the Redis runtime required by API tests", async () => {
  const source = await readFile(
    path.join(root, ".github/workflows/ci.yml"),
    "utf8",
  )
  const installPosition = source.indexOf(
    "sudo apt-get install --yes --no-install-recommends redis-server",
  )
  const testPosition = source.indexOf("pnpm --parallel --filter @linksense/shared")
  assert.ok(installPosition >= 0)
  assert.ok(testPosition > installPosition)
})

test("dependency-only PRs select full Vitest runs and ordinary changes keep the base SHA", async t => {
  const { jobs } = parseYaml(await readFile(path.join(root, ".github/workflows/ci.yml"), "utf8"))
  const getStep = job => job.steps.find(step => step.name === "Select PR test scope")
  const scope = getStep(jobs.web_pr_unit)
  assert.ok(scope)
  assert.deepEqual(getStep(jobs.backend_unit), scope)
  assert.deepEqual(getStep(jobs.web_pr_shards), scope)
  const cwd = await mkdtemp(path.join(tmpdir(), "linksense-ci-test-scope-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync("git", ["-c", "user.name=CI", "-c", "user.email=ci@example.test", ...args], { cwd, encoding: "utf8" }).trim()
  const commit = () => git("commit", "--no-gpg-sign", "--no-verify", "-qm", "Fixture change")
  git("init", "-q")
  git("commit", "--allow-empty", "--no-gpg-sign", "--no-verify", "-qm", "Fixture base")
  const envFile = path.join(cwd, "selection.env")
  const select = async (base, expected) => {
    await writeFile(envFile, "")
    const env = { ...process.env, VITEST_BASE_SHA: base, GITHUB_ENV: envFile }
    const result = spawnSync("bash", ["-euc", scope.run], { cwd, env, encoding: "utf8" })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(await readFile(envFile, "utf8"), `VITEST_CHANGED_SINCE=${expected}\n`)
  }
  for (const [file, full] of [
    ["apps/web/src/ordinary.ts", false], ["examples/pnpm-workspace.yaml", false], ["patches/README.md", false],
    ["pnpm-lock.yaml", true], ["pnpm-workspace.yaml", true], [".npmrc", true],
    [".pnpmfile.cjs", true], [".pnpmfile.mjs", true], ["patches/fixture.patch", true],
    ["patches/nested/quoted [name]\n.patch", true],
    ["packages/ai-adapter/src/dsh-bridge/package.json", true],
    ["packages/ai-adapter/src/dsh-bridge/pnpm-lockfile.yaml", true],
    ["packages/ai-adapter/src/dsh-bridge/pnpm-workspace.yaml", true],
    ["packages/ai-adapter/src/dsh-bridge/dependency.patch", true],
    ["packages/ai-adapter/src/dsh-bridge/linksense-modes.mjs", false],
  ]) {
    const base = git("rev-parse", "HEAD")
    await mkdir(path.dirname(path.join(cwd, file)), { recursive: true })
    await writeFile(path.join(cwd, file), "Fixture change\n")
    git("add", "--", file)
    commit()
    await select(base, full ? "" : base)
  }
  const beforeDeletion = git("rev-parse", "HEAD")
  git("rm", "-q", "--", "patches/fixture.patch")
  commit()
  await select(beforeDeletion, "")
  const beforeRename = git("rev-parse", "HEAD")
  git("mv", "--", "patches/nested/quoted [name]\n.patch", "relocated.txt")
  commit()
  await select(beforeRename, "")
  const unrelated = git("commit-tree", git("write-tree"), "--no-gpg-sign", "-m", "Unrelated fixture")
  for (const base of ["missing-base", unrelated]) {
    const failed = spawnSync("bash", ["-euc", scope.run], {
      cwd, env: { ...process.env, VITEST_BASE_SHA: base, GITHUB_ENV: envFile },
    })
    assert.equal(failed.status, 1)
  }
})

test("pull requests run affected package tests while main keeps the full suite", async () => {
  const source = await readFile(path.join(root, ".github/workflows/ci.yml"), "utf8")
  const { on, jobs } = parseYaml(source)
  assert.deepEqual(on.push.branches, ["main"])
  assert.ok(Object.hasOwn(on, "pull_request"))
  assert.match(source, /pnpm typecheck & pids\+=\("\$!"\)/u)
  assert.match(source, /pnpm lint & pids\+=\("\$!"\)/u)

  const base = "${{ github.event.pull_request.base.sha }}"
  const backend = jobs.backend_unit
  const select = backend.steps.find(step => step.name === "Select PR test scope")
  const affected = backend.steps.find(step => step.name === "Run affected package tests in parallel")
  const runnerSuite = backend.steps.find(step => step.name === "Run full Runner tests")
  const packageSuites = backend.steps.find(step => step.name === "Run the remaining full package tests in parallel")
  assert.equal(runnerSuite.if, "github.event_name != 'pull_request'")
  assert.equal(runnerSuite.id, "full_runner")
  assert.equal(packageSuites.if, "${{ !cancelled() && steps.full_runner.outcome != 'skipped' }}")
  assert.equal(runnerSuite.run, "pnpm --filter @linksense/runner test")
  assert.ok(backend.steps.indexOf(runnerSuite) < backend.steps.indexOf(packageSuites))
  assert.doesNotMatch(packageSuites.run, /@linksense\/runner/u)
  const changed = '${VITEST_CHANGED_SINCE:+"--changed=$VITEST_CHANGED_SINCE"}'
  assert.equal(select.if, "github.event_name == 'pull_request'")
  assert.equal(select.env.VITEST_BASE_SHA, base)
  assert.equal(affected.if, select.if)
  assert.equal(backend.steps[0].with["fetch-depth"], 0)
  for (const pkg of ["packages/shared", "packages/ai-adapter", "apps/api", "apps/runner"]) {
    const { name, scripts } = JSON.parse(await readFile(path.join(root, pkg, "package.json"), "utf8"))
    assert.ok(affected.run.split("\n").includes(`pnpm --filter ${name} exec ${scripts.test} ${changed} & pids+=("$!")`), pkg)
    assert.ok([runnerSuite, packageSuites].some(step => step.run.includes(`--filter ${name}`)), pkg)
  }
  assert.ok(affected.run.includes("pnpm --filter @linksense/docs test"))
  assert.match(packageSuites.run, /--filter @linksense\/docs test$/u)
  assert.doesNotMatch([runnerSuite, packageSuites].map(step => step.run).join("\n"), /--changed/u)

  const { web_unit: web, web_pr_unit: pr, web_pr_shards: shards } = jobs
  assert.equal(web.if, "github.event_name != 'pull_request'")
  assert.deepEqual(web.strategy.matrix.include.map(({ suite, shard }) => [suite, shard]), [
    ["application", "1/2"], ["application", "2/2"],
    ["components", "1/4"], ["components", "2/4"], ["components", "3/4"], ["components", "4/4"],
  ])
  assert.equal(pr.if, "github.event_name == 'pull_request'")
  assert.equal(pr.strategy, undefined)
  assert.equal(pr.steps[0].with["fetch-depth"], 0)
  const plan = pr.steps.find(step => step.id === "plan")
  assert.ok(plan.run.includes(`vitest list --filesOnly ${changed}`))
  assert.match(plan.run, /node apps\/web\/ci-shards\.mjs/u)
  assert.equal(pr.outputs.shards, "${{ steps.plan.outputs.shards }}")
  assert.equal(shards.needs, "web_pr_unit")
  assert.equal(shards.if, "github.event_name == 'pull_request' && needs.web_pr_unit.outputs.shards != '[]'")
  assert.equal(shards.strategy["fail-fast"], false)
  assert.equal(shards.strategy.matrix.include, "${{ fromJSON(needs.web_pr_unit.outputs.shards) }}")
  assert.equal(shards.steps[0].with["fetch-depth"], 0)
  assert.equal(shards.env.SHARD, "${{ matrix.shard }}")
  assert.equal(shards.env.LINKSENSE_BALANCED_WEB_SHARDS, "1")
  const webPackage = JSON.parse(await readFile(path.join(root, "apps/web/package.json"), "utf8"))
  const commands = webPackage.scripts["test:unit"].split(" && ").map(cmd => "pnpm --filter @linksense/web exec " + cmd)
  const vitest = job => job.steps.filter(step => step.run?.includes("vitest run"))
  assert.deepEqual(vitest(pr).map(step => step.run), commands.map(cmd => `${cmd} ${changed}`))
  assert.deepEqual(vitest(pr).map(step => step.if), commands.map(() => "steps.plan.outputs.shards == '[]'"))
  assert.deepEqual(vitest(shards).map(step => step.run), commands.map(cmd => `${cmd} ${changed} --shard="$SHARD"`))
  assert.deepEqual(vitest(shards).map(step => step.if), vitest(web).map(step => step.if))
  assert.deepEqual(vitest(web).map(step => step.run), commands.map(cmd => cmd + " --shard=${{ matrix.shard }}"))
  assert.deepEqual(vitest(web).map(step => step.if), ["matrix.suite == 'application'", "matrix.suite == 'components'"])
  for (const job of [jobs.deployment, jobs.integration, jobs.build]) {
    assert.equal(job.if, "github.event_name == 'push' && github.ref == 'refs/heads/main'")
  }
})

test("CI builds shared only once via the adapter dependency graph", async () => {
  const { jobs } = parseYaml(await readFile(path.join(root, ".github/workflows/ci.yml"), "utf8"))
  const adapter = JSON.parse(await readFile(path.join(root, "packages/ai-adapter/package.json"), "utf8"))
  assert.ok(adapter.dependencies["@linksense/shared"])
  for (const job of [jobs.static, jobs.backend_unit, jobs.deployment, jobs.integration]) {
    const builds = job.steps.flatMap(step => step.run?.split("\n").filter(line => line.includes(" build")) ?? [])
    assert.deepEqual(builds, ["pnpm --filter '@linksense/ai-adapter...' build"])
  }
})

test("CI smoke tests the frozen native DSH runtime after building the adapter on PRs and main", async () => {
  const { jobs } = parseYaml(await readFile(path.join(root, ".github/workflows/ci.yml"), "utf8"))
  const { steps } = jobs.backend_unit
  const build = steps.findIndex(step => step.run?.includes("pnpm --filter '@linksense/ai-adapter...' build"))
  const smoke = steps.find(step => step.run?.includes("dsh-runtime-smoke.mjs"))
  assert.ok(build >= 0 && steps.indexOf(smoke) > build)
  assert.equal(jobs.backend_unit.if, undefined)
  assert.equal(smoke.if, undefined)
  assert.equal(smoke["continue-on-error"], undefined)
  assert.match(smoke.run, /writeDshBootstrap[\s\S]+install --prod --frozen-lockfile[\s\S]+node packages\/ai-adapter\/tests\/dsh-runtime-smoke\.mjs "\$dsh_runtime"/u)
})

test("verify rejects failures, cancellations and unexpected skips on both PRs and main", async () => {
  const { jobs } = parseYaml(await readFile(path.join(root, ".github/workflows/ci.yml"), "utf8"))
  const { verify } = jobs
  assert.equal(verify.if, "always()")
  assert.deepEqual(verify.needs.toSorted(), Object.keys(jobs).filter(name => name !== "verify").sort())
  for (const [event, plan, skipped] of [
    ["pull_request", "[]", ["web_unit", "web_pr_shards", "deployment", "integration", "build"]],
    ["pull_request", '[{"suite":"application","shard":"1/2"},{"suite":"application","shard":"2/2"}]', ["web_unit", "deployment", "integration", "build"]],
    ["push", "", ["web_pr_unit", "web_pr_shards"]],
  ]) {
    const results = Object.fromEntries(verify.needs.map(job => [job, skipped.includes(job) ? "skipped" : "success"]))
    const check = (overrides, shards = plan) => {
      const values = { ...results, ...overrides }
      const [step] = verify.steps
      const env = { GITHUB_EVENT_NAME: event }
      for (const [key, expression] of Object.entries(step.env)) {
        env[key] = expression.replace(/\$\{\{ needs\.(\w+)\.result \}\}/gu, (_, job) => values[job])
          .replace("${{ needs.web_pr_unit.outputs.shards }}", shards)
      }
      return spawnSync("bash", ["-ec", step.run], { env }).status
    }
    assert.equal(check({}), 0, event)
    for (const job of verify.needs) {
      assert.notEqual(check({ [job]: "failure" }), 0, job)
      assert.notEqual(check({ [job]: "cancelled" }), 0, job)
      assert.notEqual(check({ [job]: skipped.includes(job) ? "success" : "skipped" }), 0, job)
    }
    if (event === "pull_request") assert.notEqual(check({}, ""), 0)
  }
})

test("hosted workflows execute the privileged runner filesystem test as root", async () => {
  const source = await readFile(
    path.join(root, ".github/workflows/ci.yml"),
    "utf8",
  )
  assert.match(
    source,
    /sudo env "PATH=\$PATH" pnpm --filter @linksense\/runner exec vitest run test\/workspace-manager\.test\.ts/u,
  )
})

test("branch workflows cancel obsolete runs before consuming more hosted minutes", async () => {
  for (const workflow of ["ci.yml", "security.yml"]) {
    const source = await readFile(
      path.join(root, ".github/workflows", workflow),
      "utf8",
    )
    assert.match(source, /concurrency:/u)
    assert.match(source, /group: [^\n]+\$\{\{ github\.ref \}\}/u)
    assert.match(source, /cancel-in-progress: true/u)
  }
})

test("dependency auditing is not duplicated across CI and branch security runs", async () => {
  const ciWorkflow = await readFile(
    path.join(root, ".github/workflows/ci.yml"),
    "utf8",
  )
  const securityWorkflow = await readFile(
    path.join(root, ".github/workflows/security.yml"),
    "utf8",
  )
  const auditCommand =
    "pnpm audit --registry=https://registry.npmjs.org --prod --audit-level high"

  assert.doesNotMatch(ciWorkflow, new RegExp(auditCommand.replaceAll(".", "\\."), "u"))
  assert.doesNotMatch(ciWorkflow, /run: sh scripts\/security\/audit-dsh-dependencies\.sh/u)
  const audit = parseYaml(securityWorkflow).jobs["production-audit"]
  assert.equal(audit.if, undefined)
  assert.equal(audit["continue-on-error"], undefined)
  assert.deepEqual(audit.steps.filter(step => step.run?.startsWith("pnpm install")), [
    { run: "pnpm install --frozen-lockfile --lockfile-only --ignore-scripts" },
  ])
  for (const command of [auditCommand, "sh scripts/security/audit-dsh-dependencies.sh"]) {
    const step = audit.steps.find(item => item.run === command)
    assert.ok(step && !step.if && !step["continue-on-error"], command)
  }
})

test("the DSH production audit checks the Worker lockfile and propagates a failing audit", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-dsh-audit-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const bridge = path.join(root, "packages/ai-adapter/src/dsh-bridge")
  await writeFile(path.join(directory, "pnpm"), `#!/bin/sh
set -eu
test "$1" = --dir
audit_dir=$2
shift 2
test "$*" = 'audit --registry=https://registry.npmjs.org --prod --audit-level high'
cmp "$LINKSENSE_TEST_DSH_BRIDGE/package.json" "$audit_dir/package.json"
cmp "$LINKSENSE_TEST_DSH_BRIDGE/pnpm-lockfile.yaml" "$audit_dir/pnpm-lock.yaml"
cmp "$LINKSENSE_TEST_DSH_BRIDGE/pnpm-workspace.yaml" "$audit_dir/pnpm-workspace.yaml"
test ! -d "$audit_dir/node_modules"
printf '%s\\n' "$audit_dir"
exit "$LINKSENSE_TEST_AUDIT_EXIT"
`, { mode: 0o700 })

  for (const expectedExit of [0, 1]) {
    const result = spawnSync("sh", [path.join(root, "scripts/security/audit-dsh-dependencies.sh")], {
      cwd: directory,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${directory}${path.delimiter}${process.env.PATH}`,
        TMPDIR: directory,
        LINKSENSE_TEST_DSH_BRIDGE: bridge,
        LINKSENSE_TEST_AUDIT_EXIT: String(expectedExit),
      },
    })
    assert.equal(result.status, expectedExit, result.stderr)
    const auditDirectory = result.stdout.trim()
    assert.equal(path.dirname(auditDirectory), directory)
    await assert.rejects(access(auditDirectory), { code: "ENOENT" })
  }
})

function composeEnvironment(edition) {
  const digest = "a".repeat(64)
  const image = (name) => `ghcr.io/example/${name}@sha256:${digest}`
  return {
    ...process.env,
    COMPOSE_PROJECT_NAME: "linksense",
    LINKSENSE_EDITION: edition,
    LINKSENSE_VERSION: "v0.1.0",
    LINKSENSE_PLATFORM: "linux-amd64",
    LINKSENSE_DOCKER_SOCKET_SOURCE: "/var/run/docker.sock",
    LINKSENSE_DOCKER_SOCKET_PATH: "/var/run/docker.sock",
    LINKSENSE_PUBLIC_BASE_URL: "http://127.0.0.1:18081",
    LINKSENSE_PUBLIC_SCHEME: "http",
    LINKSENSE_HTTP_PORT: "18081",
    POSTGRES_DB: "linksense",
    POSTGRES_USER: "linksense",
    POSTGRES_PASSWORD: "postgres-secret",
    DATABASE_URL: "postgresql://linksense:postgres-secret@postgres:5432/linksense",
    REDIS_PASSWORD: "redis-secret",
    REDIS_URL: "redis://:redis-secret@redis:6379/0",
    DOCLING_REDIS_URL: "redis://:redis-secret@redis:6379/2",
    LINKSENSE_JWT_SECRET: "1".repeat(64),
    LINKSENSE_INITIALIZATION_TOKEN: "0".repeat(64),
    LINKSENSE_LOGIN_RATE_LIMIT_HMAC_SECRET: "2".repeat(64),
    LINKSENSE_PASSWORD_RESET_RATE_LIMIT_HMAC_SECRET: "3".repeat(64),
    LINKSENSE_CREDENTIAL_MASTER_KEY: "4".repeat(64),
    LINKSENSE_CREDENTIAL_KEY_ID: "v1",
    LINKSENSE_RUNNER_SHARED_SECRET: "5".repeat(64),
    MINIO_ROOT_USER: "linksense-root",
    MINIO_ROOT_PASSWORD: "minio-root-secret",
    MINIO_ACCESS_KEY: "linksense-app",
    MINIO_SECRET_KEY: "minio-app-secret",
    MINIO_BUCKET: "linksense-files",
    MINIO_KNOWLEDGE_BUCKET: "linksense-knowledge",
    MINIO_ENDPOINT: "minio",
    MINIO_PORT: "9000",
    MINIO_USE_SSL: "false",
    MINIO_PUBLIC_URL: "http://127.0.0.1:18081",
    MINIO_REGION: "us-east-1",
    ELASTICSEARCH_ROOT_PASSWORD: "elastic-root-secret",
    ELASTICSEARCH_USERNAME: "linksense",
    ELASTICSEARCH_PASSWORD: "elastic-app-secret",
    DOCLING_SERVE_API_KEY: "docling-secret",
    LINKSENSE_KB_HYBRID_TOKENIZER:
      "/models/tokenizers/Qwen3-Embedding-4B/current",
    LINKSENSE_TOKENIZER_MOUNT_PATH: "/models/tokenizers/Qwen3-Embedding-4B",
    LINKSENSE_API_IMAGE: image("api"),
    LINKSENSE_WEB_IMAGE: image("web"),
    LINKSENSE_MIGRATE_IMAGE: image("migrate"),
    LINKSENSE_RUNNER_IMAGE: image("runner"),
    LINKSENSE_WORKER_IMAGE: image("worker"),
    LINKSENSE_WORKER_IMAGE_REVISION: `sha256:${digest}`,
    POSTGRES_IMAGE: image("postgres"),
    REDIS_IMAGE: image("redis"),
    MINIO_IMAGE: image("minio"),
    MINIO_CLIENT_IMAGE: image("minio-client"),
    BUSYBOX_IMAGE: image("busybox"),
    GATEWAY_IMAGE: image("gateway"),
    ELASTICSEARCH_IMAGE: image("elasticsearch"),
    DOCLING_IMAGE: image("docling"),
    LINKSENSE_POSTGRES_VOLUME: "linksense-postgres",
    LINKSENSE_REDIS_VOLUME: "linksense-redis",
    LINKSENSE_MINIO_VOLUME: "linksense-minio",
    LINKSENSE_USER_DATA_VOLUME: "linksense-user-data",
    LINKSENSE_BACKUP_VOLUME: "linksense-backups",
    LINKSENSE_ELASTICSEARCH_VOLUME: "linksense-elasticsearch",
    LINKSENSE_TOKENIZER_VOLUME: "linksense-tokenizer",
    LINKSENSE_KNOWLEDGE_NETWORK: "linksense-knowledge-internal",
    LINKSENSE_INTERNAL_NETWORK: "linksense-internal",
    LINKSENSE_WORKER_CONTROL_NETWORK: "linksense-worker-control",
    LINKSENSE_WORKER_EGRESS_NETWORK: "linksense-worker-egress",
  }
}

function installerFunctions(installer, names) {
  return names.map(name => {
    const match = installer.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, "mu"))
    assert.ok(match, name)
    return match[0]
  }).join("\n")
}

async function writeExecutable(file, source) {
  const helpers = await readFile(path.join(releaseDirectory, "linksense-host.sh"), "utf8")
  source = source.replace('. "$(dirname "$0")/linksense-host.sh"', () => helpers)
  await writeFile(file, source, { mode: 0o755 })
  await chmod(file, 0o755)
}

async function linkSystemCommand(command, targetDirectory) {
  for (const prefix of ["/usr/bin", "/bin"]) {
    const source = path.join(prefix, command)
    try {
      await access(source)
      await symlink(source, path.join(targetDirectory, command))
      return
    } catch {
      // Try the next standard system path.
    }
  }
  throw new Error(`missing system command: ${command}`)
}

function dockerPreflightStub(scenario) {
  return `#!/bin/sh
printf 'docker %s\\n' "$*" >> "$LINKSENSE_TEST_TRACE"
case "${scenario}:$1:$2:$3" in
  daemon-stopped:info::) exit 1 ;;
  *:info::) exit 0 ;;
  *:info:--format:'{{.OSType}}') printf '%s\\n' linux ;;
  *:info:--format:'{{.Architecture}}') printf '%s\\n' x86_64 ;;
  engine-old:version:--format:'{{.Server.APIVersion}}') printf '%s\\n' 1.44 ;;
  engine-client-old:version:--format:*) printf '%s\\n' 1.43 ;;
  *:version:--format:*) printf '%s\\n' 1.45 ;;
  compose-missing:compose:version:*) exit 1 ;;
  compose-old:compose:version:*) printf '%s\\n' 2.23.0 ;;
  *:compose:version:*) printf '%s\\n' 2.24.4 ;;
  *) exit 1 ;;
esac
`
}

function spawnResult(command, arguments_, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, arguments_, { ...options, stdio: "pipe" })
    let stdout = ""
    let stderr = ""
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk) => {
      stdout += chunk
    })
    child.stderr.on("data", (chunk) => {
      stderr += chunk
    })
    child.once("error", reject)
    child.once("close", (status, signal) => {
      resolve({ status, signal, stdout, stderr })
    })
  })
}

function composeArguments(edition, extra = []) {
  return [
    "compose",
    "-f",
    path.join(releaseDirectory, "compose.common.yml"),
    "-f",
    path.join(releaseDirectory, `compose.${edition}.yml`),
    ...extra,
  ]
}

function renderCompose(edition, environment = {}) {
  return execFileSync("docker", composeArguments(edition, ["config"]), {
    encoding: "utf8",
    env: { ...composeEnvironment(edition), ...environment },
  })
}

function composeServices(edition) {
  return execFileSync(
    "docker",
    composeArguments(edition, ["config", "--services"]),
    { encoding: "utf8", env: composeEnvironment(edition) },
  )
    .trim()
    .split("\n")
}
