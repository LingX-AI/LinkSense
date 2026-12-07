import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { desktopCommandInvocation } from "./desktop.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktop = path.join(root, "apps/desktop");
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

function run(command, args, cwd = root, options = {}) {
  const invocation = desktopCommandInvocation(command, args);
  let executable = invocation.command;
  let executableArgs = invocation.args;
  if (process.platform === "darwin" && !process.env.CI) {
    executableArgs = ["-dimsu", executable, ...executableArgs];
    executable = "caffeinate";
  }
  const capture = options.capture === true;
  const result = spawnSync(executable, executableArgs, {
    cwd,
    env: options.env ?? process.env,
    encoding: capture ? "utf8" : undefined,
    stdio: capture ? ["inherit", "pipe", "inherit"] : "inherit",
  });
  if (result.error) throw result.error;
  if (capture && options.print !== false && result.stdout) {
    process.stdout.write(result.stdout);
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed`);
  }
  return capture ? result.stdout ?? "" : "";
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function runRequiredGoTests({ expected, tags, listPattern, env = process.env }) {
  const listed = run(
    "go",
    ["test", "-tags", tags, "-list", listPattern, "."],
    desktop,
    { capture: true, print: false, env }
  );
  const available = new Set(
    listed.split(/\r?\n/u).filter((line) => line.startsWith("Test"))
  );
  for (const name of expected) {
    if (!available.has(name)) {
      throw new Error(`Desktop acceptance test is missing: ${name}`);
    }
  }

  const pattern = `^(${expected.map(escapeRegex).join("|")})$`;
  const output = run(
    "go",
    ["test", "-json", "-tags", tags, "-count=1", "-run", pattern, "."],
    desktop,
    { capture: true, env }
  );
  const passed = new Set();
  const skipped = new Set();
  for (const line of output.split(/\r?\n/u)) {
    if (!line.startsWith("{")) continue;
    const event = JSON.parse(line);
    if (!expected.includes(event.Test)) continue;
    if (event.Action === "pass") passed.add(event.Test);
    if (event.Action === "skip") skipped.add(event.Test);
  }
  if (skipped.size > 0) {
    throw new Error(
      `Desktop acceptance skipped required tests: ${[...skipped].join(", ")}`
    );
  }
  const missing = expected.filter((name) => !passed.has(name));
  if (missing.length > 0) {
    throw new Error(
      `Desktop acceptance did not complete required tests: ${missing.join(", ")}`
    );
  }
}

function runInstalledCodexAcceptance() {
  const expected =
    process.platform === "darwin"
      ? [
          "TestLocalCodexInstalledCLI",
          "TestLocalCodexInstalledCLISchemaCompatibility",
          "TestLocalCodexInstalledCLIComputerApprovals",
          "TestLocalCodexInstalledCLIIgnoresWorkspaceConfiguration",
          "TestLocalCodexInstalledCLIKeepsAccountHistoryPrivate",
        ]
      : [
          "TestLocalCodexInstalledCLI",
          "TestLocalCodexInstalledCLISchemaCompatibility",
          "TestLocalCodexInstalledCLIIgnoresWorkspaceConfiguration",
          "TestLocalCodexInstalledCLIKeepsAccountHistoryPrivate",
        ];
  runRequiredGoTests({
    expected,
    tags: "desktop_local_codex_integration",
    listPattern: "^TestLocalCodexInstalledCLI",
  });
}

function runNativeWorkbenchAcceptance() {
  runRequiredGoTests({
    expected: ["TestNativeWorkbenchComputerUse"],
    tags: "desktop_whitebox,desktop_local_codex_integration",
    listPattern: "^TestNativeWorkbenchComputerUse$",
    env: {
      ...process.env,
      LINKSENSE_DESKTOP_WEB_DIST: path.join(root, "apps/web/dist"),
      LINKSENSE_DESKTOP_ANNOTATION_RESOURCES: path.join(
        desktop,
        "resources"
      ),
    },
  });
}

run(pnpm, ["desktop:test"]);
runInstalledCodexAcceptance();
run(pnpm, ["desktop:whitebox"]);
if (process.platform === "darwin") {
  runNativeWorkbenchAcceptance();
  run(pnpm, ["desktop:whitebox:os"]);
}
run(pnpm, ["desktop:build"], root, {
  env: { ...process.env, LINKSENSE_DESKTOP_SERVER_URL: "" },
});
