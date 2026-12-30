import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { AGENT_RUNTIME_VERSION, PACKAGED_AGENT_KINDS } from "../../packages/ai-adapter/src/versions.ts";
import {
  checkAgentPackageBuilderCompatibility,
  readAgentPackageBuilder,
} from "./agent-package-builder.mjs";
import { packageManifest } from "../agent-package-release.mjs";

const { parse, parseAllDocuments } = createRequire(new URL("../../apps/api/package.json", import.meta.url))("yaml");

test("the API and Agent runtimes resolve one version of each AI SDK package", () => {
  const { packages } = parseAllDocuments(readFileSync("pnpm-lock.yaml", "utf8")).at(-1).toJS();
  const versions = new Map();
  for (const key of Object.keys(packages)) {
    if (!key.startsWith("ai@") && !key.startsWith("@ai-sdk/")) continue;
    const name = key.slice(0, key.lastIndexOf("@"));
    assert(!versions.has(name), `Duplicate AI SDK versions: ${versions.get(name)}, ${key}`);
    versions.set(name, key);
  }
  assert.equal(versions.get("ai"), `ai@${AGENT_RUNTIME_VERSION.components.runtimes["ai-sdk"]}`);
});

test("the DeepSeek Harness lock keeps ACP and MCP without bundling standalone apps, Office or speech engines", () => {
  const lock = readFileSync("packages/ai-adapter/src/dsh-bridge/pnpm-lockfile.yaml", "utf8");
  const { packages } = parseAllDocuments(lock).at(-1).toJS();
  const names = Object.keys(packages).map(key => key.slice(0, key.lastIndexOf("@")));
  assert(names.includes("@deepseek-ai/dsh-acp"));
  assert(names.includes("@deepseek-ai/dsh-mcp-client"));
  assert(names.includes("@deepseek-ai/dsh-tool-registry-native"));
  assert(names.includes("@deepseek-ai/dsh-working-directory-context"));
  assert(names.includes("@deepseek-ai/dsh-session-data-persisted"));
  const excluded = [
    "@deepseek-ai/dsh-web-frontend",
    "@deepseek-ai/dsh-client-ui-sidebar-documentpreview",
    "@deepseek-ai/dsh-experimental-inspector",
    "@deepseek-ai/dsh-sdk-app",
    "@deepseek-ai/dsh-sdk-minimal",
    "@deepseek-ai/dsh-cua-mcp",
    "@deepseek-ai/dsh-upstream-skills",
    "@deepseek-ai/dsh-read-aloud-bundle",
    "@deepseek-ai/dsh-office-frame-forwarding-bundle",
    "@deepseek-ai/libreoffice-kit",
    "sherpa-onnx-",
  ];
  assert.deepEqual(names.filter(name => excluded.some(prefix => name.startsWith(prefix))), []);
});

test("the frozen DSH install uses the ACP and MCP patches shipped by the adapter", () => {
  const bridge = "packages/ai-adapter/src/dsh-bridge";
  const workspace = parse(readFileSync(join(bridge, "pnpm-workspace.yaml"), "utf8"));
  const lock = parseAllDocuments(readFileSync(join(bridge, "pnpm-lockfile.yaml"), "utf8")).at(-1).toJS();
  for (const component of ["dsh-acp", "dsh-mcp-client"]) {
    const name = "@deepseek-ai/" + component + "@" + AGENT_RUNTIME_VERSION.components.runtimes.dsh;
    const patch = readFileSync(join(bridge, workspace.patchedDependencies[name]), "utf8").replaceAll("\r\n", "\n");
    assert.equal(lock.patchedDependencies[name], createHash("sha256").update(patch).digest("hex"));
  }
});

test("Dev Host drops orphaned DeepSeek Harness packages on a frozen reinstall", () => {
  const workspace = parse(readFileSync("packages/ai-adapter/src/dsh-bridge/pnpm-workspace.yaml", "utf8"));
  assert.equal(workspace.modulesCacheMaxAge, 0);
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "agent-package-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const arch of ["amd64", "arm64"]) {
    for (const kind of ["codex", "pi", "dsh", "claude"]) {
      writeFileSync(join(root, `linksense-agent-${kind}-linux-${arch}.tar.gz`), kind + arch);
    }
  }
  return root;
}

test("the signing job binds the exact eight files to the pinned runtime, rejecting edits", (t) => {
  const root = fixture(t);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const run = tag => spawnSync(process.execPath, ["scripts/agent-package-release.mjs", root, tag], {
    env: {
      LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
      LINKSENSE_AGENT_RUNTIME_SIGNING_KEY: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    },
  });
  const tag = "agent-packages-v" + AGENT_RUNTIME_VERSION.version;
  assert.notEqual(run(tag + ".1").status, 0);
  assert.equal(run(tag).status, 0);
  const envelope = JSON.parse(readFileSync(join(root, "agent-packages.json")));
  const bytes = Buffer.from(envelope.manifest, "base64");
  const signature = Buffer.from(envelope.signature, "base64");
  assert(verify(null, bytes, publicKey, signature));
  const { files, format, ...runtime } = JSON.parse(bytes);
  assert.deepEqual(runtime, AGENT_RUNTIME_VERSION);
  assert.equal(format, 1);
  for (const arch of ["amd64", "arm64"]) {
    assert.deepEqual(Object.keys(files[arch]).sort(), ["claude", "codex", "dsh", "pi"])
    for (const kind of ["codex", "pi", "dsh", "claude"]) {
      assert.deepEqual(files[arch][kind], {
        sha256: createHash("sha256").update(kind + arch).digest("hex"), bytes: (kind + arch).length,
      });
    }
  }
  bytes[1] ^= 1;
  assert(!verify(null, bytes, publicKey, signature));
});

test("product and runtime preparation require matching signed GitHub and CDN manifests before image builds", async t => {
  const root = fixture(t);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const env = {
    PATH: root + ":" + process.env.PATH,
    GITHUB_REPOSITORY: "example/repo",
    LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN: "packages.example.org",
  };
  const version = AGENT_RUNTIME_VERSION.version;
  const manifest = await packageManifest(root);
  const signed = value => {
    const bytes = Buffer.from(JSON.stringify(value));
    return JSON.stringify({ manifest: bytes.toString("base64"), signature: sign(null, bytes, privateKey).toString("base64") });
  };
  const original = signed(manifest);
  writeFileSync(join(root, "gh"), `#!/bin/sh
test "$*" = "release download agent-packages-v${version} --repo example/repo --pattern agent-packages.json --output -" || exit 1
printf %s "$ORIGIN"`, { mode: 0o755 });
  writeFileSync(join(root, "curl"), `#!/bin/bash
test "\${!#}" = "https://packages.example.org/linksense/agent-packages/v${version}/agent-packages.json" || exit 1
printf %s "$CDN"`, { mode: 0o755 });
  const run = (origin, cdn = origin, extra = {}) => spawnSync(process.execPath, ["scripts/agent-package-release.mjs", "--verify-mirror"], {
    env: { ...env, ORIGIN: origin, CDN: cdn, ...extra }, encoding: "utf8", timeout: 5_000,
  });
  const correct = run(original);
  assert.equal(correct.status, 0, correct.stderr);
  assert.notEqual(run(original, original + "\n").status, 0);
  assert.notEqual(run(original, original, { LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN: "packages.example.org/path" }).status, 0);
  assert.notEqual(run(JSON.stringify({ ...JSON.parse(original), signature: "AAAA" })).status, 0);
  assert.notEqual(run(signed({ ...manifest, components: {} })).status, 0);
  delete manifest.files.arm64.dsh;
  assert.notEqual(run(signed(manifest)).status, 0);
  for (const workflow of ["release", "release-agent-runtime"]) {
    const { jobs } = parse(readFileSync(`.github/workflows/${workflow}.yml`, "utf8"));
    const step = jobs.prepare.steps.find(step => step.run?.includes("--verify-mirror"));
    assert.equal(step.env.LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN, "${{ vars.LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN }}");
    assert.equal(step.env.LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY, "${{ vars.LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY }}");
    assert.equal(step["continue-on-error"], undefined);
  }
});

test("a missing, empty, linked or unexpected package is never signed", async t => {
  const root = fixture(t);
  const target = join(root, "linksense-agent-dsh-linux-arm64.tar.gz");
  rmSync(target);
  await assert.rejects(packageManifest(root), /ENOENT/u);
  symlinkSync("linksense-agent-pi-linux-arm64.tar.gz", target);
  await assert.rejects(packageManifest(root), /Unexpected Agent archive/u);
  rmSync(target);
  writeFileSync(target, "");
  await assert.rejects(packageManifest(root), /Unexpected Agent archive/u);
  writeFileSync(target, "archive");
  writeFileSync(join(root, "unknown"), "bad");
  await assert.rejects(packageManifest(root), /Unexpected Agent release files/u);
});

test("all eight archives must unpack and pass Trivy before the scan job exposes any digests", t => {
  const { scan } = parse(readFileSync(".github/workflows/release-agent-packages.yml", "utf8")).jobs;
  const script = scan.steps.find(step => step.run?.includes("> verified.sha256")).run;
  assert(!script.includes("curl"));
  const dir = mkdtempSync(join(tmpdir(), "agent-scan-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const assets = fixture(t);
  mkdirSync(join(dir, "packages"));
  mkdirSync(join(dir, "trivy"));
  writeFileSync(join(dir, "trivy/trivy"), `#!/usr/bin/env bash
set -eu
test "$*" = "rootfs --scanners vuln --severity HIGH,CRITICAL --exit-code 1 unpacked"
touch scanned
for f in packages/*.tar.gz; do test -s "unpacked/\${f##*/}/\${f##*/}"; done
exit "$SCAN_STATUS"
`, { mode: 0o755 });
  const run = (code = 0) => {
    rmSync(join(dir, "unpacked"), { recursive: true, force: true });
    rmSync(join(dir, "scanned"), { force: true });
    return spawnSync("bash", ["-euc", script], {
      cwd: dir, env: { PATH: process.env.PATH, RUNNER_TEMP: dir, SCAN_STATUS: String(code) },
    });
  };
  const files = readdirSync(assets);
  const pack = name => assert.equal(spawnSync("tar", ["-czf", join(dir, "packages", name), "-C", assets, name]).status, 0);
  files.slice(0, -1).forEach(pack);
  assert.notEqual(run().status, 0);
  assert(!existsSync(join(dir, "scanned")));
  writeFileSync(join(dir, "packages", files.at(-1)), "broken");
  assert.notEqual(run().status, 0);
  assert(!existsSync(join(dir, "scanned")));
  pack(files.at(-1));
  assert.notEqual(run(1).status, 0);
  assert(existsSync(join(dir, "scanned")));
  assert(!existsSync(join(dir, "verified.sha256")));
  assert.equal(run().status, 0);
  assert.equal(readFileSync(join(dir, "verified.sha256"), "utf8").trim().split("\n").length, 8);
});

test("the publish job signs only scanned archives alongside a checkout with workspace packages", t => {
  const { scan, publish } = parse(readFileSync(".github/workflows/release-agent-packages.yml", "utf8")).jobs;
  const archives = fixture(t);
  const checkout = mkdtempSync(join(tmpdir(), "agent-publish-"));
  t.after(() => rmSync(checkout, { recursive: true, force: true }));
  mkdirSync(join(checkout, "packages/shared"), { recursive: true });
  for (const file of ["scripts/agent-package-release.mjs", "scripts/agent-runtime-release.mjs",
    "packages/ai-adapter/package.json", "packages/ai-adapter/src/versions.ts"]) cpSync(file, join(checkout, file));
  const temp = join(checkout, "runner temp");
  const downloadPath = job => job.steps.find(step => step.with?.pattern === "agent-packages-*").with.path;
  const staged = resolve(checkout, downloadPath(publish).replace("${{ runner.temp }}", temp));
  cpSync(archives, staged, { recursive: true });
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const env = {
    PATH: process.env.PATH, RUNNER_TEMP: temp, TAG: "agent-packages-v" + AGENT_RUNTIME_VERSION.version,
    GITHUB_SHA: "example", NOTES: "example",
    LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    LINKSENSE_AGENT_RUNTIME_SIGNING_KEY: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
  };
  const run = (script, cwd = checkout) => spawnSync("bash", ["-euc", script], { cwd, env, encoding: "utf8" });
  const digest = scan.steps.find(step => step.run?.includes("> verified.sha256")).run.trim().split("\n").at(-1);
  const check = publish.steps.find(step => step.run?.includes("diff -u verified.sha256")).run;
  const sign = publish.steps.find(step => step.env?.LINKSENSE_AGENT_RUNTIME_SIGNING_KEY).run;
  const scanRoot = join(temp, "scan");
  cpSync(archives, join(scanRoot, downloadPath(scan)), { recursive: true });
  assert.equal(run(digest, scanRoot).status, 0);
  cpSync(join(scanRoot, "verified.sha256"), join(checkout, "verified.sha256"));
  const result = run(`${check}\n${sign}`);
  assert.equal(result.status, 0, result.stderr);
  const command = publish.steps.find(step => step.run?.includes("gh release create")).run;
  const release = run(`gh() { printf '%s\\n' "$@"; }\n${command}`);
  assert.equal(release.status, 0, release.stderr);
  const args = release.stdout.trim().split("\n");
  const files = args.slice(args.indexOf(env.TAG) + 1, args.indexOf("--latest=false"));
  assert.deepEqual(files.sort(), [...readdirSync(archives), "agent-packages.json"].map(name => join(staged, name)).sort());
  writeFileSync(join(staged, readdirSync(archives)[0]), "tampered");
  assert.notEqual(run(check).status, 0);
});

test("only a gated manual release signs both verified native builds, without taking over latest", () => {
  const workflow = parse(readFileSync(".github/workflows/release-agent-packages.yml", "utf8"));
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.equal(workflow.concurrency.group, "linksense-release");
  const { prepare, build, scan, publish } = workflow.jobs;
  assert.match(prepare.steps[0].run, /ci.yml security.yml/u);
  assert.match(prepare.steps[0].run, /GITHUB_TRIGGERING_ACTOR/u);
  const packageWorkflow = JSON.stringify(workflow);
  assert.doesNotMatch(packageWorkflow, /baseline-adoption|deploy\/baselines\/images\.lock\.json|Dockerfile\.runner/u);
  assert.match(packageWorkflow, /scripts\/agents\/agent-package-builder\.mjs/u);
  assert.doesNotMatch(JSON.stringify(build), /stage-agent-packages|worker-isolation-smoke/u);
  assert.deepEqual(build.strategy.matrix.include, [
    { architecture: "amd64", runner: "ubuntu-24.04" },
    { architecture: "arm64", runner: "ubuntu-24.04-arm" },
  ]);
  assert.equal(scan.needs, "build");
  assert.deepEqual(publish.needs, ["prepare", "scan"]);
  assert.match(publish.if, /refs\/heads\/main/u);
  assert.equal(publish.environment, "agent-runtime-production");
  assert.doesNotMatch(JSON.stringify([prepare, build, scan]), /SIGNING_KEY/u);
  assert.equal(publish.steps.filter(step => step.env?.LINKSENSE_AGENT_RUNTIME_SIGNING_KEY).length, 1);
  assert.doesNotMatch(JSON.stringify(publish), /pnpm install/u);
  assert.deepEqual(Object.keys(workflow.jobs), ["prepare", "build", "scan", "publish"]);
  assert.match(
    publish.steps.find(step => step.run?.includes("gh release create")).run,
    /--latest=false/u
  );
  assert.doesNotMatch(JSON.stringify(workflow), /OSS_ACCESS_KEY|OSS_BUCKET|ossutil/u);
  const reminder = publish.steps.at(-1);
  assert.equal(reminder.env.TAG, "${{ needs.prepare.outputs.tag }}");
  assert.equal(
    reminder.env.LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN,
    "${{ vars.LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN }}"
  );
  assert.match(reminder.run, /GITHUB_STEP_SUMMARY/u);
  assert.match(reminder.run, /scripts\/agents\/mirror-agent-packages\.sh/u);
  assert.match(reminder.run, /agent-packages\.json/u);
});

test("each native build copies its archives after the same image passes offline smoke", t => {
  const { build } = parse(readFileSync(".github/workflows/release-agent-packages.yml", "utf8")).jobs;
  const step = build.steps.find(step => step.run?.includes("docker run"));
  const temp = mkdtempSync(join(tmpdir(), "agent package runner "));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const destination = join(temp, "packages");
  const image = "linksense-agent-packages-smoke:package-check";
  const commands = [
    ["buildx", "build", "--platform", "linux/arm64", "--file", "deploy/docker/Dockerfile.agent-packages",
      "--build-arg", "BASELINE_NODE_IMAGE=node-test", "--build-arg", "BASELINE_WORKER_IMAGE=worker-test",
      "--target", "smoke", "--load", "--tag", image, "."],
    ["run", "--rm", "--pull", "never", "--network", "none", image],
    ["create", "--pull", "never", "--network", "none", image],
    ["cp", "smoke-container:/opt/linksense/agent-archives/.", destination],
    ["rm", "smoke-container"],
  ];
  const run = fail => spawnSync("bash", ["-c", `
docker() {
  printf '%s\\n' "$@" >&2
  if [[ "$1" == "$FAIL" ]]; then return 17; fi
  case "$1" in
    create) echo smoke-container ;;
    cp) test -d "$RUNNER_TEMP/packages" ;;
  esac
}
${step.run}`], {
    env: { PATH: process.env.PATH, RUNNER_TEMP: temp, ARCHITECTURE: "arm64",
      BASELINE_NODE_IMAGE: "node-test", BASELINE_WORKER_IMAGE: "worker-test", FAIL: fail },
    encoding: "utf8",
  });
  assert.deepEqual(step.env, {
    ARCHITECTURE: "${{ matrix.architecture }}",
    BASELINE_NODE_IMAGE: "${{ needs.prepare.outputs.node }}",
    BASELINE_WORKER_IMAGE: "${{ needs.prepare.outputs.worker }}",
  });
  const built = run("");
  assert.equal(built.status, 0, built.stderr);
  assert.deepEqual(built.stderr.trim().split("\n"), commands.flat());
  for (const [command, count] of [["buildx", 1], ["run", 2], ["create", 3], ["cp", 5], ["rm", 5]]) {
    const failed = run(command);
    assert.equal(failed.status, 17, failed.stderr);
    assert.deepEqual(failed.stderr.trim().split("\n"), commands.slice(0, count).flat());
  }
});

test("Agent package builds use their own pinned builder instead of product image baselines", () => {
  const images = readAgentPackageBuilder();
  assert.match(images.node, /^ghcr\.io\/lingx-ai\/linksense-runtime-node@sha256:[a-f0-9]{64}$/u);
  assert.match(images.worker, /^ghcr\.io\/lingx-ai\/linksense-runtime-worker@sha256:[a-f0-9]{64}$/u);
  const dockerfile = readFileSync("deploy/docker/Dockerfile.agent-packages", "utf8");
  assert.doesNotMatch(dockerfile, /deploy\/baselines|Dockerfile\.runner|runner-bake/u);
  assert.match(dockerfile, /FROM \$\{BASELINE_NODE_IMAGE\} AS toolchain/u);
  assert.match(dockerfile, /FROM \$\{BASELINE_WORKER_IMAGE\} AS smoke/u);
  assert.match(dockerfile, /agent-packages-smoke\.mjs/u);
  assert.match(dockerfile, /agent-packages-install-smoke\.mjs/u);
  assert.match(dockerfile, /if ! codex --version >\/dev\/null 2>&1/u);
  assert.match(dockerfile, /rm -rf \/artifacts.*mkdir -p \/artifacts/su);
  assert.match(dockerfile, /dsh-runtime-smoke\.mjs/u);
  assert.match(dockerfile, /^FROM scratch AS agent-packages\nCOPY --from=packaged-agents \/artifacts\/ \/$/mu);
  assert.match(dockerfile, /^COPY --from=packaged-agents \/artifacts \/opt\/linksense\/agent-archives$/mu);
  const [archiveStages, smokeStages] = dockerfile.split(/\nFROM .* AS runner-build\n/u);
  const manifests = [...archiveStages.matchAll(/^COPY ((?:apps|packages)\/[^ ]+\/package\.json) /gmu)];
  assert.deepEqual(manifests.map(([, filename]) => filename).sort(), [
    "apps/runner/package.json", "packages/ai-adapter/package.json", "packages/shared/package.json",
  ]);
  assert.doesNotMatch(archiveStages, /^COPY apps\/runner\s|@linksense\/runner/mu);
  assert.match(smokeStages, /^COPY apps\/runner apps\/runner$/mu);
  assert.match(archiveStages, /agent-packages\.mjs split-claude \/opt\/linksense-adapter \/opt\/linksense\/agents\/claude/u);
  assert.match(archiveStages, /^COPY --from=package-build \/opt\/linksense\/agents\/claude \/opt\/linksense\/agents\/claude$/mu);
  assert.match(smokeStages, /agent-packages\.mjs split-claude \/opt\/linksense-runner \/opt\/linksense\/agents\/claude/u);
  const unpacked = smokeStages.match(/for agent in ([a-z ]+); do/u)?.[1].split(" ");
  assert.deepEqual(unpacked, [...PACKAGED_AGENT_KINDS]);
  const startup = readFileSync("deploy/agent-packages/smoke.mjs", "utf8");
  assert.match(startup, /for \(const harness of PACKAGED_AGENT_KINDS\) \{\s+await probeHarnessStartup\(/u);
  const installer = readFileSync("deploy/agent-packages/install-smoke.mjs", "utf8");
  assert.equal([...installer.matchAll(/for \(const kind of PACKAGED_AGENT_KINDS\)/gu)].length, 2);
  assert.match(installer, /assert\.deepEqual\(await packages\.installed\(AGENT_RUNTIME_VERSION\), \[\.\.\.PACKAGED_AGENT_KINDS\]\)/u);
});

test("the Agent package builder follows the verified product Worker runtime", () => {
  const images = checkAgentPackageBuilderCompatibility();
  const baseline = JSON.parse(readFileSync("deploy/baselines/images.lock.json", "utf8"));
  assert.deepEqual(images, {
    node: baseline.runtimes.node,
    worker: baseline.runtimes.worker,
  });
});

test("only the Controller receives the public CDN domain, never the upload credentials", () => {
  const variable = "LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN";
  const recipe = readFileSync("deploy/docker/Dockerfile.runner", "utf8");
  const bake = readFileSync("deploy/docker/runner-bake.hcl", "utf8");
  const release = readFileSync(".github/workflows/release.yml", "utf8");
  const step = Object.values(parse(release).jobs).flatMap(job => job.steps ?? [])
    .find(step => step.with?.targets === "runner,worker");
  assert.equal(step.env[variable], "${{ vars." + variable + " }}");
  assert.match(recipe.split(" AS controller\n")[1].split("\nFROM ")[0], /ENV LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN=/u);
  assert.match(bake.split('target "runner"')[1].split('target "worker"')[0], /LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN = LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN/u);
  assert.doesNotMatch(bake.split('target "worker"')[1], /CDN_DOMAIN/u);
  assert.doesNotMatch(bake + recipe + release, /OSS_ACCESS_KEY|OSS_BUCKET/u);
});

function mirrorFixture(t) {
  const root = fixture(t);
  const temp = mkdtempSync(join(tmpdir(), "agent-package-mirror-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const tag = "agent-packages-v" + AGENT_RUNTIME_VERSION.version;
  const env = {
    PATH: process.env.PATH,
    RUNNER_TEMP: temp,
    TAG: tag,
    OSS_ACCESS_KEY_ID: randomUUID(),
    OSS_ACCESS_KEY_SECRET: randomUUID(),
    OSS_BUCKET: "example-bucket",
    LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
  const sign = spawnSync(process.execPath, ["scripts/agent-package-release.mjs", root, tag], { env: {
    LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY: env.LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY,
    LINKSENSE_AGENT_RUNTIME_SIGNING_KEY: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
  } });
  assert.equal(sign.status, 0);
  writeFileSync(join(temp, "ossutil"), `#!/usr/bin/env bash
set -eu
test "$1" = api
op="$2"
test -n "$OSS_ACCESS_KEY_ID" && test -n "$OSS_ACCESS_KEY_SECRET"
[[ "$*" != *"$OSS_ACCESS_KEY_ID"* && "$*" != *"$OSS_ACCESS_KEY_SECRET"* ]]
shift 2
while (( $# )); do
  case "$1" in
    --key) key=$2 ;;
    --bucket) test "$2" = example-bucket ;;
    --body) file=\${2#file://} ;;
    --forbid-overwrite=true) immutable=1 ;;
  esac
  shift
done
name=\${key##*/}
test "$key" = "linksense/agent-packages/v${AGENT_RUNTIME_VERSION.version}/$name"
object="$RUNNER_TEMP/$name"
echo "$op $name" >> "$RUNNER_TEMP/actions"
case "$op" in
  head-object)
    if test "$name" = "\${DENIED:-}"; then echo "Http Status Code: 403." >&2; exit 2; fi
    if test "$name" = "\${TIMEOUT:-}"; then echo "Request timeout" >&2; exit 2; fi
    if ! test -f "$object"; then echo "Http Status Code: 404." >&2; exit 2; fi ;;
  get-object) cat "$object" ;;
  put-object)
    test "$immutable" = 1
    test ! -e "$object"
    if test "$name" = "\${WAIT_FOR_PEER:-}"; then
      for attempt in {1..100}; do
        test -f "$RUNNER_TEMP/linksense-agent-codex-linux-arm64.tar.gz" && break
        sleep 0.02
      done
      test -f "$RUNNER_TEMP/linksense-agent-codex-linux-arm64.tar.gz"
    fi
    if test "$name" = agent-packages.json; then
      for archive in linksense-agent-*.tar.gz; do cmp "$archive" "$RUNNER_TEMP/$archive"; done
    fi
    if test "$name" = "\${FAIL:-}"; then echo "$OSS_ACCESS_KEY_SECRET" >&2; exit 2; fi
    cp "$file" "$object" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const run = (extra = {}) => {
    const result = spawnSync("bash", ["scripts/agents/mirror-agent-packages.sh", root], {
      env: { ...env, ...extra }, encoding: "utf8", timeout: 15_000,
    });
    for (const value of [env.OSS_ACCESS_KEY_ID, env.OSS_ACCESS_KEY_SECRET]) {
      assert(!(result.stdout + result.stderr).includes(value));
    }
    return result.status;
  };
  const actions = () => existsSync(join(temp, "actions")) ? readFileSync(join(temp, "actions"), "utf8").trim().split("\n") : [];
  return { root, temp, run, actions };
}

test("the mirror verifies the entire signed set before contacting OSS", t => {
  const { root, run, actions } = mirrorFixture(t);
  assert.notEqual(run({ TAG: "agent-packages-v1.2.3-invalid" }), 0);
  assert.notEqual(run({ OSS_ACCESS_KEY_SECRET: "" }), 0);
  assert.notEqual(run({ LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY: generateKeyPairSync("ed25519").publicKey
    .export({ format: "der", type: "spki" }).toString("base64") }), 0);
  writeFileSync(join(root, "linksense-agent-pi-linux-arm64.tar.gz"), "tampered");
  assert.notEqual(run(), 0);
  assert.deepEqual(actions(), []);
});

test("the mirror refuses an envelope that the Controller would reject even with valid signed bytes", t => {
  const { root, run, actions } = mirrorFixture(t);
  const file = join(root, "agent-packages.json");
  const signed = JSON.parse(readFileSync(file));
  writeFileSync(file, JSON.stringify({ ...signed, extra: true }));
  assert.notEqual(run(), 0);
  writeFileSync(file, JSON.stringify({ ...signed, signature: signed.signature + "!" }));
  assert.notEqual(run(), 0);
  assert.deepEqual(actions(), []);
});

test("the mirror transfers independent archives concurrently and waits for all of them before the manifest", t => {
  const { run, actions } = mirrorFixture(t);
  assert.equal(run({ WAIT_FOR_PEER: "linksense-agent-codex-linux-amd64.tar.gz" }), 0);
  assert.equal(actions().at(-1), "put-object agent-packages.json");
});

test("a partial mirror retries only missing archives, committing the signed manifest last", t => {
  const { temp, run, actions } = mirrorFixture(t);
  const asset = "linksense-agent-dsh-linux-amd64.tar.gz";
  assert.notEqual(run({ FAIL: asset }), 0);
  assert(!existsSync(join(temp, "agent-packages.json")));
  assert(actions().includes("put-object " + asset));
  const offset = actions().length;
  assert.equal(run(), 0);
  const retried = actions().slice(offset);
  assert(retried.includes("get-object linksense-agent-codex-linux-amd64.tar.gz"));
  assert.equal(retried.at(-1), "put-object agent-packages.json");
  assert.equal(new Set(actions().filter(action => action.startsWith("put-object"))).size, 9);
  assert.equal(run(), 0);
  assert.equal(actions().filter(action => action.startsWith("put-object")).length, 10);
  assert.equal(actions().at(-1), "get-object agent-packages.json");
});

test("the mirror refuses denied reads and never replaces a conflicting OSS object", t => {
  const { temp, run, actions } = mirrorFixture(t);
  const asset = "linksense-agent-claude-linux-amd64.tar.gz";
  assert.notEqual(run({ DENIED: asset }), 0);
  assert.notEqual(run({ TIMEOUT: "linksense-agent-pi-linux-arm64.tar.gz" }), 0);
  writeFileSync(join(temp, asset), "different");
  assert.notEqual(run(), 0);
  assert.equal(readFileSync(join(temp, asset), "utf8"), "different");
  assert(!actions().some(action => action.startsWith("put-object")));
});
