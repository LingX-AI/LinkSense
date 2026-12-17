import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, verify } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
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

function verifiedManifest(raw, publicKey) {
  const { manifest, signature } = JSON.parse(raw);
  const bytes = Buffer.from(manifest, "base64");
  const proof = Buffer.from(signature, "base64");
  assert(raw === JSON.stringify({ manifest: bytes.toString("base64"), signature: proof.toString("base64") }),
    "Unexpected signed package envelope");
  assert(verify(null, bytes, releasePublicKey(publicKey), proof), "Invalid package signature");
  return bytes;
}

function verifyMirror() {
  const domain = process.env.LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN;
  assert.match(domain, /^(?:[a-zA-Z0-9][a-zA-Z0-9-]{0,62}\.)+[a-zA-Z]{2,63}$/u, "Invalid package CDN domain");
  const { version } = AGENT_RUNTIME_VERSION;
  assert.match(version, /^\d+\.\d+\.\d+$/u);
  const raw = execFileSync("gh", ["release", "download", "agent-packages-v" + version,
    "--repo", process.env.GITHUB_REPOSITORY, "--pattern", manifestName, "--output", "-"],
    { maxBuffer: 64_000, timeout: 60_000 });
  const bytes = verifiedManifest(raw.toString("utf8"), process.env.LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY);
  const { files, format, ...runtime } = JSON.parse(bytes);
  assert.equal(format, 1);
  assert.deepEqual(runtime, AGENT_RUNTIME_VERSION);
  assert.deepEqual(Object.keys(files).sort(), ["amd64", "arm64"]);
  for (const platform of Object.values(files)) {
    assert.deepEqual(Object.keys(platform).sort(), Object.keys(runtime.components.runtimes).sort());
    for (const file of Object.values(platform)) {
      assert.match(file.sha256, /^[a-f0-9]{64}$/u);
      assert(Number.isSafeInteger(file.bytes) && file.bytes > 0 && file.bytes <= 512 * 1024 * 1024);
    }
  }
  const mirror = execFileSync("curl", ["--proto", "=https", "-fsS", "--max-time", "30", "--retry", "3",
    "--retry-all-errors", "--max-filesize", "64000", `https://${domain}/linksense/agent-packages/v${version}/${manifestName}`],
    { maxBuffer: 64_000, timeout: 140_000 });
  assert(raw.equals(mirror), "CDN and signed GitHub package manifests differ");
}

// The protected jobs still rehash the six actual archives before signing or mirroring.
if (import.meta.main && process.argv[2] === "--verify-mirror") {
  verifyMirror();
} else if (import.meta.main) {
  const [, , directory, tag, mode] = process.argv;
  assert.match(AGENT_RUNTIME_VERSION.version, /^\d+\.\d+\.\d+$/u);
  assert.equal(tag, "agent-packages-v" + AGENT_RUNTIME_VERSION.version);
  const file = join(directory, manifestName);
  const publicKey = process.env.LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY;
  if (mode === "--verify") {
    const stat = await lstat(file);
    assert(stat.isFile() && stat.size <= 64_000, "Invalid Agent package manifest");
    const bytes = verifiedManifest(await readFile(file, "utf8"), publicKey);
    assert(bytes.equals(Buffer.from(JSON.stringify(await packageManifest(directory, true)))), "Agent package mismatch");
  } else {
    assert.equal(mode, undefined);
    const signed = signRuntimeManifest(JSON.stringify(await packageManifest(directory)), publicKey,
      process.env.LINKSENSE_AGENT_RUNTIME_SIGNING_KEY);
    await writeFile(file, JSON.stringify(signed), { flag: "wx" });
  }
}
