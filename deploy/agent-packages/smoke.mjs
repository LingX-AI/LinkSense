import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

import { AI_HARNESS_VERSIONS, PACKAGED_AGENT_KINDS } from "@linksense/ai-adapter/versions";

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
const claude = createRequire(import.meta.url).resolve(
  `@anthropic-ai/claude-agent-sdk-linux-${process.arch}/claude`,
);
assert.equal(claude, "/opt/linksense/agents/claude/claude");
assert.equal(
  execFileSync(claude, ["--version"], { encoding: "utf8" }).trim(),
  `${AI_HARNESS_VERSIONS.runtimes.claude} (Claude Code)`,
);
for (const harness of PACKAGED_AGENT_KINDS) {
  await probeHarnessStartup({ harness, dshBootstrapDirectory });
}
console.log("Agent packages runtime smoke passed.");
