import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";

const startup = vi.hoisted(() => ({
  mode: "worker",
  provider: "docker",
  verifyVersion: vi.fn(),
  executionLoaded: vi.fn(),
}));

vi.mock("../src/config.js", async (original) => ({
  ...await original<object>(),
  parseRunnerConfig: (env: NodeJS.ProcessEnv) => ({
    LINKSENSE_RUNNER_MODE: startup.mode,
    LINKSENSE_WORKER_PROVIDER: startup.provider,
    CODEX_BIN: env.CODEX_BIN ?? "codex",
  }),
}));
vi.mock("../src/codex/runtime-version.js", async (original) => ({
  ...await original<object>(),
  assertCodexRuntimeVersion: startup.verifyVersion,
}));
vi.mock("../src/server.js", () => {
  startup.executionLoaded();
  return { buildRunnerServer: vi.fn() };
});

it.each([
  ["worker", "docker"],
  ["worker", "local-process"],
  ["standalone", "docker"],
])("refuses %s/%s startup before execution modules load when Codex verification fails", async (mode, provider) => {
  startup.mode = mode;
  startup.provider = provider;
  startup.verifyVersion.mockClear();
  const failure = new Error("Codex version mismatch");
  startup.verifyVersion.mockRejectedValue(failure);
  const { main } = await import("../src/index.js");

  const command = process.platform === "win32" ? process.execPath : "/managed/codex";
  await expect(main({ CODEX_BIN: command })).rejects.toBe(failure);

  expect(startup.verifyVersion).toHaveBeenCalledExactlyOnceWith({
    command,
    ...(mode === "worker" && provider === "docker" ? { processIdentity: { uid: 1001, gid: 1000 } } : {}),
  });
  expect(startup.executionLoaded).not.toHaveBeenCalled();
});

it("verifies a native Windows Codex executable without invoking a command shim", async ({ onTestFinished }) => {
  startup.mode = "worker";
  startup.provider = "local-process";
  const { main } = await import("../src/index.js");
  const root = await mkdtemp(join(tmpdir(), "linksense & codex "));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const shim = join(root, "codex.cmd");
  const triple = process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  const binary = join(root, "node_modules", "@openai", `codex-win32-${process.arch}`, "vendor", triple, "bin", "codex.exe");
  await writeFile(shim, "@exit /b 1\r\n");
  vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const failure = new Error("Codex version mismatch");
  startup.verifyVersion.mockClear().mockRejectedValue(failure);
  await expect(main({ PATH: root, CODEX_BIN: shim })).rejects.toThrow("CODEX_BIN");
  expect(startup.verifyVersion).not.toHaveBeenCalled();
  await mkdir(dirname(binary), { recursive: true });
  await writeFile(binary, "fixture");
  for (const command of ["codex", shim, binary]) {
    await expect(main({ PATH: root, CODEX_BIN: command })).rejects.toBe(failure);
    expect(startup.verifyVersion).toHaveBeenLastCalledWith({ command: binary });
  }
  await writeFile(join(root, "codex.exe"), "fixture");
  await expect(main({ PATH: root, CODEX_BIN: "codex" })).rejects.toBe(failure);
  expect(startup.verifyVersion).toHaveBeenLastCalledWith({ command: join(root, "codex.exe") });
  expect(startup.executionLoaded).not.toHaveBeenCalled();
});
