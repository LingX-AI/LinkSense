import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseEnv } from "node:util";
import { findWindowsGitBash, windowsGitBash } from "../../packages/shared/src/windows-host.ts";
import { createDevelopmentProcessRegistry, windowsHostProcessTag } from "./dev-processes.mjs";

import {
  assertHostDependencyEndpoints,
  assertHostDshNodeVersion,
  buildHostDevelopmentEnvironment,
  hostDevelopmentCommands,
  hostPnpmCommand,
  hostPreparationCommands,
  loadHostEnvironment,
  readDshInstallState,
  waitForHostDevelopmentApplicationReadiness,
} from "./dev-host.mjs";

const dependencies = {
  DATABASE_URL: "postgresql://linksense:secret@127.0.0.1:5432/linksense",
  REDIS_URL: "redis://:secret@127.0.0.1:6379/0",
  MINIO_ENDPOINT: "127.0.0.1",
  LINKSENSE_EDITION: "core",
  LINKSENSE_RUNNER_SHARED_SECRET: "runner-secret",
};

function readinessResponse(url, status = 200) {
  if (url.endsWith("/auth/refresh")) {
    return Response.json(
      { error_code: "AUTH_SESSION_EXPIRED" },
      { status: status === 200 ? 401 : status },
    );
  }
  if (url.endsWith("/system/bootstrap")) {
    return Response.json({ success: true }, { status });
  }
  if (url.includes(".tsx")) {
    return new Response("export default {}", {
      status,
      headers: { "content-type": "text/javascript" },
    });
  }
  if (url.includes(".css")) {
    return new Response(":root {}", {
      status,
      headers: { "content-type": "text/css" },
    });
  }
  return new Response(
    `<html lang="${url.includes("/en-US/") ? "en-US" : "zh-CN"}"></html>`,
    { status },
  );
}

test("host development exposes cleanup as a recovery command", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../../package.json", import.meta.url), "utf8"),
  );

  assert.equal(packageJson.scripts["dev:host"], "node scripts/dev/dev-host.mjs");
  assert.equal(
    packageJson.scripts["dev:host:cleanup"],
    "node scripts/dev/dev-host.mjs --cleanup",
  );
  assert.equal(packageJson.scripts["dev:host:stop"], undefined);
});

test("host startup reads only .env.host or the explicit override", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "linksense host "));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, ".env"), "MODE=docker");
  assert.throws(() => loadHostEnvironment(root, {}), /\.env\.host/u);
  await writeFile(join(root, ".env.host"), "MODE=host");
  await writeFile(join(root, ".env.other"), "MODE=other");
  assert.equal(loadHostEnvironment(root, {}).MODE, "host");
  assert.equal(loadHostEnvironment(root, { LINKSENSE_ENV_FILE: ".env.other" }).MODE, "other");
});

test("Windows Host locates Git Bash under Program Files or next to git.exe and ignores WSL", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "linksense Git "));
  context.after(() => rm(root, { recursive: true, force: true }));
  const cmd = join(root, "Git", "cmd");
  const tools = join(root, "Git", "usr", "bin");
  await mkdir(cmd, { recursive: true });
  await mkdir(tools, { recursive: true });
  await writeFile(join(root, "bash.exe"), "");
  await writeFile(join(cmd, "git.exe"), "");
  assert.equal(findWindowsGitBash({ PATH: root }), undefined);
  assert.throws(() => windowsGitBash({ PATH: root }), /Git for Windows/u);
  const bash = join(tools, "bash.exe");
  await writeFile(bash, "");
  assert.equal(windowsGitBash({ ProgramFiles: root }), bash);
  assert.equal(windowsGitBash({ PATH: cmd }), bash);
});

test("Windows host pnpm uses the active CLI and handles command shims without shell injection", () => {
  const cli = "C:\\Program Files\\corepack\\pnpm.cjs";
  const native = "C:\\Program Files\\pnpm\\pnpm.exe";
  const { args } = hostDevelopmentCommands(buildHostDevelopmentEnvironment(dependencies)).at(-1);
  assert.deepEqual(hostPnpmCommand(args, "win32", cli), [process.execPath, [cli, ...args]]);
  assert.deepEqual(hostPnpmCommand(args, "win32", native), [native, args]);
  assert.deepEqual(hostPnpmCommand(args, "linux", cli), ["pnpm", args]);
  const preparation = hostPreparationCommands({ windows: true, docs: true });
  for (const command of [...preparation, ["install", "--prod", "--frozen-lockfile"], args]) {
    assert.deepEqual(hostPnpmCommand(command, "win32", "pnpm.cmd"), [
      process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "pnpm", ...command],
    ]);
  }
  for (const invalid of ["localhost&echo", "%PATH%", "127.0.0.1\nexit"]) {
    for (const entry of [cli, native, ""]) {
      assert.throws(() => hostPnpmCommand(["--host", invalid], "win32", entry), /unsafe/iu);
    }
  }
});

test("the tracked host template is a valid minimal Core configuration", async () => {
  const template = parseEnv(
    await readFile(
      new URL("../../deploy/development/env.host.example", import.meta.url),
      "utf8",
    ),
  );
  const environment = buildHostDevelopmentEnvironment(template);

  assert.doesNotThrow(() => assertHostDependencyEndpoints(environment));
  assert.equal(environment.LINKSENSE_EDITION, "core");
  assert.equal(
    environment.LINKSENSE_OBJECT_STORAGE_PROVIDER,
    "local-filesystem",
  );
  assert.equal(environment.MINIO_ENDPOINT, undefined);
  assert.equal(environment.LINKSENSE_KB_ELASTICSEARCH_URL, undefined);
  assert.equal(environment.DOCLING_SERVE_URL, undefined);
  const secrets = [
    environment.LINKSENSE_JWT_SECRET,
    environment.LINKSENSE_LOGIN_RATE_LIMIT_HMAC_SECRET,
    environment.LINKSENSE_PASSWORD_RESET_RATE_LIMIT_HMAC_SECRET,
    environment.LINKSENSE_CREDENTIAL_MASTER_KEY,
    environment.LINKSENSE_RUNNER_SHARED_SECRET,
  ];
  assert.equal(new Set(secrets).size, secrets.length);
  assert.ok(secrets.every((secret) => secret.length >= 32));
});

test("host development selects the non-isolated provider and preserves the configured Web port", () => {
  const root = join(tmpdir(), "linksense host");
  const environment = buildHostDevelopmentEnvironment(
    {
      ...dependencies,
      LINKSENSE_DEV_WEB_ORIGIN: "http://localhost:5273",
      LINKSENSE_DEV_WEB_PORT: "5273",
      LINKSENSE_DEV_API_PORT: "4100",
      LINKSENSE_DEV_RUNNER_PORT: "4110",
      LINKSENSE_AGENT_PACKAGES: "true",
      LINKSENSE_USER_DATA_ROOT: "${PWD}/.data/host-users",
    },
    root,
  );

  assert.equal(environment.NODE_ENV, "development");
  assert.equal(environment.LINKSENSE_WORKER_PROVIDER, "local-process");
  assert.equal(environment.LINKSENSE_AGENT_PACKAGES, "false");
  assert.equal(environment.LINKSENSE_MANAGED_BROWSER_ENABLED, "false");
  assert.equal(environment.LINKSENSE_RUNNER_MODE, "controller");
  assert.equal(environment.LINKSENSE_RUNNER_HOST, "127.0.0.1");
  assert.equal(environment.LINKSENSE_RUNNER_URL, "http://127.0.0.1:4110");
  assert.equal(environment.LINKSENSE_API_INTERNAL_URL, "http://127.0.0.1:4100");
  assert.equal(environment.LINKSENSE_DEV_WEB_PORT, "5273");
  assert.equal(
    environment.LINKSENSE_USER_DATA_ROOT,
    join(root, ".data/host-users"),
  );
  assert.equal(environment.LINKSENSE_USER_DATA_VOLUME, undefined);
});

test("a request to prepare DSH runs only the installer and rejects paths outside the host cache", () => {
  const result = spawnSync(process.execPath, ["scripts/dev/dev-host.mjs", "--prepare-dsh"], {
    encoding: "utf8",
    env: {
      ...process.env, LINKSENSE_ENV_FILE: "nonexistent",
      LINKSENSE_USER_DATA_ROOT: join(tmpdir(), "host root"),
      LINKSENSE_DSH_BOOTSTRAP_DIR: join(tmpdir(), "invalid dsh path"),
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid Host DSH directory/u);
});

test("host development checks the DeepSeek Harness Node engine before preparing the runtime", () => {
  for (const version of ["24.22.1", "24.22.2", "25.0.0", "26.13.0"]) {
    assert.throws(() => assertHostDshNodeVersion(version), /DeepSeek Harness.*24\.22\.3.*fnm/u);
  }
  for (const version of ["24.22.3", "24.24.0", "26.13.1"]) {
    assert.doesNotThrow(() => assertHostDshNodeVersion(version));
  }
});

test("host development keeps the DSH runtime inside the user data root", () => {
  const root = join(tmpdir(), "linksense host");
  const environment = buildHostDevelopmentEnvironment({
    ...dependencies,
    LINKSENSE_USER_DATA_ROOT: "${PWD}/.data/host-users",
  }, root);

  assert.equal(
    environment.LINKSENSE_DSH_BOOTSTRAP_DIR,
    join(root, ".data/host-users/.dsh-runtime"),
  );
});

test("the DSH installation is current only for an unchanged pinned installation", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "linksense-host-dsh-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const bootstrap = join(root, "dsh");
  await mkdir(join(bootstrap, "node_modules/@deepseek-ai/dsh"), { recursive: true });
  await writeFile(join(bootstrap, "node_modules/@deepseek-ai/dsh/package.json"), "{}");
  await writeFile(join(bootstrap, "pnpm-lockfile.yaml"), "lockfile: v9\n");

  const before = readDshInstallState(bootstrap);
  assert.equal(before.current, false);
  await writeFile(join(bootstrap, ".linksense-install.json"), JSON.stringify({ fingerprint: before.fingerprint }));
  assert.equal(readDshInstallState(bootstrap).current, true);

  // A changed pin must invalidate the stamp, or stale dependencies stay installed.
  await writeFile(join(bootstrap, "pnpm-lockfile.yaml"), "lockfile: v9\nchanged\n");
  assert.equal(readDshInstallState(bootstrap).current, false);

  await rm(join(bootstrap, "node_modules"), { recursive: true, force: true });
  assert.equal(readDshInstallState(bootstrap).current, false);
});

test("host development sends browser API requests through the same-origin Vite proxy", () => {
  const environment = buildHostDevelopmentEnvironment({
    ...dependencies,
    LINKSENSE_DEV_API_PORT: "4100",
  });

  assert.equal(environment.VITE_API_BASE_URL, "");
  assert.equal(
    environment.LINKSENSE_DEV_API_PROXY_TARGET,
    "http://127.0.0.1:4100",
  );
});

test("POSIX host development starts every application with pnpm and passes the dynamic Web port", () => {
  const environment = buildHostDevelopmentEnvironment({
    ...dependencies,
    LINKSENSE_DEV_WEB_PORT: "5273",
  });
  const commands = hostDevelopmentCommands(environment);

  assert.deepEqual(
    commands.map((command) => command.workspace),
    ["@linksense/runner", "@linksense/api", "@linksense/web"],
  );
  assert.deepEqual(
    hostDevelopmentCommands(environment, { docs: true }).map(
      (command) => command.workspace,
    ),
    ["@linksense/runner", "@linksense/api", "@linksense/docs", "@linksense/web"],
  );
  assert.deepEqual(commands.at(-1)?.args, [
    "--filter",
    "@linksense/web",
    "exec",
    "vite",
    "--host",
    "127.0.0.1",
    "--port",
    "5273",
    "--strictPort",
  ]);
  assert.deepEqual(hostPreparationCommands(), [
    ["--filter", "@linksense/shared", "build"],
    ["db:generate"],
    ["db:migrate:deploy"],
    ["db:seed"],
  ]);
  assert.equal(
    commands.some((command) => command.args.includes("docker")),
    false,
  );
});

test("Windows tags the actual service processes and passes the tag through tsx watch", () => {
  const environment = buildHostDevelopmentEnvironment(dependencies);
  const registry = createDevelopmentProcessRegistry(join(import.meta.dirname, "../.."), "session");
  const commands = hostDevelopmentCommands(environment, { docs: true, windowsRegistry: registry });
  assert.deepEqual(commands.map(({ label }) => label), ["Runner", "API", "Docs", "Web"]);
  for (const { file, args, workspace, cwd, argv0 } of commands) {
    assert.equal(file, process.execPath);
    assert.equal(argv0, windowsHostProcessTag(registry, workspace));
    assert.equal(cwd, join(registry.repositoryRoot, "apps", workspace.split("/")[1]));
    if (workspace === "@linksense/web") {
      assert.match(args[0], /vite\.js$/u);
      assert.deepEqual(args.slice(1), ["--host", "127.0.0.1", "--port", environment.LINKSENSE_DEV_WEB_PORT, "--strictPort"]);
    } else if (workspace === "@linksense/docs") {
      assert.match(args[0], /docusaurus\.mjs$/u);
      assert.deepEqual(args.slice(1), ["serve", "--host", "0.0.0.0", "--port", "3001", "--no-open"]);
    } else {
      assert.match(args[0], /cli\.mjs$/u);
      assert.deepEqual(args.slice(1), ["watch", "--include", "../../packages/shared/src/**/*.ts", "src/index.ts", argv0]);
    }
  }
  assert.deepEqual(hostPreparationCommands({ windows: true, docs: true }).slice(-2), [
    ["--filter", "@linksense/api", "build:browser-extension"],
    ["--filter", "@linksense/docs", "build"],
  ]);
  assert.deepEqual(hostPreparationCommands({ windows: true }).at(-1), [
    "--filter", "@linksense/api", "build:browser-extension",
  ]);
  assert.throws(() => hostDevelopmentCommands(
    { ...environment, LINKSENSE_DEV_WEB_BIND_ADDRESS: "localhost&echo" },
    { windowsRegistry: registry },
  ), /unsafe/iu);
});

for (const workspace of ["api", "runner"]) {
  test(`host ${workspace} development preserves the shared source glob and application entry point`, async (context) => {
    const root = await mkdtemp(join(tmpdir(), "linksense-host-dev-"));
    context.after(() => rm(root, { recursive: true, force: true }));
    const appDirectory = join(root, "apps", workspace);
    const localesDirectory = join(root, "packages/shared/src/locales");
    await mkdir(appDirectory, { recursive: true });
    await mkdir(localesDirectory, { recursive: true });
    for (const locale of ["en-US", "zh-CN"]) {
      await writeFile(join(localesDirectory, `${locale}.ts`), "export {};\n");
    }
    const packageJson = JSON.parse(
      await readFile(new URL(`../../apps/${workspace}/package.json`, import.meta.url), "utf8"),
    );
    if (workspace === "api") {
      await mkdir(join(appDirectory, "scripts"));
      await writeFile(
        join(appDirectory, "scripts/build-browser-extension.mjs"),
        'process.stdout.write("browser-extension-built\\n");\n',
      );
    }
    const options = { cwd: appDirectory, encoding: "utf8", timeout: 5_000 };
    const windows = process.platform === "win32";
    if (windows) {
      await writeFile(join(appDirectory, "tsx.cmd"), "@node -e \"console.log(process.argv.slice(1).join('\\n'))\" -- %*\r\n");
    }
    const result = windows
      ? spawnSync("cmd.exe", ["/d", "/s", "/c", `"${packageJson.scripts.dev}"`], { ...options, windowsVerbatimArguments: true })
      : spawnSync("/bin/sh", ["-c", 'tsx() { printf "%s\\n" "$@"; }\n' + packageJson.scripts.dev], options);

    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trimEnd().split(/\r?\n/u), [
      ...(workspace === "api" ? ["browser-extension-built"] : []),
      "watch", "--include", "../../packages/shared/src/**/*.ts", "src/index.ts",
    ]);
  });
}

test("host readiness waits for Docs before probing the Vite Help Center proxy", async () => {
  const environment = buildHostDevelopmentEnvironment({
    ...dependencies,
    LINKSENSE_DEV_WEB_PORT: "5273",
  });
  const docsUrl = "http://127.0.0.1:3001/help/";
  const proxyUrl = "http://127.0.0.1:5273/help/";
  const calls = [];
  let docsAttempts = 0;

  await waitForHostDevelopmentApplicationReadiness(environment, {
    timeoutMs: 1_000,
    intervalMs: 1,
    requestTimeoutMs: 10,
    docs: true,
    sleepImplementation: async () => undefined,
    fetchImplementation: async (url) => {
      calls.push(url);
      if (url === docsUrl) {
        docsAttempts += 1;
        return readinessResponse(url, docsAttempts >= 2 ? 200 : 503);
      }
      return readinessResponse(url);
    },
  });

  assert.deepEqual(calls.slice(0, 2), [docsUrl, docsUrl]);
  assert.ok(calls.indexOf(proxyUrl) > 1);
});

test("host readiness skips the Help Center unless docs is requested", async () => {
  const environment = buildHostDevelopmentEnvironment({
    ...dependencies,
    LINKSENSE_DEV_WEB_PORT: "5273",
  });
  const calls = [];

  await waitForHostDevelopmentApplicationReadiness(environment, {
    timeoutMs: 1_000,
    intervalMs: 1,
    requestTimeoutMs: 10,
    sleepImplementation: async () => undefined,
    fetchImplementation: async (url) => {
      calls.push(url);
      return readinessResponse(url);
    },
  });

  assert.equal(calls.some((url) => url.includes("/help/")), false);
});

test("host development rejects container-only dependency addresses instead of falling back", () => {
  for (const [name, value] of [
    ["DATABASE_URL", "postgresql://linksense:secret@postgres:5432/linksense"],
    ["REDIS_URL", "redis://:secret@redis:6379/0"],
    ["MINIO_ENDPOINT", "host.docker.internal"],
  ]) {
    assert.throws(
      () =>
        assertHostDependencyEndpoints({
          ...dependencies,
          [name]: value,
        }),
      new RegExp(`${name} uses the container-only host`, "u"),
    );
  }
});

test("host development accepts remote PostgreSQL, Redis, and MinIO services", () => {
  assert.doesNotThrow(() =>
    assertHostDependencyEndpoints({
      DATABASE_URL:
        "postgresql://linksense:secret@db.internal.example:5432/linksense",
      REDIS_URL: "rediss://:secret@redis.internal.example:6380/0",
      MINIO_ENDPOINT: "objects.internal.example",
      LINKSENSE_EDITION: "core",
    }),
  );
});

test("host development does not require MinIO for local filesystem storage", () => {
  assert.doesNotThrow(() =>
    assertHostDependencyEndpoints({
      DATABASE_URL: dependencies.DATABASE_URL,
      REDIS_URL: dependencies.REDIS_URL,
      LINKSENSE_OBJECT_STORAGE_PROVIDER: "local-filesystem",
      LINKSENSE_EDITION: "core",
    }),
  );
});

test("host development validates full-edition dependencies when the edition is omitted", () => {
  assert.throws(
    () =>
      assertHostDependencyEndpoints({
        DATABASE_URL: dependencies.DATABASE_URL,
        REDIS_URL: dependencies.REDIS_URL,
        MINIO_ENDPOINT: dependencies.MINIO_ENDPOINT,
        LINKSENSE_KB_ELASTICSEARCH_URL: "http://host.docker.internal:9200",
        DOCLING_SERVE_URL: "http://127.0.0.1:5001",
      }),
    /LINKSENSE_KB_ELASTICSEARCH_URL uses the container-only host/u,
  );
});
