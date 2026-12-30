import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

import { checkBaselineAdoption } from "../images/baseline-adoption.mjs";
import { sourceFingerprint } from "../source-fingerprint.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const versionPath = "apps/runner/src/codex/runtime-version.json";
const versionSchema = z.strictObject({ version: z.string().regex(/^\d+\.\d+\.\d+$/u) });
const label = "com.linksense.development.codex";

export function checkDevelopmentBaseline(directory = repositoryRoot) {
  const baseline = checkBaselineAdoption(directory);
  const { version } = versionSchema.parse(JSON.parse(readFileSync(resolve(directory, versionPath), "utf8")));
  return { baseline, version };
}

export function prepareDevelopmentCodexRuntime(environment, directory = repositoryRoot, { execute = execFileSync } = {}) {
  const state = checkDevelopmentBaseline(directory);
  const registry = environment.LINKSENSE_NODE_PACKAGE_REGISTRY_URL || "https://registry.npmjs.org/";
  const fingerprint = createHash("sha256")
    .update(sourceFingerprint(directory, ["deploy/docker/Dockerfile.dev-codex", versionPath]))
    .update(state.baseline.runtimes.worker).update(registry).digest("hex");
  const image = `linksense-dev-codex:${fingerprint}`;
  let installed;
  try {
    installed = execute("docker", ["image", "inspect", "--format", `{{index .Config.Labels ${JSON.stringify(label)}}}`, image], {
      cwd: directory, encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch { installed = undefined; }
  if (installed !== fingerprint) {
    console.log(`[dev] Preparing local Codex ${state.version} runtime`);
    execute("docker", ["build", "--file", "deploy/docker/Dockerfile.dev-codex", "--tag", image,
      "--label", `${label}=${fingerprint}`,
      "--build-arg", `BASELINE_WORKER_IMAGE=${state.baseline.runtimes.worker}`,
      "--build-arg", `LINKSENSE_NODE_PACKAGE_REGISTRY_URL=${registry}`, "."], {
      cwd: directory, env: environment, stdio: "inherit", timeout: 20 * 60_000,
    });
  }
  return { ...environment, BASELINE_WORKER_IMAGE: image };
}
