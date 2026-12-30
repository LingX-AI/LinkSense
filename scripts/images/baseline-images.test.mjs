import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { baselineSchema, baselineInputs, baselineFingerprint, readBaseline, runtimeNames, serviceNames, vendorComponents, runtimeEnvironment, serviceEnvironment, parseServiceEnvironment, validateMaintenanceProof, writeScanInputs } from "../../deploy/baselines/tools/baseline-images.mjs";
import { verifyOfficeLayers } from "../../deploy/baselines/tools/verify-office-layer.mjs";
const { parse } = createRequire(new URL("../../apps/api/package.json", import.meta.url))("yaml");

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "linksense-baseline-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const input of baselineInputs) cpSync(resolve(input), join(directory, input), { recursive: true, filter: source => !source.split(/[\\/]/u).includes("node_modules") });
  mkdirSync(join(directory, "apps/api/src"), { recursive: true });
  writeFileSync(join(directory, "apps/api/src/example.ts"), "initial business source");
  const reference = name => `ghcr.io/lingx-ai/linksense-${name}@sha256:${"a".repeat(64)}`;
  const baseline = { schemaVersion: 1, id: "baseline-123-1", recipeFingerprint: baselineFingerprint(directory), sourceCommit: "b".repeat(40), workflowUrl: "https://github.com/LingX-AI/LinkSense/actions/runs/123", builtAt: "2026-10-06T00:00:00Z", runtimes: Object.fromEntries(runtimeNames.map(name => [name, reference(`runtime-${name}`)])), services: Object.fromEntries(serviceNames.map(name => [name, reference(vendorComponents[name] ?? name.toLowerCase())])) };
  baseline.services.MINIO = `docker.io/pgsty/silo@sha256:${"a".repeat(64)}`;
  baseline.services.BUSYBOX = `docker.io/library/busybox@sha256:${"a".repeat(64)}`;
  const file = join(directory, "images.lock.json");
  writeFileSync(file, JSON.stringify(baseline));
  return { directory, file, baseline };
}
test("business-only edits reuse the exact verified runtime and vendor baseline", t => {
  const { directory, file, baseline } = fixture(t);
  writeFileSync(join(directory, "apps/api/src/example.ts"), "updated business source");
  writeFileSync(join(directory, "package.json"), JSON.stringify({ version: "99.0.0" }));
  assert.equal(readBaseline(file, directory).recipeFingerprint, baseline.recipeFingerprint);
});
test("Codex upgrades reuse the verified environment and only invalidate the Worker layer", t => {
  const { directory, file, baseline } = fixture(t);
  const pin = join(directory, "apps/runner/src/codex/runtime-version.json");
  mkdirSync(dirname(pin), { recursive: true });
  writeFileSync(pin, JSON.stringify({ version: "1.0.1" }));
  assert.equal(readBaseline(file, directory).recipeFingerprint, baseline.recipeFingerprint);
  assert.doesNotMatch(readFileSync("deploy/baselines/Dockerfile.runtime", "utf8"), /@openai\/codex|codex-runtime-version/u);
  assert.doesNotMatch(readFileSync(".github/workflows/maintain-baselines.yml", "utf8"), /--entrypoint codex/u);
});
test("dependency locks and heavy runtime recipes must be maintained before an application build", t => {
  for (const input of ["deploy/runtime/python/uv.lock", "deploy/runtime/node/pnpm-lock.yaml", "deploy/baselines/Dockerfile.runtime", "deploy/baselines/runtime-bake.hcl"]) {
    const { directory, file } = fixture(t);
    writeFileSync(join(directory, input), readFileSync(join(directory, input), "utf8") + "\nchanged");
    assert.throws(() => readBaseline(file, directory), /Maintain and verify a new baseline/u);
  }
});
test("missing roles, mutable references, extra roles and foreign runtime packages fail closed", t => {
  const { baseline } = fixture(t);
  for (const mutate of [data => delete data.runtimes.worker, data => { data.runtimes.node = "ghcr.io/lingx-ai/linksense-runtime-node:latest"; }, data => { data.runtimes.extra = data.runtimes.node; }, data => { data.runtimes.api = data.runtimes.node; }, data => { data.services.POSTGRES = "postgres:16"; }]) {
    const data = structuredClone(baseline); mutate(data);
    assert.throws(() => baselineSchema.parse(data));
  }
});
test("a vendor role cannot resolve to an unverified original image", t => {
  const { directory, file, baseline } = fixture(t);
  baseline.services.POSTGRES = `docker.io/library/postgres@sha256:${"c".repeat(64)}`;
  writeFileSync(file, JSON.stringify(baseline));
  assert.throws(() => readBaseline(file, directory), /Unverified vendor baseline/u);
});
test("the maintenance scan reuses the full architecture-aware release gate without hiding any service", t => {
  const { directory, baseline } = fixture(t);
  const output = join(directory, "scan-inputs"); writeScanInputs(baseline, output);
  for (const [name, runtime] of Object.entries({ api: "api", web: "web", migrate: "node", runner: "node", worker: "worker" })) assert.equal(readFileSync(join(output, "image-references", name), "utf8").trim(), baseline.runtimes[runtime]);
  assert.equal(readFileSync(join(output, "release-inputs/upstream-images.env"), "utf8").trim().split("\n").length, 8);
  assert.match(runtimeEnvironment(baseline), /BASELINE_WORKER_IMAGE=ghcr\.io\/lingx-ai\/linksense-runtime-worker@sha256:/u);
});
test("runtime baseline builds contain no application server payload or product Release publication", () => {
  const dockerfile = readFileSync("deploy/baselines/Dockerfile.runtime", "utf8");
  assert.doesNotMatch(dockerfile, /COPY apps\/api|COPY apps\/web|COPY apps\/runner apps\/runner|dist\/index\.js/u);
  const workflow = readFileSync(".github/workflows/maintain-baselines.yml", "utf8");
  assert.match(workflow, /workflow_dispatch:/u);
  assert.doesNotMatch(workflow, /publish-release\.mjs|gh release create|refs\/tags\/v/u);
  assert.match(workflow, /needs: \[assemble, security, storage-upgrade\]/u);
});
test("baseline maintenance builds all components natively and only accepts scanned, publicly readable images", () => {
  const workflow = parse(readFileSync(".github/workflows/maintain-baselines.yml", "utf8"));
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.deepEqual(Object.keys(workflow.jobs), ["prepare", "build-runtime", "build", "assemble", "security", "storage-upgrade", "verified"]);
  assert.deepEqual(
    workflow.jobs.build.strategy.matrix.component.map(component => component.name).sort(),
    ["runtime-web", ...Object.values(vendorComponents)].sort(),
  );
  const runtimes = workflow.jobs["build-runtime"];
  assert.deepEqual(runtimes.strategy.matrix.platform, [
    { architecture: "amd64", runner: "ubuntu-24.04" },
    { architecture: "arm64", runner: "ubuntu-24.04-arm" },
  ]);
  const bake = runtimes.steps.find(step => step.id === "runtime");
  assert.deepEqual(bake.with, {
    source: ".",
    files: "deploy/baselines/runtime-bake.hcl",
    push: true,
    provenance: "mode=min",
    sbom: true,
  });
  assert.match(readFileSync(bake.with.files, "utf8"), /targets = \["runtime-node", "runtime-api", "runtime-worker"\]/u);
  const verify = runtimes.steps.find(step => step.run?.includes("containerimage.digest"));
  assert.match(verify.run, /for component in node api worker/u);
  assert.match(verify.run, /verify-kernel-headers\.mjs/u);
  assert.deepEqual(workflow.jobs.assemble.needs, ["prepare", "build", "build-runtime"]);
  const assemble = workflow.jobs.assemble.steps.find(step => step.run?.includes("baseline-images.mjs assemble"));
  assert.ok(assemble.run.indexOf("verify-office-layer.mjs") >= 0);
  assert.ok(assemble.run.indexOf("verify-office-layer.mjs") < assemble.run.indexOf("baseline-images.mjs assemble"));
  const build = workflow.jobs.build.steps.find(s => s.id === "build");
  assert.match(build.with["build-args"], /matrix\.component\.name == 'runtime-web' && format\('NGINX_IMAGE=\{0\}', env\.UPSTREAM_IMAGE\)/u);
  assert.doesNotMatch(build.with["build-args"], /^\s*NGINX_IMAGE=\$\{\{ env\.UPSTREAM_IMAGE \}\}$/mu);
  assert.deepEqual(workflow.jobs.build.strategy.matrix.platform.map(p => p.runner), ["ubuntu-24.04", "ubuntu-24.04-arm"]);
  assert.deepEqual(workflow.jobs.security.strategy.matrix.architecture, ["amd64", "arm64"]);
  assert.deepEqual(workflow.jobs.verified.needs, ["assemble", "security", "storage-upgrade"]);
  assert.deepEqual(workflow.jobs.verified.permissions, { contents: "read" });
  assert.match(workflow.jobs.verified.steps.find(s => s.run?.includes("anonymous") || s.name?.includes("anonymous")).run, /docker logout ghcr\.io/u);
  assert.match(workflow.jobs.prepare.steps.find(s => s.id === "identity").run, /CodeQL must pass/u);
  assert.doesNotMatch(JSON.stringify(workflow), /continue-on-error/u);
});
function officeManifests(changeLayers = ({ layers }) => layers) {
  const manifestBytes = new Map();
  const store = (repository, payload) => {
    const raw = JSON.stringify({ schemaVersion: 2, ...payload });
    const digest = `sha256:${createHash("sha256").update(raw).digest("hex")}`;
    manifestBytes.set(`${repository}@${digest}`, raw);
    return digest;
  };
  const layer = (name, size) => ({ digest: `sha256:${createHash("sha256").update(name).digest("hex")}`, size });
  const references = ["node", "api", "worker"].map(component => {
    const repository = `ghcr.io/lingx-ai/linksense-runtime-${component}`;
    const manifests = ["amd64", "arm64"].map(architecture => {
      const layers = [layer(`${architecture}-node`, 10)];
      if (component !== "node") layers.push(layer(`${architecture}-office`, 200), layer(`${architecture}-${component}`, 5));
      const digest = store(repository, { layers: changeLayers({ component, architecture, layers, layer }) });
      return { digest, platform: { os: "linux", architecture, ...(architecture === "arm64" ? { variant: "v8" } : {}) } };
    });
    manifests.push({ digest: `sha256:${"0".repeat(64)}`, platform: { os: "unknown", architecture: "unknown" } });
    return `${repository}@${store(repository, { manifests })}`;
  });
  return { references, manifestBytes, inspect: reference => manifestBytes.get(reference) };
}
test("the assembled manifests must share the compressed Office layer immediately after Node on both architectures", () => {
  const { references, inspect } = officeManifests();
  const shared = verifyOfficeLayers(references, inspect);
  assert.deepEqual(shared.map(({ architecture, size }) => [architecture, size]), [["amd64", 200], ["arm64", 200]]);
  assert.notEqual(shared[0].digest, shared[1].digest);

  for (const changeLayers of [
    ({ component, architecture, layers }) => component === "worker" && architecture === "arm64" ? layers.filter((_, i) => i !== 1) : layers,
    ({ component, architecture, layers, layer }) => component === "worker" && architecture === "arm64" ? [layers[0], layer("rebuilt Office", 200), layers[2]] : layers,
    ({ component, architecture, layers }) => component === "worker" && architecture === "arm64" ? [layers[1], layers[0], layers[2]] : layers,
  ]) {
    const changed = officeManifests(changeLayers);
    assert.throws(() => verifyOfficeLayers(changed.references, changed.inspect), /linux\/arm64/u);
  }
});
test("the Office layer gate hashes the returned index and manifest bytes", () => {
  const { references, inspect, manifestBytes } = officeManifests();
  for (const reference of manifestBytes.keys()) {
    assert.throws(() => verifyOfficeLayers(references, candidate =>
      candidate === reference ? `${inspect(candidate)}\n` : inspect(candidate),
    ), /Manifest bytes do not match/u);
  }
});
test("frozen service inputs reject duplicates, omitted roles and mutable references", t => {
  const { baseline } = fixture(t);
  const valid = serviceEnvironment(baseline);
  assert.deepEqual(parseServiceEnvironment(valid), baseline.services);
  for (const contents of [valid + valid.split("\n")[0] + "\n", valid.replace(/^IMAGE_POSTGRES=.+\n/u, ""), valid.replace(/@sha256:[a-f0-9]{64}/u, ":latest")]) assert.throws(() => parseServiceEnvironment(contents));
});
test("maintenance checks a digest-pinned vendor index and freezes its canonical reference", t => {
  const { directory } = fixture(t);
  const tool = "deploy/baselines/tools/baseline-images.mjs";
  const require = createRequire(resolve(tool));
  mkdirSync(join(directory, "node_modules"));
  symlinkSync(dirname(require.resolve("zod/package.json")), join(directory, "node_modules/zod"), "dir");

  const indexContents = JSON.stringify({
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.index.v1+json",
    manifests: [
      { digest: `sha256:${"a".repeat(64)}`, platform: { os: "linux", architecture: "amd64" } },
      { digest: `sha256:${"b".repeat(64)}`, platform: { os: "linux", architecture: "arm64", variant: "v8" } },
    ],
  });
  const digest = `sha256:${createHash("sha256").update(indexContents).digest("hex")}`;
  const repository = "quay.io/docling-project/docling-serve-cpu";
  const pinnedReference = `${repository}:v1.40.0@${digest}`;
  const sources = join(directory, "deploy/baselines/upstream-images.json");
  writeFileSync(sources, JSON.stringify({ ...JSON.parse(readFileSync(sources, "utf8")), DOCLING: pinnedReference }));

  const index = join(directory, "index.json");
  const requests = join(directory, "requests");
  const bin = join(directory, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "docker"), `#!/bin/sh
set -eu
test "$1 $2 $3 $4" = "buildx imagetools inspect --raw"
printf '%s\\n' "$5" >> "$TEST_REGISTRY_REQUESTS"
cat "$TEST_REGISTRY_INDEX"
`, { mode: 0o700 });
  writeFileSync(index, indexContents);
  const freeze = output => spawnSync(process.execPath, [join(directory, tool), "freeze", output], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TEST_REGISTRY_INDEX: index,
      TEST_REGISTRY_REQUESTS: requests,
    },
  });

  const output = join(directory, "frozen");
  const valid = freeze(output);
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(parseServiceEnvironment(readFileSync(join(output, "upstream-images.env"), "utf8")).DOCLING, `${repository}@${digest}`);
  assert.ok(readFileSync(requests, "utf8").trim().split("\n").includes(pinnedReference));

  writeFileSync(index, `${indexContents}\n`);
  const mismatched = freeze(join(directory, "mismatched"));
  assert.notEqual(mismatched.status, 0);
  assert.match(mismatched.stderr, /Image index digest does not match the pinned reference\./u);
});
test("only successful maintenance of the exact main source can prove a baseline", t => {
  const { baseline } = fixture(t);
  const proof = { id: 123, run_attempt: 1, head_sha: baseline.sourceCommit, head_branch: "main", event: "workflow_dispatch", conclusion: "success", path: ".github/workflows/maintain-baselines.yml", repository: { full_name: "LingX-AI/LinkSense" } };
  assert.equal(validateMaintenanceProof(baseline, proof).id, 123);
  for (const override of [{ id: 124 }, { run_attempt: 0 }, { head_sha: "c".repeat(40) }, { head_branch: "develop" }, { conclusion: "failure" }, { conclusion: null }, { path: ".github/workflows/release.yml" }, { repository: { full_name: "other/repo" } }]) assert.throws(() => validateMaintenanceProof(baseline, { ...proof, ...override }));
});
test("the baseline CLI still validates inputs when invoked through a symlink", t => {
  const { directory } = fixture(t);
  const link = join(directory, "baseline-cli.mjs");
  symlinkSync(resolve("deploy/baselines/tools/baseline-images.mjs"), link);
  const result = spawnSync(process.execPath, [link, "verify", join(directory, "missing-lock.json")], { encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /ENOENT/u);
});
