import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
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
import dshPackage from "../packages/ai-adapter/src/dsh-bridge/package.json" with { type: "json" };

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
  writeDevelopmentProcessRegistry,
} from "./dev-processes.mjs";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(scriptDirectory, "..");
const { satisfies } = createRequire(new URL("../packages/shared/package.json", import.meta.url))("semver");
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
    { cwd: rootDirectory, env: hostEnvironment, stdio: "inherit" },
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
  const install = spawnSync("pnpm", ["install", "--prod", "--frozen-lockfile"], {
    cwd: bootstrapDirectory,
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

export function hostDevelopmentCommands(environment, { docs = false } = {}) {
  return [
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
      args: [
        "--filter",
        "@linksense/web",
        "exec",
        "vite",
        "--host",
        environment.LINKSENSE_DEV_WEB_BIND_ADDRESS,
        "--port",
        environment.LINKSENSE_DEV_WEB_PORT,
        "--strictPort",
      ],
    },
  ];
}

export function hostPreparationCommands() {
  return [
    // ACP loads its profile and MCP subprocesses outside the Dev Host's
    // --conditions=development environment. Keep the shared JS export current.
    ["--filter", "@linksense/shared", "build"],
    ["db:generate"],
    ["db:migrate:deploy"],
    ["db:seed"],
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

function loadHostEnvironment(rootDirectory) {
  const configuredPath = process.env.LINKSENSE_ENV_FILE?.trim();
  const environmentFile = resolve(rootDirectory, configuredPath || ".env");
  if (!existsSync(environmentFile)) {
    if (configuredPath) {
      throw new Error(
        `Configured environment file does not exist: ${environmentFile}`,
      );
    }
    copyFileSync(resolve(rootDirectory, ".env.example"), environmentFile);
    console.log("Created .env from .env.example for local development.");
  }
  return {
    ...process.env,
    ...parseEnv(readFileSync(environmentFile, "utf8")),
  };
}

function runPreparation(environment, rootDirectory) {
  for (const args of hostPreparationCommands()) {
    const result = spawnSync("pnpm", args, {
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
  };

  for (const command of hostDevelopmentCommands(environment, { docs })) {
    const child = spawn("pnpm", command.args, {
      cwd: rootDirectory,
      env: environment,
      stdio: "inherit",
      detached,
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

  assertHostDshNodeVersion(process.versions.node);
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
  runPreparation(environment, repositoryRoot);
  prepareHostDshRuntime(environment, repositoryRoot);

  // The Help Center is optional for application work; start it only on demand.
  const docs = argumentsList.includes("--docs");
  const session = startHostSession(environment, repositoryRoot, docs);
  const stopFromSignal = (signal) => session.shutdown(signal);
  process.once("SIGINT", stopFromSignal);
  process.once("SIGTERM", stopFromSignal);
  try {
    await Promise.race([
      waitForHostDevelopmentApplicationReadiness(environment, { docs }),
      session.completion.then(() => {
        throw new Error("A host development service stopped during startup");
      }),
    ]);
    console.log(
      `Host-mode LinkSense is ready on :${environment.LINKSENSE_DEV_WEB_PORT}; local-process workers are development-only and provide no isolation.`,
    );
    await session.completion;
  } finally {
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
