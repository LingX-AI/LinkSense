import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import * as capabilityCatalog from "../src/workspace/harness-capability-catalog.js";
import * as mcpClient from "../src/mcp/capability-client.js";
import { CapabilityRuntimeManager } from "../src/workspace/capability-runtime.js";
import { capabilityRequest } from "../src/mcp/core-services/capability-service.js";
import { chmod, link, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { toolActivityKind } from "@linksense/ai-adapter/harness-events";
import {
  conversationFormRequestedSchema,
  type AiHarnessKind,
  type RunnerHarnessTurnEvent,
  type RuntimeMcpServer,
} from "@linksense/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import pino from "pino";
import { afterEach, expect, it, vi } from "vitest";

import { ModelGateway } from "../src/model-gateway/model-gateway.js";
import { HarnessRuntime } from "../src/harness/runtime.js";
import * as codexVersion from "../src/codex/runtime-version.js";
import {
  harnessChildInputSchema,
  harnessChildOutputSchema,
  maxHarnessDeltaCharacters,
  maxHarnessTextCharacters,
  type HarnessChildInput,
  type HarnessChildOutput,
} from "../src/harness/protocol.js";
import { readHarnessCheckpoint } from "../src/harness/checkpoint.js";
import { readPrivateRegularFile } from "../src/workspace/filesystem.js";
import { coreToolEndpoints, coreToolEnvironment, coreToolTokenMatches, type CoreToolTokens } from "../src/core-tool-authorization.js";
import { createCoreServiceServer } from "../src/mcp/core-service-server-factory.js";
import {
  ConversationRuntimeActiveError,
  StartOperationIdempotencyConflictError,
  StartOperationRuntimeGenerationMismatchError,
  SteerOperationIdempotencyConflictError,
} from "../src/process-pool.js";
import { StartOperationStore } from "../src/start-operation.js";
import { RunnerEventOutboxStore } from "../src/workspace/event-outbox.js";
import { WorkspaceManager } from "../src/workspace/workspace-manager.js";
import { createModelGatewayMock } from "./model-gateway-mock.js";
import { deferred } from "./deferred.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  vi.useRealTimers();
});

it("reads Windows host checkpoints and receipts only through regular, unlinked files", async () => {
  const root = await mkdtemp(join(tmpdir(), "linksense-checkpoint-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "checkpoint");
  const checkpoint = { projectionTurnId: randomUUID(), resumeFrom: {
    type: "resume-session", harnessId: "codex", specificationVersion: "harness-v2", data: {},
  } };
  const text = JSON.stringify(checkpoint);
  await writeFile(file, text);
  await chmod(file, 0o666);
  vi.stubGlobal("process", Object.create(process, {
    platform: { value: "win32" },
    env: { value: { ...process.env, NODE_ENV: "development", LINKSENSE_WORKER_PROVIDER: "local-process" } },
  }));
  try {
    await expect(readHarnessCheckpoint(file)).resolves.toMatchObject({ checkpoint });
    await expect(readPrivateRegularFile(file, 512)).resolves.toBe(text);
    await expect(readPrivateRegularFile(file, 10)).rejects.toThrow();
    await link(file, join(root, "alias"));
    await expect(readHarnessCheckpoint(file)).rejects.toThrow();
    await expect(readPrivateRegularFile(file, 512)).rejects.toThrow();
    await symlink(root, join(root, "directory-link"), "junction");
    await expect(readPrivateRegularFile(join(root, "directory-link", "checkpoint"), 512)).rejects.toThrow();
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  { problem: "failed destruction", frames: '{"type":"failed"}\n' },
  { problem: "invalid JSON", frames: '{\n' },
  { problem: "malformed ready", frames: '{"type":"ready","unexpected":true}\n' },
  { problem: "duplicate ready", frames: '{"type":"ready"}\n{"type":"ready"}\n' },
  { problem: "truncated output", frames: '{"type":"ready"}', exitCode: 0 },
  { problem: "missing ready", frames: '', exitCode: 0 },
  { problem: "nonzero exit after ready", frames: '{"type":"ready"}\n', exitCode: 1 },
  { problem: "signal exit after ready", frames: '{"type":"ready"}\n', exitCode: null },
])("fails the Agent probe and removes its home on $problem", async ({ frames, exitCode }) => {
  const { probe, launched, runtime, launches } = await launchProbe("dsh");
  const child = await launched;
  child.output.write(frames);
  if (exitCode !== undefined) child.close(exitCode);

  await expect(probe).rejects.toThrow("dsh harness startup probe failed");
  await expect(runtime.probeStartup()).rejects.toThrow("dsh harness startup probe failed");
  expect(runtime.probeStartup()).toBe(probe);
  expect(launches()).toBe(1);
  expect(child.messages).toEqual([expect.objectContaining({
    type: "open", startupProbe: true, harness: "dsh",
    runtimeHome: child.home, bootstrapDir: "/opt/linksense/dsh", workspace: child.home,
  })]);
  await expect(stat(child.home)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(child.closed).resolves.toBe(exitCode === undefined ? null : exitCode);
});

it.each(["opening", "closing"] as const)("cancels a probe stalled while %s without sending a prompt", async (phase) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { probe, launched, runtime } = await launchProbe("pi");
  const child = await launched;
  await mkdir(join(child.home, "private"), { mode: 0o700 });
  if (phase === "closing") {
    child.emit({ type: "ready" });
    child.output.end();
  }

  await vi.advanceTimersByTimeAsync(30_000);

  await expect(probe).rejects.toThrow("pi harness startup probe timed out");
  await expect(runtime.probeStartup()).rejects.toThrow("pi harness startup probe timed out");
  expect(child.messages).toEqual([expect.objectContaining({
    type: "open", startupProbe: true, harness: "pi", runtimeHome: child.home, workspace: child.home,
  })]);
  await expect(stat(child.home)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(child.closed).resolves.toBeNull();
});

it("accepts one ready acknowledgement and reuses the probe without sending a prompt", async () => {
  const { probe, launched, runtime, launches } = await launchProbe("pi");
  const child = await launched;
  child.emit({ type: "ready" });
  child.close(0);

  await expect(probe).resolves.toBeUndefined();
  await expect(runtime.probeStartup()).resolves.toBeUndefined();
  expect(runtime.probeStartup()).toBe(probe);
  expect(launches()).toBe(1);
  expect(child.messages).toEqual([expect.objectContaining({
    type: "open", startupProbe: true, harness: "pi", runtimeHome: child.home, workspace: child.home,
  })]);
  await expect(stat(child.home)).rejects.toMatchObject({ code: "ENOENT" });
});

it("fails a timed-out probe without deleting a home whose child never closes", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { probe, launched, runtime } = await launchProbe("pi", { closeOnAbort: false });
  const child = await launched;
  cleanup.push(() => rm(child.home, { recursive: true, force: true }));

  await vi.advanceTimersByTimeAsync(30_000 + 10_000);

  await expect(probe).rejects.toThrow("pi harness startup probe timed out");
  await expect(runtime.probeStartup()).rejects.toThrow("pi harness startup probe timed out");
  await expect(stat(child.home)).resolves.toBeDefined();
});

it("keeps the probe home until a timed-out child is confirmed closed", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { probe, launched } = await launchProbe("pi", { closeOnAbort: false });
  const child = await launched;
  child.emit({ type: "ready" });
  child.output.end();

  await vi.advanceTimersByTimeAsync(30_000);
  await expect(stat(child.home)).resolves.toBeDefined();

  child.close(0);
  await expect(probe).rejects.toThrow("pi harness startup probe timed out");
  await expect(stat(child.home)).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["pi", "claude"] as const)("opens and destroys a real %s session without prompting the model", { timeout: 60_000 }, async harness => {
  // The loopback placeholder has no provider; any prompt or inference attempt would fail.
  const runtime = await createProbeRuntime(harness);
  await expect(runtime.probeStartup()).resolves.toBeUndefined();
});

it("queues exactly one failure behind a crashed turn's pending deltas without rerunning its prompt", async () => {
  const { input, operations, outbox, runtime, children } = await fixture();
  const starting = await operations.createStarting(
    input.conversationId, input.projectionTurnId, input.ownerId,
    undefined, input.expectedRuntimeGeneration, "pi",
  );
  if (!starting) throw new Error("start record fixture was not created");
  const receipt = { harness: "pi", codexThreadId: null, codexTurnId: null } as const;
  await operations.update(starting, { status: "succeeded", result: receipt });
  await outbox.append(input.conversationId, {
    harness: "pi",
    runtimeGeneration: input.expectedRuntimeGeneration,
    turnId: input.projectionTurnId,
    eventType: "conversation.message.delta",
    visibility: "user_visible",
    payload: { schema_version: 1, item_id: input.projectionTurnId, delta: "Partial text" },
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(runtime.status(input.conversationId, { ...input, harness: "pi" })).resolves.toEqual({ status: "failed" });
  }
  const entries = await outbox.list(input.conversationId);
  expect(entries.map(({ event }) => event)).toMatchObject([
    { eventType: "conversation.message.delta", payload: { delta: "Partial text" } },
    { eventType: "conversation.status.changed", payload: { turn_status: "failed", error_code: "AI_HARNESS_TURN_FAILED" } },
  ]);
  await outbox.removeBatch(entries);
  await expect(runtime.status(input.conversationId, { ...input, harness: "pi" })).resolves.toEqual({ status: "failed" });
  await expect(runtime.getStartOperation(input.conversationId, input.projectionTurnId)).resolves.toMatchObject({ status: "succeeded", result: receipt });
  await expect(runtime.beginStartOperation(input)).resolves.toMatchObject({ status: "succeeded", result: receipt });
  expect(children).toHaveLength(0);
});

it("reserves only one launch, saves acceptance before prompting, and rejects a different request for the same turn", async () => {
  const { input, operations, runtime, workspaceManager, children } = await fixture();
  const secondConversationId = randomUUID();
  workspaceManager.bindOwner(secondConversationId, input.ownerId);
  const second = await workspaceManager.ensureConversation(secondConversationId);
  const repeated = await Promise.all(Array.from({ length: 4 }, () => runtime.beginStartOperation(input)));
  expect(repeated.every(({ status }) => status === "starting")).toBe(true);
  await expect(runtime.beginStartOperation({
    ...input, conversationId: secondConversationId, expectedRuntimeGeneration: second.runtimeGeneration,
  })).rejects.toBeInstanceOf(ConversationRuntimeActiveError);
  await expect(runtime.beginStartOperation({ ...input, text: "Different text" })).rejects.toBeInstanceOf(
    StartOperationIdempotencyConflictError,
  );
  await expect(runtime.beginStartOperation({
    ...input, expectedRuntimeGeneration: randomUUID(),
  })).rejects.toBeInstanceOf(StartOperationRuntimeGenerationMismatchError);
  const child = await childAt(children, 0);
  expect(child.messages.map(({ type }) => type)).toEqual(["open"]);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages.map(({ type }) => type)).toEqual(["open", "prompt"]));
  await expect(operations.read(input.conversationId, input.projectionTurnId)).resolves.toMatchObject({
    status: "succeeded", result: { harness: "pi", codexThreadId: null, codexTurnId: null },
  });
  expect(children).toHaveLength(1);
});

it("rejects an unprobed incompatible Codex on a real start and never retries the same turn", async ({ onTestFinished }) => {
  const { input, workspaceManager, modelGateway, sink } = await fixture();
  const verify = vi.spyOn(codexVersion, "assertCodexRuntimeVersion").mockRejectedValue(new Error("Version mismatch"));
  onTestFinished(() => { verify.mockRestore(); });
  const runtime = new HarnessRuntime({
    harness: "codex", codexBin: process.execPath, dshBootstrapDirectory: "/unused",
    processLimit: 1, workspaceManager, modelGateway, eventSink: sink,
    runtimeEnvironmentForOwner: async () => ({ PATH: "restricted" }),
    logger: pino({ enabled: false }),
  });
  cleanup.push(() => runtime.closeAll());
  await expect(runtime.beginStartOperation(input)).resolves.toMatchObject({ status: "starting" });
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  await expect(runtime.beginStartOperation(input)).resolves.toMatchObject({
    status: "failed", errorCode: "RUNNER_TURN_START_FAILED",
  });
  expect(verify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ command: process.execPath }));
});

it("observes a legacy Codex receipt without launching or replaying a native turn", async () => {
  const { input, operations, runtime, children } = await fixture({ harness: "codex" });
  const { conversationId, projectionTurnId, ownerId, expectedRuntimeGeneration } = input;
  const starting = await operations.createStarting(conversationId, projectionTurnId, ownerId, undefined, expectedRuntimeGeneration);
  if (!starting) throw new Error("Missing fixture operation");
  const result = { codexThreadId: randomUUID(), codexTurnId: randomUUID() };
  await operations.update(starting, { status: "succeeded", result });
  await expect(runtime.getStartOperation(conversationId, projectionTurnId)).resolves.toMatchObject({ status: "succeeded", result });
  await expect(runtime.status(conversationId, { ...input, harness: "codex" })).resolves.toEqual({ status: "lost" });
  await expect(runtime.beginStartOperation(input)).rejects.toBeInstanceOf(StartOperationIdempotencyConflictError);
  const other = randomUUID();
  await operations.createStarting(conversationId, other, ownerId, undefined, randomUUID());
  await expect(runtime.getStartOperation(conversationId, other)).rejects.toBeInstanceOf(StartOperationRuntimeGenerationMismatchError);
  const abandoned = randomUUID();
  await operations.createStarting(conversationId, abandoned, ownerId, undefined, expectedRuntimeGeneration);
  await expect(runtime.getStartOperation(conversationId, abandoned)).resolves.toMatchObject({ status: "failed" });
  expect(children).toHaveLength(0);
});

it.each([false, true])("seeds a fresh V2 Pi session for a V1 journal (disk=%s)", async (disk) => {
  const { input, workspaceManager, runtime, children } = await fixture();
  const { taskControl } = workspaceManager.pathsFor(input.conversationId);
  const stored = join(taskControl, "harness-pi-" + input.expectedRuntimeGeneration + ".json");
  const journal = { entries: [{ type: "session", id: input.conversationId }] };
  const resumeFrom = {
    type: "resume-session", harnessId: "pi", specificationVersion: "harness-v1",
    data: disk ? { sessionId: input.conversationId, historyOnDisk: true } : journal,
  };
  const header = { projectionTurnId: randomUUID(), resumeFrom, ...(disk && { historyOnDisk: true }) };
  const content = JSON.stringify(header) + (disk ? "\n" + JSON.stringify(journal) : "");
  await writeFile(stored, content, { mode: 0o600 });
  await runtime.beginStartOperation({ ...input, conversationHistory: "old saved answer" });
  const child = await childAt(children, 0);
  expect(child.messages[0]).not.toHaveProperty("resumeFrom");
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages.at(-1)).toMatchObject({ type: "prompt", text: expect.stringContaining("old saved answer") }));
  expect(await readFile(stored, "utf8")).toBe(content);
});

it("seeds persisted history only when Codex starts a new V2 session", async () => {
  const {
    input,
    runtime,
    children,
    workspaceManager,
  } = await fixture({ harness: "codex" });
  await runtime.beginStartOperation({
    ...input,
    conversationHistory: "prior-user: before migration",
  });
  const first = await childAt(children, 0);
  first.emit({ type: "ready" });
  await vi.waitFor(() => expect(first.messages.at(-1)?.type).toBe("prompt"));
  expect(first.messages.at(-1)).toMatchObject({
    type: "prompt",
    text: expect.stringContaining("prior-user: before migration"),
  });
  first.emit({
    type: "complete", finishReason: "stop",
    resumeFrom: {
      type: "resume-session",
      harnessId: "codex",
      specificationVersion: "harness-v2",
      data: { runId: "codex-run", data: { cursor: 1 } },
    },
  });
  first.close();
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  const checkpointPath = join(
    workspaceManager.pathsFor(input.conversationId).taskControl,
    `harness-codex-${input.expectedRuntimeGeneration}.json`,
  );
  await expect(readHarnessCheckpoint(`${checkpointPath}.pending`)).resolves.toMatchObject({
    checkpoint: { resumeFrom: { harnessId: "codex" } },
    historyOffset: null,
  });

  const secondTurnId = randomUUID();
  await runtime.beginStartOperation({
    ...input,
    projectionTurnId: secondTurnId,
    text: "next turn",
    conversationHistory: "must-not-be-replayed",
  });
  await vi.waitFor(() => expect(children).toHaveLength(2), { timeout: 5_000 });
  const second = await childAt(children, 1);
  expect(second.messages[0]).toMatchObject({
    type: "open",
    harness: "codex",
    resumeFrom: {
      harnessId: "codex",
      data: { runId: "codex-run", data: { cursor: 1 } },
    },
  });
  second.emit({ type: "ready" });
  await vi.waitFor(() => expect(second.messages.at(-1)?.type).toBe("prompt"));
  expect(second.messages.at(-1)).toMatchObject({
    type: "prompt",
    text: expect.stringContaining("next turn"),
  });
  expect(second.messages.at(-1)).not.toMatchObject({
    text: expect.stringContaining("must-not-be-replayed"),
  });
});

it("injects only the selected authorized Skill into a Codex V2 prompt", async () => {
  const { input, runtime, children, workspaceManager } = await fixture({
    harness: "codex",
  });
  const skillDirectory = join(
    workspaceManager.pathsFor(input.conversationId).home,
    ".agents",
    "current",
    "skills",
    "code-review",
  );
  await mkdir(skillDirectory, { recursive: true });
  await writeFile(
    join(skillDirectory, "SKILL.md"),
    "---\nname: code-review\ndescription: Review changes\n---\nSELECTED_SKILL_MARKER",
  );
  await runtime.beginStartOperation({
    ...input,
    prioritySkills: [{
      id: "01900000-0000-7000-8000-000000000055",
      name: "code-review",
    }],
  });
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages.at(-1)?.type).toBe("prompt"));
  expect(child.messages.at(-1)).toMatchObject({
    type: "prompt",
    text: expect.stringContaining("SELECTED_SKILL_MARKER"),
  });
});

it("rejects Pi compact before granting a model or tool lease", async () => {
  const { input, runtime, children, modelGateway, outbox } = await fixture();
  const compact = { ...input, text: "", operationKind: "compact" as const };
  await expect(runtime.beginStartOperation(compact)).rejects.toThrow("Invalid harness compaction");
  expect(children).toHaveLength(0);
  expect(modelGateway.issueLease).not.toHaveBeenCalled();
  expect(await outbox.list(input.conversationId)).toHaveLength(0);
});

it("rejects a compaction result in place of a normal Pi prompt checkpoint", async () => {
  const { input, runtime, children, outbox } = await fixture();
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages.at(-1)?.type).toBe("prompt"));
  child.emit({ type: "compaction-not-needed" });
  child.close();
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  expect((await outbox.list(input.conversationId)).map(({ event }) => event)).toMatchObject([{
    eventType: "conversation.status.changed",
    payload: { turn_status: "failed", error_code: "AI_HARNESS_TURN_FAILED" },
  }]);
});

it("preserves the previous completed checkpoint after rejecting a Pi compact", async () => {
  const { input, runtime, children, modelGateway } = await fixture({
    coreMcpServer: { command: "fixture", args: [] },
    coreToolEnvironmentFor: () => ({ TEST: "fixture" }),
  });
  await runtime.beginStartOperation(input);
  const first = await childAt(children, 0);
  first.emit({ type: "ready" });
  await vi.waitFor(() => expect(first.messages.at(-1)?.type).toBe("prompt"));
  const resumeFrom = {
    type: "resume-session", harnessId: "pi", specificationVersion: "harness-v2",
    data: { fixture: "last completed" },
  } as const;
  first.emit({ type: "complete", finishReason: "stop", resumeFrom });
  first.close();
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  const compact = { ...input, text: "", operationKind: "compact" as const, projectionTurnId: randomUUID() };
  await expect(runtime.beginStartOperation(compact)).rejects.toThrow("Invalid harness compaction");
  await runtime.beginStartOperation({ ...input, projectionTurnId: randomUUID() });
  const resumed = await childAt(children, 1);
  expect(resumed.messages[0]).toMatchObject({ type: "open", resumeFrom });
  expect(modelGateway.issueLease).toHaveBeenLastCalledWith(
    expect.objectContaining({ toolPolicy: "harness-builtin" }),
  );
});

it.each(["pi", "ai-sdk", "claude"] as const)("delivers %s steering once, guards identities, and settles the durable receipt only on a live child acknowledgement", async (harness) => {
  const { input, runtime, children, createRuntime, workspaceManager } = await fixture({ harness });
  const operationId = randomUUID();
  const steer = { ...input, text: "private steering message", operationId };
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  await expect(runtime.beginSteerOperation(steer)).rejects.toThrow();
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages.at(-1)?.type).toBe("prompt"));
  await expect(runtime.beginSteerOperation({ ...steer, projectionTurnId: randomUUID() })).rejects.toThrow();
  await expect(runtime.beginSteerOperation({ ...steer, ownerId: randomUUID() })).rejects.toThrow();
  const repeated = await Promise.all([runtime.beginSteerOperation(steer), runtime.beginSteerOperation(steer)]);
  expect(repeated).toMatchObject([{ status: "starting" }, { status: "starting" }]);
  expect(child.messages.slice(2)).toEqual([{ type: "steer", operationId, text: steer.text }]);
  await expect(runtime.beginSteerOperation({ ...steer, text: "changed" }))
    .rejects.toBeInstanceOf(SteerOperationIdempotencyConflictError);
  const query = () => runtime.getSteerOperation(input.conversationId, operationId);
  await expect(query()).resolves.toMatchObject({ status: "starting" });
  const journal = join(workspaceManager.pathsFor(input.conversationId).taskControl, "steer-operations", `${operationId}.json`);
  expect(await readFile(journal, "utf8")).not.toContain(steer.text);
  child.emit({ type: "steer-result", operationId, status: "succeeded" });
  await vi.waitFor(async () => expect(await query()).toMatchObject({
    harness, status: "succeeded", result: { turnId: input.projectionTurnId },
  }));
  const failed = { ...steer, operationId: randomUUID() };
  await runtime.beginSteerOperation(failed);
  child.emit({ type: "steer-result", operationId: failed.operationId, status: "failed" });
  await vi.waitFor(async () => expect(await runtime.getSteerOperation(input.conversationId, failed.operationId))
    .toMatchObject({ status: "failed", errorCode: "RUNNER_TURN_STEER_FAILED" }));
  const uncertain = { ...steer, operationId: randomUUID() };
  await runtime.beginSteerOperation(uncertain);
  await runtime.interruptStartOperation(input);
  await runtime.closeAll();
  const restarted = createRuntime();
  vi.spyOn(workspaceManager, "readRuntimeGeneration").mockResolvedValueOnce(randomUUID());
  await expect(restarted.getSteerOperation(input.conversationId, operationId))
    .rejects.toBeInstanceOf(SteerOperationIdempotencyConflictError);
  await expect(restarted.getSteerOperation(input.conversationId, uncertain.operationId))
    .resolves.toMatchObject({ status: "uncertain", errorCode: "RUNNER_TURN_STEER_RESULT_UNCERTAIN" });
  await expect(restarted.beginSteerOperation(steer)).resolves.toMatchObject({ status: "succeeded" });
  await expect(restarted.beginSteerOperation(uncertain)).resolves.toMatchObject({ status: "uncertain" });
  await expect(restarted.beginSteerOperation({ ...steer, operationId: randomUUID() })).rejects.toThrow();
  expect(child.messages.filter(frame => frame.type === "steer")).toHaveLength(3);
  expect(children).toHaveLength(1);
});

it.each(["pi", "claude"] as const)("can interrupt a %s turn while a steering write is stalled without replaying or acknowledging it", async (harness) => {
  const { input, runtime, children } = await fixture({ harness });
  const operationId = randomUUID();
  const blocked = deferred<void>();
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  const write = child.send;
  child.send = async frame => {
    await write(frame);
    if (frame.type === "steer") await blocked.promise;
  };
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages.at(-1)?.type).toBe("prompt"));
  const sending = runtime.beginSteerOperation({ ...input, operationId });
  await vi.waitFor(() => expect(child.messages.at(-1)?.type).toBe("steer"));
  const interrupting = runtime.interruptStartOperation(input);
  try {
    await vi.waitFor(() => expect(runtime.size).toBe(0));
  } finally {
    blocked.resolve();
    await Promise.all([sending, interrupting]);
  }
  await expect(runtime.getSteerOperation(input.conversationId, operationId))
    .resolves.toMatchObject({ status: "uncertain" });
  expect(child.messages.filter(frame => frame.type === "steer")).toHaveLength(1);
});

it.each([
  { harness: "pi", mode: { collaborationMode: "plan" } },
  { harness: "pi", mode: { goal: { objective: "finish" } } },
  { harness: "ai-sdk", mode: { collaborationMode: "plan" } },
  { harness: "ai-sdk", mode: { goal: { objective: "finish" } } },
  { harness: "claude", mode: { collaborationMode: "plan" } },
  { harness: "claude", mode: { goal: { objective: "finish" } } },
  { harness: "dsh", mode: {} },
] as const)("does not steer $harness in an unsupported turn $mode", async ({ harness, mode }) => {
  const { input, runtime, children } = await fixture({ harness });
  await runtime.beginStartOperation({ ...input, ...mode });
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages.at(-1)?.type).toBe("prompt"));
  await expect(runtime.beginSteerOperation({ ...input, operationId: randomUUID() })).rejects.toThrow();
  expect(child.messages.map(frame => frame.type)).toEqual(["open", "prompt"]);
});

it("seals a cancellation before prompting and removes the private runtime home", async () => {
  const { input, runtime, outbox, children } = await fixture();
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  const nested = join(child.home, "private", "journal");
  await mkdir(nested, { recursive: true, mode: 0o700 });
  await writeFile(join(nested, "state"), "synthetic journal", { mode: 0o600 });
  await expect(runtime.interruptStartOperation(input)).resolves.toBe("requested");
  await runtime.closeAll();
  expect(child.messages.map(({ type }) => type)).toEqual(["open"]);
  await expect(runtime.getStartOperation(input.conversationId, input.projectionTurnId)).resolves.toMatchObject({
    status: "failed", errorCode: "RUNNER_TURN_START_SEALED",
  });
  await expect(stat(child.home)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(outbox.list(input.conversationId)).resolves.toEqual([]);
});

it("starts a queued next turn after terminal delivery starts, retaining only completed history after cancellation", async () => {
  const { input, runtime, outbox, children, sink, createRuntime, workspaceManager } = await fixture();
  const { taskControl } = workspaceManager.pathsFor(input.conversationId);
  const currentCheckpoint = join(taskControl, `harness-pi-${input.expectedRuntimeGeneration}.json`);
  const sentinel = join(taskControl, "unrelated-state.json");
  await writeFile(sentinel, '"keep"', { mode: 0o600 });
  const followUp = { ...input, projectionTurnId: randomUUID(), text: "Second message" };
  const started = deferred<ReturnType<HarnessRuntime["beginStartOperation"]>>();
  const append = sink.publishBatch;
  sink.publishBatch = async (conversationId, events) => {
    await append(conversationId, events);
    if (events.some((event) => event.turnId === input.projectionTurnId && event.eventType === "conversation.status.changed")) {
      started.resolve(runtime.beginStartOperation(followUp));
    }
  };
  await runtime.beginStartOperation(input);
  const first = await childAt(children, 0);
  first.emit({ type: "ready" });
  await vi.waitFor(() => expect(first.messages.at(-1)?.type).toBe("prompt"));
  first.emit({ type: "text", delta: "First reply" });
  const resumeFrom = {
    type: "resume-session", harnessId: "pi", specificationVersion: "harness-v2",
    data: { fixture: "completed" },
  } as const;
  first.emit({ type: "complete", finishReason: "stop", resumeFrom });
  first.close();
  await expect(started.promise).resolves.toMatchObject({ status: "starting" });
  const second = await childAt(children, 1);
  expect(second.messages[0]).toMatchObject({ type: "open", resumeFrom });
  await expect(stat(`${currentCheckpoint}.pending`)).rejects.toMatchObject({ code: "ENOENT" });
  expect(JSON.parse(await readFile(currentCheckpoint, "utf8"))).toEqual({
    projectionTurnId: input.projectionTurnId, resumeFrom,
  });
  await expect(readFile(sentinel, "utf8")).resolves.toBe('"keep"');
  second.emit({ type: "ready" });
  await vi.waitFor(() => expect(second.messages.at(-1)?.type).toBe("prompt"));
  second.emit({ type: "text", delta: "Partial reply" });
  await vi.waitFor(async () => {
    const events = await outbox.list(input.conversationId);
    expect(events.some(({ event }) => "harness" in event && event.turnId === followUp.projectionTurnId &&
      event.eventType === "conversation.message.delta")).toBe(true);
  });
  await expect(runtime.interruptStartOperation(followUp)).resolves.toBe("requested");
  await vi.waitFor(async () => expect(await runtime.status(input.conversationId, {
    ...followUp, harness: "pi",
  })).toEqual({ status: "interrupted" }));
  const events = await outbox.list(input.conversationId);
  expect(events.filter(({ event }) => "harness" in event && event.turnId === followUp.projectionTurnId).map(({ event }) => event))
    .toMatchObject([
      { eventType: "conversation.message.delta", payload: { delta: "Partial reply" } },
      { eventType: "conversation.message.completed", payload: { text: "Partial reply" } },
      { eventType: "conversation.status.changed", payload: { turn_status: "interrupted" } },
    ]);
  const terminals = events.filter(({ event }) => "harness" in event && event.eventType === "conversation.status.changed");
  await outbox.removeBatch(terminals);
  await runtime.closeAll();
  const restarted = createRuntime();
  await expect(restarted.status(input.conversationId, { ...input, harness: "pi" })).resolves.toEqual({ status: "completed" });
  await expect(restarted.status(input.conversationId, { ...followUp, harness: "pi" })).resolves.toEqual({ status: "interrupted" });
  await restarted.beginStartOperation({ ...input, projectionTurnId: randomUUID() });
  expect((await childAt(children, 2)).messages[0]).toMatchObject({ type: "open", resumeFrom });

});

it("preserves native history beyond the pipe limit across a worker restart", async () => {
  const { input, runtime, children, createRuntime } = await fixture();
  const resumeFrom = {
    type: "resume-session", harnessId: "pi", specificationVersion: "harness-v2",
    data: { historyOnDisk: true },
  } as const;
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages.map(({ type }) => type)).toEqual(["open", "prompt"]));
  const history = Buffer.alloc(17 * 1024 * 1024, 97);
  await writeFile(join(child.home, "native-history"), history, { mode: 0o600 });
  child.emit({ type: "text", delta: "Done" });
  child.emit({ type: "complete", finishReason: "stop", resumeFrom, historyOnDisk: true });
  child.close();
  await vi.waitFor(async () => {
    await expect(runtime.status(input.conversationId, { ...input, harness: "pi" }))
      .resolves.toEqual({ status: "completed" });
  });
  await runtime.closeAll();
  const restarted = createRuntime();
  await restarted.beginStartOperation({ ...input, projectionTurnId: randomUUID() });
  const next = await childAt(children, 1);
  expect(next.messages[0]).toMatchObject({ type: "open", resumeFrom });
  expect((await readFile(join(next.home, "native-history"))).equals(history)).toBe(true);
});

it("refuses a linked history file and restores the last successful checkpoint", async () => {
  const { input, runtime, children, workspaceManager } = await fixture();
  const previous = {
    type: "resume-session", harnessId: "pi", specificationVersion: "harness-v2",
    data: { retained: "previous turn" },
  } as const;
  const { taskControl } = workspaceManager.pathsFor(input.conversationId);
  const stored = join(taskControl, `harness-pi-${input.expectedRuntimeGeneration}.json`);
  await writeFile(stored, JSON.stringify({ projectionTurnId: randomUUID(), resumeFrom: previous }), { mode: 0o600 });
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages.map(({ type }) => type)).toEqual(["open", "prompt"]));
  await symlink(stored, join(child.home, "native-history"));
  child.emit({
    type: "complete", finishReason: "stop", historyOnDisk: true,
    resumeFrom: { ...previous, data: { historyOnDisk: true } },
  });
  child.close();
  await vi.waitFor(async () => {
    await expect(runtime.status(input.conversationId, { ...input, harness: "pi" }))
      .resolves.toEqual({ status: "failed" });
  });
  await runtime.beginStartOperation({ ...input, projectionTurnId: randomUUID() });
  const next = await childAt(children, 1);
  expect(next.messages[0]).toMatchObject({ type: "open", resumeFrom: previous });
});

it.each([
  ["shell", "command"],
  ["file_read", "read"],
  ["web_search", "search"],
  ["mcp__linksense_core__register_artifact", "artifact"],
  ["generate_image", "image"],
  ["mcp__linksense_core__search_knowledge_base", "knowledge"],
  ["browser_use", "browser"],
  ["mcp__other__generate_image", "other"],
  ["custom_shell_search", "other"],
  ["apply_patch", "write"],
  ["edit", "write"],
  ["grep", "search"],
  ["glob", "search"],
  ["webSearch", "search"],
  ["webFetch", "read"],
  ["Bash", "command"],
  ["listDirectory", "read"],
  ["mcp__private__Read", "other"],
  ["unknown", "other"],
  ["constructor", "other"],
] as const)("classifies native %s calls as %s without exposing tool arguments", (tool, kind) => {
  expect(toolActivityKind(tool)).toBe(kind);
});

it("prefers a known canonical tool kind and falls back to the native name", () => {
  expect(toolActivityKind("Read", "shell")).toBe("command");
  expect(toolActivityKind("file_read", "shell")).toBe("command");
  expect(toolActivityKind("Read", "unknown")).toBe("read");
});

it("keeps a single active Codex prompt alive past three minutes until native completion", async () => {
  const { input, runtime, outbox, children } = await fixture({ harness: "codex" });
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  const prompted = deferred<void>();
  const send = child.send;
  child.send = async (frame) => {
    await send(frame);
    if (frame.type === "prompt") prompted.resolve();
  };
  const closed = vi.fn();
  void child.closed.then(closed);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    child.emit({ type: "ready" });
    await prompted.promise;
    await vi.advanceTimersByTimeAsync(179_000);
    child.emit({ type: "tool", toolCallId: "one", kind: "command", status: "started" });
    child.emit({ type: "text", delta: "Still running" });
    await vi.advanceTimersByTimeAsync(181_000);
    expect(closed).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
  child.emit({ type: "tool", toolCallId: "one", kind: "command", status: "completed" });
  child.emit({
    type: "complete", finishReason: "stop",
    resumeFrom: {
      type: "resume-session", harnessId: "codex", specificationVersion: "harness-v2",
      data: { runId: "codex-run", data: { cursor: 1 } },
    },
  });
  child.close();
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  expect(children).toHaveLength(1);
  expect(child.messages.map(({ type }) => type)).toEqual(["open", "prompt"]);
  const terminal = (await outbox.list(input.conversationId))
    .filter(({ event }) => "harness" in event && event.eventType === "conversation.status.changed");
  expect(terminal).toMatchObject([{ event: { payload: { turn_status: "completed" } } }]);
});

it("rejects a saved child checkpoint with no model finish reason", () => {
  expect(harnessChildOutputSchema.safeParse({
    type: "complete",
    resumeFrom: { type: "resume-session", harnessId: "pi", specificationVersion: "harness-v2", data: {} },
  }).success).toBe(false);
});

it("preserves a gateway length error without promising a missing child checkpoint", async () => {
  const { input, runtime, outbox, children, modelGateway } = await fixture({ harness: "codex" });
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages).toHaveLength(2));
  child.emit({ type: "text", delta: "Interrupted answer" });
  await modelGateway.issueLease.mock.calls[0]?.[0].onHarnessFinish("max_output_tokens");
  child.emit({ type: "failed" });
  child.close();
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  const events = (await outbox.list(input.conversationId)).map(row => row.event);
  expect(events.slice(-2)).toMatchObject([
    { eventType: "conversation.message.completed", payload: { text: "Interrupted answer", partial: true } },
    { eventType: "conversation.status.changed", payload: {
      turn_status: "failed", error_code: "AI_HARNESS_OUTPUT_LIMIT", finish_reason: "max_output_tokens",
    } },
  ]);
  expect(events.at(-1)).not.toHaveProperty("payload.can_continue");
  expect(children).toHaveLength(1);
});

it.each([false, true])("keeps the last gateway diagnosis if the SDK loses it, clearing on success (recovered %s)", async recovered => {
  const { input, runtime, outbox, children, modelGateway } = await fixture({ harness: "codex" });
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages).toHaveLength(2));
  const lease = modelGateway.issueLease.mock.calls[0]?.[0];
  await lease.onHarnessFailure("model_request_context_exceeded");
  if (recovered) await lease.onHarnessFinish("stop");
  child.emit({ type: "failed", errorCode: "context_length_exceeded" });
  child.close();
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  expect(children).toHaveLength(1);
  expect((await outbox.list(input.conversationId)).at(-1)?.event).toMatchObject({
    eventType: "conversation.status.changed",
    payload: { turn_status: "failed", error_code: recovered ? "context_length_exceeded" : "model_request_context_exceeded" },
  });
});

it("forwards only a recognized model error from the child and never replays the failed prompt", async () => {
  const { input, runtime, outbox, children } = await fixture();
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages).toHaveLength(2));
  child.emit({ type: "failed", errorCode: "model_provider_timeout" });
  child.close();
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  expect(children).toHaveLength(1);
  expect((await outbox.list(input.conversationId)).map(row => row.event)).toMatchObject([
    { eventType: "conversation.status.changed", payload: { turn_status: "failed", error_code: "model_provider_timeout" } },
  ]);
});

it("forwards DSH registration identity and the safe cause while preserving its native completion", async () => {
  const { input, runtime, outbox, children } = await fixture({ harness: "dsh" });
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages).toHaveLength(2));
  const artifactRef = { key: "a".repeat(64), display_name: "report.pdf" };
  child.emit({ type: "tool", toolCallId: "file", kind: "artifact", status: "started", artifactRef });
  child.emit({ type: "tool", toolCallId: "file", kind: "artifact", status: "failed", artifactFailure: "permission" });
  child.emit({ type: "text", delta: "Report" });
  child.emit({
    type: "complete", finishReason: "stop",
    resumeFrom: { type: "resume-session", harnessId: "dsh", specificationVersion: "harness-v1", data: {} },
  });
  child.close();
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  const events = (await outbox.list(input.conversationId)).map(row => row.event);
  expect(events.filter(e => "harness" in e && e.eventType.startsWith("conversation.tool."))).toMatchObject([
    { payload: { activity: "artifact", artifact_ref: artifactRef } },
    { payload: { activity: "artifact", outcome: "failed", artifact_failure: "permission" } },
  ]);
  expect(events.at(-1)).toMatchObject({ payload: { turn_status: "completed" } });
});

it("keeps tool failures and denials distinct without failing a recovered turn", async () => {
  const { input, runtime, outbox, children } = await fixture();
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages).toHaveLength(2));
  for (const status of ["failed", "denied"] as const) {
    child.emit({ type: "tool", toolCallId: status, kind: "write", status });
  }
  child.emit({ type: "text", delta: "Recovered" });
  child.emit({
    type: "complete", finishReason: "stop",
    resumeFrom: { type: "resume-session", harnessId: "pi", specificationVersion: "harness-v2", data: {} },
  });
  child.close();
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  const events = (await outbox.list(input.conversationId)).map(row => row.event);
  expect(events.filter(e => "harness" in e && e.eventType === "conversation.tool.completed")).toMatchObject([
    { payload: { activity: "write", outcome: "failed" } },
    { payload: { activity: "write", outcome: "denied" } },
  ]);
  expect(events.at(-1)).toMatchObject({ payload: { turn_status: "completed" } });
});

it.each(["dsh", "ai-sdk", "pi", "claude", "codex"] as const)(
  "streams the first %s child fragment immediately and combines only adjacent pending text",
  async (harness) => {
    const { input, runtime, children, sink } = await fixture({ harness });
    const writing = deferred<void>();
    const release = deferred<void>();
    const events: RunnerHarnessTurnEvent[] = [];
    sink.publishBatch = async (_id, batch) => {
      events.push(...batch);
      if (events.length === 1) {
        writing.resolve();
        await release.promise;
      }
    };
    await runtime.beginStartOperation(input);
    const child = await childAt(children, 0);
    child.emit({ type: "ready" });
    await vi.waitFor(() => expect(child.messages[1]?.type).toBe("prompt"));
    child.emit({ type: "text", delta: "first" });
    await writing.promise;
    const delta = "字🚀";
    const full = "a".repeat(maxHarnessDeltaCharacters);
    try {
      for (let i = 0; i < 200; i++) child.emit({ type: "text", delta });
      child.emit({ type: "tool", toolCallId: "find", status: "started", kind: "command" });
      child.emit({ type: "reasoning", id: "step", delta: "Review" });
      child.emit({ type: "reasoning", id: "step", delta: " changes" });
      child.emit({ type: "text", delta: full });
      child.emit({ type: "text", delta: "end" });
      child.emit({ type: "complete", finishReason: "stop", resumeFrom: {
        type: "resume-session", harnessId: harness,
        specificationVersion: harness === "dsh" ? "harness-v1" : "harness-v2", data: {},
      } });
      child.close();
      await vi.waitFor(() => expect(child.output.readableEnded).toBe(true));
      expect(events).toMatchObject([{ eventType: "conversation.message.delta", payload: { delta: "first" } }]);
    } finally {
      release.resolve();
    }
    await vi.waitFor(() => expect(runtime.size).toBe(0));
    expect(events).toMatchObject([
      { eventType: "conversation.message.delta", payload: { delta: "first" } },
      { eventType: "conversation.message.delta", payload: { delta: delta.repeat(200) } },
      { eventType: "conversation.harness.activity", payload: { kind: "commentary", text: "first" + delta.repeat(200) } },
      { eventType: "conversation.tool.started" },
      { eventType: "conversation.harness.activity", payload: { kind: "reasoning", text: "Review", streaming: true } },
      { eventType: "conversation.harness.activity", payload: { kind: "reasoning", text: "Review changes", streaming: false } },
      { eventType: "conversation.message.delta", payload: { delta: full } },
      { eventType: "conversation.message.delta", payload: { delta: "end" } },
      { eventType: "conversation.message.completed", payload: { text: full + "end" } },
      { eventType: "conversation.status.changed", payload: { turn_status: "completed" } },
    ]);
  },
);

it("reports harness tool calls as sanitized activity events and completes the turn", async () => {
  const { input, runtime, outbox, children } = await fixture();
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages.map(({ type }) => type)).toEqual(["open", "prompt"]));
  const resumeFrom = {
    type: "resume-session", harnessId: "pi", specificationVersion: "harness-v2",
    data: { fixture: "completed" },
  } as const;
  child.emit({
    type: "tool", toolCallId: "call_bash_1", status: "started", kind: "command",
    preview: { type: "commandExecution", command: "pnpm test", commandActions: [] },
  });
  child.emit({ type: "text", delta: "Done" });
  child.emit({
    type: "tool", toolCallId: "call_bash_1", status: "completed", kind: "command",
  });
  child.emit({ type: "complete", finishReason: "stop", resumeFrom });
  child.close();

  await vi.waitFor(async () => {
    expect(await runtime.status(input.conversationId, { ...input, harness: "pi" }))
      .toEqual({ status: "completed" });
  });
  const events = (await outbox.list(input.conversationId))
    .map(({ event }) => event)
    .filter((event): event is RunnerHarnessTurnEvent => "harness" in event);
  expect(events).toEqual(expect.arrayContaining([
    expect.objectContaining({
      eventType: "conversation.tool.started",
      payload: expect.objectContaining({ item_id: "harness-tool:call_bash_1", activity: "command",
        preview: { type: "commandExecution", command: "pnpm test", commandActions: [] },
      }),
    }),
    expect.objectContaining({
      eventType: "conversation.message.delta",
      payload: expect.objectContaining({ delta: "Done" }),
    }),
    expect.objectContaining({
      eventType: "conversation.message.completed",
      payload: expect.objectContaining({ text: "Done" }),
    }),
    expect.objectContaining({
      eventType: "conversation.tool.completed",
      payload: expect.objectContaining({ item_id: "harness-tool:call_bash_1", activity: "command" }),
    }),
    expect.objectContaining({
      eventType: "conversation.status.changed",
      payload: expect.objectContaining({ turn_status: "completed" }),
    }),
  ]));
  // Command previews stay inside the validated preview field.
  expect(JSON.stringify(events)).not.toContain("call_bash_1\"command");
  expect(events.every((event) => !("command" in event.payload && typeof event.payload.command === "string")))
    .toBe(true);
});

it("keeps the MCP user form available for Codex default turns but not Plan", async () => {
  const envFor = (conversationId: string, tokens: CoreToolTokens) => ({
    LINKSENSE_CONVERSATION_ID: conversationId,
    LINKSENSE_FORM_SERVICE_TOKEN: tokens.interactiveForm,
  });
  const options = {
    harness: "codex" as const,
    coreMcpServer: { command: "/usr/bin/node", args: ["/opt/linksense/core-server.js"] },
    coreToolEnvironmentFor: envFor,
  };
  const first = await fixture(options);
  await first.runtime.beginStartOperation(first.input);
  const defaultChild = await childAt(first.children, 0);
  const defaultOpen = defaultChild.messages[0];
  if (defaultOpen?.type !== "open" || !defaultOpen.coreMcpServer) throw new Error("missing core MCP configuration");
  const defaultToken = defaultOpen.coreMcpServer.env.LINKSENSE_FORM_SERVICE_TOKEN;
  if (!defaultToken) throw new Error("missing form credential");
  expect(first.runtime.authorizeCoreToolTurn(first.input.conversationId, "interactiveForm", defaultToken)).toMatchObject({
    collaborationMode: "default",
  });

  const second = await fixture(options);
  await second.runtime.beginStartOperation({ ...second.input, collaborationMode: "plan" });
  const planChild = await childAt(second.children, 0);
  const planOpen = planChild.messages[0];
  if (planOpen?.type !== "open" || !planOpen.coreMcpServer) throw new Error("missing core MCP configuration");
  const planToken = planOpen.coreMcpServer.env.LINKSENSE_FORM_SERVICE_TOKEN;
  if (!planToken) throw new Error("missing catalog credential");
  expect(second.runtime.authorizeCoreToolTurn(second.input.conversationId, "interactiveForm", planToken)).toBeNull();
});

it("launches the core MCP server with per-turn tokens and authorizes its requests only while the turn runs", async () => {
  let siteToken = "";
  const { input, runtime, children } = await fixture({
    coreMcpServer: { command: "/usr/bin/node", args: ["/opt/linksense/core-server.js"] },
    coreToolEnvironmentFor: (conversationId, tokens) => {
      siteToken = tokens.webSite;
      return {
        LINKSENSE_CONVERSATION_ID: conversationId,
        LINKSENSE_FILE_SERVICE_TOKEN: tokens.fileService,
        LINKSENSE_KNOWLEDGE_SERVICE_TOKEN: tokens.knowledge,
        LINKSENSE_WEB_SITE_TOKEN: siteToken,
      };
    },
  });
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  const open = child.messages[0];
  if (open?.type !== "open" || !open.coreMcpServer) throw new Error("missing core MCP configuration");
  expect(open.coreMcpServer.command).toBe("/usr/bin/node");
  expect(open.coreMcpServer.args).toEqual(["/opt/linksense/core-server.js"]);
  expect(open.coreMcpServer.env.LINKSENSE_CONVERSATION_ID).toBe(input.conversationId);
  expect(open.coreMcpServer.env.LINKSENSE_CORE_TOOL_PROFILE).toBe("harness");
  expect(open.coreMcpServer.env.LINKSENSE_AUTOMATION_EXECUTION).toBeUndefined();
  expect(open.coreMcpServer.env).not.toHaveProperty("LINKSENSE_WEB_SITE_TOKEN");
  expect(siteToken).toBeTruthy();
  expect(runtime.authorizeCoreToolTurn(input.conversationId, "webSite", siteToken)).toBeNull();
  const fileToken = open.coreMcpServer.env.LINKSENSE_FILE_SERVICE_TOKEN;
  const knowledgeToken = open.coreMcpServer.env.LINKSENSE_KNOWLEDGE_SERVICE_TOKEN;
  expect(fileToken).toBeTruthy();
  expect(knowledgeToken).toBeTruthy();
  expect(fileToken).not.toBe(knowledgeToken);

  // The tokens work from the moment the child launches: the core server's
  // startup handshake may list tools before the prompt is accepted.
  expect(runtime.authorizeCoreToolTurn(input.conversationId, "fileService", fileToken ?? "")).toMatchObject({
    turnId: input.projectionTurnId,
  });
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages.map(({ type }) => type)).toEqual(["open", "prompt"]));
  expect(runtime.authorizeCoreToolTurn(input.conversationId, "fileService", fileToken ?? "")).toEqual({
    turnId: input.projectionTurnId, nativeTurnId: null, collaborationMode: "default",
    runtimeGeneration: input.expectedRuntimeGeneration,
    organizationMemoryEnabled: false,
  });
  // A token is bound to its own service and its own conversation.
  expect(runtime.authorizeCoreToolTurn(input.conversationId, "knowledge", fileToken ?? "")).toBeNull();
  expect(runtime.authorizeCoreToolTurn(randomUUID(), "fileService", fileToken ?? "")).toBeNull();
  expect(runtime.authorizeCoreToolTurn(input.conversationId, "knowledge", knowledgeToken ?? "")).toMatchObject({
    turnId: input.projectionTurnId,
  });
  expect(runtime.activeDefaultCoreToolTurnIds(input.conversationId)).toEqual(new Set([input.projectionTurnId]));

  child.emit({ type: "text", delta: "Done" });
  child.emit({
    type: "complete", finishReason: "stop",
    resumeFrom: { type: "resume-session", harnessId: "pi", specificationVersion: "harness-v2", data: {} },
  });
  child.close();
  await vi.waitFor(async () => expect(await runtime.status(input.conversationId, { ...input, harness: "pi" }))
    .toEqual({ status: "completed" }));
  expect(runtime.authorizeCoreToolTurn(input.conversationId, "fileService", fileToken ?? "")).toBeNull();
  expect(runtime.activeDefaultCoreToolTurnIds(input.conversationId)).toEqual(new Set());
});

it.each(["pi", "dsh", "claude"] as const)("initializes an empty destination project before resuming a %s conversation", async (harness) => {
  const original = `projects/${randomUUID()}`;
  const target = `projects/${randomUUID()}`;
  const { input, runtime, children, workspaceManager } = await fixture({ workspacePath: original, harness });
  const { home, taskControl } = workspaceManager.pathsFor(input.conversationId);

  await runtime.beginStartOperation({ ...input, organizationMemoryEnabled: true });
  const first = await childAt(children, 0);
  first.emit({ type: "ready" });
  await vi.waitFor(() => expect(first.messages.map(({ type }) => type)).toEqual(["open", "prompt"]));
  expect(first.messages[1]).toMatchObject({
    type: "prompt",
    text: expect.stringContaining("mcp__linksense_core__get_full_organization_memory"),
  });
  const resumeFrom = { type: "resume-session", harnessId: harness, specificationVersion: harness === "dsh" ? "harness-v1" : "harness-v2", data: {} } as const;
  first.emit({ type: "text", delta: "Ready to move." });
  first.emit({ type: "complete", finishReason: "stop", resumeFrom });
  first.close();
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  await expect(runtime.status(input.conversationId, { ...input, harness })).resolves.toEqual({ status: "completed" });

  workspaceManager.bindWorkspace(input.conversationId, target);
  await expect(stat(join(home, target))).rejects.toMatchObject({ code: "ENOENT" });
  await runtime.beginStartOperation({ ...input, projectionTurnId: randomUUID(), text: "Continue in the new project" });
  const next = await childAt(children, 1);

  expect(next.messages[0]).toMatchObject({ type: "open", workspace: join(home, target), resumeFrom });
  next.emit({ type: "ready" });
  await vi.waitFor(() => expect(next.messages[1]?.type).toBe("prompt"));
  expect(next.messages[1]).toMatchObject({
    type: "prompt",
    text: "Continue in the new project",
  });
  expect((await stat(join(home, target, "attachments"))).isDirectory()).toBe(true);
  expect(JSON.parse(await readFile(join(taskControl, "workspace.json"), "utf8"))).toBe(target);
  await expect(workspaceManager.readRuntimeGeneration(input.conversationId)).resolves.toBe(input.expectedRuntimeGeneration);
});

it("links files from the current and shared workspaces relative to the harness working directory", async () => {
  const workspacePath = `projects/${randomUUID()}`;
  const { input, runtime, children, workspaceManager } = await fixture({ workspacePath });
  const { home } = workspaceManager.pathsFor(input.conversationId);
  await mkdir(join(home, "workspace/attachments"), { recursive: true });
  await writeFile(join(home, workspacePath, "attachments/notes.txt"), "project notes");
  await writeFile(join(home, "workspace/attachments/shared.txt"), "shared notes");
  await runtime.beginStartOperation({
    ...input,
    attachments: [
      { filename: "notes.txt", homeRelativePath: `${workspacePath}/attachments/notes.txt` },
      { filename: "shared.txt", homeRelativePath: "workspace/attachments/shared.txt" },
    ],
    selectedKnowledgeBases: [{ id: randomUUID(), name: "Handbook" }],
  });
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages.map(({ type }) => type)).toEqual(["open", "prompt"]));
  const [open, prompt] = child.messages;
  if (open?.type !== "open" || prompt?.type !== "prompt") throw new Error("missing session or prompt");
  expect(open).toMatchObject({ readableAttachmentPaths: [join(home, "workspace/attachments/shared.txt")] });
  expect(prompt.text).toContain("[notes.txt](attachments/notes.txt)");
  expect(prompt.text).toContain("[shared.txt](../../workspace/attachments/shared.txt)");
  await expect(readFile(join(open.workspace, "attachments/notes.txt"), "utf8")).resolves.toBe("project notes");
  await expect(readFile(join(open.workspace, "../../workspace/attachments/shared.txt"), "utf8")).resolves.toBe("shared notes");
  expect(prompt.text).toContain("Handbook");
  expect(prompt.text).toContain("search_knowledge_base");
  expect(prompt.text).toContain("citation_marker");
  expect(prompt.text.endsWith(input.text)).toBe(true);
});

it.each(["pi", "dsh", "claude"] as const)("binds %s planning reads only to regular attachments, rejecting directories and linked paths before launch", async harness => {
  const workspacePath = `projects/${randomUUID()}`;
  const { input, runtime, children, workspaceManager, modelGateway } = await fixture({ workspacePath, harness });
  const { home, workspace } = workspaceManager.pathsFor(input.conversationId);
  const shared = join(home, "workspace", "attachments");
  await mkdir(shared, { recursive: true });
  await writeFile(join(shared, "shared.txt"), "shared notes");
  await symlink(join(shared, "shared.txt"), join(shared, "file-link"));
  await symlink(shared, join(workspace, "linked"));
  const start = (homeRelativePath: string) => runtime.beginStartOperation({
    ...input, collaborationMode: "plan",
    organizationMemoryEnabled: true,
    attachments: [{ filename: "shared.txt", homeRelativePath }],
  });
  for (const attachment of ["workspace/attachments", "workspace/attachments/file-link", `${workspacePath}/linked/shared.txt`]) {
    await expect(start(attachment)).rejects.toThrow("Invalid planning attachment");
  }
  expect(children).toHaveLength(0);
  expect(modelGateway.issueLease).not.toHaveBeenCalled();
  await start("workspace/attachments/shared.txt");
  const child = await childAt(children, 0);
  expect(child.messages[0]).toMatchObject({ readableAttachmentPaths: [join(shared, "shared.txt")] });
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages[1]?.type).toBe("prompt"));
  expect(child.messages[1]).toMatchObject({
    type: "prompt",
    text: expect.stringContaining("mcp__linksense_core__get_full_organization_memory"),
  });
});

it("states the missing request when a harness turn carries attachments but no text", async () => {
  const { input, runtime, children } = await fixture();
  const attachments = [{ filename: "notes.txt", homeRelativePath: "workspace/attachments/notes.txt" }];
  await runtime.beginStartOperation({ ...input, text: "", attachments });
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages.map(({ type }) => type)).toEqual(["open", "prompt"]));
  const prompt = child.messages[1];
  if (prompt?.type !== "prompt") throw new Error("missing prompt");
  expect(prompt.text).toContain("[notes.txt](attachments/notes.txt)");
  expect(prompt.text).toContain("without a written request");
});

it("rejects an oversized composed prompt before admitting a start", async () => {
  const { input, runtime, children, operations } = await fixture();
  await expect(runtime.beginStartOperation({
    ...input,
    text: "x".repeat(maxHarnessTextCharacters),
    attachments: [{ filename: "notes.txt", homeRelativePath: "workspace/attachments/notes.txt" }],
  })).rejects.toThrow("Harness text is too large");
  expect(children).toEqual([]);
  await expect(operations.read(input.conversationId, input.projectionTurnId)).resolves.toBeNull();
});

const planMarkdown = [
  "# Project", "## Scope", "Report", "## Steps", "1. Inspect", "## Acceptance", "Verify", "## Limits", "Local",
].join("\n");

it.each(["codex", "pi", "dsh", "claude"] as const)("runs %s planning with restricted tools and hands only the approved Markdown to implementation", async (harness) => {
  let issuedWriteToken = "";
  const { input, runtime, children, modelGateway, outbox } = await fixture({
    harness,
    coreMcpServer: { command: process.execPath, args: [] },
    coreToolEnvironmentFor: (_, tokens, mode) => {
      if (mode === "plan") issuedWriteToken = tokens.fileService;
      return {
        LINKSENSE_EDITION: "full",
        LINKSENSE_COLLABORATION_MODE: mode,
        LINKSENSE_FILE_SERVICE_TOKEN: tokens.fileService,
        LINKSENSE_SKILL_CREATOR_TOKEN: tokens.skillCreator,
        LINKSENSE_WEB_SITE_TOKEN: tokens.webSite,
        LINKSENSE_KNOWLEDGE_SERVICE_TOKEN: tokens.knowledge,
      };
    },
  });
  const start = { ...input, collaborationMode: "plan" as const };
  await runtime.beginStartOperation(start);
  await expect(runtime.beginStartOperation(input)).rejects.toBeInstanceOf(StartOperationIdempotencyConflictError);
  const child = await childAt(children, 0);
  const open = child.messages[0];
  if (open?.type !== "open" || !open.coreMcpServer) throw new Error("Missing plan core configuration");
  expect(open.collaborationMode).toBe("plan");
  expect(modelGateway.issueLease).toHaveBeenCalledWith(expect.objectContaining({ toolPolicy: "harness-plan" }));
  const env = open.coreMcpServer.env;
  expect(env.LINKSENSE_COLLABORATION_MODE).toBe("plan");
  expect(env.LINKSENSE_EDITION).toBe("full");
  if (harness === "codex") {
    expect(env.LINKSENSE_CORE_TOOL_CATALOG).toBe("default");
    expect(env.LINKSENSE_FILE_SERVICE_TOKEN).toEqual(expect.any(String));
    expect(env.LINKSENSE_FILE_SERVICE_TOKEN).not.toBe(issuedWriteToken);
    expect(runtime.authorizeCoreToolTurn(input.conversationId, "fileService", env.LINKSENSE_FILE_SERVICE_TOKEN ?? "")).toBeNull();
  } else {
    expect(env).not.toHaveProperty("LINKSENSE_FILE_SERVICE_TOKEN");
    expect(env).not.toHaveProperty("LINKSENSE_SKILL_CREATOR_TOKEN");
  }
  const token = env.LINKSENSE_KNOWLEDGE_SERVICE_TOKEN ?? "";
  expect(runtime.authorizeCoreToolTurn(input.conversationId, "knowledge", token))
    .toMatchObject({ collaborationMode: "plan", turnId: input.projectionTurnId });
  expect(issuedWriteToken).toBeTruthy();
  expect(runtime.authorizeCoreToolTurn(input.conversationId, "fileService", issuedWriteToken)).toBeNull();
  expect(runtime.activeDefaultCoreToolTurnIds(input.conversationId).size).toBe(0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages[1]).toMatchObject({ text: expect.stringContaining("<proposed_plan>") }));
  child.emit({ type: "text", delta: "Draft...\n<proposed_" });
  child.emit({ type: "text", delta: "plan>\n" + planMarkdown + "\n</proposed_plan>" });
  const resumeFrom = { type: "resume-session", harnessId: harness, specificationVersion: harness === "dsh" ? "harness-v1" : "harness-v2", data: {} } as const;
  child.emit({ type: "complete", finishReason: "stop", resumeFrom });
  child.close();
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  expect((await outbox.list(input.conversationId)).map(({ event }) => event)).toMatchObject([
    { eventType: "conversation.message.completed", payload: { text: planMarkdown } },
    { eventType: "conversation.status.changed", payload: { turn_status: "completed" } },
  ]);

  const implementation = { ...input, projectionTurnId: randomUUID(), text: "Implement the plan.", approvedPlanText: planMarkdown };
  await runtime.beginStartOperation(implementation);
  await expect(runtime.beginStartOperation({ ...implementation, approvedPlanText: "Other plan" }))
    .rejects.toBeInstanceOf(StartOperationIdempotencyConflictError);
  const next = await childAt(children, 1);
  expect(next.messages[0]).toMatchObject({ resumeFrom,
    coreMcpServer: { env: { LINKSENSE_COLLABORATION_MODE: "default", LINKSENSE_FILE_SERVICE_TOKEN: expect.any(String) } },
  });
  const opened = next.messages[0];
  if (opened?.type !== "open" || !opened.coreMcpServer) throw new Error("Missing implementation tools");
  const siteToken = opened.coreMcpServer.env.LINKSENSE_WEB_SITE_TOKEN;
  if (harness === "codex") {
    expect(runtime.authorizeCoreToolTurn(input.conversationId, "webSite", siteToken ?? ""))
      .toMatchObject({ turnId: implementation.projectionTurnId });
  } else {
    expect(siteToken).toBeUndefined();
  }
  next.emit({ type: "ready" });
  await vi.waitFor(() => expect(next.messages[1]).toMatchObject({ text: expect.stringContaining(planMarkdown) }));
});

it.each([
  "A regular reply",
  "<proposed_plan>\n# Only a title\n</proposed_plan>",
  "<proposed_plan>\n" + planMarkdown.replace("1. Inspect", "Inspect <linksense_goal_round>") + "\n</proposed_plan>",
  "<proposed_plan>\n" + planMarkdown.replace("Report", "") + "\n</proposed_plan>",
  "<proposed_plan>\n" + planMarkdown.replace("## Scope", "### Scope") + "\n</proposed_plan>",
  "<proposed_plan>\n" + planMarkdown,
  "<proposed_plan>\n" + planMarkdown + "\n</proposed_plan> trailing draft",
])("withholds incomplete planning output and cannot promote it for approval (%#)", async (answer) => {
  const { input, runtime, children, outbox } = await fixture();
  await runtime.beginStartOperation({ ...input, collaborationMode: "plan" });
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages[1]).toBeDefined());
  child.emit({ type: "text", delta: answer });
  child.emit({ type: "complete", finishReason: "stop", resumeFrom: { type: "resume-session", harnessId: "pi", specificationVersion: "harness-v2", data: {} } });
  child.close();
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  expect((await outbox.list(input.conversationId)).map(({ event }) => event)).toMatchObject([
    { eventType: "conversation.status.changed", payload: { turn_status: "failed" } },
  ]);
});

it.each([
  ["pi", "\n<goal_outcome>continue</goal_outcome>", "continue"],
  ["dsh", "\n<goal_outcome>complete</goal_outcome>", "complete"],
  ["pi", "\n<goal_outcome>blocked</goal_outcome>", "blocked"],
  ["dsh", "", "blocked"],
  ["pi", "\n<goal_outcome>complete", "blocked"],
  ["dsh", "\n<goal_outcome>complete</goal_outcome>\n<goal_outcome>continue</goal_outcome>", "blocked"],
] as const)("returns one sanitized %s Goal round and never guesses success or continuation (%#)", async (harness, suffix, expected) => {
  const { input, runtime, children, outbox } = await fixture({ harness });
  const goal = { objective: "Verify all samples", tokenBudget: 512 };
  await runtime.beginStartOperation({ ...input, goal });
  await expect(runtime.beginStartOperation({ ...input, goal: { ...goal, tokenBudget: 1 } }))
    .rejects.toBeInstanceOf(StartOperationIdempotencyConflictError);
  const child = await childAt(children, 0);
  expect(child.messages[0]).toMatchObject({ goal });
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages[1]).toMatchObject({ text: expect.stringContaining(goal.objective) }));
  child.emit({ type: "text", delta: "Result" + suffix.slice(0, 9) });
  if (suffix.length > 9) child.emit({ type: "text", delta: suffix.slice(9) });
  child.emit({ type: "complete", finishReason: "stop", resumeFrom: { type: "resume-session", harnessId: harness, specificationVersion: harness === "dsh" ? "harness-v1" : "harness-v2", data: {} } });
  child.close();
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  expect((await outbox.list(input.conversationId)).map(({ event }) => event)).toMatchObject([
    { eventType: "conversation.message.completed", payload: { text: "Result" } },
    { eventType: "conversation.status.changed", payload: { turn_status: "completed", goal_outcome: expected } },
  ]);
  expect(children).toHaveLength(1);
});

it.each([
  ["pi", "", "blocked"],
  ["dsh", "\n<goal_outcome>complete</goal_outcome>", "complete"],
] as const)("keeps the required internal status separate from an exact %s Goal reply without retrying", async (harness, suffix, expected) => {
  const { input, runtime, children, outbox } = await fixture({ harness });
  const reply = "检查确认完成";
  const objective = `检查成功后只回复${reply}`;
  await runtime.beginStartOperation({ ...input, text: objective, goal: { objective } });
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages[1]?.type).toBe("prompt"));
  const prompt = child.messages[1];
  if (prompt?.type !== "prompt") throw new Error("Missing Goal prompt");
  expect(prompt.text).toContain("exact output");
  expect(prompt.text).toContain("never shown to the user");
  expect(prompt.text).toContain("\nREADY\n<goal_outcome>complete</goal_outcome>\n");
  child.emit({ type: "text", delta: reply + suffix });
  child.emit({ type: "complete", finishReason: "stop", resumeFrom: {
    type: "resume-session", harnessId: harness, specificationVersion: harness === "dsh" ? "harness-v1" : "harness-v2", data: {},
  } });
  child.close();
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  expect((await outbox.list(input.conversationId)).map(({ event }) => event)).toMatchObject([
    { eventType: "conversation.message.completed", payload: { text: reply } },
    { eventType: "conversation.status.changed", payload: { turn_status: "completed", goal_outcome: expected } },
  ]);
  expect(child.messages.map(({ type }) => type)).toEqual(["open", "prompt"]);
  expect(children).toHaveLength(1);
});

it.each(["codex", "pi", "dsh", "claude", "ai-sdk"] as const)(
  "saves an exhausted %s turn and resumes its exact checkpoint only on a follow-up", async harness => {
    const { input, runtime, children, outbox, createRuntime } = await fixture({ harness });
    await runtime.beginStartOperation(input);
    const child = await childAt(children, 0);
    child.emit({ type: "ready" });
    await vi.waitFor(() => expect(child.messages[1]?.type).toBe("prompt"));
    const finishReason = harness === "dsh" ? "max-tokens" : "length";
    const resumeFrom = { type: "resume-session", harnessId: harness, specificationVersion: harness === "dsh" ? "harness-v1" : "harness-v2", data: { round: 1 } } as const;
    child.emit({ type: "text", delta: "Partial answer" });
    child.emit({ type: "complete", finishReason, resumeFrom });
    child.close();
    await vi.waitFor(() => expect(runtime.size).toBe(0));
    const batch = await outbox.list(input.conversationId);
    expect(batch.slice(-2).map(e => e.event)).toMatchObject([
      { eventType: "conversation.message.completed", payload: { text: "Partial answer", partial: true } },
      { eventType: "conversation.status.changed", payload: {
        turn_status: "failed", error_code: "AI_HARNESS_OUTPUT_LIMIT", finish_reason: finishReason, can_continue: true,
      } },
    ]);
    await outbox.removeBatch(batch);
    await runtime.closeAll();
    expect(children).toHaveLength(1);
    const restarted = createRuntime();
    await restarted.beginStartOperation({ ...input, text: "Continue", projectionTurnId: randomUUID() });
    const next = await childAt(children, 1);
    expect(next.messages[0]).toMatchObject({ resumeFrom });
    next.emit({ type: "ready" });
    await vi.waitFor(() => expect(next.messages[1]?.type).toBe("prompt"));
    next.emit({ type: "text", delta: "Rest." });
    next.emit({ type: "complete", finishReason: "stop", resumeFrom });
    next.close();
    await vi.waitFor(() => expect(restarted.size).toBe(0));
    expect((await outbox.list(input.conversationId)).at(-1)?.event).toMatchObject({ payload: { turn_status: "completed" } });
  });

it.each(["length", "stop"] as const)("never calls a reasoning-only %s turn successful", async finishReason => {
  const { input, runtime, children, outbox } = await fixture({ harness: "pi" });
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages[1]?.type).toBe("prompt"));
  child.emit({ type: "reasoning", delta: "Reasoning only", id: "r" });
  child.emit({ type: "complete", finishReason, resumeFrom: { type: "resume-session", harnessId: "pi", specificationVersion: "harness-v2", data: {} } });
  child.close();
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  const batch = await outbox.list(input.conversationId);
  expect(batch.at(-1)?.event).toMatchObject({ payload: {
    turn_status: "failed", error_code: finishReason === "stop" ? "AI_HARNESS_NO_OUTPUT" : "AI_HARNESS_OUTPUT_LIMIT",
  } });
  expect(batch.some(e => "eventType" in e.event && e.event.eventType === "conversation.message.completed")).toBe(false);
});

it.each(["pi", "dsh", "claude"] as const)("starts a %s Goal continuation immediately after terminal enqueue and reuses its durable checkpoint once", async (harness) => {
  const { input, runtime, children, sink, createRuntime } = await fixture({ harness });
  const first = { ...input, goal: { objective: "Verify both samples" } };
  const next = { ...first, text: "Continue", projectionTurnId: randomUUID() };
  const accepted = deferred<ReturnType<HarnessRuntime["beginStartOperation"]>>();
  const append = sink.publishBatch;
  sink.publishBatch = async (conversationId, events) => {
    await append(conversationId, events);
    if (events.some(event => event.turnId === first.projectionTurnId &&
      event.eventType === "conversation.status.changed" && event.payload.goal_outcome === "continue")) {
      accepted.resolve(runtime.beginStartOperation(next));
    }
  };
  await runtime.beginStartOperation(first);
  for (const [index, outcome] of ["continue", "complete"].entries()) {
    const child = await childAt(children, index);
    if (index) expect(child.messages[0]).toMatchObject({ resumeFrom: { data: { round: index } } });
    child.emit({ type: "ready" });
    await vi.waitFor(() => expect(child.messages[1]?.type).toBe("prompt"));
    child.emit({ type: "text", delta: `Result\n<goal_outcome>${outcome}</goal_outcome>` });
    child.emit({ type: "complete", finishReason: "stop", resumeFrom: {
      type: "resume-session", harnessId: harness, specificationVersion: harness === "dsh" ? "harness-v1" : "harness-v2", data: { round: index + 1 },
    } });
    child.close();
    if (!index) await expect(accepted.promise).resolves.toMatchObject({ status: "starting" });
  }
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  await runtime.closeAll();
  const restarted = createRuntime();
  await expect(restarted.beginStartOperation(next)).resolves.toMatchObject({ status: "succeeded" });
  expect(children).toHaveLength(2);
  await restarted.beginStartOperation({ ...input, projectionTurnId: randomUUID() });
  const followUp = await childAt(children, 2);
  expect(followUp.messages[0]).toMatchObject({ resumeFrom: { data: { round: 2 } } });
  expect(followUp.messages[0]).not.toHaveProperty("goal");
});

it.each(["interrupt", "tool", "failed"] as const)("discards a Goal marker before a terminal failure or another tool (%s)", async (ending) => {
  const { input, runtime, children, outbox } = await fixture();
  await runtime.beginStartOperation({ ...input, goal: { objective: "Verify samples" } });
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages[1]?.type).toBe("prompt"));
  child.emit({ type: "text", delta: "Premature result\n<goal_outcome>continue</goal_outcome>" });
  if (ending === "interrupt") await runtime.interruptStartOperation(input);
  else {
    if (ending === "tool") {
      child.emit({ type: "tool", status: "started", kind: "read", toolCallId: "tool-1" });
      child.emit({ type: "complete", finishReason: "stop", resumeFrom: {
        type: "resume-session", harnessId: "pi", specificationVersion: "harness-v2", data: {},
      } });
    } else child.emit({ type: "failed" });
    child.close();
  }
  await vi.waitFor(() => expect(runtime.size).toBe(0));
  const events = (await outbox.list(input.conversationId)).map(({ event }) => event);
  expect(events.some(event => "harness" in event && event.eventType.startsWith("conversation.message."))).toBe(false);
  expect(events.at(-1)).toMatchObject({
    eventType: "conversation.status.changed",
    payload: { turn_status: ending === "interrupt" ? "interrupted" : "failed" },
  });
  expect(events.at(-1)).not.toHaveProperty("payload.goal_outcome");
});

it("blocks interactive form requests in automated turns even with a valid service token", async () => {
  const { input, runtime, children } = await fixture({
    harness: "codex",
    coreMcpServer: { command: "node", args: [] },
    coreToolEnvironmentFor: (_, tokens) => ({ LINKSENSE_FORM_SERVICE_TOKEN: tokens.interactiveForm }),
  });
  await runtime.beginStartOperation({ ...input, automationExecution: true });
  const child = await childAt(children, 0);
  const open = child.messages[0];
  if (open?.type !== "open" || !open.coreMcpServer) throw new Error("missing core MCP configuration");
  expect(open.coreMcpServer.env.LINKSENSE_AUTOMATION_EXECUTION).toBe("true");
  const token = open.coreMcpServer.env.LINKSENSE_FORM_SERVICE_TOKEN;
  if (!token) throw new Error("missing form credential");
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages.at(-1)?.type).toBe("prompt"));
  await expect(runtime.requestUserForm(input.conversationId, token, {
    message: "Choose scope",
    requestedSchema: conversationFormRequestedSchema.parse({
      type: "object", properties: { scope: { type: "string", enum: ["small", "full"] } }, required: ["scope"],
    }),
    uiHints: {},
    responseSemantics: { kind: "input" },
    waitingPolicy: { kind: "required" },
  }, AbortSignal.timeout(1_000))).rejects.toMatchObject({ code: "INTERACTIVE_FORM_FORBIDDEN" });
});

it("bridges request_user_form through the projected Harness V2 turn", async () => {
  let tokens: CoreToolTokens | undefined;
  const { input, runtime, children, outbox } = await fixture({
    harness: "codex",
    coreMcpServer: { command: "node", args: [] },
    coreToolEnvironmentFor: (_conversationId, issued) => {
      tokens = issued;
      return {
        LINKSENSE_FORM_SERVICE_ENDPOINT: "http://127.0.0.1/mcp-interactive-form/request",
        LINKSENSE_FORM_SERVICE_TOKEN: issued.interactiveForm,
      };
    },
  });
  await runtime.beginStartOperation(input);
  const child = await childAt(children, 0);
  child.emit({ type: "ready" });
  await vi.waitFor(() => expect(child.messages.at(-1)?.type).toBe("prompt"));
  await vi.waitFor(() => expect(tokens).toBeDefined());
  const requestedSchema = conversationFormRequestedSchema.parse({
    type: "object",
    properties: { scope: { type: "string", enum: ["small", "full"] } },
    required: ["scope"],
  });
  const form = {
    message: "Choose scope",
    requestedSchema,
    uiHints: {},
    responseSemantics: { kind: "input" as const },
    waitingPolicy: { kind: "required" as const },
  };
  await expect(runtime.requestUserForm(input.conversationId, "invalid-token", form))
    .rejects.toMatchObject({ code: "INTERACTIVE_FORM_FORBIDDEN" });
  const pending = runtime.requestUserForm(input.conversationId, tokens!.interactiveForm, form);
  let formEvent: Extract<RunnerHarnessTurnEvent, { eventType: "linksense/form/request" }> | undefined;
  await vi.waitFor(async () => {
    const events = (await outbox.list(input.conversationId)).map(({ event }) => event);
    formEvent = events.find(
      (event): event is Extract<RunnerHarnessTurnEvent, { eventType: "linksense/form/request" }> =>
        "harness" in event && event.eventType === "linksense/form/request",
    );
    expect(formEvent).toBeDefined();
  });
  expect(formEvent).toMatchObject({
    harness: "codex",
    turnId: input.projectionTurnId,
    runtimeGeneration: input.expectedRuntimeGeneration,
    visibility: "user_visible",
    payload: {
      serverName: "linksense_core",
      message: "Choose scope",
      requestedSchema,
      waitingPolicy: { kind: "required" },
      autoResolutionMs: null,
    },
  });
  await expect(runtime.respondUserInputRequest({
    conversationId: input.conversationId,
    ownerId: input.ownerId,
    requestId: formEvent!.payload.requestId,
    turnId: input.projectionTurnId,
    itemId: formEvent!.payload.itemId,
    response: { action: "accept", content: { scope: "full" } },
  })).resolves.toEqual({ accepted: true });
  await expect(pending).resolves.toEqual({ action: "accept", content: { scope: "full" } });
  await expect(runtime.respondUserInputRequest({
    conversationId: input.conversationId,
    ownerId: input.ownerId,
    requestId: formEvent!.payload.requestId,
    turnId: input.projectionTurnId,
    itemId: formEvent!.payload.itemId,
    response: { action: "accept", content: { scope: "full" } },
  })).rejects.toMatchObject({ name: "UserInputRequestUnavailableError" });
});

it.each(["stdio", "streamable_http"] as const)(
  "ignores pre-catalog personal %s MCP inputs without exposing credentials to the harness child",
  async (transport) => {
    const { input, runtime, children } = await fixture({
      coreMcpServer: { command: "node", args: [] },
      coreToolEnvironmentFor: () => ({ LINKSENSE_CURRENT_USER_ENDPOINT: "http://127.0.0.1:4010/" }),
    });
    const source = (transport === "stdio" ? "LINKSENSE_MCP_STDIO_" : "LINKSENSE_MCP_CREDENTIAL_") + "A".repeat(32);
    const id = randomUUID();
    const server: RuntimeMcpServer = {
      id,
      serverKey: "user_" + id.replaceAll("-", ""),
      name: "Old personal MCP server",
      revision: "1",
      startupTimeoutSeconds: 5,
      toolTimeoutSeconds: 10,
      ...(transport === "stdio"
        ? { transport, command: "node", args: [], environmentVariables: [{ name: "SMOKE_TOKEN", source }] }
        : { transport, url: "https://mcp.example.test/mcp", credential: { type: "bearer", source } }),
    };
    const legacyInput = { ...input, mcpServers: [server], environment: { [source]: "synthetic-mcp-secret" } };

    await runtime.beginStartOperation(legacyInput);

    const child = await childAt(children, 0);
    const open = child.messages[0];
    expect(open).toMatchObject({ type: "open", coreMcpServer: { command: "node" } });
    expect(open).not.toHaveProperty("mcpServers");
    expect(open).not.toHaveProperty("coreMcpServer.env.LINKSENSE_CAPABILITY_TOKEN");
    const openFrame = { ...open, gatewayToken: "a".repeat(43) };
    expect(harnessChildInputSchema.safeParse(openFrame).success).toBe(true);
    expect(harnessChildInputSchema.safeParse({ ...openFrame, mcpServers: {} }).success).toBe(false);
    child.emit({ type: "ready" });
    await vi.waitFor(() => expect(child.messages.at(-1)).toMatchObject({ type: "prompt", text: input.text }));
    expect(JSON.stringify(child.messages)).not.toMatch(/synthetic-mcp-secret|Old personal MCP server|mcp\.example\.test/);
    child.close(0);
    await vi.waitFor(() => expect(runtime.size).toBe(0));
  },
);

it("revalidates durable attachments under the Worker home when preparing and recovering a turn", async () => {
  const workspacePath = join("projects", randomUUID());
  const { input, runtime, workspaceManager } = await fixture({
    workspacePath,
    coreToolEnvironmentFor: () => ({}),
  });
  const { home } = workspaceManager.pathsFor(input.conversationId);
  const directory = join(home, "workspace/attachments");
  await mkdir(directory, { recursive: true });
  const shared = join(directory, "shared.txt");
  const linked = join(directory, "linked");
  await writeFile(shared, "notes");
  await symlink(shared, linked);
  const prepare = (name: string) => runtime.prepareDurableTurn({
    ...input,
    collaborationMode: "default",
    attachments: [{ homeRelativePath: join("workspace/attachments", name), filename: name }],
  });
  await expect(prepare("linked")).rejects.toThrow(/attachment/u);
  const prepared = await prepare("shared.txt");
  const expected = await realpath(shared);
  expect(prepared.readableAttachmentPaths).toEqual([expected]);
  const recover = (file: string) => runtime.recoverDurableTurn({ ...input, readableAttachmentPaths: [file] });
  await expect(recover(expected)).resolves.toMatchObject({ workspacePath });
  await expect(recover(linked)).rejects.toThrow(/attachment/u);
  await expect(recover(join(home, "../other-owner/private"))).rejects.toThrow(/attachment/u);
  await link(shared, join(directory, "alias"));
  await expect(recover(expected)).rejects.toThrow(/attachment/u);
  await expect(runtime.releaseDurableTurn(input.conversationId, input.projectionTurnId)).resolves.toBe(true);
});

it("checks the Worker Codex version before granting durable prepare or recovery", async ({ onTestFinished }) => {
  const { input, workspaceManager, modelGateway, sink } = await fixture();
  const failure = new Error("Codex version mismatch");
  const verify = vi.spyOn(codexVersion, "assertCodexRuntimeVersion").mockRejectedValue(failure);
  onTestFinished(() => { verify.mockRestore(); });
  const processIdentity = { uid: 1001, gid: 1000 };
  const reserveProcessSlot = vi.fn(async () => async () => undefined);
  const runtime = new HarnessRuntime({
    harness: "codex", codexBin: process.execPath, processIdentity, dshBootstrapDirectory: "/unused",
    processLimit: 1, reserveProcessSlot, workspaceManager, modelGateway, eventSink: sink,
    runtimeEnvironmentForOwner: async () => { throw new Error("unexpected user shell"); },
    coreToolEnvironmentFor: () => ({}),
    logger: pino({ enabled: false }),
  });
  cleanup.push(() => runtime.closeAll());
  await expect(runtime.prepareDurableTurn(input)).rejects.toBe(failure);
  await expect(runtime.recoverDurableTurn({ ...input, readableAttachmentPaths: [] })).rejects.toBe(failure);
  expect(verify).toHaveBeenCalledTimes(2);
  for (const [request] of verify.mock.calls) {
    expect(request).toMatchObject({
      command: process.execPath, processIdentity,
      environment: { HOME: await realpath(workspaceManager.pathsFor(input.conversationId).home), PATH: expect.any(String) },
    });
    expect(request.environment).not.toHaveProperty("LINKSENSE_RUNNER_SHARED_SECRET");
  }
  expect(reserveProcessSlot).not.toHaveBeenCalled();
  expect(runtime.durableCoreToolEnvironment(input.conversationId, input.projectionTurnId)).toBeNull();
  expect(runtime.size).toBe(0);
});

it("declares the complete durable Codex Plan catalog without granting write access", async ({ onTestFinished }) => {
  const verify = vi.spyOn(codexVersion, "assertCodexRuntimeVersion").mockResolvedValue("fixture");
  onTestFinished(() => { verify.mockRestore(); });
  const { input, runtime } = await fixture({
    harness: "codex",
    coreToolEnvironmentFor: (conversationId, tokens, collaborationMode) => coreToolEnvironment({
      conversationId, tokens, collaborationMode, knowledgeSearchTimeoutMs: 1_000,
      endpoints: coreToolEndpoints({ conversationId, runnerOrigin: "http://127.0.0.1:1" }),
    }),
  });
  await runtime.prepareDurableTurn({ ...input, collaborationMode: "plan" });
  const environment = runtime.durableCoreToolEnvironment(input.conversationId, input.projectionTurnId);
  if (!environment) throw new Error("missing durable Plan tools");
  const server = createCoreServiceServer(environment, { workspaceRoot: process.cwd(), includeDefaultCatalog: true });
  const client = new Client({ name: "durable-plan", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const names = (await client.listTools()).tools.map(tool => tool.name);
    expect(names).toEqual(expect.arrayContaining(["get_current_user_info", "register_artifact", "unpublish_site"]));
    expect(names).toContain("request_user_form");
    expect(names.some(name => name.includes("organization_memory"))).toBe(false);
    await expect(client.callTool({ name: "request_user_form", arguments: {} })).rejects.toThrow("unavailable");
    await expect(client.callTool({ name: "unpublish_site", arguments: {} })).rejects.toThrow("unavailable");
    expect(runtime.authorizeCoreToolTurn(input.conversationId, "fileService", environment.LINKSENSE_FILE_SERVICE_TOKEN ?? "")).toBeNull();
    expect(runtime.authorizeCoreToolTurn(input.conversationId, "webSite", environment.LINKSENSE_WEB_SITE_TOKEN ?? "")).toBeNull();
    expect(runtime.authorizeCoreToolTurn(input.conversationId, "currentUser", environment.LINKSENSE_CURRENT_USER_TOKEN ?? ""))
      .toMatchObject({ turnId: input.projectionTurnId, collaborationMode: "plan" });
  } finally {
    await client.close();
    await server.close();
  }
});

it.each(["codex", "pi", "claude", "ai-sdk"] as const)(
  "enforces %s public-site permissions when preparing and recovering durable MCP grants",
  async harness => {
    const verify = vi.spyOn(codexVersion, "assertCodexRuntimeVersion").mockResolvedValue("fixture");
    cleanup.push(async () => { verify.mockRestore(); });
    let siteToken = "";
    let currentMode: "default" | "plan" = "default";
    const { input, runtime } = await fixture({
      harness,
      coreToolEnvironmentFor: (_conversationId, tokens, mode) => {
        if (mode === currentMode) siteToken = tokens.webSite;
        return {
          LINKSENSE_CURRENT_USER_TOKEN: tokens.currentUser,
          LINKSENSE_WEB_SITE_ENDPOINT: "http://mcp/site",
          LINKSENSE_WEB_SITE_TOKEN: tokens.webSite,
        };
      },
    });
    const { conversationId, projectionTurnId } = input;
    for (const collaborationMode of ["default", "plan"] as const) {
      currentMode = collaborationMode;
      const turn = { ...input, collaborationMode };
      const canPublish = harness === "codex" && collaborationMode === "default";
      const checkGrant = () => {
        const environment = runtime.durableCoreToolEnvironment(conversationId, projectionTurnId);
        expect(environment?.LINKSENSE_CURRENT_USER_TOKEN).toBeTruthy();
        expect(siteToken).toBeTruthy();
        const authorization = runtime.authorizeCoreToolTurn(conversationId, "webSite", siteToken);
        if (canPublish) {
          expect(environment).toMatchObject({
            LINKSENSE_WEB_SITE_ENDPOINT: "http://mcp/site",
            LINKSENSE_WEB_SITE_TOKEN: siteToken,
          });
          expect(authorization).toMatchObject({ turnId: projectionTurnId, collaborationMode });
        } else if (harness === "codex") {
          expect(environment?.LINKSENSE_WEB_SITE_TOKEN).not.toBe(siteToken);
          expect(authorization).toBeNull();
        } else {
          expect(environment).not.toHaveProperty("LINKSENSE_WEB_SITE_ENDPOINT");
          expect(environment).not.toHaveProperty("LINKSENSE_WEB_SITE_TOKEN");
          expect(authorization).toBeNull();
        }
      };
      const prepared = await runtime.prepareDurableTurn(turn);
      checkGrant();
      const previous = siteToken;
      await runtime.recoverDurableTurn({ ...turn, readableAttachmentPaths: prepared.readableAttachmentPaths });
      checkGrant();
      expect(siteToken).not.toBe(previous);
      expect(runtime.authorizeCoreToolTurn(conversationId, "webSite", previous)).toBeNull();
      await runtime.releaseDurableTurn(conversationId, projectionTurnId);
      expect(runtime.authorizeCoreToolTurn(conversationId, "webSite", siteToken)).toBeNull();
    }
    expect(verify).toHaveBeenCalledTimes(harness === "codex" ? 4 : 0);
  },
);

it.each(["default", "plan"] as const)("uses the new memory grant on every durable %s turn and retains it on recovery", async (collaborationMode) => {
  const { input, runtime } = await fixture({
    coreToolEnvironmentFor: (conversationId, tokens, collaborationMode, organizationMemoryEnabled) => coreToolEnvironment({
      conversationId, tokens, collaborationMode, organizationMemoryEnabled, knowledgeSearchTimeoutMs: 1_000,
      endpoints: coreToolEndpoints({ conversationId, runnerOrigin: "http://127.0.0.1:1" }),
    }),
  });
  for (const enabled of [false, true, false, true]) {
    const turn = { ...input, projectionTurnId: randomUUID(), collaborationMode, organizationMemoryEnabled: enabled };
    const prepared = await runtime.prepareDurableTurn(turn);
    expect(prepared.promptText.includes("get_full_organization_memory")).toBe(enabled);
    expect(prepared.promptInitialText.includes("get_full_organization_memory")).toBe(enabled);
    await runtime.recoverDurableTurn({ ...turn, readableAttachmentPaths: prepared.readableAttachmentPaths });
    const env = runtime.durableCoreToolEnvironment(turn.conversationId, turn.projectionTurnId);
    expect(env?.LINKSENSE_ORGANIZATION_MEMORY_ENABLED).toBe(String(enabled));
    const auth = runtime.authorizeCoreToolTurn(turn.conversationId, "currentUser", env?.LINKSENSE_CURRENT_USER_TOKEN ?? "");
    expect(auth?.organizationMemoryEnabled).toBe(enabled);
    await runtime.releaseDurableTurn(turn.conversationId, turn.projectionTurnId);
  }
});

it("discovers priority servers before slow optional services and stays inside the start request deadline", async () => {
  const { input, runtime } = await fixture({ coreToolEnvironmentFor: () => ({}) });
  const plugins = Array.from({ length: 6 }, (_, i) => ({
    id: randomUUID(), type: "plugin" as const, name: "provider-" + i, revision: "1",
  }));
  const selected = plugins.at(-1)!;
  const catalog = vi.spyOn(capabilityCatalog, "openHarnessCapabilityCatalog").mockResolvedValue({
    skills: [], readSkill: async () => "", release: async () => undefined,
    servers: plugins.map(({ id, name }) => ({ name, capabilityId: id, root: tmpdir(), server: {} })),
  });
  const deadline = new AbortController();
  const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const close = vi.fn(async () => undefined);
  const client = vi.spyOn(mcpClient, "openCapabilityMcpClient").mockImplementation(async ({ signal }) => {
    if (client.mock.calls.length === 1) {
      return { tools: [{ name: "read", inputSchema: { type: "object" } }], call: async () => ({ content: [] }), close };
    }
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  cleanup.push(async () => { deadline.abort(); timer.mockRestore(); catalog.mockRestore(); client.mockRestore(); });
  const preparing = runtime.prepareDurableTurn({
    ...input, capabilityRuntime: {
      capabilities: plugins, capabilityGeneration: "a".repeat(64), mcpGeneration: "b".repeat(64),
      mcpServers: [], applicationScoped: false, environment: {}, priorityCapabilityIds: [selected.id],
    },
  });
  await vi.waitFor(() => expect(client.mock.calls.length).toBeGreaterThan(1));
  deadline.abort();
  const prepared = await preparing;
  expect(prepared.availableCapabilityIds).toEqual([selected.id]);
  expect(prepared.promptText).toContain('"available":false');
  expect(timer.mock.calls.some(([ms]) => ms > 0 && ms < 15_000)).toBe(true);
  await runtime.releaseDurableTurn(input.conversationId, input.projectionTurnId);
  expect(close).toHaveBeenCalledOnce();
});

it("accepts reordered MCP schema keys on recovery but detects an actual tool change", async () => {
  const { runtime, input } = await fixture({ coreToolEnvironmentFor: () => ({}) });
  const plugin = { id: randomUUID(), type: "plugin" as const, name: "reports", revision: "1" };
  const catalog = vi.spyOn(capabilityCatalog, "openHarnessCapabilityCatalog").mockResolvedValue({
    skills: [], readSkill: async () => "", release: async () => undefined,
    servers: [{ name: "docs", capabilityId: plugin.id, root: tmpdir(), server: {} }],
  });
  const title = { type: "string" };
  const count = { type: "number" };
  const client = vi.spyOn(mcpClient, "openCapabilityMcpClient").mockImplementation(async () => ({
    tools: [{ name: "read", inputSchema: { type: "object", properties: client.mock.calls.length === 1
      ? { title, count } : { count, title } } }],
    call: async () => ({ content: [] }), close: async () => undefined,
  }));
  cleanup.push(async () => { catalog.mockRestore(); client.mockRestore(); });
  const turn = {
    ...input, readableAttachmentPaths: [], capabilityRuntime: {
      capabilities: [plugin], capabilityGeneration: "a".repeat(64), mcpGeneration: "b".repeat(64),
      mcpServers: [], applicationScoped: false, environment: {}, priorityCapabilityIds: [],
    },
  };
  const original = await runtime.prepareDurableTurn(turn);
  expect(original.availableCapabilityIds).toEqual([plugin.id]);
  expect((await runtime.recoverDurableTurn(turn)).capabilityDigest).toBe(original.capabilityDigest);
  count.type = "string";
  expect((await runtime.recoverDurableTurn(turn)).capabilityDigest).not.toBe(original.capabilityDigest);
});

it("binds discovery to the verified snapshot and rotates access on durable recovery", async () => {
  const { runtime, input } = await fixture({
    coreToolEnvironmentFor: (conversationId, tokens) => ({
      LINKSENSE_CURRENT_USER_ENDPOINT: "http://worker.test/mcp-current-user/" + conversationId + "/",
      LINKSENSE_CONNECTION_TOKEN: tokens.connection,
      LINKSENSE_CONNECTION_ENDPOINT: "http://worker.test/connection",
    }),
  });
  const { conversationId, projectionTurnId } = input;
  const release = vi.fn(async () => undefined);
  const id = randomUUID();
  const catalog = vi.spyOn(capabilityCatalog, "openHarnessCapabilityCatalog").mockResolvedValue({
    skills: [{ name: "summary", description: "Generate a summary", capabilityId: id }],
    servers: [], readSkill: async () => "Fixture instructions", release,
  });
  cleanup.push(async () => { catalog.mockRestore(); });
  const turn = {
    ...input, readableAttachmentPaths: [], prioritySkills: [{ id, name: "summary" }],
    capabilityRuntime: {
      capabilities: [{ id, type: "skill" as const, name: "summary", revision: "1" }],
      capabilityGeneration: "a".repeat(64), mcpGeneration: "b".repeat(64), mcpServers: [],
      applicationScoped: false, environment: {}, priorityCapabilityIds: [id],
    },
  };
  const environment = () => runtime.durableCoreToolEnvironment(conversationId, projectionTurnId);
  const execute = (token: string, task = conversationId) => runtime.executeCapability(
    task, token, { name: "read_capability_skill", input: { name: "summary" } }, new AbortController().signal,
  );
  const prepared = await runtime.prepareDurableTurn(turn);
  expect(prepared.promptText).toContain('"priority":true');
  expect(prepared.promptText).toContain("Fixture instructions");
  expect(prepared.availableCapabilityIds).toEqual([id]);
  const token = z.string().parse(environment()?.LINKSENSE_CAPABILITY_TOKEN);
  expect(environment()).not.toHaveProperty("LINKSENSE_CONNECTION_TOKEN");
  await expect(execute(token)).resolves.toMatchObject({ content: [{ text: "Fixture instructions" }] });
  await expect(execute(token, randomUUID())).resolves.toBeNull();
  await expect(execute("invalid")).resolves.toBeNull();
  const recovered = await runtime.recoverDurableTurn(turn);
  expect(recovered.capabilityDigest).toBe(prepared.capabilityDigest);
  await expect(execute(token)).resolves.toBeNull();
  const renewed = z.string().parse(environment()?.LINKSENSE_CAPABILITY_TOKEN);
  await expect(execute(renewed)).resolves.toMatchObject({ content: [{ text: "Fixture instructions" }] });
  catalog.mockRejectedValueOnce(new Error("revoked"));
  await expect(runtime.recoverDurableTurn(turn)).rejects.toThrow();
  await expect(execute(renewed)).resolves.toBeNull();
  expect(environment()).toBeNull();
  expect(runtime.size).toBe(0);
  expect(release).toHaveBeenCalledTimes(2);
  await expect(runtime.prepareDurableTurn({ ...turn, text: "t".repeat(maxHarnessTextCharacters - 10) })).rejects.toThrow();
  expect(runtime.size).toBe(0);
  expect(release).toHaveBeenCalledTimes(3);
});

it("prepares durable turns with scoped core-tool credentials and releases them", async () => {
  const seen: { mode: string; token: string | undefined }[] = [];
  const { runtime, input, workspaceManager } = await fixture({
    coreToolEnvironmentFor: (conversationId, tokens, mode) => {
      seen.push({ mode, token: tokens.currentUser });
      return {
        LINKSENSE_CONVERSATION_ID: conversationId,
        LINKSENSE_CURRENT_USER_ENDPOINT: "http://mcp/current-user",
        LINKSENSE_CURRENT_USER_TOKEN: tokens.currentUser,
        UNLISTED_WRITE_ENDPOINT: "http://mcp/write",
      };
    },
  });
  const prepared = await runtime.prepareDurableTurn({ ...input, collaborationMode: "default" });
  expect(prepared.workspacePath).toBe("workspace");
  expect(prepared.workspaceDirectory).toBe(await realpath(workspaceManager.pathsFor(input.conversationId).workspace));
  expect(prepared.promptText).toContain("Test prompt");
  expect(runtime.size).toBe(1);
  const environment = runtime.durableCoreToolEnvironment(input.conversationId, input.projectionTurnId);
  expect(seen[0]).toMatchObject({ mode: "default", token: expect.any(String) });
  expect(environment).toMatchObject({
    LINKSENSE_CONVERSATION_ID: input.conversationId,
    LINKSENSE_COLLABORATION_MODE: "default",
    LINKSENSE_CORE_TOOL_PROFILE: "harness",
    LINKSENSE_CORE_TOOL_WORKSPACE_PATH: "workspace",
    LINKSENSE_CURRENT_USER_ENDPOINT: "http://mcp/current-user",
  });
  expect(environment).toHaveProperty("LINKSENSE_CURRENT_USER_TOKEN");
  await expect(runtime.releaseDurableTurn(input.conversationId, input.projectionTurnId)).resolves.toBe(true);
  expect(runtime.size).toBe(0);
  expect(runtime.durableCoreToolEnvironment(input.conversationId, input.projectionTurnId)).toBeNull();

  const plannedTurnId = randomUUID();
  await runtime.prepareDurableTurn({
    ...input,
    projectionTurnId: plannedTurnId,
    collaborationMode: "plan",
  });
  const planEnvironment = runtime.durableCoreToolEnvironment(input.conversationId, plannedTurnId);
  expect(planEnvironment).toMatchObject({
    LINKSENSE_COLLABORATION_MODE: "plan",
    LINKSENSE_CORE_TOOL_PROFILE: "harness",
    LINKSENSE_CURRENT_USER_ENDPOINT: "http://mcp/current-user",
  });
  expect(planEnvironment).not.toHaveProperty("UNLISTED_WRITE_ENDPOINT");
  expect(seen[1]).toMatchObject({ mode: "plan", token: expect.any(String) });
  await expect(runtime.releaseDurableTurn(input.conversationId, plannedTurnId)).resolves.toBe(true);
});

it("shares a one-turn limit between concurrent durable preparations and releases each reservation once", async () => {
  const releaseProcessSlot = vi.fn(async () => undefined);
  const reserveProcessSlot = vi.fn(async () => releaseProcessSlot);
  const { runtime, input, workspaceManager } = await fixture({ processLimit: 2, reserveProcessSlot });
  const secondConversationId = randomUUID();
  workspaceManager.bindOwner(secondConversationId, input.ownerId);
  const second = {
    ...input,
    conversationId: secondConversationId,
    projectionTurnId: randomUUID(),
    expectedRuntimeGeneration: (await workspaceManager.ensureConversation(secondConversationId)).runtimeGeneration,
  };
  const results = await Promise.allSettled([
    runtime.prepareDurableTurn(input),
    runtime.prepareDurableTurn(second),
  ]);
  expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
  const active = results[0].status === "fulfilled" ? input : second;
  const waiting = active === input ? second : input;
  await runtime.prepareDurableTurn(active);
  expect(reserveProcessSlot).toHaveBeenCalledExactlyOnceWith(1);
  expect(releaseProcessSlot).not.toHaveBeenCalled();

  await expect(runtime.releaseDurableTurn(active.conversationId, active.projectionTurnId)).resolves.toBe(true);
  expect(releaseProcessSlot).toHaveBeenCalledOnce();
  await runtime.prepareDurableTurn(waiting);
  await runtime.closeAll();
  expect(reserveProcessSlot).toHaveBeenCalledTimes(2);
  expect(releaseProcessSlot).toHaveBeenCalledTimes(2);
  expect(runtime.size).toBe(0);
});

it("recovers the persisted workspace and fresh Plan tool authorization on a replacement Worker", async () => {
  const workspacePath = `projects/${randomUUID()}`;
  const releaseProcessSlot = vi.fn(async () => undefined);
  const reserveProcessSlot = vi.fn(async () => releaseProcessSlot);
  const { runtime, input, workspaceManager, children, root, createRuntime } = await fixture({
    workspacePath,
    reserveProcessSlot,
    coreToolEnvironmentFor: (_conversationId, tokens) => ({
      LINKSENSE_CURRENT_USER_TOKEN: tokens.currentUser,
      UNLISTED_WRITE_ENDPOINT: "http://mcp/write",
    }),
  });
  const plan = { ...input, collaborationMode: "plan" as const, readableAttachmentPaths: [] };
  await runtime.prepareDurableTurn(plan, workspacePath);
  const originalToken = runtime.durableCoreToolEnvironment(input.conversationId, input.projectionTurnId)?.LINKSENSE_CURRENT_USER_TOKEN;
  expect(originalToken).toEqual(expect.any(String));
  await runtime.closeAll();

  const replacement = createRuntime(new WorkspaceManager(root));
  await expect(replacement.recoverDurableTurn({ ...plan, expectedRuntimeGeneration: randomUUID() }, workspacePath))
    .rejects.toBeInstanceOf(StartOperationRuntimeGenerationMismatchError);
  await expect(replacement.recoverDurableTurn(plan, "workspace"))
    .rejects.toBeInstanceOf(StartOperationIdempotencyConflictError);
  const workspaceDirectory = workspaceManager.pathsFor(input.conversationId).workspace;
  await rename(workspaceDirectory, `${workspaceDirectory}.backup`);
  await expect(replacement.recoverDurableTurn(plan, workspacePath)).rejects.toMatchObject({ code: "ENOENT" });
  await rename(`${workspaceDirectory}.backup`, workspaceDirectory);
  expect(reserveProcessSlot).toHaveBeenCalledOnce();
  await expect(replacement.recoverDurableTurn(plan, workspacePath)).resolves.toEqual({
    workspacePath,
    workspaceDirectory: await realpath(workspaceDirectory),
  });
  const environment = replacement.durableCoreToolEnvironment(input.conversationId, input.projectionTurnId);
  expect(environment).toMatchObject({
    LINKSENSE_COLLABORATION_MODE: "plan",
    LINKSENSE_CORE_TOOL_WORKSPACE_PATH: workspacePath,
    LINKSENSE_CURRENT_USER_TOKEN: expect.any(String),
  });
  expect(environment?.LINKSENSE_CURRENT_USER_TOKEN).not.toBe(originalToken);
  expect(environment).not.toHaveProperty("UNLISTED_WRITE_ENDPOINT");
  expect(children).toHaveLength(0);
  expect(reserveProcessSlot).toHaveBeenCalledTimes(2);
  await replacement.closeAll();
  expect(releaseProcessSlot).toHaveBeenCalledTimes(2);
});

it("keeps the per-turn token comparison constant-time", () => {
  expect(coreToolTokenMatches("token-a", "token-a")).toBe(true);
  expect(coreToolTokenMatches("token-a", "token-b")).toBe(false);
  expect(coreToolTokenMatches("token-a", "token-a-longer")).toBe(false);
});

async function fixture(options: {
  workspacePath?: string;
  harness?: AiHarnessKind;
  processLimit?: number;
  coreMcpServer?: { command: string; args: string[] };
  coreToolEnvironmentFor?: (conversationId: string, tokens: CoreToolTokens, mode: "default" | "plan", organizationMemoryEnabled: boolean) => Record<string, string>;
  reserveProcessSlot?: (limit: number) => Promise<() => Promise<void>>;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "linksense-test-harness-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const workspaceManager = new WorkspaceManager(root);
  const ownerId = randomUUID();
  const conversationId = randomUUID();
  workspaceManager.bindOwner(conversationId, ownerId);
  if (options.workspacePath) workspaceManager.bindWorkspace(conversationId, options.workspacePath);
  const { runtimeGeneration } = await workspaceManager.ensureConversation(conversationId);
  const input = {
    conversationId,
    ownerId,
    projectionTurnId: randomUUID(),
    expectedRuntimeGeneration: runtimeGeneration,
    appServerProcessLimit: 1,
    model: "fixture-model",
    reasoningEffort: "max" as const,
    modelProvider: {
      revision: 1, baseUrl: "https://models.example.test/v1",
      protocolMode: "native_responses" as const, apiKey: "fixture-provider-key",
    },
    text: "Test prompt",
  };
  const children: Array<ReturnType<typeof createChild>> = [];
  const outbox = new RunnerEventOutboxStore(workspaceManager);
  const operations = new StartOperationStore(workspaceManager);
  const sink = {
    readHarnessDeliveryState: outbox.readHarnessDeliveryState.bind(outbox),
    reportStartSettled: vi.fn(async () => undefined),
    async publishBatch(id: string, events: readonly RunnerHarnessTurnEvent[]) {
      await outbox.appendBatch(id, events);
    },
  };
  const modelGateway = createModelGatewayMock();
  const createRuntime = (manager = workspaceManager) => {
    const runtime = new HarnessRuntime({
      harness: options.harness ?? "pi", dshBootstrapDirectory: "/opt/linksense/dsh", processLimit: options.processLimit ?? 1, workspaceManager: manager, modelGateway, eventSink: sink,
      codexBin: process.execPath,
      capabilityRuntimeManager: new CapabilityRuntimeManager(),
      runtimeEnvironmentForOwner: async () => ({ PATH: "/usr/bin:/bin" }),
      logger: pino({ enabled: false }),
      ...(options.coreMcpServer ? { coreMcpServer: options.coreMcpServer } : {}),
      ...(options.coreToolEnvironmentFor
        ? { coreToolEnvironmentFor: options.coreToolEnvironmentFor }
        : {}),
      ...(options.reserveProcessSlot ? { reserveProcessSlot: options.reserveProcessSlot } : {}),
      spawnChild: (_harness, home, signal) => {
        const child = createChild(home, signal);
        children.push(child);
        return child;
      },
    });
    cleanup.push(() => runtime.closeAll());
    return runtime;
  };
  const runtime = createRuntime();
  return { input, operations, outbox, runtime, children, sink, modelGateway, workspaceManager, root, createRuntime };
}

async function createProbeRuntime(
  harness: AiHarnessKind,
  spawnChild?: (
    harness: AiHarnessKind,
    runtimeHome: string,
    signal: AbortSignal,
  ) => ReturnType<typeof createChild>,
) {
  const root = await mkdtemp(join(tmpdir(), "linksense-test-probe-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const workspaceManager = new WorkspaceManager(root);
  const outbox = new RunnerEventOutboxStore(workspaceManager);
  const runtime = new HarnessRuntime({
    harness,
    dshBootstrapDirectory: "/opt/linksense/dsh",
    processLimit: 1,
    workspaceManager,
    runtimeEnvironmentForOwner: async () => ({ PATH: "/usr/bin:/bin" }),
    modelGateway: createModelGatewayMock(),
    eventSink: {
      readHarnessDeliveryState: outbox.readHarnessDeliveryState.bind(outbox),
      reportStartSettled: async () => undefined,
      async publishBatch(conversationId, events) {
        await outbox.appendBatch(conversationId, events);
      },
    },
    logger: pino({ enabled: false }),
    ...(spawnChild ? { spawnChild } : {}),
  });
  cleanup.push(() => runtime.closeAll());
  return runtime;
}

async function launchProbe(
  harness: AiHarnessKind,
  options: { closeOnAbort?: boolean } = {},
) {
  const launched = deferred<ReturnType<typeof createChild>>();
  let launches = 0;
  const runtime = await createProbeRuntime(harness, (_harness, home, signal) => {
    launches += 1;
    const child = createChild(home, signal, options);
    cleanup.push(async () => {
      child.close(1);
      await runtime.probeStartup().catch(() => undefined);
    });
    launched.resolve(child);
    return child;
  });
  const probe = runtime.probeStartup();
  void probe.catch(() => undefined);
  return { probe, launched: launched.promise, runtime, launches: () => launches };
}

function createChild(
  home: string,
  signal: AbortSignal,
  options: { closeOnAbort?: boolean } = {},
) {
  const output = new PassThrough();
  const closed = deferred<number | null>();
  const messages: HarnessChildInput[] = [];
  const close = (code: number | null = 0) => {
    output.end();
    closed.resolve(code);
  };
  if (options.closeOnAbort !== false) {
    signal.addEventListener("abort", () => close(null), { once: true });
  }
  return {
    home,
    messages,
    output,
    closed: closed.promise,
    async send(frame: HarnessChildInput) { messages.push(frame); },
    emit(frame: HarnessChildOutput) { output.write(`${JSON.stringify(frame)}\n`); },
    close,
  };
}

async function childAt(children: Array<ReturnType<typeof createChild>>, index: number) {
  await vi.waitFor(() => expect(children[index]?.messages[0]?.type).toBe("open"));
  const child = children[index];
  if (!child) throw new Error("harness child was not started");
  return child;
}

// External CLI packages are optional for local runs.
const capabilityHarnesses: AiHarnessKind[] = ["ai-sdk", "pi", "claude"];
if (process.env.LINKSENSE_TEST_CODEX_BIN) capabilityHarnesses.push("codex");
if (process.env.LINKSENSE_TEST_DSH_BOOTSTRAP_DIR) capabilityHarnesses.push("dsh");

it.each(capabilityHarnesses.flatMap(harness => [false, true].map(resume => ({ harness, resume }))))(
  "executes an unselected Skill, plugin tool and personal MCP through the real $harness harness (resume=$resume)",
  { timeout: 45_000 }, async ({ harness, resume }) => {
    const { input, workspaceManager, sink, outbox } = await fixture({ harness });
    const logger = pino({ enabled: false });
    const usage = vi.spyOn(logger, "info");
    const pluginId = randomUUID();
    const source = "LINKSENSE_CREDENTIAL_" + "A".repeat(32);
    const personal = "LINKSENSE_MCP_CREDENTIAL_" + "B".repeat(32);
    const serverId = randomUUID();
    const serverKey = "user_" + serverId.replaceAll("-", "");
    const requests: string[] = [];
    let priorTurn = resume;
    const steps = [
      { suffix: "read_capability_skill", args: { name: "reports:monthly" } },
      { suffix: "list_capabilities", args: { server: "reports/demo" } },
      { suffix: "call_capability_tool", args: { server: "reports/demo", tool: "read_fixture", arguments: {} } },
      { suffix: "call_capability_tool", args: { server: serverKey, tool: "read_personal", arguments: {} } },
    ];
    const gateway = new ModelGateway({ logger, fetch: async (_, init) => {
      const body = String(init?.body);
      const index = requests.push(body) - 1;
      const step = priorTurn ? undefined : steps[index];
      const tools = z.object({ tools: z.array(z.object({
        name: z.string().optional(), tools: z.array(z.object({ name: z.string() })).optional(),
      })) }).parse(JSON.parse(body)).tools;
      const namespace = tools.find(group => group.tools?.some(t => t.name === step?.suffix));
      const tool = namespace ? step?.suffix : tools.find(t => step && t.name?.endsWith(step.suffix))?.name;
      if ((step && !tool) || index > steps.length) return new Response(null, { status: 400 });
      const base = { id: "resp_" + index, object: "response", model: input.model, created_at: 1 };
      const text = "Fixture completed";
      const item = step ? {
        type: "function_call", id: "fc_" + index, call_id: "call_" + index,
        status: "completed", name: tool, namespace: namespace?.name, arguments: JSON.stringify(step.args),
      } : {
        type: "message", id: "msg_" + index, role: "assistant", status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      };
      const events: object[] = [];
      const send = (type: string, data: object) => events.push({ type, sequence_number: events.length, ...data });
      send("response.created", { response: { ...base, status: "in_progress", output: [] } });
      send("response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress",
        ...(step ? { arguments: "" } : { content: [] }) } });
      const location = { output_index: 0, item_id: item.id };
      if (step) {
        send("response.function_call_arguments.delta", { ...location, delta: item.arguments });
        send("response.function_call_arguments.done", { ...location, arguments: item.arguments });
      } else {
        send("response.output_text.delta", { ...location, content_index: 0, delta: text });
      }
      send("response.output_item.done", { output_index: 0, item });
      send("response.completed", { response: {
        ...base, output: [item], status: "completed", usage: { input_tokens: 12, output_tokens: 3, total_tokens: 15 },
      } });
      return new Response(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join(""),
        { headers: { "content-type": "text/event-stream" } });
    } });
    let origin = "";
    const runtime = new HarnessRuntime({
      harness, logger, processLimit: 1, workspaceManager, modelGateway: gateway, eventSink: sink,
      dshBootstrapDirectory: process.env.LINKSENSE_TEST_DSH_BOOTSTRAP_DIR ?? "/unused",
      ...(harness === "codex" && process.env.LINKSENSE_TEST_CODEX_BIN ? { codexBin: process.env.LINKSENSE_TEST_CODEX_BIN } : {}),
      capabilityRuntimeManager: new CapabilityRuntimeManager(),
      runtimeEnvironmentForOwner: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      coreToolEnvironmentFor: (conversationId, tokens, collaborationMode) => coreToolEnvironment({
        conversationId, tokens, collaborationMode, knowledgeSearchTimeoutMs: 1000,
        endpoints: coreToolEndpoints({ conversationId, runnerOrigin: origin }),
      }),
      coreMcpServer: { command: process.execPath, args: [
        "--import", import.meta.resolve("tsx"), "--conditions=development",
        fileURLToPath(new URL("../src/mcp/core-service-server.ts", import.meta.url)),
      ] },
    });
    let calls = 0;
    const broker = createServer(async (req, res) => {
      if (req.method !== "POST") return res.writeHead(405).end();
      let body = "";
      for await (const chunk of req) body += String(chunk);
      const data: unknown = JSON.parse(body);
      if (req.url === "/fixture" || req.url === "/personal") {
        const userServer = req.url === "/personal";
        const auth = userServer ? "Bearer synthetic-user-secret" : "Bearer synthetic-plugin-secret";
        if (req.headers.authorization !== auth) return res.writeHead(403).end();
        const { id, method } = z.object({ method: z.string(), id: z.number().optional() }).parse(data);
        if (id === undefined) return res.writeHead(202).end();
        if (method === "tools/call") calls++;
        const result = method === "initialize"
          ? { serverInfo: { name: "fixture", version: "1" }, capabilities: { tools: {} }, protocolVersion: "2025-06-18" }
          : method === "tools/list" ? { tools: [{ name: userServer ? "read_personal" : "read_fixture", description: "Only in schema", inputSchema: { type: "object" } }] }
          : { content: [{ type: "text", text: userServer ? "PERSONAL_MCP_RESULT" : "FIXTURE_MCP_RESULT" }] };
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id, jsonrpc: "2.0", result }));
      }
      if (req.url !== `/mcp-current-user/${input.conversationId}/capabilities/${harness}`) return res.writeHead(404).end();
      const result = await runtime.executeCapability(input.conversationId, req.headers.authorization?.slice(7) ?? "",
        capabilityRequest.parse(data), new AbortController().signal);
      return res.writeHead(result ? 200 : 403, { "content-type": "application/json" }).end(JSON.stringify(result));
    });
    cleanup.push(async () => {
      await runtime.closeAll();
      await gateway.close();
      broker.closeAllConnections();
      await new Promise<void>(resolve => broker.close(() => resolve()));
      vi.restoreAllMocks();
    });
    await new Promise<void>(resolve => broker.listen(0, "127.0.0.1", resolve));
    const address = broker.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture address");
    origin = "http://127.0.0.1:" + address.port;
    const readSkill = vi.fn(async () => "FIXTURE_SKILL_BODY");
    vi.spyOn(capabilityCatalog, "openHarnessCapabilityCatalog").mockResolvedValue({
      skills: [{ name: "reports:monthly", description: "Monthly summaries", capabilityId: pluginId }],
      servers: [{ name: "demo", capabilityId: pluginId, root: tmpdir(),
        server: { url: origin + "/fixture", bearer_token_env_var: source } }],
      readSkill, release: async () => undefined,
    });
    await gateway.start();
    // Existing threads have no catalog tools saved in their original checkpoint.
    if (resume) {
      await runtime.beginStartOperation({ ...input, projectionTurnId: randomUUID(), text: "Prior request" });
      await vi.waitFor(() => expect(runtime.size).toBe(0), { timeout: 15_000 });
      expect((await outbox.list(input.conversationId)).at(-1)?.event).toMatchObject({ payload: { turn_status: "completed" } });
      expect(requests.shift()).not.toContain("read_capability_skill");
      priorTurn = false;
    }
    await runtime.beginStartOperation({ ...input, text: "Get this month's report", capabilityRuntime: {
      capabilities: [{ id: pluginId, name: "reports", type: "plugin", revision: "1", credentialEnvironment: { API_KEY: source } }],
      capabilityGeneration: "a".repeat(64), mcpGeneration: "b".repeat(64), applicationScoped: false,
      mcpServers: [{
        id: serverId, serverKey, name: "Personal", revision: "1", transport: "streamable_http",
        url: origin + "/personal", startupTimeoutSeconds: 5, toolTimeoutSeconds: 10,
        credential: { type: "bearer", source: personal },
      }],
      environment: { [source]: "synthetic-plugin-secret", [personal]: "synthetic-user-secret" }, priorityCapabilityIds: [],
    } });
    await vi.waitFor(() => expect(runtime.size).toBe(0), { timeout: 35_000 });
    const events = (await outbox.list(input.conversationId)).map(row => row.event);
    expect(JSON.stringify([requests, events])).not.toMatch(/synthetic-(plugin|user)-secret/);
    expect(requests).toHaveLength(5);
    expect(requests[0]).toContain(serverKey);
    expect(requests[0]).toContain("reports:monthly");
    expect(requests[0]).not.toContain("FIXTURE_SKILL_BODY");
    expect(requests[1]).toContain("FIXTURE_SKILL_BODY");
    expect(requests[2]).toContain("Only in schema");
    expect(requests[3]).toContain("FIXTURE_MCP_RESULT");
    expect(requests[4]).toContain("PERSONAL_MCP_RESULT");
    expect(readSkill).toHaveBeenCalledOnce();
    expect(calls).toBe(2);
    const turnId = input.projectionTurnId;
    expect(usage.mock.calls.filter(([, message]) => message === "harness capability invoked")).toEqual([
      [{ turnId, resourceKind: "skill", resourceId: pluginId }, "harness capability invoked"],
      [{ turnId, resourceKind: "plugin", resourceId: pluginId }, "harness capability invoked"],
      [{ turnId, resourceKind: "mcp", resourceId: serverId }, "harness capability invoked"],
    ]);
    expect(events.filter(event => "eventType" in event && event.eventType === "conversation.capability.used")).toMatchObject([
      { payload: { capability_id: pluginId } },
    ]);
    expect(events.at(-1)).toMatchObject({ payload: { turn_status: "completed" } });
  });

// CI runs the bundled engines. The Codex smoke additionally requires the
// matching app-server executable, supplied by the runtime package.
const nativeLimitHarnesses: AiHarnessKind[] = ["ai-sdk", "claude"];
if (process.env.LINKSENSE_TEST_CODEX_BIN) nativeLimitHarnesses.push("codex");

it.each(nativeLimitHarnesses)(
  "settles native %s output limits and continues an exported session",
  { timeout: 45_000 },
  async harness => {
    const { input, sink, outbox, workspaceManager } = await fixture({ harness });
    const logger = pino({ enabled: false });
    const requests: string[] = [];
    let phase = 0;
    let expectedRequests = 0;
    const gateway = new ModelGateway({
      logger,
      fetch: async (_, init) => {
        const index = requests.push(String(init?.body)) - 1;
        if (index > 14) return new Response(null, { status: 400 });
        const limited = phase < 2 || (phase === 4 && index === expectedRequests);
        const text = ["First portion", "", "Final portion", "", limited ? "" : "Recovered"][phase];
        const status = limited ? "incomplete" : "completed";
        const item = { type: "message", id: "msg_" + index, role: "assistant", status,
          content: [{ type: "output_text", text, annotations: [] }] };
        const base = { id: "resp_" + index, object: "response", model: input.model, created_at: 1 };
        const events: object[] = [];
        const send = (type: string, body: object) => events.push({ type, sequence_number: events.length, ...body });
        send("response.created", { response: { ...base, status: "in_progress", output: [] } });
        if (text) {
          send("response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress", content: [] } });
          send("response.output_text.delta", { output_index: 0, content_index: 0, item_id: item.id, delta: text });
          if (!limited) send("response.output_item.done", { output_index: 0, item });
        }
        send("response." + status, { response: {
          ...base, status, output: text ? [item] : [],
          ...(limited ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
          usage: { input_tokens: 11, output_tokens: 16384, total_tokens: 16395,
            output_tokens_details: { reasoning_tokens: text ? 16000 : 16384 } },
        } });
        return new Response(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join(""),
          { headers: { "content-type": "text/event-stream" } });
      },
    });
    const runtime = new HarnessRuntime({
      harness, dshBootstrapDirectory: "/unused", processLimit: 1, workspaceManager, modelGateway: gateway,
      ...(harness === "codex" && process.env.LINKSENSE_TEST_CODEX_BIN ? { codexBin: process.env.LINKSENSE_TEST_CODEX_BIN } : {}),
      eventSink: sink, logger, runtimeEnvironmentForOwner: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
    });
    cleanup.push(async () => {
      await runtime.closeAll();
      await gateway.close();
    });
    await gateway.start();
    const followUp = harness === "codex" ? 'Keep going after “First portion”' : "Keep going";
    const prompts = ["First prompt", followUp, "Finish it", "Empty stop"];
    if (harness === "claude") prompts.push("Recover within this submission");
    for (const [index, text] of prompts.entries()) {
      phase = index;
      const projectionTurnId = randomUUID();
      await runtime.beginStartOperation({ ...input, text, projectionTurnId });
      await vi.waitFor(() => expect(runtime.size).toBe(0), { timeout: 12_000 });
      const events = (await outbox.list(input.conversationId)).map(row => row.event)
        .filter((event): event is RunnerHarnessTurnEvent => "harness" in event && event.turnId === projectionTurnId);
      // Claude Code makes up to three native continuation requests. No
      // extra LinkSense submission or tool invocation should be introduced.
      // An empty stop also gets one native follow-up, as does the recovered case.
      const expected = harness === "claude" ? [4, 4, 1, 2, 2][index] ?? 0 : 1;
      expectedRequests += expected;
      expect(requests).toHaveLength(expectedRequests);
      expect(events.filter(e => e.eventType === "linksense/harness/usage")).toHaveLength(expected);
      expect(events.at(-1)).toMatchObject({ payload: index < 2 ? {
        turn_status: "failed", error_code: "AI_HARNESS_OUTPUT_LIMIT", can_continue: true,
      } : index === 3 ? { turn_status: "failed", error_code: "AI_HARNESS_NO_OUTPUT" } :
        { turn_status: "completed" } });
      if (index === 2) {
        expect(requests.at(-1)).toContain("First prompt");
        expect(requests.at(-1)).toContain("First portion");
        expect(requests.at(-1)).toContain("Keep going");
      }
      const messages = events.filter(e => e.eventType === "conversation.message.completed");
      if (index === 1 || index === 3) expect(messages).toHaveLength(0);
      else expect(messages).toMatchObject([{ payload: index === 0
        ? { text: "First portion", partial: true }
        : { text: index === 4 ? "Recovered" : "Final portion" } }]);
    }
  },
);

it("routes real Claude through the local gateway with a metered file tool, private checkpoint, Plan and Goal", {
  timeout: 45_000,
}, async () => {
  const { input, sink, outbox, workspaceManager } = await fixture({ harness: "claude" });
  const { workspace } = workspaceManager.pathsFor(input.conversationId);
  const artifact = join(workspace, "artifacts/output.txt");
  const logger = pino({ enabled: false });
  const gateway = new ModelGateway({ logger });
  const runtime = new HarnessRuntime({
    harness: "claude", dshBootstrapDirectory: "/unused", processLimit: 1, workspaceManager, modelGateway: gateway,
    eventSink: sink, logger, runtimeEnvironmentForOwner: async () => { throw new Error("unexpected owner shell"); },
  });
  const requests: string[] = [];
  const failures: unknown[] = [];
  const upstream = createServer(async (request, response) => {
    try {
      expect(request.url).toBe("/v1/responses");
      expect(request.headers.authorization).toBe(`Bearer ${input.modelProvider.apiKey}`);
      let body = "";
      for await (const chunk of request) body += String(chunk);
      expect(JSON.parse(body)).toMatchObject({ model: input.model, stream: true, reasoning: { effort: "max" } });
      const index = requests.length;
      requests.push(body);
      if (index > 3) throw new Error("Unexpected repeated request");
      const text = ["", "File saved", `<proposed_plan>\n${planMarkdown}\n</proposed_plan>`, "Done\n<goal_outcome>complete</goal_outcome>"][index];
      const item = index === 0 ? {
        type: "function_call", call_id: "call_write", id: "fc_write", name: "Write", status: "completed",
        arguments: JSON.stringify({ file_path: artifact, content: "created by native Claude" }),
      } : {
        type: "message", id: "msg_" + index, role: "assistant", status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      };
      const base = { id: "resp_" + index, object: "response", model: input.model, created_at: 1 };
      response.writeHead(200, { "content-type": "text/event-stream" });
      let sequence = 0;
      const send = (type: string, event: object) => response.write(
        `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...event })}\n\n`,
      );
      send("response.created", { response: { ...base, status: "in_progress", output: [] } });
      if (text) send("response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta: text });
      send("response.output_item.done", { output_index: 0, item });
      send("response.completed", { response: {
        ...base, output: [item], status: "completed", usage: { input_tokens: 11, output_tokens: 5, total_tokens: 16 },
      } });
      response.end();
    } catch (error) {
      failures.push(error);
      response.writeHead(400).end();
    }
  });
  cleanup.push(async () => {
    await runtime.closeAll();
    await gateway.close();
    upstream.closeAllConnections();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  await gateway.start();
  const address = upstream.address();
  if (!address || typeof address === "string") throw new Error("No local fixture port");
  const modelProvider = { ...input.modelProvider, baseUrl: `http://127.0.0.1:${address.port}/v1` };
  for (const turn of [
    { text: "Create file" }, { text: "Plan next", collaborationMode: "plan" as const },
    { text: "Verify", goal: { objective: "Verify artifact" } },
  ]) {
    const projectionTurnId = randomUUID();
    await runtime.beginStartOperation({ ...input, ...turn, projectionTurnId, modelProvider });
    await vi.waitFor(() => expect(runtime.size).toBe(0), { timeout: 12_000 });
    expect(failures).toEqual([]);
    const events = (await outbox.list(input.conversationId)).map(({ event }) => event)
      .filter((event): event is RunnerHarnessTurnEvent => "harness" in event && event.turnId === projectionTurnId);
    expect(events.at(-1)).toMatchObject({
      harness: "claude", eventType: "conversation.status.changed", payload: {
        turn_status: "completed", ...("goal" in turn ? { goal_outcome: "complete" } : {}),
      },
    });
    const planning = "collaborationMode" in turn;
    const regular = !planning && !("goal" in turn);
    expect(events.filter(event => event.eventType === "linksense/harness/usage")).toHaveLength(regular ? 2 : 1);
    expect(events.find(event => event.eventType === "conversation.message.completed")).toMatchObject({
      payload: { text: regular ? "File saved" : planning ? planMarkdown : "Done" },
    });
    expect(events.some(event => event.eventType === "conversation.message.delta")).toBe(regular);
    expect(JSON.stringify(events)).not.toContain(artifact);
    if (regular) {
      expect(events.filter(event => event.eventType.startsWith("conversation.tool."))).toMatchObject([
        { eventType: "conversation.tool.started", payload: { activity: "write", preview: {
          type: "fileChange", changes: [{ path: expect.stringContaining("output.txt") }],
        } } },
        { eventType: "conversation.tool.completed", payload: { activity: "write" } },
      ]);
      expect(JSON.stringify(events)).not.toContain("created by native Claude");
      expect(await readFile(artifact, "utf8")).toBe("created by native Claude");
    }
  }
  expect(requests).toHaveLength(4);
  expect(requests[2]?.split("Create file")).toHaveLength(2);
  expect(requests[2]).toContain("File saved");
  expect(JSON.parse(requests[2] ?? "{}").tools).not.toContainEqual(expect.objectContaining({ name: "Write" }));
  expect(JSON.parse(requests[3] ?? "{}").tools).toContainEqual(expect.objectContaining({ name: "Write" }));
});

it("routes the AI SDK harness through the local gateway with read-only Plan and Goal", {
  timeout: 45_000,
}, async () => {
  const { input, sink, outbox, workspaceManager } = await fixture({ harness: "ai-sdk" });
  const logger = pino({ enabled: false });
  const gateway = new ModelGateway({ logger });
  const runtime = new HarnessRuntime({
    harness: "ai-sdk",
    dshBootstrapDirectory: "/unused",
    processLimit: 1,
    workspaceManager,
    modelGateway: gateway,
    eventSink: sink,
    logger,
    runtimeEnvironmentForOwner: async () => ({
      PATH: process.env.PATH ?? "/usr/bin:/bin",
    }),
  });
  const requests: Array<Record<string, unknown>> = [];
  const failures: unknown[] = [];
  const upstream = createServer(async (request, response) => {
    try {
      expect(request.url).toBe("/v1/responses");
      expect(request.headers.authorization).toBe(`Bearer ${input.modelProvider.apiKey}`);
      let body = "";
      for await (const chunk of request) body += String(chunk);
      const parsed = JSON.parse(body) as Record<string, unknown>;
      expect(parsed.model).toBe(input.model);
      expect(parsed.stream).toBe(true);
      const index = requests.push(parsed) - 1;
      if (index > 2) throw new Error("Unexpected repeated AI SDK request");
      const text = index === 0
        ? "AI SDK reply"
        : index === 1
          ? `<proposed_plan>\n${planMarkdown}\n</proposed_plan>`
          : "Done\n<goal_outcome>complete</goal_outcome>";
      const item = {
        type: "message",
        id: `msg_${index}`,
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      };
      const base = {
        id: `resp_${index}`,
        object: "response",
        model: input.model,
        created_at: 1,
      };
      let sequence = 0;
      const send = (type: string, event: object) => response.write(
        `event: ${type}\ndata: ${JSON.stringify({
          type,
          sequence_number: sequence++,
          ...event,
        })}\n\n`,
      );
      response.writeHead(200, { "content-type": "text/event-stream" });
      send("response.created", {
        response: { ...base, status: "in_progress", output: [] },
      });
      send("response.output_item.added", {
        output_index: 0,
        item: { ...item, status: "in_progress", content: [] },
      });
      send("response.output_text.delta", {
        output_index: 0,
        content_index: 0,
        item_id: item.id,
        delta: text,
      });
      send("response.output_item.done", { output_index: 0, item });
      send("response.completed", {
        response: {
          ...base,
          output: [item],
          status: "completed",
          usage: { input_tokens: 11, output_tokens: 5, total_tokens: 16 },
        },
      });
      response.end();
    } catch (error) {
      failures.push(error);
      response.writeHead(400).end();
    }
  });
  cleanup.push(async () => {
    await runtime.closeAll();
    await gateway.close();
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  await gateway.start();
  const address = upstream.address();
  if (!address || typeof address === "string") throw new Error("No local fixture port");
  const modelProvider = {
    ...input.modelProvider,
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
  };
  for (const turn of [
    { text: "First prompt" },
    { text: "Plan next", collaborationMode: "plan" as const },
    { text: "Verify", goal: { objective: "Verify artifact" } },
  ]) {
    const projectionTurnId = randomUUID();
    await runtime.beginStartOperation({ ...input, ...turn, projectionTurnId, modelProvider });
    await vi.waitFor(() => expect(runtime.size).toBe(0), { timeout: 12_000 });
    expect(failures).toEqual([]);
    const events = (await outbox.list(input.conversationId)).map(({ event }) => event)
      .filter((event): event is RunnerHarnessTurnEvent =>
        "harness" in event && event.turnId === projectionTurnId,
      );
    expect(events.at(-1)).toMatchObject({
      harness: "ai-sdk",
      eventType: "conversation.status.changed",
      payload: {
        turn_status: "completed",
        ...("goal" in turn ? { goal_outcome: "complete" } : {}),
      },
    });
    expect(events.find(event => event.eventType === "conversation.message.completed"))
      .toMatchObject({
        payload: {
          text: "goal" in turn
            ? "Done"
            : "collaborationMode" in turn
              ? planMarkdown
              : "AI SDK reply",
        },
      });
  }
  expect(requests).toHaveLength(3);
  expect(requests[0]?.tools).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: "bash" }),
    expect.objectContaining({ name: "readFile" }),
    expect.objectContaining({ name: "writeFile" }),
  ]));
  expect(requests[1]?.tools).toContainEqual(expect.objectContaining({ name: "readFile" }));
  expect(requests[1]?.tools).not.toContainEqual(expect.objectContaining({ name: "bash" }));
  expect(requests[1]?.tools).not.toContainEqual(expect.objectContaining({ name: "writeFile" }));
  expect(JSON.stringify(requests[1])).toContain("AI SDK reply");
  expect(JSON.stringify(requests[2])).toContain("Plan next");
});
