import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { after, before, describe, test } from "node:test"

const root = path.resolve(import.meta.dirname, "../..")
const cliPath = path.join(root, "deploy/release/linksense-cli.sh")
const unsafeDockerCommand =
  /(?:^|\s)(?:down|-v|--volumes|volume\s+rm)(?=\s|$)/u
let commandDirectory

test("destructive command checks match arguments, not installation path substrings", () => {
  for (const command of [
    "compose down",
    "compose down -v",
    "compose rm --volumes",
    "volume rm data",
    "compose rm -v",
  ]) {
    assert.match(command, unsafeDockerCommand)
  }
  assert.doesNotMatch(
    "compose --project-directory /tmp/linksense-cli-v-example/downloads up -d",
    unsafeDockerCommand,
  )
})

// Immutable command stubs are shared; every scenario still has independent
// installation state and log paths supplied through its child environment.
before(async () => {
  commandDirectory = await mkdtemp(
    path.join(tmpdir(), "linksense-cli-commands-"),
  )
  await createCommandStubs(commandDirectory)
})

after(async () => {
  if (commandDirectory)
    await rm(commandDirectory, { recursive: true, force: true })
})

function cliTest(name, run) {
  return test(name, { concurrency: true }, run)
}

describe("release management CLI", { concurrency: 4 }, () => {
  cliTest("local service management remains usable when a registry credential helper is missing", async () => {
    const fixture = await createFixture({ hostOs: "Darwin", mockUid: "501" })
    try {
      const bin = path.join(fixture.directory, "bin")
      await mkdir(bin)
      await writeExecutable(path.join(bin, "plutil"), '#!/bin/sh\necho fixture-missing\n')
      await writeFile(path.join(fixture.directory, "config.json"), '{"credsStore":"fixture-missing"}\n')
      for (const command of ["status", "stop"]) {
        const result = await runCli(fixture, [command], {
          environment: {
            DOCKER_CONFIG: fixture.directory,
            PATH: `${bin}:${fixture.bin}:/usr/bin:/bin`,
          },
        })
        assert.equal(result.status, 0, result.stderr)
      }
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("doctor --network diagnoses downloads and Docker pulls independently without restarting services", async () => {
    const fixture = await createFixture()
    try {
      const before = await readFile(path.join(fixture.installDir, ".env"))
      const result = await runCli(fixture, ["doctor", "--network"], {
        environment: { MOCK_NETWORK_OK: "true", LINKSENSE_NETWORK_LIGHT: "1" },
      })
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /PASS.*terminal-release/u)
      assert.match(result.stdout, /PASS.*docker-pull/u)
      assert.deepEqual(await readFile(path.join(fixture.installDir, ".env")), before)
      const calls = await readFile(fixture.dockerLog, "utf8")
      assert.match(calls, /pull docker.io\/library\/busybox@sha256:/u)
      assert.match(calls, /pull ghcr.io\/lingx-ai\/linksense-api@sha256:/u)
      assert.doesNotMatch(calls, /pull \S*\/linksense-gateway@sha256:/u)
      assert.doesNotMatch(calls, /compose|volume.*(?:create|rm)|restart/u)
      const partial = await runCli(fixture, ["doctor", "--network"])
      assert.equal(partial.status, 1)
      assert.match(partial.stdout, /FAIL.*terminal-release/u)
      assert.match(partial.stdout, /PASS.*docker-pull/u)
      assert.notEqual((await runCli(fixture, ["doctor", "--invalid"])).status, 0)
      const runtimeFile = path.join(fixture.installDir, ".env")
      await appendFile(runtimeFile, `BUSYBOX_IMAGE=docker.io/library/busybox@sha256:${"d".repeat(64)}\nLINKSENSE_API_IMAGE=registry.example/application/api@sha256:${"c".repeat(64)}\n`)
      const configured = await readFile(runtimeFile)
      const installed = await runCli(fixture, ["doctor", "--network"], { environment: { MOCK_NETWORK_OK: "true" } })
      assert.equal(installed.status, 0, installed.stderr)
      assert.match(await readFile(fixture.dockerLog, "utf8"), /pull registry.example\/application\/api@sha256:/u)
      assert.deepEqual(await readFile(runtimeFile), configured)
    } finally {
      await fixture.cleanup()
    }
  })
  cliTest("doctor --network can replace a dead mirror using the verified installed release manifest", async () => {
    const fixture = await createFixture()
    try {
      const digest = `sha256:${"b".repeat(64)}`
      const busybox = `docker.io/library/busybox@sha256:${"a".repeat(64)}`
      const manifest = `IMAGE_BUSYBOX=${busybox}\nIMAGE_LINKSENSE_API=ghcr.io/lingx-ai/linksense-api@${digest}\n`
      const manifestPath = path.join(fixture.installDir, "release-manifest.env")
      const runtimeFile = path.join(fixture.installDir, ".env")
      await writeFile(manifestPath, manifest)
      await appendFile(path.join(fixture.installDir, "install-state.env"), `STATE_MANIFEST_SHA256=${createHash("sha256").update(manifest).digest("hex")}\n`)
      await appendFile(runtimeFile, `BUSYBOX_IMAGE=${busybox}\nLINKSENSE_API_IMAGE=stale.example/lingx-ai/linksense-api@${digest}\n`)
      const before = await readFile(runtimeFile)
      const environment = { MOCK_GHCR_BLOCKED: "true", LINKSENSE_IMAGE_MIRROR: "" }
      const result = await runCli(fixture, ["doctor", "--network"], { environment })
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stdout, /FAIL.*terminal-release/u)
      assert.match(result.stdout, /PASS.*docker-pull:linksense-registry\.cn-shenzhen\.cr\.aliyuncs\.com\/rainbow\/linksense@sha256:/u)
      assert.deepEqual(await readFile(runtimeFile), before)

      await writeFile(manifestPath, manifest.replace("ghcr.io", "tampered.example"))
      await writeFile(fixture.dockerLog, "")
      const tampered = await runCli(fixture, ["doctor", "--network"], { environment })
      assert.equal(tampered.status, 1, tampered.stderr)
      const pulls = await readFile(fixture.dockerLog, "utf8")
      // The installed runtime digest is pulled through the company mirror first;
      // the tampered manifest host must never be contacted.
      assert.match(pulls, /pull linksense-registry\.cn-shenzhen\.cr\.aliyuncs\.com\/rainbow\/linksense@sha256:/u)
      assert.doesNotMatch(pulls, /tampered\.example/u)
    } finally {
      await fixture.cleanup()
    }
  })
  cliTest(
    "the management CLI supports Linux amd64, Linux ARM64, and both macOS architectures",
    async () => {
      for (const platform of [
        ["Linux", "x86_64", "linux-amd64", "0"],
        ["Linux", "aarch64", "linux-arm64", "0"],
        ["Darwin", "x86_64", "linux-amd64", "501"],
        ["Darwin", "arm64", "linux-arm64", "501"],
      ]) {
        const fixture = await createFixture({
          hostOs: platform[0],
          hostArchitecture: platform[1],
          statePlatform: platform[2],
          mockUid: platform[3],
        })
        try {
          const result = await runCli(fixture, ["version"])
          assert.equal(result.status, 0, result.stderr)
          assert.match(result.stdout, new RegExp(`${platform[2]}\\)`))
        } finally {
          await fixture.cleanup()
        }
      }
    },
  )

  cliTest(
    "the management CLI exposes interactive and automation-friendly commands",
    async () => {
      const fixture = await createFixture()
      try {
        const help = await runCli(fixture, ["--help"])
        assert.equal(help.status, 0, help.stderr)
        for (const command of [
          "status [--json]",
          "start",
          "stop",
          "restart",
          "open",
          "backup list [--verify]",
          "port <port>",
          "credential",
          "logs [service]",
          "doctor",
          "diagnose [--logs] [--json]",
          "repair",
          "upgrade [version|--check]",
          "uninstall [--keep-data|--purge]",
          "convert --to full|core [--check]",
        ]) {
          assert.ok(help.stdout.includes(command), `help is missing ${command}`)
        }

        const menu = await runCli(fixture, [], { input: "0\n" })
        assert.equal(menu.status, 0, menu.stderr)
        assert.match(menu.stdout, /LinkSense Control/u)
        assert.match(menu.stdout, /Change access port/u)
        assert.match(menu.stdout, /Create diagnostics archive/u)
        assert.match(menu.stdout, /Open in browser/u)
        assert.match(menu.stdout, /Check for updates/u)
        assert.match(menu.stdout, /Uninstall LinkSense/u)
        assert.match(menu.stdout, /Convert deployment edition/u)
      } finally {
        await fixture.cleanup()
      }
    },
  )

  cliTest(
    "subcommand help prints usage and never executes the command",
    async () => {
      const fixture = await createFixture()
      try {
        const usages = new Map([
          [["menu", "--help"], "Usage: linksense menu"],
          [["status", "--help"], "Usage: linksense status [--json]"],
          [["start", "-h"], "Usage: linksense start"],
          [["stop", "--help"], "Usage: linksense stop"],
          [["restart", "--help"], "Usage: linksense restart"],
          [["address", "--help"], "Usage: linksense address"],
          [["open", "--help"], "Usage: linksense open"],
          [["port", "--help"], "Usage: linksense port <port>"],
          [["credential", "--help"], "Usage: linksense credential"],
          [["logs", "--help"], "Usage: linksense logs [service]"],
          [["backup", "--help"], "Usage: linksense backup list [--verify]"],
          [["doctor", "--help"], "Usage: linksense doctor [--network]"],
          [["diagnose", "--help"], "Usage: linksense diagnose [--logs] [--json]"],
          [["version", "--help"], "Usage: linksense version"],
          [["repair", "--help"], "Usage: linksense repair"],
          [["upgrade", "--help"], "Usage: linksense upgrade [version|--check]"],
          [["uninstall", "--help"], "Usage: linksense uninstall [--keep-data|--purge]"],
          [["convert", "--help"], "Usage: linksense convert --to full|core [--check]"],
        ])
        const stateBefore = await readFile(path.join(fixture.installDir, "install-state.env"), "utf8")
        for (const [arguments_, usage] of usages) {
          const result = await runCli(fixture, arguments_)
          assert.equal(result.status, 0, `${arguments_.join(" ")}: ${result.stderr}`)
          assert.equal(result.stdout.trim(), usage)
          assert.equal(result.stderr, "")
        }
        assert.equal(await readFile(fixture.dockerLog, "utf8"), "")
        assert.equal(await readFile(fixture.commandLog, "utf8"), "")
        assert.equal(
          await readFile(path.join(fixture.installDir, "install-state.env"), "utf8"),
          stateBefore,
        )
      } finally {
        await fixture.cleanup()
      }
    },
  )

  cliTest("unexpected subcommand arguments are rejected without side effects", async () => {
    const fixture = await createFixture()
    try {
      for (const arguments_ of [
        ["menu", "extra"],
        ["status", "--bogus"],
        ["status", "--json", "extra"],
        ["start", "extra"],
        ["stop", "extra"],
        ["restart", "extra"],
        ["address", "extra"],
        ["open", "extra"],
        ["port", "--bogus"],
        ["port", "18082", "extra"],
        ["credential", "extra"],
        ["logs", "--bogus"],
        ["logs", "api", "extra"],
        ["backup", "list", "--bogus"],
        ["doctor", "--invalid"],
        ["diagnose", "--bogus"],
        ["version", "extra"],
        ["repair", "extra"],
        ["upgrade", "--bogus"],
        ["upgrade", "v0.2.1", "extra"],
        ["upgrade", ""],
        ["uninstall", "--bogus"],
        ["uninstall", ""],
        ["uninstall", "--purge", "extra"],
        ["convert", "--to", "core", "--bogus"],
      ]) {
        const result = await runCli(fixture, arguments_)
        assert.equal(result.status, 64, `${JSON.stringify(arguments_)}: ${result.stderr}`)
        assert.match(result.stderr, /Invalid command arguments/u)
      }
      assert.equal(await readFile(fixture.dockerLog, "utf8"), "")
      assert.equal(await readFile(fixture.commandLog, "utf8"), "")
    } finally {
      await fixture.cleanup()
    }
  })

  for (const [prerequisite, mockUid] of [
    ["installation checks", "0"],
    ["Linux sudo", "1000"],
  ]) {
    cliTest(`invalid arguments are rejected before ${prerequisite}`, async () => {
      const fixture = await createFixture({ mockUid })
      try {
        for (const arguments_ of [
          ["status", "--bogus"],
          ["uninstall", "--bogus"],
          ["convert", "--to", "--bogus"],
        ]) {
          const result = await runCli(fixture, arguments_, {
            environment: {
              LINKSENSE_INSTALL_DIR: path.join(fixture.directory, "missing"),
              MOCK_SUDO_EXIT: "73",
            },
          })
          assert.equal(result.status, 64, `${JSON.stringify(arguments_)}: ${result.stderr}`)
          assert.match(result.stderr, /Invalid command arguments/u)
        }
        assert.equal(await readFile(fixture.sudoLog, "utf8"), "")
        assert.equal(await readFile(fixture.dockerLog, "utf8"), "")
      } finally {
        await fixture.cleanup()
      }
    })
  }

  cliTest("help for an unknown subcommand reports an unsupported command", async () => {
    const fixture = await createFixture()
    try {
      const result = await runCli(fixture, ["restarat", "--help"])
      assert.equal(result.status, 1, result.stdout)
      assert.equal(result.stdout, "")
      assert.match(result.stderr, /Unsupported command: restarat/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("subcommand help and usage errors support six locales and fall back to Chinese", async () => {
    const fixture = await createFixture()
    try {
      for (const [locale, usage, invalid] of [
        ["zh-CN", "用法：linksense port <端口>", "无效的命令参数："],
        ["en-US", "Usage: linksense port <port>", "Invalid command arguments: "],
        ["es-ES", "Uso: linksense port <puerto>", "Argumentos de comando no válidos: "],
        ["pt-BR", "Uso: linksense port <porta>", "Argumentos de comando inválidos: "],
        ["fr-FR", "Utilisation : linksense port <port>", "Arguments de commande invalides : "],
        ["ja-JP", "使用法：linksense port <ポート>", "コマンドの引数が無効です："],
        ["und", "用法：linksense port <端口>", "无效的命令参数："],
      ]) {
        const options = { environment: { LINKSENSE_CLI_LANGUAGE: locale } }
        const help = await runCli(fixture, ["port", "--help"], options)
        assert.equal(help.status, 0, help.stderr)
        assert.equal(help.stdout.trim(), usage, locale)

        const error = await runCli(fixture, ["port", "--bogus"], options)
        assert.equal(error.status, 64, error.stderr)
        assert.ok(error.stderr.startsWith(invalid), `${locale}: ${error.stderr}`)
      }
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("open prints the address on Linux and uses the system opener on macOS", async () => {
    const linux = await createFixture()
    try {
      const result = await runCli(linux, ["open"])
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout.trim(), "http://127.0.0.1:18081")
    } finally {
      await linux.cleanup()
    }

    const mac = await createFixture({
      hostOs: "Darwin",
      hostArchitecture: "arm64",
      mockUid: "501",
      statePlatform: "linux-arm64",
    })
    try {
      const result = await runCli(mac, ["open"])
      assert.equal(result.status, 0, result.stderr)
      assert.match(
        await readFile(mac.commandLog, "utf8"),
        /^open http:\/\/127\.0\.0\.1:18081$/mu,
      )
    } finally {
      await mac.cleanup()
    }
  })

  cliTest("upgrade --check compares the installed version without changing state", async () => {
    const fixture = await createFixture()
    try {
      const newer = await runCli(fixture, ["upgrade", "--check"], {
        environment: { MOCK_LATEST_VERSION: "v0.3.0" },
      })
      assert.equal(newer.status, 0, newer.stderr)
      assert.match(newer.stdout, /Installed v0\.2\.1; latest is v0\.3\.0/u)
      assert.match(newer.stdout, /linksense upgrade/u)

      const current = await runCli(fixture, ["upgrade", "--check"], {
        environment: { MOCK_LATEST_VERSION: "v0.2.1" },
      })
      assert.equal(current.status, 0, current.stderr)
      assert.match(current.stdout, /latest version, v0\.2\.1/u)

      const offline = await runCli(fixture, ["upgrade", "--check"], {
        environment: { MOCK_LATEST_VERSION: "v0.3.0", MOCK_NETWORK_OK: "false" },
      })
      assert.notEqual(offline.status, 0)
      assert.match(offline.stderr, /Could not check the latest release/u)

      assert.equal(await readFile(fixture.commandLog, "utf8"), "")
      assert.equal(await readFile(fixture.dockerLog, "utf8"), "")
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("Docker readiness only checks a local engine and never installs or starts services", async () => {
    const fixture = await createFixture({ hostOs: "Darwin", mockUid: "501" })
    try {
      const probe = environment => runCli(fixture, ["status", "--docker-ready"], {
        environment: { LINKSENSE_INSTALL_DIR: path.join(fixture.directory, "fresh"), LINKSENSE_MANAGER_EVENTS: "1", ...environment },
      })
      assert.notEqual((await probe({ DOCKER_CONTEXT: "remote" })).status, 0)
      assert.notEqual((await probe({ MOCK_OVERVIEW: "offline" })).status, 0)
      const ready = await probe({})
      assert.equal(ready.status, 0, ready.stderr)
      assert.equal(ready.stdout, "")
      assert.ok(!(await readdir(fixture.directory)).includes("fresh"))
      const commands = (await readFile(fixture.dockerLog, "utf8")).trim().split("\n")
      assert.deepEqual(commands.filter(command => !command.startsWith("context inspect")), ["info", "info"])
    } finally {
      await fixture.cleanup()
    }
  })

  const proxyManifest = "https://linksense.org/releases/latest/download/release-manifest.env"
  const githubManifest = "https://github.com/LingX-AI/linksense/releases/latest/download/release-manifest.env"
  const proxyPair = `${proxyManifest}\n${proxyManifest}.sha256\n`
  const githubPair = `${githubManifest}\n${githubManifest}.sha256\n`
  const takeRequests = async fixture => {
    const log = path.join(fixture.directory, "requests")
    const requests = await readFile(log, "utf8")
    await writeFile(log, "")
    return requests
  }

  cliTest("fresh menu reads a verified latest release without creating an installation", async () => {
    const fixture = await createFixture()
    try {
      const manifest = "MANIFEST_FORMAT=2\nRELEASE_VERSION=v0.10.0\nRELEASE_EDITION_SUPPORT=core-full\nRELEASE_PLATFORMS=linux-amd64,linux-arm64\n"
      const digest = createHash("sha256").update(manifest).digest("hex")
      const fresh = path.join(fixture.directory, "fresh")
      const latest = extra => runCli(fixture, ["status", "--latest"], {
        environment: { LINKSENSE_INSTALL_DIR: fresh, LINKSENSE_MANAGER_EVENTS: "1", MOCK_UPDATE_MANIFEST: manifest, MOCK_UPDATE_SHA: digest, ...extra },
      })
      const success = await latest()
      assert.equal(success.status, 0, success.stderr)
      assert.equal(success.stdout, `release v0.10.0 ${digest}\n`)
      assert.equal(await takeRequests(fixture), proxyPair)
      const badHash = await latest({ MOCK_UPDATE_SHA: "0".repeat(64) })
      assert.notEqual(badHash.status, 0)
      assert.equal(badHash.stdout, "")
      assert.equal(await takeRequests(fixture), proxyPair + githubPair)
      const retry = await latest({ MOCK_HTTP2_ERROR: "true" })
      assert.equal(retry.stdout, `release v0.10.0 ${digest}\n`)
      assert.equal(await takeRequests(fixture),
        `${proxyManifest}\n${githubManifest}\n${githubManifest}\n${githubManifest}.sha256\n${githubManifest}.sha256\n`)
      const lookup = path.join(fixture.directory, "lookup")
      const cancel = await latest({ LINKSENSE_MANAGER_LOOKUP_FILE: lookup })
      assert.notEqual(cancel.status, 0)
      assert.equal(cancel.stdout, "")
      assert.equal(await takeRequests(fixture), "")
      await writeFile(lookup, "")
      const interrupted = await latest({ LINKSENSE_MANAGER_LOOKUP_FILE: lookup, MOCK_CANCEL_LOOKUP: "true" })
      assert.notEqual(interrupted.status, 0)
      assert.equal(interrupted.stdout, "")
      assert.equal(await takeRequests(fixture), `${proxyManifest}\n`)
      assert.ok(!(await readdir(fixture.directory)).includes("fresh"))
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("fresh menu fetches a new pair from GitHub when either proxy request or verification fails", async () => {
    const fixture = await createFixture()
    try {
      const manifest = "MANIFEST_FORMAT=2\nRELEASE_VERSION=v0.10.0\nRELEASE_EDITION_SUPPORT=core-full\nRELEASE_PLATFORMS=linux-amd64,linux-arm64\n"
      const digest = createHash("sha256").update(manifest).digest("hex")
      const fresh = path.join(fixture.directory, "fresh")
      const environment = { LINKSENSE_INSTALL_DIR: fresh, LINKSENSE_MANAGER_EVENTS: "1", MOCK_UPDATE_MANIFEST: manifest, MOCK_UPDATE_SHA: digest }
      for (const [extra, proxyRequests] of [
        [{ MOCK_PROXY_TIMEOUT: "release-manifest.env" }, `${proxyManifest}\n`],
        [{ MOCK_PROXY_TIMEOUT: "release-manifest.env.sha256" }, proxyPair],
        [{ MOCK_PROXY_MANIFEST: manifest.replace("v0.10.0", "v0.010.0") }, `${proxyManifest}\n`],
        [{ MOCK_PROXY_MANIFEST: manifest.replace("FORMAT=2", "FORMAT=3") }, `${proxyManifest}\n`],
        [{ MOCK_PROXY_MANIFEST: manifest.replace("v0.10.0", "v0.11.0") }, proxyPair],
        [{ MOCK_PROXY_SHA: "invalid" }, proxyPair],
      ]) {
        const fallback = await runCli(fixture, ["status", "--latest"], { environment: { ...environment, ...extra } })
        assert.equal(fallback.status, 0, fallback.stderr)
        assert.equal(fallback.stdout, `release v0.10.0 ${digest}\n`)
        assert.equal(await takeRequests(fixture), proxyRequests + githubPair)
      }
      assert.ok(!(await readdir(fixture.directory)).includes("fresh"))
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("manager upgrade --check verifies the proxy even for a current version and pins only a verified update", async () => {
    const manifest = "MANIFEST_FORMAT=2\nRELEASE_VERSION=v0.10.0\nRELEASE_EDITION_SUPPORT=core-full\nRELEASE_PLATFORMS=linux-amd64,linux-arm64\n"
    const sha = data => createHash("sha256").update(data).digest("hex")
    const installed = manifest.replace("v0.10.0", "v0.2.1")
    const fixture = await createFixture({ manifestSha256: sha(installed) })
    try {
      const environment = { TMPDIR: fixture.directory, LINKSENSE_MANAGER_EVENTS: "1", MOCK_UPDATE_MANIFEST: manifest, MOCK_UPDATE_SHA: sha(manifest) }
      const check = extra => runCli(fixture, ["upgrade", "--check"], { environment: { ...environment, ...extra } })
      const current = await check({ MOCK_PROXY_MANIFEST: installed, MOCK_PROXY_SHA: sha(installed) })
      assert.equal(current.status, 0, current.stderr)
      assert.equal(current.stdout, "")
      assert.equal(await takeRequests(fixture), proxyPair)
      const proxied = manifest.replace("v0.10.0", "v0.11.0")
      const newer = await check({ MOCK_PROXY_MANIFEST: proxied, MOCK_PROXY_SHA: sha(proxied) })
      assert.equal(newer.status, 0, newer.stderr)
      assert.deepEqual(JSON.parse(newer.stdout), { edition: "full", version: "v0.2.1", target: "v0.11.0", manifest_sha256: sha(proxied) })
      assert.equal(await takeRequests(fixture), proxyPair)
      const fallback = await check({ MOCK_PROXY_MANIFEST: installed })
      assert.equal(fallback.status, 0, fallback.stderr)
      assert.deepEqual(JSON.parse(fallback.stdout), { edition: "full", version: "v0.2.1", target: "v0.10.0", manifest_sha256: sha(manifest) })
      assert.equal(await takeRequests(fixture), proxyPair + githubPair)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("manager upgrade --check only offers verified newer releases and never changes the installation", async () => {
    const fixture = await createFixture({ manifestSha256: "a".repeat(64) })
    try {
      const files = ["install-state.env", ".env"].map(name => path.join(fixture.installDir, name))
      const snapshot = () => Promise.all(files.map(file => readFile(file)))
      const before = await snapshot()
      const manifest = "MANIFEST_FORMAT=2\nRELEASE_VERSION=v0.10.0\nRELEASE_EDITION_SUPPORT=core-full\nRELEASE_PLATFORMS=linux-amd64,linux-arm64\n"
      const sha = data => createHash("sha256").update(data).digest("hex")
      const check = (data = manifest, environment = {}) => runCli(fixture, ["upgrade", "--check"], {
        environment: {
          TMPDIR: fixture.directory,
          LINKSENSE_MANAGER_EVENTS: "1",
          MOCK_UPDATE_MANIFEST: data,
          MOCK_UPDATE_SHA: sha(data),
          ...environment,
        },
      })
      const mirror = "https://downloads.example/latest"
      const result = await check(manifest, { LINKSENSE_RELEASE_BASE_URL: mirror + "/" })
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(JSON.parse(result.stdout), {
        edition: "full", version: "v0.2.1", target: "v0.10.0", manifest_sha256: sha(manifest),
      })
      const mirrorPair = `${mirror}/release-manifest.env\n${mirror}/release-manifest.env.sha256\n`
      assert.equal(await takeRequests(fixture), mirrorPair)
      for (const version of ["v0.2.1", "v0.1.99"]) {
        const unchanged = await check(manifest.replace("v0.10.0", version))
        assert.equal(unchanged.status, 0, unchanged.stderr)
        assert.equal(unchanged.stdout, "")
        assert.equal(await takeRequests(fixture), proxyPair)
      }
      const overrideFailure = await check(manifest, { LINKSENSE_RELEASE_BASE_URL: mirror, MOCK_UPDATE_SHA: "invalid" })
      assert.notEqual(overrideFailure.status, 0)
      assert.equal(overrideFailure.stdout, "")
      assert.equal(await takeRequests(fixture), mirrorPair)
      for (const [data, environment] of [
        [manifest.replace("v0.10.0", "v0.10.0-rc.1")],
        [manifest.replace("v0.10.0", "v0.010.0")],
        [manifest + "RELEASE_VERSION=v0.3.1\n"],
        [manifest.replace("FORMAT=2", "FORMAT=3")],
        [manifest.replace("core-full", "core")],
        [manifest.replace("linux-amd64,linux-arm64", "linux-arm64")],
        [manifest, { MOCK_UPDATE_SHA: "0".repeat(64) }],
        [manifest, { MOCK_NETWORK_OK: "false" }],
      ]) {
        const failed = await check(data, environment)
        assert.notEqual(failed.status, 0)
        assert.equal(failed.stdout, "")
      }
      assert.deepEqual(await snapshot(), before)
      await writeFile(files[0], before[0].toString().replace("a".repeat(64), sha(manifest)))
      const sameDigest = await check()
      assert.notEqual(sameDigest.status, 0)
      assert.equal(sameDigest.stdout, "")
      await writeFile(files[0], before[0])
      await takeRequests(fixture)
      for (const name of ["install.pending", "upgrade.pending"]) {
        const pending = path.join(fixture.installDir, name)
        await writeFile(pending, "pending\n", { mode: 0o600 })
        assert.equal((await check()).stdout, "")
        await rm(pending)
      }
      const state = before[0].toString()
      for (const invalid of [
        state.replace("STATE_FORMAT=2", "STATE_FORMAT=1"),
        state.replace("STATE_FORMAT=2", "STATE_FORMAT=3"),
        state.replace(/^STATE_INSTALLED_AT=.+$/mu, "STATE_INSTALLED_AT="),
        state.replace(/^STATE_MANIFEST_SHA256=.+$/mu, ""),
        state.replace("a".repeat(64), "a".repeat(63)),
        state + "STATE_RELEASE_VERSION=v0.2.1\n",
      ]) {
        await writeFile(files[0], invalid)
        assert.equal((await check()).stdout, "")
      }
      await writeFile(files[0], before[0])
      await writeFile(files[1], before[1].toString().replace("v0.2.1", "v0.2.2"))
      assert.equal((await check()).stdout, "")
      await writeFile(files[0], state.replace("v0.2.1", "v0.02.1"))
      await writeFile(files[1], before[1].toString().replace("v0.2.1", "v0.02.1"))
      assert.notEqual((await check()).status, 0)
      // The original format-1 state lacked the CLI's platform binding.
      await writeFile(files[0], state.replace("FORMAT=2", "FORMAT=1").replace("v0.2.1", "v0.1.0").replace(/^STATE_PLATFORM=.+$/mu, ""))
      await writeFile(files[1], before[1].toString().replace("v0.2.1", "v0.1.0").replace(/^LINKSENSE_PLATFORM=.+$/mu, ""))
      assert.equal((await check()).stdout, "")
      assert.equal(await takeRequests(fixture), "")
      assert.equal(await readFile(fixture.commandLog, "utf8"), "")
      assert.equal(await readFile(fixture.dockerLog, "utf8"), "")
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("historical telemetry volumes are ignored at runtime and removed by a verified purge", async () => {
    const fixture = await createFixture({ edition: "core" })
    try {
      const install = fixture.installDir
      const state = path.join(install, "install-state.env")
      const owner = createHash("sha256").update(`${install}\n2026-12-04T00:00:00Z\n`).digest("hex")
      await appendFile(path.join(install, ".env"), `LINKSENSE_TELEMETRY_OWNER=${owner}\nLINKSENSE_TELEMETRY_DISABLED=true\n`)
      await writeFile(state, (await readFile(state, "utf8")).replace(/^(STATE_DATA_VOLUMES=.+)$/mu, "$1,linksense-telemetry"))
      const options = { input: "purge\n", environment: { MOCK_TELEMETRY_OWNER: owner } }

      const original = await readFile(state, "utf8")
      for (const command of ["start", "restart"]) {
        const result = await runCli(fixture, [command], options)
        assert.equal(result.status, 0, result.stderr)
        assert.equal(await readFile(state, "utf8"), original)
      }
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /linksense-telemetry/u)
      const kept = await runCli(fixture, ["uninstall"], options)
      assert.equal(kept.status, 0, kept.stderr)
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /volume rm/u)
      const result = await runCli(fixture, ["uninstall", "--purge"], options)
      assert.equal(result.status, 0, result.stderr)
      assert.match(await readFile(fixture.dockerLog, "utf8"), /volume rm linksense-telemetry/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("purge keeps unrecorded or unverified telemetry volumes without blocking data cleanup", async () => {
    for (const scenario of ["unrecorded", "legacy", "foreign", "missing"]) {
      const fixture = await createFixture({ edition: "full" })
      try {
        const state = path.join(fixture.installDir, "install-state.env")
        const owner = createHash("sha256").update(`${fixture.installDir}\n2026-12-04T00:00:00Z\n`).digest("hex")
        if (scenario !== "unrecorded") {
          await writeFile(state, (await readFile(state, "utf8")).replace(/^(STATE_DATA_VOLUMES=.+)$/mu, "$1,linksense-telemetry"))
        }
        const result = await runCli(fixture, ["uninstall", "--purge"], {
          input: "purge\n",
          environment: {
            MOCK_TELEMETRY_OWNER: scenario === "unrecorded" ? owner : scenario,
            MOCK_MISSING_VOLUME: scenario === "missing" ? "linksense-telemetry" : "",
          },
        })
        assert.equal(result.status, 0, scenario + result.stderr)
        const log = await readFile(fixture.dockerLog, "utf8")
        assert.match(log, /volume rm linksense-backups/u)
        assert.doesNotMatch(log, /volume rm linksense-telemetry/u)
      } finally {
        await fixture.cleanup()
      }
    }
  })

  cliTest("uninstall keeps data by default and requires purge confirmation", async () => {
    const kept = await createFixture()
    try {
      const result = await runCli(kept, ["uninstall"])
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /data volumes and the installation are preserved/u)
      const log = await readFile(kept.dockerLog, "utf8")
      assert.match(log, /down --remove-orphans/u)
      assert.doesNotMatch(log, /volume rm/u)
      await stat(path.join(kept.installDir, "install-state.env"))
    } finally {
      await kept.cleanup()
    }

    const cancelled = await createFixture()
    try {
      const result = await runCli(cancelled, ["uninstall", "--purge"], {
        input: "no\n",
      })
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /cancelled/u)
      assert.doesNotMatch(await readFile(cancelled.dockerLog, "utf8"), /volume rm/u)
      await stat(path.join(cancelled.installDir, "install-state.env"))
    } finally {
      await cancelled.cleanup()
    }

    const purged = await createFixture()
    try {
      const result = await runCli(purged, ["uninstall", "--purge"], {
        input: "purge\n",
      })
      assert.equal(result.status, 0, result.stderr)
      const log = await readFile(purged.dockerLog, "utf8")
      assert.match(log, /down --remove-orphans/u)
      for (const volume of [
        "linksense-postgres",
        "linksense-redis",
        "linksense-minio",
        "linksense-user-data",
        "linksense-backups",
        "linksense-elasticsearch",
        "linksense-tokenizer",
      ]) {
        assert.match(log, new RegExp(`volume rm ${volume}`, "u"))
      }
      assert.match(log, /network rm 0+44/u)
      assert.match(result.stdout, /Removed LinkSense services/u)
      await assert.rejects(
        stat(path.join(purged.installDir, "install-state.env")),
        { code: "ENOENT" },
      )
    } finally {
      await purged.cleanup()
    }
  })

  const mirror = "linksense-registry.cn-shenzhen.cr.aliyuncs.com/rainbow/linksense"
  const customMirror = "mirror.example:5443/team/linksense"
  const image = (repo, digit) => `${repo}@sha256:${digit.repeat(64)}`

  async function recordImages(fixture, images) {
    let manifest = "MANIFEST_FORMAT=2\nRELEASE_VERSION=v0.2.1\n"
    const state = []
    const env = []
    const local = []
    for (const [key, [source, runtime = source, saved = runtime]] of Object.entries(images)) {
      manifest += `IMAGE_${key}=${source}\nIMAGE_${key}_DIGEST=${source.split("@")[1]}\n`
      if (saved) state.push(`STATE_${key}_IMAGE=${saved}`)
      if (key !== "POSTGRES") env.push(`${key}_IMAGE=${runtime}`)
      local.push(runtime)
    }
    state.push(`STATE_MANIFEST_SHA256=${createHash("sha256").update(manifest).digest("hex")}`)
    await writeFile(path.join(fixture.installDir, "release-manifest.env"), manifest)
    await appendFile(path.join(fixture.installDir, "install-state.env"), state.join("\n") + "\n")
    await appendFile(path.join(fixture.installDir, ".env"), env.join("\n") + "\n")
    await writeFile(path.join(fixture.directory, "images"), local.join("\n") + "\n")
  }

  for (const mode of ["--keep-data", "--purge"]) {
    cliTest(`uninstall images ${mode} removes only exact verified local references unused by any container`, async () => {
      const purge = mode === "--purge"
      const fixture = await createFixture({ edition: purge ? "full" : "core" })
      try {
        const api = image("ghcr.io/lingx-ai/api", "a")
        const web = image(mirror, "b")
        const postgres = image("docker.io/library/postgres", "e")
        const docling = image(customMirror, "d")
        const shared = image("docker.io/library/redis", "c")
        const absent = image("ghcr.io/lingx-ai/gateway", "f")
        await recordImages(fixture, {
          LINKSENSE_API: [api], LINKSENSE_WEB: [image("ghcr.io/lingx-ai/web", "b"), web],
          POSTGRES: [postgres], REDIS: [shared], GATEWAY: [absent],
          DOCLING: [image("ghcr.io/lingx-ai/docling", "d"), docling],
          FOREIGN: [image("foreign.example/service", "1")],
        })
        const result = await runCli(fixture, ["uninstall", mode], {
          input: purge ? "purge\n" : "",
          environment: {
            MOCK_SHARED_IMAGE: shared, MOCK_ABSENT_IMAGE: absent,
            LINKSENSE_IMAGE_MIRROR: purge ? customMirror : "off",
          },
        })
        assert.equal(result.status, 0, result.stderr)
        const log = await readFile(fixture.dockerLog, "utf8")
        const removed = log.split("\n").filter(line => line.startsWith("image rm "))
        const expected = [api, web, postgres, ...(purge ? [docling] : [])]
        assert.deepEqual(removed.sort(), expected.map(ref => `image rm --no-prune ${ref}`).sort())
        assert.ok(log.includes(`ps -aq --filter ancestor=${shared}\n`))
        for (const ref of expected) {
          const checked = log.indexOf(`ps -aq --filter ancestor=${ref}\n`)
          assert.ok(checked > log.indexOf("down --remove-orphans") && checked < log.indexOf(`image rm --no-prune ${ref}`))
        }
        assert.doesNotMatch(log, /(?:system|image) prune|^rmi |foreign\.example/mu)
        if (purge) {
          assert.ok(log.indexOf("volume rm ") > log.lastIndexOf("image rm "))
          await assert.rejects(stat(fixture.installDir), { code: "ENOENT" })
        } else {
          assert.doesNotMatch(log, /volume rm |mirror\.example/u)
          await stat(path.join(fixture.installDir, "install-state.env"))
        }
      } finally {
        await fixture.cleanup()
      }
    })
  }

  cliTest("uninstall images never trusts a changed digest, arbitrary repository, unsafe name or incomplete record", async () => {
    const fixture = await createFixture()
    try {
      const source = image("ghcr.io/lingx-ai/api", "a")
      await recordImages(fixture, {
        LINKSENSE_API: [source, image("foreign.example/api", "a")],
        LINKSENSE_WEB: [source, image("ghcr.io/lingx-ai/api", "b")],
        LINKSENSE_WORKER: [source, source, image("ghcr.io/lingx-ai/api", "b")],
        LINKSENSE_RUNNER: [source, source, ""],
        MINIO: [image("--force/unsafe", "a")], GATEWAY: ["ghcr.io/lingx-ai/gateway:latest"],
        BUSYBOX: [source],
      })
      await appendFile(path.join(fixture.installDir, "install-state.env"), `STATE_BUSYBOX_IMAGE=${source}\n`)
      const result = await runCli(fixture, ["uninstall"])
      assert.equal(result.status, 0, result.stderr)
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /^image |ancestor=|^rmi /mu)
    } finally {
      await fixture.cleanup()
    }
  })

  for (const scenario of ["legacy", "tampered", "linked"]) {
    cliTest(`uninstall images preserves unverified references for a ${scenario} manifest`, async () => {
      const fixture = await createFixture()
      try {
        if (scenario !== "legacy") {
          await recordImages(fixture, { POSTGRES: [image("docker.io/library/postgres", "e")] })
          const manifest = path.join(fixture.installDir, "release-manifest.env")
          if (scenario === "linked") {
            const copy = path.join(fixture.directory, "copy")
            await writeFile(copy, await readFile(manifest))
            await rm(manifest)
            await symlink(copy, manifest)
          } else await appendFile(manifest, "EXTRA=changed\n")
        }
        const result = await runCli(fixture, ["uninstall"])
        assert.equal(result.status, 0, result.stderr)
        assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /^image |ancestor=|^rmi /mu)
      } finally {
        await fixture.cleanup()
      }
    })
  }

  for (const failure of ["list", "users", "remove", "retained", "recheck"]) {
    cliTest(`uninstall images blocks data deletion on ${failure} failure`, async () => {
      const fixture = await createFixture({ edition: "core" })
      try {
        await recordImages(fixture, { POSTGRES: [image("docker.io/library/postgres", "e")] })
        const result = await runCli(fixture, ["uninstall", "--purge"], {
          input: "purge\n", environment: { MOCK_IMAGE_ERROR: failure },
        })
        assert.notEqual(result.status, 0)
        const log = await readFile(fixture.dockerLog, "utf8")
        assert.match(log, /^image ls /mu)
        assert.doesNotMatch(log, /volume rm |(?:system|image) prune/u)
        if (failure === "list" || failure === "users") assert.doesNotMatch(log, /image rm /u)
        await stat(path.join(fixture.installDir, "install-state.env"))
      } finally {
        await fixture.cleanup()
      }
    })
  }

  cliTest("service operations bind the trusted project and stop on a different directory or Engine", async () => {
    const fixture = await createFixture()
    try {
      await appendFile(path.join(fixture.installDir, ".env"), "LINKSENSE_DOCKER_SOCKET_SOURCE=/run/test/docker.sock\n")
      for (const args of [["start"], ["stop"], ["restart"], ["port", "28082"]]) {
        for (const environment of [{ DOCKER_CONTEXT: "remote" }, { MOCK_FOREIGN_PROJECT: "true" }]) {
          const result = await runCli(fixture, args, { environment })
          assert.notEqual(result.status, 0, args[0])
        }
      }
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /stop -t 60|up -d|restart -t|volume rm|network rm/u)
      const bound = await runCli(fixture, ["start"], {
        environment: { COMPOSE_PROJECT_NAME: "other", MOCK_ASSERT_BINDINGS: "true" },
      })
      assert.equal(bound.status, 0, bound.stderr)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("starting after a keep-data uninstall never replaces missing data or adopts a changed volume", async () => {
    const fixture = await createFixture()
    try {
      for (const environment of [
        { MOCK_MISSING_VOLUME: "linksense-postgres" },
        { MOCK_FOREIGN_VOLUME: "linksense-elasticsearch" },
        { MOCK_VOLUME_ROLE: "different" },
      ]) {
        const result = await runCli(fixture, ["start"], { environment })
        assert.notEqual(result.status, 0, JSON.stringify(environment))
      }
      const file = path.join(fixture.installDir, ".env")
      await writeFile(file, (await readFile(file, "utf8")).replace("linksense-postgres", "other-postgres"))
      for (const args of [["start"], ["restart"], ["port", "28082"]]) {
        const result = await runCli(fixture, args)
        assert.notEqual(result.status, 0, args[0])
      }
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /stop -t 60|up -d|restart -t|volume create/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("Compose cannot inherit a different migration database, image or credential from the caller", async () => {
    const fixture = await createFixture()
    try {
      const result = await runCli(fixture, ["start"], {
        environment: {
          MOCK_ASSERT_NO_OVERRIDES: "true", DATABASE_URL: "foreign-database",
          POSTGRES_IMAGE: "foreign-image", LINKSENSE_JWT_SECRET: "foreign-setting",
        },
      })
      assert.equal(result.status, 0, result.stderr)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("uninstall checks workers and removes only the original networks even when keeping data", async () => {
    for (const environment of [{}, { MOCK_WORKER_LEFT: "true" }, { MOCK_NETWORK_CHANGED: "true" }, { MOCK_PROJECT_LEFT: "true" }]) {
      const fixture = await createFixture()
      try {
        const result = await runCli(fixture, ["uninstall", "--keep-data"], { environment })
        const log = await readFile(fixture.dockerLog, "utf8")
        if (Object.keys(environment).length === 0) {
          assert.equal(result.status, 0, result.stderr)
          assert.match(log, /down --remove-orphans[\s\S]*network rm 0+44/u)
        } else {
          assert.notEqual(result.status, 0, JSON.stringify(environment))
          assert.doesNotMatch(log, /network rm|image rm/u)
        }
        assert.doesNotMatch(log, /volume rm|--volumes/u)
        await stat(path.join(fixture.installDir, "install-state.env"))
        await stat(path.join(fixture.installDir, ".env"))
      } finally {
        await fixture.cleanup()
      }
    }
  })

  cliTest("keep-data uninstall rejects foreign contexts, projects and networks before any stop", async () => {
    const fixture = await createFixture()
    try {
      await appendFile(path.join(fixture.installDir, ".env"), "LINKSENSE_DOCKER_SOCKET_SOURCE=/run/test/docker.sock\n")
      for (const environment of [
        { DOCKER_HOST: "unix:///another/docker.sock" },
        { DOCKER_CONTEXT: "remote" },
        { MOCK_FOREIGN_PROJECT: "true" },
        { MOCK_NETWORK_IN_USE: "linksense-internal" },
      ]) {
        const result = await runCli(fixture, ["uninstall"], { environment })
        assert.notEqual(result.status, 0, JSON.stringify(environment))
        assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /stop -t 60|down --remove-orphans|volume rm|network rm/u)
      }
      const kept = await runCli(fixture, ["uninstall"], {
        environment: { COMPOSE_PROJECT_NAME: "unrelated", MOCK_MISSING_VOLUME: "linksense-postgres", MOCK_ASSERT_BINDINGS: "true" },
      })
      assert.equal(kept.status, 0, kept.stderr)
      assert.match(await readFile(fixture.dockerLog, "utf8"), /down --remove-orphans/u)
    } finally {
      await fixture.cleanup()
    }
  })

  const managerPurge = (fixture, scope, input, environment = {}) => runCli(fixture, ["uninstall", "--purge"], {
    input, environment: { LINKSENSE_MANAGER_EVENTS: "1", LINKSENSE_MANAGER_PURGE: scope, ...environment },
  })

  async function assertPurgeUntouched(fixture) {
    assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /stop -t 60|down --remove-orphans|volume rm|network rm/u)
    await stat(path.join(fixture.installDir, "install-state.env"))
    await assert.rejects(stat(fixture.installDir + ".install-lock"), { code: "ENOENT" })
  }

  for (const [edition, parkedFull] of [["core", false], ["core", true], ["full", false]]) {
    cliTest(`manager purge previews the exact ${edition} scope (retained Full=${parkedFull}) without consuming confirmation`, async () => {
      const fixture = await createFixture({ edition, parkedFull })
      try {
        const result = await managerPurge(fixture, "preview", "purge\n")
        assert.equal(result.status, 0, result.stderr)
        await assertPurgeUntouched(fixture)
        const scope = JSON.parse(result.stdout)
        assert.match(scope.scope_sha256, /^[0-9a-f]{64}$/u)
        assert.deepEqual(scope, {
          version: "v0.2.1", edition, install_dir: fixture.installDir,
          volumes: "linksense-postgres linksense-redis linksense-minio linksense-user-data" +
            (edition === "full" || parkedFull ? " linksense-elasticsearch linksense-tokenizer" : "") + " linksense-backups",
          networks: "linksense-internal linksense-worker-control linksense-worker-egress" +
            (edition === "full" ? " linksense-knowledge-internal" : ""),
          scope_sha256: scope.scope_sha256,
        })
        assert.equal(result.stderr, "")
        if (parkedFull) {
          const applied = await managerPurge(fixture, scope.scope_sha256, "purge\n")
          assert.equal(applied.status, 0, applied.stderr)
          const log = await readFile(fixture.dockerLog, "utf8")
          assert.deepEqual([...log.matchAll(/^volume rm (.*)$/gmu)].map(match => match[1]), scope.volumes.split(" "))
          assert.equal((log.match(/^network rm /gmu) ?? []).length, 3)
          await assert.rejects(stat(fixture.installDir), { code: "ENOENT" })
          await assert.rejects(stat(fixture.installDir + ".install-lock"), { code: "ENOENT" })
        }
      } finally {
        await fixture.cleanup()
      }
    })
  }

  cliTest("manager purge requires the matching scope and exactly one complete confirmation before stopping", async () => {
    const fixture = await createFixture({ edition: "core", hostOs: "Darwin", mockUid: "501" })
    try {
      const { scope_sha256: scope } = JSON.parse((await managerPurge(fixture, "preview")).stdout)
      const ambiguous = await runCli(fixture, ["uninstall", "--purge", "--keep-data"], {
        input: "purge\n", environment: { LINKSENSE_MANAGER_EVENTS: "1", LINKSENSE_MANAGER_PURGE: scope },
      })
      assert.notEqual(ambiguous.status, 0)
      for (const [token, input] of [
        [undefined, "purge\n"], ["bad-scope-marker", "purge\n"], ["0".repeat(64), "purge\n"],
        [scope, ""], [scope, "purge"], [scope, "purge \n"], [scope, "pur\0ge\n"], [scope, "purge\nextra\n"],
      ]) {
        const result = await managerPurge(fixture, token, input)
        assert.notEqual(result.status, 0)
        assert.equal(result.stdout, "")
        assert.doesNotMatch(result.stderr, /bad-scope-marker|test-jwt-secret-value|[0-9a-f]{64}/u)
        await assertPurgeUntouched(fixture)
      }
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("manager purge refuses changed identities or foreign ownership between preview and confirmation", async () => {
    const fixture = await createFixture({ edition: "core" })
    try {
      const foreign = { MOCK_FOREIGN_VOLUME: "linksense-postgres" }
      const blocked = await managerPurge(fixture, "preview", "", foreign)
      assert.notEqual(blocked.status, 0)
      assert.equal(blocked.stdout, "")
      const { scope_sha256: scope } = JSON.parse((await managerPurge(fixture, "preview")).stdout)
      for (const change of ["directory", "volume", "network"]) {
        const marker = path.join(fixture.directory, change)
        await writeFile(marker, "changed")
        const changed = await managerPurge(fixture, "preview")
        assert.equal(changed.status, 0, changed.stderr)
        assert.notEqual(JSON.parse(changed.stdout).scope_sha256, scope, change)
        assert.notEqual((await managerPurge(fixture, scope, "purge\n")).status, 0, change)
        await rm(marker)
      }
      for (const environment of [foreign, { MOCK_FOREIGN_PROJECT: "true" }, { DOCKER_HOST: "unix:///another/docker.sock" }]) {
        assert.notEqual((await managerPurge(fixture, scope, "purge\n", environment)).status, 0)
      }
      await appendFile(path.join(fixture.installDir, ".env"), "UNRELATED_SETTING=changed\n")
      assert.notEqual((await managerPurge(fixture, scope, "purge\n")).status, 0)
      await assertPurgeUntouched(fixture)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("unprivileged manager purge never falls back to a sudo session without the manager guards", async () => {
    const fixture = await createFixture({ mockUid: "1000" })
    try {
      const result = await managerPurge(fixture, "preview", "purge\n")
      assert.notEqual(result.status, 0)
      assert.equal(await readFile(fixture.sudoLog, "utf8"), "")
      await assertPurgeUntouched(fixture)
    } finally {
      await fixture.cleanup()
    }
  })

  for (const change of ["runtime", "pending", "project", "network", "volume", "directory"]) {
    cliTest(`purge rechecks ${change} drift during confirmation before stopping services`, async () => {
      const fixture = await createFixture({ edition: "core" })
      try {
        const result = await runCli(fixture, ["uninstall", "--purge"], {
          input: "purge\n",
          onPrompt: async () => {
            if (change === "runtime") await appendFile(path.join(fixture.installDir, ".env"), "COMPOSE_PROJECT_NAME=changed\n")
            else if (change === "pending") await writeFile(path.join(fixture.installDir, "upgrade.pending"), "interrupted\n")
            else await writeFile(path.join(fixture.directory, change), "changed")
          },
        })
        assert.match(result.stdout, /Type purge/u)
        assert.equal(result.status, 1, change)
        assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /stop -t 60|down --remove-orphans|volume rm|network rm/u)
        await stat(path.join(fixture.installDir, "install-state.env"))
      } finally {
        await fixture.cleanup()
      }
    })
  }

  cliTest("a pure Core purge skips unrelated knowledge resources and lists its exact scope before confirmation", async () => {
    const fixture = await createFixture({ edition: "core", hostOs: "Darwin", mockUid: "501" })
    try {
      const result = await runCli(fixture, ["uninstall", "--purge"], {
        input: "purge\n",
        environment: { MOCK_OWN_VOLUME: "linksense-postgres", MOCK_FOREIGN_VOLUME: "linksense-tokenizer" },
      })
      assert.equal(result.status, 0, result.stderr)
      const log = await readFile(fixture.dockerLog, "utf8")
      assert.match(result.stdout, /linksense-postgres.*linksense-backups[\s\S]*Type purge/u)
      assert.doesNotMatch(result.stdout, /linksense-(?:elasticsearch|tokenizer|knowledge-internal)/u)
      assert.doesNotMatch(log, /(?:volume|network) rm (?:0+44|linksense-(?:elasticsearch|tokenizer|knowledge-internal))/u)
      assert.equal((log.match(/^volume rm /gmu) ?? []).length, 5)
      assert.match(log, /label=com\.linksense\.runner\.managed=true/u)
      assert.match(log, /volume rm linksense-backups\nvolume ls -q --filter name=\^linksense-backups\$\s*$/u)
    } finally {
      await fixture.cleanup()
    }
  })

  for (const [failure, environment, afterStop] of [
    ["Docker inspection timeout", { MOCK_INSPECT_ERROR: "linksense-postgres" }],
    ["missing registered volume", { MOCK_MISSING_VOLUME: "linksense-minio" }],
    ["wrong owner", { MOCK_VOLUME_MANAGED_BY: "someone-else" }],
    ["foreign labeled Full volume", { MOCK_FOREIGN_VOLUME: "linksense-tokenizer" }],
    ["foreign network", { MOCK_NETWORK_PROJECT: "foreign" }],
    ["foreign network user", { MOCK_NETWORK_IN_USE: "linksense-worker-control" }],
    ["failed network listing", { MOCK_NETWORK_LS_ERROR: "true" }],
    ["failed network inspection", { MOCK_NETWORK_INSPECT_ERROR: "linksense-worker-egress" }],
    ["late foreign user", { MOCK_RACE_VOLUME: "linksense-elasticsearch" }, true],
    ["late inspection timeout", { MOCK_INSPECT_AFTER_ERROR: "linksense-redis" }, true],
    ["replaced network", { MOCK_NETWORK_CHANGED: "true" }, true],
  ]) {
    cliTest(`purge blocks ${failure} without deleting any volume`, async () => {
      const fixture = await createFixture()
      try {
        const result = await runCli(fixture, ["uninstall", "--purge"], { input: "purge\n", environment })
        assert.notEqual(result.status, 0)
        assert.doesNotMatch(result.stdout, /Removed LinkSense/u)
        const log = await readFile(fixture.dockerLog, "utf8")
        if (afterStop) assert.match(log, /stop -t 60 api runner[\s\S]*down --remove-orphans/u)
        else assert.doesNotMatch(log, /stop -t 60|down --remove-orphans/u)
        assert.doesNotMatch(log, /volume rm|network rm/u)
        await stat(path.join(fixture.installDir, "install-state.env"))
      } finally {
        await fixture.cleanup()
      }
    })
  }

  cliTest("purge honors recorded identities and refuses Docker context drift or a replaced labelled volume", async () => {
    const fixture = await createFixture()
    try {
      const env = path.join(fixture.installDir, ".env")
      await appendFile(env, "LINKSENSE_DOCKER_SOCKET_SOURCE=/run/test/docker.sock\n")
      for (const environment of [{ DOCKER_HOST: "unix:///wrong.sock" }, { DOCKER_CONTEXT: "remote" }]) {
        const result = await runCli(fixture, ["uninstall", "--purge"], { input: "purge\n", environment })
        assert.notEqual(result.status, 0)
      }
      await appendFile(path.join(fixture.installDir, "install-state.env"), "STATE_FULL_VOLUME_LABELS=1\n")
      const result = await runCli(fixture, ["uninstall", "--purge"], {
        input: "purge\n",
        environment: { DOCKER_HOST: "unix:///run/test/docker.sock" },
      })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /linksense-elasticsearch/u)
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /stop -t 60|down --remove-orphans|volume rm|network rm/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("purge requires runtime and installed edition, version and platform to agree before stopping", async () => {
    const fixture = await createFixture()
    try {
      const runtime = path.join(fixture.installDir, ".env")
      const original = await readFile(runtime, "utf8")
      for (const [line, replacement] of [
        ["LINKSENSE_EDITION=full", "LINKSENSE_EDITION=core"],
        ["LINKSENSE_VERSION=v0.2.1", "LINKSENSE_VERSION=v0.2.0"],
        ["LINKSENSE_PLATFORM=linux-amd64", "LINKSENSE_PLATFORM=linux-arm64"],
      ]) {
        await writeFile(runtime, original.replace(line, replacement))
        const result = await runCli(fixture, ["uninstall", "--purge"], { input: "purge\n" })
        assert.notEqual(result.status, 0, replacement)
        assert.match(result.stderr, /\.env/u)
      }
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /stop -t 60|down --remove-orphans|volume rm|network rm/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("a new installation refuses unlabelled replacement volumes even with matching names", async () => {
    const fixture = await createFixture({ edition: "core" })
    try {
      await appendFile(path.join(fixture.installDir, "install-state.env"), "STATE_COMMON_VOLUME_LABELS=1\n")
      for (const args of [["doctor"], ["backup", "list"], ["uninstall", "--purge"]]) {
        const result = await runCli(fixture, args, { input: "purge\n" })
        assert.notEqual(result.status, 0)
        assert.match(result.stderr, /linksense-(?:postgres|backups)/u)
      }
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /stop -t 60|down --remove-orphans|volume rm|network rm|run --/u)
      await stat(path.join(fixture.installDir, "install-state.env"))
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("a trailing slash on either trusted directory still addresses the same installation", async () => {
    const fixture = await createFixture()
    try {
      const state = path.join(fixture.installDir, "install-state.env")
      const original = await readFile(state, "utf8")
      for (const [recorded, supplied] of [["", "///"], ["/", ""]]) {
        await writeFile(state, original.replace(fixture.installDir, fixture.installDir + recorded))
        const result = await runCli(fixture, ["status", "--json"], {
          environment: { LINKSENSE_INSTALL_DIR: fixture.installDir + supplied },
        })
        assert.equal(result.status, 0, result.stderr)
        assert.equal(JSON.parse(result.stdout).ready, true)
      }
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("uninstall rejects a replaced or writable installation directory without Docker changes", async () => {
    const fixture = await createFixture()
    try {
      for (const environment of [{ MOCK_DIR_OWNER: "999" }, { MOCK_DIR_MODE: "770" }]) {
        const result = await runCli(fixture, ["uninstall"], { environment })
        assert.notEqual(result.status, 0)
      }
      const alias = path.join(fixture.directory, "linked")
      await symlink(fixture.installDir, alias)
      const state = path.join(fixture.installDir, "install-state.env")
      await writeFile(state, (await readFile(state, "utf8")).replace(fixture.installDir, alias + "/"))
      const result = await runCli(fixture, ["uninstall"], { environment: { LINKSENSE_INSTALL_DIR: alias + "/" } })
      assert.notEqual(result.status, 0)
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /stop -t 60|down --remove-orphans|volume rm/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("purge respects networks removed by Compose and does not remove any new names after confirmation", async () => {
    const fixture = await createFixture({ edition: "core" })
    try {
      const result = await runCli(fixture, ["uninstall", "--purge"], {
        input: "purge\n",
        environment: { MOCK_COMPOSE_REMOVED_NETWORKS: "true" },
      })
      assert.equal(result.status, 0, result.stderr)
      const log = await readFile(fixture.dockerLog, "utf8")
      assert.match(log, /network inspect [^\n]* 0+11/u)
      assert.doesNotMatch(log, /network rm/u)
      assert.match(log, /volume rm linksense-backups/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("a successful Docker return without removal cannot report a complete purge", async () => {
    for (const environment of [{ MOCK_LEFT_VOLUME: "linksense-postgres" }, { MOCK_LEFT_NETWORK: "true" }]) {
      const fixture = await createFixture()
      try {
        const result = await runCli(fixture, ["uninstall", "--purge"], { input: "purge\n", environment })
        assert.notEqual(result.status, 0)
        assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /volume rm linksense-backups/u)
        await stat(path.join(fixture.installDir, "install-state.env"))
      } finally {
        await fixture.cleanup()
      }
    }
  })

  cliTest("a purge deletion error leaves backup and state for recovery", async () => {
    const fixture = await createFixture()
    try {
      const result = await runCli(fixture, ["uninstall", "--purge"], {
        input: "purge\n",
        environment: { MOCK_DELETE_ERROR: "linksense-tokenizer" },
      })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /linksense-tokenizer/u)
      const log = await readFile(fixture.dockerLog, "utf8")
      assert.match(log, /volume rm linksense-tokenizer/u)
      assert.doesNotMatch(log, /volume rm linksense-backups/u)
      await stat(path.join(fixture.installDir, "install-state.env"))
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("purge removes the retained Full volumes in a converted Core state exactly once", async () => {
    const fixture = await createFixture({ edition: "core", parkedFull: true })
    try {
      const result = await runCli(fixture, ["uninstall", "--purge"], {
        input: "purge\n",
      })
      assert.equal(result.status, 0, result.stderr)
      const log = await readFile(fixture.dockerLog, "utf8")
      for (const volume of ["linksense-elasticsearch", "linksense-tokenizer"]) {
        assert.equal((log.match(new RegExp(`volume rm ${volume}\\n`, "gu")) ?? []).length, 1, log)
      }
      for (const networkId of ["11", "22", "33"]) {
        assert.match(log, new RegExp(`network rm 0+${networkId}`, "u"))
      }
      assert.doesNotMatch(log, /network rm (?:0+44|linksense-knowledge-internal)/u)
      assert.deepEqual(log.trim().split("\n").slice(-2), [
        "volume rm linksense-backups", "volume ls -q --filter name=^linksense-backups$",
      ])
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("purge refuses to delete a preserved knowledge volume still in use", async () => {
    const fixture = await createFixture({ edition: "core", parkedFull: true })
    try {
      const result = await runCli(fixture, ["uninstall", "--purge"], {
        input: "purge\n",
        environment: { MOCK_VOLUME_IN_USE: "linksense-elasticsearch" },
      })
      assert.notEqual(result.status, 0)
      const log = await readFile(fixture.dockerLog, "utf8")
      assert.match(log, /ps -aq --filter volume=linksense-elasticsearch/u)
      assert.doesNotMatch(log, /volume rm|network rm/u)
      await stat(path.join(fixture.installDir, "install-state.env"))
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("uninstall refuses to start while another installation operation holds the lock", async () => {
    const fixture = await createFixture()
    try {
      const lockDirectory = `${fixture.installDir}.install-lock`
      await mkdir(lockDirectory)
      await writeFile(path.join(lockDirectory, "owner"), `${process.pid}\nfixture\n`)
      const result = await runCli(fixture, ["uninstall", "--purge"], {
        input: "purge\n",
      })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /operation is running|lock is untrusted/u)
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /down|volume rm/u)
      await stat(path.join(fixture.installDir, "install-state.env"))
    } finally {
      await fixture.cleanup()
      await rm(`${fixture.installDir}.install-lock`, { recursive: true, force: true })
    }
  })

  cliTest("uninstall checks every target volume before deleting any data", async () => {
    const fixture = await createFixture()
    try {
      const result = await runCli(fixture, ["uninstall", "--purge"], {
        input: "purge\n",
        environment: { MOCK_VOLUME_IN_USE: "linksense-user-data" },
      })
      assert.notEqual(result.status, 0)
      const log = await readFile(fixture.dockerLog, "utf8")
      assert.doesNotMatch(log, /stop -t 60|down --remove-orphans/u)
      assert.match(log, /ps -aq --filter volume=linksense-user-data/u)
      assert.doesNotMatch(log, /volume rm/u)
      await stat(path.join(fixture.installDir, "install-state.env"))
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("uninstall rejects data volumes outside the managed release set", async () => {
    const fixture = await createFixture()
    try {
      const stateFile = path.join(fixture.installDir, "install-state.env")
      const state = await readFile(stateFile, "utf8")
      await writeFile(
        stateFile,
        state.replace(
          /^STATE_DATA_VOLUMES=.*$/mu,
          "STATE_DATA_VOLUMES=linksense-postgres,customer-data",
        ),
        { mode: 0o600 },
      )
      const result = await runCli(fixture, ["uninstall", "--purge"], {
        input: "purge\n",
      })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /invalid|unsafe/u)
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /volume rm/u)
      await stat(stateFile)
    } finally {
      await fixture.cleanup()
    }
  })

  const overview = (fixture, overrides = {}) => runCli(fixture, ["status", "--overview"], {
    environment: { LINKSENSE_MANAGER_EVENTS: "1", ...overrides },
  })

  cliTest("only manager status --overview and upgrade --check recognize the original Linux amd64 v0.1.0 identity", async () => {
    const fixture = await createFixture({ edition: "core" })
    try {
      const stateFile = path.join(fixture.installDir, "install-state.env")
      const runtimeFile = path.join(fixture.installDir, ".env")
      const pendingFile = path.join(fixture.installDir, "upgrade.pending")
      const state = [
        "STATE_FORMAT=1", "STATE_EDITION=core", "STATE_RELEASE_VERSION=v0.1.0", "STATE_RELEASE_MANIFEST_FORMAT=1",
        `STATE_MANIFEST_SHA256=${"a".repeat(64)}`, `STATE_INSTALL_DIR=${fixture.installDir}`, `STATE_ENV_FILE=${runtimeFile}`,
        "STATE_HTTP_PORT=18081", "STATE_INSTALLED_AT=2026-01-01T00:00:00Z", "",
      ].join("\n")
      const runtime = [
        "COMPOSE_PROJECT_NAME=linksense", "LINKSENSE_EDITION=core", "LINKSENSE_VERSION=v0.1.0",
        "LINKSENSE_PUBLIC_BASE_URL=http://127.0.0.1:18081", "LINKSENSE_PUBLIC_SCHEME=http", "LINKSENSE_HTTP_PORT=18081", "",
      ].join("\n")
      await writeFile(stateFile, state)
      await writeFile(runtimeFile, runtime)
      const manifest = "MANIFEST_FORMAT=2\nRELEASE_VERSION=v0.2.1\nRELEASE_EDITION_SUPPORT=core-full\nRELEASE_PLATFORMS=linux-amd64,linux-arm64\n"
      const digest = createHash("sha256").update(manifest).digest("hex")
      const check = () => runCli(fixture, ["upgrade", "--check"], {
        environment: { LINKSENSE_MANAGER_EVENTS: "1", MOCK_UPDATE_MANIFEST: manifest, MOCK_UPDATE_SHA: digest },
      })
      const identity = { version: "v0.1.0", edition: "core", http_port: 18081, public_base_url: "http://127.0.0.1:18081" }
      assert.deepEqual(JSON.parse((await overview(fixture)).stdout), { state: "legacy", ...identity })
      assert.deepEqual(JSON.parse((await check()).stdout), {
        edition: "core", version: "v0.1.0", target: "v0.2.1", manifest_sha256: digest,
      })
      for (const args of [["status", "--json"], ["upgrade", "--check"], ["start"]]) {
        assert.notEqual((await runCli(fixture, args)).status, 0)
      }
      for (const env of [{ MOCK_HOST_ARCH: "arm64" }, { MOCK_HOST_OS: "Darwin", MOCK_UID: "501" }]) {
        assert.notEqual((await overview(fixture, env)).status, 0)
      }
      for (const invalid of [state + "STATE_PLATFORM=linux-arm64\n", state.replace("FORMAT=1", "FORMAT=2"),
        state.replace("v0.1.0", "v0.1.1"), state.replace(runtimeFile, "/other/.env")]) {
        await writeFile(stateFile, invalid)
        assert.notEqual((await overview(fixture)).status, 0)
        assert.equal((await check()).stdout, "")
      }
      await writeFile(stateFile, state)
      const pending = [
        "UPGRADE_FORMAT=1", "UPGRADE_FROM_VERSION=v0.1.0", "UPGRADE_TARGET_VERSION=v0.2.1",
        "UPGRADE_EDITION=core", "UPGRADE_PLATFORM=linux-amd64", `UPGRADE_TARGET_MANIFEST_SHA256=${digest}`, "",
      ].join("\n")
      await writeFile(pendingFile, pending, { mode: 0o600 })
      assert.deepEqual(JSON.parse((await overview(fixture)).stdout), { state: "legacy-pending", ...identity })
      assert.equal((await check()).stdout, "")
      const changed = runtime.replace("v0.1.0", "v0.2.1") + "LINKSENSE_PLATFORM=linux-amd64\n"
      await writeFile(runtimeFile, changed)
      assert.deepEqual(JSON.parse((await overview(fixture)).stdout), { state: "legacy-pending", ...identity })
      assert.equal((await check()).stdout, "")
      assert.equal(await readFile(runtimeFile, "utf8"), changed)
      assert.equal(await readFile(stateFile, "utf8"), state)
      assert.equal(await readFile(pendingFile, "utf8"), pending)
      for (const invalid of [pending.replace("v0.2.1", "v0.2.2"), pending.replace("v0.1.0", "v0.1.1"),
        pending.replace("amd64", "arm64"), pending.replace("core", "full"), pending + "UPGRADE_FORMAT=1\n"]) {
        await writeFile(pendingFile, invalid)
        assert.notEqual((await overview(fixture)).status, 0)
      }
      await rm(pendingFile)
      assert.notEqual((await overview(fixture)).status, 0)
      assert.equal((await check()).stdout, "")
      assert.equal(await readFile(path.join(fixture.directory, "requests"), "utf8"), proxyPair)
      assert.equal(await readFile(fixture.dockerLog, "utf8"), "")
      assert.equal(await readFile(fixture.commandLog, "utf8"), "")
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("manager status --overview requires an owned service inventory before reporting stopped or ready", async () => {
    const fixture = await createFixture({ publicBaseUrl: "https://linksense.example" })
    try {
      const files = ["install-state.env", ".env"].map(name => path.join(fixture.installDir, name))
      const before = await Promise.all(files.map(file => readFile(file)))
      for (const [state, environment] of [
        ["ready", { MOCK_ASSERT_BINDINGS: "true" }],
        ["running", { MOCK_HEALTH_FAIL_PORT: "18081" }],
        ["running", { MOCK_SERVICE_STATE: "unhealthy" }],
        ["running", { MOCK_OVERVIEW: "mixed" }],
        ["starting", { MOCK_SERVICE_STATE: "starting" }],
        ["stopped", { MOCK_OVERVIEW: "stopped" }],
        ["retained", { MOCK_OVERVIEW: "empty" }],
        ["project-conflict", { MOCK_FOREIGN_PROJECT: "true" }],
        ["docker-context", { DOCKER_CONTEXT: "remote" }],
        ["docker-unavailable", { MOCK_OVERVIEW: "offline" }],
        ["compose-unavailable", { MOCK_OVERVIEW: "compose-missing" }],
        ["invalid-runtime", { MOCK_OVERVIEW: "config" }],
        ["inventory-unavailable", { MOCK_OVERVIEW: "ps-failed" }],
        ["inventory-unavailable", { MOCK_OVERVIEW: "inspect-failed" }],
        ["inventory-unavailable", { MOCK_OVERVIEW: "partial" }],
        ["inventory-unavailable", { MOCK_OVERVIEW: "foreign" }],
        ["inventory-unavailable", { MOCK_SERVICE_STATE: "malformed" }],
      ]) {
        const result = await overview(fixture, environment)
        assert.equal(result.status, 0, result.stderr)
        assert.deepEqual(JSON.parse(result.stdout), {
          state, version: "v0.2.1", edition: "full", http_port: 18081,
          public_base_url: "https://linksense.example",
        }, JSON.stringify(environment))
      }
      assert.deepEqual(await Promise.all(files.map(file => readFile(file))), before)
      assert.equal(await readFile(fixture.commandLog, "utf8"), "")
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /\b(up|start|stop|restart|rm|run|pull|down)\b/u)
      await rm(path.join(fixture.installDir, "compose.full.yml"))
      assert.equal(JSON.parse((await overview(fixture, { MOCK_OVERVIEW: "empty" })).stdout).state, "invalid-runtime")
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("a project name shared by dev and release reports only owned service activity", async () => {
    const fixture = await createFixture()
    try {
      const scenarios = [
        ["stopped", "project-conflict-stopped"],
        ["running", "project-conflict-running"],
        ["uncertain", "project-conflict"],
        ["failed", "inventory-unavailable"],
      ]
      for (const [inventory, expected] of scenarios) {
        const result = await overview(fixture, { MOCK_CONFLICT_INVENTORY: inventory })
        assert.equal(result.status, 0, result.stderr)
        assert.deepEqual(JSON.parse(result.stdout), {
          state: expected, edition: "full", version: "v0.2.1", http_port: 18081,
          public_base_url: "http://127.0.0.1:18081",
        })
        assert.doesNotMatch(result.stdout + result.stderr, /foreign-project-dir|dev-gateway/u)
      }
      const environment = { LINKSENSE_MANAGER_EVENTS: "1", MOCK_CONFLICT_INVENTORY: "stopped" }
      const status = await runCli(fixture, ["status", "--json"], { environment })
      assert.equal(status.status, 0, status.stderr)
      assert.equal(JSON.parse(status.stdout).ready, false)
      const doctor = await runCli(fixture, ["doctor"], { environment })
      assert.notEqual(doctor.status, 0)
      for (const action of ["start", "restart", "stop"]) {
        const result = await runCli(fixture, [action], { environment })
        assert.notEqual(result.status, 0, action)
      }
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /^compose (?!version)|\b(up|start|stop|restart|rm|run|pull|down)\b/mu)
      assert.equal(await readFile(fixture.commandLog, "utf8"), "")
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("manager status --overview never treats untrusted, interrupted or inconsistent state as a fresh installation", async () => {
    const fixture = await createFixture({ edition: "core", runtimeEdition: "full" })
    try {
      const fresh = path.join(fixture.directory, "fresh")
      assert.deepEqual(JSON.parse((await overview(fixture, { LINKSENSE_INSTALL_DIR: fresh })).stdout), { state: "fresh" })
      await symlink(fixture.installDir, fresh)
      assert.notEqual((await overview(fixture, { LINKSENSE_INSTALL_DIR: fresh })).status, 0)
      assert.equal(JSON.parse((await overview(fixture)).stdout).state, "invalid-runtime")
      const upgrade = path.join(fixture.installDir, "upgrade.pending")
      await writeFile(upgrade, "UPGRADE_EDITION=full\nUPGRADE_MIGRATION_STARTED=true\n", { mode: 0o600 })
      const pending = JSON.parse((await overview(fixture)).stdout)
      assert.equal(pending.edition, "core")
      assert.equal(pending.state, "pending")
      await rm(upgrade)
      const state = path.join(fixture.installDir, "install-state.env")
      await appendFile(state, "STATE_RELEASE_VERSION=v0.9.0\n")
      assert.notEqual((await overview(fixture)).status, 0)
      await rm(state)
      assert.notEqual((await overview(fixture)).status, 0)
      assert.equal(await readFile(fixture.dockerLog, "utf8"), "")
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("status --json and backup list expose machine-readable lifecycle state", async () => {
    const fixture = await createFixture()
    try {
      const status = await runCli(fixture, ["status", "--json"])
      assert.equal(status.status, 0, status.stderr)
      const payload = JSON.parse(status.stdout)
      assert.equal(payload.version, "v0.2.1")
      assert.equal(payload.edition, "full")
      assert.equal(payload.platform, "linux-amd64")
      assert.equal(payload.http_port, 18081)
      assert.equal(payload.public_base_url, "http://127.0.0.1:18081")
      assert.equal(payload.ready, true)

      const down = await runCli(fixture, ["status", "--json"], {
        environment: { MOCK_HEALTH_FAIL_PORT: "18081" },
      })
      assert.equal(down.status, 0, down.stderr)
      assert.equal(JSON.parse(down.stdout).ready, false)

      await appendFile(
        path.join(fixture.installDir, ".env"),
        `BUSYBOX_IMAGE=docker.io/library/busybox@sha256:${"d".repeat(64)}\n`,
      )
      const empty = await runCli(fixture, ["backup", "list"])
      assert.equal(empty.status, 0, empty.stderr)
      assert.match(empty.stdout, /No upgrade backups found/u)

      const listed = await runCli(fixture, ["backup", "list"], {
        environment: {
          MOCK_BACKUPS: [
            "linksense-preupgrade-v0.2.0-to-v0.2.1-20261201T000000Z.dump",
            "linksense-preupgrade-v0.2.1-to-v0.3.0-20261202T000000Z.dump",
          ].join("\n"),
        },
      })
      assert.equal(listed.status, 0, listed.stderr)
      assert.match(listed.stdout, /20261201T000000Z/u)
      assert.match(listed.stdout, /20261202T000000Z/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("convert validates the target, preflights, and runs the verified installed script", async () => {
    const fixture = await createFixture()
    try {
      const convertScript = [
        "#!/bin/sh",
        'printf "convert to=%s check=%s\\n" "$LINKSENSE_CONVERT_TO" "$LINKSENSE_CONVERT_CHECK" >> "$MOCK_COMMAND_LOG"',
        "",
      ].join("\n")
      const manifest = `RESOURCE_CONVERT_SHA256=${createHash("sha256").update(convertScript).digest("hex")}\n`
      await writeExecutable(path.join(fixture.installDir, "bin", "convert.sh"), convertScript)
      await writeFile(path.join(fixture.installDir, "release-manifest.env"), manifest)
      await appendFile(
        path.join(fixture.installDir, "install-state.env"),
        `STATE_MANIFEST_SHA256=${createHash("sha256").update(manifest).digest("hex")}\n`,
      )

      for (const arguments_ of [
        ["convert", "--to", "--bogus", "--to", "core", "--check"],
        ["convert", "--to", "--check", "--to", "core"],
        ["convert", "--to", "full", "--to", "core", "--check"],
      ]) {
        // Keep a write pending when argument validation closes stdin.
        const invalid = await runCli(fixture, arguments_, { input: "convert\n".padEnd(1024 * 1024) })
        assert.equal(invalid.status, 64, `${JSON.stringify(arguments_)}: ${invalid.stderr}`)
        assert.equal(invalid.stdout, "")
        assert.match(invalid.stderr, /Invalid command arguments/u)
      }
      assert.equal(await readFile(fixture.commandLog, "utf8"), "")

      const same = await runCli(fixture, ["convert", "--to", "full"])
      assert.notEqual(same.status, 0)
      assert.match(same.stderr, /already full/u)

      const check = await runCli(fixture, ["convert", "--to", "core", "--check"], {
        environment: { MOCK_CONVERT_DOWNLOAD_FAIL: "true" },
      })
      assert.equal(check.status, 0, check.stderr)
      assert.match(await readFile(fixture.commandLog, "utf8"), /convert to=core check=true/u)

      const cancelled = await runCli(fixture, ["convert", "--to", "core"], {
        input: "no\n",
      })
      assert.equal(cancelled.status, 0, cancelled.stderr)
      assert.match(cancelled.stdout, /cancelled/u)

      const actual = await runCli(fixture, ["convert", "--to", "core"], {
        input: "convert\n",
        environment: { MOCK_CONVERT_DOWNLOAD_FAIL: "true" },
      })
      assert.equal(actual.status, 0, actual.stderr)
      assert.match(await readFile(fixture.commandLog, "utf8"), /convert to=core check=false/u)
      assert.match(actual.stdout, /now core/u)

      await writeFile(path.join(fixture.installDir, "bin", "convert.sh"), `${convertScript}printf tampered\\n`)
      const tampered = await runCli(fixture, ["convert", "--to", "core", "--check"])
      assert.notEqual(tampered.status, 0)
      assert.match(tampered.stderr, /invalid|unsafe/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("a verified first-install checkpoint only permits read-only diagnostics before services exist", async () => {
    const fixture = await createFixture({ edition: "core" })
    try {
      const pending = path.join(fixture.installDir, "install.pending")
      const checkpoint = [
        "STATE_FORMAT=2", "STATE_EDITION=core", "STATE_PLATFORM=linux-amd64",
        "STATE_RELEASE_VERSION=v0.2.1", `STATE_MANIFEST_SHA256=${"a".repeat(64)}`,
        "STATE_STARTED_AT=2026-12-14T01:00:00Z", "",
      ].join("\n")
      await rm(path.join(fixture.installDir, "install-state.env"))
      await rm(path.join(fixture.installDir, "compose.core.yml"))
      await writeFile(pending, checkpoint, { mode: 0o600 })
      assert.equal(JSON.parse((await overview(fixture)).stdout).state, "pending")
      assert.equal(await readFile(fixture.dockerLog, "utf8"), "")
      const status = await runCli(fixture, ["status", "--json"])
      assert.equal(status.status, 0, status.stderr)
      assert.equal(JSON.parse(status.stdout).ready, false)
      assert.equal(JSON.parse(status.stdout).pending, true)
      const doctor = await runCli(fixture, ["doctor"])
      assert.notEqual(doctor.status, 0)
      assert.match(doctor.stderr, /install-core\.sh.*v0\.2\.1/u)
      const diagnosed = await runCli(fixture, ["diagnose", "--json"])
      assert.equal(diagnosed.status, 0, diagnosed.stderr)
      const payload = JSON.parse(diagnosed.stdout)
      assert.equal(payload.pending, true)
      assert.notEqual(payload.doctor_exit_status, 0)
      const dir = await extractArchive(payload.archive, path.join(fixture.directory, "interrupted"))
      assert.match(await readFile(path.join(dir, "doctor.txt"), "utf8"), /install-core\.sh/u)
      assert.equal(JSON.parse(await readFile(path.join(dir, "summary.json"), "utf8")).pending, true)
      for (const command of [["start"], ["uninstall"], ["repair"], ["upgrade"], ["credential"], ["doctor", "--network"]]) {
        assert.notEqual((await runCli(fixture, command)).status, 0)
      }
      assert.equal(await readFile(pending, "utf8"), checkpoint)
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /compose .* ps|pull |volume |run |up -d|down --remove-orphans/u)
      await writeFile(pending, checkpoint.replace("core", "full"))
      assert.notEqual((await runCli(fixture, ["diagnose"])).status, 0)
      await rm(pending)
      await symlink(path.join(fixture.installDir, ".env"), pending)
      assert.notEqual((await runCli(fixture, ["status", "--json"])).status, 0)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("pending conversions cannot receive a passing doctor report even with healthy HTTP and containers", async () => {
    const fixture = await createFixture({ edition: "core" })
    try {
      const pending = path.join(fixture.installDir, "upgrade.pending")
      await writeFile(pending, "UPGRADE_EDITION=full\nUPGRADE_MIGRATION_STARTED=true\n", { mode: 0o600 })
      const doctor = await runCli(fixture, ["doctor"])
      assert.notEqual(doctor.status, 0)
      assert.match(doctor.stderr, /Resume the upgrade or edition conversion/u)
      const result = await runCli(fixture, ["diagnose", "--json"])
      assert.equal(result.status, 0, result.stderr)
      const payload = JSON.parse(result.stdout)
      assert.notEqual(payload.doctor_exit_status, 0)
      const directory = await extractArchive(payload.archive, path.join(fixture.directory, "pending"))
      assert.match(await readFile(path.join(directory, "doctor.txt"), "utf8"), /Resume the upgrade or edition conversion/u)
      assert.equal(JSON.parse(await readFile(path.join(directory, "summary.json"), "utf8")).pending, true)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("status does not report ready for an unhealthy service even when local HTTP works", async () => {
    const fixture = await createFixture()
    try {
      const status = await runCli(fixture, ["status", "--json"], { environment: { MOCK_SERVICE_STATE: "unhealthy" } })
      assert.equal(status.status, 0, status.stderr)
      assert.equal(JSON.parse(status.stdout).ready, false)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("status, doctor and diagnose reject runtime edition drift even with a healthy endpoint", async () => {
    const fixture = await createFixture({ edition: "core", runtimeEdition: "full" })
    try {
      const status = await runCli(fixture, ["status", "--json"])
      assert.equal(status.status, 0, status.stderr)
      assert.equal(JSON.parse(status.stdout).ready, false)
      assert.notEqual((await runCli(fixture, ["doctor"])).status, 0)
      const diagnosis = JSON.parse((await runCli(fixture, ["diagnose", "--json"])).stdout)
      assert.notEqual(diagnosis.doctor_exit_status, 0)
      assert.equal(diagnosis.pending, false)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("legacy named user and backup volumes remain readable only with matching inventory and labels", async () => {
    const fixture = await createFixture({ edition: "core" })
    try {
      for (const file of [".env", "install-state.env"]) {
        const target = path.join(fixture.installDir, file)
        const original = await readFile(target, "utf8")
        await writeFile(target, original.replace("linksense-user-data", "custom-users").replace("linksense-backups", "custom-backups"))
      }
      for (const args of [["doctor"], ["backup", "list"]]) {
        const result = await runCli(fixture, args)
        assert.equal(result.status, 0, result.stderr)
        const conflict = await runCli(fixture, args, { environment: { MOCK_VOLUME_ROLE: "different" } })
        assert.notEqual(conflict.status, 0)
      }
      const purged = await runCli(fixture, ["uninstall", "--purge"], { input: "purge\n" })
      assert.notEqual(purged.status, 0)
      const log = await readFile(fixture.dockerLog, "utf8")
      assert.match(log, /volume,src=custom-backups,dst=\/backups,readonly/u)
      assert.doesNotMatch(log, /volume rm|down --remove-orphans/u)
      const file = path.join(fixture.installDir, "install-state.env")
      await writeFile(file, (await readFile(file, "utf8")).replace("custom-backups", "other-backups"))
      assert.notEqual((await runCli(fixture, ["backup", "list"])).status, 0)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("backup list refuses conflicting Docker contexts and active operations before mounting data", async () => {
    const fixture = await createFixture()
    try {
      await appendFile(path.join(fixture.installDir, ".env"), "LINKSENSE_DOCKER_SOCKET_SOURCE=/run/test/docker.sock\n")
      const list = environment => runCli(fixture, ["backup", "list"], { environment })
      for (const environment of [{ DOCKER_HOST: "unix:///wrong.sock" }, { DOCKER_CONTEXT: "remote" }]) {
        assert.notEqual((await list(environment)).status, 0)
      }
      await mkdir(fixture.installDir + ".install-lock")
      assert.notEqual((await list({})).status, 0)
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /run --|volume create/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("an internal volume cannot occupy the alias of a different role even with matching labels", async () => {
    const fixture = await createFixture({ edition: "core" })
    try {
      for (const file of [".env", "install-state.env"]) {
        const target = path.join(fixture.installDir, file)
        await writeFile(target, (await readFile(target, "utf8")).replace("linksense-backups", "linksense-tokenizer"))
      }
      for (const command of [["doctor"], ["backup", "list"]]) {
        const result = await runCli(fixture, command, { environment: { MOCK_TOKENIZER_AS_BACKUP: "true" } })
        assert.notEqual(result.status, 0)
      }
      assert.doesNotMatch(await readFile(fixture.dockerLog, "utf8"), /run --|volume create/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("backup list distinguishes Docker read failures from empty storage and refuses unknown volumes", async () => {
    const fixture = await createFixture()
    try {
      await appendFile(path.join(fixture.installDir, ".env"), `BUSYBOX_IMAGE=docker.io/library/busybox@sha256:${"d".repeat(64)}\n`)
      for (const environment of [
        { MOCK_RUN_ERROR: "true" },
        { MOCK_MISSING_VOLUME: "linksense-backups" },
        { MOCK_VOLUME_MANAGED_BY: "other" },
      ]) {
        await writeFile(fixture.dockerLog, "")
        const result = await runCli(fixture, ["backup", "list"], { environment })
        assert.notEqual(result.status, 0)
        assert.doesNotMatch(result.stdout, /No upgrade backups found/u)
        const log = await readFile(fixture.dockerLog, "utf8")
        if (environment.MOCK_RUN_ERROR) {
          assert.match(log, /--pull=never.*readonly,volume-nocopy/u)
          assert.match(result.stderr, /backup/i)
        } else assert.doesNotMatch(log, /run --|volume create/u)
      }
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("backup failures support all six languages and fall back to Chinese", async () => {
    const fixture = await createFixture()
    try {
      for (const [locale, message] of [
        ["zh-CN", "无法读取备份清单"],
        ["en-US", "Could not read the backup list"],
        ["es-ES", "No se pudo leer la lista"],
        ["pt-BR", "Não foi possível ler a lista"],
        ["fr-FR", "Lecture de la liste des sauvegardes impossible"],
        ["ja-JP", "バックアップ一覧を読み取れません"],
        ["und", "无法读取备份清单"],
      ]) {
        const result = await runCli(fixture, ["backup", "list"], {
          environment: { MOCK_RUN_ERROR: "true", LINKSENSE_CLI_LANGUAGE: locale },
        })
        assert.notEqual(result.status, 0)
        assert.ok(result.stderr.includes(message), result.stderr)
      }
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("backup list flags partial and corrupt dumps, and --verify reads past the directory", async () => {
    const fixture = await createFixture()
    try {
      const directory = path.join(fixture.directory, "postgres")
      await mkdir(directory)
      const name = "linksense-preupgrade-v0.2.0-to-v0.2.1-20261201T000000Z.dump"
      const file = path.join(directory, name)
      const environment = { MOCK_BACKUP_ROOT: fixture.directory }
      const list = (...flags) => runCli(fixture, ["backup", "list", ...flags], { environment })
      await writeFile(`${file}.partial`, "unfinished")
      const partial = await list()
      assert.notEqual(partial.status, 0)
      assert.match(partial.stderr, /incomplete|partial/iu)
      assert.doesNotMatch(partial.stdout, /No upgrade backups|\.partial/u)
      await rm(`${file}.partial`)
      await writeFile(file, "damaged")
      assert.notEqual((await list()).status, 0)
      await writeFile(file, "truncated")
      const quick = await list()
      assert.equal(quick.status, 0, quick.stderr)
      assert.equal(quick.stdout.trim(), name)
      assert.match(quick.stderr, /--verify/u)
      assert.notEqual((await list("--verify")).status, 0)
      await writeFile(file, "complete")
      const checked = await list("--verify")
      assert.equal(checked.status, 0, checked.stderr)
      assert.equal(checked.stdout.trim(), name)
      assert.doesNotMatch(checked.stderr, /--verify/u)
      assert.notEqual((await list("--invalid")).status, 0)
      await rm(file)
      await symlink(path.join(fixture.installDir, ".env"), file)
      assert.notEqual((await list()).status, 0)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("an interrupted edition conversion blocks stack changes and does not report ready", async () => {
    const fixture = await createFixture({ edition: "core", runtimeEdition: "full" })
    try {
      const pending = path.join(fixture.installDir, "upgrade.pending")
      const checkpoint = "UPGRADE_EDITION=full\nUPGRADE_MIGRATION_STARTED=true\n"
      await writeFile(pending, checkpoint, { mode: 0o600 })

      const status = await runCli(fixture, ["status", "--json"])
      assert.equal(status.status, 0, status.stderr)
      assert.equal(JSON.parse(status.stdout).edition, "core")
      assert.equal(JSON.parse(status.stdout).ready, false)
      const humanStatus = await runCli(fixture, ["status"])
      assert.equal(humanStatus.status, 0, humanStatus.stderr)
      assert.match(humanStatus.stdout, /Resume the upgrade or edition conversion/u)

      for (const args of [
        ["start"], ["stop"], ["restart"], ["port", "18082"], ["repair"], ["uninstall"],
      ]) {
        const result = await runCli(fixture, args)
        assert.equal(result.status, 1, args.join(" "))
        assert.match(result.stderr, /Resume the upgrade or edition conversion/u)
      }
      assert.equal(await readFile(pending, "utf8"), checkpoint)
      assert.equal(await readFile(fixture.dockerLog, "utf8"), "")
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("only a checkpoint matching the last verified release permits service management", async () => {
    const manifest = "a".repeat(64)
    for (const [scenario, ready] of [
      ["completed conversion", true],
      ["completed upgrade", true],
      ["migration not started", false],
      ["different edition", false],
      ["different platform", false],
      ["different source", false],
      ["different version", false],
      ["different manifest", false],
      ["different backup", false],
      ["malformed timestamp", false],
      ["started after success", false],
      ["runtime edition mismatch", false],
      ["unsafe runtime value", false],
      ["unrecognized field", false],
      ["duplicate field", false],
      ["symlink", false],
      ["unsafe mode", false],
      ["foreign owner", false],
    ]) {
      const fixture = await createFixture({
        manifestSha256: manifest,
        runtimeEdition: scenario === "runtime edition mismatch" ? "core" : "full",
      })
      try {
        const upgrade = scenario === "completed upgrade"
        const source = upgrade ? "v0.2.0" : "v0.2.1"
        const backup = `volume://linksense-backups/postgres/linksense-preupgrade-${source}-to-v0.2.1-20261206T000000Z.dump`
        const completed = "2026-12-06T00:01:00Z"
        const marker = {
          FORMAT: "1",
          EDITION: "full",
          PLATFORM: "linux-amd64",
          FROM_VERSION: source,
          TARGET_VERSION: "v0.2.1",
          TARGET_MANIFEST_SHA256: manifest,
          BACKUP_URI: backup,
          MIGRATION_STARTED: "true",
          STARTED_AT: "2026-12-06T00:00:00Z",
        }
        const replacement = {
          "migration not started": ["MIGRATION_STARTED", "false"],
          "different edition": ["EDITION", "core"],
          "different platform": ["PLATFORM", "linux-arm64"],
          "different source": ["FROM_VERSION", "v0.2.0"],
          "different version": ["TARGET_VERSION", "v0.2.2"],
          "different manifest": ["TARGET_MANIFEST_SHA256", "b".repeat(64)],
          "different backup": ["BACKUP_URI", backup.replace("T000000Z", "T000001Z")],
          "malformed timestamp": ["STARTED_AT", "2026-1-06T00:00:00Z"],
          "started after success": ["STARTED_AT", "2026-12-06T00:02:00Z"],
          "unrecognized field": ["UNKNOWN", "value"],
        }[scenario]
        if (replacement) marker[replacement[0]] = replacement[1]
        const checkpoint = Object.entries(marker).map(([key, value]) => `UPGRADE_${key}=${value}\n`).join("") +
          (scenario === "duplicate field" ? "UPGRADE_FORMAT=1\n" : "")
        await appendFile(path.join(fixture.installDir, "install-state.env"), [
          `STATE_LAST_SUCCESS_AT=${completed}`,
          ...(upgrade
            ? [`STATE_PREVIOUS_RELEASE_VERSION=${source}`, `STATE_LAST_UPGRADE_BACKUP_URI=${backup}`, `STATE_LAST_UPGRADE_AT=${completed}`]
            : ["STATE_PREVIOUS_EDITION=core", `STATE_LAST_CONVERSION_BACKUP_URI=${backup}`, `STATE_LAST_CONVERSION_AT=${completed}`]),
          "",
        ].join("\n"))
        if (scenario === "unsafe runtime value") {
          await appendFile(path.join(fixture.installDir, ".env"), "LINKSENSE_API_NODE_OPTIONS=invalid value\n")
        }
        const pending = path.join(fixture.installDir, "upgrade.pending")
        const target = scenario === "symlink" ? `${pending}.target` : pending
        await writeFile(target, checkpoint, { mode: 0o600 })
        if (scenario === "symlink") await symlink(target, pending)
        const result = await runCli(fixture, ["status", "--json"], { environment: { MOCK_CHECKPOINT_FILE: scenario } })
        assert.equal(result.status, 0, `${scenario}: ${result.stderr}`)
        assert.equal(JSON.parse(result.stdout).ready, ready, scenario)
        assert.equal(await readFile(pending, "utf8"), checkpoint)
        const start = await runCli(fixture, ["start"], { environment: { MOCK_CHECKPOINT_FILE: scenario } })
        assert.equal(start.status, ready ? 0 : 1, `${scenario}: ${start.stderr}`)
        assert.equal(await readFile(pending, "utf8"), checkpoint)
        if (ready) assert.match(await readFile(fixture.dockerLog, "utf8"), /up -d --remove-orphans/u)
        else assert.equal(await readFile(fixture.dockerLog, "utf8"), "", scenario)
      } finally {
        await fixture.cleanup()
      }
    }
  })

  cliTest("the purge summary and confirmation use the same fallback in a C locale", async () => {
    const fixture = await createFixture({ edition: "core" })
    try {
      const result = await runCli(fixture, ["uninstall", "--purge"], {
        input: "cancel\n", environment: { LINKSENSE_CLI_LANGUAGE: "C.UTF-8" },
      })
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /将删除目录.*linksense-postgres[\s\S]*输入 purge 确认[\s\S]*操作已取消/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("the management CLI provides a Chinese interface", async () => {
    const fixture = await createFixture()
    try {
      const menu = await runCli(fixture, [], {
        environment: { LINKSENSE_CLI_LANGUAGE: "zh-CN" },
        input: "0\n",
      })
      assert.equal(menu.status, 0, menu.stderr)
      assert.match(menu.stdout, /LinkSense 管理工具/u)
      assert.match(menu.stdout, /修改访问端口/u)
    } finally {
      await fixture.cleanup()
    }
  })

  for (const edition of ["core", "full"]) {
    cliTest(`reports initialization failures on ${edition} restart and recovers when the initializer succeeds`, async () => {
      const fixture = await createFixture({ edition })
      try {
        const failed = await runCli(fixture, ["restart"], {
          environment: { MOCK_MINIO_INIT_FAILS: "true" },
        })
        assert.notEqual(failed.status, 0, failed.stdout)
        assert.match(failed.stderr, /minio-init.*exit 1/u)
        assert.doesNotMatch(failed.stdout, /LinkSense restarted/u)

        await writeFile(fixture.dockerLog, "")
        const restarted = await runCli(fixture, ["restart"])
        assert.equal(restarted.status, 0, restarted.stderr)
        assert.match(restarted.stdout, /LinkSense restarted/u)
        const log = await readFile(fixture.dockerLog, "utf8")
        assert.match(log, /^compose .* stop -t 60\ncompose .* start$/mu)
        assert.doesNotMatch(log, /\b(?:restart -t 60|up -d)\b/u)
        assert.doesNotMatch(log, unsafeDockerCommand)
      } finally {
        await fixture.cleanup()
      }
    })
  }

  cliTest(
    "status, start, stop, restart, logs, and diagnostics use the installed Compose project",
    async () => {
      const fixture = await createFixture()
      try {
        for (const command of [
          ["status"],
          ["start"],
          ["restart"],
          ["logs", "api"],
          ["doctor"],
          ["stop"],
        ]) {
          const result = await runCli(fixture, command)
          assert.equal(
            result.status,
            0,
            `${command.join(" ")}: ${result.stderr}`,
          )
        }
        const dockerLog = await readFile(fixture.dockerLog, "utf8")
        assert.match(dockerLog, /compose .* ps --all/u)
        assert.match(dockerLog, /compose .* up -d --remove-orphans/u)
        assert.match(dockerLog, /^compose .* start$/mu)
        assert.match(dockerLog, /compose .* logs --tail 200 api/u)
        assert.match(dockerLog, /volume inspect linksense-postgres/u)
        assert.match(dockerLog, /compose .* stop -t 60/u)

        const invalidService = await runCli(fixture, ["logs", "unknown"])
        assert.notEqual(invalidService.status, 0)
        assert.match(invalidService.stderr, /Unknown LinkSense service/u)

        const invalidVolume = await runCli(fixture, ["doctor"], {
          environment: { MOCK_VOLUME_LABELS: "invalid" },
        })
        assert.notEqual(invalidVolume.status, 0)
        assert.match(
          invalidVolume.stderr,
          /trusted LinkSense data labels/u,
        )
        assert.match(invalidVolume.stderr, /\[config\]/u)
      } finally {
        await fixture.cleanup()
      }
    },
  )

  for (const saved of ["pi", null]) {
    cliTest(`start drops caller Agent selectors while preserving a legacy ${saved ?? "empty"} file`, async () => {
      const fixture = await createFixture()
      try {
        const runtimeFile = path.join(fixture.installDir, ".env")
        if (saved) await appendFile(runtimeFile, `LINKSENSE_INSTALLED_AI_HARNESS=${saved}\n`)
        const before = await readFile(runtimeFile)
        const harnessLog = path.join(fixture.directory, "started-harness")
        const result = await runCli(fixture, ["start"], {
          environment: {
            LINKSENSE_AI_HARNESS: "dsh",
            LINKSENSE_INSTALLED_AI_HARNESS: "codex",
            MOCK_COMPOSE_HARNESS_LOG: harnessLog,
          },
        })
        assert.equal(result.status, 0, result.stderr)
        assert.equal(await readFile(harnessLog, "utf8"), "unset:unset\n")
        assert.deepEqual(await readFile(runtimeFile), before)
      } finally {
        await fixture.cleanup()
      }
    })
  }

  cliTest("doctor accepts the volumes created by the installer and preserves an existing installation", async () => {
    const installer = await readFile(
      path.join(root, "deploy/release/linksense-installer.sh"),
      "utf8",
    )
    const mainPosition = installer.indexOf(
      'log_stage "Stage 1: run the read-only host preflight."',
    )
    assert.ok(mainPosition > 0)
    for (const edition of ["core", "full"]) {
      const fixture = await createFixture({ edition })
      try {
        const volumeDirectory = path.join(fixture.directory, "volumes")
        await mkdir(volumeDirectory)
        const harness = path.join(fixture.directory, "create-volumes.sh")
        await writeExecutable(
          harness,
          `${installer.slice(0, mainPosition)}create_install_volumes\n`,
        )
        const environment = {
          PATH: `${fixture.bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
          MOCK_HOST_OS: fixture.hostOs,
          MOCK_HOST_ARCH: fixture.hostArchitecture,
          MOCK_UID: fixture.mockUid,
          MOCK_DOCKER_LOG: fixture.dockerLog,
          MOCK_VOLUME_DIRECTORY: volumeDirectory,
          LINKSENSE_INSTALL_ACTION: "install",
          STATE_STARTED_AT: "2026-12-04T00:00:00Z",
          STATE_INSTALLED_AT: "2026-12-04T00:00:00Z",
          STATE_EDITION: edition,
          LINKSENSE_INSTALL_EDITION: edition,
          LINKSENSE_INSTALL_DIR: fixture.installDir,
        }
        const creation = spawnSync("/bin/sh", [harness], {
          encoding: "utf8",
          env: environment,
        })
        assert.equal(creation.status, 0, creation.stderr)
        const installation = createHash("sha256")
          .update(`${fixture.installDir}\n${environment.STATE_STARTED_AT}\n`)
          .digest("hex")
        for (const volume of [
          "linksense-postgres", "linksense-redis", "linksense-minio",
          "linksense-user-data", "linksense-backups",
          ...(edition === "full" ? ["linksense-elasticsearch", "linksense-tokenizer"] : []),
        ]) {
          const labels = await readFile(path.join(volumeDirectory, volume), "utf8")
          assert.match(labels, /^com\.linksense\.managed-by=linksense-production$/mu)
          assert.match(labels, /^com\.linksense\.persistence=critical$/mu)
          assert.ok(labels.includes(`com.linksense.role=${volume.slice("linksense-".length)}\n`))
          assert.ok(labels.includes(`com.linksense.installation=${installation}\n`))
        }
        await appendFile(path.join(fixture.installDir, "install-state.env"),
          "STATE_COMMON_VOLUME_LABELS=1\n" + (edition === "full" ? "STATE_FULL_VOLUME_LABELS=1\n" : ""))
        await writeFile(fixture.dockerLog, "")
        for (let run = 0; run < 2; run += 1) {
          const doctor = await runCli(fixture, ["doctor"], {
            environment: { MOCK_VOLUME_DIRECTORY: volumeDirectory },
          })
          assert.equal(doctor.status, 0, `${edition}: ${doctor.stderr}`)
          assert.match(doctor.stdout, /LinkSense diagnostics passed/u)
        }
        await writeExecutable(
          harness,
          `${installer.slice(0, mainPosition)}verify_existing_volumes\n`,
        )
        const existing = spawnSync("/bin/sh", [harness], {
          encoding: "utf8",
          env: environment,
        })
        assert.equal(existing.status, 0, existing.stderr)
        const cancelled = await runCli(fixture, ["uninstall", "--purge"], {
          input: "no\n",
          environment: { MOCK_VOLUME_DIRECTORY: volumeDirectory },
        })
        assert.equal(cancelled.status, 0, cancelled.stderr)
        assert.match(cancelled.stdout, /cancelled/u)
        const dockerLog = await readFile(fixture.dockerLog, "utf8")
        assert.doesNotMatch(
          dockerLog,
          /volume (?:create|rm)|prune|\b(?:up|run|stop|restart)\b/u,
        )
        assert.match(dockerLog, /compose .* ps --all/u)
      } finally {
        await fixture.cleanup()
      }
    }
  })

  cliTest("doctor rejects missing service data and invalid managed user-data or backup volumes", async () => {
    const fixture = await createFixture()
    try {
      for (const volume of [
        "linksense-postgres", "linksense-redis", "linksense-minio",
        "linksense-user-data", "linksense-backups",
        "linksense-elasticsearch", "linksense-tokenizer",
      ]) {
        const missing = await runCli(fixture, ["doctor"], {
          environment: { MOCK_MISSING_VOLUME: volume },
        })
        assert.notEqual(missing.status, 0, volume)
        assert.match(
          missing.stderr,
          new RegExp(`Persistent data volume ${volume} does not exist`, "u"),
        )
      }
      for (const volume of ["linksense-user-data", "linksense-backups"]) {
        for (const invalid of [
          { MOCK_VOLUME_LABELS: "invalid" },
          { MOCK_VOLUME_MANAGED_BY: "unrelated" },
          { MOCK_VOLUME_PERSISTENCE: "temporary" },
          { MOCK_VOLUME_ROLE: "unrelated" },
          { MOCK_VOLUME_DRIVER: "nfs" },
          { MOCK_VOLUME_OPTIONS: '{"device":"/untrusted"}' },
        ]) {
          const result = await runCli(fixture, ["doctor"], {
            environment: { MOCK_INVALID_VOLUME: volume, ...invalid },
          })
          assert.notEqual(
            result.status, 0, `${volume}: ${JSON.stringify(invalid)}`,
          )
          assert.ok(result.stderr.includes(volume), result.stderr)
          assert.match(result.stderr, /trusted LinkSense data labels/u)
          assert.match(result.stderr, /\[config\]/u)
        }
      }
      for (const environment of [{ MOCK_HEALTH_FAIL_PORT: "18081" }, { MOCK_WEB_FAIL_PORT: "18081" }]) {
        const failedHealth = await runCli(fixture, ["doctor"], { environment })
        assert.notEqual(failedHealth.status, 0)
        assert.match(failedHealth.stderr, /readiness check/u)
      }
      assert.doesNotMatch(
        await readFile(fixture.dockerLog, "utf8"),
        /volume (?:create|rm)|prune/u,
      )
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("diagnose writes a redacted support archive without copying environment secrets", async () => {
    const fixture = await createFixture({ manifestSha256: "e".repeat(64) })
    try {
      const result = await runCli(fixture, ["diagnose"])
      assert.equal(result.status, 0, result.stderr)
      const archive = archiveFrom(result.stdout)
      const entries = spawnSync("tar", ["-tzf", archive], { encoding: "utf8" })
      assert.equal(entries.status, 0, entries.stderr)
      for (const entry of [
        "metadata.txt", "docker-info.txt", "compose-version.txt",
        "compose-ps.txt", "doctor.txt", "timings.txt", "summary.json",
      ]) {
        assert.match(entries.stdout, new RegExp(`(^|/)${entry.replaceAll(".", "\\.")}$`, "mu"))
      }
      assert.doesNotMatch(entries.stdout, /logs\.txt/u)
      assert.equal((await stat(archive)).mode & 0o777, 0o600)

      const directory = await extractArchive(archive, path.join(fixture.directory, "diagnostics"))
      const metadata = await readFile(path.join(directory, "metadata.txt"), "utf8")
      assert.match(metadata, /^version=v0\.2\.1$/mu)
      assert.match(metadata, /^edition=full$/mu)
      assert.match(metadata, /^platform=linux-amd64$/mu)
      assert.match(metadata, new RegExp(`^manifest_sha256=${"e".repeat(64)}$`, "mu"))

      const summary = JSON.parse(
        await readFile(path.join(directory, "summary.json"), "utf8"),
      )
      assert.equal(summary.format, 1)
      assert.equal(summary.version, "v0.2.1")
      assert.equal(summary.edition, "full")
      assert.equal(summary.platform, "linux-amd64")
      assert.equal(summary.http_port, 18081)
      assert.equal(summary.doctor_exit_status, 0)
      assert.equal(summary.compose_ps_exit_status, 0)
      assert.equal(summary.timings_available, false)
      assert.equal(summary.logs_included, false)

      const contents = await Promise.all(
        [
          "metadata.txt", "docker-info.txt", "compose-version.txt",
          "compose-ps.txt", "doctor.txt", "timings.txt", "summary.json",
        ].map((name) => readFile(path.join(directory, name), "utf8")),
      )
      const combined = contents.join("\n")
      assert.match(combined, /\[redacted\]@proxy\.example/u)
      for (const secret of [
        "test-initialization-credential", "test-jwt-secret-value",
        "test-postgres-password", "test-minio-secret", "private-proxy-secret",
      ]) {
        assert.ok(!combined.includes(secret), secret)
      }
      for (const field of [
        "LINKSENSE_INITIALIZATION_TOKEN", "LINKSENSE_JWT_SECRET",
        "POSTGRES_PASSWORD", "MINIO_SECRET_KEY",
      ]) {
        assert.ok(!combined.includes(field), field)
      }

      const invalid = await runCli(fixture, ["diagnose", "--invalid"])
      assert.notEqual(invalid.status, 0)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("release paths with credentials are rejected before elevation or forwarding to historical tools", async () => {
    const fixture = await createFixture()
    try {
      const marker = "diagnostic-fixture-marker"
      const unsafeUrl = `https://${marker}@downloads.example/release`
      for (const uid of ["1000", "0"]) {
        const result = await runCli(fixture, ["upgrade", "--check"], {
          environment: { MOCK_UID: uid, LINKSENSE_RELEASE_BASE_URL: unsafeUrl },
        })
        assert.notEqual(result.status, 0)
        assert.match(result.stderr, /LINKSENSE_RELEASE_BASE_URL/u)
        assert.ok(!(result.stderr + result.stdout).includes(marker))
      }
      assert.equal(await readFile(fixture.sudoLog, "utf8"), "")
      const state = path.join(fixture.installDir, "install-state.env")
      const original = await readFile(state, "utf8")
      await writeFile(state, original.replace("https://downloads.example/linksense-v0.2.1", unsafeUrl))
      for (const args of [["repair"], ["convert", "--to", "core", "--check"], ["doctor", "--network"]]) {
        const result = await runCli(fixture, args)
        assert.notEqual(result.status, 0)
        assert.match(result.stderr, /LINKSENSE_RELEASE_BASE_URL/u)
        assert.ok(!(result.stderr + result.stdout).includes(marker))
      }
      assert.ok(!(await readFile(fixture.commandLog, "utf8")).includes(marker))
      const override = await runCli(fixture, ["repair"], {
        environment: { LINKSENSE_RELEASE_BASE_URL: "https://clean.example/v0.2.1" },
      })
      assert.equal(override.status, 0, override.stderr)
      const calls = await readFile(fixture.commandLog, "utf8")
      assert.match(calls, /base=https:\/\/clean\.example\/v0\.2\.1/u)
      assert.ok(!calls.includes(marker))
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("support archives expose only the release origin and scrub every raw diagnostic source", async () => {
    const fixture = await createFixture()
    try {
      const state = path.join(fixture.installDir, "install-state.env")
      const original = await readFile(state, "utf8")
      const marker = "diagnostic-fixture-marker"
      await writeFile(path.join(fixture.installDir, "install-timings.env"),
        `TIMINGS_STAGE_1_NAME=Fetch https://example.org/path?key=${marker}\n`)
      for (const [label, source, expected] of [
        ["clean", "https://downloads.example:443/linksense/release", "https://downloads.example:443"],
        ["userinfo", `https://username:${marker}@downloads.example/release`, ""],
      ]) {
        await writeFile(state, original.replace("https://downloads.example/linksense-v0.2.1", source))
        const result = await runCli(fixture, ["diagnose", "--json", "--logs"], {
          environment: { MOCK_DIAGNOSTIC_MARKER: marker },
        })
        assert.equal(result.status, 0, result.stderr)
        const directory = await extractArchive(JSON.parse(result.stdout).archive, path.join(fixture.directory, label))
        const summary = JSON.parse(await readFile(path.join(directory, "summary.json"), "utf8"))
        assert.equal(summary.release_base_url, expected)
        for (const name of ["metadata.txt", "summary.json", "doctor.txt", "docker-info.txt", "compose-version.txt", "compose-ps.txt", "timings.txt", "logs.txt"]) {
          assert.ok(!(await readFile(path.join(directory, name), "utf8")).includes(marker), name)
        }
      }
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("a failing redactor never puts raw or partially filtered text in the archive", async () => {
    const fixture = await createFixture()
    try {
      const bin = path.join(fixture.directory, "fail-filter")
      await mkdir(bin)
      await writeExecutable(path.join(bin, "sed"), `#!/bin/sh
case "$*" in
  *redacted*) cat; exit 2 ;;
esac
exec /usr/bin/sed "$@"
`)
      const result = await runCli(fixture, ["diagnose", "--logs", "--json"], {
        environment: {
          PATH: `${bin}:${fixture.bin}:/usr/bin:/bin`,
          MOCK_LOG_SECRET: "raw-marker",
          MOCK_DIAGNOSTIC_MARKER: "raw-marker",
        },
      })
      assert.equal(result.status, 0, result.stderr)
      const summary = JSON.parse(result.stdout)
      assert.equal(summary.logs_included, false)
      const directory = await extractArchive(summary.archive, path.join(fixture.directory, "filtered"))
      const files = await readdir(directory)
      assert.ok(files.includes("summary.json"))
      assert.ok(!files.includes("logs.txt"))
      for (const file of files) {
        assert.doesNotMatch(await readFile(path.join(directory, file), "utf8"), /raw-marker|private-proxy-secret/u)
      }
      assert.match(result.stderr, /redact|omit/iu)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("diagnose still creates an archive when doctor fails", async () => {
    const fixture = await createFixture()
    try {
      const result = await runCli(fixture, ["diagnose"], {
        environment: { MOCK_HEALTH_FAIL_PORT: "18081" },
      })
      assert.equal(result.status, 0, result.stderr)
      const directory = await extractArchive(
        archiveFrom(result.stdout),
        path.join(fixture.directory, "doctor-failure"),
      )
      const doctor = await readFile(path.join(directory, "doctor.txt"), "utf8")
      assert.match(doctor, /exit_status=1/u)
      assert.match(doctor, /readiness check/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("diagnose includes service logs only when --logs is explicit", async () => {
    const fixture = await createFixture()
    try {
      const result = await runCli(fixture, ["diagnose", "--logs"], {
        environment: { MOCK_LOG_SECRET: "test-log-secret" },
      })
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /Service logs were included/u)
      const directory = await extractArchive(
        archiveFrom(result.stdout),
        path.join(fixture.directory, "with-logs"),
      )
      const logs = await readFile(path.join(directory, "logs.txt"), "utf8")
      assert.match(logs, /mock logs/u)
      assert.match(logs, /INITIALIZATION_TOKEN=\[redacted\]/u)
      assert.doesNotMatch(logs, /test-log-secret/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("diagnose reports its result in the selected locale", async () => {
    const fixture = await createFixture()
    try {
      for (const [locale, expected] of [
        ["zh-CN", "诊断包已生成"],
        ["ja-JP", "診断アーカイブを作成しました"],
      ]) {
        const result = await runCli(fixture, ["diagnose"], {
          environment: { LINKSENSE_CLI_LANGUAGE: locale },
        })
        assert.equal(result.status, 0, result.stderr)
        assert.match(result.stdout, new RegExp(expected, "u"))
      }
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("diagnose --json returns a machine-readable summary and still writes the archive", async () => {
    const fixture = await createFixture()
    try {
      const result = await runCli(fixture, ["diagnose", "--json"])
      assert.equal(result.status, 0, result.stderr)
      const payload = JSON.parse(result.stdout)
      assert.match(payload.archive, /linksense-diagnostics-.*\.tar\.gz$/u)
      assert.equal(payload.version, "v0.2.1")
      assert.equal(payload.edition, "full")
      assert.equal(payload.doctor_exit_status, 0)
      assert.equal(payload.logs_included, false)
      await stat(payload.archive)

      const withLogs = await runCli(fixture, ["diagnose", "--json", "--logs"], {
        environment: { MOCK_LOG_SECRET: "test-log-secret" },
      })
      assert.equal(withLogs.status, 0, withLogs.stderr)
      const logsPayload = JSON.parse(withLogs.stdout)
      assert.equal(logsPayload.logs_included, true)
      assert.match(withLogs.stderr, /Service logs were included/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest(
    "port migration updates runtime state, recreates only API and Gateway, and keeps backups",
    async () => {
      const fixture = await createFixture()
      try {
        const result = await runCli(fixture, ["port", "19090"])
        assert.equal(result.status, 0, result.stderr)
        assert.match(result.stdout, /Port changed from 18081 to 19090/u)
        const environment = await readFile(
          path.join(fixture.installDir, ".env"),
          "utf8",
        )
        const state = await readFile(
          path.join(fixture.installDir, "install-state.env"),
          "utf8",
        )
        assert.match(environment, /^LINKSENSE_HTTP_PORT=19090$/mu)
        assert.match(
          environment,
          /^LINKSENSE_PUBLIC_BASE_URL=http:\/\/127\.0\.0\.1:19090$/mu,
        )
        assert.match(
          environment,
          /^MINIO_PUBLIC_URL=http:\/\/127\.0\.0\.1:19090$/mu,
        )
        assert.match(state, /^STATE_HTTP_PORT=19090$/mu)
        assert.match(state, /^STATE_LAST_PORT_CHANGE_AT=/mu)
        const backupRoot = path.join(fixture.installDir, "backups")
        const backupEntries = await import("node:fs/promises").then(
          ({ readdir }) => readdir(backupRoot),
        )
        assert.equal(backupEntries.length, 1)
        const dockerLog = await readFile(fixture.dockerLog, "utf8")
        const apiRecreate = dockerLog.indexOf(
          "up -d --no-deps --force-recreate api",
        )
        const apiHealth = dockerLog.indexOf("ps -q api")
        const gatewayRecreate = dockerLog.indexOf(
          "up -d --no-deps --force-recreate gateway",
        )
        assert.ok(apiRecreate >= 0)
        assert.ok(apiHealth > apiRecreate)
        assert.ok(gatewayRecreate > apiHealth)
        assert.doesNotMatch(dockerLog, unsafeDockerCommand)
      } finally {
        await fixture.cleanup()
      }
    },
  )

  cliTest(
    "port migration rejects invalid, occupied, and browser-restricted ports",
    async () => {
      const fixture = await createFixture()
      try {
        for (const port of ["0", "65536", "invalid"]) {
          const result = await runCli(fixture, ["port", port])
          assert.notEqual(result.status, 0)
          assert.match(result.stderr, /between 1 and 65535/u)
        }
        const restricted = await runCli(fixture, ["port", "10080"])
        assert.notEqual(restricted.status, 0)
        assert.match(restricted.stderr, /restricted by major browsers/u)
        const occupied = await runCli(fixture, ["port", "19090"], {
          environment: { MOCK_PORT_IN_USE: "19090" },
        })
        assert.notEqual(occupied.status, 0)
        assert.match(occupied.stderr, /already in use/u)
      } finally {
        await fixture.cleanup()
      }
    },
  )

  cliTest(
    "a failed running port migration restores the previous configuration",
    async () => {
      const fixture = await createFixture()
      try {
        const originalEnvironment = await readFile(
          path.join(fixture.installDir, ".env"),
          "utf8",
        )
        const originalState = await readFile(
          path.join(fixture.installDir, "install-state.env"),
          "utf8",
        )
        const result = await runCli(fixture, ["port", "19090"], {
          environment: { MOCK_HEALTH_FAIL_PORT: "19090" },
        })
        assert.notEqual(result.status, 0)
        assert.match(result.stderr, /previous configuration were restored/u)
        assert.equal(
          await readFile(path.join(fixture.installDir, ".env"), "utf8"),
          originalEnvironment,
        )
        assert.equal(
          await readFile(
            path.join(fixture.installDir, "install-state.env"),
            "utf8",
          ),
          originalState,
        )
      } finally {
        await fixture.cleanup()
      }
    },
  )

  cliTest(
    "port migration keeps an HTTPS reverse-proxy URL and does not start a stopped installation",
    async () => {
      const fixture = await createFixture({
        publicBaseUrl: "https://linksense.example.com",
      })
      try {
        const result = await runCli(fixture, ["port", "19090"], {
          environment: { MOCK_GATEWAY_RUNNING: "false" },
        })
        assert.equal(result.status, 0, result.stderr)
        const environment = await readFile(
          path.join(fixture.installDir, ".env"),
          "utf8",
        )
        assert.match(
          environment,
          /^LINKSENSE_PUBLIC_BASE_URL=https:\/\/linksense\.example\.com$/mu,
        )
        assert.match(
          environment,
          /^MINIO_PUBLIC_URL=https:\/\/linksense\.example\.com$/mu,
        )
        const dockerLog = await readFile(fixture.dockerLog, "utf8")
        assert.doesNotMatch(dockerLog, /force-recreate/u)
      } finally {
        await fixture.cleanup()
      }
    },
  )

  cliTest(
    "the one-time credential is shown only while initialization is pending",
    async () => {
      const fixture = await createFixture()
      try {
        const pending = await runCli(fixture, ["credential"], {
          environment: {
            MOCK_BOOTSTRAP_RESPONSE:
              '{"success":true,"data":{"initialized":false,"initialization_credential_required":true}}',
          },
        })
        assert.equal(pending.status, 0, pending.stderr)
        assert.match(pending.stdout, /test-initialization-credential/u)

        const initialized = await runCli(fixture, ["credential"], {
          environment: {
            MOCK_BOOTSTRAP_RESPONSE:
              '{"success":true,"data":{"initialized":true,"initialization_credential_required":false}}',
          },
        })
        assert.equal(initialized.status, 0, initialized.stderr)
        assert.match(initialized.stdout, /credential has expired/u)
        assert.doesNotMatch(
          initialized.stdout,
          /test-initialization-credential/u,
        )
      } finally {
        await fixture.cleanup()
      }
    },
  )

  cliTest("credential lookup fails closed on incomplete or unsuccessful bootstrap checks", async () => {
    const fixture = await createFixture()
    try {
      const pending = '{"success":true,"data":{"initialized":false,"initialization_credential_required":true}}'
      for (const [body, exit] of [
        [pending, "18"],
        [pending.slice(0, -1), "0"],
        ["<html>maintenance</html>", "0"],
        ['{"success":false,"data":{"initialized":false,"initialization_credential_required":true}}', "0"],
        ['{"success":true,"data":{"initialized":false}}', "0"],
        ['{"success":true,"data":{"initialization_credential_required":false}}', "0"],
        ['{"success":true,"data":{"initialized":true,"initialization_credential_required":true}}', "0"],
        ['{"success":true,"data":{"initialized":false,"auth":{"initialization_credential_required":true}}}', "0"],
        ['{"success":true,"data":{"initialized":false,"initialization_credential_required":true},"success":false,"extra":{}}', "0"],
        ['{"success":true,"data":{"initialized":false,"initialization_credential_required":true,"initialized":true}}', "0"],
        ['{"success":true,"data":{"initialized":false,"initialization_credential_required":"false"}}', "0"],
      ]) {
        for (const manager of ["0", "1"]) {
          const result = await runCli(fixture, ["credential"], {
            environment: { LINKSENSE_MANAGER_EVENTS: manager, MOCK_BOOTSTRAP_RESPONSE: body, MOCK_BOOTSTRAP_EXIT: exit },
          })
          assert.notEqual(result.status, 0, body)
          assert.equal(result.stdout, "")
          assert.match(result.stderr, /system initialization status could not be read/u)
          assert.doesNotMatch(result.stderr, /test-initialization-credential/u)
        }
      }
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest(
    "manager credential lookup returns bounded JSON only while initialization is pending",
    async () => {
      const fixture = await createFixture()
      try {
        const token = "a".repeat(64)
        const envPath = path.join(fixture.installDir, ".env")
        await writeFile(
          envPath,
          (await readFile(envPath, "utf8")).replace(
            "LINKSENSE_INITIALIZATION_TOKEN=test-initialization-credential",
            `LINKSENSE_INITIALIZATION_TOKEN=${token}`,
          ),
        )
        await chmod(envPath, 0o600)

        const pending = await runCli(fixture, ["credential"], {
          environment: {
            LINKSENSE_MANAGER_EVENTS: "1",
            MOCK_BOOTSTRAP_RESPONSE:
              '{"success":true,"data":{"initialized":false,"initialization_credential_required":true}}',
          },
        })
        assert.equal(pending.status, 0, pending.stderr)
        assert.deepEqual(JSON.parse(pending.stdout), {
          status: "pending",
          credential: token,
        })
        assert.doesNotMatch(
          pending.stdout,
          /Warning|One-time initialization credential/u,
        )

        for (const data of [
          { initialized: false, initial_setup_required: false, initialization_credential_required: true, auth: { password: { status: "available" } } },
          { initialization_credential_required: true, organization_display_name: "LinkSense", initialized: false },
          { auth: { password: { status: "available" } }, organization_display_name: 'Team "{East}"', initialized: false, initialization_credential_required: true },
        ]) {
          const current = await runCli(fixture, ["credential"], {
            environment: {
              LINKSENSE_MANAGER_EVENTS: "1",
              MOCK_BOOTSTRAP_RESPONSE: JSON.stringify({ success: true, data, request_id: "req-test" }, null, 2),
            },
          })
          assert.equal(current.status, 0, current.stderr)
          assert.deepEqual(JSON.parse(current.stdout), { status: "pending", credential: token })
        }

        const expired = await runCli(fixture, ["credential"], {
          environment: {
            LINKSENSE_MANAGER_EVENTS: "1",
            MOCK_BOOTSTRAP_RESPONSE:
              '{"success":true,"data":{"initialized":true,"initialization_credential_required":false}}',
          },
        })
        assert.equal(expired.status, 0, expired.stderr)
        assert.deepEqual(JSON.parse(expired.stdout), { status: "expired" })
        assert.doesNotMatch(expired.stdout, new RegExp(token))

        const notRequired = await runCli(fixture, ["credential"], {
          environment: {
            LINKSENSE_MANAGER_EVENTS: "1",
            MOCK_BOOTSTRAP_RESPONSE:
              '{"success":true,"data":{"initialized":false,"initialization_credential_required":false}}',
          },
        })
        assert.equal(notRequired.status, 0, notRequired.stderr)
        assert.deepEqual(JSON.parse(notRequired.stdout), {
          status: "not_required",
        })

        await writeFile(
          envPath,
          (await readFile(envPath, "utf8")).replace(
            `LINKSENSE_INITIALIZATION_TOKEN=${token}`,
            "LINKSENSE_INITIALIZATION_TOKEN=not-hex",
          ),
        )
        await chmod(envPath, 0o600)
        const invalid = await runCli(fixture, ["credential"], {
          environment: {
            LINKSENSE_MANAGER_EVENTS: "1",
            MOCK_BOOTSTRAP_RESPONSE:
              '{"success":true,"data":{"initialized":false,"initialization_credential_required":true}}',
          },
        })
        assert.notEqual(invalid.status, 0)
        assert.equal(invalid.stdout, "")
        assert.doesNotMatch(invalid.stderr, /not-hex/u)
      } finally {
        await fixture.cleanup()
      }
    },
  )

  cliTest(
    "repair and upgrade invoke only the trusted scripts from the installation",
    async () => {
      const fixture = await createFixture()
      try {
        const repair = await runCli(fixture, ["repair"])
        assert.equal(repair.status, 0, repair.stderr)
        const upgrade = await runCli(fixture, ["upgrade", "v0.3.0"])
        assert.equal(upgrade.status, 0, upgrade.stderr)
        const commandLog = await readFile(fixture.commandLog, "utf8")
        assert.match(
          commandLog,
          new RegExp(
            `repair install=${escapeRegularExpression(fixture.installDir)} base=https://downloads\\.example/linksense-v0\\.2\\.1`,
            "u",
          ),
        )
        assert.match(
          commandLog,
          new RegExp(
            `upgrade install=${escapeRegularExpression(fixture.installDir)} version=v0\\.3\\.0`,
            "u",
          ),
        )
      } finally {
        await fixture.cleanup()
      }
    },
  )

  cliTest("legacy start converges managed World env idempotently and runs World initialization", async () => {
    const fixture = await createFixture()
    try {
      await writeFile(
        path.join(fixture.installDir, "compose.common.yml"),
        "services:\n  world-db-init:\n    image: example/postgres\n  world-init:\n    image: example/runner\n",
      )
      const start = await runCli(fixture, ["start"], { environment: { MOCK_WORLD_SERVICES: "true" } })
      assert.equal(start.status, 0, start.stderr)

      const envFile = path.join(fixture.installDir, ".env")
      const envText = await readFile(envFile, "utf8")
      const env = parseDotEnv(envText)
      assert.equal(env.WORKFLOW_POSTGRES_MANAGED, "true")
      assert.match(env.WORKFLOW_POSTGRES_PASSWORD, /^[0-9a-f]{64}$/u)
      assert.equal(env.WORKFLOW_POSTGRES_URL, `postgresql://linksense_world:${env.WORKFLOW_POSTGRES_PASSWORD}@postgres:5432/linksense_world`)
      const keys = JSON.parse(env.WORKFLOW_POSTGRES_ENCRYPTION_KEYS)
      assert.equal(Array.isArray(keys), true)
      assert.equal(keys.length, 1)
      assert.equal(keys[0].id, "world-v1")
      assert.ok(typeof keys[0].key === "string" && keys[0].key.length >= 40)
      assert.equal(env.LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID, "linksense-harness-v1")
      assert.equal(env.POSTGRES_PASSWORD, "test-postgres-password")
      assert.equal(env.LINKSENSE_HTTP_PORT, "18081")
      assert.equal((await stat(envFile)).mode & 0o777, 0o600)

      const dockerLog = await readFile(fixture.dockerLog, "utf8")
      assert.match(dockerLog, /compose .*--profile world run --rm world-db-init/u)
      assert.match(dockerLog, /compose .*--profile world run --rm world-init/u)

      await runCli(fixture, ["start"], { environment: { MOCK_WORLD_SERVICES: "true" } })
      const second = parseDotEnv(await readFile(envFile, "utf8"))
      assert.equal(second.WORKFLOW_POSTGRES_PASSWORD, env.WORKFLOW_POSTGRES_PASSWORD)
      assert.equal(second.WORKFLOW_POSTGRES_URL, env.WORKFLOW_POSTGRES_URL)
      assert.equal(second.WORKFLOW_POSTGRES_ENCRYPTION_KEYS, env.WORKFLOW_POSTGRES_ENCRYPTION_KEYS)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("legacy restart recreates services when World env is added and uses restart afterwards", async () => {
    const fixture = await createFixture()
    try {
      await writeFile(
        path.join(fixture.installDir, "compose.common.yml"),
        "services:\n  world-db-init:\n    image: example/postgres\n  world-init:\n    image: example/runner\n",
      )
      const first = await runCli(fixture, ["restart"], { environment: { MOCK_WORLD_SERVICES: "true" } })
      assert.equal(first.status, 0, first.stderr)
      const firstLog = await readFile(fixture.dockerLog, "utf8")
      assert.match(firstLog, /up -d --remove-orphans/u)
      assert.doesNotMatch(firstLog, /^compose .* start$/mu)
      assert.match(firstLog, /--profile world run --rm world-db-init/u)

      await writeFile(fixture.dockerLog, "")
      const second = await runCli(fixture, ["restart"], { environment: { MOCK_WORLD_SERVICES: "true" } })
      assert.equal(second.status, 0, second.stderr)
      const secondLog = await readFile(fixture.dockerLog, "utf8")
      assert.match(secondLog, /^compose .* start$/mu)
      assert.doesNotMatch(secondLog, /up -d --remove-orphans/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("explicit World opt-out and external World URL are never overwritten by CLI convergence", async () => {
    const optOut = await createFixture()
    try {
      await writeFile(
        path.join(optOut.installDir, "compose.common.yml"),
        "services:\n  world-db-init:\n    image: example/postgres\n  world-init:\n    image: example/runner\n",
      )
      const envFile = path.join(optOut.installDir, ".env")
      await appendFile(envFile, "WORKFLOW_POSTGRES_MANAGED=false\n")
      const started = await runCli(optOut, ["start"], { environment: { MOCK_WORLD_SERVICES: "true" } })
      assert.equal(started.status, 0, started.stderr)
      await runCli(optOut, ["restart"], { environment: { MOCK_WORLD_SERVICES: "true" } })
      const env = parseDotEnv(await readFile(envFile, "utf8"))
      assert.equal(env.WORKFLOW_POSTGRES_MANAGED, "false")
      assert.equal(env.WORKFLOW_POSTGRES_URL, undefined)
      assert.equal(env.WORKFLOW_POSTGRES_ENCRYPTION_KEYS, undefined)
      assert.equal(env.WORKFLOW_POSTGRES_PASSWORD, undefined)
      assert.doesNotMatch(await readFile(optOut.dockerLog, "utf8"), /--profile world run/u)
    } finally {
      await optOut.cleanup()
    }

    const external = await createFixture()
    try {
      await writeFile(
        path.join(external.installDir, "compose.common.yml"),
        "services:\n  world-db-init:\n    image: example/postgres\n  world-init:\n    image: example/runner\n",
      )
      const externalUrl = "postgresql://external_user:ext-pass@db.example.com:5432/external_world"
      const externalKeys = '[{"id":"ext-1","from":"2026-01-01T00:00:00Z","key":"external-key-material-0123456789abcdef"}]'
      const envFile = path.join(external.installDir, ".env")
      await appendFile(envFile, `WORKFLOW_POSTGRES_URL=${externalUrl}\nWORKFLOW_POSTGRES_ENCRYPTION_KEYS=${externalKeys}\n`)
      const restarted = await runCli(external, ["restart"], { environment: { MOCK_WORLD_SERVICES: "true" } })
      assert.equal(restarted.status, 0, restarted.stderr)
      const env = parseDotEnv(await readFile(envFile, "utf8"))
      assert.equal(env.WORKFLOW_POSTGRES_URL, externalUrl)
      assert.equal(env.WORKFLOW_POSTGRES_ENCRYPTION_KEYS, externalKeys)
      assert.equal(env.WORKFLOW_POSTGRES_PASSWORD, undefined)
      assert.equal(env.WORKFLOW_POSTGRES_MANAGED, undefined)
      const log = await readFile(external.dockerLog, "utf8")
      assert.match(log, /^compose .* start$/mu)
      assert.doesNotMatch(log, /up -d --remove-orphans/u)
    } finally {
      await external.cleanup()
    }
  })

  cliTest("new CLI converges managed World env when an older upgrade script omits it", async () => {
    const fixture = await createFixture()
    try {
      await writeFile(
        path.join(fixture.installDir, "compose.common.yml"),
        "services:\n  world-db-init:\n    image: example/postgres\n  world-init:\n    image: example/runner\n",
      )
      // Simulate an older bundled bin/upgrade.sh replacing .env from its legacy template.
      await writeExecutable(
        path.join(fixture.installDir, "bin", "upgrade.sh"),
        '#!/bin/sh\nprintf "LINKSENSE_HTTP_PORT=18081\\nCOMPOSE_PROJECT_NAME=linksense\\n" > "$LINKSENSE_INSTALL_DIR/.env"\nchmod 0600 "$LINKSENSE_INSTALL_DIR/.env"\n',
      )
      const upgraded = await runCli(fixture, ["upgrade", "v0.3.0"], { environment: { MOCK_WORLD_SERVICES: "true" } })
      assert.equal(upgraded.status, 0, upgraded.stderr)
      const env = parseDotEnv(await readFile(path.join(fixture.installDir, ".env"), "utf8"))
      assert.equal(env.WORKFLOW_POSTGRES_MANAGED, "true")
      assert.ok(env.WORKFLOW_POSTGRES_URL.startsWith("postgresql://linksense_world:"))
      assert.ok(env.WORKFLOW_POSTGRES_ENCRYPTION_KEYS.startsWith("[{"))
      assert.match(await readFile(fixture.dockerLog, "utf8"), /up -d --remove-orphans/u)
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest(
    "Linux users are elevated through sudo while macOS rejects root execution",
    async () => {
      const linux = await createFixture({ mockUid: "1000" })
      try {
        const result = await runCli(linux, ["version"], {
          environment: {
            LINKSENSE_RELEASE_BASE_URL:
              "https://downloads.example/linksense-v0.3.0",
            MOCK_SUDO_EXIT: "73",
            LINKSENSE_TELEMETRY_DISABLED: "true",
            https_proxy: "http://user:private-proxy-value@proxy.example:8080",
          },
        })
        assert.equal(result.status, 73)
        const sudoLog = await readFile(linux.sudoLog, "utf8")
        assert.match(sudoLog, /--preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,all_proxy,NO_PROXY,no_proxy/u)
        assert.doesNotMatch(sudoLog, /(?:^|\s)-E(?:\s|$)/u)
        assert.doesNotMatch(sudoLog, /private-proxy-value/u)
        assert.match(sudoLog, /LINKSENSE_INSTALL_DIR=/u)
        assert.doesNotMatch(sudoLog, /LINKSENSE_TELEMETRY/u)
        assert.doesNotMatch(sudoLog, /LINKSENSE_UPDATE_CHECK_DISABLED=\s/u)
        assert.match(
          sudoLog,
          /LINKSENSE_RELEASE_BASE_URL=https:\/\/downloads\.example\/linksense-v0\.3\.0/u,
        )
        assert.match(sudoLog, /linksense-cli\.sh version/u)
      } finally {
        await linux.cleanup()
      }

      const mac = await createFixture({
        hostOs: "Darwin",
        hostArchitecture: "arm64",
        mockUid: "0",
        statePlatform: "linux-arm64",
      })
      try {
        const result = await runCli(mac, ["version"])
        assert.notEqual(result.status, 0)
        assert.match(result.stderr, /without sudo/u)
      } finally {
        await mac.cleanup()
      }
    },
  )
})

async function createFixture(overrides = {}) {
  // Keep option-like text in the path so command checks cannot match substrings.
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-cli-v-"))
  const installDir = path.join(directory, "install")
  const bin = commandDirectory
  const dockerLog = path.join(directory, "docker.log")
  const commandLog = path.join(directory, "command.log")
  const sudoLog = path.join(directory, "sudo.log")
  const hostOs = overrides.hostOs ?? "Linux"
  const hostArchitecture = overrides.hostArchitecture ?? "x86_64"
  const statePlatform = overrides.statePlatform ?? "linux-amd64"
  const mockUid = overrides.mockUid ?? "0"
  const publicBaseUrl = overrides.publicBaseUrl ?? "http://127.0.0.1:18081"
  const edition = overrides.edition ?? "full"
  const dataVolumes = [
    "linksense-postgres", "linksense-redis", "linksense-minio",
    "linksense-user-data", "linksense-backups",
    ...(edition === "full" || overrides.parkedFull ? ["linksense-elasticsearch", "linksense-tokenizer"] : []),
  ]
  await mkdir(path.join(installDir, "bin"), { recursive: true })
  await writeFile(
    path.join(installDir, "install-state.env"),
    [
      "STATE_FORMAT=2",
      `STATE_EDITION=${edition}`,
      `STATE_PLATFORM=${statePlatform}`,
      "STATE_RELEASE_VERSION=v0.2.1",
      `STATE_INSTALL_DIR=${installDir}`,
      ...(overrides.manifestSha256
        ? [`STATE_MANIFEST_SHA256=${overrides.manifestSha256}`]
        : []),
      `STATE_INSTALLED_AT=${overrides.installedAt ?? "2026-12-04T00:00:00Z"}`,
      "STATE_HTTP_PORT=18081",
      "STATE_RELEASE_BASE_URL=https://downloads.example/linksense-v0.2.1",
      `STATE_DATA_VOLUMES=${dataVolumes.join(",")}`,
      `STATE_NETWORKS=linksense-internal,linksense-worker-control,linksense-worker-egress${edition === "full" ? ",linksense-knowledge-internal" : ""}`,
      "",
    ].join("\n"),
    { mode: 0o600 },
  )
  await writeFile(
    path.join(installDir, ".env"),
    [
      "LINKSENSE_HTTP_PORT=18081",
      `LINKSENSE_PUBLIC_BASE_URL=${publicBaseUrl}`,
      `MINIO_PUBLIC_URL=${publicBaseUrl}`,
      "LINKSENSE_INITIALIZATION_TOKEN=test-initialization-credential",
      "LINKSENSE_JWT_SECRET=test-jwt-secret-value",
      "POSTGRES_PASSWORD=test-postgres-password",
      `POSTGRES_IMAGE=docker.io/library/postgres@sha256:${"e".repeat(64)}`,
      "MINIO_SECRET_KEY=test-minio-secret",
      "COMPOSE_PROJECT_NAME=linksense",
      `LINKSENSE_EDITION=${overrides.runtimeEdition ?? edition}`,
      `LINKSENSE_PLATFORM=${statePlatform}`,
      "LINKSENSE_VERSION=v0.2.1",
      "LINKSENSE_POSTGRES_VOLUME=linksense-postgres",
      "LINKSENSE_REDIS_VOLUME=linksense-redis",
      "LINKSENSE_MINIO_VOLUME=linksense-minio",
      "LINKSENSE_INTERNAL_NETWORK=linksense-internal",
      "LINKSENSE_WORKER_CONTROL_NETWORK=linksense-worker-control",
      "LINKSENSE_WORKER_EGRESS_NETWORK=linksense-worker-egress",
      ...(edition === "full" || overrides.parkedFull ? [
        "LINKSENSE_ELASTICSEARCH_VOLUME=linksense-elasticsearch",
        "LINKSENSE_TOKENIZER_VOLUME=linksense-tokenizer",
        "LINKSENSE_KNOWLEDGE_NETWORK=linksense-knowledge-internal",
      ] : []),
      "LINKSENSE_USER_DATA_VOLUME=linksense-user-data",
      "LINKSENSE_BACKUP_VOLUME=linksense-backups",
      "",
    ].join("\n"),
    { mode: 0o600 },
  )
  await writeFile(
    path.join(installDir, "compose.common.yml"),
    'services:\n  gateway:\n    ports:\n      - "0.0.0.0:${LINKSENSE_HTTP_PORT:?required}:80"\n',
  )
  await writeFile(path.join(installDir, `compose.${edition}.yml`), "services: {}\n")
  await writeExecutable(
    path.join(installDir, "bin", "repair-full.sh"),
    '#!/bin/sh\nprintf "repair install=%s base=%s\\n" "${LINKSENSE_INSTALL_DIR:-}" "${LINKSENSE_RELEASE_BASE_URL:-}" >> "$MOCK_COMMAND_LOG"\n',
  )
  await writeExecutable(
    path.join(installDir, "bin", "upgrade.sh"),
    '#!/bin/sh\nprintf "upgrade install=%s version=%s\\n" "${LINKSENSE_INSTALL_DIR:-}" "${LINKSENSE_VERSION:-}" >> "$MOCK_COMMAND_LOG"\n',
  )
  await writeFile(dockerLog, "")
  await writeFile(commandLog, "")
  await writeFile(sudoLog, "")

  return {
    bin,
    commandLog,
    directory,
    dockerLog,
    hostArchitecture,
    hostOs,
    installDir,
    mockUid,
    sudoLog,
    cleanup: () => rm(directory, { recursive: true, force: true }),
  }
}

function runCli(fixture, arguments_, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("sh", [cliPath, ...arguments_], {
      cwd: fixture.directory,
      timeout: options.onPrompt ? 15000 : undefined,
      env: {
        PATH: `${fixture.bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        HOME: fixture.directory,
        LANG: "en_US.UTF-8",
        LINKSENSE_CLI_LANGUAGE: "en-US",
        LINKSENSE_CLI_WAIT_ATTEMPTS: "1",
        LINKSENSE_CLI_WAIT_INTERVAL_SECONDS: "0",
        LINKSENSE_INSTALL_DIR: fixture.installDir,
        LINKSENSE_IMAGE_MIRROR: "off",
        LINKSENSE_PROXY_HINT: "off",
        MOCK_DOCKER_LOG: fixture.dockerLog,
        MOCK_COMMAND_LOG: fixture.commandLog,
        MOCK_HOST_ARCH: fixture.hostArchitecture,
        MOCK_HOST_OS: fixture.hostOs,
        MOCK_SUDO_LOG: fixture.sudoLog,
        MOCK_UID: fixture.mockUid,
        ...options.environment,
      },
      stdio: "pipe",
    })
    let stdout = ""
    let stderr = ""
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    let prompted = false
    child.stdout.on("data", (chunk) => {
      stdout += chunk
      if (options.onPrompt && !prompted && stdout.includes("Type purge")) {
        prompted = true
        options.onPrompt().then(() => child.stdin.end(options.input), error => {
          child.stdin.end()
          reject(error)
        })
      }
    })
    child.stderr.on("data", (chunk) => {
      stderr += chunk
    })
    child.stdin.on("error", (error) => {
      if (error.code !== "EPIPE") reject(error)
    })
    child.once("error", reject)
    child.once("close", (status, signal) => {
      resolve({ status, signal, stdout, stderr })
    })
    if (!options.onPrompt) child.stdin.end(options.input)
  })
}

async function writeExecutable(file, source) {
  const helpers = await readFile(path.join(root, "deploy/release/linksense-host.sh"), "utf8")
  source = source.replace('. "$(dirname "$0")/linksense-host.sh"', () => helpers)
  await writeFile(file, source, { mode: 0o755 })
  await chmod(file, 0o755)
}

function archiveFrom(output) {
  const match = output.match(/(\/[^\s]+\.tar\.gz)/u)
  assert.ok(match, output)
  return match[1]
}

async function extractArchive(archive, directory) {
  await mkdir(directory, { recursive: true })
  const result = spawnSync("tar", ["-xzf", archive, "-C", directory], {
    encoding: "utf8",
  })
  assert.equal(result.status, 0, result.stderr)
  return directory
}

function escapeRegularExpression(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
}

function parseDotEnv(text) {
  const entries = text.split(/\r?\n/u)
    .filter(line => line && !line.startsWith("#"))
    .map(line => {
      const index = line.indexOf("=")
      assert.ok(index > 0, `Invalid .env line: ${line}`)
      return [line.slice(0, index), line.slice(index + 1)]
    })
  const keys = entries.map(([key]) => key)
  assert.equal(new Set(keys).size, keys.length, "Duplicate keys in .env")
  return Object.fromEntries(entries)
}

async function createCommandStubs(bin) {
  const networkManifest = `IMAGE_BUSYBOX=docker.io/library/busybox@sha256:${"a".repeat(64)}\nIMAGE_LINKSENSE_API=ghcr.io/lingx-ai/linksense-api@sha256:${"b".repeat(64)}\nIMAGE_GATEWAY=ghcr.io/lingx-ai/linksense-gateway@sha256:${"c".repeat(64)}\n`
  const networkChecksum = createHash("sha256").update(networkManifest).digest("hex")
  await writeExecutable(
    path.join(bin, "uname"),
    '#!/bin/sh\ncase "$1" in -s) printf "%s\\n" "$MOCK_HOST_OS" ;; -m) printf "%s\\n" "$MOCK_HOST_ARCH" ;; *) exit 1 ;; esac\n',
  )
  await writeExecutable(
    path.join(bin, "id"),
    '#!/bin/sh\n[ "$1" = -u ] && printf "%s\\n" "$MOCK_UID"\n',
  )
  await writeExecutable(
    path.join(bin, "open"),
    '#!/bin/sh\nprintf "open %s\\n" "$1" >> "$MOCK_COMMAND_LOG"\n',
  )
  await writeExecutable(
    path.join(bin, "stat"),
    `#!/bin/sh
case "$1:$2" in
  -c:%u|-f:%u)
    case "$3:\${MOCK_CHECKPOINT_FILE:-}" in
      */upgrade.pending:foreign\\ owner) printf '99999\\n' ;;
      */install:*) printf '%s\\n' "\${MOCK_DIR_OWNER:-$MOCK_UID}" ;;
      *) printf "%s\\n" "$MOCK_UID" ;;
    esac ;;
  -c:%a|-f:%Lp)
    case "$3:\${MOCK_CHECKPOINT_FILE:-}" in
      */upgrade.pending:unsafe\\ mode) printf '644\\n' ;;
      */install:*) printf '%s\\n' "\${MOCK_DIR_MODE:-700}" ;;
      *) printf '600\\n' ;;
    esac ;;
  -c:%d:%i|-f:%d:%i)
    if [ -f "$HOME/directory" ]; then echo 1:2; else echo 1:1; fi ;;
  *) exit 1 ;;
esac
`,
  )
  await writeExecutable(
    path.join(bin, "sudo"),
    '#!/bin/sh\nprintf "%s\\n" "$*" >> "$MOCK_SUDO_LOG"\nexit "${MOCK_SUDO_EXIT:-0}"\n',
  )
  await writeExecutable(
    path.join(bin, "ss"),
    '#!/bin/sh\ncase "$*" in *":$MOCK_PORT_IN_USE"*) [ -n "${MOCK_PORT_IN_USE:-}" ] && printf "LISTEN mock\\n" ;; esac\n',
  )
  await writeExecutable(path.join(bin, "sleep"), "#!/bin/sh\nexit 0\n")
  await writeExecutable(path.join(bin, "script"), `#!/bin/sh
while [ "$1" != -c ]; do shift; done
exec /bin/sh -c "$2"
`)
  await writeExecutable(
    path.join(bin, "curl"),
    `#!/bin/sh
url=
target=/dev/stdout
http1=false
while [ "$#" -gt 0 ]; do
  case "$1" in
    --http1.1) http1=true; shift ;;
    --max-time) max_time=$2; shift 2 ;;
    --max-redirs) max_redirs=$2; shift 2 ;;
    -o) target=$2; shift 2 ;;
    *) url=$1; shift ;;
  esac
done
if [ -n "\${MOCK_UPDATE_MANIFEST:-}" ]; then
  printf '%s\\n' "$url" >> "$HOME/requests"
  [ "\${MOCK_HTTP2_ERROR:-false}" != true ] || [ "$http1" = true ] || exit 92
  [ "\${MOCK_NETWORK_OK:-true}" = true ] || exit 28
  case "$url" in
    https://linksense.org/releases/latest/download/*)
      [ "$max_time" -le 5 ] && [ "$max_redirs" = 0 ] || exit 22
      if [ "\${MOCK_CANCEL_LOOKUP:-}" = true ]; then rm "$LINKSENSE_MANAGER_LOOKUP_FILE"; exit 28; fi
      [ "\${MOCK_PROXY_TIMEOUT:-}" != "\${url##*/}" ] || exit 28
      MOCK_UPDATE_MANIFEST=\${MOCK_PROXY_MANIFEST-$MOCK_UPDATE_MANIFEST}
      MOCK_UPDATE_SHA=\${MOCK_PROXY_SHA-$MOCK_UPDATE_SHA} ;;
    *) [ "$max_time" -ge 10 ] || exit 28 ;;
  esac
  case "$url" in
    */release-manifest.env) printf '%s' "$MOCK_UPDATE_MANIFEST" > "$target" ;;
    */release-manifest.env.sha256) printf '%s  release-manifest.env\\n' "$MOCK_UPDATE_SHA" > "$target" ;;
    *) exit 22 ;;
  esac
  exit
fi
case "$url" in
  */api/v1/system/bootstrap)
    if [ -n "\${MOCK_BOOTSTRAP_RESPONSE:-}" ]; then printf '%s\\n' "$MOCK_BOOTSTRAP_RESPONSE"
    else printf '%s\\n' '{"success":true,"data":{"initialized":false,"initialization_credential_required":true}}'; fi
    exit "\${MOCK_BOOTSTRAP_EXIT:-0}" ;;
  *:\${MOCK_HEALTH_FAIL_PORT:-none}/api/v1/system/health/ready) exit 22 ;;
  */api/v1/system/health/ready) printf '%s\\n' '{"success":true,"data":{"status":"available"}}' ;;
  *:\${MOCK_WEB_FAIL_PORT:-none}/) exit 22 ;;
  http://127.0.0.1:*/) printf '%s\\n' '<html>fixture</html>' ;;
  */releases/latest/download/release-manifest.env) [ "\${MOCK_NETWORK_OK:-true}" = true ] && printf 'RELEASE_VERSION=%s\\n' "\${MOCK_LATEST_VERSION:-v0.2.1}" ;;
  */convert.sh)
    [ "\${MOCK_CONVERT_DOWNLOAD_FAIL:-false}" = false ] || exit 22
    printf '%s\\n' '#!/bin/sh' 'printf "convert to=%s check=%s\\n" "$LINKSENSE_CONVERT_TO" "$LINKSENSE_CONVERT_CHECK" >> "$MOCK_COMMAND_LOG"' > "$target" ;;
  */release-manifest.env.sha256) [ "\${MOCK_NETWORK_OK:-}" = true ] && printf '%s\\n' '${networkChecksum}  release-manifest.env' > "$target" ;;
  */release-manifest.env) [ "\${MOCK_NETWORK_OK:-}" = true ] && printf '%s' '${networkManifest}' > "$target" ;;
  *) exit 22 ;;
esac
`,
  )
  await writeExecutable(path.join(bin, "pg_restore"), `#!/bin/sh
case "$1:$(cat "$2")" in
  --list:complete|--list:truncated|--file=/dev/null:complete) exit 0 ;;
  *) exit 1 ;;
esac
`)
  await writeExecutable(
    path.join(bin, "docker"),
    `#!/bin/sh
printf '%s\\n' "$*" >> "$MOCK_DOCKER_LOG"
if [ "$1" = compose ] && [ "\${MOCK_ASSERT_BINDINGS:-}" = true ] && [ "$2" != version ]; then
  test "$COMPOSE_PROJECT_NAME" = linksense && test "$DOCKER_HOST" = unix:///run/test/docker.sock || exit 65
fi
if [ "$1" = compose ] && [ "\${MOCK_ASSERT_NO_OVERRIDES:-}" = true ] && [ "$2" != version ]; then
  test -z "\${DATABASE_URL:-}\${POSTGRES_IMAGE:-}\${LINKSENSE_JWT_SECRET:-}" || exit 66
fi
case "$1:$2" in
  pull:ghcr.io/*|pull:stale.example/*) [ "\${MOCK_GHCR_BLOCKED:-}" != true ]; exit $? ;;
  pull:*) exit 0 ;;
  image:inspect) grep -Fqx "pull $3" "$MOCK_DOCKER_LOG"; exit $? ;;
  image:ls)
    [ "$3:$4:$5:$6" = "--digests:--no-trunc:--format:{{.Repository}}@{{.Digest}}" ] || exit 64
    [ "$MOCK_IMAGE_ERROR" != list ] || exit 1
    [ "$MOCK_IMAGE_ERROR" != recheck ] || ! grep -q '^image rm ' "$MOCK_DOCKER_LOG" || exit 1
    while IFS= read -r ref; do
      repo=\${ref%@*}
      name=\${repo#docker.io/library/}
      [ "$7" = "$name" ] || [ "$7" = "$repo" ] || continue
      if [ "$ref" = "$MOCK_ABSENT_IMAGE" ]; then printf '%s@<none>\\n' "$name"; continue; fi
      if [ "$MOCK_IMAGE_ERROR" != retained ] && grep -Fqx "image rm --no-prune $ref" "$MOCK_DOCKER_LOG"; then continue; fi
      printf '%s@%s\\n' "$name" "\${ref##*@}"
    done < "$HOME/images" || exit 1
    exit 0 ;;
  image:rm)
    [ "$#" = 4 ] && [ "$3" = --no-prune ] && grep -Fqx "$4" "$HOME/images" || exit 64
    [ "$MOCK_IMAGE_ERROR" != remove ] || exit 1
    exit 0 ;;
  info:*)
    [ "$MOCK_OVERVIEW" != offline ] || exit 1
    if [ -z "\${3:-}" ]; then
      printf 'Server Version: mock\\n'
      printf 'Http Proxy: http://proxy-user:private-proxy-secret@proxy.example:8080\\n'
      exit 0
    fi
    case "$3" in '{{.MemoryLimit}}'|'{{.PidsLimit}}'|'{{.CPUCfsQuota}}'|'{{.CPUCfsPeriod}}') printf true ;; esac
    exit 0 ;;
  compose:version)
    [ "$MOCK_OVERVIEW" != compose-missing ] || exit 1
    printf '2.40.3\\n'
    [ -z "\${MOCK_DIAGNOSTIC_MARKER:-}" ] || printf 'https://files.example/pkg?signature=%s\\n' "$MOCK_DIAGNOSTIC_MARKER"
    exit 0 ;;
  context:inspect)
    if [ "\${DOCKER_CONTEXT:-}" = remote ]; then echo tcp://remote.example:2376; else echo unix:///run/test/docker.sock; fi
    exit 0 ;;
  network:ls)
    case "$5" in id=*) [ "$MOCK_LEFT_NETWORK" != true ] || echo still-present; exit 0 ;; esac
    if [ "\${MOCK_COMPOSE_REMOVED_NETWORKS:-}" = true ] && grep -q 'down --remove-orphans' "$MOCK_DOCKER_LOG"; then exit 0; fi
    [ "\${MOCK_NETWORK_LS_ERROR:-}" != true ] || exit 1
    case "$*" in
      *'^linksense-internal$'*)
        if [ -f "$HOME/network" ] || { [ "\${MOCK_NETWORK_CHANGED:-}" = true ] && grep -q 'down --remove-orphans' "$MOCK_DOCKER_LOG"; }; then printf '%064d\\n' 55
        else printf '%064d\\n' 11; fi ;;
      *'^linksense-worker-control$'*) printf '%064d\\n' 22 ;;
      *'^linksense-worker-egress$'*) printf '%064d\\n' 33 ;;
      *'^linksense-knowledge-internal$'*) printf '%064d\\n' 44 ;;
      *) exit 64 ;;
    esac
    exit 0 ;;
  network:inspect)
    for argument in "$@"; do network=$argument; done
    case "$network" in
      *11|*55) network=linksense-internal ;;
      *22) network=linksense-worker-control ;;
      *33) network=linksense-worker-egress ;;
      *44) network=linksense-knowledge-internal ;;
      *) exit 64 ;;
    esac
    [ "$network" != "\${MOCK_NETWORK_INSPECT_ERROR:-}" ] || exit 1
    role=\${network#linksense-}
    [ "$role" != internal ] || role=default
    printf '%s:%s:%s\\n' "$network" "\${MOCK_NETWORK_PROJECT:-linksense}" "$role"
    exit 0 ;;
  ps:*)
    case "$4" in
      ancestor=*)
        [ "$2:$3" = "-aq:--filter" ] && [ "$MOCK_IMAGE_ERROR" != users ] || exit 1
        if [ "$4" = "ancestor=$MOCK_SHARED_IMAGE" ]; then echo stopped-foreign-container; fi
        exit 0 ;;
    esac
    if grep -q 'down --remove-orphans' "$MOCK_DOCKER_LOG"; then
      case "$4" in
        label=com.linksense.runner.managed=true) [ "$MOCK_WORKER_LEFT" != true ] || echo leftover-worker ;;
        label=com.docker.compose.project=linksense) [ "$MOCK_PROJECT_LEFT" != true ] || echo leftover-service ;;
      esac
    fi
    if [ "$2:$4:$5" = '--all:label=com.docker.compose.project=linksense:--filter' ]; then
      [ "$6" = "label=com.docker.compose.project.working_dir=$LINKSENSE_INSTALL_DIR" ] || exit 1
      case "$MOCK_CONFLICT_INVENTORY" in
        stopped) printf '%s:exited\\n%s:exited\\n' "$LINKSENSE_INSTALL_DIR" "$LINKSENSE_INSTALL_DIR" ;;
        running) printf '%s:running\\n%s:exited\\n' "$LINKSENSE_INSTALL_DIR" "$LINKSENSE_INSTALL_DIR" ;;
        uncertain) printf '/foreign-project-dir:running\\n' ;;
      esac
      exit 0
    fi
    if [ "$2:$4" = '--all:label=com.docker.compose.project=linksense' ] &&
      [ -n "\${MOCK_CONFLICT_INVENTORY:-}" ]; then
      printf 'foreign-id:/foreign-project-dir\\nrelease-gateway-id:%s\\nrelease-init-id:%s\\n' "$LINKSENSE_INSTALL_DIR" "$LINKSENSE_INSTALL_DIR"
      [ "$MOCK_CONFLICT_INVENTORY" != failed ] || exit 1
      exit 0
    fi
    if [ "$2:$4" = '--all:label=com.docker.compose.project=linksense' ] &&
      { test -f "$HOME/project" || test "\${MOCK_FOREIGN_PROJECT:-}" = true; }; then
      printf 'foreign-id:/foreign-project-dir\\n'
      exit 0
    fi
    if [ "$4" = 'label=com.docker.compose.project=linksense' ] &&
      { test -f "$HOME/project" || test "\${MOCK_FOREIGN_PROJECT:-}" = true; }; then
      echo foreign-container
      exit 0
    fi
    if [ -n "\${MOCK_RACE_VOLUME:-}" ] && grep -q 'down --remove-orphans' "$MOCK_DOCKER_LOG"; then
      MOCK_VOLUME_IN_USE=$MOCK_RACE_VOLUME
    fi
    case "$*" in
      *"--filter network=\${MOCK_NETWORK_IN_USE:-none}"*) printf 'foreign-container\\n' ;;
      *"--filter volume=\${MOCK_OWN_VOLUME:-none}"*) grep -q 'down --remove-orphans' "$MOCK_DOCKER_LOG" || printf 'own-container\\n' ;;
      *"--filter volume=$MOCK_VOLUME_IN_USE"*) [ -n "\${MOCK_VOLUME_IN_USE:-}" ] && printf 'foreign-container\\n' ;;
      *"publish=$MOCK_PORT_IN_USE"*) [ -n "\${MOCK_PORT_IN_USE:-}" ] && printf 'occupied\\n' ;;
    esac
    exit 0
    ;;
  inspect:*)
    case "$*" in
      *StartedAt*)
        shift 3
        for id do
          project=linksense
          running=true
          case "$MOCK_OVERVIEW:$id" in
            stopped:*|mixed:web-id) running=false ;;
            partial:web-id) continue ;;
            foreign:web-id) project=other ;;
          esac
          printf '%s %s %s started 0 %s false %s\\n' "$project" "\${id%-id}" "$id" "$running" "\${MOCK_SERVICE_STATE:-healthy}"
        done
        [ "$MOCK_OVERVIEW" != inspect-failed ] || exit 1 ;;
      *"project.working_dir"*own-container*) printf 'linksense:%s::\\n' "$LINKSENSE_INSTALL_DIR" ;;
      *"project.working_dir"*) printf 'other:/elsewhere::\\n' ;;
      *State.Health*) printf '%s\\n' "\${MOCK_SERVICE_STATE:-healthy}" ;;
      *State.Running*) printf '%s\\n' "\${MOCK_GATEWAY_RUNNING:-true}" ;;
      *runner.managed*) printf 'true\\n' ;;
      *runner.instance*) printf 'mock-instance\\n' ;;
    esac
    exit 0
    ;;
  volume:ls)
    case "$5" in name=*) [ -z "$MOCK_LEFT_VOLUME" ] || echo "$MOCK_LEFT_VOLUME"; exit 0 ;; esac
    if [ -n "\${MOCK_TELEMETRY_OWNER:-}" ] && [ "\${MOCK_MISSING_VOLUME:-}" != linksense-telemetry ]; then echo linksense-telemetry; fi
    if [ -n "\${MOCK_VOLUME_DIRECTORY:-}" ]; then ls -1 "$MOCK_VOLUME_DIRECTORY"; else
      printf '%s\\n' linksense-postgres linksense-redis linksense-minio linksense-user-data linksense-backups linksense-elasticsearch linksense-tokenizer
    fi
    exit 0 ;;
  volume:inspect)
    case "$4" in
      *CreatedAt*)
        shift 4
        for name do
          if [ -f "$HOME/volume" ]; then echo "$name:2026-12-15T00:00:00Z"
          else echo "$name:2026-12-14T00:00:00Z"; fi
        done
        exit 0 ;;
    esac
    for argument in "$@"; do volume=$argument; done
    if [ "$volume" = "\${MOCK_INSPECT_ERROR:-}" ]; then echo 'context deadline exceeded' >&2; exit 1; fi
    if [ "$volume" = "\${MOCK_INSPECT_AFTER_ERROR:-}" ] && grep -q 'down --remove-orphans' "$MOCK_DOCKER_LOG"; then exit 1; fi
    [ "$volume" != "\${MOCK_MISSING_VOLUME:-}" ] || exit 1
    if [ -n "\${MOCK_VOLUME_DIRECTORY:-}" ]; then
      file=$MOCK_VOLUME_DIRECTORY/$volume
      [ -f "$file" ] || exit 1
      [ "$3" = --format ] || exit 0
      case "$4" in
        *'{{.Name}}:'*)
          awk -F= -v name="$volume" '
            { fields[$1]=$2 }
            END {
              printf "%s:%s:%s:",name,fields["driver"],fields["options"]
              if (fields["com.linksense.managed-by"]) printf "%s:%s:%s:%s::",fields["com.linksense.managed-by"],fields["com.linksense.persistence"],fields["com.linksense.role"],fields["com.linksense.installation"]
              print ""
            }' "$file"
          exit 0 ;;
        '{{.Driver}}') key=driver ;;
        '{{json .Options}}') key=options ;;
        *com.linksense.managed-by*) key=com.linksense.managed-by ;;
        *com.linksense.persistence*) key=com.linksense.persistence ;;
        *com.linksense.role*) key=com.linksense.role ;;
        *) exit 64 ;;
      esac
      awk -F= -v key="$key" '$1 == key { print $2 }' "$file"
      exit 0
    fi
    [ "$3" = --format ] || exit 0
    if [ "$volume" = linksense-tokenizer ] && [ "\${MOCK_TOKENIZER_AS_BACKUP:-}" = true ]; then
      printf '%s:local:null:linksense-production:critical:backups:::\\n' "$volume"
      exit 0
    fi
    case "$volume" in
      linksense-telemetry)
        printf '%s:local:null:linksense-production:critical:telemetry:%s:linksense:telemetry-data\\n' "$volume" "$MOCK_TELEMETRY_OWNER"
        exit 0 ;;
      linksense-user-data|custom-users) role=user-data ;;
      linksense-backups|custom-backups) role=backups ;;
      *)
        case "$4" in
          *'{{.Name}}:'*)
            if [ "$volume" = "\${MOCK_FOREIGN_VOLUME:-}" ]; then printf '%s:local:null:someone-else:critical:store:::\\n' "$volume"
            else printf '%s:local:null:\\n' "$volume"; fi ;;
        esac
        exit 0 ;;
    esac
    if [ -n "\${MOCK_INVALID_VOLUME:-}" ] && [ "$MOCK_INVALID_VOLUME" != "$volume" ]; then
      MOCK_VOLUME_LABELS=valid
      MOCK_VOLUME_MANAGED_BY=linksense-production
      MOCK_VOLUME_PERSISTENCE=critical
      MOCK_VOLUME_ROLE=$role
      MOCK_VOLUME_DRIVER=local
      MOCK_VOLUME_OPTIONS=null
    fi
    case "$4" in
      *'{{.Name}}:'*)
        printf '%s:%s:%s:' "$volume" "\${MOCK_VOLUME_DRIVER:-local}" "\${MOCK_VOLUME_OPTIONS:-null}"
        if [ "\${MOCK_VOLUME_LABELS:-valid}" = valid ]; then
          printf '%s:%s:%s:::' "\${MOCK_VOLUME_MANAGED_BY:-linksense-production}" "\${MOCK_VOLUME_PERSISTENCE:-critical}" "\${MOCK_VOLUME_ROLE:-$role}"
        fi
        printf '\\n' ;;
      '{{.Driver}}') printf '%s\\n' "\${MOCK_VOLUME_DRIVER:-local}" ;;
      '{{json .Options}}') printf '%s\\n' "\${MOCK_VOLUME_OPTIONS:-null}" ;;
      *com.linksense.role*) printf '%s\\n' "\${MOCK_VOLUME_ROLE:-$role}" ;;
      *com.linksense.managed-by*)
        [ "\${MOCK_VOLUME_LABELS:-valid}" = valid ] && printf '%s\\n' "\${MOCK_VOLUME_MANAGED_BY:-linksense-production}"
        ;;
      *com.linksense.persistence*)
        [ "\${MOCK_VOLUME_LABELS:-valid}" = valid ] && printf '%s\\n' "\${MOCK_VOLUME_PERSISTENCE:-critical}"
        ;;
    esac
    exit 0
    ;;
  volume:create)
    [ -n "\${MOCK_VOLUME_DIRECTORY:-}" ] || exit 64
    for argument in "$@"; do volume=$argument; done
    file=$MOCK_VOLUME_DIRECTORY/$volume
    printf 'driver=local\\noptions=null\\n' > "$file"
    shift 2
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --label) printf '%s\\n' "$2" >> "$file"; shift 2 ;;
        --driver) shift 2 ;;
        *) shift ;;
      esac
    done
    exit 0
    ;;
  volume:rm)
    for argument in "$@"; do volume=$argument; done
    [ "$volume" != "\${MOCK_DELETE_ERROR:-}" ] || exit 1
    [ "$volume" != "\${MOCK_VOLUME_IN_USE:-}" ] || exit 1
    exit 0
    ;;
  run:*)
    [ "\${MOCK_RUN_ERROR:-false}" != true ] || exit 125
    if [ -n "\${MOCK_BACKUP_ROOT:-}" ]; then
      for argument in "$@"; do
        case "$argument" in *"cd /backups"*) script=$argument ;; esac
      done
      script=$(printf '%s\\n' "$script" | sed 's|cd /backups|cd "$MOCK_BACKUP_ROOT"|')
      exec sh -ec "$script" sh "$argument"
    fi
    [ -z "\${MOCK_BACKUPS:-}" ] || printf '%s\\n' "$MOCK_BACKUPS"
    exit 0 ;;
esac
case "$*" in
  *" start")
    if [ "\${MOCK_MINIO_INIT_FAILS:-}" = true ]; then
      printf '%s\\n' 'Dependency minio-init did not complete successfully: exit 1' >&2
      exit 1
    fi
    ;;
  *"up -d --remove-orphans"*)
    if [ -n "\${MOCK_COMPOSE_HARNESS_LOG:-}" ]; then
      printf '%s:%s\\n' "\${LINKSENSE_AI_HARNESS-unset}" "\${LINKSENSE_INSTALLED_AI_HARNESS-unset}" > "$MOCK_COMPOSE_HARNESS_LOG"
    fi
    ;;
  *"config --quiet"*) [ "$MOCK_OVERVIEW" != config ] || exit 1 ;;
  *"config --services"*)
    if [ "\${MOCK_WORLD_SERVICES:-}" = true ]; then printf '%s\\n' api web runner gateway postgres redis minio world-db-init world-init
    else printf '%s\\n' api web runner gateway postgres redis minio; fi ;;
  *"ps -q gateway"*) printf 'gateway-id\\n' ;;
  *"ps -q api"*) printf 'api-id\\n' ;;
  *"ps -q "*) printf 'service-id\\n' ;;
  *"ps --all -q "*)
    case "$MOCK_OVERVIEW" in empty) exit 0 ;; ps-failed) echo web-id; exit 1 ;; esac
    ids=false
    for service do
      if [ "$ids" = true ]; then echo "$service-id"; fi
      if [ "$service" = -q ]; then ids=true; fi
    done ;;
  *"ps --all"*)
    printf 'mock compose status\\n'
    [ -z "\${MOCK_DIAGNOSTIC_MARKER:-}" ] || printf 'Authorization: Bearer %s\\n' "$MOCK_DIAGNOSTIC_MARKER" ;;
  *"logs "*)
    printf 'mock logs\\n'
    if [ -n "\${MOCK_DIAGNOSTIC_MARKER:-}" ]; then
      printf 'Authorization: Bearer %s\\n' "$MOCK_DIAGNOSTIC_MARKER"
      printf 'LINKSENSE_CREDENTIAL_MASTER_KEY=%s\\n' "$MOCK_DIAGNOSTIC_MARKER"
      printf 'Cookie: session=%s\\n' "$MOCK_DIAGNOSTIC_MARKER"
      printf '{"accessToken":"%s"}\\n' "$MOCK_DIAGNOSTIC_MARKER"
      printf 'Bearer %s\\n' "$MOCK_DIAGNOSTIC_MARKER"
      printf '{"token":"%s"}\\n' "$MOCK_DIAGNOSTIC_MARKER"
      printf '{"password": "several words including %s"}\\n' "$MOCK_DIAGNOSTIC_MARKER"
      printf 'https://u:%s@files.example/path?sig=%s\\n' "$MOCK_DIAGNOSTIC_MARKER" "$MOCK_DIAGNOSTIC_MARKER"
    fi
    [ -z "\${MOCK_LOG_SECRET:-}" ] || printf 'LINKSENSE_INITIALIZATION_TOKEN=%s\\n' "$MOCK_LOG_SECRET"
    ;;
esac
exit 0
`,
  )
}
