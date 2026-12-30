import { defaultProtectionPolicy } from "@linksense/shared";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  runnerEventBatchSchema,
  runnerStartSettledSchema,
  runtimeAiHarnessHeader,
  type RunnerHarnessTurnEvent,
} from "@linksense/shared";
import pino from "pino";
import { expect, it, vi } from "vitest";
import { z } from "zod";

import { parseRunnerConfig } from "../src/config.js";
import { HttpRunnerEventSink } from "../src/event-sink.js";
import { HarnessRuntime } from "../src/harness/runtime.js";
import { ModelGateway } from "../src/model-gateway/model-gateway.js";
import { AppServerProcessPool } from "../src/process-pool.js";
import { buildRunnerServer } from "../src/server.js";
import { StartOperationStore } from "../src/start-operation.js";
import { CapabilityRuntimeManager } from "../src/workspace/capability-runtime.js";
import { WorkspaceManager } from "../src/workspace/workspace-manager.js";

const model = "fixture-model";
const providerKey = "fixture-provider-key";
const privateWord = "cobaltfixture";
const maskedWordPattern = /\{\{TERM_[0-9a-f]{16,32}\}\}/u;
const inferenceSchema = z.object({
  max_output_tokens: z.number().optional(),
  model: z.literal(model),
  reasoning: z.object({ effort: z.literal("max") }),
  // Pi advertises its builtin tools; the Worker, not the gateway policy,
  // provides isolation.
  tools: z.array(z.object({ name: z.string() })),
  tool_choice: z.unknown().optional().refine((value) => value !== "none"),
  stream: z.literal(true),
  input: z.array(z.object({
    role: z.string(),
    content: z.union([z.string(), z.array(z.object({ text: z.string() }))]),
  })),
});

// Thirteen sequential Pi turns share this budget. Keep the 10s checks on each transition.
it("runs real Pi turns with Codex receipt isolation, masking, cold resume, cancellation, Plan, Goal and steering", { timeout: 150_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "linksense-pi-worker-test-"));
  const logger = pino({ enabled: false });
  const ownerId = randomUUID();
  const config = parseRunnerConfig({
    LINKSENSE_USER_DATA_ROOT: root,
    LINKSENSE_RUNNER_MODE: "worker",
    LINKSENSE_WORKER_OWNER_ID: ownerId,
    LINKSENSE_RUNNER_SHARED_SECRET: "synthetic-runner-worker-secret-not-a-credential",
    LINKSENSE_API_INTERNAL_URL: "http://127.0.0.1:4000",
  });
  const requests: z.infer<typeof inferenceSchema>[] = [];
  const events: RunnerHarnessTurnEvent[] = [];
  let interruptedUpstream = false;
  let resumeInference: (() => void) | undefined;
  const errors: unknown[] = [];
  const upstream = createServer((request, response) => {
    void (async () => {
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/v1/responses");
      expect(request.headers.authorization).toBe(`Bearer ${providerKey}`);
      let body = "";
      for await (const chunk of request) body += String(chunk);
      expect(body.includes(privateWord)).toBe(false);
      requests.push(inferenceSchema.parse(JSON.parse(body)));
      if (requests.length === 8) await new Promise<void>(resolve => { resumeInference = resolve; });
      const masked = body.match(maskedWordPattern)?.[0];
      expect(masked).toBeDefined();
      const holdOpen = requests.length === 2;
      if (holdOpen) response.once("close", () => { interruptedUpstream = true; });
      const reply = requests.length === 4
        ? "<proposed_plan>\n# Test\n## Scope\nTest\n## Steps\nRead\n## Acceptance\nVerify\n## Defaults\nLocal\n</proposed_plan>"
        : requests.length === 6 || requests.length === 7
          ? "Finished\n<goal_outcome>complete</goal_outcome>"
          : `Pi reply ${masked}`;
      responsesStream(response, requests.length, holdOpen ? "partial" : reply, holdOpen, [7, 12, 13].includes(requests.length));
    })().catch((error: unknown) => {
      errors.push(error);
      response.writeHead(400).end();
    });
  });
  const manager = new WorkspaceManager(root);
  const sink = new HttpRunnerEventSink(config.LINKSENSE_API_INTERNAL_URL, config.LINKSENSE_RUNNER_SHARED_SECRET, manager, {
    fetch: async (url, options) => {
      const endpoint = new URL(String(url)).pathname;
      if (endpoint === "/internal/runner/start-settled") {
        runnerStartSettledSchema.parse(JSON.parse(String(options?.body)));
        return Response.json({ data: { settled: true } });
      }
      expect(endpoint).toBe("/internal/runner/events");
      const batch = runnerEventBatchSchema.parse(JSON.parse(String(options?.body)));
      for (const { event } of batch.events) {
        if ("harness" in event) events.push(event);
        else throw new Error("Pi emitted a Codex event");
      }
      return Response.json({ data: { accepted_delivery_ids: batch.events.map(({ deliveryId }) => deliveryId) } });
    },
  });
  const gateway = new ModelGateway({ logger, sensitiveDataRelay: async () => ({ action: "forward" }) });
  const forbiddenCodexStart = vi.fn((): never => { throw new Error("Alternative task used Codex"); });
  const pool = new AppServerProcessPool({
    command: "unavailable-in-pi-worker-test",
    processLimit: 1, idleTtlMs: 1_000, templateVersion: "fixture",
    globalFeatureOverrides: [], workspaceManager: manager, modelGateway: gateway,
    capabilityRuntimeManager: new CapabilityRuntimeManager(),
    eventSink: sink, logger, mcpCommand: process.execPath, mcpArgs: [],
    mcpEndpointBase: "http://127.0.0.1:4010/mcp-file-service",
    childProcessFactory: forbiddenCodexStart,
  });
  const runtime = new HarnessRuntime({
    harness: "pi", dshBootstrapDirectory: "/opt/linksense/dsh", processLimit: 1, workspaceManager: manager, modelGateway: gateway, eventSink: sink, logger,
    runtimeEnvironmentForOwner: async () => ({ PATH: "/usr/bin:/bin" }),
    reserveProcessSlot: (limit) => pool.reserveHarnessProcessSlot(limit),
  });
  const codexRuntime = new HarnessRuntime({
    harness: "codex",
    codexBin: "/unused-in-pi-worker-test",
    dshBootstrapDirectory: "/opt/linksense/dsh",
    processLimit: 1,
    workspaceManager: manager,
    modelGateway: gateway,
    eventSink: sink,
    logger,
    runtimeEnvironmentForOwner: async () => ({ PATH: "/usr/bin:/bin" }),
    reserveProcessSlot: (limit) => pool.reserveHarnessProcessSlot(limit),
  });
  const worker = buildRunnerServer(
    config,
    pool,
    manager,
    undefined,
    undefined,
    undefined,
    sink,
    { codex: codexRuntime, pi: runtime },
  );
  try {
    await new Promise<void>((resolve, reject) => {
      upstream.once("error", reject);
      upstream.listen(0, "127.0.0.1", resolve);
    });
    await gateway.start();
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("Fixture server has no port");
    const conversationId = randomUUID();
    const url = `/conversations/${conversationId}`;
    const headerless = { authorization: `Bearer ${config.LINKSENSE_RUNNER_SHARED_SECRET}`, "x-linksense-owner-id": ownerId };
    const headers = { ...headerless, [runtimeAiHarnessHeader]: "pi" };
    const codexHeaders = { ...headerless, [runtimeAiHarnessHeader]: "codex" };
    const prepare = await worker.inject({ method: "PUT", url: `${url}/runtime`, headers: headerless });
    expect(prepare.statusCode).toBe(200);
    const { runtimeGeneration: expectedRuntimeGeneration } = z.object({ runtimeGeneration: z.uuid() }).parse(prepare.json());
    const first = {
      harness: "pi",
      ownerId,
      projectionTurnId: randomUUID(),
      expectedRuntimeGeneration,
      appServerProcessLimit: 1,
      capabilityGeneration: "a".repeat(64),
      capabilities: [],
      context: { userInput: `First turn ${privateWord}`, attachments: [], priorityPlugins: [], prioritySkills: [] },
      model,
      reasoningEffort: "max",
      modelProvider: {
        revision: 1, baseUrl: `http://127.0.0.1:${address.port}/v1`,
        protocolMode: "native_responses", apiKey: providerKey,
        privacyMasking: {
          organization: defaultProtectionPolicy, policy_revision: 1,
          revision: 1, secrets: false, personal: false, kinds: {}, words: [privateWord],
          words_any_case: true, words_whole: true, actions: {}, allow: [],
          placeholder_key: "d".repeat(64),
        },
      },
    };
    const start = { method: "POST" as const, url: `${url}/turns/start`, headers };
    for (const harness of ["dsh", undefined]) {
      const mismatch = await worker.inject({ ...start, payload: { ...first, harness } });
      expect(mismatch.statusCode).toBe(409);
      expect(mismatch.json()).toEqual({ error_code: "RUNNER_HARNESS_MISMATCH" });
    }
    const approval = { ...first.context, approvedPlanImplementation: true, userInput: "Implement the plan." };
    for (const payload of [
      { ...first, goal: { objective: "mutually exclusive" }, collaborationMode: "plan" },
      { ...first, context: approval },
      { ...first, context: { ...first.context, approvedPlanText: "out of band" } },
      { ...first, context: { ...approval, approvedPlanText: "A plan" }, collaborationMode: "plan" },
      { ...first, context: { ...approval, approvedPlanText: "A plan" }, goal: { objective: "no mixed goals" } },
    ]) expect((await worker.inject({ ...start, payload })).statusCode).toBe(400);
    for (const nativeRoute of ["goal/get", "fork", "reconcile", "runtime/prewarm"]) {
      const refused = await worker.inject({ method: "POST", url: `${url}/${nativeRoute}`, headers, payload: {} });
      expect(refused.statusCode).toBe(404);
    }
    expect(requests).toHaveLength(0);

    const store = new StartOperationStore(manager);
    const receiptPayload = { ownerId, expectedRuntimeGeneration };
    const nativeReceipt = await store.createStarting(conversationId, randomUUID(), ownerId);
    if (!nativeReceipt) throw new Error("Missing legacy native receipt");
    await store.update(nativeReceipt, {
      status: "succeeded", result: { codexThreadId: "fixture-thread", codexTurnId: "fixture-turn" },
    });
    const assertWrongHarness = async (projectionTurnId: string, wrongHeaders: typeof headers) => {
      const receiptPath = `${start.url}/${projectionTurnId}`;
      const before = await store.read(conversationId, projectionTurnId);
      for (const request of [
        { method: "GET" as const, url: receiptPath },
        ...["seal", "interrupt"].map((action) => ({
          method: "POST" as const, url: `${receiptPath}/${action}`, payload: receiptPayload,
        })),
      ]) {
        const rejected = await worker.inject({ ...request, headers: wrongHeaders });
        expect(rejected.statusCode).toBe(409);
        expect(rejected.json()).toEqual({ error_code: "RUNNER_START_OPERATION_CONFLICT" });
      }
      await expect(store.isInterruptRequested(conversationId, projectionTurnId)).resolves.toBe(false);
      await expect(store.read(conversationId, projectionTurnId)).resolves.toEqual(before);
    };
    await assertWrongHarness(nativeReceipt.projectionTurnId, headers);
    const legacyCodexReceipt = await worker.inject({
      method: "GET",
      url: `${start.url}/${nativeReceipt.projectionTurnId}`,
      headers: codexHeaders,
    });
    expect(legacyCodexReceipt.statusCode).toBe(409);
    // A generation-less receipt cannot be attributed to the current runtime.
    expect(legacyCodexReceipt.json()).toEqual({
      error_code: "RUNNER_RUNTIME_GENERATION_MISMATCH",
    });

    for (const action of ["seal", "interrupt"]) {
      const neverStarted = { ...first, projectionTurnId: randomUUID() };
      const receiptPath = `${start.url}/${neverStarted.projectionTurnId}`;
      const stop = await worker.inject({ method: "POST", url: `${receiptPath}/${action}`, headers, payload: receiptPayload });
      expect(stop.statusCode).toBe(200);
      const blocked = await worker.inject({ ...start, payload: neverStarted });
      expect(blocked.statusCode).toBe(200);
      expect(blocked.json()).toMatchObject({ status: "failed", errorCode: "RUNNER_TURN_START_SEALED" });
      await expect(store.read(conversationId, neverStarted.projectionTurnId)).resolves.toMatchObject({ harness: "pi" });
    }
    expect(requests).toHaveLength(0);

    expect((await worker.inject({ ...start, payload: first })).statusCode).toBe(202);
    await vi.waitFor(() => {
      expect(errors).toEqual([]);
      expect(events.some((event) => event.turnId === first.projectionTurnId &&
        event.eventType === "conversation.status.changed" && event.payload.turn_status === "completed")).toBe(true);
    }, { timeout: 10_000 });
    const readStart = await worker.inject({ method: "GET", url: `${start.url}/${first.projectionTurnId}`, headers });
    expect(readStart.json()).toMatchObject({
      status: "succeeded", result: { harness: "pi", codexThreadId: null, codexTurnId: null },
    });
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        eventType: "linksense/harness/usage", turnId: first.projectionTurnId, visibility: "internal_sanitized",
        payload: expect.objectContaining({ measurement_method: "provider", token_usage: expect.objectContaining({ total_tokens: 16 }) }),
      }),
      expect.objectContaining({ eventType: "conversation.message.completed", payload: expect.objectContaining({ text: `Pi reply ${privateWord}` }) }),
    ]));
    expect(events.filter(({ eventType }) => eventType === "linksense/harness/usage")).toHaveLength(1);
    // Pi compaction is no longer exposed by the V2 adapter.
    const shortCompact = {
      ...first, projectionTurnId: randomUUID(), operationKind: "compact",
      context: { ...first.context, userInput: "" },
    };
    expect((await worker.inject({ ...start, payload: shortCompact })).statusCode).toBe(400);
    expect(events.some(event => event.turnId === shortCompact.projectionTurnId)).toBe(false);
    expect(requests).toHaveLength(1);
    expect(errors).toEqual([]);
    const applicationInstructions = "Synchronize the existing draft preview after editing its files.";
    const second = {
      ...first, projectionTurnId: randomUUID(),
      context: { ...first.context, userInput: "Revise the application", applicationInstructions },
    };
    expect((await worker.inject({ ...start, payload: second })).statusCode).toBe(202);
    await vi.waitFor(() => {
      expect(errors).toEqual([]);
      expect(events.some((event) => event.turnId === second.projectionTurnId &&
        event.eventType === "conversation.message.delta" && event.payload.delta === "partial")).toBe(true);
    }, { timeout: 10_000 });
    expect(requests).toHaveLength(2);
    expect(requests[1]?.input.filter(({ role }) => role === "user" || role === "assistant").map(({ role, content }) => [
      role, typeof content === "string" ? content : content.map(({ text }) => text).join(""),
    ]))
      .toEqual([
        ["user", expect.stringMatching(/^First turn \{\{TERM_[0-9a-f]{16,32}\}\}$/u)],
        ["assistant", expect.stringMatching(/^Pi reply \{\{TERM_[0-9a-f]{16,32}\}\}$/u)],
        ["user", expect.stringContaining(applicationInstructions)],
      ]);
    expect(JSON.stringify(requests[1]?.input)).toContain("Revise the application");
    expect(JSON.stringify(requests)).not.toMatch(/organization[ _-]memory/i);
    const changedRetry = await worker.inject({
      ...start, payload: { ...second, context: { ...second.context, applicationInstructions: "Different draft instructions." } },
    });
    expect(changedRetry.statusCode).toBe(409);
    expect(changedRetry.json()).toEqual({ error_code: "RUNNER_START_OPERATION_CONFLICT" });
    await assertWrongHarness(second.projectionTurnId, codexHeaders);
    await expect(pool.reserveHarnessProcessSlot(1)).rejects.toThrow("runner app-server process limit reached");
    for (const request of [
      { method: "POST" as const, url: `${url}/runtime/close` },
      { method: "DELETE" as const, url: `${url}/runtime` },
    ]) {
      const close = await worker.inject({ ...request, headers: headerless });
      expect(close.statusCode).toBe(409);
      expect(close.json()).toMatchObject({ error_code: "CLEANUP_RUNTIME_ACTIVE", cleanup_stage: "stop_runtime" });
    }
    expect(interruptedUpstream).toBe(false);
    const interrupt = await worker.inject({
      method: "POST", url: `${start.url}/${second.projectionTurnId}/interrupt`,
      headers, payload: { ownerId, expectedRuntimeGeneration },
    });
    expect(interrupt.json()).toEqual({ code: "TURN_INTERRUPT_REQUESTED" });
    await vi.waitFor(() => {
      expect(interruptedUpstream).toBe(true);
      expect(events.some((event) => event.turnId === second.projectionTurnId &&
        event.eventType === "conversation.status.changed" && event.payload.turn_status === "interrupted")).toBe(true);
    }, { timeout: 10_000 });
    const status = await worker.inject({
      method: "POST", url: `${url}/harness/status`, headers,
      payload: { ownerId, expectedRuntimeGeneration, projectionTurnId: second.projectionTurnId, harness: "pi" },
    });
    expect(status.json()).toEqual({ status: "interrupted" });
    const finishedEdit = { ...second, projectionTurnId: randomUUID() };
    expect((await worker.inject({ ...start, payload: finishedEdit })).statusCode).toBe(202);
    await vi.waitFor(() => {
      expect(errors).toEqual([]);
      expect(events.some((event) => event.turnId === finishedEdit.projectionTurnId &&
        event.eventType === "conversation.status.changed" && event.payload.turn_status === "completed")).toBe(true);
    }, { timeout: 10_000 });
    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[2]?.input)).toContain(applicationInstructions);

    const approvedPlanText = "# Test\n## Scope\nTest\n## Steps\nRead\n## Acceptance\nVerify\n## Defaults\nLocal";
    for (const turn of [
      { ...first, collaborationMode: "plan", projectionTurnId: randomUUID() },
      { ...first, context: { ...approval, approvedPlanText }, projectionTurnId: randomUUID() },
      { ...first, goal: { objective: "Verify result", tokenBudget: 1000 }, projectionTurnId: randomUUID() },
    ]) {
      expect((await worker.inject({ ...start, payload: turn })).statusCode).toBe(202);
      await vi.waitFor(() => {
        expect(errors).toEqual([]);
        expect(events.find(event => event.turnId === turn.projectionTurnId && event.eventType === "conversation.status.changed"))
          .toMatchObject({ payload: { turn_status: "completed" } });
      }, { timeout: 10_000 });
      const current = events.filter(event => event.turnId === turn.projectionTurnId);
      if ("collaborationMode" in turn || "goal" in turn) {
        expect(current.some(event => event.eventType === "conversation.message.delta")).toBe(false);
        expect(current.find(event => event.eventType === "conversation.message.completed"))
          .toMatchObject({ payload: { text: "goal" in turn ? "Finished" : approvedPlanText } });
      }
      if ("goal" in turn) {
        expect(current.at(-1)).toMatchObject({ payload: { goal_outcome: "complete" } });
      }
    }
    expect(requests).toHaveLength(6);
    const planningTools = requests[3]?.tools.map(tool => tool.name);
    expect(planningTools).toContain("read");
    expect(planningTools).not.toContain("write");
    expect(requests[4]?.tools.map(tool => tool.name)).toContain("write");
    expect(JSON.stringify(requests[4]?.input.at(-1))).toContain("Implement the plan.");
    expect(JSON.stringify(requests[4]?.input.at(-1))).toContain("## Acceptance");
    expect(JSON.stringify(requests[5]?.input.at(-1))).toContain("Verify result");

    // A provider can cut off immediately after a valid-looking marker. Never
    // seal such a draft as successful, replay it or request a continuation.
    const truncated = { ...first, goal: { objective: "Verify another result" }, projectionTurnId: randomUUID() };
    expect((await worker.inject({ ...start, payload: truncated })).statusCode).toBe(202);
    await vi.waitFor(() => {
      expect(errors).toEqual([]);
      expect(events.filter(event => event.turnId === truncated.projectionTurnId && event.visibility === "user_visible"))
        .toMatchObject([{ eventType: "conversation.status.changed", payload: { turn_status: "failed" } }]);
    }, { timeout: 10_000 });
    expect(events.at(-1)).not.toHaveProperty("payload.goal_outcome");
    expect(requests).toHaveLength(7);

    const steerable = { ...first, projectionTurnId: randomUUID() };
    expect((await worker.inject({ ...start, payload: steerable })).statusCode).toBe(202);
    await vi.waitFor(() => expect(resumeInference).toBeDefined(), { timeout: 10_000 });
    const steer = {
      method: "POST" as const, url: `${url}/turns/steer`, headers,
      payload: {
        harness: "pi", operationId: randomUUID(), projectionTurnId: steerable.projectionTurnId,
        ownerId, text: `Steer this turn ${privateWord}`,
      },
    };
    expect((await worker.inject({ ...steer, headers: codexHeaders })).statusCode).toBe(409);
    expect((await worker.inject({ ...steer, headers: { ...headers, [runtimeAiHarnessHeader]: "dsh" } })).json())
      .toEqual({ error_code: "AI_HARNESS_UNSUPPORTED" });
    expect((await worker.inject({ ...steer, payload: { ...steer.payload, expectedCodexTurnId: "fake" } })).statusCode).toBe(400);
    const sent = await worker.inject(steer);
    expect(sent.statusCode).toBe(202);
    expect(sent.json()).toMatchObject({ status: "starting", harness: "pi" });
    const steerReceipt = { method: "GET" as const, url: `${steer.url}/${steer.payload.operationId}`, headers };
    await vi.waitFor(async () => expect((await worker.inject(steerReceipt)).json()).toEqual({
      status: "succeeded", harness: "pi", result: { turnId: steerable.projectionTurnId },
      operationId: steer.payload.operationId, conversationId, projectionTurnId: steerable.projectionTurnId,
      createdAt: expect.any(String), updatedAt: expect.any(String),
    }));
    const wrongHarnessReceipt = await worker.inject({
      ...steerReceipt,
      headers: codexHeaders,
    });
    expect(wrongHarnessReceipt.statusCode).toBe(409);
    expect(wrongHarnessReceipt.json()).toEqual({
      error_code: "RUNNER_STEER_OPERATION_CONFLICT",
    });
    expect((await worker.inject({ ...steer, payload: { ...steer.payload, text: "other" } })).statusCode).toBe(409);
    resumeInference?.();
    const waitForCompletion = async (turnId: string) => vi.waitFor(() => {
      expect(errors).toEqual([]);
      expect(events.find(event => event.turnId === turnId && event.eventType === "conversation.status.changed"))
        .toMatchObject({ payload: { turn_status: "completed" } });
    }, { timeout: 10_000 });
    await waitForCompletion(steerable.projectionTurnId);
    expect((await worker.inject(steer)).json()).toMatchObject({ status: "succeeded" });
    expect((await worker.inject(steerReceipt)).json()).toMatchObject({ status: "succeeded" });
    expect(requests).toHaveLength(9);
    expect(JSON.stringify(requests[8]?.input.at(-1))).toContain("Steer this turn");

    const long = {
      ...first, projectionTurnId: randomUUID(),
      context: { ...first.context, userInput: "Recent request " + "retained ".repeat(12_000) },
    };
    expect((await worker.inject({ ...start, payload: long })).statusCode).toBe(202);
    await waitForCompletion(long.projectionTurnId);
    const compact = { ...shortCompact, projectionTurnId: randomUUID() };
    expect((await worker.inject({ ...start, payload: compact })).statusCode).toBe(400);
    expect(events.some(event => event.turnId === compact.projectionTurnId)).toBe(false);
    const resumed = {
      ...first, projectionTurnId: randomUUID(),
      context: { ...first.context, userInput: `Follow up ${privateWord}` },
    };
    expect((await worker.inject({ ...start, payload: resumed })).statusCode).toBe(202);
    await waitForCompletion(resumed.projectionTurnId);
    expect(requests).toHaveLength(11);
    const next = JSON.stringify(requests[10]?.input);
    expect(next).not.toContain("Native Pi checkpoint");
    expect(next).toContain("Recent request");
    expect(next).toContain("Steer this turn");
    for (const step of [12, 13, 14]) {
      const turn = {
        ...first, projectionTurnId: randomUUID(),
        modelProvider: { ...first.modelProvider, maxOutputTokens: 32768, modelContextWindow: 131072 },
        context: { ...first.context, userInput: "Manual continuation " + step + " " + privateWord },
      };
      expect((await worker.inject({ ...start, payload: turn })).statusCode).toBe(202);
      await vi.waitFor(() => {
        expect(errors).toEqual([]);
        expect(events.filter(event => event.turnId === turn.projectionTurnId).at(-1))
          .toMatchObject({ eventType: "conversation.status.changed", payload: step === 14
            ? { turn_status: "completed" }
            : { turn_status: "failed", error_code: "AI_HARNESS_OUTPUT_LIMIT", can_continue: true } });
      }, { timeout: 10_000 });
      expect(requests).toHaveLength(step);
      expect(requests.at(-1)?.max_output_tokens).toBe(32768);
      const reply = events.find(event => event.turnId === turn.projectionTurnId && event.eventType === "conversation.message.completed");
      if (step === 13) expect(reply).toBeUndefined();
      if (step === 12) expect(reply).toMatchObject({ payload: { partial: true, text: "Pi reply " + privateWord } });
    }
    expect(JSON.stringify(requests[13]?.input)).toContain("Manual continuation 13");
    const release = await pool.reserveHarnessProcessSlot(1);
    await release();
    // Receiving the terminal batch does not guarantee the local receipt has
    // been written. If delivery cannot be joined, keep the workspace intact.
    const stopDelivery = vi.spyOn(sink, "stopConversationDelivery")
      .mockRejectedValueOnce(new Error("receipt still being written"));
    const blockedRemoval = await worker.inject({ method: "DELETE", url: `${url}/runtime`, headers: headerless });
    expect(blockedRemoval.statusCode).toBe(503);
    expect(blockedRemoval.json()).toMatchObject({ cleanup_stage: "stop_runtime" });
    expect(stopDelivery).toHaveBeenCalledWith(conversationId);
    expect((await worker.inject({ method: "GET", url: `${url}/runtime`, headers: headerless })).statusCode).toBe(200);
    const removed = await worker.inject({ method: "DELETE", url: `${url}/runtime`, headers: headerless });
    expect(removed.statusCode).toBe(200);
    expect((await worker.inject({ method: "GET", url: `${url}/runtime`, headers: headerless })).statusCode).toBe(404);
    expect(forbiddenCodexStart).not.toHaveBeenCalled();
  } finally {
    resumeInference?.();
    await Promise.all([runtime.closeAll(), pool.closeAll(), worker.close()]);
    await Promise.all([gateway.close(), sink.close()]);
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

function responsesStream(response: ServerResponse, sequenceId: number, text: string, holdOpen: boolean, truncated: boolean): void {
  response.writeHead(200, { "content-type": "text/event-stream" });
  let sequence = 0;
  const send = (type: string, fields: object) =>
    response.write(`event: ${type}\ndata: ${JSON.stringify({ ...fields, type, sequence_number: sequence++ })}\n\n`);
  const item = { id: `msg_fixture_${sequenceId}`, type: "message", role: "assistant", status: "in_progress", content: [] };
  const base = { id: `resp_fixture_${sequenceId}`, object: "response", model, created_at: 1, status: "in_progress", output: [] };
  const location = { item_id: item.id, output_index: 0, content_index: 0 };
  const content = { type: "output_text", text: "", annotations: [] };
  send("response.created", { response: base });
  if (sequenceId === 13) {
    send("response.incomplete", {
      response: {
        ...base, status: "incomplete", incomplete_details: { reason: "max_output_tokens" },
        output: [{ id: "r13", type: "reasoning", summary: [{ type: "summary_text", text: "No answer yet" }] }],
        usage: { input_tokens: 11, output_tokens: 32768, total_tokens: 32779, output_tokens_details: { reasoning_tokens: 32768 } },
      },
    });
    response.end();
    return;
  }
  send("response.output_item.added", { output_index: 0, item });
  send("response.content_part.added", { ...location, part: content });
  send("response.output_text.delta", { ...location, delta: "" });
  send("response.output_text.delta", { ...location, delta: text });
  if (holdOpen) return;
  const part = { ...content, text };
  const completed = { ...item, status: "completed", content: [part] };
  send("response.output_text.done", { ...location, text });
  send("response.content_part.done", { ...location, part });
  send("response.output_item.done", { output_index: 0, item: completed });
  send(truncated ? "response.incomplete" : "response.completed", {
    response: {
      ...base, output: [completed], status: truncated ? "incomplete" : "completed",
      ...(truncated ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
      usage: { input_tokens: 11, output_tokens: 5, total_tokens: 16 },
    },
  });
  response.end();
}
