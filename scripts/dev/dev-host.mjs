import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import dshPackage from "../../packages/ai-adapter/src/dsh-bridge/package.json" with { type: "json" };

import {
  assertApiPortAvailable,
  assertRunnerPortAvailable,
  assertWebPortAvailable,
  buildDevelopmentEnvironment,
  createApplicationShutdown,
  resolvePortableUserDataRoot,
  waitForDevelopmentApplicationReadiness,
} from "./dev.mjs";
import {
  createDevelopmentProcessRegistry,
  removeDevelopmentProcessRegistry,
  stopDevelopmentApplications,
  stopWindowsWatchChildren,
  windowsHostProcessTag,
  writeDevelopmentProcessRegistry,
} from "./dev-processes.mjs";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(scriptDirectory, "../..");
const { satisfies } = createRequire(new URL("../../packages/shared/package.json", import.meta.url))("semver");
const composeOnlyHosts = new Set([
  "api",
  "host.docker.internal",
  "minio",
  "postgres",
  "redis",
  "runner",
]);

function required(source, name) {
  const value = source[name]?.trim();
  if (!value) throw new Error(`${name} is required for pnpm dev:host`);
  return value;
}

function loopbackOrigin(host, port) {
  const normalizedHost = host === "::1" ? "[::1]" : host;
  return `http://${normalizedHost}:${port}`;
}

export function buildHostDevelopmentEnvironment(
  source,
  rootDirectory = repositoryRoot,
) {
  const development = buildDevelopmentEnvironment(source, { https: false });
  const userDataRoot = resolvePortableUserDataRoot(
    source.LINKSENSE_USER_DATA_ROOT,
    source,
    rootDirectory,
  );
  const runnerOrigin = loopbackOrigin(
    development.LINKSENSE_DEV_RUNNER_BIND_ADDRESS,
    development.LINKSENSE_DEV_RUNNER_PORT,
  );
  const apiOrigin = loopbackOrigin(
    development.LINKSENSE_DEV_API_BIND_ADDRESS,
    development.LINKSENSE_DEV_API_PORT,
  );
  const nodeOptions = [source.NODE_OPTIONS?.trim(), "--conditions=development"]
    .filter(Boolean)
    .join(" ");
  const environment = {
    ...development,
    NODE_ENV: "development",
    NODE_OPTIONS: nodeOptions,
    HOST: development.LINKSENSE_DEV_API_BIND_ADDRESS,
    PORT: development.LINKSENSE_DEV_API_PORT,
    LINKSENSE_TRUST_PROXY: "false",
    LINKSENSE_RUNNER_MODE: "controller",
    LINKSENSE_WORKER_PROVIDER: "local-process",
    LINKSENSE_AGENT_PACKAGES: "false",
    LINKSENSE_MANAGED_BROWSER_ENABLED: "false",
    LINKSENSE_RUNNER_HOST: development.LINKSENSE_DEV_RUNNER_BIND_ADDRESS,
    LINKSENSE_RUNNER_PORT: development.LINKSENSE_DEV_RUNNER_PORT,
    LINKSENSE_RUNNER_URL: runnerOrigin,
    LINKSENSE_API_INTERNAL_URL: apiOrigin,
    LINKSENSE_CONTROLLER_INTERNAL_URL: runnerOrigin,
    LINKSENSE_ENABLE_DEVELOPMENT_ENDPOINTS: "true",
    LINKSENSE_REMOVE_WORKERS_ON_SHUTDOWN: "true",
    LINKSENSE_USER_DATA_ROOT: userDataRoot,
    LINKSENSE_DSH_BOOTSTRAP_DIR: join(userDataRoot, ".dsh-runtime"),
    LINKSENSE_CODEX_HOME_TEMPLATE: resolve(
      rootDirectory,
      "deploy/codex-home-template",
    ),
    LINKSENSE_WORKER_IMAGE_REVISION: "host-development",
    VITE_API_BASE_URL: "",
    LINKSENSE_DEV_API_PROXY_TARGET: apiOrigin,
    LINKSENSE_DEV_DOCS_PROXY_TARGET: "http://127.0.0.1:3001",
  };
  delete environment.LINKSENSE_USER_DATA_VOLUME;
  return environment;
}

const dshInstallStamp = ".linksense-install.json";

function assertWindowsCommandArguments(args) {
  if (args.some((arg) => !/^[a-z0-9_@./:-]+$/iu.test(arg))) {
    throw new Error("Unsafe argument for Windows development command");
  }
}

export function hostPnpmCommand(args, platform = process.platform, cli = process.env.npm_execpath) {
  if (platform !== "win32") return ["pnpm", args];
  assertWindowsCommandArguments(args);
  // Prefer pnpm's active native or JS entry. A direct Node launch may only have a .cmd shim on PATH.
  if (/pnpm\.exe$/iu.test(cli)) return [cli, args];
  if (/pnpm\.[cm]?js$/iu.test(cli)) return [process.execPath, [cli, ...args]];
  return [process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "pnpm", ...args]];
}

export function assertHostDshNodeVersion(version) {
  const range = dshPackage.engines.node;
  if (!satisfies(version, range)) {
    throw new Error(
      `DeepSeek Harness requires Node.js ${range}. Found ${version}. Run fnm install 24 and fnm use 24 before pnpm dev:host.`,
    );
  }
}

/** The pinned manifest and lockfile decide when the frozen installation is stale. */
export function readDshInstallState(bootstrapDirectory) {
  const hash = createHash("sha256");
  for (const name of readdirSync(bootstrapDirectory).sort()) {
    if (["node_modules", "workspace", dshInstallStamp].includes(name)) continue;
    hash.update(name).update("\0");
    hash.update(readFileSync(join(bootstrapDirectory, name)));
    hash.update("\0");
  }
  const fingerprint = hash.digest("hex");
  const stampFile = join(bootstrapDirectory, dshInstallStamp);
  const installed =
    existsSync(join(bootstrapDirectory, "node_modules/@deepseek-ai/dsh/package.json")) &&
    existsSync(stampFile);
  const current =
    installed &&
    JSON.parse(readFileSync(stampFile, "utf8")).fingerprint === fingerprint;
  return { fingerprint, current };
}

/**
 * Freezes the pinned DSH installation under the host data root. The release
 * Worker image bakes the same files and installation at build time.
 */
export function prepareHostDshRuntime(environment, rootDirectory = repositoryRoot) {
  const bootstrapDirectory = environment.LINKSENSE_DSH_BOOTSTRAP_DIR;
  if (!environment.LINKSENSE_USER_DATA_ROOT ||
      bootstrapDirectory !== join(environment.LINKSENSE_USER_DATA_ROOT, ".dsh-runtime")) {
    throw new Error("Invalid Host DSH directory");
  }
  assertHostDshNodeVersion(process.versions.node);
  // Package-manager and toolchain lookups need the developer's real PATH.
  const hostEnvironment = { ...process.env, ...environment };
  const materialize = spawnSync(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      "--input-type=module",
      "--eval",
      `import { writeDshBootstrap } from "./packages/ai-adapter/src/index.ts";
       await writeDshBootstrap(${JSON.stringify(bootstrapDirectory)});`,
    ],
    { cwd: rootDirectory, env: hostEnvironment, stdio: "inherit", timeout: 30_000 },
  );
  if (materialize.error) throw materialize.error;
  if (materialize.status !== 0) {
    throw new Error(
      `Writing the DSH runtime exited with ${materialize.status ?? "no status"}`,
    );
  }
  const { fingerprint, current } = readDshInstallState(bootstrapDirectory);
  if (current) return;
  const registry = environment.LINKSENSE_NODE_PACKAGE_REGISTRY_URL?.trim();
  const install = spawnSync(...hostPnpmCommand(["install", "--prod", "--frozen-lockfile"]), {
    cwd: bootstrapDirectory,
    timeout: 5 * 60_000,
    env: {
      ...hostEnvironment,
      ...(registry ? { NPM_CONFIG_REGISTRY: registry } : {}),
    },
    stdio: "inherit",
  });
  if (install.error) throw install.error;
  if (install.status !== 0) {
    throw new Error(
      `Installing the DSH runtime exited with ${install.status ?? "no status"}`,
    );
  }
  mkdirSync(join(bootstrapDirectory, "workspace"), { recursive: true });
  writeFileSync(
    join(bootstrapDirectory, dshInstallStamp),
    JSON.stringify({ fingerprint }),
    { mode: 0o600 },
  );
}

export function assertHostDependencyEndpoints(environment) {
  const urlDependencies = [
    ["DATABASE_URL", required(environment, "DATABASE_URL")],
    ["REDIS_URL", required(environment, "REDIS_URL")],
  ];
  if ((environment.LINKSENSE_EDITION?.trim() || "full") === "full") {
    urlDependencies.push(
      [
        "LINKSENSE_KB_ELASTICSEARCH_URL",
        required(environment, "LINKSENSE_KB_ELASTICSEARCH_URL"),
      ],
      ["DOCLING_SERVE_URL", required(environment, "DOCLING_SERVE_URL")],
    );
  }
  for (const [name, value] of urlDependencies) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`${name} must be a valid host-reachable URL`);
    }
    assertHostReachableName(name, url.hostname);
  }
  const objectStorageProvider =
    environment.LINKSENSE_OBJECT_STORAGE_PROVIDER?.trim() ||
    (environment.MINIO_ENDPOINT?.trim() ? "minio" : "local-filesystem");
  if (objectStorageProvider === "local-filesystem") return;
  const minioEndpoint = required(environment, "MINIO_ENDPOINT");
  let minioHost = minioEndpoint;
  if (minioEndpoint.includes(":")) {
    try {
      minioHost = new URL(
        minioEndpoint.includes("://")
          ? minioEndpoint
          : `http://${minioEndpoint}`,
      ).hostname;
    } catch {
      throw new Error("MINIO_ENDPOINT must identify a host-reachable service");
    }
  }
  assertHostReachableName("MINIO_ENDPOINT", minioHost);
}

function assertHostReachableName(name, hostname) {
  if (composeOnlyHosts.has(hostname.toLowerCase())) {
    throw new Error(
      `${name} uses the container-only host ${hostname}; configure localhost or a remote host before running pnpm dev:host`,
    );
  }
}

function workspaceBinary(directory, packageName, name = packageName) {
  const require = createRequire(join(directory, "package.json"));
  const manifest = require.resolve(`${packageName}/package.json`);
  const { bin } = require(manifest);
  return resolve(dirname(manifest), typeof bin === "string" ? bin : bin[name]);
}

export function hostDevelopmentCommands(environment, { docs = false, windowsRegistry } = {}) {
  const webArgs = [
    "--host",
    environment.LINKSENSE_DEV_WEB_BIND_ADDRESS,
    "--port",
    environment.LINKSENSE_DEV_WEB_PORT,
    "--strictPort",
  ];
  const commands = [
    {
      label: "Runner",
      workspace: "@linksense/runner",
      args: ["--filter", "@linksense/runner", "dev"],
    },
    {
      label: "API",
      workspace: "@linksense/api",
      args: ["--filter", "@linksense/api", "dev"],
    },
    ...(docs
      ? [
          {
            label: "Docs",
            workspace: "@linksense/docs",
            args: ["--filter", "@linksense/docs", "dev"],
          },
        ]
      : []),
    {
      label: "Web",
      workspace: "@linksense/web",
      args: ["--filter", "@linksense/web", "exec", "vite", ...webArgs],
    },
  ];
  if (!windowsRegistry) return commands;
  // Keep the actual watcher/server as the registered root. A pnpm or cmd
  // wrapper may exit before Windows can terminate its descendants.
  assertWindowsCommandArguments(webArgs);
  return commands.map(({ workspace, label }) => {
    const cwd = join(windowsRegistry.repositoryRoot, "apps", workspace.split("/")[1]);
    const argv0 = windowsHostProcessTag(windowsRegistry, workspace);
    const command = { workspace, label, cwd, argv0, file: process.execPath };
    if (workspace === "@linksense/web") {
      return { ...command, args: [workspaceBinary(cwd, "vite"), ...webArgs] };
    }
    if (workspace === "@linksense/docs") {
      const cli = workspaceBinary(cwd, "@docusaurus/core", "docusaurus");
      return { ...command, args: [cli, "serve", "--host", "0.0.0.0", "--port", "3001", "--no-open"] };
    }
    const cli = workspaceBinary(cwd, "tsx");
    return {
      ...command,
      args: [cli, "watch", "--include", "../../packages/shared/src/**/*.ts", "src/index.ts", argv0],
    };
  });
}

export function hostPreparationCommands({ windows = false, docs = false } = {}) {
  return [
    // ACP loads its profile and MCP subprocesses outside the Dev Host's
    // --conditions=development environment. Keep the shared JS export current.
    ["--filter", "@linksense/shared", "build"],
    ["db:generate"],
    ["db:migrate:deploy"],
    ["db:seed"],
    // Run the build steps from the dev scripts before starting Node directly.
    ...(windows ? [["--filter", "@linksense/api", "build:browser-extension"]] : []),
    ...(windows && docs ? [["--filter", "@linksense/docs", "build"]] : []),
  ];
}

export function hostReadinessPrerequisiteTargets(environment) {
  return [
    {
      name: "Help Center upstream",
      url: new URL(
        "/help/",
        required(environment, "LINKSENSE_DEV_DOCS_PROXY_TARGET"),
      ).toString(),
      headers: {},
      bodyIncludes: 'lang="zh-CN"',
    },
  ];
}

export function waitForHostDevelopmentApplicationReadiness(
  environment,
  options = {},
) {
  return waitForDevelopmentApplicationReadiness(environment, {
    ...options,
    prerequisiteTargets: options.docs
      ? hostReadinessPrerequisiteTargets(environment)
      : [],
  });
}

export function loadHostEnvironment(rootDirectory, source = process.env) {
  const environmentFile = resolve(rootDirectory, source.LINKSENSE_ENV_FILE?.trim() || ".env.host");
  if (!existsSync(environmentFile)) {
    throw new Error(`Configured environment file does not exist: ${environmentFile}`);
  }
  return {
    ...source,
    ...parseEnv(readFileSync(environmentFile, "utf8")),
  };
}

function runPreparation(environment, rootDirectory, docs) {
  for (const args of hostPreparationCommands({ windows: process.platform === "win32", docs })) {
    const result = spawnSync(...hostPnpmCommand(args), {
      cwd: rootDirectory,
      env: environment,
      stdio: "inherit",
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(
        `pnpm ${args.join(" ")} exited with ${result.status ?? "no status"}`,
      );
    }
  }
}

function startHostSession(environment, rootDirectory, docs = false) {
  const detached = process.platform !== "win32";
  const sessionId = randomUUID();
  const registry = createDevelopmentProcessRegistry(rootDirectory, sessionId);
  const children = [];
  let shuttingDown = false;
  let settleCompletion;
  const completion = new Promise((resolveCompletion, rejectCompletion) => {
    let settled = false;
    settleCompletion = (error) => {
      if (settled) return;
      settled = true;
      if (error) rejectCompletion(error);
      else resolveCompletion();
    };
  });
  void completion.catch(() => undefined);
  const shutdownChildren = createApplicationShutdown(children, { detached });
  const shutdown = (signal = "SIGTERM") => {
    if (shuttingDown) return;
    shuttingDown = true;
    shutdownChildren(signal);
    if (!detached) stopWindowsWatchChildren(registry);
  };

  const commands = hostDevelopmentCommands(environment, {
    docs,
    windowsRegistry: detached ? undefined : registry,
  });
  for (const command of commands) {
    const child = spawn(command.file ?? "pnpm", command.args, {
      cwd: command.cwd ?? rootDirectory,
      env: environment,
      stdio: "inherit",
      detached,
      argv0: command.argv0,
    });
    children.push({ ...command, child });
    if (child.pid) {
      registry.processes.push({
        label: command.label,
        workspace: command.workspace,
        processGroupId: child.pid,
      });
      writeDevelopmentProcessRegistry(rootDirectory, registry);
    }
    child.once("error", (error) => settleCompletion(error));
    child.once("exit", (code, signal) => {
      if (shuttingDown || signal === "SIGINT" || signal === "SIGTERM") {
        settleCompletion();
        return;
      }
      settleCompletion(
        new Error(
          `${command.label} exited with ${signal ?? code ?? "an unknown status"}`,
        ),
      );
    });
  }

  return {
    completion,
    sessionId,
    shutdown,
  };
}

export async function main(argumentsList = process.argv.slice(2)) {
  if (argumentsList[0] === "--prepare-dsh") {
    return prepareHostDshRuntime(process.env);
  }
  if (argumentsList.includes("--cleanup")) {
    const result = await stopDevelopmentApplications(repositoryRoot);
    for (const warning of result.warnings) console.warn(`Warning: ${warning}`);
    console.log(
      result.stoppedServices.length > 0
        ? `Cleaned up local LinkSense service processes: ${result.stoppedServices.join(", ")}.`
        : "No residual local LinkSense service processes were found.",
    );
    return;
  }

  const source = loadHostEnvironment(repositoryRoot);
  const environment = buildHostDevelopmentEnvironment(source, repositoryRoot);
  assertHostDependencyEndpoints(environment);
  mkdirSync(environment.LINKSENSE_USER_DATA_ROOT, {
    recursive: true,
    mode: 0o700,
  });
  await stopDevelopmentApplications(repositoryRoot);
  await Promise.all([
    assertRunnerPortAvailable(environment),
    assertApiPortAvailable(environment),
    assertWebPortAvailable(environment),
  ]);
  // The Help Center is optional for application work; start it only on demand.
  const docs = argumentsList.includes("--docs");
  runPreparation(environment, repositoryRoot, docs);
  const session = startHostSession(environment, repositoryRoot, docs);
  const readinessController = new AbortController();
  const stopFromSignal = (signal) => session.shutdown(signal);
  process.once("SIGINT", stopFromSignal);
  process.once("SIGTERM", stopFromSignal);
  try {
    await Promise.race([
      waitForHostDevelopmentApplicationReadiness(environment, { docs, signal: readinessController.signal }),
      session.completion.then(() => {
        throw new Error("A host development service stopped during startup");
      }),
    ]);
    console.log(
      `Host-mode LinkSense is ready on :${environment.LINKSENSE_DEV_WEB_PORT}; local-process workers are development-only and provide no isolation.`,
    );
    await session.completion;
  } finally {
    readinessController.abort();
    session.shutdown();
    removeDevelopmentProcessRegistry(repositoryRoot, session.sessionId);
  }
}

const invokedPath = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : "";
if (invokedPath === import.meta.url) {
  void main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
