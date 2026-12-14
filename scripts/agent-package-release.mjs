import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { AGENT_RUNTIME_VERSION } from "../packages/ai-adapter/src/versions.ts";
import { signRuntimeManifest } from "./agent-runtime-release.mjs";

export async function packageManifest(directory) {
  const files = {};
  const expected = [];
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

// Invoked only from the protected job. No pnpm install or artifact execution
// in this job. The six files are hashed again on the signing runner.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , directory, tag] = process.argv;
  assert.match(AGENT_RUNTIME_VERSION.version, /^\d+\.\d+\.\d+$/u);
  assert.equal(tag, "agent-packages-v" + AGENT_RUNTIME_VERSION.version);
  const signed = signRuntimeManifest(JSON.stringify(await packageManifest(directory)),
    process.env.LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY, process.env.LINKSENSE_AGENT_RUNTIME_SIGNING_KEY);
  await writeFile(join(directory, "agent-packages.json"), JSON.stringify(signed), { flag: "wx" });
}
