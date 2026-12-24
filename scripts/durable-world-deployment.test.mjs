import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const files = {
  development: "docker-compose.yml",
  productionOverlay: "deploy/compose/docker-compose.production.yml",
  releaseCommon: "deploy/release/compose.common.yml",
  rootEnv: ".env.example",
  installer: "deploy/release/linksense-installer.sh",
  host: "deploy/release/linksense-host.sh",
  cli: "deploy/release/linksense-cli.sh",
  ci: ".github/workflows/ci.yml",
  operations: "docs/development/ai-agent-durable-sessions-operations.md",
};

function shellFunction(source, name) {
  const match = source.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, "mu"));
  assert.ok(match, `${name} must exist`);
  return match[0];
}

test("durable World init and managed credentials are wired into self-hosted Compose and docs", async () => {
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
    assert.match(compose, /^  world-db-init:$/mu);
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
    assert.match(compose, /WORKFLOW_POSTGRES_MANAGED: \$\{WORKFLOW_POSTGRES_MANAGED:-false\}/u);
    assert.match(compose, /CREATE ROLE %I LOGIN PASSWORD %L/u);
    assert.match(compose, /CREATE DATABASE %I OWNER %I/u);
    assert.match(compose, /profiles: \["world"\]/u);
    for (const service of ["world-init", "runner"]) {
      const section = compose.match(new RegExp(`^  ${service}:\\n([\\s\\S]*?)(?=^  [a-z-]+:|^networks:|^volumes:)`, "mu"))?.[1];
      assert.match(section, /LINKSENSE_BUSINESS_POSTGRES_URL: .*postgres:5432.*POSTGRES_DB/u);
      assert.doesNotMatch(section, /^      DATABASE_URL:/mu);
    }
    assert.doesNotMatch(
      compose,
      /WORKFLOW_POSTGRES_URL: \$\{WORKFLOW_POSTGRES_URL:\?/u,
      "Compose must still allow explicit opt-out when no World is configured",
    );
  }
  assert.match(productionOverlay, /^  world-db-init:$/mu);
  assert.match(productionOverlay, /^  world-init:$/mu);
  assert.match(rootEnv, /^WORKFLOW_POSTGRES_MANAGED=false$/mu);
  assert.match(rootEnv, /^WORKFLOW_POSTGRES_URL=$/mu);
  assert.match(rootEnv, /^WORKFLOW_POSTGRES_ENCRYPTION_KEYS=$/mu);
  assert.match(rootEnv, /^LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID=linksense-harness-v1$/mu);
  assert.match(ci, /Verify one-shot World initialization/u);
  assert.match(ci, /Run Supervisor Worker gateway and MCP integration test/u);
  assert.doesNotMatch(ci, /world_postgres:\n[^\n]*\n    if: github.event_name == 'push'/u);
  assert.match(ci, /test "\$WORLD_POSTGRES" = success/u);
  assert.match(operations, /world-db-init/u);
  assert.match(operations, /world-init/u);
  assert.match(operations, /transaction pooling/u);
  assert.match(operations, /LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID/u);
});

test("release installer generates credentials on managed opt-in and preserves explicit external settings", async () => {
  const installer = await readFile(files.installer, "utf8");
  const host = await readFile(files.host, "utf8");
  const cli = await readFile(files.cli, "utf8");
  assert.match(installer, /runtime:WORKFLOW_POSTGRES_URL/u);
  assert.match(installer, /runtime:WORKFLOW_POSTGRES_ENCRYPTION_KEYS/u);
  assert.match(installer, /runtime:WORKFLOW_POSTGRES_MANAGED/u);
  assert.match(installer, /runtime:WORKFLOW_POSTGRES_PASSWORD/u);
  assert.match(installer, /runtime:LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID/u);
  assert.match(installer, /WORKFLOW_POSTGRES_ENCRYPTION_KEYS\)/u);
  assert.doesNotMatch(
    installer,
    /rm -rf .*WORKFLOW_POSTGRES|unset .*WORKFLOW_POSTGRES/u,
  );
  assert.match(
    installer,
    /write_and_activate_runtime_env\(\) \{[\s\S]*?resources\/compose\.common\.yml[\s\S]*?ensure_harness_world_env/u,
  );
  assert.match(
    installer,
    /start_stack\(\) \{[\s\S]*?prepare_harness_world\n  activate_release_services/u,
  );
  assert.equal((installer.match(/compose run --rm migrate\n  prepare_harness_world\n  activate_release_services/gu) ?? []).length, 2);
  assert.match(host, /^prepare_harness_world\(\) \{/mu);
  assert.match(host, /compose --profile world run --rm world-db-init/u);
  assert.match(host, /compose --profile world run --rm world-init/u);
  assert.match(cli, /compose config --quiet\n  prepare_harness_world\n  activate_release_services/u);

  const functions = ["random_hex", "random_base64_32", "ensure_harness_world_env"]
    .map((name) => shellFunction(installer, name))
    .join("\n");
  const result = spawnSync("/bin/sh", ["-s"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, WORKFLOW_POSTGRES_MANAGED: "true" },
    input: `set -eu
fail() { printf 'FAIL:%s\\n' "$1" >&2; exit 1; }
${functions}
ensure_harness_world_env
printf '%s\\n' "$WORKFLOW_POSTGRES_MANAGED" "$WORKFLOW_POSTGRES_URL" "$WORKFLOW_POSTGRES_PASSWORD" "$WORKFLOW_POSTGRES_ENCRYPTION_KEYS" "$LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID"
`,
  });
  assert.equal(result.status, 0, result.stderr);
  const [managed, url, password, keysJson, deploymentId] = result.stdout.trim().split("\n");
  assert.equal(managed, "true");
  assert.match(password, /^[a-f0-9]{64}$/u);
  assert.equal(url, `postgresql://linksense_world:${password}@postgres:5432/linksense_world`);
  const keys = JSON.parse(keysJson);
  assert.equal(keys.length, 1);
  assert.equal(keys[0].id, "world-v1");
  assert.equal(Buffer.from(keys[0].key, "base64").length, 32);
  assert.ok(Date.parse(keys[0].from) <= Date.now());
  assert.equal(deploymentId, "linksense-harness-v1");

  const externalKeys = JSON.stringify([
    { id: "external", from: "2020-01-01T00:00:00.000Z", key: Buffer.alloc(32, 3).toString("base64") },
  ]);
  const external = spawnSync("/bin/sh", ["-s"], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      WORKFLOW_POSTGRES_URL: "postgresql://world:pw@db.example:5432/world",
      WORKFLOW_POSTGRES_ENCRYPTION_KEYS: externalKeys,
    },
    input: `set -eu
fail() { printf 'FAIL:%s\\n' "$1" >&2; exit 1; }
${functions}
ensure_harness_world_env
printf '%s\\n' "$WORKFLOW_POSTGRES_MANAGED" "$WORKFLOW_POSTGRES_URL" "$WORKFLOW_POSTGRES_ENCRYPTION_KEYS" "$LINKSENSE_HARNESS_WORLD_DEPLOYMENT_ID"
`,
  });
  assert.equal(external.status, 0, external.stderr);
  assert.deepEqual(external.stdout.trim().split("\n"), [
    "false",
    "postgresql://world:pw@db.example:5432/world",
    externalKeys,
    "linksense-harness-v1",
  ]);

  // Explicit MANAGED=false with no external URL remains an opt-out.
  const optOut = spawnSync("/bin/sh", ["-s"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, WORKFLOW_POSTGRES_MANAGED: "false" },
    input: `set -eu
fail() { exit 1; }
${functions}
random_hex() { exit 91; }
random_base64_32() { exit 92; }
ensure_harness_world_env
test -z "\${WORKFLOW_POSTGRES_URL:-}\${WORKFLOW_POSTGRES_ENCRYPTION_KEYS:-}"
test "$WORKFLOW_POSTGRES_MANAGED" = "false"
`,
  });
  assert.equal(optOut.status, 0, optOut.stderr);

  // An unset MANAGED flag enables the managed durable harness World by default
  // and keeps credentials stable across repeated installer passes.
  const byDefault = spawnSync("/bin/sh", ["-s"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH },
    input: `set -eu
fail() { echo "$1" >&2; exit 1; }
${functions}
ensure_harness_world_env
first_url="$WORKFLOW_POSTGRES_URL"
first_keys="$WORKFLOW_POSTGRES_ENCRYPTION_KEYS"
ensure_harness_world_env
test "$first_url" = "$WORKFLOW_POSTGRES_URL"
test "$first_keys" = "$WORKFLOW_POSTGRES_ENCRYPTION_KEYS"
printf '%s\\n%s\\n%s\\n' "$WORKFLOW_POSTGRES_MANAGED" "$WORKFLOW_POSTGRES_URL" "$WORKFLOW_POSTGRES_ENCRYPTION_KEYS"
`,
  });
  assert.equal(byDefault.status, 0, byDefault.stderr);
  const [defaultManaged, defaultUrl, defaultKeysJson] = byDefault.stdout.trim().split("\n");
  assert.equal(defaultManaged, "true");
  assert.match(defaultUrl, /^postgresql:\/\/linksense_world:[a-f0-9]{64}@postgres:5432\/linksense_world$/u);
  const defaultRing = JSON.parse(defaultKeysJson);
  assert.equal(defaultRing.length, 1);
  assert.equal(defaultRing[0].id, "world-v1");
  assert.equal(Buffer.from(defaultRing[0].key, "base64").length, 32);
});

test("the release CLI skips legacy World initialization and continues startup after an opted-in connection failure", async t => {
  const host = await readFile(files.host, "utf8");
  const dir = mkdtempSync(path.join(tmpdir(), "linksense-world-start-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [environment, expected] of [
    ["POSTGRES_DB=linksense\n", ["stack activated"]],
    [
      "WORKFLOW_POSTGRES_MANAGED=false\nWORKFLOW_POSTGRES_URL=postgresql://world@db.example/world\nWORKFLOW_POSTGRES_ENCRYPTION_KEYS=fixture-key-ring\n",
      ["--profile world config --services", "--profile world run --rm world-init", "stack activated"],
    ],
  ]) {
    writeFileSync(path.join(dir, ".env"), environment, { mode: 0o600 });
    const result = spawnSync("/bin/sh", ["-s"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, INSTALL_DIR: dir, LINKSENSE_CLI_LANGUAGE: "en-US" },
      input: `set -eu
${host}
compose() {
  echo "$*" >&2
  case "$*" in
    "--profile world config --services") printf '%s\\n' world-db-init world-init ;;
    *"world-init") return 1 ;;
  esac
}
prepare_harness_world
echo "stack activated" >&2
`,
    });
    assert.equal(result.status, 0, result.stderr);
    if (expected.length > 1) assert.match(result.stderr, /World .*unavailable/u);
    assert.deepEqual(
      result.stderr.trim().split("\n").filter(line => !/World .*unavailable/u.test(line)),
      expected,
    );
    assert.doesNotMatch(result.stderr, /fixture-key-ring|postgresql:/u);
  }
});
