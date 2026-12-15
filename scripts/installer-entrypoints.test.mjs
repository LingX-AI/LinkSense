import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"

const root = path.resolve(import.meta.dirname, "..")
const entryDirectory = path.join(root, "deploy/install")
const releaseDirectory = path.join(root, "deploy/release")

async function writeExecutable(file, source) {
  await writeFile(file, source, { mode: 0o755 })
  await chmod(file, 0o755)
}

test("read-only diagnosis cannot start an old installer that ignores unknown flags", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "linksense-entry-flags-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeExecutable(path.join(dir, "curl"), `#!/bin/sh
for target do :; done
cp "$DIR/source" "$target"
`)
  const env = { PATH: dir + ":/usr/bin:/bin", DIR: dir, LINKSENSE_RELEASE_BASE_URL: "https://mirror.example/version" }
  for (const entry of ["install-core", "install-full", "repair-core", "repair-full", "upgrade"]) {
    await writeFile(path.join(dir, "source"), 'echo started > "$DIR/marker"\n')
    const result = spawnSync("sh", [path.join(entryDirectory, entry + ".sh"), "--diagnose"], { encoding: "utf8", env })
    assert.notEqual(result.status, 0, entry)
    await assert.rejects(access(path.join(dir, "marker")), { code: "ENOENT" })
    if (!entry.startsWith("install-")) continue
    await writeFile(path.join(dir, "source"), 'case "$1" in\n  --diagnose) echo readonly ;;\n  *) exit 93 ;;\nesac\n')
    const supported = spawnSync("sh", [path.join(entryDirectory, entry + ".sh"), "--diagnose"], { encoding: "utf8", env })
    assert.equal(supported.status, 0, supported.stderr)
    assert.equal(supported.stdout.trim(), "readonly")
  }
})

test("macOS repair resolves the protected user installation and never guesses latest from duplicate versions", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "linksense-repair-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const install = path.join(dir, ".linksense")
  await mkdir(install)
  const state = path.join(install, "install-state.env")
  await writeExecutable(path.join(dir, "uname"), "#!/bin/sh\necho Darwin\n")
  await writeExecutable(path.join(dir, "curl"), `#!/bin/sh
for arg do
  case "$arg" in https://*) echo "$arg" ;; esac
done
printf 'exit 0\\n' > "$arg"
`)
  const env = { PATH: dir + ":/usr/bin:/bin", HOME: dir }
  for (const edition of ["core", "full"]) {
    const entry = path.join(entryDirectory, `repair-${edition}.sh`)
    await writeFile(state, "STATE_RELEASE_VERSION=v0.3.15\n", { mode: 0o600 })
    const repair = spawnSync("sh", [entry], { encoding: "utf8", env })
    assert.equal(repair.status, 0, repair.stderr)
    assert.ok(repair.stdout.trim().endsWith(`/download/v0.3.15/repair-${edition}.sh`), repair.stdout)
    await writeFile(state, "STATE_RELEASE_VERSION=v0.3.15\nSTATE_RELEASE_VERSION=v0.3.16\n")
    const duplicate = spawnSync("sh", [entry], { encoding: "utf8", env })
    assert.notEqual(duplicate.status, 0)
    assert.equal(duplicate.stdout, "")
  }
})

test("bootstrap forwards supported diagnostics and fails closed when legacy diagnostics cannot be downloaded", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-bootstrap-diagnostics-"))
  try {
    const bin = path.join(directory, "bin")
    await mkdir(bin)
    await writeFile(path.join(bin, "curl"), `#!/bin/sh
target=
url=
while [ "$#" -gt 0 ]; do
  case "$1" in -o) target=$2; shift 2 ;; *) url=$1; shift ;; esac
done
case "$url" in
  */linksense-host.sh)
    printf '%s\\n' 'touch "$MOCK_EXECUTED"' > "$target"
    printf '%s\\n' 'https://user:private-proxy-value@proxy.example' >&2
    exit 22 ;;
esac
cp "$MOCK_DOWNLOADED_INSTALLER" "$target"
`, { mode: 0o755 })
    const downloaded = path.join(directory, "downloaded.sh")
    const failureMessages = new Map()
    for (const [source, expected] of [
      ['#!/bin/sh\nprintf "%s\\n" "$*" > "$MOCK_EXECUTED"\n# --check-network)\n', 0],
      ['#!/bin/sh\ntouch "$MOCK_EXECUTED"\n', 1],
    ]) {
      await writeFile(downloaded, source)
      for (const entry of ["install-core.sh", "install-full.sh", "repair-core.sh", "repair-full.sh", "upgrade.sh"]) {
        for (const locale of expected === 0 ? ["en-US"] : ["zh-CN", "en-US", "es-ES", "pt-BR", "fr-FR", "ja-JP", "unknown"]) {
          const marker = path.join(directory, `${entry}.executed`)
          const result = spawnSync("sh", [path.join(entryDirectory, entry), "--check-network"], {
            encoding: "utf8",
            env: {
              ...process.env,
              PATH: `${bin}:${process.env.PATH}`,
              LINKSENSE_RELEASE_BASE_URL: "https://downloads.example/v0.3.8",
              LINKSENSE_CLI_LANGUAGE: locale,
              MOCK_DOWNLOADED_INSTALLER: downloaded,
              MOCK_EXECUTED: marker,
            },
          })
          assert.equal(result.status, expected, result.stderr)
          if (expected === 0) {
            assert.equal(await readFile(marker, "utf8"), "--check-network\n")
            await rm(marker)
          } else {
            await assert.rejects(access(marker))
            assert.match(result.stderr, /--check-network/u)
            assert.doesNotMatch(result.stderr, /private-proxy-value/u)
            failureMessages.set(locale, result.stderr)
          }
        }
      }
    }
    assert.equal(new Set(failureMessages.values()).size, 6)
    assert.equal(failureMessages.get("unknown"), failureMessages.get("zh-CN"))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})


test("the five release entry scripts download only their matching release entry", async () => {
  const entries = [
    "install-core.sh",
    "install-full.sh",
    "repair-core.sh",
    "repair-full.sh",
    "upgrade.sh",
  ]

  for (const filename of entries) {
    const source = await readFile(path.join(entryDirectory, filename), "utf8")
    assert.match(source, new RegExp(`\\$base/${filename.replace(".", "\\.")}`))
    assert.doesNotMatch(source, /linksense-installer\.sh/u)
    assert.doesNotMatch(source, /LINKSENSE_INSTALL_(?:ACTION|EDITION)/u)
    assert.doesNotMatch(source, /--edition|select.*edition/iu)
    if (filename.startsWith("install-")) assert.match(source, /--speed-limit 1024 --speed-time 30/u)
    execFileSync("sh", ["-n", path.join(entryDirectory, filename)])
  }
  execFileSync("sh", [
    "-n",
    path.join(releaseDirectory, "linksense-installer.sh"),
  ])
  execFileSync("sh", ["-n", path.join(releaseDirectory, "linksense-cli.sh")])
})


test("release entry scripts are self-contained and pinned to one mode and version", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-installers-"))
  try {
    execFileSync(
      process.execPath,
      [path.join(root, "scripts/bundle-release-installers.mjs"), directory],
      { env: { ...process.env, RELEASE_VERSION: "v0.1.0" } },
    )
    for (const [filename, [action, edition, selector]] of Object.entries({
      "install-core.sh": ["install", "core"],
      "install-full.sh": ["install", "full"],
      "repair-core.sh": ["repair", "core"],
      "repair-full.sh": ["repair", "full"],
      "upgrade.sh": ["upgrade", "", "latest"],
      "convert.sh": ["convert", "${LINKSENSE_CONVERT_TO:-}", "v0.1.0"],
    })) {
      const output = path.join(directory, filename)
      const source = await readFile(output, "utf8")
      assert.match(source, new RegExp(`^ACTION=${action}$`, "mu"))
      if (filename === "convert.sh") {
        assert.match(source, /^EDITION=\$\{LINKSENSE_CONVERT_TO:-\}$/mu)
      } else {
        assert.match(source, new RegExp(`^EDITION=${edition}$`, "mu"))
      }
      assert.match(source, /^# RESOURCE_AI_HARNESS_FORMAT=1$/mu)
      assert.match(source, /^# RESOURCE_CLAUDE_HARNESS=1$/mu)
      const expectedSelector = selector ?? "v0.1.0"
      assert.match(
        source,
        new RegExp(
          `^RELEASE_SELECTOR=\\$\\{LINKSENSE_VERSION:-${expectedSelector.replaceAll(".", "\\.")}\\}$`,
          "mu",
        ),
      )
      assert.doesNotMatch(source, /LINKSENSE_INSTALL_(?:ACTION|EDITION)/u)
      execFileSync("sh", ["-n", output])
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

for (const edition of ["core", "full"]) {
  test(`${edition} bootstrap refuses an older installer for an explicitly selected alternative harness`, async t => {
    const directory = await mkdtemp(path.join(tmpdir(), "linksense-install-harness-"))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const bin = path.join(directory, "bin")
    const downloaded = path.join(directory, "downloaded.sh")
    const executed = path.join(directory, "executed")
    await mkdir(bin)
    await writeExecutable(path.join(bin, "curl"), `#!/bin/sh
while [ "$1" != -o ]; do shift; done
cp "$MOCK_INSTALLER" "$2"
`)
    const entry = path.join(entryDirectory, `install-${edition}.sh`)
    for (const [hasSelection, requested, expected, diagnostic] of [
      [false, "", "codex"], [false, "codex", "codex"],
      [false, "pi", null], [false, "dsh", null],
      [true, "pi", "pi"], [true, "dsh", "dsh"],
      [false, "claude", null], [true, "claude", null], ["all", "claude", "claude"],
      [false, "dsh", "--check-network", "--check-network"],
      [false, "pi", "--diagnose", "--diagnose"],
    ]) {
      const marker = hasSelection === "all" ? "# RESOURCE_CLAUDE_HARNESS=1\n" : ""
      const fixture = hasSelection
        ? marker + '# RESOURCE_AI_HARNESS_FORMAT=1\nprintf "%s\\n" "$LINKSENSE_AI_HARNESS" > "$MOCK_EXECUTED"\n'
        : 'case "${1:-}" in\n  --check-network) printf "%s\\n" "$1" ;;\n  --diagnose) printf "%s\\n" "$1" ;;\n  *) printf "%s\\n" codex ;;\nesac > "$MOCK_EXECUTED"\n'
      await writeFile(downloaded, `#!/bin/sh\n${fixture}`)
      const result = spawnSync("/bin/sh", [entry, ...(diagnostic ? [diagnostic] : [])], {
        encoding: "utf8", timeout: 5000,
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          LINKSENSE_RELEASE_BASE_URL: "https://downloads.example/v0.1.0",
          LINKSENSE_CLI_LANGUAGE: "en-US",
          LINKSENSE_AI_HARNESS: requested,
          MOCK_INSTALLER: downloaded,
          MOCK_EXECUTED: executed,
        },
      })
      if (expected === null) {
        assert.equal(result.status, 64, result.stderr)
        assert.match(result.stderr, /LINKSENSE_AI_HARNESS/u)
        await assert.rejects(access(executed), { code: "ENOENT" })
      } else {
        assert.equal(result.status, 0, result.stderr)
        assert.equal((await readFile(executed, "utf8")).trim(), expected)
        await rm(executed)
      }
    }
  })
}


test("bootstrap and bundled network diagnostics work before installation without creating state or starting containers", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-network-bundle-"))
  try {
    execFileSync(
      process.execPath,
      [path.join(root, "scripts/bundle-release-installers.mjs"), directory],
      { env: { ...process.env, RELEASE_VERSION: "v0.1.0" } },
    )
    const bin = path.join(directory, "bin")
    await mkdir(bin)
    const manifest = `IMAGE_BUSYBOX=docker.io/library/busybox@sha256:${"a".repeat(64)}\nIMAGE_LINKSENSE_API=ghcr.io/lingx-ai/linksense-api@sha256:${"b".repeat(64)}\nIMAGE_GATEWAY=ghcr.io/lingx-ai/linksense-gateway@sha256:${"c".repeat(64)}\n`
    await writeFile(path.join(directory, "manifest"), manifest)
    const legacyInstaller = path.join(directory, "legacy-installer.sh")
    const installerExecuted = path.join(directory, "installer-executed")
    await writeFile(legacyInstaller, '#!/bin/sh\ntouch "$MOCK_INSTALLER_EXECUTED"\n')
    await writeFile(path.join(directory, "checksum"), `${createHash("sha256").update(manifest).digest("hex")}  release-manifest.env\n`)
    await writeExecutable(path.join(bin, "uname"), `#!/bin/sh
case "$1" in -s) echo "$MOCK_OS" ;; -m) echo arm64 ;; *) exit 1 ;; esac
`)
    await writeExecutable(path.join(bin, "id"), '#!/bin/sh\necho 501\n')
    await writeExecutable(path.join(bin, "script"), `#!/bin/sh
while [ "$1" != -c ]; do shift; done
exec /bin/sh -c "$2"
`)
    await writeExecutable(path.join(bin, "curl"), `#!/bin/sh
printf 'curl %s\\n' "$*" >> "$MOCK_TRACE"
target=
while [ "$#" -gt 0 ]; do
  case "$1" in -o) target=$2; shift 2 ;; *) url=$1; shift ;; esac
done
case "$url" in
  https://linksense-registry.cn-shenzhen.cr.aliyuncs.com/v2/*) printf '200 0.100' ;;
  */linksense-host.sh) cp "$MOCK_HOST_HELPERS" "$target" ;;
  */install-core.sh|*/install-full.sh|*/repair-core.sh|*/repair-full.sh|*/upgrade.sh) cp "$MOCK_LEGACY_INSTALLER" "$target" ;;
  *)
    echo 'https://user:private-proxy-value@proxy.example' >&2
    [ "$MOCK_CURL_STATUS" = 0 ] || exit "$MOCK_CURL_STATUS"
    case "$url" in *.sha256) cp "$MOCK_CHECKSUM" "$target" ;; *) cp "$MOCK_MANIFEST" "$target" ;; esac ;;
esac
`)
    await writeExecutable(path.join(bin, "docker"), `#!/bin/sh
printf 'docker %s\\n' "$*" >> "$MOCK_TRACE"
case "$1:$2" in
  pull:ghcr.io/*) exit "$MOCK_GHCR_STATUS" ;;
  image:inspect) grep -Fqx "docker pull $3" "$MOCK_TRACE" ;;
  info:*|pull:*) exit "$MOCK_DOCKER_STATUS" ;;
  *) exit 99 ;;
esac
`)
    for (const scenario of [
      { os: "Darwin", curl: 0, docker: 0 },
      { os: "Linux", curl: 0, docker: 0 },
      { os: "Darwin", curl: 0, docker: 0, entry: "upgrade.sh" },
      { os: "Darwin", curl: 0, docker: 0, entry: "convert.sh", convertTo: "core" },
      { os: "Darwin", curl: 28, docker: 0 },
      { os: "Darwin", curl: 0, docker: 1 },
      { os: "Darwin", curl: 0, docker: 0, ghcr: 1 },
      { os: "Darwin", curl: 0, docker: 0, ghcr: 1, mirror: true },
      { os: "Darwin", curl: 0, docker: 0, pull: true, networkLight: "1" },
      { os: "Darwin", curl: 0, docker: 0, ghcr: 1, mirror: true, pull: true },
      { os: "Linux", curl: 0, docker: 0, legacyManifest: true },
      { os: "Darwin", curl: 0, docker: 0, invalid: "checksum" },
      { os: "Darwin", curl: 0, docker: 0, invalid: "image" },
      { os: "Darwin", curl: 0, docker: 0, invalid: "duplicate" },
      { os: "Linux", curl: 0, docker: 0, invalid: "gateway" },
      { os: "Linux", curl: 0, docker: 0, invalid: "duplicate-gateway" },
      ...["install-core.sh", "install-full.sh", "repair-core.sh", "repair-full.sh", "upgrade.sh"]
        .map(bootstrap => ({ os: "Linux", curl: 0, docker: 0, bootstrap })),
      { os: "Linux", curl: 0, docker: 0, bootstrap: "install-core.sh", invalid: "checksum" },
      { os: "Linux", curl: 0, docker: 0, bootstrap: "install-core.sh", ghcr: 1 },
      { os: "Linux", curl: 0, docker: 0, bootstrap: "install-core.sh", invalid: "arguments" },
    ]) {
      const manifestSource = {
        image: manifest.replace(/IMAGE_LINKSENSE_API=.*/u, "IMAGE_LINKSENSE_API=--all-tags"),
        duplicate: `${manifest}IMAGE_LINKSENSE_API=ghcr.io/untrusted/api@sha256:${"c".repeat(64)}\n`,
        gateway: manifest.replace(/^IMAGE_GATEWAY=.*/mu, "IMAGE_GATEWAY=ghcr.io/lingx-ai/linksense-gateway:latest"),
        "duplicate-gateway": `${manifest}IMAGE_GATEWAY=ghcr.io/lingx-ai/linksense-gateway@sha256:${"c".repeat(64)}\n`,
      }[scenario.invalid] ?? (scenario.legacyManifest ? manifest.replace(/^IMAGE_GATEWAY=.*\n/mu, "") : manifest)
      await writeFile(path.join(directory, "manifest"), manifestSource)
      const checksum = scenario.invalid === "checksum" ? "0".repeat(64) : createHash("sha256").update(manifestSource).digest("hex")
      await writeFile(path.join(directory, "checksum"), `${checksum}  release-manifest.env\n`)
      const trace = path.join(directory, "trace")
      const installDirectory = path.join(directory, "installation")
      const entry = scenario.bootstrap ? path.join(entryDirectory, scenario.bootstrap) : path.join(directory, scenario.entry ?? "install-core.sh")
      const args = scenario.invalid === "arguments"
        ? ["--check-network", "--unexpected"]
        : scenario.pull ? ["--check-network", "--pull"] : ["--check-network"]
      const result = spawnSync("/bin/sh", [entry, ...args], {
        encoding: "utf8",
        timeout: 10000,
        env: {
          ...process.env,
          HOME: directory,
          DOCKER_CONFIG: directory,
          PATH: `${bin}:/usr/bin:/bin`,
          LINKSENSE_INSTALL_DIR: installDirectory,
          LINKSENSE_CONVERT_TO: scenario.convertTo ?? "",
          LINKSENSE_RELEASE_BASE_URL: "https://downloads.example/v0.1.0",
          LINKSENSE_CLI_LANGUAGE: "en-US",
          LINKSENSE_IMAGE_MIRROR: scenario.mirror ? "" : "off",
          LINKSENSE_NETWORK_LIGHT: scenario.networkLight ?? "",
          MOCK_OS: scenario.os,
          MOCK_CURL_STATUS: String(scenario.curl),
          MOCK_DOCKER_STATUS: String(scenario.docker),
          MOCK_GHCR_STATUS: String(scenario.ghcr ?? 0),
          MOCK_MANIFEST: path.join(directory, "manifest"),
          MOCK_CHECKSUM: path.join(directory, "checksum"),
          MOCK_TRACE: trace,
          MOCK_LEGACY_INSTALLER: legacyInstaller,
          MOCK_INSTALLER_EXECUTED: installerExecuted,
          MOCK_HOST_HELPERS: path.join(releaseDirectory, "linksense-host.sh"),
        },
      })
      assert.equal(result.status, scenario.curl || scenario.docker || (scenario.ghcr && !scenario.mirror) || scenario.invalid ? 1 : 0, `${JSON.stringify(scenario)}\n${result.stdout}${result.stderr}`)
      await assert.rejects(access(installDirectory))
      await assert.rejects(access(installerExecuted))
      const calls = await readFile(trace, "utf8")
      if (scenario.invalid === "arguments") {
        assert.match(result.stderr, /installer_arguments/u)
        assert.doesNotMatch(calls, /release-manifest\.env|docker /u)
        await rm(trace)
        continue
      }
      assert.match(result.stdout, /(?:PASS|FAIL) terminal-release/u)
      assert.match(result.stdout, /(?:PASS|FAIL) docker-engine/u)
      assert.doesNotMatch(result.stdout + result.stderr, /private-proxy-value/u)
      assert.match(calls, /https:\/\/downloads.example\/v0\.1\.0\/release-manifest.env/u)
      assert.doesNotMatch(calls, /docker (?:run|create|start|stop|compose|volume)/u)
      if (scenario.bootstrap) assert.match(calls, /https:\/\/linksense\.org\/raw\/LingX-AI\/linksense\/[0-9a-f]{40}\/deploy\/release\/linksense-host\.sh/u)
      else assert.doesNotMatch(calls, /raw\.githubusercontent\.com/u)
      if (scenario.docker === 0 && scenario.curl === 0 && !scenario.invalid) {
        const acrPattern = RegExp.escape("linksense-registry.cn-shenzhen.cr.aliyuncs.com/rainbow/linksense")
        const apiDigest = "b".repeat(64)
        const gatewayDigest = "c".repeat(64)
        if (scenario.mirror) {
          assert.match(calls, new RegExp(`docker pull ${acrPattern}@sha256:${"a".repeat(64)}`, "u"))
          if (scenario.bootstrap || scenario.legacyManifest || scenario.pull) {
            assert.match(calls, new RegExp(`docker pull ${acrPattern}@sha256:${apiDigest}`, "u"))
            assert.doesNotMatch(calls, new RegExp(`@sha256:${gatewayDigest}`, "u"))
          } else {
            assert.match(calls, new RegExp(`docker pull ${acrPattern}@sha256:${gatewayDigest}`, "u"))
            assert.doesNotMatch(calls, new RegExp(`@sha256:${apiDigest}`, "u"))
          }
          assert.doesNotMatch(calls, /docker pull ghcr\.io\/lingx-ai/u)
        } else {
          assert.match(calls, /docker pull docker\.io\/library\/busybox@sha256:/u)
          if (scenario.bootstrap || scenario.legacyManifest || scenario.pull) {
            assert.match(calls, /docker pull ghcr\.io\/lingx-ai\/linksense-api@sha256:/u)
            assert.doesNotMatch(calls, /docker pull \S*\/linksense-gateway@sha256:/u)
          } else {
            assert.match(calls, /docker pull ghcr\.io\/lingx-ai\/linksense-gateway@sha256:/u)
            assert.doesNotMatch(calls, /docker pull ghcr\.io\/lingx-ai\/linksense-api@sha256:/u)
          }
        }
      } else if (scenario.docker === 0) {
        assert.match(result.stdout, /FAIL release-images/u)
        assert.deepEqual(calls.match(/^docker pull .*/gmu), ["docker pull hello-world:latest"])
      }
      else assert.doesNotMatch(calls, /docker pull/u)
      assert.doesNotMatch(calls, /docker pull --all-tags|docker pull ghcr.io\/untrusted/u)
      await rm(trace)
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
