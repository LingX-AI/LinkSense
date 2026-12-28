import type { SpawnOptions } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, rename, symlink, writeFile } from "node:fs/promises";
import { win32 } from "node:path";
import { PassThrough } from "node:stream";

import type { HarnessV1StartOptions } from "@ai-sdk/harness";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import * as dsh from "../src/dsh.js";
import { openDshSession } from "../src/dsh-session.js";

const host = vi.hoisted(() => ({
  readdir: vi.fn(async (): Promise<string[]> => []),
  lstat: vi.fn(), open: vi.fn(), killWindowsProcessTree: vi.fn(),
  spawn: vi.fn<(command: string, args: string[], options: SpawnOptions) => unknown>(() => {
    throw new Error("reached native spawn");
  }),
}));
vi.mock("node:path", async (load) => {
  const { win32 } = await load<typeof import("node:path")>();
  return { ...win32, default: win32 };
});
vi.mock("node:fs/promises", async (load) => ({
  ...await load<typeof import("node:fs/promises")>(),
  realpath: async (path: string) => path,
  readdir: host.readdir, open: host.open, lstat: host.lstat,
  mkdir: vi.fn(), rename: vi.fn(), symlink: vi.fn(), writeFile: vi.fn(),
}));
vi.mock("node:child_process", async (load) => ({
  ...await load<typeof import("node:child_process")>(),
  spawn: host.spawn,
}));
vi.mock("@linksense/shared/windows-host", async (load) => ({
  ...await load<typeof import("@linksense/shared/windows-host")>(),
  findWindowsGitBash: () => "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
  killWindowsProcessTree: host.killWindowsProcessTree,
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const runtimeHome = "C:\\Link Sense\\private & local";
const workspace = "D:\\Team projects\\Sam's $task";
const bootstrapDir = "C:\\Link Sense\\.dsh-runtime";
const node = "C:\\Program Files\\nodejs\\node.exe";
const toolEnvironment = { PATH: "D:\\Owner tools;C:\\Windows\\System32" };

const settings: Parameters<typeof openDshSession>[0] = {
  sessionId: randomUUID(), workspace, runtimeHome, bootstrapDir, toolEnvironment,
  gatewayBaseUrl: "http://127.0.0.1:9/v1", gatewayToken: randomBytes(32).toString("base64url"),
  model: "fixture", reasoningEffort: "low", signal: new AbortController().signal,
};

beforeEach(() => {
  vi.stubGlobal("process", Object.create(process, {
    platform: { value: "win32" },
    execPath: { value: node },
    env: { value: { SystemRoot: "C:\\Windows", PATHEXT: ".EXE;.CMD", UNRELATED: "private" } },
  }));
  vi.spyOn(dsh, "assertDshRuntime").mockResolvedValue(undefined);
});

async function startOnWindows(approval?: Parameters<typeof openDshSession>[1]) {
  const create = dsh.createDsh;
  let sandbox: HarnessV1StartOptions["sandboxSession"] | undefined;
  vi.spyOn(dsh, "createDsh").mockImplementation((...args) => {
    const harness = create(...args);
    return { ...harness, doStart(options) {
      sandbox = options.sandboxSession;
      vi.spyOn(sandbox, "spawn");
      return harness.doStart(options);
    } };
  });
  await expect(openDshSession(settings, approval)).rejects.toThrow("reached native spawn");
  if (!sandbox || !("getPortEndpoint" in sandbox)) throw new Error("ACP sandbox missing");
  const input = vi.mocked(sandbox.spawn).mock.calls[0]?.[0];
  if (!input) throw new Error("Missing ACP request");
  return { sandbox, input };
}

it("accepts the pinned ACP POSIX commands and launches the Windows bridge and CLI as native Node argv", async () => {
  const { sandbox } = await startOnWindows();
  const home = win32.join(runtimeHome, ".ai-sdk-harness");
  const bootstrap = win32.join(home, ".harness-bootstrap", "dsh");
  const state = win32.join(home, ".agent-runs", settings.sessionId, "bridge");
  expect(sandbox.defaultWorkingDirectory).toBe("/d/Team projects/Sam's $task");
  expect(symlink).toHaveBeenCalledWith(bootstrapDir, bootstrap, "junction");
  expect(mkdir).toHaveBeenCalledWith(state, expect.anything());
  expect(writeFile).toHaveBeenCalledWith(win32.join(state, "bridge-meta.json"), expect.any(String), expect.anything());
  const call = host.spawn.mock.calls[0];
  if (!call) throw new Error("Missing bridge launch");
  const [command, args, options] = call;
  expect(command).toBe(node);
  expect(args).toEqual([
    win32.join(bootstrap, "bridge.mjs"), "--workdir", workspace,
    "--bridge-state-dir", state, "--bridge-type", "dsh", "--host-disconnect-timeout-ms", "1000",
  ]);
  expect(options.cwd).toBe(workspace);
  expect(options.shell).toBeFalsy();
  expect(options.env).toMatchObject({
    HOME: runtimeHome, USERPROFILE: runtimeHome, DSH_HOME: runtimeHome, SystemRoot: "C:\\Windows",
    TEMP: win32.join(runtimeHome, "tmp"), TMP: win32.join(runtimeHome, "tmp"),
    PATH: [win32.dirname(node), "C:\\Program Files\\Git\\usr\\bin", toolEnvironment.PATH].join(";"),
  });
  expect(options.env).not.toHaveProperty("UNRELATED");
  expect(JSON.parse(options.env?.AI_SDK_ACP_BRIDGE_CONFIGURATION ?? "")).toEqual({
    agent: { command: node, args: [
      win32.join(bootstrapDir, "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js"),
      "--profile", "linksense",
    ] },
    hostToolMcpTransport: "http",
  });
  const skills = "/c/Link Sense/private & local/.agents/skills";
  const manifest = skills + "/.ai-sdk-harness-skills.json";
  const native = win32.join(runtimeHome, ".agents", "skills", ".ai-sdk-harness-skills.json");
  await sandbox.run({ command: "mkdir -p '" + skills + "'" });
  await sandbox.writeTextFile({ path: manifest + ".tmp", content: "{}" });
  await sandbox.run({ command: "mv -f '" + manifest + ".tmp' '" + manifest + "'" });
  expect(rename).toHaveBeenCalledWith(native + ".tmp", native);
});

it("lets the Windows desktop bridge supply the DSH entry point once", async () => {
  await startOnWindows({ url: "http://127.0.0.1:9", token: settings.gatewayToken });
  const env = host.spawn.mock.calls[0]?.[2].env;
  expect(env?.LINKSENSE_DSH_DESKTOP).toBe("1");
  expect(JSON.parse(env?.AI_SDK_ACP_BRIDGE_CONFIGURATION ?? "")).toEqual({
    agent: {
      command: "/c/Link Sense/private & local/.ai-sdk-harness/.harness-bootstrap/dsh/node_modules/.bin/dsh",
      args: ["--profile", "linksense"],
    },
    hostToolMcpTransport: "http",
  });
});

it("rejects altered bridge commands, agents and path aliases before native Windows operations", async () => {
  const { sandbox, input } = await startOnWindows();
  await expect(sandbox.spawn({ ...input, command: input.command + " && whoami" })).rejects.toThrow("Unexpected DSH");
  await expect(sandbox.spawn({
    ...input,
    env: { ...input.env, AI_SDK_ACP_BRIDGE_CONFIGURATION: JSON.stringify({
      agent: { command: node, args: ["--profile", "linksense"] }, hostToolMcpTransport: "http",
    }) },
  })).rejects.toThrow();
  await expect(sandbox.writeTextFile({
    path: "/c/Link Sense/private & local/.agents/skills/../skills/.ai-sdk-harness-skills.json.tmp",
    content: "not allowed",
  })).rejects.toThrow("Unexpected DSH");
  expect(host.spawn).toHaveBeenCalledOnce();
});

it("stops a stuck Windows bridge together with its DSH descendants", async () => {
  const { sandbox, input } = await startOnWindows();
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
  });
  host.spawn.mockReturnValueOnce(child);
  const started = sandbox.spawn(input);
  child.emit("spawn");
  const bridge = await started;
  const stopping = bridge.kill();
  child.emit("close", 1);
  await stopping;
  expect(host.killWindowsProcessTree).toHaveBeenCalledWith(child);
  expect(child.kill).not.toHaveBeenCalled();
});

it("rejects a replaced Windows journal before reading any checkpoint content", async () => {
  host.readdir.mockResolvedValueOnce(["native-history"]);
  host.lstat.mockResolvedValue({ isDirectory: () => true, isFile: () => true, dev: 1, ino: 1, nlink: 1 });
  const file = {
    stat: async () => ({ isFile: () => true, dev: 1, ino: 2, nlink: 1 }),
    read: vi.fn(), close: vi.fn(),
  };
  host.open.mockResolvedValueOnce(file);
  await expect(openDshSession({
    ...settings,
    nativeHistoryPath: win32.join(runtimeHome, "native-history"),
    resumeFrom: {
      type: "resume-session", harnessId: "dsh", specificationVersion: "harness-v1",
      data: {
        sessionId: settings.sessionId, model: settings.model, projectDirectory: "--old--", journal: null,
        nativeState: { agentIdentity: "fixture", acpSessionId: randomUUID() },
      },
    },
  })).rejects.toThrow("DSH session journal is invalid");
  expect(file.read).not.toHaveBeenCalled();
  expect(file.close).toHaveBeenCalledOnce();
  expect(host.spawn).not.toHaveBeenCalled();
});
