import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, sep } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";

import { probeHarnessStartup, spawnHarnessChild } from "../src/harness/runtime.js";
import { main } from "../src/index.js";

const startup = vi.hoisted(() => ({
  mode: "worker",
  provider: "docker",
  verifyVersion: vi.fn(),
  loadPolicy: vi.fn(),
  spawn: vi.fn(() => { throw new Error("Unexpected worker child"); }),
}));

vi.mock("../src/config.js", async (original) => ({
  ...await original<object>(),
  parseRunnerConfig: (env: NodeJS.ProcessEnv) => ({
    LINKSENSE_RUNNER_MODE: startup.mode,
    LINKSENSE_WORKER_PROVIDER: startup.provider,
    LINKSENSE_CODEX_HOME_TEMPLATE: "/managed/template",
    CODEX_BIN: env.CODEX_BIN ?? "codex",
  }),
}));
vi.mock("../src/codex/runtime-version.js", async (original) => ({
  ...await original<object>(),
  assertCodexRuntimeVersion: startup.verifyVersion,
}));
vi.mock("../src/codex/template-features.js", () => ({
  loadCodexTemplateFeatureOverrides: startup.loadPolicy,
}));
vi.mock("node:child_process", async (original) => ({
  ...await original<object>(),
  spawn: startup.spawn,
}));

beforeEach(() => { vi.clearAllMocks(); });

it.each([
  ["worker", "docker"],
  ["worker", "local-process"],
  ["standalone", "docker"],
])("reaches shared policy validation on %s/%s startup without resolving an Agent", async (mode, provider) => {
  startup.mode = mode;
  startup.provider = provider;
  startup.verifyVersion.mockRejectedValue(new Error("Codex version mismatch"));
  const failure = new Error("Invalid shared policy");
  startup.loadPolicy.mockRejectedValue(failure);
  await expect(main({ CODEX_BIN: "/missing/codex.cmd" })).rejects.toBe(failure);
  expect(startup.loadPolicy).toHaveBeenCalledOnce();
  expect(startup.verifyVersion).not.toHaveBeenCalled();
  expect(startup.spawn).not.toHaveBeenCalled();
});

it("checks the Codex version as the task user without passing Worker secrets", async ({ onTestFinished }) => {
  const failure = new Error("Codex version mismatch");
  const identity = { uid: 1001, gid: 1000 };
  const command = process.execPath;
  vi.stubEnv("LINKSENSE_RUNNER_SHARED_SECRET", randomUUID());
  onTestFinished(() => { vi.unstubAllEnvs(); });
  startup.verifyVersion.mockRejectedValue(failure);
  await expect(spawnHarnessChild("codex", tmpdir(), new AbortController().signal, identity, tmpdir(), {}, command)).rejects.toBe(failure);
  expect(startup.verifyVersion).toHaveBeenCalledExactlyOnceWith({
    command, processIdentity: identity, environment: expect.objectContaining({ HOME: tmpdir(), PATH: expect.any(String) }),
  });
  expect(startup.verifyVersion.mock.calls[0]?.[0].environment).not.toHaveProperty("LINKSENSE_RUNNER_SHARED_SECRET");
  await expect(probeHarnessStartup({ harness: "codex", codexBin: command, dshBootstrapDirectory: "/unused" }))
    .rejects.toThrow("codex harness startup probe failed");
  expect(startup.verifyVersion).toHaveBeenLastCalledWith({
    command, environment: expect.objectContaining({ HOME: expect.stringContaining("linksense-harness-probe-") }),
  });
  expect(startup.spawn).not.toHaveBeenCalled();
});

it("never starts a Codex turn cancelled during the asynchronous version check", async () => {
  const cancellation = new AbortController();
  const reason = new Error("Interrupted");
  startup.verifyVersion.mockImplementationOnce(async () => { cancellation.abort(reason); });
  await expect(spawnHarnessChild("codex", tmpdir(), cancellation.signal, undefined, tmpdir(), {}, process.execPath))
    .rejects.toBe(reason);
  expect(startup.spawn).not.toHaveBeenCalled();
});

it("verifies a native Windows Codex executable without invoking a command shim", async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), "linksense & codex "));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const shim = join(root, "codex.cmd");
  const triple = process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  const binary = join(root, "node_modules", "@openai", `codex-win32-${process.arch}`, "vendor", triple, "bin", "codex.exe");
  await writeFile(shim, "@exit /b 1\r\n");
  vi.stubGlobal("process", Object.create(process, {
    platform: { value: "win32" },
    env: { value: { PATH: root, SystemRoot: root } },
  }));
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const failure = new Error("Codex version mismatch");
  startup.verifyVersion.mockRejectedValue(failure);
  const launch = (command: string) => spawnHarnessChild("codex", root, new AbortController().signal, undefined, root, {}, command);
  await expect(launch(shim)).rejects.toThrow("CODEX_BIN");
  expect(startup.verifyVersion).not.toHaveBeenCalled();
  await mkdir(dirname(binary), { recursive: true });
  await writeFile(binary, "fixture");
  for (const command of ["codex", shim, binary]) {
    await expect(launch(command)).rejects.toBe(failure);
    expect(startup.verifyVersion).toHaveBeenLastCalledWith({
      command: binary, environment: expect.objectContaining({ HOME: root, USERPROFILE: root, SystemRoot: root }),
    });
  }
  await writeFile(join(root, "codex.exe"), "fixture");
  await expect(launch("codex")).rejects.toBe(failure);
  expect(startup.verifyVersion).toHaveBeenLastCalledWith(expect.objectContaining({ command: join(root, "codex.exe") }));
  expect(startup.spawn).not.toHaveBeenCalled();
});

it("launches exactly the executable verified on the Worker PATH despite the child's restricted PATH", async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), "linksense-codex-path-"));
  const executable = join(root, process.platform === "win32" ? "codex.exe" : "codex");
  await writeFile(executable, "fixture", { mode: 0o755 });
  vi.stubEnv("PATH", root);
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });
  startup.verifyVersion.mockResolvedValue("verified");
  await expect(spawnHarnessChild("codex", root, new AbortController().signal, undefined, root, { PATH: "restricted" }, "codex"))
    .rejects.toThrow("Unexpected worker child");
  expect(startup.verifyVersion).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ command: executable }));
  expect(startup.spawn).toHaveBeenCalledWith(expect.any(String), expect.any(Array), expect.objectContaining({
    env: expect.objectContaining({ CODEX_BIN: executable.split(sep).join("/"), PATH: "restricted" }),
  }));
});

it("reaches the Pi process launch on Windows without requiring Git Bash or resolving Codex", async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), "linksense-no-git-"));
  vi.stubGlobal("process", Object.create(process, {
    platform: { value: "win32" },
    env: { value: { PATH: root, SystemRoot: root } },
  }));
  onTestFinished(async () => {
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  });
  await expect(probeHarnessStartup({ harness: "pi", codexBin: "missing.cmd", dshBootstrapDirectory: "/unused" }))
    .rejects.toMatchObject({ cause: { message: "Unexpected worker child" } });
  expect(startup.verifyVersion).not.toHaveBeenCalled();
  expect(startup.spawn).toHaveBeenCalledWith(expect.any(String), expect.any(Array), expect.objectContaining({
    env: expect.objectContaining({ PATH: [dirname(process.execPath), join(root, "System32")].join(delimiter) }),
  }));
});
