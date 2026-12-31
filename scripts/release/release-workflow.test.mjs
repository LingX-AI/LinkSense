import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { createRequire } from "node:module"
import { installerTestFiles } from "../installer/installer-platform-tests.mjs"

const root = path.resolve(import.meta.dirname, "../..")
const workflow = readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8")
const { parse } = createRequire(new URL("../../apps/api/package.json", import.meta.url))("yaml")

test("PR and release runner budgets leave room for main and macOS", () => {
  const readWorkflow = name => parse(readFileSync(path.join(root, ".github/workflows", name + ".yml"), "utf8"))
  const ci = readWorkflow("ci")
  const security = readWorkflow("security")
  const platforms = readWorkflow("installer-platforms")
  const dependencies = readWorkflow("dependency-actions-smoke")
  const requirePrQueue = (job, group) => {
    assert.equal(job.concurrency.queue, "max")
    assert.match(job.concurrency.group, /github\.event_name == 'pull_request'/u)
    assert.ok(job.concurrency.group.includes("'" + group + "'"), job.concurrency.group)
    assert.match(job.concurrency.group, /github\.run_id/u)
  }
  for (const source of [ci, security, platforms, dependencies]) {
    assert.equal(source.concurrency["cancel-in-progress"], true)
  }
  requirePrQueue(ci.jobs.static, "linksense-pr-static")
  requirePrQueue(ci.jobs.backend_unit, "linksense-pr-backend")
  requirePrQueue(ci.jobs.verify, "linksense-pr-static")
  assert.deepEqual(ci.jobs.web_pr_unit.concurrency, { group: "linksense-pr-web-control", queue: "max" })
  assert.deepEqual(ci.jobs.web_pr_shards.concurrency, {
    group: "${{ contains(fromJSON('[0,3]'), strategy.job-index) && 'linksense-pr-web-control'\n    || format('linksense-pr-web-{0}', contains(fromJSON('[1,4]'), strategy.job-index)) }}",
    queue: "max",
  })
  assert.equal(ci.jobs.web_pr_shards.strategy["max-parallel"], 3)
  assert.equal(ci.jobs.web_unit.strategy["max-parallel"], 3)
  assert.equal(ci.jobs.integration.strategy["max-parallel"], 2)

  for (const id of ["secret-scan", "production-audit", "dependency-review"]) {
    requirePrQueue(security.jobs[id], "linksense-pr-audit")
  }
  requirePrQueue(security.jobs.codeql, "linksense-pr-codeql")
  for (const job of [
    platforms.jobs["gateway-routing"], platforms.jobs["native-scripts"], platforms.jobs["distribution-scripts"],
    dependencies.jobs.build, dependencies.jobs.download,
  ]) {
    requirePrQueue(job, "linksense-pr-platform")
  }
  const native = platforms.jobs["native-scripts"]
  assert.match(native.concurrency.group, /startsWith\(matrix\.runner, 'macos-'\) && format\('linksense-installer-\{0\}-\{1\}', github\.event_name == 'pull_request' && 'pr' \|\| 'main', matrix\.runner\)/u)
  assert.deepEqual(native.strategy.matrix.runner.slice(0, 2), ["macos-15", "macos-15-intel"])
  assert.equal(native.strategy["max-parallel"], 3)
  assert.equal(platforms.jobs["distribution-scripts"].strategy["max-parallel"], 2)

  for (const [file, limits] of [
    ["release", { images: 3, "installation-smoke": 4 }],
    ["release-agent-runtime", {}],
    ["release-agent-packages", {}],
    ["maintain-baselines", { build: 4 }],
    ["verify-application-images", { build: 4 }],
    ["image-preflight", {}],
    ["installer-smoke", { ubuntu: 4 }],
  ]) {
    const source = readWorkflow(file)
    assert.deepEqual(source.concurrency, { group: "linksense-release", queue: "max", "cancel-in-progress": false }, file)
    for (const [job, limit] of Object.entries(limits)) {
      assert.equal(source.jobs[job].strategy["max-parallel"], limit, file + "/" + job)
    }
  }
})

test("release jobs check out one immutable approved source instead of a moving main branch", () => {
  const release = parse(workflow)
  assert.deepEqual(release.on.workflow_dispatch.inputs.source_sha, {
    description: "Optional full commit SHA already merged into main; defaults to the dispatch commit",
    required: false,
    type: "string",
  })
  const freeze = release.jobs.prepare.steps.find(step => step.id === "source")
  assert.equal(freeze.env.REQUESTED_SOURCE_SHA, "${{ inputs.source_sha || github.sha }}")
  for (const [name, job] of Object.entries(release.jobs)) {
    const checkouts = job.steps.filter(step => step.uses?.startsWith("actions/checkout@"))
    assert.equal(checkouts.length, name === "prepare" ? 2 : 1, name)
    for (const [index, checkout] of checkouts.entries()) {
      if (name === "prepare" && index === 0) continue
      assert.equal(checkout.with.ref, name === "prepare"
        ? "${{ steps.source.outputs.source_sha }}"
        : "${{ needs.prepare.outputs.source_sha }}", name)
    }
  }
  const authorization = release.jobs.prepare.steps.find(step => step.id === "release")
  assert.equal(authorization.env.SOURCE_SHA, "${{ steps.source.outputs.source_sha }}")
  assert.doesNotMatch(authorization.run, /\$GITHUB_SHA/u)
})

function releaseSourceFixture(t) {
  const directory = mkdtempSync(path.join(tmpdir(), "linksense-release-source-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd: directory, encoding: "utf8", timeout: 10_000,
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  git("init", "--initial-branch=main")
  git("config", "user.name", "Release fixture")
  git("config", "user.email", "release@example.test")
  const commit = value => {
    writeFileSync(path.join(directory, "fixture"), value)
    git("add", "fixture")
    git("commit", "-m", `test: ${value}`)
    return git("rev-parse", "HEAD")
  }
  const source = commit("approved source")
  git("switch", "-c", "unmerged")
  const unmerged = commit("unmerged source")
  git("switch", "main")
  const dispatch = commit("later main change")
  const tree = git("rev-parse", "HEAD^{tree}")
  const output = path.join(directory, "output")
  const run = requested => {
    const step = parse(workflow).jobs.prepare.steps.find(item => item.id === "source")
    assert.ok(step, "The release must validate and freeze its source before checking out artifacts")
    return spawnSync("bash", ["-c", step.run], {
      cwd: directory, encoding: "utf8", timeout: 10_000,
      env: { ...process.env, REQUESTED_SOURCE_SHA: requested, GITHUB_SHA: dispatch, GITHUB_OUTPUT: output },
    })
  }
  return { source, dispatch, unmerged, tree, output, run }
}

for (const selected of ["source", "dispatch"]) {
  test(`release source validation accepts the ${selected} main commit without including later changes`, t => {
    const fixture = releaseSourceFixture(t)
    const requested = fixture[selected]
    const result = fixture.run(requested)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(readFileSync(fixture.output, "utf8"), `source_sha=${requested}\n`)
  })
}

for (const selected of ["unmerged", "tree", "missing", "branch", "short", "injected", "empty"]) {
  test(`release source validation rejects ${selected} input before writing a source identity`, t => {
    const fixture = releaseSourceFixture(t)
    const requested = {
      unmerged: fixture.unmerged, tree: fixture.tree, missing: "0".repeat(40),
      branch: "main", short: fixture.source.slice(0, 8), injected: "$(touch unsafe)", empty: "",
    }[selected]
    const result = fixture.run(requested)
    assert.notEqual(result.status, 0)
    assert.equal(existsSync(fixture.output), false)
  })
}

test("installer platform suites exercise the manager event channel on native and container shells", () => {
  assert.ok(installerTestFiles.includes("scripts/installer/installer-events.test.mjs"))
})

function checkManagerToolchain(steps, command) {
  const setup = steps.find(step => step.uses?.startsWith("pnpm/action-setup@"))
  assert.ok(setup, "Do not rely on a preinstalled pnpm toolchain on the host")
  assert.match(setup.uses, /^pnpm\/action-setup@[a-f0-9]{40}$/u)
  assert.equal(setup.if, command.if)
  assert.ok(steps.indexOf(setup) < steps.indexOf(command))
  assert.equal(setup.with.version, "12.25.1")
  assert.equal(setup.with.run_install, false)
}

test("installer platform jobs distinguish native scripts, distribution containers and real lifecycle checks without publishing", () => {
  const platforms = parse(readFileSync(path.join(root, ".github/workflows/installer-platforms.yml"), "utf8"))
  assert.deepEqual(platforms.permissions, { contents: "read" })
  assert.deepEqual(platforms.on.pull_request.paths, platforms.on.push.paths)
  assert.ok(platforms.on.pull_request.paths.includes("deploy/release/**"))
  for (const file of [
    ...installerTestFiles,
    "deploy/install/manager.sh.in",
    "scripts/installer/prepare-manager-bootstrap.mjs",
    "scripts/fixtures/installed-harness-model.mjs",
    "scripts/fixtures/installed-runtime-probe.mjs",
    "scripts/fixtures/pre-host-adaptation-env-parser.sh",
  ]) {
    assert.ok(existsSync(path.join(root, file)), file)
    assert.ok(platforms.on.pull_request.paths.some(pattern => path.matchesGlob(file, pattern)), file)
  }
  assert.deepEqual(platforms.jobs["native-scripts"].strategy.matrix.runner, ["macos-15", "macos-15-intel", "ubuntu-22.04", "ubuntu-24.04", "ubuntu-24.04-arm"])
  assert.equal(platforms.jobs["distribution-scripts"].strategy.matrix.include.length, 6)
  for (const job of [platforms.jobs["native-scripts"], platforms.jobs["distribution-scripts"]]) {
    assert.equal(job.strategy["fail-fast"], false)
    assert.equal(job.if, undefined)
    assert.equal(job["continue-on-error"], undefined)
    assert.equal(job.steps.find(step => step.uses?.startsWith("actions/upload-artifact@")).if, "always()")
  }
  const native = platforms.jobs["native-scripts"].steps
  const upload = native.findIndex(step => step.uses?.startsWith("actions/upload-artifact@"))
  const manager = native.slice(upload + 1).find(step => step.run?.includes("pnpm test"))
  assert.ok(manager, "Run native manager tests after saving the shell reports")
  assert.match(manager.run, /pnpm install --frozen-lockfile --ignore-scripts/u)
  assert.equal(manager["working-directory"], "deploy/release")
  assert.equal(manager["continue-on-error"], undefined)
  assert.equal(manager.if, "${{ !cancelled() }}")
  checkManagerToolchain(native.slice(upload + 1), manager)
  const packaging = native.filter(step => step.run?.includes("scripts/installer/package-install-manager.sh"))
  assert.equal(packaging.length, 1)
  const [buildManager] = packaging
  assert.equal(buildManager.if, "matrix.runner == 'macos-15'")
  assert.equal(buildManager["continue-on-error"], undefined)
  // Exhaust each mirror's timeout on a simulated clock without downloading Zig.
  const probe = spawnSync("bash", ["-c", `
unset SECONDS
SECONDS=0
uname() { echo arm64; }
rm() { :; }
curl() {
  while [[ "$1" != --max-time ]]; do shift; done
  echo "$2"
  SECONDS=$((SECONDS + $2))
  return 28
}
${buildManager.run.split("tar -xf")[0]}`], { env: { RUNNER_TEMP: "." }, encoding: "utf8", timeout: 5_000 })
  assert.ifError(probe.error)
  assert.equal(probe.status, 1, "Fail closed when all downloads time out")
  const timeouts = probe.stdout.trim().split(/\s+/u).map(Number)
  assert.ok(timeouts[0] >= 360, "Allow the 46 MB Zig download to finish at 128 KiB/s")
  assert.ok(timeouts.length > 1 && timeouts.every(seconds => seconds > 0), "Leave time for a fallback mirror")
  assert.ok(timeouts.reduce((sum, seconds) => sum + seconds, 0) <= 720, "Leave time for manager builds in the 20-minute job")
  assert.match(buildManager.run, /[a-f0-9]{64}.+shasum -a 256 -c -/u)
  assert.ok(buildManager.run.indexOf("shasum") < buildManager.run.indexOf("tar -xf"))
  assert.match(buildManager.run, /node scripts\/installer\/prepare-manager-bootstrap\.mjs/u)
  assert.match(buildManager.run, /linksense-manager-darwin-arm64" --simulate --json/u)
  const distribution = platforms.jobs["distribution-scripts"].steps.find(step => step.run?.includes("docker run"))
  assert.match(distribution.run, /LINKSENSE_TEST_SCOPE=container-script-compatibility/u)
  assert.match(distribution.run, /RepoDigests/u)
  assert.doesNotMatch(distribution.run, /docker\.sock|--privileged/u)
  const ownership = platforms.jobs["distribution-scripts"].steps.find(step => step.name === "Return container reports to the runner user")
  assert.equal(ownership.if, "always()")
  assert.match(ownership.run, /chown -R/u)
  const routing = platforms.jobs["gateway-routing"]
  assert.equal(routing.if, undefined)
  assert.equal(routing["continue-on-error"], undefined)
  assert.match(routing.steps.at(-1).run, /node scripts\/installer\/installer-gateway-smoke\.mjs/u)
  const lifecycle = parse(readFileSync(path.join(root, ".github/workflows/installer-smoke.yml"), "utf8"))
  assert.deepEqual(Object.keys(lifecycle.on), ["workflow_dispatch"])
  assert.deepEqual(lifecycle.permissions, { contents: "read" })
  const ubuntu = lifecycle.jobs.ubuntu
  assert.equal(ubuntu["runs-on"], "${{ matrix.platform.runner }}")
  assert.deepEqual(ubuntu.strategy.matrix.platform, [
    { runner: "ubuntu-22.04", machine: "x86_64" },
    { runner: "ubuntu-24.04-arm", machine: "aarch64" },
  ])
  assert.equal(ubuntu.strategy["fail-fast"], false)
  assert.match(ubuntu.steps.find(step => step.env?.MACHINE).run, /test "\$\(uname -m\)" = "\$MACHINE"/u)
  assert.equal(ubuntu.steps.at(-1).with.name, "installer-${{ matrix.platform.runner }}-${{ matrix.edition }}${{ matrix.suite == 'upgrade' && '-upgrade' || '' }}")
  assert.equal(lifecycle.on.workflow_dispatch.inputs.source_images.default, false)
  const baseline = lifecycle.jobs.assets.steps.find(step => step.id === "docling")
  assert.equal(baseline.if, "inputs.source_images")
  assert.deepEqual(lifecycle.jobs.assets.permissions, { contents: "read", actions: "read" })
  assert.match(baseline.run, /git fetch --no-tags --depth=1 origin "\$recorded"/u)
  assert.match(baseline.run, /node scripts\/installer\/installer-docling-baseline\.mjs/u)
  assert.match(baseline.run, /sh scripts\/resolve-release-image\.sh "\$pinned" linux\/amd64 linux\/arm64/u)
  assert.doesNotMatch(baseline.run, /--write|push|images\.lock\.json\s*>/u)
  const build = ubuntu.steps.find(step => step.if === "inputs.source_images")
  assert.match(build.run, /type=oci,tar=false/u)
  assert.match(build.run, /docker buildx rm/u)
  assert.match(build.run, /Dockerfile\.docling/u)
  assert.match(build.run, /--build-arg "UPSTREAM_IMAGE=\$upstream"/u)
  assert.match(build.run, /--label "com\.linksense\.baseline\.recipe=\$recipe"/u)
  assert.equal(build.env.DOCLING_PLAN, "${{ needs.assets.outputs.docling }}")
  assert.match(build.run, /Dockerfile\.api/u)
  assert.match(build.run, /build migrate deploy\/docker\/Dockerfile\.api --target migration/u)
  assert.match(build.run, /build runner deploy\/docker\/Dockerfile\.runner --target controller/u)
  assert.match(build.run, /build worker deploy\/docker\/Dockerfile\.runner --target worker\s*$/mu)
  for (const variable of ["LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY", "LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN"]) {
    assert.equal(build.env[variable], "${{ vars." + variable + " }}")
    assert.ok(build.run.includes("--build-arg " + variable))
  }
  assert.match(build.run, /Dockerfile\.web/u)
  assert.doesNotMatch(build.run, /--push|--load|registry\.insecure|type=registry|push=true/u)
  const check = ubuntu.steps.find(step => step.run?.includes("installer-candidate-smoke.mjs"))
  const managerBuild = ubuntu.steps.find(step => step.run?.includes("pnpm build:native"))
  assert.equal(managerBuild.if, "inputs.manager")
  checkManagerToolchain(ubuntu.steps, managerBuild)
  assert.equal(managerBuild["working-directory"], "deploy/release")
  assert.ok(ubuntu.steps.indexOf(build) < ubuntu.steps.indexOf(managerBuild) && ubuntu.steps.indexOf(managerBuild) < ubuntu.steps.indexOf(check))
  assert.match(managerBuild.run, /pnpm install --frozen-lockfile --ignore-scripts/u)
  assert.ok(lifecycle.jobs.assets.steps.at(-1).with.path.split("\n").includes("published-assets/"))
  assert.match(check.run, /elif \[ "\$MANAGER" = true \]; then\s+args\[0\]=published-assets/u)
  assert.equal(check.env.MANAGER, "${{ inputs.manager }}")
  assert.match(check.run, /"LINKSENSE_SMOKE_MANAGER=\$MANAGER"/u)
  assert.equal(check.env.SOURCE_IMAGES, "${{ inputs.source_images }}")
  assert.equal(check.env.DOCLING_PLAN, build.env.DOCLING_PLAN)
  assert.match(check.run, /"DOCLING_PLAN=\$DOCLING_PLAN"/u)
  assert.match(check.run, /release-installation-smoke\.mjs/u)
  assert.match(JSON.stringify(ubuntu), /verify-docling-runtime\.py/u)
  const footprint = ubuntu.steps.find(step => step.name === "Measure installed image footprints")
  assert.match(footprint.run, /docker image inspect/u)
  assert.match(footprint.run, /--inodes/u)
  assert.match(footprint.run, /host_image_reserve "\$1"/u)
  assert.match(footprint.run, /\.inodes <= \.reserveInodes/u)
  assert.match(footprint.run, /\.allocatedKiB <= \.reserveMiB \* 1024/u)
  assert.doesNotMatch(footprint.run, /docker (?:pull|create|run|rm|system)|prune/u)
  for (const job of [lifecycle.jobs.ubuntu, lifecycle.jobs.centos]) {
    assert.deepEqual(job.strategy.matrix.edition.toSorted(), ["core", "full"])
    assert.equal(job["continue-on-error"], undefined)
  }
  assert.match(JSON.stringify(lifecycle.jobs.assets), /prepare-installer-test-assets\.mjs/u)
  assert.match(JSON.stringify(lifecycle.jobs.centos), /installer-centos-vm\.sh/u)
  assert.doesNotMatch(JSON.stringify([platforms, lifecycle]), /"(?:contents|packages)":"write"|docker push|gh release create|publish-release\.mjs|self-hosted/u)
})

for (const tag of ["v0.3.16", "v0.3.15"]) {
  for (const scenario of ["matching", "missing", "duplicate", "wrong"]) {
    test(`installer assets for ${tag} with a ${scenario} release version`, t => {
      const directory = mkdtempSync(path.join(tmpdir(), "linksense-installer-tags-"))
      t.after(() => rmSync(directory, { recursive: true, force: true }))
      for (const version of ["v0.3.16", "v0.3.15"]) {
        const asset = path.join(directory, version)
        mkdirSync(asset)
        const entry = `RELEASE_VERSION=${version}\n`
        const identity = version === tag ? { matching: entry, missing: "", duplicate: entry.repeat(2), wrong: "RELEASE_VERSION=v0.3.12\n" }[scenario] : entry
        const manifest = `${identity}RELEASE_GIT_COMMIT=${"a".repeat(40)}\nRELEASE_WORKFLOW_ID=https://github.com/example/repo/actions/runs/123\n`
        writeFileSync(path.join(asset, "release-manifest.env"), manifest)
        writeFileSync(path.join(asset, "SHA256SUMS"), `${createHash("sha256").update(manifest).digest("hex")}  release-manifest.env\n`)
      }
      const workflow = parse(readFileSync(path.join(root, ".github/workflows/installer-smoke.yml"), "utf8"))
      const step = workflow.jobs.assets.steps.find(item => item.run?.includes("prepare-installer-test-assets.mjs"))
      const result = spawnSync("bash", ["-c", `
node() { local script=$1; shift; command node "$ROOT/$script" "$@"; }
gh() {
  case "$1:$2" in
    api:*/releases/latest) echo v0.3.16 ;;
    api:--paginate) [[ "$3" == */releases?per_page=* ]] || return 64; printf '%s\\n' v0.3.15 v0.3.16 v0.3.14 ;;
    release:download) cp -R "$3" "$7" ;;
    *) return 64 ;;
  esac
}
${step.run}`], {
        cwd: directory, encoding: "utf8", timeout: 10_000,
        env: {
          ROOT: root, PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, GITHUB_SHA: "b".repeat(40),
          GITHUB_REPOSITORY: "example/repo", VERSION: tag === "v0.3.16" ? tag : "",
        },
      })
      assert.ifError(result.error)
      if (scenario === "matching") {
        assert.equal(result.status, 0, result.stderr)
        assert.equal(JSON.parse(readFileSync(path.join(directory, "release-assets/installer-test.json"), "utf8")).version, "v0.3.16")
        assert.ok(existsSync(path.join(directory, "previous-release-assets/release-manifest.env")))
      } else {
        assert.notEqual(result.status, 0, result.stderr)
        assert.ok(result.stderr.includes(`RELEASE_VERSION=${tag}`), result.stderr)
        assert.equal(existsSync(path.join(directory, "release-assets")), false)
      }
    })
  }
}

test("root-run installation reports return to the runner user before upload, even after a failed smoke", () => {
  const lifecycle = parse(readFileSync(path.join(root, ".github/workflows/installer-smoke.yml"), "utf8"))
  for (const job of [lifecycle.jobs.ubuntu, parse(workflow).jobs["installation-smoke"]]) {
    const upload = job.steps.findIndex(step => step.uses?.startsWith("actions/upload-artifact@"))
    const handoff = job.steps[upload - 1]
    assert.equal(handoff.if, "always()")
    assert.match(handoff.run, /sudo chown -hR "\$\(id -u\):\$\(id -g\)" installation-reports/u)
    assert.doesNotMatch(handoff.run, /\bchmod\b/u)
  }
})

test("published Full lifecycle verifies both suites on each native runner and keeps source-image tests combined", () => {
  const lifecycle = parse(readFileSync(path.join(root, ".github/workflows/installer-smoke.yml"), "utf8"))
  const { ubuntu } = lifecycle.jobs
  const { matrix } = ubuntu.strategy
  assert.equal(matrix.suite, "${{ fromJSON(inputs.source_images && '[\"all\"]' || '[\"fresh\",\"upgrade\"]') }}")
  assert.deepEqual(matrix.exclude, [{ edition: "core", suite: "upgrade" }])
  const assets = ubuntu.steps.find(step => step.with?.name === "installer-lifecycle-assets")
  const prep = ubuntu.steps.find(step => step.run?.includes("scripts/prepare-installation-host.sh"))
  const smoke = ubuntu.steps.find(step => step.run?.includes("scripts/release-installation-smoke.mjs"))
  assert.ok(assets && prep && smoke && ubuntu.steps.indexOf(assets) < ubuntu.steps.indexOf(prep))
  assert.equal(prep.env.SMOKE_SUITE, "${{ matrix.edition == 'full' && matrix.suite || 'all' }}")
  assert.equal(smoke.env.SMOKE_SUITE, prep.env.SMOKE_SUITE)
  assert.match(smoke.run, /"LINKSENSE_SMOKE_SUITE=\$SMOKE_SUITE"/u)
  assert.match(smoke.run, /if \[ "\$SMOKE_SUITE" != fresh \]; then args\+=\(previous-release-assets\); fi/u)
  assert.equal(ubuntu.steps.find(step => step.name === "Measure installed image footprints").if, undefined)
})

test("release host preparation uses the frozen manifests and also runs for older approved source revisions", t => {
  const gate = parse(workflow).jobs["installation-smoke"]
  const prep = gate.steps.find(step => step.name === "Prepare the disposable host")
  const previous = gate.steps.find(step => step.with?.name === "previous-release-assets")
  assert.ok(gate.steps.indexOf(previous) < gate.steps.indexOf(prep))
  assert.equal(prep.env.PREVIOUS_VERSION, "${{ needs.prepare.outputs.previous_version }}")
  assert.doesNotMatch(prep.run, /\b(?:gh|git|curl)\b|TOKEN/u)

  const directory = mkdtempSync(path.join(tmpdir(), "linksense-release-host-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  mkdirSync(path.join(directory, "installation-reports"))
  const run = (version, runner = "github-hosted") => {
    const result = spawnSync("bash", ["-c", `sudo() { echo "$*"; }\ndf() { echo 'disk stats'; }\n${prep.run}`], {
      cwd: directory, encoding: "utf8", env: { ...process.env, EDITION: "full", PREVIOUS_VERSION: version, RUNNER_ENVIRONMENT: runner },
    })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim().split("\n")
  }
  assert.deepEqual(run("v0.3.16"), ["rm -rf /usr/local/lib/android /usr/share/dotnet /opt/ghc /usr/local/.ghcup", "sysctl -w vm.max_map_count=262144"])
  assert.deepEqual(run("v0.3.16", "self-hosted"), ["sysctl -w vm.max_map_count=262144"])
  mkdirSync(path.join(directory, "scripts"))
  writeFileSync(path.join(directory, "scripts/prepare-installation-host.sh"), "printf '%s\\n' \"$@\"\n")
  const current = ["full", "installation-reports", "release-assets/release-manifest.env"]
  assert.deepEqual(run(""), current)
  assert.deepEqual(run("v0.3.16"), [...current, "previous-release-assets/release-manifest.env"])
})

test("CodeQL initialization and analysis use the same pinned release", () => {
  const security = parse(readFileSync(path.join(root, ".github/workflows/security.yml"), "utf8"))
  const actions = security.jobs.codeql.steps
    .map(step => step.uses)
    .filter(uses => uses?.startsWith("github/codeql-action/"))
  assert.ok(actions.some(uses => uses.startsWith("github/codeql-action/init@")))
  assert.ok(actions.some(uses => uses.startsWith("github/codeql-action/analyze@")))
  assert.equal(new Set(actions.map(uses => uses.split("@")[1])).size, 1)
})

test("release logins retain the GHCR authentication contract after action upgrades", () => {
  const logins = Object.values(parse(workflow).jobs)
    .flatMap(job => job.steps ?? [])
    .filter(step => step.uses?.startsWith("docker/login-action@"))
  assert.equal(logins.length, 6)
  for (const step of logins) {
    assert.match(step.uses, /^docker\/login-action@[0-9a-f]{40}$/u)
    assert.deepEqual(step.with, {
      registry: "ghcr.io",
      username: "${{ github.actor }}",
      password: "${{ secrets.GITHUB_TOKEN }}",
    })
  }
})

test("dependency smoke verifies both architectures without publishing images or releases", () => {
  const smoke = parse(readFileSync(path.join(root, ".github/workflows/dependency-actions-smoke.yml"), "utf8"))
  assert.deepEqual(Object.keys(smoke.on), ["pull_request", "workflow_dispatch"])
  assert.deepEqual(smoke.permissions, { contents: "read" })
  assert.deepEqual(smoke.jobs.build.permissions, { contents: "read", packages: "read" })
  assert.deepEqual(smoke.jobs.build.strategy.matrix.include.map(platform => platform.architecture), ["amd64", "arm64"])
  assert.deepEqual(smoke.jobs.download.strategy, smoke.jobs.build.strategy)
  assert.equal(smoke.jobs.download.needs, "build")
  const build = smoke.jobs.build.steps.find(step => step.uses?.startsWith("docker/build-push-action@"))
  assert.equal(build.with.push, false)
  assert.equal(build.with.load, true)
  const upload = smoke.jobs.build.steps.find(step => step.uses?.startsWith("actions/upload-artifact@"))
  assert.equal(upload.with.name, smoke.jobs.download.steps[0].with.name)
  assert.match(smoke.jobs.download.steps.at(-1).run, /sha256sum -c SHA256SUMS/u)
  assert.doesNotMatch(JSON.stringify(smoke), /"(?:contents|packages)":"write"|docker push|gh release|publish-release/u)
})

function verifyAnonymousImages(t, deniedReference) {
  const directory = mkdtempSync(path.join(tmpdir(), "linksense-anonymous-images-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const assets = path.join(directory, "release-assets")
  const bin = path.join(directory, "bin")
  mkdirSync(assets)
  mkdirSync(bin)
  const roles = ["LINKSENSE_API", "LINKSENSE_WEB", "LINKSENSE_MIGRATE", "LINKSENSE_RUNNER", "LINKSENSE_WORKER", "POSTGRES", "REDIS", "MINIO", "MINIO_CLIENT", "BUSYBOX", "GATEWAY", "ELASTICSEARCH", "DOCLING"]
  const references = roles.map(role => `registry.example/${role.toLowerCase()}@sha256:${createHash("sha256").update(role).digest("hex")}`)
  const manifest = references.map((reference, index) => `IMAGE_${roles[index]}=${reference}\nIMAGE_${roles[index]}_DIGEST=${reference.split("@")[1]}`).join("\n") + "\n"
  writeFileSync(path.join(assets, "release-manifest.env"), manifest)
  writeFileSync(path.join(assets, "release-manifest.env.sha256"), `${createHash("sha256").update(manifest).digest("hex")}  release-manifest.env\n`)
  const calls = path.join(directory, "docker-calls")
  writeFileSync(path.join(bin, "docker"), `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.ANONYMOUS_TEST_CALLS, JSON.stringify(args) + '\\n');
if (args[0] === 'logout') {
  assert.deepEqual(args, ['logout', 'ghcr.io']);
  process.exit(0);
}
assert.deepEqual(args.slice(0, 3), ['buildx', 'imagetools', 'inspect']);
assert.equal(args.length, 4);
assert.match(args[3], /^registry\\.example\\/[a-z_]+@sha256:[0-9a-f]{64}$/u);
if (args[3] === process.env.ANONYMOUS_TEST_DENIED) process.exit(1);
`, { mode: 0o755 })
  writeFileSync(path.join(bin, "timeout"), '#!/bin/sh\n[ "$1" = "--kill-after=30s" ] && [ "$2" = 120 ] || exit 2\nshift 2\nexec "$@"\n', { mode: 0o755 })
  const step = parse(workflow).jobs.release.steps.find(item => item.name === "Verify anonymous access to every LinkSense image candidate")
  assert.equal(step["continue-on-error"], undefined)
  const result = spawnSync("bash", ["-c", step.run], {
    cwd: directory,
    encoding: "utf8",
    timeout: 10_000,
    env: {
      ...process.env,
      PATH: `${bin}:${path.dirname(process.execPath)}:${process.env.PATH}`,
      ANONYMOUS_TEST_CALLS: calls,
      ANONYMOUS_TEST_DENIED: deniedReference ? references[3] : "",
    },
  })
  const commands = readFileSync(calls, "utf8").trim().split("\n").map(line => JSON.parse(line))
  assert.deepEqual(commands[0], ["logout", "ghcr.io"])
  return { ...result, references, inspected: commands.slice(1).map(args => args[3]) }
}

test("anonymous verification checks all thirteen image references without treating digest metadata as repositories", t => {
  const result = verifyAnonymousImages(t, false)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.inspected, [...result.references].sort())
})

test("an image that cannot be read anonymously still blocks release publication", t => {
  const result = verifyAnonymousImages(t, true)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Every application and baseline image must be anonymously available/u)
  assert.ok(result.inspected.includes(result.references[3]))
})

test("Migrate runs the local Prisma and tsx scripts in order without invoking pnpm", t => {
  const directory = mkdtempSync(path.join(tmpdir(), "linksense-migrate-command-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const recipe = readFileSync(path.join(root, "deploy/docker/Dockerfile.api"), "utf8")
  const stage = recipe.split(" AS migration\n")[1].split(/^FROM /mu)[0]
  const [command, ...args] = JSON.parse(stage.match(/^CMD (.+)$/mu)[1])
  const bin = path.join(directory, "node_modules/.bin")
  mkdirSync(bin, { recursive: true })
  writeFileSync(path.join(directory, "package.json"), readFileSync(path.join(root, "deploy/migration/package.json")))
  for (const tool of ["prisma", "tsx"]) {
    writeFileSync(path.join(bin, tool), `#!/bin/sh\nprintf '%s\\n' "${tool} $*"\n`, { mode: 0o755 })
  }
  writeFileSync(path.join(bin, "pnpm"), "#!/bin/sh\nexit 42\n", { mode: 0o755 })
  const result = spawnSync(command, args, {
    cwd: directory,
    env: { PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter) },
    encoding: "utf8",
    timeout: 5_000,
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.trim().split("\n"), [
    "prisma migrate deploy",
    "tsx --env-file-if-exists=.env prisma/initialize-connection-settings.ts",
    "tsx prisma/seed.ts",
  ])
})

test("native application verification builds every thin image without publishing images or product Releases", () => {
  const verification = parse(readFileSync(path.join(root, ".github/workflows/verify-application-images.yml"), "utf8"))
  assert.deepEqual(Object.keys(verification.on), ["workflow_dispatch"])
  const { application } = verification.jobs.build.strategy.matrix
  assert.deepEqual(application.map(entry => entry.name), ["api", "web", "migrate", "runner-worker"])
  const bake = verification.jobs.build.steps.find(step => step.uses?.startsWith("docker/bake-action@"))
  assert.equal(bake.if, "matrix.application.name == 'runner-worker'")
  assert.equal(bake.with.files, "deploy/docker/runner-bake.hcl")
  assert.equal(bake.with.targets, "runner,worker")
  assert.equal(bake.with.push, false)
  assert.equal(bake.with.load, true)
  assert.equal(bake.env.ARCHITECTURE, "${{ matrix.platform.architecture }}")
  assert.deepEqual(verification.jobs.build.strategy.matrix.platform.map(p => p.runner), ["ubuntu-24.04", "ubuntu-24.04-arm"])
  const build = verification.jobs.build.steps.find(step => step.uses?.startsWith("docker/build-push-action@"))
  assert.equal(build.if, "matrix.application.name != 'runner-worker'")
  assert.equal(build.with.push, false)
  assert.equal(build.with.load, true)
  assert.deepEqual(verification.jobs.build.permissions, { contents: "read", packages: "read" })
  assert.equal(verification.jobs.identities.needs, "build")
  const smoke = verification.jobs.build.steps.find(step => step.name?.startsWith("Check inherited tools"))
  assert.match(smoke.run, /runner-worker\)[\s\S]+linksense-preflight-runner:local --version[\s\S]+IMAGE=linksense-preflight-worker:local[\s\S]+worker-isolation-smoke\.mjs/u)
  for (const [run, candidate] of [
    [smoke.run, '"$IMAGE"'],
    [parse(workflow).jobs.images.steps.find(step => step.name?.startsWith("Smoke-test")).run, '"$image"'],
  ]) {
    assert.ok(run.includes(
      `migrate) docker run --rm --pull never --network none --env DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build --entrypoint ./node_modules/.bin/prisma ${candidate} --version`,
    ))
    assert.doesNotMatch(run, /db:migrate:deploy|migrate deploy|db:seed/u)
  }
  assert.doesNotMatch(JSON.stringify(verification), /packages":"write|contents":"write|gh release|publish-release\.mjs/u)
})

test("isolated Elasticsearch startup diagnostics remain read-only and do not require rescanning all images", () => {
  const preflight = parse(readFileSync(path.join(root, ".github/workflows/image-preflight.yml"), "utf8"))
  assert.deepEqual(preflight.permissions, { contents: "read" })
  assert.equal(preflight.on.workflow_dispatch.inputs.images_json.required, false)
  assert.equal(preflight.jobs.freeze.if, "inputs.images_json != ''")
  const smoke = preflight.jobs["elasticsearch-startup"]
  assert.equal(smoke.if, "inputs.elasticsearch_image != ''")
  assert.equal(smoke["timeout-minutes"], 10)
  assert.match(smoke.steps.at(-1).run, /node scripts\/images\/elasticsearch-image-smoke\.mjs/u)
  assert.match(smoke.steps.at(-1).run, /timeout --kill-after=30s 300 docker pull/u)
  assert.ok(smoke.steps.at(-1).run.indexOf("docker pull") < smoke.steps.at(-1).run.indexOf("node scripts/"))
  assert.doesNotMatch(JSON.stringify(smoke), /packages: write|publish-release|docker push/u)
})

test("both native worker gates verify the production supervisor-to-task capability boundary", () => {
  const release = parse(workflow)
  const verification = parse(readFileSync(path.join(root, ".github/workflows/verify-application-images.yml"), "utf8"))
  const checks = [
    release.jobs["worker-image"].steps.find(step => step.name === "Smoke-test worker candidate"),
    verification.jobs.build.steps.find(step => step.name?.startsWith("Check inherited tools")),
  ]
  for (const check of checks) {
    assert.match(check.run, /node scripts\/worker-isolation-smoke\.mjs "\$(?:image|IMAGE)"/u)
    assert.doesNotMatch(check.run, /--user 1001:1000|assertCodexRuntimeVersion/u)
    assert.equal(check["continue-on-error"], undefined)
  }
  assert.deepEqual(release.jobs["worker-image"].strategy.matrix.include.map(platform => platform.architecture), ["amd64", "arm64"])
})

test("each release architecture bakes Runner and Worker in a single published solve", () => {
  const { jobs } = parse(workflow)
  assert.equal(jobs.images.strategy.matrix.include.some(image => image.name === "runner"), false)
  const execution = jobs["worker-image"]
  assert.deepEqual(execution.strategy.matrix.include.map(({ architecture, runner }) => [architecture, runner]), [
    ["amd64", "ubuntu-24.04"], ["arm64", "ubuntu-24.04-arm"],
  ])
  const bake = execution.steps.find(step => step.uses?.startsWith("docker/bake-action@"))
  assert.match(bake.uses, /@[0-9a-f]{40}$/u)
  assert.deepEqual(bake.with, {
    source: ".",
    files: "${{ runner.temp }}/linksense-runner-bake.hcl",
    targets: "runner,worker",
    set: ["runner", "worker"].map(role => `${role}.tags=ghcr.io/lingx-ai/linksense-${role}:\${{ needs.prepare.outputs.candidate_tag }}-\${{ matrix.architecture }}\n`).join(""),
    push: true,
    provenance: "mode=min",
    sbom: true,
  })
  const definition = execution.steps.find(step => step.name === "Load the dispatched Bake definition")
  assert.match(definition.run, /git fetch --no-tags --depth 1 origin "\$GITHUB_SHA"/u)
  assert.match(definition.run, /git show "\$GITHUB_SHA:deploy\/docker\/runner-bake\.hcl"/u)
  const bakeDefinition = readFileSync(path.join(root, "deploy/docker/runner-bake.hcl"), "utf8")
  for (const [role, target] of [["runner", "controller"], ["worker", "worker"]]) {
    assert.match(bakeDefinition, new RegExp(`target "${role}" \\{[\\s\\S]*?target\\s*=\\s*"${target}"`, "u"))
    const artifact = execution.steps.find(step => step.with?.name === `image-platform-${role}-\${{ matrix.architecture }}`)
    assert.equal(artifact.with.path, `image-reference/${role}-\${{ matrix.architecture }}`)
  }
  assert.ok(execution.steps.indexOf(bake) < execution.steps.findIndex(step => step.name === "Verify the shared Runner application layer"))
})

test("the release requires a byte-identical Runner package for the linked layer recipe", t => {
  const directory = mkdtempSync(path.join(tmpdir(), "linksense-shared-runner-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const imageReferences = path.join(directory, "image-reference")
  const dockerfile = path.join(directory, "deploy/docker/Dockerfile.runner")
  const fakeDocker = path.join(directory, "docker")
  writeFileSync(path.join(directory, "timeout"), '#!/bin/sh\n[ "$1" = "--kill-after=15s" ] && [ "$2" = 120 ] || exit 2\nshift 2\nexec "$@"\n', { mode: 0o755 })
  const fixture = {}
  const digest = character => "sha256:" + character.repeat(64)
  const arch = "arm64"
  const mediaType = "application/vnd.oci.image.layer.v1.tar+gzip"
  mkdirSync(imageReferences)
  mkdirSync(path.dirname(dockerfile), { recursive: true })
  writeFileSync(fakeDocker, `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fixture = JSON.parse(fs.readFileSync('registry.json'));
const args = process.argv.slice(2);
assert.deepEqual(args.slice(0, 3), ['buildx', 'imagetools', 'inspect']);
const image = fixture[args[3]];
assert.ok(image);
if (args[4] === '--raw') process.stdout.write(image.manifest);
else {
  assert.deepEqual(args.slice(4), ['--format', '{{json .Image}}']);
  process.stdout.write(JSON.stringify(image.config));
}
`, { mode: 0o755 })
  const current = readFileSync(path.join(root, "deploy/docker/Dockerfile.runner"), "utf8")
  const check = parse(workflow).jobs["worker-image"].steps.find(step => step.name === "Verify the shared Runner application layer")
  const publishFixture = (role, changed) => {
    const repository = `ghcr.io/lingx-ai/linksense-${role}`
    const child = JSON.stringify({ schemaVersion: 2, layers: [
      { mediaType, digest: digest(role === "runner" ? "a" : "b"), size: 256 },
      { mediaType, digest: digest(changed ? "c" : "d"), size: 512 },
    ] })
    const childDigest = `sha256:${createHash("sha256").update(child).digest("hex")}`
    const index = JSON.stringify({ schemaVersion: 2, manifests: [
      { digest: digest("0"), platform: { os: "unknown", architecture: "unknown" } },
      { digest: childDigest, platform: { os: "linux", architecture: arch, variant: "v8" } },
    ] })
    const indexRef = `${repository}@sha256:${createHash("sha256").update(index).digest("hex")}`
    fixture[indexRef] = { manifest: index }
    fixture[`${repository}@${childDigest}`] = {
      manifest: child,
      config: { os: "linux", architecture: arch, history: [
        { created_by: "RUN base" }, { empty_layer: true, created_by: "ENV NODE_ENV=production" },
        { created_by: "COPY --chown=root:root /opt/linksense-runner /app/ # buildkit" },
      ], rootfs: { diff_ids: [digest("e"), digest("f")] } },
    }
    writeFileSync(path.join(imageReferences, `${role}-${arch}`), `${indexRef}\n`)
  }
  const run = () => spawnSync("bash", ["-c", check.run], {
    cwd: directory, encoding: "utf8", timeout: 15_000,
    env: { ...process.env, ARCHITECTURE: arch, PATH: `${directory}:${path.dirname(process.execPath)}:${process.env.PATH}` },
  })
  writeFileSync(dockerfile, current)
  publishFixture("runner", false)
  for (const broken of [false, true]) {
    publishFixture("worker", broken)
    writeFileSync(path.join(directory, "registry.json"), JSON.stringify(fixture))
    const runResult = run()
    if (broken) {
      assert.notEqual(runResult.status, 0)
      assert.match(runResult.stderr, /Runner and Worker application layers differ/u)
    } else {
      assert.equal(runResult.status, 0, runResult.stderr)
      assert.match(runResult.stdout, /linux\/arm64 shared Runner application layer/u)
    }
  }
  publishFixture("worker", false)
  const workerReference = readFileSync(path.join(imageReferences, `worker-${arch}`), "utf8").trim()
  fixture[workerReference].manifest += " "
  writeFileSync(path.join(directory, "registry.json"), JSON.stringify(fixture))
  assert.notEqual(run().status, 0)
  writeFileSync(dockerfile, ["COPY --from=build --chown=root:root /opt/linksense-runner ./",
    "COPY --from=build --chown=root:root /opt/linksense-runner /app/", ""].join("\n"))
  const legacy = run()
  assert.equal(legacy.status, 0, legacy.stderr)
  assert.match(legacy.stdout, /Frozen source uses the original Runner package recipe/u)
})

test("release and verification run the packaged voice smoke before accepting both native API images", () => {
  const { jobs } = parse(workflow)
  const verification = parse(readFileSync(path.join(root, ".github/workflows/verify-application-images.yml"), "utf8"))
  const releaseSmoke = jobs.images.steps.find(step => step.name?.startsWith("Smoke-test"))
  const verifySmoke = verification.jobs.build.steps.find(step => step.name?.startsWith("Check inherited tools"))
  const compiled = jobs.prepare.outputs.compiled_ffmpeg
  assert.deepEqual(jobs.images.strategy.matrix.include.filter(build => build.name === "api").map(build => build.architecture), ["amd64", "arm64"])
  assert.equal(compiled, "${{ steps.ffmpeg.outputs.compiled }}")
  assert.equal(releaseSmoke.env.COMPILED_FFMPEG, "${{ needs.prepare.outputs.compiled_ffmpeg }}")
  for (const check of [releaseSmoke, verifySmoke]) {
    assert.match(check.run, /bash scripts\/verify-voice-ffmpeg\.sh smoke "\$(?:image|IMAGE)"/u)
    assert.equal(check["continue-on-error"], undefined)
  }
  const scanner = jobs["image-security"].steps.find(step => step.name === "Scan the verified upstream FFmpeg source version")
  assert.match(scanner.if, /matrix\.architecture == 'amd64' && needs\.prepare\.outputs\.compiled_ffmpeg == 'true'/u)
  assert.match(scanner.run, /sha256sum -c -[\s\S]*tar -xzf[\s\S]*verify-voice-ffmpeg\.sh scan "\$\(cat image-references\/api\)"/u)
  assert.equal(scanner["continue-on-error"], undefined)
})

test("release preparation selects audio checks by the frozen source recipe", t => {
  const directory = mkdtempSync(path.join(tmpdir(), "linksense-frozen-audio-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = path.join(directory, "output")
  const dockerfile = path.join(directory, "deploy/docker/Dockerfile.api")
  mkdirSync(path.dirname(dockerfile), { recursive: true })
  mkdirSync(path.join(directory, "scripts"))
  writeFileSync(path.join(directory, "scripts/verify-voice-ffmpeg.sh"), "")
  const step = parse(workflow).jobs.prepare.steps.find(step => step.id === "ffmpeg")
  const current = readFileSync(path.join(root, "deploy/docker/Dockerfile.api"), "utf8")
  const previous = ["RUN apt-get update \\", "  && apt-get install --yes --no-install-recommends ffmpeg \\", "  && ffmpeg -version"].join("\n")
  for (const [source, compiled] of [[current, "true"], [previous, "false"], ["FROM scratch", undefined]]) {
    writeFileSync(dockerfile, source + "\n")
    rmSync(output, { force: true })
    const result = spawnSync("bash", ["-c", step.run], {
      cwd: directory, encoding: "utf8", timeout: 10_000, env: { ...process.env, GITHUB_OUTPUT: output },
    })
    if (compiled === undefined) {
      assert.equal(result.status, 1)
      assert.match(result.stderr, /Unknown FFmpeg package/u)
      assert.equal(existsSync(output), false)
    } else {
      assert.equal(result.status, 0, result.stderr)
      assert.equal(readFileSync(output, "utf8"), `compiled=${compiled}\n`)
    }
  }
})

test("Docling import checks configure its RQ backend without accessing external services", () => {
  const dockerfile = readFileSync(path.join(root, "deploy/hardened/Dockerfile.docling"), "utf8")
  assert.match(dockerfile, /DOCLING_SERVE_ENG_KIND=rq DOCLING_SERVE_ENG_RQ_REDIS_URL=redis:\/\/127\.0\.0\.1:6379\/0/u)
  const { jobs } = parse(readFileSync(path.join(root, ".github/workflows/maintain-baselines.yml"), "utf8"))
  const smoke = jobs.build.steps.find((step) => step.name === "Verify the patched component entrypoint")
  assert.match(smoke.run, /docling\) docker run --rm --network none --env DOCLING_SERVE_ENG_KIND=rq --env DOCLING_SERVE_ENG_RQ_REDIS_URL=redis:\/\/127\.0\.0\.1:6379\/0/u)
  assert.match(smoke.run.replaceAll("\\\n", ""), /--read-only --tmpfs \/tmp .*"\$IMAGE" - < deploy\/hardened\/verify-docling-runtime\.py/u)
})

test("publication exercises every agent runtime in Core and Full on both native architectures", () => {
  const { jobs } = parse(workflow)
  assert.ok(jobs.release.needs.includes("installation-smoke"))
  const gate = jobs["installation-smoke"]
  assert.deepEqual(gate.needs, ["prepare", "assets"])
  assert.deepEqual(gate.strategy.matrix.edition, ["core", "full"])
  assert.deepEqual(gate.strategy.matrix.platform, [
    { architecture: "amd64", label: "ubuntu-24", runner: "${{ vars.LINKSENSE_INSTALLATION_RUNNER_AMD64 || 'ubuntu-24.04' }}" },
    { architecture: "arm64", label: "ubuntu-24", runner: "${{ vars.LINKSENSE_INSTALLATION_RUNNER_ARM64 || 'ubuntu-24.04-arm' }}" },
  ])
  assert.deepEqual(gate.strategy.matrix.harness, ["codex", "pi", "dsh", "claude", "ai-sdk"])
  assert.deepEqual(gate.strategy.matrix["cpu-mode"], ["strict", "compatible"])
  assert.deepEqual(gate.strategy.matrix.exclude, [
    { harness: "pi", "cpu-mode": "compatible" },
    { harness: "dsh", "cpu-mode": "compatible" },
    { harness: "claude", "cpu-mode": "compatible" },
    { harness: "ai-sdk", "cpu-mode": "compatible" },
  ])
  const legacyUbuntu = gate.strategy.matrix.include.find(
    entry => entry.platform?.runner === "ubuntu-22.04",
  )
  assert.equal(legacyUbuntu.edition, "core")
  assert.equal(legacyUbuntu["cpu-mode"], "strict")
  assert.equal(legacyUbuntu.harness, "codex")
  assert.equal(legacyUbuntu.platform.architecture, "amd64")
  assert.equal(gate.strategy["fail-fast"], false)
  assert.deepEqual(gate.permissions, { contents: "read", packages: "read" })
  assert.equal(gate.if, undefined)
  assert.equal(gate["continue-on-error"], undefined)
  assert.ok(gate.steps.every(step => !step["continue-on-error"]))
  const smoke = gate.steps.find(step => step.run?.includes("scripts/release-installation-smoke.mjs"))
  assert.ok(smoke)
  assert.match(smoke.run, /previous-release-assets/u)
  assert.equal(smoke.env.RELEASE_VERSION, "${{ needs.prepare.outputs.release_version }}")
  assert.equal(smoke.env.SOURCE_SHA, "${{ needs.prepare.outputs.source_sha }}")
  assert.equal(smoke.env.LINKSENSE_SMOKE_AI_HARNESS, "${{ matrix.harness }}")
  assert.equal(smoke.env.LINKSENSE_AI_HARNESS, undefined)
  assert.match(smoke.run, /"LINKSENSE_SMOKE_AI_HARNESS=\$LINKSENSE_SMOKE_AI_HARNESS"/u)
  assert.doesNotMatch(smoke.run, /"LINKSENSE_AI_HARNESS=/u)
  const upload = gate.steps.find(step => step.uses?.startsWith("actions/upload-artifact@"))
  assert.equal(upload.if, "always()")
  assert.equal(upload.with.path, "installation-reports/")
  assert.ok(upload.with.name.includes("${{ matrix.platform.label }}"))
  assert.ok(upload.with.name.includes("${{ matrix.harness }}"))
  assert.doesNotMatch(JSON.stringify(gate), /packages":"write|contents":"write|publish-release\.mjs|docker push/u)
})

for (const [version, apiStatus, accepted, expected = version] of [
  ["v0.3.5", 0, true], ["", 0, true], ["", 1, false], ["invalid-tag", 0, false],
  ["agent-packages-v0.8.2\nagent-runtime-v0.8.1\nagent-runtime-v0.8.0\nv0.3.5\nv0.3.4", 0, true, "v0.3.5"],
  ["agent-runtime-v0.8.1\nv0.3.5", 1, false],
]) {
  test(`upgrade baseline discovery handles ${JSON.stringify(version)} with API status ${apiStatus}`, t => {
    const directory = mkdtempSync(path.join(tmpdir(), "linksense-upgrade-baseline-"))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    const output = path.join(directory, "output")
    const step = parse(workflow).jobs.prepare.steps.find(item => item.id === "upgrade")
    assert.match(step.run, /\.draft == false and \.prerelease == false/u)
    assert.match(step.run, /--paginate/u)
    const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", `gh() { printf '%s' "$FIXTURE_VERSION"; return "$FIXTURE_API_STATUS"; }\n${step.run}`], {
      encoding: "utf8", env: { ...process.env, GITHUB_REPOSITORY: "example/linksense", GITHUB_OUTPUT: output, FIXTURE_VERSION: version, FIXTURE_API_STATUS: String(apiStatus) },
    })
    assert.equal(result.status, accepted ? 0 : 1, result.stderr)
    if (accepted) assert.equal(readFileSync(output, "utf8"), `version=${expected}\n`)
    else assert.equal(existsSync(output), false, "Discovery failures must not silently skip upgrade verification")
  })
}

test("all installation runners consume one frozen previous version and skip it only on the first release", t => {
  const { jobs } = parse(workflow)
  const steps = jobs.prepare.steps
  const fetch = steps.find(step => step.run?.includes("gh release download"))
  const artifact = step => step.with?.name === "previous-release-assets"
  assert.equal(fetch.if, "steps.upgrade.outputs.version != ''")
  assert.equal(steps.find(artifact).if, fetch.if)
  assert.equal(steps.find(artifact).with.path, "previous-release-assets/")
  const gate = jobs["installation-smoke"]
  assert.equal(gate.steps.find(artifact).if, "needs.prepare.outputs.previous_version != ''")
  assert.equal(gate.steps.find(artifact).with.path, "previous-release-assets")
  assert.doesNotMatch(JSON.stringify(gate), /gh release download/u)
  const directory = mkdtempSync(path.join(tmpdir(), "linksense-release-prior-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  mkdirSync(path.join(directory, "previous-release-assets"))
  const version = "RELEASE_VERSION=v0.3.16\n"
  for (const manifest of [version, "", version.repeat(2), "RELEASE_VERSION=v0.3.15\n"]) {
    writeFileSync(path.join(directory, "previous-release-assets/release-manifest.env"), manifest)
    const result = spawnSync("bash", ["-ec", 'gh() { test "$*" = "release download v0.3.16 --repo example/repo --dir previous-release-assets"; }\n' + fetch.run], {
      cwd: directory, env: { PATH: process.env.PATH, PREVIOUS_VERSION: "v0.3.16", GITHUB_REPOSITORY: "example/repo" },
    })
    assert.equal(result.status === 0, manifest === version)
  }
})

test("both candidate index batches reject missing, foreign, failed and single-architecture images", t => {
  const product = parse(workflow).jobs["image-indexes"]
  const baseline = parse(readFileSync(".github/workflows/maintain-baselines.yml", "utf8")).jobs.assemble
  const directory = mkdtempSync(path.join(tmpdir(), "linksense-index-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  for (const name of ["scripts", "image-platform-references", "image-references"]) mkdirSync(path.join(directory, name))
  writeFileSync(path.join(directory, "scripts/resolve-release-image.sh"), readFileSync("scripts/resolve-release-image.sh"))
  writeFileSync(path.join(directory, "docker"), `#!/bin/bash
set -eu
if [[ $3 == create ]]; then
  [[ $4 == --tag && $5 == "$EXPECTED" && $6 == "$AMD64" && $7 == "$ARM64" && $FAIL != create ]]
else
  [[ $3 == inspect && $4 == --raw && $5 == "$EXPECTED" ]]
  printf %s "$INDEX"
fi`, { mode: 0o755 })
  const helper = path.resolve("scripts/release/merge-release-index.sh")
  for (const [job, name, tag] of [[product, "api", "candidate-1-1"], [baseline, "runtime-node", "baseline-1-1"]]) {
    assert.match(JSON.stringify(job), /xargs -n 1 -P 3 bash .*merge-release-index\.sh/u)
    const repository = "ghcr.io/lingx-ai/linksense-" + name
    const AMD64 = repository + "@sha256:" + "a".repeat(64)
    const ARM64 = repository + "@sha256:" + "b".repeat(64)
    for (const FAIL of ["missing", "foreign", "create", "architecture", ""]) {
      const INDEX = JSON.stringify({ manifests: (FAIL === "architecture" ? ["amd64"] : ["amd64", "arm64"])
        .map(architecture => ({ platform: { os: "linux", architecture } })) })
      writeFileSync(path.join(directory, "image-platform-references", name + "-amd64"), AMD64)
      if (FAIL !== "missing") writeFileSync(path.join(directory, "image-platform-references", name + "-arm64"),
        FAIL === "foreign" ? ARM64.replace(name, "other") : ARM64)
      const result = spawnSync("bash", [helper, tag, name], {
        cwd: directory, timeout: 5_000, encoding: "utf8",
        env: { PATH: directory + ":" + process.env.PATH, FAIL, INDEX, EXPECTED: repository + ":" + tag, AMD64, ARM64 },
      })
      assert.equal(result.status === 0, !FAIL, result.stderr)
      if (!FAIL) assert.equal(readFileSync(path.join(directory, "image-references", name), "utf8").trim(),
        repository + "@sha256:" + createHash("sha256").update(INDEX).digest("hex"))
    }
  }
})

test("storage upgrades use only frozen inputs and still block publication", () => {
  const { jobs } = parse(workflow)
  const storage = jobs["storage-upgrade"]
  assert.equal(storage.needs, "prepare")
  assert.deepEqual(storage.steps.filter(step => step.uses?.startsWith("actions/download-artifact@")).map(step => step.with.name), ["release-inputs"])
  assert.match(storage.steps.at(-1).run, /sha256sum -c SHA256SUMS[\s\S]+storage-image-upgrade-smoke\.mjs/u)
  assert.ok(jobs.release.needs.includes("storage-upgrade"))
})

test("formal image tags and GitHub Release publication require every architecture security scan", () => {
  const { jobs } = parse(workflow)
  assert.ok(jobs.release.needs.includes("image-security"))
  assert.ok(jobs.release.needs.includes("storage-upgrade"))
  const gate = jobs["image-security"]
  assert.deepEqual(gate.needs, ["prepare", "image-indexes"])
  assert.deepEqual(gate.strategy.matrix.architecture, ["amd64", "arm64"])
  assert.equal(gate.strategy["fail-fast"], false)
  assert.deepEqual(gate.permissions, { contents: "read", packages: "read" })
  assert.equal(gate["continue-on-error"], undefined)
  assert.equal(jobs.release.if, undefined)
  assert.ok(gate.steps.every((step) => !step["continue-on-error"]))
  const scan = gate.steps.find((step) => step.run?.includes("scripts/scan-release-images.sh"))
  assert.match(scan.run, /sha256sum -c SHA256SUMS/u)
  assert.match(scan.run, /release-inputs\/identity\.env/u)
  assert.match(scan.run, /image-references verified-inputs image-security-reports/u)
  assert.match(scan.run, /release-image-inventory\.mjs upstream-env/u)
  assert.match(scan.run, /cp release-inputs\/runtime-images\.env verified-inputs\/runtime-images\.env/u)
  assert.match(scan.run, /"\$SCAN_PLATFORM" application/u)
  assert.deepEqual(jobs["image-indexes"].needs, ["prepare", "images", "worker-image"])
  assert.equal(jobs["hardened-images"], undefined)
  assert.doesNotMatch(workflow, /SECURITY_REBUILD_ID|deploy\/hardened\//u)
  assert.match(workflow, /BASELINE_WORKER_IMAGE=\$\{\{ needs\.prepare\.outputs\.baseline_worker \}\}/u)
  assert.equal(scan.env.RELEASE_VERSION, "${{ needs.prepare.outputs.release_version }}")
  assert.equal(scan.env.SOURCE_SHA, "${{ needs.prepare.outputs.source_sha }}")
  assert.equal(scan.env.SCAN_PLATFORM, "linux/${{ matrix.architecture }}")
  const upload = gate.steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"))
  assert.equal(upload.if, "always()")
  assert.equal(upload.with["if-no-files-found"], "error")
  assert.equal(upload.with.path, "image-security-reports/")
  assert.equal(upload.with.name, "image-security-reports-${{ matrix.architecture }}")
  assert.equal(upload.with["retention-days"], 30)
  const install = gate.steps.find((step) => step.name === "Install checksum-pinned Trivy")
  assert.match(install.run, /releases\/download\/v0\.75\.0\/trivy_0\.75\.0_Linux-64bit\.tar\.gz/u)
  const verify = install.run.indexOf("c6e65abddb348e25f10549df887045629cf28cc72453cd1c63acb717316b3f3f")
  assert.ok(verify > 0)
  assert.ok(verify < install.run.indexOf("tar -xzf"))
  assert.doesNotMatch(install.run, /install\.sh|\/latest\//u)
})

test("release, baseline maintenance and preflight select the intended vulnerability scope", () => {
  const maintenance = parse(readFileSync(path.join(root, ".github/workflows/maintain-baselines.yml"), "utf8"))
  const maintenanceScan = maintenance.jobs.security.steps.find(step => step.run?.includes("scripts/scan-release-images.sh"))
  assert.match(maintenanceScan.run, /"linux\/\$\{\{ matrix\.architecture \}\}" baseline/u)
  const preflight = parse(readFileSync(path.join(root, ".github/workflows/image-preflight.yml"), "utf8"))
  const freeze = preflight.jobs.freeze.steps.find(step => step.run?.includes("preflight/candidates.json"))
  assert.match(freeze.run, /deploy\/baselines\/images\.lock\.json/u)
  assert.match(freeze.run, /preflight\/release-inputs\/runtime-images\.env/u)
  const preflightScan = preflight.jobs.scan.steps.find(step => step.run?.includes("scripts/scan-release-images.sh"))
  assert.match(preflightScan.run, /"\$SCAN_PLATFORM" application/u)
})
const preflight = parse(workflow).jobs.prepare.steps.find(step => step.name === "Verify release authorization and identity")?.run

function check(t, overrides = {}) {
  assert.ok(preflight, "Release authorization step must be present")
  const directory = mkdtempSync(path.join(tmpdir(), "linksense-release-gate-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(path.join(directory, "gh"), `#!/usr/bin/env node
const args = process.argv.slice(2)
const request = args.join(" ")
if (process.env.FAKE_API_FAILURE === "1") process.exit(1)
if (args[0] === "release") process.exit(1)
if (request.includes("/actions/workflows/")) {
  const name = request.includes("ci.yml") ? "CI" : "SECURITY"
  const expectedEvents = name === "CI" ? "push" : "push,public,workflow_dispatch,schedule"
  if (process.env.WORKFLOW_EVENTS !== expectedEvents ||
      process.env.TARGET_SHA !== process.env.SOURCE_SHA ||
      !args.includes("branch=main") || !args.includes("head_sha=" + process.env.SOURCE_SHA))
    throw new Error("Checks must use the release commit, main and allowed events")
  if (process.env["FAKE_MISSING_" + name] !== "1")
    process.stdout.write("123\\thttps://github.com/example/linksense/actions/runs/123\\n")
} else if (request.includes("/actions/runs/123/jobs")) {
  if (process.env.FAKE_CODEQL === "success") process.stdout.write("456\\n")
} else if (args[1] === "repos/example/linksense") {
  process.stdout.write(process.env.FAKE_VISIBILITY + "\\n")
} else {
  throw new Error("Unexpected GitHub request: " + request)
}
`, { mode: 0o755 })
  const output = path.join(directory, "output")
  const result = spawnSync("bash", ["-c", `git() { return 1; }\n${preflight}`], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000,
    env: {
      PATH: `${directory}:${process.env.PATH}`,
      GITHUB_REPOSITORY: "example/linksense",
      GITHUB_REF: "refs/heads/main",
      GITHUB_REF_NAME: "main",
      GITHUB_ACTOR: "release-owner",
      GITHUB_TRIGGERING_ACTOR: "release-owner",
      RELEASE_ACTOR: "release-owner",
      GITHUB_SHA: "b".repeat(40),
      SOURCE_SHA: "a".repeat(40),
      GITHUB_RUN_ID: "123",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_OUTPUT: output,
      FAKE_VISIBILITY: "private",
      FAKE_CODEQL: "success",
      ...overrides,
    },
  })
  return { ...result, output }
}

for (const visibility of ["private", "public"]) {
  test(`${visibility} releases pass the existing checks on main`, (t) => {
    const result = check(t, { FAKE_VISIBILITY: visibility })
    assert.equal(result.status, 0, result.stderr)
    assert.match(readFileSync(result.output, "utf8"), /source_sha=a{40}/u)
  })
}

test("private releases do not require the public-only CodeQL job", (t) => {
  assert.equal(check(t, { FAKE_CODEQL: "skipped" }).status, 0)
})

for (const conclusion of ["skipped", "failure", "missing"]) {
  test(`public releases reject a ${conclusion} CodeQL job from an otherwise successful Security run`, (t) => {
    const result = check(t, { FAKE_VISIBILITY: "public", FAKE_CODEQL: conclusion })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /CodeQL must pass/u)
  })
}

for (const [name, overrides, message] of [
  ["unsupported visibility", { FAKE_VISIBILITY: "internal" }, /Unsupported repository visibility/u],
  ["another branch", { GITHUB_REF: "refs/heads/develop", GITHUB_REF_NAME: "develop" }, /must be dispatched from main/u],
  ["a tag named main", { GITHUB_REF: "refs/tags/main" }, /must be dispatched from main/u],
  ["another rerun actor", { GITHUB_TRIGGERING_ACTOR: "other-user" }, /Only LINKSENSE_RELEASE_ACTOR/u],
  ["another actor", { GITHUB_ACTOR: "other-user" }, /Only LINKSENSE_RELEASE_ACTOR/u],
  ["missing release actor", { RELEASE_ACTOR: "" }, /LINKSENSE_RELEASE_ACTOR is required/u],
  ["missing CI", { FAKE_MISSING_CI: "1" }, /CI must pass/u],
  ["missing Security", { FAKE_MISSING_SECURITY: "1" }, /Security must pass/u],
]) {
  test(`${name} blocks release preparation`, (t) => {
    const result = check(t, overrides)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, message)
  })
}

test("a GitHub API failure blocks preparation", (t) => {
  assert.notEqual(check(t, { FAKE_API_FAILURE: "1" }).status, 0)
})

const authorized = {
  GITHUB_REF: "refs/heads/main", GITHUB_REF_NAME: "main", RELEASE_ACTOR: "owner",
  GITHUB_ACTOR: "owner", GITHUB_TRIGGERING_ACTOR: "owner",
}

test("baseline maintenance fails before the first API call for an unset or mismatched release identity", () => {
  const { jobs } = parse(readFileSync(".github/workflows/maintain-baselines.yml", "utf8"))
  const step = jobs.prepare.steps.find(step => step.id === "identity")
  const run = overrides => spawnSync("bash", ["-c", 'gh() { echo contacted >&2; return 1; }\n' + step.run], {
    encoding: "utf8", env: { ...authorized, GITHUB_SHA: "abc", GITHUB_REPOSITORY: "example/repo", ...overrides },
  })
  assert.match(run({}).stderr, /contacted/u)
  for (const overrides of [{ RELEASE_ACTOR: "" }, { GITHUB_ACTOR: "other" },
    { GITHUB_TRIGGERING_ACTOR: "other" }, { GITHUB_REF: "refs/tags/main" }]) {
    const result = run(overrides)
    assert.notEqual(result.status, 0)
    assert.doesNotMatch(result.stderr, /contacted/u)
  }
})

test("failed-job reruns must reauthorize before registry writes, signing, production mirroring or baseline acceptance", () => {
  for (const file of ["maintain-baselines", "release", "release-agent-runtime", "release-agent-packages"]) {
    const { jobs } = parse(readFileSync(`.github/workflows/${file}.yml`, "utf8"))
    for (const [name, job] of Object.entries(jobs)) {
      if (!Object.values(job.permissions ?? {}).includes("write") && !job.environment && name !== "verified") continue
      const gate = job.steps[0]
      assert.equal(gate.env?.RELEASE_ACTOR, "${{ vars.LINKSENSE_RELEASE_ACTOR }}", `${file} / ${name}`)
      assert.equal(gate.if, undefined)
      assert.equal(gate["continue-on-error"], undefined)
      const run = overrides => spawnSync("bash", ["-ec", gate.run], { env: { ...authorized, ...overrides } }).status
      assert.equal(run({}), 0)
      for (const invalid of [{ RELEASE_ACTOR: "" }, { GITHUB_ACTOR: "other" }, { GITHUB_TRIGGERING_ACTOR: "other" }]) {
        assert.notEqual(run(invalid), 0)
      }
    }
  }
})

test("installation runners must match the native architecture before doing privileged host setup", () => {
  const { jobs } = parse(workflow)
  const gate = jobs["installation-smoke"].steps[0]
  assert.equal(gate.env?.ARCHITECTURE, "${{ matrix.platform.architecture }}")
  for (const [arch, machine] of [["amd64", "x86_64"], ["arm64", "aarch64"]]) {
    for (const cpu of ["x86_64", "aarch64", "other"]) {
      const result = spawnSync("bash", ["-ec", 'uname() { echo "$CPU"; }\n' + gate.run], {
        env: { ARCHITECTURE: arch, CPU: cpu },
      })
      assert.equal(result.status === 0, cpu === machine)
    }
  }
})

test("release publication does not wait for the manual ACR mirror", () => {
  const release = parse(workflow)
  assert.equal(release.jobs["mirror-acr"], undefined)
  assert.ok(!release.jobs.release.needs.includes("mirror-acr"))
  assert.doesNotMatch(workflow, /self-hosted/u)
})
