// Run from /app inside the exact candidate image, without user data or Docker access.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { AGENT_RUNTIME_VERSION as runtime } from "@linksense/ai-adapter/versions";
import { AI_HARNESS_KINDS } from "@linksense/shared";
import { AgentPackages, agentPackageSubpath } from "./dist/controller/agent-packages.js";
import { runtimePublicKey } from "./dist/controller/agent-runtime-images.js";

async function fixture() {
  // A native PR run validates the exact output with a disposable key and no network.
  const keys = generateKeyPairSync("ed25519");
  const arch = process.arch === "x64" ? "amd64" : "arm64";
  const files = {};
  const paths = new Map();
  for (const kind of AI_HARNESS_KINDS) {
    const name = `linksense-agent-${kind}-linux-${arch}.tar.gz`;
    const file = "/inputs/" + name;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    files[kind] = { sha256: hash.digest("hex"), bytes: (await stat(file)).size };
    paths.set(name, file);
  }
  const manifest = Buffer.from(JSON.stringify({ ...runtime, format: 1, files: { amd64: files, arm64: files } }));
  const envelope = { manifest: manifest.toString("base64"), signature: sign(null, manifest, keys.privateKey).toString("base64") };
  return new AgentPackages("/cache", keys.publicKey, async url => {
    const name = url.pathname.split("/").at(-1);
    if (name === "agent-packages.json") return Response.json(envelope);
    assert(paths.has(name));
    return new Response(Readable.toWeb(createReadStream(paths.get(name))));
  });
}

const packages = process.argv[2] === "local"
  ? await fixture()
  : new AgentPackages("/cache", runtimePublicKey(process.env.LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY),
    fetch, process.arch, process.env.LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN);
await packages.open(runtime);
const installed = [];
for (const kind of AI_HARNESS_KINDS) {
  await packages.ensure(runtime, kind);
  installed.push(kind);
  assert.deepEqual(await packages.installed(runtime), installed);
}
await packages.close();
console.log(agentPackageSubpath(runtime.version));
