import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const digestPattern = /^sha256:[0-9a-f]{64}$/u;

function inspectVerifiedManifest(reference, inspect) {
  const [, expected] = reference.split("@");
  assert.match(expected, digestPattern, `Invalid image reference ${reference}`);
  const raw = inspect(reference);
  const actual = `sha256:${createHash("sha256").update(raw).digest("hex")}`;
  assert.equal(actual, expected, `Manifest bytes do not match ${reference}`);
  const manifest = JSON.parse(raw);
  assert.equal(manifest.schemaVersion, 2, `Invalid manifest for ${reference}`);
  return manifest;
}

export function verifyOfficeLayers(references, inspect) {
  const indexes = references.map(reference => inspectVerifiedManifest(reference, inspect));
  return ["amd64", "arm64"].map(architecture => {
    const [node, api, worker] = indexes.map((index, i) => {
      assert.ok(Array.isArray(index.manifests), `Missing image index for ${references[i]}`);
      const platform = index.manifests.filter(({ platform }) =>
        platform?.os === "linux" && platform.architecture === architecture &&
        (!platform.variant || (architecture === "arm64" && platform.variant === "v8")),
      );
      assert.equal(platform.length, 1, `${references[i]} must have one linux/${architecture} manifest`);
      assert.match(platform[0].digest, digestPattern);
      const manifest = inspectVerifiedManifest(`${references[i].split("@")[0]}@${platform[0].digest}`, inspect);
      assert.ok(Array.isArray(manifest.layers) && manifest.layers.length > 0, "Missing image layers");
      return manifest.layers.map(({ digest, size }) => {
        assert.match(digest, digestPattern, "Invalid layer digest");
        assert.ok(Number.isSafeInteger(size) && size > 0, "Invalid layer size");
        return { digest, size };
      });
    });
    assert.deepEqual(api.slice(0, node.length), node, `API does not share the linux/${architecture} Node layers`);
    assert.deepEqual(worker.slice(0, node.length), node, `Worker does not share the linux/${architecture} Node layers`);
    const office = api[node.length];
    assert.ok(office, `Missing linux/${architecture} Office layer after Node`);
    assert.deepEqual(worker[node.length], office, `API and Worker do not share the linux/${architecture} Office layer`);
    return { architecture, ...office };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [directory] = process.argv.slice(2);
  const references = ["node", "api", "worker"].map(component =>
    readFileSync(join(directory, `runtime-${component}`), "utf8").trim(),
  );
  const inspect = reference => execFileSync("docker", ["buildx", "imagetools", "inspect", "--raw", reference], {
    timeout: 120_000,
  });
  for (const { architecture, digest, size } of verifyOfficeLayers(references, inspect)) {
    console.log(`linux/${architecture} shared Office layer ${digest} (${size} compressed bytes)`);
  }
}
