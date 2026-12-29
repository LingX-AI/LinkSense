import { spawn } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  symlink,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join, posix } from "node:path";

import {
  HarnessCapabilityUnsupportedError,
  type HarnessV1Session,
  type HarnessV1StartOptions,
} from "@ai-sdk/harness";
import {
  BRIDGE_AUTH_PUBLIC_KEY_ENV,
  harnessSessionDataDirectoryPath,
  harnessStateDirectoryPath,
  shellQuote,
} from "@ai-sdk/harness/utils";
import {
  modelAutoCompactContextRatio,
  modelContextWindowSchema,
  modelIdentifierSchema,
} from "@linksense/shared";
import { findWindowsGitBash, killWindowsProcessTree, windowsSystemDirectory } from "@linksense/shared/windows-host";
import { z } from "zod";

import { dshImagesSchema, restoreDshImages, saveDshImages } from "./dsh-images.js";
import { assertDshRuntime, createDsh, dshCloseReceiptName, dshCompletedSessionEnvironment } from "./dsh.js";
import { harnessToolResult } from "./harness-events.js";
import {
  harnessReasoningEffortSchema,
  type HarnessToolApproval,
  type HarnessTurn,
  type HarnessTurnEvent,
} from "./harness-v2-session.js";
import { harnessModelLimits } from "./model-limits.js";
import { AI_HARNESS_VERSIONS } from "./versions.js";
import { gitBashPath, nativeWindowsPath } from "./workspace-sandbox.js";

const profileName = "linksense";
const providerName = "linksense";
const hostToolMcpTransport = "http"; // Avoid a stdio subprocess for the empty catalog.
const sessionFile = "session.v4.jsonl";
const sessionFormatVersion = 4;
const maxJournalHeaderBytes = 8_192;
const maxJournalBytes = 4 * 1024 * 1024;
const disconnectTimeoutMs = 1_000;
const bridgeEnvironmentSchema = z.strictObject({
  AI_SDK_ACP_BRIDGE_CONFIGURATION: z.string(),
  AI_SDK_ACP_CLIENT_APP_NAME: z.literal("ai-sdk-harness-acp"),
  AI_SDK_ACP_CLIENT_APP_VERSION: z.literal(AI_HARNESS_VERSIONS.adapters.dsh),
  [BRIDGE_AUTH_PUBLIC_KEY_ENV]: z.string().regex(/^[\w-]{43}$/u),
  BRIDGE_WS_PORT: z.literal("0"),
});
const pathSchema = z.string().refine((value) => isAbsolute(value) && !value.includes("\0"));
const effortSchema = z.enum(["minimal", "low", "medium", "high", "xhigh", "max", "none"]);
const settingsSchema = z.object({
  sessionId: z.uuid(),
  workspace: pathSchema,
  runtimeHome: pathSchema,
  nativeHistoryPath: pathSchema.optional(),
  readableAttachmentPaths: z.array(pathSchema).optional(),
  collaborationMode: z.enum(["default", "plan"]).optional(),
  goal: z.strictObject({
    objective: z.string().trim().min(1).max(4_000),
    tokenBudget: z.number().int().positive().safe().nullable().optional(),
  }).optional(),
  bootstrapDir: pathSchema,
  gatewayBaseUrl: z.string()
    .regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/u)
    .refine((value) => URL.canParse(value)),
  gatewayToken: z.string().regex(/^[\w-]{43}$/u),
  model: modelIdentifierSchema,
  contextWindow: modelContextWindowSchema.optional(),
  supportsImageInput: z.boolean().optional(),
  maxOutputTokens: modelContextWindowSchema.optional(),
  reasoningEffort: harnessReasoningEffortSchema.optional(),
  /** The owner's toolchain for DSH's builtin bash, read, write, and search tools. */
  toolEnvironment: z.strictObject({
    PATH: z.string().min(1),
    BASH_ENV: z.string().min(1).optional(),
  }).optional(),
  /**
   * LinkSense's core business-tool MCP servers, keyed by server name. Each is
   * declared on the ACP session, so DSH mounts its native mcp-client plugin
   * inside the session's own Agent scope and names the tools
   * `mcp__<server>__<tool>`, as they are for Pi.
   */
  mcpServers: z.record(
    z.string().regex(/^[A-Za-z0-9_-]{1,32}$/u),
    z.union([
      z.strictObject({
        command: z.string().min(1),
        args: z.array(z.string()),
        env: z.record(z.string().min(1), z.string()),
      }),
      z.strictObject({
        url: z.url({ protocol: /^https?$/u }),
        headers: z.record(z.string().min(1), z.string()),
      }),
    ]),
  ).optional(),
});
type ApprovalEndpoint = { url: string; token: string };
type Settings = z.infer<typeof settingsSchema> & { desktopApproval?: ApprovalEndpoint };
type OpenDshSessionInput = Settings & {
  resumeFrom?: unknown;
  approveTool?: (tool: HarnessToolApproval, signal: AbortSignal) => Promise<boolean>;
  signal: AbortSignal;
};

const nativeStateSchema = z.object({
  acpSessionId: z.uuid(),
  bridge: z.never().optional(),
  recovery: z.never().optional(),
  sandboxCredentialEnvironment: z.never().optional(),
  turnStartConfig: z.never().optional(),
}).and(z.record(z.string(), z.json()));
const checkpointSchema = z.strictObject({
  sessionId: z.uuid(),
  model: modelIdentifierSchema,
  projectDirectory: z.string().regex(/^--[A-Za-z0-9._~-]{1,251}--$/u),
  journal: z.string().min(1).max(maxJournalBytes)
    .refine((journal) => Buffer.byteLength(journal) <= maxJournalBytes).nullable(),
  images: dshImagesSchema.optional(),
  nativeState: nativeStateSchema,
});
const resumeSchema = z.strictObject({
  type: z.literal("resume-session"),
  harnessId: z.literal("dsh"),
  specificationVersion: z.literal("harness-v1"),
  data: checkpointSchema,
});
type Checkpoint = z.infer<typeof checkpointSchema>;
const nativeHeaderSchema = z.looseObject({
  type: z.literal("session"),
  version: z.literal(sessionFormatVersion),
  id: z.uuid(),
  cwd: pathSchema,
  delegationDepth: z.literal(0),
});

const dshContextUpdateSchema = z.object({
  sessionUpdate: z.literal("usage_update"),
  used: z.int().nonnegative(),
  size: z.int().positive(),
});

export function readDshContextUsage(value: unknown): Extract<HarnessTurnEvent, { type: "context-usage" }> | null {
  const update = dshContextUpdateSchema.safeParse(value).data;
  return update ? { type: "context-usage", usedTokens: update.used, modelContextWindow: update.size } : null;
}

const dshCompactionUpdateSchema = z.object({
  sessionUpdate: z.literal("session_info_update"),
  _meta: z.object({
    linksense: z.object({
      contextCompacted: z.object({ id: z.string().min(1) }),
    }),
  }),
});

export function readDshCompaction(value: unknown): Extract<HarnessTurnEvent, { type: "compaction" }> | null {
  const update = dshCompactionUpdateSchema.safeParse(value).data;
  return update
    ? { type: "compaction", toolCallId: `dsh-compaction-${update._meta.linksense.contextCompacted.id}` }
    : null;
}

// The ACP adapter still speaks V1. Keep that protocol inside the DSH integration.
export async function openDshTurn(input: OpenDshSessionInput) {
  const approval = input.approveTool && await serveToolApproval(input.approveTool, input.signal);
  let active: Awaited<ReturnType<typeof openDshSession>>;
  try {
    active = await openDshSession(input, approval?.endpoint);
  } catch (error) {
    approval?.close();
    throw error;
  }
  const { session, model } = active;
  let stopped = false;
  return {
    session: {
      steer: undefined,
      async stream({ prompt, emit, projectToolPreview, projectToolPlan, projectArtifactRef }: Parameters<HarnessTurn["stream"]>[0]) {
        if (typeof prompt !== "string") throw unsupported("DSH accepts text prompts only");
        const turn = await session.doPromptTurn({
          prompt, model, tools: [], skills: [], abortSignal: input.signal,
          emit(part) {
            switch (part.type) {
              case "reasoning-start":
              case "reasoning-end":
                emit({ type: part.type, id: part.id });
                break;
              case "reasoning-delta":
                emit({ type: part.type, id: part.id, delta: part.delta });
                break;
              case "stream-start":
              case "text-delta":
                emit(part);
                break;
              case "tool-call": {
                const preview = projectToolPreview?.(part);
                const plan = projectToolPlan?.(part);
                const artifactRef = projectArtifactRef?.(part);
                emit({ ...part, ...(preview && { preview }), ...(plan && { plan }), ...(artifactRef && { artifactRef }) });
                break;
              }
              case "tool-result": {
                if (part.preliminary) break;
                const result = harnessToolResult(part.isError
                  ? { type: "tool-error", toolName: part.toolName, error: part.result }
                  : { type: "tool-result", toolName: part.toolName, output: part.result });
                if (result) emit({ type: "tool-result", toolCallId: part.toolCallId, toolName: part.toolName, ...result });
                break;
              }
              case "raw": {
                const compaction = readDshCompaction(part.rawValue);
                if (compaction) emit(compaction);
                if (approval) {
                  const contextUsage = readDshContextUsage(part.rawValue);
                  if (contextUsage) emit(contextUsage);
                }
                break;
              }
              case "finish-step":
                emit({ type: "finish-step" });
                if (approval) emit({
                  type: "usage",
                  ...(part.usage.inputTokens.total === undefined ? {} : { inputTokens: part.usage.inputTokens.total }),
                  ...(part.usage.outputTokens.total === undefined ? {} : { outputTokens: part.usage.outputTokens.total }),
                });
                break;
              case "finish":
                emit({ type: "finish", finishReason: part.finishReason.unified,
                  ...(part.finishReason.raw ? { rawFinishReason: part.finishReason.raw } : {}) });
                break;
              case "error":
              case "tool-approval-request":
                throw new Error("DSH turn failed");
            }
          },
        });
        await turn.done;
      },
      async exportCheckpoint() {
        try {
          const checkpoint = await session.doStop();
          stopped = true;
          return checkpoint;
        } finally {
          approval?.close();
        }
      },
      async close() {
        approval?.close();
        if (!stopped) await session.doDestroy();
      },
    },
  };
}

const approvalRequest = z.strictObject({
  toolCallId: z.string().min(1).max(512),
  toolName: z.string().min(1).max(512),
  input: z.json(),
});

async function serveToolApproval(
  approve: NonNullable<OpenDshSessionInput["approveTool"]>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const token = randomBytes(32).toString("base64url");
  const server = createServer((request, response) => {
    void (async () => {
      if (request.method !== "POST" || request.url !== "/" || request.headers.origin ||
        request.headers.host !== new URL(endpoint.url).host || request.headers.authorization !== `Bearer ${token}`) {
        response.writeHead(403).end();
        return;
      }
      let body = "";
      request.setEncoding("utf8");
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 256 * 1024) {
          response.writeHead(413).end();
          return;
        }
      }
      const call = approvalRequest.parse(JSON.parse(body));
      const closed = new AbortController();
      response.once("close", () => closed.abort());
      const allowed = await approve(call, AbortSignal.any([signal, closed.signal]));
      response.writeHead(allowed ? 204 : 403).end();
    })().catch(() => {
      if (!response.headersSent) response.writeHead(403);
      response.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  server.unref();
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("DSH approval host unavailable");
  const endpoint = { url: `http://127.0.0.1:${address.port}/`, token };
  return {
    endpoint,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

export async function openDshSession(
  input: OpenDshSessionInput, desktopApproval?: ApprovalEndpoint,
): Promise<{ session: HarnessV1Session; model: string }> {
  input.signal.throwIfAborted();
  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success || parsed.data.model !== input.model) {
    throw new Error("Invalid DSH session configuration");
  }
  if (parsed.data.collaborationMode === "plan" && parsed.data.goal) {
    throw unsupported("A DeepSeek Harness planning turn cannot execute a goal");
  }
  if (input.reasoningEffort === "ultra") {
    throw unsupported("DSH does not support the ultra reasoning level");
  }
  const runtimeHome = await realpath(parsed.data.runtimeHome);
  const nativeHistoryPath = parsed.data.nativeHistoryPath;
  if (nativeHistoryPath && await realpath(dirname(nativeHistoryPath)) !== runtimeHome) {
    throw new Error("DSH native history must be inside its private runtime home");
  }
  const settings: Settings = {
    ...parsed.data,
    workspace: await realpath(parsed.data.workspace),
    runtimeHome,
    ...(desktopApproval && { desktopApproval }),
  };
  const resume = input.resumeFrom === undefined ? undefined : resumeSchema.safeParse(input.resumeFrom);
  if (
    resume?.success === false ||
    (resume?.success && resume.data.data.sessionId !== settings.sessionId)
  ) {
    throw new Error("Invalid DSH resume state");
  }
  const checkpoint = resume?.data.data;
  const harness = createDsh({
    auth: {},
    hostToolMcpTransport,
    port: 0,
    hostDisconnectTimeoutMs: disconnectTimeoutMs,
    startupTimeoutMs: 10_000,
    reconnect: { maxElapsedMs: disconnectTimeoutMs },
    ...(settings.mcpServers === undefined ? {} : {
      mcpServers: Object.fromEntries(Object.entries(settings.mcpServers).map(
        ([name, server]) => [name, "url" in server
          ? {
              type: "http" as const, url: server.url,
              headers: Object.entries(server.headers).map(([key, value]) => ({ name: key, value })),
            }
          : {
              command: server.command, args: server.args,
              env: Object.entries(server.env).map(([key, value]) => ({ name: key, value })),
            }],
      )),
    }),
  }, profileName);
  if (checkpoint) {
    const schema = harness.lifecycleStateSchema;
    if (
      !schema ||
      !("~standard" in schema) ||
      (await schema["~standard"].validate(checkpoint.nativeState)).issues !== undefined
    ) {
      throw new Error("Invalid DSH native resume state");
    }
  }
  await assertDshRuntime(settings.bootstrapDir);
  const homeEntries = await readdir(settings.runtimeHome);
  if (checkpoint?.journal === null
    ? !nativeHistoryPath || homeEntries.length !== 1 || homeEntries[0] !== basename(nativeHistoryPath)
    : homeEntries.length !== 0) {
    throw new Error("Invalid files in the DSH private runtime home");
  }
  const runtime = await prepareHome(settings, checkpoint);
  let native: HarnessV1Session;
  try {
    native = await harness.doStart({
      sessionId: settings.sessionId,
      sessionWorkDir: runtime.sandbox.defaultWorkingDirectory,
      sandboxSession: runtime.sandbox,
      abortSignal: input.signal,
      permissionMode: settings.collaborationMode === "plan" ? "allow-reads" : "allow-all",
    });
    runtime.started();
    input.signal.throwIfAborted();
  } catch (error) {
    await runtime.kill();
    throw error;
  }

  const model = JSON.stringify([providerName, settings.model]);
  let completed = false;
  let used = false;
  const rejectContinuation = async (): Promise<never> => {
    throw unsupported("Continuing an unfinished DSH turn is not supported");
  };
  return {
    model,
    session: {
      ...native,
      isResume: checkpoint !== undefined,
      async doPromptTurn(options) {
        const signal = options.abortSignal
          ? AbortSignal.any([input.signal, options.abortSignal])
          : input.signal;
        signal.throwIfAborted();
        if (
          (options.model !== undefined && options.model !== model) ||
          options.skills.length !== 0 ||
          options.tools.length !== 0 ||
          typeof options.prompt !== "string" ||
          used
        ) {
          // Business tools arrive through the session's MCP servers and the
          // harness's builtin tools stay enabled; host-supplied tools and
          // skills are not part of this runtime's contract.
          throw unsupported("DSH session accepts one text prompt with the authorized model and no host tools or skills");
        }
        used = true;
        let finished = false;
        let failed = false;
        const control = await native.doPromptTurn({
          ...options,
          model,
          abortSignal: signal,
          emit(part) {
            if (part.type === "finish") {
              finished = part.finishReason.unified === "stop" || part.finishReason.unified === "length";
            }
            if (part.type === "error") failed = true;
            options.emit(part);
          },
        });
        return {
          ...control,
          done: Promise.resolve(control.done)
            .then(() => { completed = !signal.aborted && !failed && finished; }),
        };
      },
      async doStop() {
        if (!completed) {
          await destroy();
          throw unsupported("Only a completed DSH turn can be checkpointed");
        }
        const stopped = await Promise.resolve(native.doStop()).finally(runtime.kill);
        const nativeState = nativeStateSchema.parse(stopped.data);
        const closed = await readFile(runtime.closeReceipt, "utf8").catch((error: unknown) => {
          if (isMissing(error)) return null;
          throw error;
        });
        if (closed !== nativeState.acpSessionId) throw new Error("DSH did not confirm journal flush");
        return {
          type: "resume-session",
          harnessId: "dsh",
          specificationVersion: "harness-v1",
          data: await readCheckpoint(settings, runtime.sessionsRoot, nativeState),
        };
      },
      doDestroy: destroy,
      doDetach: rejectContinuation,
      doContinueTurn: rejectContinuation,
      doSuspendTurn: rejectContinuation,
    },
  };

  async function destroy(): Promise<void> {
    try {
      await native.doDestroy();
    } finally {
      await runtime.kill();
    }
  }
}

function unsupported(message: string): HarnessCapabilityUnsupportedError {
  return new HarnessCapabilityUnsupportedError({ harnessId: "dsh", message });
}

async function prepareHome(settings: Settings, checkpoint: Checkpoint | undefined) {
  const { runtimeHome, workspace, bootstrapDir, sessionId } = settings;
  const windows = process.platform === "win32";
  const toolEnvironment = settings.toolEnvironment ?? {
    PATH: windows ? windowsSystemDirectory() : "/usr/bin:/bin",
  };
  const bash = windows ? findWindowsGitBash() : undefined;
  // ACP builds POSIX paths. Translate only allowlisted paths at the host boundary.
  const sandboxHomeDir = windows ? gitBashPath(runtimeHome) : runtimeHome;
  const sandboxWorkspace = windows ? gitBashPath(workspace) : workspace;
  const nativePath = (path: string) => windows ? nativeWindowsPath(path) : path;
  const harnessHome = harnessStateDirectoryPath({ sandboxHomeDir });
  const profile = join(runtimeHome, "profiles", profileName);
  const sessionsRoot = join(runtimeHome, "sessions");
  const temp = join(runtimeHome, "tmp");
  const stateDirectory = posix.join(harnessSessionDataDirectoryPath({ stateDirectory: harnessHome, sessionId }), "bridge");
  const skills = posix.join(sandboxHomeDir, ".agents", "skills");
  const logicalBootstrap = posix.join(harnessHome, ".harness-bootstrap", "dsh");
  const metadataFile = posix.join(stateDirectory, "bridge-meta.json");
  const manifestFile = posix.join(skills, ".ai-sdk-harness-skills.json");
  const manifestTemp = `${manifestFile}.tmp`;
  await Promise.all([mkdir(profile, { recursive: true, mode: 0o700 }),
    mkdir(dirname(nativePath(logicalBootstrap)), { recursive: true, mode: 0o700 }),
    mkdir(temp, { mode: 0o700 })]);
  await Promise.all([
    symlink(bootstrapDir, nativePath(logicalBootstrap), windows ? "junction" : "dir"),
    writeFile(join(profile, "package.json"), JSON.stringify({
      name: "dsh-profile-linksense",
      private: true,
      dsh: { profile: { bundles: [] } },
    }), { flag: "wx", mode: 0o600 }),
    writeFile(join(profile, "cordis.patch.yml"), toolProfile(settings, sessionsRoot, checkpoint?.model), { flag: "wx", mode: 0o600 }),
  ]);
  if (checkpoint) {
    if (checkpoint.images) {
      await restoreDshImages(runtimeHome, checkpoint.images,
        !settings.desktopApproval && checkpoint.journal === null ? settings.nativeHistoryPath : undefined);
    }
    await restoreJournal(settings, checkpoint, sessionsRoot);
  }

  type Sandbox = Extract<HarnessV1StartOptions["sandboxSession"], { getPortEndpoint: unknown }>;
  type SpawnInput = Parameters<Sandbox["spawn"]>[0];
  const bridgePath = posix.join(logicalBootstrap, "bridge.mjs");
  const closeReceipt = join(nativePath(stateDirectory), dshCloseReceiptName);
  const bridgeArgs = [
    "--workdir", workspace, "--bridge-state-dir", nativePath(stateDirectory), "--bridge-type", "dsh",
    "--host-disconnect-timeout-ms", String(disconnectTimeoutMs),
  ];
  let terminate = async () => {};
  let detachStartAbort = () => {};
  const denied = async (): Promise<never> => { throw unsupported("Unexpected DSH sandbox operation"); };
  function spawnBridge(options: SpawnInput & { stdin: true }): Promise<never>;
  function spawnBridge(options: SpawnInput): ReturnType<Sandbox["spawn"]>;
  async function spawnBridge(options: SpawnInput): Promise<Awaited<ReturnType<Sandbox["spawn"]>>> {
    options.abortSignal?.throwIfAborted();
    // Only the pinned adapter's private bridge can start; no shell is available.
    const expected = `node ${shellQuote(bridgePath)} --workdir ${shellQuote(sandboxWorkspace)}` +
      ` --bridge-state-dir ${shellQuote(stateDirectory)} --bridge-type 'dsh'` +
      ` --host-disconnect-timeout-ms ${shellQuote(String(disconnectTimeoutMs))}`;
    if (options.command !== expected || options.stdin) return denied();
    const bridgeEnvironment = bridgeEnvironmentSchema.parse(options.env);
    const configuration = z.strictObject({
      agent: z.strictObject({
        command: z.literal(posix.join(logicalBootstrap, "node_modules", ".bin", "dsh")),
        args: z.tuple([z.literal("--profile"), z.literal(profileName)]),
      }),
      hostToolMcpTransport: z.literal(hostToolMcpTransport),
    }).parse(JSON.parse(bridgeEnvironment.AI_SDK_ACP_BRIDGE_CONFIGURATION));
    if (windows && !settings.desktopApproval) {
      // Windows Dev Host needs the Node entry point here; the desktop bridge supplies its own.
      const bin = join(bootstrapDir, "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js");
      bridgeEnvironment.AI_SDK_ACP_BRIDGE_CONFIGURATION = JSON.stringify({
        ...configuration, agent: { command: process.execPath, args: [bin, ...configuration.agent.args] },
      });
    }
    const child = spawn(process.execPath, [nativePath(bridgePath), ...bridgeArgs], {
      cwd: workspace,
      windowsHide: true,
      env: {
        HOME: runtimeHome,
        TMPDIR: temp,
        ...(windows ? {
          SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT,
          USERPROFILE: runtimeHome, TEMP: temp, TMP: temp,
        } : {}),
        ...(settings.desktopApproval && {
          LINKSENSE_DSH_DESKTOP: "1",
          ...(process.versions.electron && { ELECTRON_RUN_AS_NODE: "1" }),
        }),
        // DSH's builtin tools inherit this environment; the owner's toolchain
        // makes the same programs available that Codex can run. No LinkSense
        // secret is passed: the gateway token is scoped to this one session.
        PATH: [dirname(process.execPath), ...(bash ? [dirname(bash)] : []), toolEnvironment.PATH].join(delimiter),
        ...(toolEnvironment.BASH_ENV ? { BASH_ENV: toolEnvironment.BASH_ENV } : {}),
        DSH_HOME: runtimeHome,
        DSH_TELEMETRY_DISABLED: "1",
        // Load native addons from the immutable installation, not the Worker's noexec /tmp.
        NARB_DISABLE_NATIVE_CACHE: "1",
        LINKSENSE_DSH_GATEWAY_TOKEN: settings.gatewayToken,
        ...(checkpoint ? { [dshCompletedSessionEnvironment]: checkpoint.nativeState.acpSessionId } : {}),
        ...bridgeEnvironment,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const closed = new Promise<{ exitCode: number }>((resolve) => {
      child.once("close", (code) => resolve({ exitCode: code ?? 1 }));
    });
    // Native diagnostics may contain model request content; do not relay stderr.
    child.stderr.resume();
    let stopped: Promise<void> | undefined;
    terminate = () => stopped ??= (async () => {
      detachStartAbort();
      let deadline: ReturnType<typeof setTimeout> | undefined;
      if (windows) killWindowsProcessTree(child);
      else child.kill("SIGTERM");
      const escalation = windows ? undefined : setTimeout(() => child.kill("SIGKILL"), 500);
      try {
        await Promise.race([
          closed,
          new Promise<never>((_, reject) => {
            deadline = setTimeout(() => reject(new Error("DSH bridge did not exit after SIGKILL")), 1_000);
          }),
        ]);
      } finally {
        clearTimeout(escalation);
        clearTimeout(deadline);
      }
    })();
    const onAbort = () => { void terminate().catch(() => {}); }; // Startup also awaits this cleanup.
    options.abortSignal?.addEventListener("abort", onAbort, { once: true });
    detachStartAbort = () => options.abortSignal?.removeEventListener("abort", onAbort);
    await once(child, "spawn");
    if (options.abortSignal?.aborted) await terminate();
    const output = child.stdout.iterator({ destroyOnReturn: false });
    return {
      stdout: new ReadableStream<Uint8Array>({
        async pull(controller) {
          const next = await output.next();
          if (next.done) controller.close();
          else if (Buffer.isBuffer(next.value)) controller.enqueue(next.value);
          else controller.error(new Error("Invalid DSH bridge output"));
        },
        async cancel() {
          await output.return?.();
          child.stdout.resume();
        },
      }),
      stderr: new ReadableStream({ start: (controller) => controller.close() }),
      wait: () => closed,
      kill: terminate,
    };
  }
  const sandbox: Sandbox = {
    id: sessionId,
    description: "DSH runtime", // Isolation comes from the Worker container.
    defaultWorkingDirectory: sandboxWorkspace,
    ports: [],
    getPortEndpoint: async ({ port }) => {
      if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("Invalid DSH bridge port");
      return { url: `ws://127.0.0.1:${port}` };
    },
    stop: () => terminate(),
    destroy: () => terminate(),
    restricted: () => sandbox,
    spawn: spawnBridge,
    run: async ({ command, abortSignal }) => {
      abortSignal?.throwIfAborted();
      if (command === 'printf "%s" "$HOME"') return { exitCode: 0, stdout: sandboxHomeDir, stderr: "" };
      if (command === `mkdir -p ${shellQuote(sandboxWorkspace)} ${shellQuote(stateDirectory)}`) {
        await mkdir(nativePath(stateDirectory), { recursive: true, mode: 0o700 });
      } else if (command === `mkdir -p ${shellQuote(skills)}`) {
        await mkdir(nativePath(skills), { recursive: true, mode: 0o700 });
      } else if (command === `mv -f ${shellQuote(manifestTemp)} ${shellQuote(manifestFile)}`) {
        await rename(nativePath(manifestTemp), nativePath(manifestFile));
      } else {
        return denied();
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    },
    readTextFile: async ({ path, abortSignal }) => {
      abortSignal?.throwIfAborted();
      if (path !== metadataFile && path !== manifestFile) return denied();
      try {
        return await readFile(nativePath(path), "utf8");
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    writeTextFile: async ({ path, content, abortSignal }) => {
      abortSignal?.throwIfAborted();
      if (path !== metadataFile && path !== manifestTemp) return denied();
      await writeFile(nativePath(path), content, { mode: 0o600, flag: "wx" });
    },
    readFile: denied,
    readBinaryFile: denied,
    writeFile: denied,
    writeBinaryFile: denied,
    listDirectory: denied,
    stat: denied,
    deleteFile: denied,
  };
  return { sandbox, sessionsRoot, closeReceipt, kill: () => terminate(), started: () => detachStartAbort() };
}

export function toolProfile(settings: Settings, sessionsRoot: string, previousModel: string | undefined): string {
  const { model, gatewayBaseUrl, contextWindow, maxOutputTokens, reasoningEffort } = settings;
  const { workspace } = settings;
  const plan = settings.collaborationMode === "plan";
  const desktop = settings.desktopApproval !== undefined;
  const reasoningEfforts = desktop && reasoningEffort === undefined
    ? false : Object.fromEntries(effortSchema.options.map((effort) => [effort === "none" ? "off" : effort, effort === "none" ? null : effort]));
  // DSH needs a finite output reserve for desktop compaction's input threshold.
  const limits = harnessModelLimits({
    contextWindow,
    maxOutputTokens: maxOutputTokens ?? (desktop ? 16_384 : undefined),
  });
  const models = [...new Set([model, ...(previousModel ? [previousModel] : [])])].map((id) => ({
    id,
    name: id,
    ...limits,
    input: desktop || settings.supportsImageInput === false ? ["text"] : ["text", "image"],
    reasoningEfforts,
  }));
  // Keep DSH compaction valid for every configured window: the plugin rejects
  // a retained budget at or above its threshold (W * ratio or W - output - headroom).
  const compactionHeadroomTokens = 1_024;
  const compactionThreshold = Math.floor(Math.min(
    limits.contextWindow * modelAutoCompactContextRatio,
    limits.contextWindow - limits.maxTokens - compactionHeadroomTokens,
  ));
  const compactionRows = desktop && compactionThreshold > 1
    ? [
      { id: "compaction-tool-result-pruner", name: "@deepseek-ai/dsh-compaction-tool-result-pruner" },
      {
        id: "compaction-basic", name: "@deepseek-ai/dsh-compaction-basic",
        config: {
          thresholdRatio: modelAutoCompactContextRatio,
          headroomTokens: compactionHeadroomTokens,
          maxTokens: Math.min(limits.maxTokens, 16_384, Math.max(1_024, Math.floor(compactionThreshold / 2))),
          retainTokens: Math.min(20_000, Math.max(1, Math.floor(compactionThreshold / 2))),
        },
      },
    ]
    : [];
  // Mount the session kernel plus the unsandboxed local toolchain, and leave out
  // the default base bundle's provider discovery, permission, and sandbox
  // services. Isolation comes from the Worker container, as it does for Codex.
  return JSON.stringify([{ insert: [
    { id: "session", name: "@deepseek-ai/dsh-session-store" },
    ...(desktop ? [] : [{ id: "attachment-local", name: "@deepseek-ai/dsh-attachment-local" }]),
    ...[
      "llm",
      "session-data-persisted",
      "session-projection",
      // ACP only reports context usage when the native meter is mounted.
      ...(desktop ? ["token-meter"] : []),
      "agent",
      "system-prompt",
      "tools",
      "tool-registry-native",
      "agent-loop",
      "subprocess-local",
      "fs-local",
      "shell-env",
      "bash-local",
    ].map((id) => ({ id, name: `@deepseek-ai/dsh-${id}` })),
    ...compactionRows,
    {
      id: "working-directory",
      name: "@deepseek-ai/dsh-working-directory",
      config: { defaultDirectory: workspace },
    },
    { id: "working-directory-context", name: "@deepseek-ai/dsh-working-directory-context" },
    ...(plan
      ? [{ id: "tool-fs", name: "@deepseek-ai/dsh-tool-fs",
        config: { read: true, readImage: false, edit: false, write: false, applyPatch: false } }]
      : [
        { id: "tool-bash", name: "@deepseek-ai/dsh-tool-bash" },
        { id: "tool-fs", name: "@deepseek-ai/dsh-tool-fs", config: { readImage: false } },
        {
          id: "tool-fs-search", name: "@deepseek-ai/dsh-tool-fs-search",
          config: { sampleOverCapGlobResults: false },
        },
        { id: "timeout-policy", name: "@deepseek-ai/dsh-tool-call-timeout-policy" },
      ]),
    {
      id: "plan-mode", name: "@deepseek-ai/dsh-plan-mode",
      config: { section: "Read-only. Return the requested <proposed_plan> for LinkSense review. Do not execute changes." },
    },
    { id: "goal", name: "@deepseek-ai/dsh-goal" },
    {
      id: "linksense-modes",
      name: new URL("./dsh-bridge/linksense-modes.mjs", import.meta.url).href,
      // Keep arbitrary goal text and paths out of profile expression evaluation.
      config: { settings: Buffer.from(JSON.stringify({
        plan, workspace, attachments: settings.readableAttachmentPaths ?? [], objective: settings.goal?.objective,
        desktopApproval: settings.desktopApproval,
      })).toString("base64url") },
    },
    {
      id: "session-persistence-jsonl",
      name: "@deepseek-ai/dsh-session-persistence-jsonl",
      config: { root: sessionsRoot, compression: "none" },
    },
    {
      id: "llm-pi-ai",
      name: "@deepseek-ai/dsh-llm-pi-ai",
      config: { providers: { [providerName]: {
        api: "openai-responses",
        apiKeyEnv: "LINKSENSE_DSH_GATEWAY_TOKEN",
        baseURL: gatewayBaseUrl,
        models,
        reasoning: reasoningEffort === "none" ? "off" : reasoningEffort,
        transport: "sse",
        retryPolicy: { mode: "normal", maxRetries: 0 },
      } } },
    },
    { id: "acp-app-startup", name: "@deepseek-ai/dsh-acp-app" },
    {
      id: "acp",
      name: "@deepseek-ai/dsh-acp",
      inject: ["acpAppStartup", "linksenseModes", ...(desktop ? ["tokenMeter"] : [])],
      config: { provider: providerName, model, streamAssistantText: true },
    },
  ] }]);
}

async function readCheckpoint(
  settings: Settings,
  root: string,
  nativeState: Checkpoint["nativeState"],
): Promise<Checkpoint> {
  const entries = await readdir(root, { withFileTypes: true });
  const projectDirectory = entries.length === 1 && entries[0]?.isDirectory() ? entries[0].name : undefined;
  if (!projectDirectory) throw new Error("Missing DSH session journal");
  const journalPath = join(root, projectDirectory, nativeState.acpSessionId, sessionFile);
  const journalFile = await openJournal(journalPath);
  let journal: string | null = null;
  try {
    const { header } = await readFileJournalHeader(journalFile);
    verifyJournalIdentity(header, { projectDirectory, nativeState });
    if (header.cwd !== settings.workspace) throw new Error("DSH checkpoint belongs to another workspace");
    if (!settings.nativeHistoryPath) {
      const { size } = await journalFile.stat();
      if (size > maxJournalBytes) throw new Error("DSH session journal exceeds the inline checkpoint limit");
      journal = await journalFile.readFile("utf8");
    }
  } finally {
    await journalFile.close();
  }
  if (settings.nativeHistoryPath) await rename(journalPath, settings.nativeHistoryPath);
  // Desktop stores its native journal as UTF-8 and can keep image bytes in the receipt.
  const images = await saveDshImages(settings.runtimeHome, settings.desktopApproval ? undefined : settings.nativeHistoryPath);
  return checkpointSchema.parse({
    ...(images ? { images } : {}),
    sessionId: settings.sessionId,
    model: settings.model,
    projectDirectory,
    journal,
    nativeState,
  });
}

async function openJournal(path: string): Promise<FileHandle> {
  // Windows lacks O_NOFOLLOW. Reject links and verify that the opened file is the one inspected.
  const entry = process.platform === "win32" ? await lstat(path) : undefined;
  if (entry && (!entry.isFile() || entry.nlink !== 1 || !(await lstat(dirname(path))).isDirectory())) {
    throw new Error("DSH session journal is invalid");
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || (entry && (info.dev !== entry.dev || info.ino !== entry.ino || info.nlink !== 1))) {
      throw new Error("DSH session journal is invalid");
    }
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function readFileJournalHeader(file: FileHandle) {
  const prefix = Buffer.alloc(maxJournalHeaderBytes + 1);
  const { bytesRead } = await file.read(prefix, 0, prefix.length, 0);
  const newline = prefix.subarray(0, bytesRead).indexOf(10);
  const { size } = await file.stat();
  const last = Buffer.alloc(1);
  if (newline < 0 || size <= newline || (await file.read(last, 0, 1, size - 1)).bytesRead !== 1 || last[0] !== 10) {
    throw new Error("Invalid DSH checkpoint journal");
  }
  return { header: nativeHeaderSchema.parse(JSON.parse(prefix.toString("utf8", 0, newline))), offset: newline + 1 };
}

function verifyJournalIdentity(header: z.infer<typeof nativeHeaderSchema>, checkpoint: Pick<Checkpoint, "projectDirectory" | "nativeState">): void {
  if (header.id !== checkpoint.nativeState.acpSessionId || checkpoint.projectDirectory !== dshProjectDirectory(header.cwd)) {
    throw new Error("DSH checkpoint journal identity is invalid");
  }
}

async function restoreJournal(settings: Settings, checkpoint: Checkpoint, root: string): Promise<void> {
  const { workspace } = settings;
  const sessionDir = join(root, dshProjectDirectory(workspace), checkpoint.nativeState.acpSessionId);
  const target = join(sessionDir, sessionFile);
  await mkdir(sessionDir, { recursive: true, mode: 0o700 });
  if (checkpoint.journal !== null) {
    const newline = checkpoint.journal.indexOf("\n");
    if (newline < 0 || newline > maxJournalHeaderBytes || !checkpoint.journal.endsWith("\n")) {
      throw new Error("Invalid DSH checkpoint journal");
    }
    const header = nativeHeaderSchema.parse(JSON.parse(checkpoint.journal.slice(0, newline)));
    verifyJournalIdentity(header, checkpoint);
    await writeFile(target, JSON.stringify({ ...header, cwd: workspace }) + checkpoint.journal.slice(newline), { flag: "wx", mode: 0o600 });
    return;
  }

  const source = settings.nativeHistoryPath;
  if (!source) throw new Error("DSH native history is missing");
  const file = await openJournal(source);
  try {
    const { header, offset } = await readFileJournalHeader(file);
    verifyJournalIdentity(header, checkpoint);
    if (header.cwd === workspace) {
      await rename(source, target);
      return;
    }
    // ACP verifies cwd against the journal. Rebase the private copy while
    // preserving the native events and their sequence numbers.
    const restored = await open(target, "wx", 0o600);
    try {
      await restored.writeFile(`${JSON.stringify({ ...header, cwd: workspace })}\n`);
      if ((await file.stat()).size > offset) {
        for await (const chunk of file.createReadStream({ start: offset, autoClose: false })) {
          await restored.writeFile(chunk);
        }
      }
    } finally {
      await restored.close();
    }
  } finally {
    await file.close();
  }
}

function dshProjectDirectory(workspace: string): string {
  // Pinned DSH JSONL projectKey encodes UTF-16 code units and limits path components.
  const slug = workspace.replace(/[/\\:]+/gu, "-")
    .replace(/[^A-Za-z0-9._-]/g, (character) => `~${character.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`)
    .replace(/^-+/u, "");
  return `--${(slug || "root").slice(0, 251)}--`;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
