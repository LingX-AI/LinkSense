import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AGENT_RUNTIME_VERSION, PACKAGED_AGENT_KINDS } from "@linksense/ai-adapter/versions";

import { AgentPackages } from "./dist/controller/agent-packages.js";

const archiveRoot =
  process.env.LINKSENSE_AGENT_PACKAGE_ARCHIVE_ROOT ?? "/opt/linksense/agent-archives";
const arch = process.arch === "x64" ? "amd64" : "arm64";
const assets = {};
for (const kind of PACKAGED_AGENT_KINDS) {
  const bytes = await readFile(join(archiveRoot, `linksense-agent-${kind}-linux-${arch}.tar.gz`));
  assets[kind] = {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
  };
}
const manifest = {
  ...AGENT_RUNTIME_VERSION,
  format: 1,
  files: { amd64: assets, arm64: assets },
};
const manifestBytes = Buffer.from(JSON.stringify(manifest));
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const envelope = Buffer.from(JSON.stringify({
  manifest: manifestBytes.toString("base64"),
  signature: sign(null, manifestBytes, privateKey).toString("base64"),
}));
const request = async (url) => {
  const pathname = new URL(url).pathname;
  if (pathname.endsWith("/agent-packages.json")) {
    return new Response(envelope, {
      status: 200,
      headers: { "content-length": String(envelope.length) },
    });
  }
  const name = pathname.slice(pathname.lastIndexOf("/") + 1);
  const bytes = await readFile(join(archiveRoot, name));
  return new Response(bytes, {
    status: 200,
    headers: { "content-length": String(bytes.length) },
  });
};

const root = await mkdtemp(join(tmpdir(), "linksense-agent-install-"));
const packages = new AgentPackages(root, publicKey, request, process.arch, "packages.test");
try {
  await packages.open(AGENT_RUNTIME_VERSION);
  for (const kind of PACKAGED_AGENT_KINDS) {
    await packages.ensure(AGENT_RUNTIME_VERSION, kind);
  }
  assert.deepEqual(await packages.installed(AGENT_RUNTIME_VERSION), [...PACKAGED_AGENT_KINDS]);
  console.log("Agent packages install smoke passed: signed manifest, download, verification and extraction.");
} finally {
  await packages.close();
  await rm(root, { recursive: true, force: true });
}
