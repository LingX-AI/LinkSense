import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

import { baselineInputs, baselineFingerprint } from "../../deploy/baselines/tools/baseline-images.mjs";
import { checkBaselineAdoption, baselineDockerfiles } from "../images/baseline-adoption.mjs";
import { checkDevelopmentBaseline, prepareDevelopmentCodexRuntime } from "./dev-codex-runtime.mjs";

test("Codex remains runnable by the task user after the BuildKit pnpm cache is detached", () => {
  for (const recipe of ["Dockerfile.runner", "Dockerfile.dev-codex"]) {
    const source = readFileSync(resolve("deploy/docker", recipe), "utf8");
    const layers = source.split(/^RUN /mu);
    const install = layers.findIndex(layer => layer.includes('add --global "@openai/codex@'));
    assert.ok(install > 0, recipe);
    assert.match(layers[install], /--mount=type=cache,.*target=\/pnpm\/store/u);
    // With pnpm 12, even package-import-method=copy otherwise leaves the CLI
    // pointing into /pnpm/store/v11/links, outside the final filesystem.
    assert.match(layers[install], /add --global "@openai\/codex@[^"]+"[^\n]*--config\.enable-global-virtual-store=false/u);
    assert.ok(layers.slice(install + 1).some(layer =>
      !layer.startsWith("--mount") && layer.includes("setpriv --reuid=1001 --regid=1000") &&
      (layer.includes("codex --version") || layer.includes("assertCodexRuntimeVersion"))
    ), recipe);
  }
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "linksense-dev-codex-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const input of baselineInputs) cpSync(resolve(input), join(root, input), { recursive: true, filter: path => !path.split(/[\\/]/u).includes("node_modules") });
  for (const name of [...Object.keys(baselineDockerfiles), "deploy/docker/Dockerfile.dev-codex"]) cpSync(resolve(name), join(root, name));
  const versionPath = join(root, "apps/runner/src/codex/runtime-version.json");
  mkdirSync(dirname(versionPath), { recursive: true });
  const recorded = '{\n  "version": "0.154.0"\n}\n';
  writeFileSync(versionPath, recorded);
  const baseline = JSON.parse(readFileSync("deploy/baselines/images.lock.json", "utf8"));
  baseline.recipeFingerprint = baselineFingerprint(root);
  const lock = join(root, "deploy/baselines/images.lock.json");
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, JSON.stringify(baseline));
  return { root, baseline, upgrade: () => writeFileSync(versionPath, '{\n  "version": "0.168.0"\n}\n') };
}

test("development overlays the pin on a Codex-free baseline and reuses the cached image without Git", t => {
  const f = fixture(t);
  const calls = [];
  const environment = prepareDevelopmentCodexRuntime({ PATH: "/test" }, f.root, {
    execute: (command, args) => {
      calls.push([command, args[0]]);
      return args.at(-1).split(":")[1];
    },
  });
  assert.match(environment.BASELINE_WORKER_IMAGE, /^linksense-dev-codex:[a-f0-9]{64}$/u);
  assert.deepEqual(calls, [["docker", "image"]]);
});

test("a Codex update changes the overlay without invalidating the production environment baseline", t => {
  const f = fixture(t);
  f.upgrade();
  assert.equal(checkBaselineAdoption(f.root).id, f.baseline.id);
  const calls = [];
  const execute = (command, args, options) => {
    calls.push({ command, args, options });
    assert.equal(command, "docker");
    if (args[0] === "image") throw new Error("not built");
    assert.equal(args[0], "build");
    return "";
  };
  const result = prepareDevelopmentCodexRuntime({}, f.root, { execute });
  assert.match(result.BASELINE_WORKER_IMAGE, /^linksense-dev-codex:[a-f0-9]{64}$/u);
  const build = calls.find(call => call.command === "docker" && call.args[0] === "build");
  assert.ok(build);
  assert.ok(build.args.includes(`BASELINE_WORKER_IMAGE=${f.baseline.runtimes.worker}`));
  assert.ok(build.args.includes("deploy/docker/Dockerfile.dev-codex"));
  const cached = prepareDevelopmentCodexRuntime({}, f.root, {
    execute: (_, args) => args[0] === "image" ? result.BASELINE_WORKER_IMAGE.split(":")[1] : assert.fail("rebuilt cached image"),
  });
  assert.equal(cached.BASELINE_WORKER_IMAGE, result.BASELINE_WORKER_IMAGE);
  assert.equal(checkBaselineAdoption(f.root).id, f.baseline.id);
});

test("development still rejects other changed runtime recipes and never starts a build", t => {
  const f = fixture(t);
  f.upgrade();
  const recipe = join(f.root, "deploy/baselines/Dockerfile.runtime");
  writeFileSync(recipe, readFileSync(recipe, "utf8") + "\n# changed environment\n");
  assert.throws(() => checkDevelopmentBaseline(f.root), /Maintain and verify/u);
});

test("development rejects an invalid pin and unverified Docker defaults", t => {
  const f = fixture(t);
  writeFileSync(join(f.root, "apps/runner/src/codex/runtime-version.json"), '{"version":"latest"}');
  assert.throws(() => checkDevelopmentBaseline(f.root));
  f.upgrade();
  const worker = join(f.root, "deploy/docker/Dockerfile.runner");
  writeFileSync(worker, readFileSync(worker, "utf8").replace(/^ARG BASELINE_WORKER_IMAGE=.+$/mu, "ARG BASELINE_WORKER_IMAGE=unverified:latest"));
  assert.throws(() => checkDevelopmentBaseline(f.root), /Adopt the verified baseline/u);
});

test("a failed local Codex build stops startup instead of reusing an old worker", t => {
  const f = fixture(t);
  f.upgrade();
  assert.throws(() => prepareDevelopmentCodexRuntime({}, f.root, {
    execute: (command, args) => {
      assert.equal(command, "docker");
      if (args[0] === "image") throw new Error("not built");
      throw new Error("Codex installation failed");
    },
  }), /Codex installation failed/u);
});
