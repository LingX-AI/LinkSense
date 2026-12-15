import assert from "node:assert/strict";
import { createHash, verify } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { AGENT_RUNTIME_VERSION } from "../packages/ai-adapter/src/versions.ts";
import { releasePublicKey, signRuntimeManifest } from "./agent-runtime-release.mjs";

const manifestName = "agent-packages.json";

export async function packageManifest(directory, signed = false) {
  const files = {};
  const expected = signed ? [manifestName] : [];
  for (const arch of ["amd64", "arm64"]) {
    files[arch] = {};
    for (const kind of Object.keys(AGENT_RUNTIME_VERSION.components.runtimes)) {
      const name = `linksense-agent-${kind}-linux-${arch}.tar.gz`;
      expected.push(name);
      const source = join(directory, name);
      const stat = await lstat(source);
      assert(stat.isFile() && stat.size > 0 && stat.size <= 512 * 1024 * 1024, "Unexpected Agent archive");
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(source)) hash.update(chunk);
      files[arch][kind] = { sha256: hash.digest("hex"), bytes: stat.size };
    }
  }
  assert.deepEqual((await readdir(directory)).sort(), expected.sort(), "Unexpected Agent release files");
  return { ...AGENT_RUNTIME_VERSION, format: 1, files };
}

// Both protected jobs rehash all Agent archives without installing dependencies
// or executing downloaded artifacts. The mirror only has the public key.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , directory, tag, mode] = process.argv;
  assert.match(AGENT_RUNTIME_VERSION.version, /^\d+\.\d+\.\d+$/u);
  assert.equal(tag, "agent-packages-v" + AGENT_RUNTIME_VERSION.version);
  const file = join(directory, manifestName);
  const publicKey = process.env.LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY;
  if (mode === "--verify") {
    const stat = await lstat(file);
    assert(stat.isFile() && stat.size <= 64_000, "Invalid Agent package manifest");
    const raw = await readFile(file, "utf8");
    const { manifest, signature } = JSON.parse(raw);
    const bytes = Buffer.from(manifest, "base64");
    const proof = Buffer.from(signature, "base64");
    assert(raw === JSON.stringify({ manifest: bytes.toString("base64"), signature: proof.toString("base64") }),
      "Unexpected signed package envelope");
    assert(verify(null, bytes, releasePublicKey(publicKey), proof), "Invalid package signature");
    assert(bytes.equals(Buffer.from(JSON.stringify(await packageManifest(directory, true)))), "Agent package mismatch");
  } else {
    assert.equal(mode, undefined);
    const signed = signRuntimeManifest(JSON.stringify(await packageManifest(directory)), publicKey,
      process.env.LINKSENSE_AGENT_RUNTIME_SIGNING_KEY);
    await writeFile(file, JSON.stringify(signed), { flag: "wx" });
  }
}
