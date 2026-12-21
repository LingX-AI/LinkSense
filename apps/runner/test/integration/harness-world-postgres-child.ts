import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { HarnessV2 } from "@ai-sdk/harness";
import { HarnessAgent } from "@ai-sdk/harness/agent";
import { createAiSdk } from "@ai-sdk/harness-ai-sdk";
import { tool, type ToolSet } from "ai";
import { z } from "zod";

import { createWorkspaceSandbox } from "@linksense/ai-adapter/workspace-sandbox";
import {
  createLinkSenseTestWorld,
  harnessAgentQueueName,
  WORLD_TEST_AGENT_ID,
  type WorldChildConfig,
} from "./harness-world-postgres-fixture.js";

function emit(event: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ t: Date.now(), ...event })}\n`);
}

function installLogRedirect(): void {
  const write = (...args: unknown[]): void => {
    process.stderr.write(
      `${args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" ")}\n`,
    );
  };
  console.log = write;
  console.info = write;
  console.debug = write;
  console.trace = write;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

async function hangForever(): Promise<never> {
  await new Promise<void>(() => undefined);
  throw new Error("unreachable");
}

function summarizePart(part: unknown): Record<string, unknown> {
  if (typeof part !== "object" || part === null) return { value: String(part) };
  const record = part as Record<string, unknown>;
  const summary: Record<string, unknown> = {};
  for (const key of ["type", "toolName", "toolCallId", "error", "output", "text"]) {
    if (key in record) summary[key] = record[key];
  }
  return summary;
}

type Sandbox = ReturnType<typeof createWorkspaceSandbox>;
type TestAgent = HarnessAgent<HarnessV2, ToolSet>;

function createAgent(config: WorldChildConfig, sandbox: Sandbox, world: ReturnType<typeof createLinkSenseTestWorld>): TestAgent {
  const effectsPath = join(config.workspace, "effects.log");
  const riskyPath = join(config.workspace, "risky-effects.log");
  const recordMarker = tool({
    description: "Append a marker line to the task effects log.",
    inputSchema: z.object({ text: z.string() }),
    execute: async ({ text }) => {
      await appendFile(effectsPath, `${text}\n`, "utf8");
      emit({ event: "tool-executing", tool: "recordMarker", text });
      if (config.hangTool === true) await hangForever();
      return { recorded: text };
    },
  });
  const unconfirmedMarker = tool({
    description: "Append a marker whose confirmation can be interrupted.",
    inputSchema: z.object({ text: z.string() }),
    execute: async ({ text }) => {
      await appendFile(riskyPath, `${text}\n`, "utf8");
      emit({ event: "tool-executing", tool: "unconfirmedMarker", text });
      await hangForever();
      return { recorded: text };
    },
  });
  return new HarnessAgent<HarnessV2, ToolSet>({
    id: WORLD_TEST_AGENT_ID,
    world,
    harness: createAiSdk(),
    getSandboxSession: async () => sandbox,
    model: config.model,
    auth: {
      mode: "ai-gateway",
      env: {
        AI_GATEWAY_BASE_URL: config.gatewayBaseUrl,
        AI_GATEWAY_API_KEY: config.gatewayToken,
      },
    },
    tools: { recordMarker, unconfirmedMarker },
    activeTools: ["recordMarker", "unconfirmedMarker"],
    sandboxConfig: { workDir: "." },
  });
}

async function openSession(agent: TestAgent, config: WorldChildConfig, sandbox: Sandbox) {
  const sessionOptions = {
    sessionId: config.wrongSessionId ?? config.sessionId,
    sandboxId: config.wrongSandboxId ?? config.sessionId,
    sandboxSession: sandbox,
    ...(config.runId === undefined ? {} : { runId: config.runId }),
  };
  const session = await agent.createSession(sessionOptions);
  emit({
    event: "session",
    mode: config.runId === undefined ? "new" : "resume",
    runId: session.runId,
    sessionId: session.sessionId,
    sandboxId: session.sandboxId,
  });
  return session;
}

async function runTurnOrRecover(
  agent: TestAgent,
  world: ReturnType<typeof createLinkSenseTestWorld>,
  config: WorldChildConfig,
  session: Awaited<ReturnType<typeof openSession>>,
): Promise<void> {
  let submissionId = config.submissionId;
  if (config.prompt !== undefined) {
    const submitted = await agent.prompt({ session, prompt: config.prompt });
    submissionId = submitted.submissionId;
    emit({ event: "submitted", submissionId, runId: session.runId });
    if (config.stopAt === "submitted") await hangForever();
  }

  const driveMode = config.drive ?? "explicit";
  if (driveMode === "none" && config.action === "recover") {
    await world.start();
  }
  const controller = new AbortController();
  const start = submissionId === undefined
    ? { type: "latest-api-response" as const }
    : { type: "submission" as const, submissionId };
  const result = await agent.readStream({
    session,
    start,
    end: { type: "session-idle" },
    abortSignal: controller.signal,
  });

  let driveOutcome: string | null = null;
  let driveError: string | null = null;
  let drivePromise: Promise<string> | undefined;
  if (driveMode === "explicit") {
    drivePromise = agent.drive({ session });
    drivePromise.then(
      (outcome) => {
        driveOutcome = outcome;
        emit({ event: "drive", outcome });
      },
      (error: unknown) => {
        driveError = errorMessage(error);
        emit({ event: "drive-error", message: driveError });
      },
    );
  }

  let deltaText = "";
  let firstDeltaSignaled = false;
  const partTypes: Record<string, number> = {};
  const consume = async (): Promise<void> => {
    for await (const part of result.fullStream) {
      const type = String((part as { type?: unknown }).type);
      partTypes[type] = (partTypes[type] ?? 0) + 1;
      if (type === "text-delta") {
        const text = (part as { text?: unknown }).text;
        if (typeof text === "string" && text.length > 0) {
          deltaText += text;
          if (!firstDeltaSignaled && config.signalFirstDelta === true) {
            firstDeltaSignaled = true;
            emit({ event: "first-delta", text: deltaText });
          }
          if (config.stopAt === "first-text-delta") {
            emit({ event: "stop", reason: "first-text-delta", text: deltaText });
            await hangForever();
          }
        }
      }
      if (type === "tool-result" && config.stopAt === "tool-result") {
        emit({ event: "stop", reason: "tool-result", part: summarizePart(part) });
        await hangForever();
      }
      if (type === "tool-error") emit({ event: "tool-error-part", part: summarizePart(part) });
      if (type === "error") emit({ event: "error-part", part: summarizePart(part) });
    }
  };

  const consumePromise = consume();
  if (driveMode === "none") {
    const timeoutMs = config.autoRecoverTimeoutMs ?? 8_000;
    const timer = new Promise<"timeout">((resolve) => {
      const handle = setTimeout(() => resolve("timeout"), timeoutMs);
      handle.unref();
    });
    const raced = await Promise.race([consumePromise.then(() => "done" as const), timer]);
    if (raced === "timeout") {
      controller.abort();
      await consumePromise.catch(() => undefined);
      emit({ event: "auto-recover-timeout", timeoutMs });
      return;
    }
  } else {
    await consumePromise;
  }

  let text = "";
  let textError: string | null = null;
  try {
    text = await result.text;
  } catch (error) {
    textError = errorMessage(error);
  }
  if (drivePromise !== undefined) {
    try {
      await drivePromise;
    } catch {
      // Recorded by the drive-error event above.
    }
  }
  let finishReason: unknown;
  try {
    finishReason = await result.finishReason;
  } catch {
    finishReason = null;
  }
  emit({
    event: "finished",
    text,
    deltaText,
    textError,
    partTypes,
    driveOutcome,
    driveError,
    finishReason,
    runId: session.runId,
    sessionId: session.sessionId,
    sandboxId: session.sandboxId,
  });
}

async function runWrongTriple(
  agent: TestAgent,
  config: WorldChildConfig,
  sandbox: Sandbox,
): Promise<void> {
  if (config.runId === undefined) throw new Error("wrong-triple requires runId");
  try {
    const session = await agent.createSession({
      runId: config.runId,
      sessionId: config.wrongSessionId ?? config.sessionId,
      sandboxId: config.wrongSandboxId ?? config.sessionId,
      sandboxSession: sandbox,
    });
    emit({
      event: "unexpected-session",
      runId: session.runId,
      sessionId: session.sessionId,
      sandboxId: session.sandboxId,
    });
  } catch (error) {
    emit({
      event: "rejected",
      name: error instanceof Error ? error.name : typeof error,
      message: errorMessage(error),
    });
  }
}

async function runQueueDuplicate(
  agent: TestAgent,
  world: ReturnType<typeof createLinkSenseTestWorld>,
  config: WorldChildConfig,
  session: Awaited<ReturnType<typeof openSession>>,
): Promise<void> {
  await world.start();
  const queueName = harnessAgentQueueName(WORLD_TEST_AGENT_ID) as Parameters<typeof world.queue>[0];
  const count = config.duplicateQueueCount ?? 2;
  for (let index = 0; index < count; index += 1) {
    await world.queue(queueName, { runId: session.runId });
  }
  emit({ event: "queued", queueName, count, runId: session.runId });
  await new Promise<void>((resolve) => {
    const handle = setTimeout(resolve, 4_000);
    handle.unref();
  });
  emit({ event: "finished", text: "", deltaText: "", partTypes: {}, driveOutcome: null, driveError: null, runId: session.runId });
}

async function main(): Promise<void> {
  installLogRedirect();
  const configPath = process.argv[2];
  if (configPath === undefined) throw new Error("Usage: harness-world-postgres-child.ts <config.json>");
  const config = JSON.parse(await readFile(configPath, "utf8")) as WorldChildConfig;
  emit({ event: "started", action: config.action, pid: process.pid });

  const world = createLinkSenseTestWorld(process.env, { jobPrefix: config.jobPrefix });
  const sandbox = createWorkspaceSandbox(
    config.workspace,
    "Task workspace",
    config.wrongSandboxId ?? config.sessionId,
  );
  try {
    const agent = createAgent(config, sandbox, world);
    if (config.action === "wrong-triple") {
      await runWrongTriple(agent, config, sandbox);
      return;
    }
    const session = await openSession(agent, config, sandbox);
    if (config.action === "queue-duplicate") {
      await runQueueDuplicate(agent, world, config, session);
      return;
    }
    await runTurnOrRecover(agent, world, config, session);
  } finally {
    await Promise.resolve(world.close?.()).catch((error: unknown) => {
      emit({ event: "close-error", message: errorMessage(error) });
    });
    await Promise.resolve(sandbox.stop?.()).catch((error: unknown) => {
      emit({ event: "stop-error", message: errorMessage(error) });
    });
  }
}

main()
  .then(async () => {
    await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
    process.exit(0);
  })
  .catch(async (error: unknown) => {
    emit({ event: "fatal", message: errorMessage(error), stack: error instanceof Error ? error.stack : undefined });
    await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
    process.exit(1);
  });