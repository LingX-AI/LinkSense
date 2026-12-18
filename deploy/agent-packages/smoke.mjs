import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

import { assertDshRuntime, createPi } from "@linksense/ai-adapter";
import { probeHarnessStartup } from "./dist/harness/runtime.js";

const dshBootstrapDirectory = process.env.LINKSENSE_DSH_BOOTSTRAP_DIR;
assert.ok(dshBootstrapDirectory, "Agent package smoke requires a DSH bootstrap directory");
assert.notEqual(process.getuid?.(), 0, "Agent packages must be exercised as a task user");

const expectedCodex = JSON.parse(
  await readFile("/opt/linksense/codex-runtime-version.json", "utf8"),
).version;
assert.equal(
  execFileSync("codex", ["--version"], { encoding: "utf8" }).trim(),
  `codex-cli ${expectedCodex}`,
);
const pi = createPi();
assert.equal(pi.harnessId, "pi");
assert.equal(typeof pi.doStart, "function");
await assertDshRuntime(dshBootstrapDirectory);
await probeHarnessStartup({ harness: "claude", dshBootstrapDirectory });
console.log("Agent packages runtime smoke passed: Codex, Pi, DeepSeek Harness and Claude Agent.");
