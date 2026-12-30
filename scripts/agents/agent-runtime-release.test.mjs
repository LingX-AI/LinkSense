import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { AGENT_RUNTIME_VERSION } from "../../packages/ai-adapter/dist/versions.js";
import { AGENT_RUNTIME_COMPATIBILITY } from "../../packages/shared/dist/index.js";
import { mirrorTargets, parseManifest } from "../release/release-image-mirror.mjs";
import {
  createRuntimeManifest, runtimeMirrorManifest, previousRuntimeImage, signRuntimeManifest,
} from "../agent-runtime-release.mjs";

const { parse } = createRequire(new URL("../../apps/api/package.json", import.meta.url))("yaml");
const image = `ghcr.io/lingx-ai/linksense-worker@sha256:${"a".repeat(64)}`;
const tag = `agent-runtime-v${AGENT_RUNTIME_VERSION.version}`;
const keys = generateKeyPairSync("ed25519");
const signingKey = keys.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
const publicKey = keys.publicKey.export({ format: "der", type: "spki" }).toString("base64");
const notes = "Updates Codex and Pi.";

test("signs the exact verified Worker image, native versions and rollback-compatible history contract", async () => {
  const manifest = await createRuntimeManifest(image, notes);
  const payload = JSON.parse(manifest);
  assert.equal(payload.digest, image.split("@")[1]);
  assert.deepEqual(payload.compatibility, AGENT_RUNTIME_COMPATIBILITY);
  assert.deepEqual(payload.components, AGENT_RUNTIME_VERSION.components);
  assert.deepEqual(payload.platforms, ["linux/amd64", "linux/arm64"]);
  assert.equal(payload.notes, notes);
  const signed = signRuntimeManifest(manifest, publicKey, signingKey);
  assert.equal(await previousRuntimeImage(tag, signed, publicKey), image);
  assert.equal(Buffer.from(signed.manifest, "base64").toString(), manifest);
  assert.deepEqual(Object.keys(signed).sort(), ["manifest", "signature"]);
  const mirror = parseManifest(runtimeMirrorManifest(manifest));
  const targets = mirrorTargets(mirror, { registry: "example.com", repository: "mirror/runtime" });
  assert.equal(targets.length, 1);
  assert.equal(targets[0].source, image);
  assert.equal(targets[0].tag, tag);
});

test("accepts a signed three-Agent predecessor without requiring Claude metadata", async () => {
  const previous = JSON.parse(await createRuntimeManifest(image, notes));
  previous.version = "0.3.0";
  delete previous.components.adapters.claude;
  delete previous.components.runtimes.claude;
  const signed = signRuntimeManifest(JSON.stringify(previous), publicKey, signingKey);
  assert.equal(await previousRuntimeImage("agent-runtime-v0.3.0", signed, publicKey), image);
});

test("rejects wrong keys, forged content, incompatible tags and unpinned Worker images", async () => {
  const manifest = await createRuntimeManifest(image, notes);
  const wrong = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).toString("base64");
  assert.throws(() => signRuntimeManifest(manifest, wrong, signingKey));
  assert.throws(() => signRuntimeManifest(manifest, publicKey, null));
  const signed = signRuntimeManifest(manifest, publicKey, signingKey);
  await assert.rejects(previousRuntimeImage("agent-runtime-v99.0.0", signed, publicKey));
  await assert.rejects(previousRuntimeImage(tag, signed, wrong));
  await assert.rejects(previousRuntimeImage(tag, { ...signed, manifest: Buffer.from(manifest + " ").toString("base64") }, publicKey));
  const incompatible = JSON.parse(manifest);
  assert.equal(incompatible.compatibility.history_format, 2);
  incompatible.compatibility.history_format = 1;
  const raw = Buffer.from(JSON.stringify(incompatible));
  assert.equal(await previousRuntimeImage(tag, {
    manifest: raw.toString("base64"),
    signature: sign(null, raw, keys.privateKey).toString("base64"),
  }, publicKey), null);
  await assert.rejects(createRuntimeManifest("ghcr.io/lingx-ai/linksense-worker:latest", notes));
  await assert.rejects(createRuntimeManifest(image.replace("linksense-worker", "other"), notes));
  await assert.rejects(createRuntimeManifest(image, "x".repeat(4001)));
});

test("runtime release checks product compatibility first and only builds the shared schemas", () => {
  const { jobs } = parse(readFileSync(".github/workflows/release-agent-runtime.yml", "utf8"));
  const freeze = jobs.prepare.steps.find(step => step.id === "freeze").run;
  const merge = jobs.index.steps.find(step => step.id === "merge").run;
  assert.doesNotMatch(freeze, /RESOURCE_AI_HARNESS_FORMAT/u);
  assert.match(freeze, /pnpm --dir deploy\/baselines\/tools install --prod --frozen-lockfile --ignore-workspace/u);
  assert.ok(freeze.indexOf("pnpm --filter @linksense/shared install") > freeze.indexOf('if [ -n "$previous_tag" ]'));
  for (const run of [freeze, merge]) {
    assert.match(run, /pnpm --filter @linksense\/shared install --frozen-lockfile --ignore-scripts/u);
    assert.doesNotMatch(run, /pnpm install|pnpm --filter .*ai-adapter/u);
  }
});

test("production signing is restricted to the gated main dispatch and its isolated signing step", () => {
  const { jobs } = parse(readFileSync(".github/workflows/release-agent-runtime.yml", "utf8"));
  assert.equal(jobs.publish.environment, "agent-runtime-production");
  assert.equal(jobs.publish.if,
    "success() && github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'");
  for (const [name, job] of Object.entries(jobs)) {
    if (name !== "publish") assert.equal(job.environment, undefined);
  }
  const signing = jobs.publish.steps.find(step => step.env?.LINKSENSE_AGENT_RUNTIME_SIGNING_KEY);
  assert.equal(signing?.env.LINKSENSE_AGENT_RUNTIME_SIGNING_KEY, "${{ secrets.LINKSENSE_AGENT_RUNTIME_SIGNING_KEY }}");
  assert.equal(signing.run, 'node scripts/agent-runtime-release.mjs sign "$TAG"');
});

test("both native preflights reach the local Docker build without requiring Buildx inspect formatting", () => {
  for (const [cpu, arch] of [["aarch64", "arm64"], ["x86_64", "amd64"]]) {
    const check = spawnSync("bash", ["-c", `
      uname() { echo "Linux $CPU"; }
      git() { test "$*" = "rev-parse HEAD" && echo "$GITHUB_SHA"; }
      docker() {
        if [[ "$*" = "buildx inspect default" ]]; then echo "Driver: docker"; return; fi
        if [[ "$*" != "buildx build "* ]]; then exit 2; fi
        echo "$*"
        exit 32
      }
      source scripts/agents/verify-agent-runtime-candidate.sh
    `], {
      encoding: "utf8", timeout: 5_000,
      env: { PATH: process.env.PATH, CPU: cpu, ARCHITECTURE: arch, GITHUB_SHA: "a".repeat(40),
        GITHUB_RUN_ID: "101", GITHUB_RUN_ATTEMPT: "1", LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY: publicKey },
    });
    assert.equal(check.status, 32, check.stderr);
    assert.ok(check.stdout.startsWith(`buildx build --builder default --load --platform linux/${arch} `));
  }
});

test("branch checks build native runtime candidates without publishing or obtaining production secrets", () => {
  const { on, jobs } = parse(readFileSync(".github/workflows/verify-application-images.yml", "utf8"));
  const job = jobs["runtime-candidate"];
  assert.equal(on.workflow_dispatch.inputs.previous_runtime_source.type, "string");
  assert.equal(jobs.prepare.if, "github.ref == 'refs/heads/main'");
  assert.match(job.if, /github\.ref != 'refs\/heads\/main'/u);
  assert.equal(job.if.includes("github.ref_type == 'branch'"), true);
  assert.deepEqual(job.permissions, { contents: "read" });
  assert.deepEqual(job.strategy.matrix.include.map(item => item.runner), ["ubuntu-24.04", "ubuntu-24.04-arm"]);
  assert.equal(job.environment, undefined);
  assert.equal(job.steps.find(step => step.uses?.startsWith("actions/checkout@")).with["persist-credentials"], false);
  const script = readFileSync("scripts/agents/verify-agent-runtime-candidate.sh", "utf8");
  assert.match(JSON.stringify(job), /verify-agent-runtime-candidate\.sh/u);
  assert.doesNotMatch(JSON.stringify(job) + script, /secrets\.|docker push|--push|gh release|type=registry|SIGNING_KEY|--write/u);
  assert.match(script, /git merge-base --is-ancestor/u);
  assert.match(script, /^git archive "\$previous" \| tar -x -C "\$scratch"$/mu);
  assert.doesNotMatch(script, /git archive "\$GITHUB_SHA"/u);
  assert.match(script, /-f "\$scratch\/deploy\/docker\/Dockerfile\.runner" --target worker/u);
  assert.match(script, /\(cd "\$source" && bash scripts\/stage-agent-packages\.sh/u);
  assert.match(script, /deploy\/baselines\/Dockerfile.runtime/u);
  assert.match(script, /deploy\/docker\/Dockerfile.runner/u);
  assert.match(script, /! command -v codex/u);
  assert.match(script, /worker-isolation-smoke\.mjs/u);
  assert.match(script, /bash scripts\/agents\/agent-runtime-history-smoke\.sh/u);
  const history = readFileSync("scripts/agents/agent-runtime-history-smoke.sh", "utf8");
  assert.match(history, /seed upgrade rollback/u);
  assert.match(history, /agent-runtime-history-smoke\.mjs/u);
});

test("only the authorized workflow can sign native, scanned runtime images without changing the latest product", () => {
  const source = readFileSync(".github/workflows/release-agent-runtime.yml", "utf8");
  const { on, jobs } = parse(source);
  assert.deepEqual(Object.keys(on), ["workflow_dispatch"]);
  assert.match(source, /refs\/heads\/main/u);
  assert.match(source, /LINKSENSE_RELEASE_ACTOR/u);
  assert.match(source, /ci\.yml security\.yml/u);
  assert.match(source, /codeql/u);
  assert.match(source, /verify-proof/u);
  assert.deepEqual(jobs.build.strategy.matrix.include.map(item => item.runner), ["ubuntu-24.04", "ubuntu-24.04-arm"]);
  assert.equal(jobs.build.steps.find(step => step.id === "build").with.targets, "worker");
  assert.match(JSON.stringify(jobs.build), /worker-isolation-smoke/u);
  assert.match(JSON.stringify(jobs.build), /agent-runtime-history-smoke/u);
  assert.deepEqual(jobs.security.strategy.matrix.architecture, ["amd64", "arm64"]);
  assert.match(source, /scan-release-images\.sh .+ agent-runtime/u);
  assert.deepEqual(jobs.publish.needs, ["prepare", "index", "security"]);
  assert.match(source, /--latest=false/u);
  assert.doesNotMatch(source, /continue-on-error|push.*main/u);
  assert.equal(source.match(/secrets\.LINKSENSE_AGENT_RUNTIME_SIGNING_KEY/gu)?.length, 1);
  assert.match(JSON.stringify(jobs.publish), /secrets\.LINKSENSE_AGENT_RUNTIME_SIGNING_KEY/u);
  const recipe = readFileSync("deploy/docker/Dockerfile.runner", "utf8");
  assert.match(recipe, /AS controller[\s\S]*?ENV LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY=/u);
  assert.doesNotMatch(recipe, /SIGNING_KEY/u);
  assert.match(readFileSync("deploy/docker/runner-bake.hcl", "utf8"), /LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY = LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY/u);
  assert.match(readFileSync(".github/workflows/release.yml", "utf8"), /vars\.LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY/u);
});
