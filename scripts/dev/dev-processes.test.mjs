import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createDevelopmentProcessRegistry,
  developmentProcessRegistryPath,
  parseDevelopmentComposeProcesses,
  removeDevelopmentProcessRegistry,
  stopDevelopmentApplications,
  windowsHostProcessTag,
  writeDevelopmentProcessRegistry,
} from "./dev-processes.mjs";

if (process.platform === "win32") {
  test("Windows can inspect and terminate a tagged host child through its native process registry", async (context) => {
    const root = mkdtempSync(join(tmpdir(), "linksense host "));
    context.after(() => rmSync(root, { recursive: true, force: true }));
    const registry = createDevelopmentProcessRegistry(root, "native");
    const workspace = "@linksense/api";
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      argv0: windowsHostProcessTag(registry, workspace), cwd: root,
    });
    context.after(() => child.kill());
    await once(child, "spawn");
    registry.processes.push({ workspace, processGroupId: child.pid });
    writeDevelopmentProcessRegistry(root, registry);
    const exited = once(child, "exit", { signal: AbortSignal.timeout(10_000) });
    assert.deepEqual((await stopDevelopmentApplications(root)).stoppedServices, ["API"]);
    await exited;
  });

  test("Windows can stop the real tsx listener after its registered watcher exits first", async (context) => {
    const root = mkdtempSync(join(tmpdir(), "linksense host "));
    context.after(() => rmSync(root, { recursive: true, force: true }));
    const registry = createDevelopmentProcessRegistry(root, "isolated-watch");
    const workspace = "@linksense/api";
    const tag = windowsHostProcessTag(registry, workspace);
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/index.ts"), `
      const server = require("node:net").createServer();
      server.listen(0, "127.0.0.1", () => console.log(process.argv[2], server.address().port));
      setTimeout(() => server.close(), 20000);
    `);
    const child = spawn(process.execPath, [
      fileURLToPath(import.meta.resolve("tsx/cli")), "watch", "src/index.ts", tag,
    ], { argv0: tag, cwd: root });
    context.after(() => child.kill());
    const timeout = { signal: AbortSignal.timeout(15_000) };
    const [ready] = await once(child.stdout, "data", timeout);
    const [received, port] = ready.toString().trim().split(" ");
    assert.equal(received, tag);
    assert.ok(Number(port) > 0);
    registry.processes.push({ workspace, processGroupId: child.pid });
    writeDevelopmentProcessRegistry(root, registry);
    const exited = once(child, "exit", timeout);
    const closed = once(child, "close", timeout);
    child.kill();
    await exited;
    assert.deepEqual((await stopDevelopmentApplications(root)).stoppedServices, ["API"]);
    await closed;
    const replacement = createServer().listen(Number(port), "127.0.0.1");
    context.after(() => replacement.close());
    await once(replacement, "listening", timeout);
  });
}

test("Windows cleanup stops only registered process trees for the same repository, session and service", async (context) => {
  const root = mkdtempSync(join(tmpdir(), "linksense host "));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const registry = createDevelopmentProcessRegistry(root, "session-current");
  const workspace = "@linksense/web";
  const tag = windowsHostProcessTag(registry, workspace);
  const commands = [
    `${tag} pnpm.cjs --filter ${workspace} exec vite`,
    `${windowsHostProcessTag({ ...registry, repositoryRoot: join(root, "other") }, workspace)} pnpm.cjs`,
    `${windowsHostProcessTag({ ...registry, sessionId: "other" }, workspace)} pnpm.cjs`,
    `${windowsHostProcessTag(registry, "@linksense/api")} pnpm.cjs`,
    "node.exe another-project.js",
  ];
  const killed = [];
  const options = {
    platform: "win32",
    spawnSync(file, args) {
      if (file.endsWith("powershell.exe")) {
        const pid = Number(/ProcessId = (\d+)/u.exec(args.at(-1))[1]);
        assert.ok(pid >= 101 && pid < 101 + commands.length);
        return { status: 0, stdout: commands[pid - 101] };
      }
      assert.ok(file.endsWith("taskkill.exe"));
      killed.push(args);
      return { status: 0 };
    },
  };
  assert.deepEqual((await stopDevelopmentApplications(root, options)).stoppedServices, []);
  for (const processGroupId of [101, 102, 103, 104, 105, process.pid, -1, "201; exit"]) {
    registry.processes.push({ workspace, processGroupId });
  }
  writeDevelopmentProcessRegistry(root, registry);
  const result = await stopDevelopmentApplications(root, options);
  assert.deepEqual(result.stoppedServices, ["Web"]);
  assert.deepEqual(killed, [["/pid", "101", "/t", "/f"]]);
  assert.equal(existsSync(developmentProcessRegistryPath(root)), false);
});

test("Windows cleanup recovers a surviving watch child without trusting a reused watcher PID", async (context) => {
  const root = mkdtempSync(join(tmpdir(), "linksense host "));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const registry = createDevelopmentProcessRegistry(root, "active");
  const workspace = "@linksense/api";
  registry.processes.push({ workspace, processGroupId: 101 });
  writeDevelopmentProcessRegistry(root, registry);
  const tag = windowsHostProcessTag(registry, workspace);
  const killed = [];
  const result = await stopDevelopmentApplications(root, {
    platform: "win32",
    spawnSync(file, args) {
      if (file.endsWith("powershell.exe")) {
        if (args.at(-1).includes("ProcessId = 101")) {
          return { status: 0, stdout: "node.exe unrelated.js" };
        }
        assert.match(args.at(-1), /Get-CimInstance Win32_Process/u);
        assert.ok(args.at(-1).includes(tag));
        return { status: 0, stdout: [
          `201 ${tag}`,
          `202 ${windowsHostProcessTag({ ...registry, sessionId: "old" }, workspace)}`,
          `203 ${windowsHostProcessTag({ ...registry, repositoryRoot: join(root, "other") }, workspace)}`,
          `204 ${windowsHostProcessTag(registry, "@linksense/runner")}`,
          `205 ${tag}extra`,
          `${process.pid} ${tag}`,
          `0 ${tag}`,
          `not-a-pid ${tag}`,
        ].join("\r\n") };
      }
      assert.ok(file.endsWith("taskkill.exe"));
      killed.push(args);
      return { status: 0 };
    },
  });
  assert.deepEqual(killed, [["/pid", "201", "/t", "/f"]]);
  assert.deepEqual(result.stoppedServices, ["API"]);
  assert.equal(existsSync(developmentProcessRegistryPath(root)), false);
});

test("Windows cleanup keeps the registry on failed ownership inspection", async (context) => {
  const root = mkdtempSync(join(tmpdir(), "linksense host "));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const registry = createDevelopmentProcessRegistry(root, "active");
  registry.processes.push({ workspace: "@linksense/api", processGroupId: 101 });
  writeDevelopmentProcessRegistry(root, registry);
  await assert.rejects(stopDevelopmentApplications(root, {
    platform: "win32",
    spawnSync: () => ({ status: 1 }),
  }), /inspect/iu);
  assert.ok(existsSync(developmentProcessRegistryPath(root)));
});

test("Compose discovery reads working directories only for development Watch and log candidates", () => {
  const reads = [];
  const processes = parseDevelopmentComposeProcesses(
    [
      "  PID PGID COMMAND",
      "  101 101 /usr/bin/window-server",
      "  202 202 node another-project/server.mjs",
      "  303 303 docker compose -f deploy/compose/docker-compose.dev.yml build runner-worker-image",
      "  404 404 docker compose -f docker-compose.yml logs --follow",
      "  505 505 node watcher.mjs deploy/compose/docker-compose.dev.yml",
      "  606 606 docker compose -f deploy/compose/docker-compose.dev.yml watch --no-up api runner web",
      "  607 606 /opt/docker/cli-plugins/docker-compose compose -f deploy/compose/docker-compose.dev.yml watch --no-up",
      "  707 707 /usr/local/bin/docker compose -f deploy/compose/docker-compose.dev.yml logs --follow",
      "  808 808 docker compose -f deploy/compose/docker-compose.dev.yml watch --no-up",
      "  909 909 /usr/local/bin/node /tmp/linksense/scripts/dev-watch.mjs /tmp/linksense/.env",
      "  910 910 /usr/local/bin/node /tmp/linksense/scripts/dev/dev-watch.mjs /tmp/linksense/.env",
      "  911 911 /usr/local/bin/node /tmp/linksense/scripts/other/dev-watch.mjs /tmp/linksense/.env",
      "invalid process row",
    ].join("\n"),
    {
      readWorkingDirectory(pid) {
        reads.push(pid);
        return pid === 808 ? "/tmp/another-project" : "/tmp/linksense";
      },
    },
  );

  assert.deepEqual(reads, [606, 607, 707, 808, 909, 910]);
  assert.deepEqual(processes.map(({ pid }) => pid), reads);
  assert.equal(processes[1].processGroupId, 606);
  // Discovery keeps other repositories as candidates; shutdown must still
  // verify working directories and every process-group member before signaling.
  assert.equal(processes[3].workingDirectory, "/tmp/another-project");
});

test("Compose discovery avoids directory probes when no development helpers exist", () => {
  const reads = [];
  const processes = parseDevelopmentComposeProcesses(
    Array.from(
      { length: 1000 },
      (_, index) => `${index + 1} 1 node app.mjs`,
    ).join("\n"),
    {
      readWorkingDirectory(pid) {
        reads.push(pid);
        return "/tmp/another-project";
      },
    },
  );

  assert.deepEqual(processes, []);
  assert.deepEqual(reads, []);
});

test("development process registry is replaced atomically and only removed by its owner", () => {
  const root = mkdtempSync(join(tmpdir(), "linksense-dev-processes-"));
  try {
    const registry = createDevelopmentProcessRegistry(root, "session-current");
    registry.processes.push({
      label: "Runner",
      workspace: "@linksense/runner",
      processGroupId: 101,
    });
    writeDevelopmentProcessRegistry(root, registry);

    assert.deepEqual(
      JSON.parse(readFileSync(developmentProcessRegistryPath(root), "utf8")),
      registry,
    );
    assert.equal(
      removeDevelopmentProcessRegistry(root, "session-newer"),
      false,
    );
    assert.equal(existsSync(developmentProcessRegistryPath(root)), true);
    assert.equal(
      removeDevelopmentProcessRegistry(root, "session-current"),
      true,
    );
    assert.equal(existsSync(developmentProcessRegistryPath(root)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stopDevelopmentApplications clears registered and legacy project services", async () => {
  const root = mkdtempSync(join(tmpdir(), "linksense-dev-stop-"));
  try {
    const registry = createDevelopmentProcessRegistry(root, "session-current");
    registry.processes.push({
      label: "Runner",
      workspace: "@linksense/runner",
      processGroupId: 101,
    });
    writeDevelopmentProcessRegistry(root, registry);

    const aliveGroups = new Set([101, 202]);
    const signals = [];
    const checkedPorts = [];
    let clock = 0;
    const result = await stopDevelopmentApplications(root, {
      gracePeriodMilliseconds: 10,
      pollMilliseconds: 5,
      now: () => clock,
      delay: async (milliseconds) => {
        clock += milliseconds;
      },
      processInspector: {
        currentProcessGroupId: () => 999,
        listListeningProcessIds: (port) => {
          checkedPorts.push(port);
          return ({
            4010: [1_001],
            4000: [2_001],
            18173: [],
          })[port] ?? [];
        },
        readProcess: (pid) =>
          ({
            1_001: {
              pid,
              processGroupId: 101,
              command: `${root}/node_modules/tsx src/index.ts`,
              workingDirectory: resolve(root, "apps/runner"),
            },
            2_001: {
              pid,
              processGroupId: 202,
              command: `${root}/node_modules/tsx src/index.ts`,
              workingDirectory: resolve(root, "apps/api"),
            },
          })[pid],
        readProcessGroupMembers: (processGroupId) =>
          ({
            101: [
              {
                pid: 101,
                processGroupId,
                command: "pnpm --filter @linksense/runner dev",
                workingDirectory: root,
              },
              {
                pid: 102,
                processGroupId,
                command: "python task-tool.py",
                workingDirectory: resolve(root, ".data/dev/workspaces/task-1"),
              },
            ],
            202: [
              {
                pid: 2_001,
                processGroupId,
                command: `${root}/node_modules/tsx src/index.ts`,
                workingDirectory: resolve(root, "apps/api"),
              },
            ],
          })[processGroupId] ?? [],
        processGroupExists: (processGroupId) => aliveGroups.has(processGroupId),
        signalProcessGroup: (processGroupId, signal) => {
          signals.push({ processGroupId, signal });
          if (signal === "SIGKILL" || processGroupId === 101) {
            aliveGroups.delete(processGroupId);
          }
        },
      },
    });

    assert.deepEqual(checkedPorts, [4010, 4000, 18173, 3001]);
    assert.deepEqual(signals, [
      { processGroupId: 101, signal: "SIGTERM" },
      { processGroupId: 202, signal: "SIGTERM" },
      { processGroupId: 202, signal: "SIGKILL" },
    ]);
    assert.deepEqual(result.stoppedServices, ["Runner", "API"]);
    assert.deepEqual(result.forcedServices, ["API"]);
    assert.deepEqual(result.warnings, []);
    assert.equal(existsSync(developmentProcessRegistryPath(root)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stopDevelopmentApplications clears only this repository's Compose helpers", async () => {
  const root = mkdtempSync(join(tmpdir(), "linksense-dev-compose-stop-"));
  try {
    const signals = [];
    const aliveGroups = new Set([606, 707]);
    const projectProcesses = [
      {
        pid: 606,
        processGroupId: 606,
        command:
          "docker compose -f docker-compose.yml -f deploy/compose/docker-compose.dev.yml watch --no-up api runner web",
        workingDirectory: root,
      },
      {
        pid: 707,
        processGroupId: 707,
        command:
          "docker compose -f docker-compose.yml -f deploy/compose/docker-compose.dev.yml logs --follow api runner web",
        workingDirectory: root,
      },
      {
        pid: 808,
        processGroupId: 808,
        command:
          "docker compose -f docker-compose.yml -f deploy/compose/docker-compose.dev.yml watch --no-up api runner web",
        workingDirectory: "/tmp/another-project",
      },
    ];
    const result = await stopDevelopmentApplications(root, {
      processInspector: {
        currentProcessGroupId: () => 999,
        listProcesses: () => projectProcesses,
        listListeningProcessIds: () => [],
        readProcess: () => undefined,
        readProcessGroupMembers: (processGroupId) =>
          projectProcesses.filter(
            (processEntry) =>
              processEntry.processGroupId === processGroupId,
          ),
        processGroupExists: (processGroupId) =>
          aliveGroups.has(processGroupId),
        signalProcessGroup: (processGroupId, signal) => {
          signals.push({ processGroupId, signal });
          aliveGroups.delete(processGroupId);
        },
      },
    });

    assert.deepEqual(signals, [
      { processGroupId: 606, signal: "SIGTERM" },
      { processGroupId: 707, signal: "SIGTERM" },
    ]);
    assert.deepEqual(result.stoppedServices, ["Compose helpers"]);
    assert.deepEqual(result.warnings, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stopDevelopmentApplications refuses stale groups and unrelated port owners", async () => {
  const root = mkdtempSync(join(tmpdir(), "linksense-dev-stop-safe-"));
  try {
    const registry = createDevelopmentProcessRegistry(root, "session-stale");
    registry.processes.push({
      label: "Web",
      workspace: "@linksense/web",
      processGroupId: 303,
    });
    writeDevelopmentProcessRegistry(root, registry);
    const signals = [];

    const result = await stopDevelopmentApplications(root, {
      processInspector: {
        currentProcessGroupId: () => 999,
        listListeningProcessIds: (port) => (port === 4000 ? [4_001] : []),
        readProcess: (pid) => ({
          pid,
          processGroupId: 404,
          command: "node another-project/server.mjs",
          workingDirectory: "/tmp/another-project",
        }),
        readProcessGroupMembers: () => [
          {
            pid: 303,
            processGroupId: 303,
            command: "node another-project/server.mjs",
            workingDirectory: "/tmp/another-project",
          },
        ],
        processGroupExists: () => true,
        signalProcessGroup: (processGroupId, signal) => {
          signals.push({ processGroupId, signal });
        },
      },
    });

    assert.deepEqual(signals, []);
    assert.deepEqual(result.stoppedServices, []);
    assert.match(result.warnings[0], /stale process group 303/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stopDevelopmentApplications never kills a terminal process group shared with a service", async () => {
  const root = mkdtempSync(join(tmpdir(), "linksense-dev-stop-mixed-"));
  try {
    const signals = [];
    const result = await stopDevelopmentApplications(root, {
      processInspector: {
        currentProcessGroupId: () => 999,
        listListeningProcessIds: (port) => (port === 4000 ? [5_001] : []),
        readProcess: (pid) => ({
          pid,
          processGroupId: 505,
          command: `${root}/node_modules/tsx src/index.ts`,
          workingDirectory: resolve(root, "apps/api"),
        }),
        readProcessGroupMembers: (processGroupId) => [
          {
            pid: 505,
            processGroupId,
            command: "-zsh",
            workingDirectory: root,
          },
          {
            pid: 5_001,
            processGroupId,
            command: `${root}/node_modules/tsx src/index.ts`,
            workingDirectory: resolve(root, "apps/api"),
          },
        ],
        processGroupExists: () => true,
        signalProcessGroup: (processGroupId, signal) => {
          signals.push({ processGroupId, signal });
        },
      },
    });

    assert.deepEqual(signals, []);
    assert.deepEqual(result.stoppedServices, []);
    assert.match(result.warnings[0], /mixed process group 505/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
