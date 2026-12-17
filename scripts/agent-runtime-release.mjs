import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const repository = "ghcr.io/lingx-ai/linksense-worker";
const referencePattern = /^ghcr\.io\/lingx-ai\/linksense-worker@sha256:[0-9a-f]{64}$/u;

export function releasePublicKey(encoded) {
  assert(encoded, "Configure LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY before publishing a runtime-enabled product");
  const key = createPublicKey({ key: Buffer.from(encoded, "base64"), format: "der", type: "spki" });
  assert.equal(key.asymmetricKeyType, "ed25519");
  assert.equal(key.export({ format: "der", type: "spki" }).toString("base64"), encoded);
  return key;
}

// The signing step runs on a fresh runner with only built-in Node modules.
// No package installation or import receives the signing credential.
export function signRuntimeManifest(manifest, publicKey, signingKey) {
  const bytes = Buffer.from(manifest);
  const privateKey = createPrivateKey({ key: Buffer.from(signingKey, "base64"), format: "der", type: "pkcs8" });
  assert.equal(privateKey.asymmetricKeyType, "ed25519");
  const signature = sign(null, bytes, privateKey);
  assert(verify(null, bytes, releasePublicKey(publicKey), signature), "Runtime signing key mismatch");
  return { manifest: bytes.toString("base64"), signature: signature.toString("base64") };
}

export async function createRuntimeManifest(image, notes) {
  assert.match(image, referencePattern);
  const { AGENT_RUNTIME_VERSION } = await import("../packages/ai-adapter/dist/versions.js");
  const { AGENT_RUNTIME_COMPATIBILITY, agentRuntimeManifestSchema } = await import("../packages/shared/dist/index.js");
  const manifest = agentRuntimeManifestSchema.parse({
    format: 1,
    ...AGENT_RUNTIME_VERSION,
    compatibility: AGENT_RUNTIME_COMPATIBILITY,
    digest: image.split("@")[1],
    platforms: ["linux/amd64", "linux/arm64"],
    published_at: new Date().toISOString(),
    notes,
  });
  return JSON.stringify(manifest);
}

export function runtimeMirrorManifest(manifest) {
  const { version, digest } = JSON.parse(manifest);
  return `RELEASE_VERSION=v${version}\nIMAGE_AGENT_RUNTIME=${repository}@${digest}\nIMAGE_AGENT_RUNTIME_DIGEST=${digest}\n`;
}

export async function previousRuntimeImage(tag, signed, publicKey) {
  const { AGENT_RUNTIME_COMPATIBILITY, agentRuntimeManifestSchema, signedAgentRuntimeSchema } =
    await import("../packages/shared/dist/index.js");
  const envelope = signedAgentRuntimeSchema.parse(signed);
  const bytes = Buffer.from(envelope.manifest, "base64");
  assert(verify(null, bytes, releasePublicKey(publicKey), Buffer.from(envelope.signature, "base64")),
    "Previous Agent Runtime signature invalid");
  const manifest = agentRuntimeManifestSchema.parse(JSON.parse(bytes.toString("utf8")));
  assert.equal(tag, `agent-runtime-v${manifest.version}`);
  if (!isDeepStrictEqual(manifest.compatibility, AGENT_RUNTIME_COMPATIBILITY)) return null;
  return `${repository}@${manifest.digest}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , command, tag] = process.argv;
  const publicKey = process.env.LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY;
  if (command === "verify-key") {
    releasePublicKey(publicKey);
  } else if (command === "previous") {
    releasePublicKey(publicKey);
    if (tag) {
      const signed = JSON.parse(await readFile("agent-runtime.json", "utf8"));
      const image = await previousRuntimeImage(tag, signed, publicKey);
      if (image) console.log(image);
    }
  } else if (command === "generate") {
    const image = process.env.RUNTIME_IMAGE;
    const manifest = await createRuntimeManifest(image, process.env.RUNTIME_NOTES);
    assert.equal(tag, `agent-runtime-v${JSON.parse(manifest).version}`);
    await writeFile("runtime-manifest.json", manifest, { flag: "wx" });
  } else if (command === "sign") {
    const manifest = await readFile("runtime-manifest.json", "utf8");
    const { version, digest } = JSON.parse(manifest);
    assert.equal(tag, `agent-runtime-v${version}`);
    assert.match(process.env.RUNTIME_IMAGE, referencePattern);
    assert.equal(process.env.RUNTIME_IMAGE, `${repository}@${digest}`);
    const signed = signRuntimeManifest(manifest, publicKey, process.env.LINKSENSE_AGENT_RUNTIME_SIGNING_KEY);
    await writeFile("agent-runtime.json", JSON.stringify(signed), { flag: "wx" });
    await writeFile("agent-runtime-mirror.env", runtimeMirrorManifest(manifest), { flag: "wx" });
  } else {
    throw new Error("Expected verify-key, previous, generate or sign");
  }
}
