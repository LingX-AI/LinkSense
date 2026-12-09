import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { after, before, describe, test } from "node:test"

const root = path.resolve(import.meta.dirname, "..")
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
          "backup list",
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
      assert.match(result.stdout, /Removed LinkSense services/u)
      await assert.rejects(
        stat(path.join(purged.installDir, "install-state.env")),
        { code: "ENOENT" },
      )
    } finally {
      await purged.cleanup()
    }
  })

  cliTest("purge removes knowledge volumes and networks left outside a converted Core state", async () => {
    const fixture = await createFixture({ edition: "core" })
    try {
      const result = await runCli(fixture, ["uninstall", "--purge"], {
        input: "purge\n",
      })
      assert.equal(result.status, 0, result.stderr)
      const log = await readFile(fixture.dockerLog, "utf8")
      for (const volume of ["linksense-elasticsearch", "linksense-tokenizer"]) {
        assert.equal((log.match(new RegExp(`volume rm ${volume}\\n`, "gu")) ?? []).length, 1, log)
      }
      for (const network of [
        "linksense-internal",
        "linksense-worker-control",
        "linksense-worker-egress",
        "linksense-knowledge-internal",
      ]) {
        assert.match(log, new RegExp(`network rm ${network}`, "u"))
      }
    } finally {
      await fixture.cleanup()
    }
  })

  cliTest("purge refuses to delete a preserved knowledge volume still in use", async () => {
    const fixture = await createFixture({ edition: "core" })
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
      assert.match(log, /stop -t 60 api runner/u)
      assert.match(log, /label=com\.linksense\.runner\.managed=true/u)
      assert.match(log, /down --remove-orphans/u)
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

  cliTest("an interrupted edition conversion blocks stack changes and does not report ready", async () => {
    const fixture = await createFixture({ edition: "core" })
    try {
      const pending = path.join(fixture.installDir, "upgrade.pending")
      const checkpoint = "UPGRADE_EDITION=full\nUPGRADE_MIGRATION_STARTED=true\n"
      await writeFile(pending, checkpoint, { mode: 0o600 })
      await appendFile(path.join(fixture.installDir, ".env"), "LINKSENSE_EDITION=full\n")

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
      const fixture = await createFixture({ manifestSha256: manifest })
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
        await appendFile(path.join(fixture.installDir, ".env"), [
          `LINKSENSE_EDITION=${scenario === "runtime edition mismatch" ? "core" : "full"}`,
          "LINKSENSE_VERSION=v0.2.1",
          "LINKSENSE_PLATFORM=linux-amd64",
          ...(scenario === "unsafe runtime value" ? ["LINKSENSE_API_NODE_OPTIONS=invalid value"] : []),
          "",
        ].join("\n"))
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
        assert.match(dockerLog, /compose .* restart -t 60/u)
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

  for (const [saved, override, expected] of [["pi", "dsh", "pi"], [null, "pi", "codex"]]) {
    cliTest(`start keeps ${saved ?? "legacy Codex"} when the shell selects ${override}`, async () => {
      const fixture = await createFixture()
      try {
        const runtimeFile = path.join(fixture.installDir, ".env")
        if (saved) await appendFile(runtimeFile, `LINKSENSE_INSTALLED_AI_HARNESS=${saved}\n`)
        const before = await readFile(runtimeFile)
        const harnessLog = path.join(fixture.directory, "started-harness")
        const result = await runCli(fixture, ["start"], {
          environment: { LINKSENSE_INSTALLED_AI_HARNESS: override, MOCK_COMPOSE_HARNESS_LOG: harnessLog },
        })
        assert.equal(result.status, 0, result.stderr)
        assert.equal(await readFile(harnessLog, "utf8"), `${expected}\n`)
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
          LINKSENSE_INSTALL_EDITION: edition,
          LINKSENSE_INSTALL_DIR: fixture.installDir,
        }
        const creation = spawnSync("/bin/sh", [harness], {
          encoding: "utf8",
          env: environment,
        })
        assert.equal(creation.status, 0, creation.stderr)
        for (const volume of [
          "linksense-postgres", "linksense-redis", "linksense-minio",
        ]) {
          assert.doesNotMatch(
            await readFile(path.join(volumeDirectory, volume), "utf8"),
            /com\.linksense\.managed-by/u,
          )
        }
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
            https_proxy: "http://user:private-proxy-value@proxy.example:8080",
          },
        })
        assert.equal(result.status, 73)
        const sudoLog = await readFile(linux.sudoLog, "utf8")
        assert.match(sudoLog, /--preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,all_proxy,NO_PROXY,no_proxy/u)
        assert.doesNotMatch(sudoLog, /(?:^|\s)-E(?:\s|$)/u)
        assert.doesNotMatch(sudoLog, /private-proxy-value/u)
        assert.match(sudoLog, /LINKSENSE_INSTALL_DIR=/u)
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
    ...(edition === "full" ? ["linksense-elasticsearch", "linksense-tokenizer"] : []),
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
      "MINIO_SECRET_KEY=test-minio-secret",
      "LINKSENSE_WORKER_CONTROL_NETWORK=linksense-worker-control",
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
    child.stdin.end(options.input)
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
      *) printf "%s\\n" "$MOCK_UID" ;;
    esac ;;
  -c:%a|-f:%Lp)
    case "$3:\${MOCK_CHECKPOINT_FILE:-}" in
      */upgrade.pending:unsafe\\ mode) printf '644\\n' ;;
      *) printf '600\\n' ;;
    esac ;;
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
while [ "$#" -gt 0 ]; do
  case "$1" in -o) target=$2; shift 2 ;; *) url=$1; shift ;; esac
done
case "$url" in
  */api/v1/system/bootstrap) printf '%s\\n' "\${MOCK_BOOTSTRAP_RESPONSE:-{\\"success\\":true,\\"data\\":{\\"initialized\\":false,\\"initialization_credential_required\\":true}}}" ;;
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
  await writeExecutable(
    path.join(bin, "docker"),
    `#!/bin/sh
printf '%s\\n' "$*" >> "$MOCK_DOCKER_LOG"
case "$1:$2" in
  pull:ghcr.io/*|pull:stale.example/*) [ "\${MOCK_GHCR_BLOCKED:-}" != true ]; exit $? ;;
  pull:*) exit 0 ;;
  image:inspect) grep -Fqx "pull $3" "$MOCK_DOCKER_LOG"; exit $? ;;
  info:*)
    if [ -z "\${3:-}" ]; then
      printf 'Server Version: mock\\n'
      printf 'Http Proxy: http://proxy-user:private-proxy-secret@proxy.example:8080\\n'
      exit 0
    fi
    case "$3" in '{{.MemoryLimit}}'|'{{.PidsLimit}}'|'{{.CPUCfsQuota}}'|'{{.CPUCfsPeriod}}') printf true ;; esac
    exit 0 ;;
  compose:version) printf '2.40.3\\n'; exit 0 ;;
  ps:*)
    case "$*" in
      *"--filter volume=$MOCK_VOLUME_IN_USE"*) [ -n "\${MOCK_VOLUME_IN_USE:-}" ] && printf 'foreign-container\\n' ;;
      *"publish=$MOCK_PORT_IN_USE"*) [ -n "\${MOCK_PORT_IN_USE:-}" ] && printf 'occupied\\n' ;;
    esac
    exit 0
    ;;
  inspect:*)
    case "$*" in
      *StartedAt*) printf 'mock-id started 0 true false healthy\\n' ;;
      *State.Health*) printf '%s\\n' "\${MOCK_SERVICE_STATE:-healthy}" ;;
      *State.Running*) printf '%s\\n' "\${MOCK_GATEWAY_RUNNING:-true}" ;;
      *runner.managed*) printf 'true\\n' ;;
      *runner.instance*) printf 'mock-instance\\n' ;;
    esac
    exit 0
    ;;
  volume:inspect)
    for argument in "$@"; do volume=$argument; done
    [ "$volume" != "\${MOCK_MISSING_VOLUME:-}" ] || exit 1
    if [ -n "\${MOCK_VOLUME_DIRECTORY:-}" ]; then
      file=$MOCK_VOLUME_DIRECTORY/$volume
      [ -f "$file" ] || exit 1
      [ "$3" = --format ] || exit 0
      case "$4" in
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
    case "$volume" in linksense-user-data) role=user-data ;; linksense-backups) role=backups ;; *) exit 0 ;; esac
    if [ -n "\${MOCK_INVALID_VOLUME:-}" ] && [ "$MOCK_INVALID_VOLUME" != "$volume" ]; then
      MOCK_VOLUME_LABELS=valid
      MOCK_VOLUME_MANAGED_BY=linksense-production
      MOCK_VOLUME_PERSISTENCE=critical
      MOCK_VOLUME_ROLE=$role
      MOCK_VOLUME_DRIVER=local
      MOCK_VOLUME_OPTIONS=null
    fi
    case "$4" in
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
    [ "$volume" != "\${MOCK_VOLUME_IN_USE:-}" ] || exit 1
    exit 0
    ;;
  run:*) [ -n "\${MOCK_BACKUPS:-}" ] && printf '%s\\n' "$MOCK_BACKUPS"; exit 0 ;;
esac
case "$*" in
  *"up -d --remove-orphans"*)
    if [ -n "\${MOCK_COMPOSE_HARNESS_LOG:-}" ]; then
      while [ "$#" -gt 1 ] && [ "$1" != --env-file ]; do shift; done
      [ "$1" = --env-file ] || exit 64
      saved_harness=$(awk -F= '$1 == "LINKSENSE_INSTALLED_AI_HARNESS" { print $2; exit }' "$2")
      effective_harness=\${LINKSENSE_INSTALLED_AI_HARNESS-$saved_harness}
      printf '%s\\n' "\${effective_harness:-codex}" > "$MOCK_COMPOSE_HARNESS_LOG"
    fi
    ;;
  *"config --services"*) printf '%s\\n' api web runner gateway postgres redis minio ;;
  *"ps -q gateway"*) printf 'gateway-id\\n' ;;
  *"ps -q api"*) printf 'api-id\\n' ;;
  *"ps -q "*) printf 'service-id\\n' ;;
  *"ps --all"*) printf 'mock compose status\\n' ;;
  *"logs "*)
    printf 'mock logs\\n'
    [ -z "\${MOCK_LOG_SECRET:-}" ] || printf 'LINKSENSE_INITIALIZATION_TOKEN=%s\\n' "$MOCK_LOG_SECRET"
    ;;
esac
exit 0
`,
  )
}
