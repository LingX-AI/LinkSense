import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "../..");
const lockPath = "deploy/agent-packages/builder.lock.json";
const dockerfilePath = "deploy/docker/Dockerfile.agent-packages";
const nodeImage = /^ghcr\.io\/lingx-ai\/linksense-runtime-node@sha256:[0-9a-f]{64}$/u;
const workerImage = /^ghcr\.io\/lingx-ai\/linksense-runtime-worker@sha256:[0-9a-f]{64}$/u;

function dockerfileDefault(source, name) {
  const values = [...source.matchAll(new RegExp(`^ARG ${name}=([^\\n]+)$`, "gmu"))];
  assert.equal(values.length, 1, `Expected one ${name} argument in ${dockerfilePath}`);
  return values[0][1];
}

export function readAgentPackageBuilder(directory = root) {
  const lock = JSON.parse(readFileSync(resolve(directory, lockPath), "utf8"));
  assert.deepEqual(Object.keys(lock).sort(), ["images", "schemaVersion"]);
  assert.equal(lock.schemaVersion, 1);
  assert.deepEqual(Object.keys(lock.images).sort(), ["node", "worker"]);
  assert.match(lock.images.node, nodeImage);
  assert.match(lock.images.worker, workerImage);
  const dockerfile = readFileSync(resolve(directory, dockerfilePath), "utf8");
  assert.equal(dockerfileDefault(dockerfile, "BASELINE_NODE_IMAGE"), lock.images.node);
  assert.equal(dockerfileDefault(dockerfile, "BASELINE_WORKER_IMAGE"), lock.images.worker);
  return lock.images;
}

export function checkAgentPackageBuilderCompatibility(directory = root) {
  const images = readAgentPackageBuilder(directory);
  const baseline = JSON.parse(
    readFileSync(resolve(directory, "deploy/baselines/images.lock.json"), "utf8"),
  );
  assert.equal(images.node, baseline.runtimes.node, "Update the Agent package builder Node image");
  assert.equal(images.worker, baseline.runtimes.worker, "Update the Agent package builder Worker image");
  return images;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const images = readAgentPackageBuilder();
  process.stdout.write(`BASELINE_NODE_IMAGE=${images.node}\nBASELINE_WORKER_IMAGE=${images.worker}\n`);
}
