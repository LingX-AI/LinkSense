import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const files = {
  development: "docker-compose.yml",
  productionOverlay: "deploy/compose/docker-compose.production.yml",
  releaseCommon: "deploy/release/compose.common.yml",
  rootEnv: ".env.example",
  installer: "deploy/release/linksense-installer.sh",
  ci: ".github/workflows/ci.yml",
  operations: "docs/development/ai-agent-durable-sessions-operations.md",
};

test("durable World init and credentials are wired into self-hosted Compose and docs", async () => {
  const [development, productionOverlay, releaseCommon, rootEnv, ci, operations] =
    await Promise.all(
      [
        files.development,
        files.productionOverlay,
        files.releaseCommon,
        files.rootEnv,
        files.ci,
        files.operations,
      ].map((file) => readFile(file, "utf8")),
    );

  for (const compose of [development, releaseCommon]) {
    assert.match(compose, /^  world-init:$/mu);
    assert.match(compose, /entrypoint: \["node", "dist\/harness\/world-init\.js"\]/u);
    assert.match(compose, /WORKFLOW_POSTGRES_URL: \$\{WORKFLOW_POSTGRES_URL:-\}/u);
    assert.match(
      compose,
      /WORKFLOW_POSTGRES_ENCRYPTION_KEYS: \$\{WORKFLOW_POSTGRES_ENCRYPTION_KEYS:-\}/u,
    );
    assert.match(
      compose,
      /LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID: \$\{LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID:-linksense-harness-v1\}/u,
    );
    assert.match(compose, /profiles: \["world"\]/u);
    assert.doesNotMatch(
      compose,
      /WORKFLOW_POSTGRES_URL: \$\{WORKFLOW_POSTGRES_URL:\?/u,
      "World configuration must remain opt-in for existing installations",
    );
  }
  assert.match(productionOverlay, /^  world-init:$/mu);
  assert.match(rootEnv, /^WORKFLOW_POSTGRES_URL=$/mu);
  assert.match(rootEnv, /^WORKFLOW_POSTGRES_ENCRYPTION_KEYS=$/mu);
  assert.match(rootEnv, /^LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID=linksense-harness-v1$/mu);
  assert.match(ci, /Verify one-shot World initialization/u);
  assert.match(ci, /Run Supervisor Worker gateway and MCP integration test/u);
  assert.match(operations, /world-init/u);
  assert.match(operations, /transaction pooling/u);
  assert.match(operations, /LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID/u);
});

test("release installer strict environment parser accepts durable World variables", async () => {
  const installer = await readFile(files.installer, "utf8");
  assert.match(installer, /runtime:WORKFLOW_POSTGRES_URL/u);
  assert.match(installer, /runtime:WORKFLOW_POSTGRES_ENCRYPTION_KEYS/u);
  assert.match(installer, /runtime:LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID/u);
  assert.match(installer, /WORKFLOW_POSTGRES_ENCRYPTION_KEYS\)/u);
  assert.doesNotMatch(
    installer,
    /rm -rf .*WORKFLOW_POSTGRES|unset .*WORKFLOW_POSTGRES/u,
  );
});
