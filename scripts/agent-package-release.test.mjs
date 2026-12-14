import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { AGENT_RUNTIME_VERSION } from "../packages/ai-adapter/src/versions.ts";
import { packageManifest } from "./agent-package-release.mjs";

const { parse, parseAllDocuments } = createRequire(new URL("../apps/api/package.json", import.meta.url))("yaml");

test("the DeepSeek Harness lock keeps ACP and MCP without bundling standalone apps, Office or speech engines", () => {
  const lock = readFileSync("packages/ai-adapter/src/dsh-bridge/pnpm-lockfile.yaml", "utf8");
  const { packages } = parseAllDocuments(lock).at(-1).toJS();
  const names = Object.keys(packages).map(key => key.slice(0, key.lastIndexOf("@")));
  assert(names.includes("@deepseek-ai/dsh-acp"));
  assert(names.includes("@deepseek-ai/dsh-mcp-client"));
  const excluded = [
    "@deepseek-ai/dsh-web-frontend",
    "@deepseek-ai/dsh-client-ui-sidebar-documentpreview",
    "@deepseek-ai/dsh-experimental-inspector",
    "@deepseek-ai/dsh-sdk-app",
    "@deepseek-ai/dsh-sdk-minimal",
    "@deepseek-ai/libreoffice-kit",
    "sherpa-onnx-",
  ];
  assert.deepEqual(names.filter(name => excluded.some(prefix => name.startsWith(prefix))), []);
});

test("Dev Host drops orphaned DeepSeek Harness packages on a frozen reinstall", () => {
  const workspace = parse(readFileSync("packages/ai-adapter/src/dsh-bridge/pnpm-workspace.yaml", "utf8"));
  assert.equal(workspace.modulesCacheMaxAge, 0);
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "agent-package-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const arch of ["amd64", "arm64"]) {
    for (const kind of ["codex", "pi", "dsh"]) {
      writeFileSync(join(root, `linksense-agent-${kind}-linux-${arch}.tar.gz`), kind + arch);
    }
  }
  return root;
}

test("the signing job binds the exact six files to the pinned runtime, rejecting edits", (t) => {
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
    for (const kind of ["codex", "pi", "dsh"]) {
      assert.deepEqual(files[arch][kind], {
        sha256: createHash("sha256").update(kind + arch).digest("hex"), bytes: (kind + arch).length,
      });
    }
  }
  bytes[1] ^= 1;
  assert(!verify(null, bytes, publicKey, signature));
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

test("only a gated manual release signs both verified native builds, without taking over latest", () => {
  const workflow = parse(readFileSync(".github/workflows/release-agent-packages.yml", "utf8"));
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  const { prepare, build, scan, publish } = workflow.jobs;
  assert.match(prepare.steps[0].run, /ci.yml security.yml/u);
  assert.match(prepare.steps[0].run, /GITHUB_TRIGGERING_ACTOR/u);
  assert.deepEqual(build.strategy.matrix.include.map(job => job.architecture), ["amd64", "arm64"]);
  assert.equal(scan.needs, "build");
  assert.deepEqual(publish.needs, ["prepare", "scan"]);
  assert.match(publish.if, /refs\/heads\/main/u);
  assert.equal(publish.environment, "agent-runtime-production");
  assert.doesNotMatch(JSON.stringify([prepare, build, scan]), /SIGNING_KEY/u);
  assert.equal(publish.steps.filter(step => step.env?.LINKSENSE_AGENT_RUNTIME_SIGNING_KEY).length, 1);
  assert.doesNotMatch(JSON.stringify(publish), /pnpm install/u);
  assert.match(publish.steps.at(-1).run, /--latest=false/u);
});
