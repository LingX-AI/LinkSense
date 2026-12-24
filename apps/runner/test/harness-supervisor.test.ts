import { randomUUID } from "node:crypto";
import { HarnessSandboxAuthenticationError } from "@ai-sdk/harness";
import { InMemoryWorld } from "@ai-sdk/harness/agent";
import { createDurableAiSdkAgent } from "@linksense/ai-adapter/ai-sdk-session";
import { describe, expect, it, vi } from "vitest";

import {
  HarnessSupervisor,
  HarnessSupervisorUnavailableError,
  loadSupervisorSettingsFromEnv,
  type HarnessSessionRevokedEvent,
} from "../src/controller/harness-supervisor.js";
import {
  HarnessBindingClientError,
  type HarnessBindingClientLike,
} from "../src/harness/binding-client.js";
import {
  harnessSessionBindingSchema,
  runtimeAiHarnessHeader,
  type HarnessSessionBinding,
} from "@linksense/shared";
import type {
  DurableAiSdkAgent,
  DurableAiSdkSessionContext,
  DurableHarnessWorld,
} from "@linksense/ai-adapter/ai-sdk-session";
import type { HarnessWorkerSandbox } from "../src/controller/harness-sandbox-channel.js";

const secret = "s".repeat(40);
const settings = {
  connectionString: "postgresql://world:world@127.0.0.1:5432/world",
  encryptionKeys: [
    {
      id: "k1",
      from: "2020-01-01T00:00:00.000Z",
      key: Buffer.alloc(32, 1).toString("base64"),
    },
  ],
  deploymentId: "linksense-harness-v1",
  queueConcurrency: 1,
  maxPoolSize: 4,
};

function createBinding(overrides: Partial<HarnessSessionBinding> = {}): HarnessSessionBinding {
  const ownerId = randomUUID();
  const conversationId = randomUUID();
  const runtimeGeneration = randomUUID();
  const projectionTurnId = randomUUID();
  const sessionId = randomUUID();
  return harnessSessionBindingSchema.parse({
    ownerId,
    conversationId,
    runtimeGeneration,
    harness: "ai-sdk",
    agentId: "linksense-ai-sdk-v1",
    sessionId,
    sandboxId: sessionId,
    runId: "run-1",
    deploymentId: settings.deploymentId,
    projectionTurnId,
    submissionId: null,
    operationFingerprint: "fingerprint-1",
    phase: "reserved",
    revision: 1,
    ownerInstanceId: "controller-test",
    ownerLeaseEpoch: 1,
    ownerLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    providerRevision: null,
    capabilityGeneration: null,
    mcpGeneration: null,
    createdAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:00:00.000Z",
    ...overrides,
  });
}

function createFakeSandbox() {
  const renewLease = vi.fn();
  const destroy = vi.fn(async () => undefined);
  const gatewayRequest = vi.fn(
    async (options: {
      onHead(status: number, headers: Record<string, string>): void;
      onChunk(chunk: Uint8Array): Promise<void> | void;
    }) => {
      options.onHead(200, { "content-type": "application/json" });
      await options.onChunk(Buffer.from(JSON.stringify({ ok: true })));
    },
  );
  return {
    renewLease,
    sandbox: {
      renewLease,
      destroy,
      gatewayRequest,
      applyGatewayRequestTransformations: (input: { headers: Record<string, string> }) => input.headers,
    } as unknown as HarnessWorkerSandbox,
    destroy,
    gatewayRequest,
  };
}

function createFakeAgent(options: {
  failFirstCreate?: boolean | undefined;
} = {}) {
  const createSession = vi.fn(async (input: { sessionId: string; sandboxId: string; runId?: string }) => {
    if (options.failFirstCreate && createSession.mock.calls.length === 1) {
      throw new Error("world startup failed");
    }
    return {
      sessionId: input.sessionId,
      sandboxId: input.sandboxId,
      runId: input.runId ?? "run-created",
    };
  });
  const prompt = vi.fn(async () => ({ submissionId: "submission-1" }));
  const drive = vi.fn(async () => ({ status: "completed" }));
  const readStream = vi.fn(async () => ({ text: "ok" }));
  const cancel = vi.fn(async () => ({ submissionId: "cancel-1" }));
  const agent = {
    createSession,
    prompt,
    drive,
    readStream,
    cancel,
  } as unknown as DurableAiSdkAgent;
  let capturedResolver:
    | ((sessionId: string) => Promise<DurableAiSdkSessionContext | undefined> | DurableAiSdkSessionContext | undefined)
    | undefined;
  return {
    agent,
    createSession,
    prompt,
    drive,
    readStream,
    cancel,
    captureResolver(
      resolveContext: (sessionId: string) =>
        | Promise<DurableAiSdkSessionContext | undefined>
        | DurableAiSdkSessionContext
        | undefined,
    ) {
      capturedResolver = resolveContext;
    },
    resolveContext(sessionId: string) {
      if (!capturedResolver) throw new Error("resolver not captured");
      return capturedResolver(sessionId);
    },
  };
}

function setup(overrides: {
  world?: DurableHarnessWorld;
  binding?: HarnessSessionBinding;
  disposition?: "executable" | "unavailable";
  failFirstCreate?: boolean;
  idleSessionTtlMs?: number;
  ownerInstanceId?: string;
  leaseTtlMs?: number;
} = {}) {
  const binding = overrides.binding ?? createBinding();
  const events: string[] = [];
  const release = vi.fn(async () => {
    events.push("release");
  });
  const worldClose = vi.fn(async () => {
    events.push("world.close");
  });
  const worldStart = vi.fn(async () => undefined);
  const bindingClient: HarnessBindingClientLike = {
    pendingRun: vi.fn(async () => ({ pending: true })),
    probe: vi.fn(async () => {
      events.push("probe");
    }),
    attach: vi.fn(async () => ({
      disposition: overrides.disposition ?? "executable",
      reasonCode: overrides.disposition === "unavailable" ? "binding_phase_mismatch" : null,
      binding: overrides.disposition === "unavailable" ? null : binding,
    })),
    reserve: vi.fn(async () => {
      throw new Error("not used");
    }),
    advance: vi.fn(async () => {
      throw new Error("not used");
    }),
    claim: vi.fn(async () => ({
      binding,
    })),
    release: vi.fn(async () => ({
      binding,
    })),
  };
  const fakeAgent = createFakeAgent({ failFirstCreate: overrides.failFirstCreate });
  const sandbox = createFakeSandbox();
  const sandboxCloseCallbacks: Array<() => void> = [];
  const connectSandbox = vi.fn(
    async (
      _sessionId: string,
      _context: unknown,
      _headers: Record<string, string>,
      _endpoint: string,
      onClose?: () => void,
    ) => {
      events.push("connect-sandbox");
      if (onClose) sandboxCloseCallbacks.push(onClose);
      return sandbox.sandbox;
    },
  );
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return {
    binding,
    events,
    release,
    worldClose,
    worldStart,
    bindingClient,
    fakeAgent,
    sandbox,
    sandboxCloseCallbacks,
    connectSandbox,
    logger,
    supervisorPromise: HarnessSupervisor.create({
      logger,
      bindingClient,
      openWorkerEndpoint: vi.fn(async () => ({ endpoint: "http://127.0.0.1:1", release })),
      sharedSecret: secret,
      worldSettings: settings,
      migrate: vi.fn(async () => {
        events.push("migrate");
      }),
      createWorld: vi.fn(() => {
        events.push("create-world");
        return overrides.world ?? { close: worldClose, start: worldStart } as unknown as DurableHarnessWorld;
      }),
      createAgent: vi.fn((_world, resolveContext) => {
        events.push("create-agent");
        fakeAgent.captureResolver(resolveContext);
        if (overrides.world) return createDurableAiSdkAgent({ world: _world, resolveContext });
        return fakeAgent.agent;
      }),
      connectSandbox,
      ...(overrides.idleSessionTtlMs === undefined
        ? {}
        : { idleSessionTtlMs: overrides.idleSessionTtlMs }),
      ownerInstanceId: overrides.ownerInstanceId ?? "controller-test",
      ...(overrides.leaseTtlMs === undefined
        ? {}
        : { leaseTtlMs: overrides.leaseTtlMs }),
    }),
  };
}

function openInput(binding: HarnessSessionBinding) {
  return {
    ownerId: binding.ownerId,
    conversationId: binding.conversationId,
    runtimeGeneration: binding.runtimeGeneration,
    harness: binding.harness,
    model: "openai/gpt-5.4",
    reasoningEffort: "high" as const,
    gatewayToken: "T".repeat(43),
  };
}

describe("HarnessSupervisor", () => {
  it("defers a persisted World submission until its own binding is attached, even across repeated deliveries", async () => {
    const storage = new InMemoryWorld({ deploymentId: settings.deploymentId });
    const delivery = new Map<string, (request: Request) => Promise<Response>>();
    // Use the SDK's real storage and queue decoder behind a durable World boundary.
    const world: DurableHarnessWorld = {
      specVersion: storage.specVersion,
      capabilities: storage.capabilities,
      runs: storage.runs, events: storage.events, steps: storage.steps,
      hooks: storage.hooks, streams: storage.streams, queue: storage.queue,
      getDeploymentId: storage.getDeploymentId.bind(storage),
      createRunId: storage.createRunId.bind(storage),
      createQueueHandler: storage.createQueueHandler.bind(storage),
      registerHandler: (prefix, handler) => { delivery.set(prefix, handler); },
    };
    const sessionId = randomUUID();
    const previous = createDurableAiSdkAgent({
      world,
      resolveContext: () => ({
        model: "fixture-model", reasoningEffort: "medium",
        gatewayBaseUrl: "http://127.0.0.1:1/v1", gatewayToken: "fixture",
        getSandbox: async () => { throw new Error("unexpected sandbox"); },
      }),
    });
    const session = await previous.createSession({ sessionId, sandboxId: sessionId });
    await previous.prompt({ session, prompt: "existing submission", options: { sessionId } });
    const storedRun = await storage.runs.get(session.runId);
    delivery.clear();
    const c = setup({ world: { ...world }, binding: createBinding({ runId: null }) });
    const supervisor = await c.supervisorPromise;
    try {
      // Recovering the first conversation starts the shared queue before the second is attached.
      await supervisor.openSession(openInput(c.binding));
      const registered = [...delivery.entries()][0];
      if (!registered) throw new Error("missing queue handler");
      const [prefix, handler] = registered;
      const deliver = () => handler(new Request("http://localhost/", {
        method: "POST",
        headers: { "x-workflow-queue-name": prefix + storedRun.workflowName },
        body: JSON.stringify({ runId: session.runId, traceContext: {} }),
      }));
      for (let attempt = 0; attempt < 9; attempt++) {
        expect((await deliver()).status).toBe(500);
      }
      expect(c.connectSandbox).not.toHaveBeenCalled();
      expect(c.bindingClient.pendingRun).toHaveBeenCalledWith({
        runId: session.runId, deploymentId: settings.deploymentId,
      });
      const recovered = createBinding({
        sessionId, sandboxId: sessionId, runId: session.runId, phase: "active",
      });
      vi.mocked(c.bindingClient.attach).mockResolvedValue({
        binding: recovered, disposition: "executable", reasonCode: null,
      });
      c.connectSandbox.mockRejectedValue(new Error("test sandbox boundary"));
      await supervisor.openSession(openInput(recovered));
      vi.mocked(c.bindingClient.attach).mockResolvedValueOnce({
        binding: { ...recovered, ownerLeaseEpoch: 2 }, disposition: "executable", reasonCode: null,
      });
      expect((await deliver()).status).toBe(500);
      expect(c.connectSandbox).not.toHaveBeenCalled();
      // A sandbox error from the resumed submission still reaches the World.
      expect((await deliver()).status).toBe(500);
      expect(c.connectSandbox).toHaveBeenCalledTimes(1);

      await supervisor.revokeSession(sessionId);
      vi.mocked(c.bindingClient.pendingRun).mockResolvedValue({ pending: false });
      expect((await deliver()).status).toBe(200);
      expect(c.connectSandbox).toHaveBeenCalledTimes(1);
    } finally {
      await supervisor.close();
    }
  });

  it.each(["409", "ok"])("ignores a delayed %s claim from the prior turn after a new lease was attached", async (outcome) => {
    const ownerInstanceId = "controller-a";
    const binding = createBinding({
      ownerInstanceId,
      ownerLeaseEpoch: 3,
      revision: 7,
      phase: "idle",
    });
    const c = setup({ binding, ownerInstanceId, leaseTtlMs: 30_000 });
    const { deferred } = await import("./deferred.js");
    const sup = await c.supervisorPromise;
    vi.useFakeTimers();
    try {
      await sup.openSession(openInput(binding));
      const pending = deferred<void>();
      vi.mocked(c.bindingClient.claim).mockImplementationOnce(async () => {
        await pending.promise;
        if (outcome === "409") throw new HarnessBindingClientError(409, "prior turn");
        return { binding, acquired: true };
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(c.bindingClient.claim).toHaveBeenCalledTimes(1);
      const next = {
        ...binding,
        phase: "reserved" as const,
        revision: 8,
        projectionTurnId: randomUUID(),
        ownerLeaseEpoch: 4,
      };
      vi.mocked(c.bindingClient.attach).mockResolvedValueOnce({
        binding: next,
        disposition: "executable",
        reasonCode: null,
      });
      await sup.openSession(openInput(next));
      pending.resolve();
      await vi.advanceTimersByTimeAsync(0);
      vi.mocked(c.bindingClient.advance).mockResolvedValueOnce({
        binding: { ...next, phase: "active", revision: 9 },
        applied: true,
      });
      await sup.advanceBinding(next.sessionId, { phase: "active" });
      expect(vi.mocked(c.bindingClient.advance).mock.calls[0]?.[0].expectedRevision).toBe(8);
    } finally {
      vi.useRealTimers();
      await sup.close();
    }
  });

  it("renews the Worker channel and revokes it by the last confirmed expiry when the API is unreachable", async () => {
    vi.useFakeTimers();
    const binding = createBinding({ ownerLeaseExpiresAt: new Date(Date.now() + 15_000).toISOString() });
    const context = setup({ binding, leaseTtlMs: 30_000 });
    const supervisor = await context.supervisorPromise;
    try {
      await supervisor.openSession(openInput(binding));
      const initial = await context.fakeAgent.resolveContext(binding.sessionId);
      expect(initial).toBeDefined();
      const expiry = Date.now() + 25_000;
      vi.mocked(context.bindingClient.claim)
        .mockResolvedValueOnce({ binding: { ...binding, ownerLeaseExpiresAt: new Date(expiry).toISOString() }, acquired: true })
        .mockRejectedValue(new Error("offline"));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(context.sandbox.renewLease).toHaveBeenCalledWith(expiry);
      expect(context.sandbox.destroy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(context.sandbox.destroy).toHaveBeenCalledOnce();
      expect(await context.fakeAgent.resolveContext(binding.sessionId)).toBeUndefined();
      await expect(initial?.getSandbox(binding.sessionId)).rejects.toThrow();
      expect(context.connectSandbox).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      await supervisor.close();
    }
  });

  it("initializes in order, never calls world.start, and resolves per-session gateway credentials", async () => {
    const context = setup();
    const supervisor = await context.supervisorPromise;
    expect(context.events.slice(0, 4)).toEqual([
      "probe",
      "migrate",
      "create-world",
      "create-agent",
    ]);
    expect(context.worldStart).not.toHaveBeenCalled();
    expect(supervisor.agentId).toBe("linksense-ai-sdk-v1");

    const opened = await supervisor.openSession(openInput(context.binding));
    expect(opened).toMatchObject({
      sessionId: context.binding.sessionId,
      sandboxId: context.binding.sandboxId,
      runId: "run-1",
      runIncarnationId: expect.any(String),
    });
    expect(context.fakeAgent.createSession).toHaveBeenCalledWith({
      sessionId: context.binding.sessionId,
      sandboxId: context.binding.sandboxId,
      runId: "run-1",
    });

    const resolved = await context.fakeAgent.resolveContext(context.binding.sessionId);
    expect(resolved).toBeDefined();
    expect(resolved?.model).toBe("openai/gpt-5.4");
    expect(resolved?.gatewayToken).toBe("T".repeat(43));
    expect(resolved?.gatewayBaseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/v1$/u);
    const response = await fetch(`${resolved!.gatewayBaseUrl}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(await response.json()).toEqual({ ok: true });
    expect(context.sandbox.gatewayRequest).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/v1/responses" }),
    );

    expect(await supervisor.prompt({ sessionId: context.binding.sessionId, prompt: "hello" })).toEqual({
      submissionId: "submission-1",
    });
    expect(context.fakeAgent.prompt).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "hello",
        options: { sessionId: context.binding.sessionId },
      }),
    );
    const stream = await supervisor.readStream(context.binding.sessionId);
    expect(stream).toEqual({ text: "ok" });
    expect(context.fakeAgent.readStream).toHaveBeenCalledWith({
      session: expect.objectContaining({ sessionId: context.binding.sessionId }),
    });

    await supervisor.revokeSession(context.binding.sessionId);
    expect(await context.fakeAgent.resolveContext(context.binding.sessionId)).toBeUndefined();
    expect(context.sandbox.destroy).toHaveBeenCalledTimes(1);
    expect(context.release).toHaveBeenCalledTimes(1);

    await supervisor.close();
    expect(context.worldClose).toHaveBeenCalledTimes(1);
  });

  it("keeps two owner sessions isolated under the shared Agent definition", async () => {
    const first = createBinding();
    const second = createBinding();
    const context = setup({ binding: first });
    const supervisor = await context.supervisorPromise;
    // The binding client returns the first binding; wire a per-owner attach.
    vi.mocked(context.bindingClient.attach).mockImplementation(async (input) => ({
      disposition: "executable",
      reasonCode: null,
      binding: input.ownerId === first.ownerId ? first : second,
    }));
    vi.mocked(context.bindingClient.claim).mockImplementation(async (input) => ({
      binding: {
        ...(input.ownerId === first.ownerId ? first : second),
        ownerInstanceId: input.ownerInstanceId,
        ownerLeaseEpoch: 1,
      },
    }));

    await supervisor.openSession({
      ...openInput(first),
      model: "openai/first-model",
      gatewayToken: "A".repeat(43),
    });
    await supervisor.openSession({
      ...openInput(second),
      model: "anthropic/second-model",
      reasoningEffort: "low",
      gatewayToken: "B".repeat(43),
    });
    const firstContext = await context.fakeAgent.resolveContext(first.sessionId);
    const secondContext = await context.fakeAgent.resolveContext(second.sessionId);
    expect(firstContext?.model).toBe("openai/first-model");
    expect(firstContext?.gatewayToken).toBe("A".repeat(43));
    expect(secondContext?.model).toBe("anthropic/second-model");
    expect(secondContext?.reasoningEffort).toBe("low");
    expect(secondContext?.gatewayToken).toBe("B".repeat(43));
    expect(firstContext?.gatewayBaseUrl).not.toBe(secondContext?.gatewayBaseUrl);
    expect(context.fakeAgent.createSession).toHaveBeenCalledTimes(2);
    await supervisor.close();
  });

  it("retries World startup after a transient first session failure", async () => {
    const context = setup({ failFirstCreate: true });
    const supervisor = await context.supervisorPromise;
    await expect(supervisor.openSession(openInput(context.binding))).rejects.toThrow(
      "world startup failed",
    );
    const opened = await supervisor.openSession(openInput(context.binding));
    expect(opened).toMatchObject({
      sessionId: context.binding.sessionId,
      sandboxId: context.binding.sandboxId,
      runId: "run-1",
      runIncarnationId: expect.any(String),
    });
    expect(context.fakeAgent.createSession).toHaveBeenCalledTimes(2);
    await supervisor.close();
  });

  it("releases a closed worker channel and reconnects with the same binding revision", async () => {
    const context = setup();
    const supervisor = await context.supervisorPromise;
    await supervisor.openSession(openInput(context.binding));
    const first = await context.fakeAgent.resolveContext(context.binding.sessionId);
    expect(first?.gatewayBaseUrl).toBeDefined();
    expect(context.connectSandbox).toHaveBeenCalledTimes(1);
    expect(context.connectSandbox.mock.calls[0]?.[2][runtimeAiHarnessHeader]).toBe("ai-sdk");

    context.sandboxCloseCallbacks[0]!();
    await vi.waitFor(() => expect(context.release).toHaveBeenCalledTimes(1));
    const second = await context.fakeAgent.resolveContext(context.binding.sessionId);
    expect(second?.gatewayBaseUrl).toBeDefined();
    expect(context.connectSandbox).toHaveBeenCalledTimes(2);
    expect(context.connectSandbox.mock.calls[1]?.[2]["x-linksense-binding-revision"]).toBe("1");

    await supervisor.close();
    expect(context.release).toHaveBeenCalledTimes(2);
  });

  it("revokes idle session credentials and worker leases after drive completes", async () => {
    const context = setup({ idleSessionTtlMs: 20 });
    const supervisor = await context.supervisorPromise;
    await supervisor.openSession(openInput(context.binding));
    await context.fakeAgent.resolveContext(context.binding.sessionId);
    await supervisor.drive(context.binding.sessionId);
    await vi.waitFor(() => expect(context.release).toHaveBeenCalledTimes(1));
    expect(await context.fakeAgent.resolveContext(context.binding.sessionId)).toBeUndefined();
    expect(context.sandbox.destroy).toHaveBeenCalledTimes(1);
    await supervisor.close();
  });

  it("rejects non-executable, mismatched or unsupported sessions and shutdown races", async () => {
    const unavailable = setup({ disposition: "unavailable" });
    const unavailableSupervisor = await unavailable.supervisorPromise;
    await expect(unavailableSupervisor.openSession(openInput(unavailable.binding))).rejects.toBeInstanceOf(
      HarnessSupervisorUnavailableError,
    );
    expect(unavailable.fakeAgent.createSession).not.toHaveBeenCalled();
    await unavailableSupervisor.close();

    const mismatch = setup();
    const mismatchSupervisor = await mismatch.supervisorPromise;
    await expect(
      mismatchSupervisor.openSession({
        ...openInput(mismatch.binding),
        ownerId: randomUUID(),
      }),
    ).rejects.toMatchObject({ reasonCode: "binding_mismatch" });
    await expect(
      mismatchSupervisor.openSession({
        ...openInput(mismatch.binding),
        harness: "codex",
      }),
    ).rejects.toMatchObject({ reasonCode: "harness_not_supported" });
    expect(mismatch.fakeAgent.createSession).not.toHaveBeenCalled();
    await mismatchSupervisor.close();
    await expect(mismatchSupervisor.openSession(openInput(mismatch.binding))).rejects.toThrow(
      /shutting down/u,
    );
  });

  it("fences owner leases with epochs, renews them, and revokes on a stale 409", async () => {
    const ownerInstanceId = "controller-owner-a";
    const binding = createBinding({
      ownerInstanceId,
      ownerLeaseEpoch: 3,
      ownerLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      runIncarnationId: "incarnation-1",
      executionScope: {
        workspace: "/home/owner/workspace",
        workspaceHeader: "workspace",
        sandboxId: randomUUID(),
        model: "openai/gpt-5.4",
        modelProviderRevision: 2,
      },
    });
    const context = setup({ binding, ownerInstanceId, leaseTtlMs: 30_000 });
    const supervisor = await context.supervisorPromise;

    const opened = await supervisor.openSession({
      ...openInput(binding),
      runIncarnationId: "incarnation-1",
      executionScope: binding.executionScope!,
    });
    expect(opened).toMatchObject({
      runIncarnationId: "incarnation-1",
      executionScope: binding.executionScope,
    });
    expect(context.bindingClient.attach).toHaveBeenCalledWith(
      expect.objectContaining({ ownerInstanceId }),
    );

    vi.mocked(context.bindingClient.advance).mockResolvedValueOnce({
      applied: true,
      binding: { ...binding, phase: "active", revision: 2 },
    });
    await supervisor.advanceBinding(binding.sessionId, { phase: "active" });
    expect(context.bindingClient.advance).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedOwnerInstanceId: ownerInstanceId,
        expectedLeaseEpoch: 3,
        phase: "active",
      }),
    );

    vi.mocked(context.bindingClient.claim).mockResolvedValueOnce({ binding });
    await (supervisor as unknown as { renewLeases(): Promise<void> }).renewLeases();
    expect(context.bindingClient.claim).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerInstanceId,
        leaseTtlMs: 30_000,
      }),
    );
    expect(await context.fakeAgent.resolveContext(binding.sessionId)).toBeDefined();

    vi.mocked(context.bindingClient.claim).mockRejectedValueOnce(
      new HarnessBindingClientError(409, "stale_owner_lease"),
    );
    await (supervisor as unknown as { renewLeases(): Promise<void> }).renewLeases();
    expect(await context.fakeAgent.resolveContext(binding.sessionId)).toBeUndefined();
    await supervisor.close();
  });

  it("adopts a pre-lease binding by claiming the lease and re-attaching", async () => {
    const binding = createBinding({ ownerInstanceId: null, ownerLeaseEpoch: 0, ownerLeaseExpiresAt: null });
    const ownerInstanceId = "controller-owner-legacy";
    const adopted = {
      ...binding,
      ownerInstanceId,
      ownerLeaseEpoch: 1,
      ownerLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const context = setup({ binding, ownerInstanceId });
    const supervisor = await context.supervisorPromise;
    vi.mocked(context.bindingClient.attach)
      .mockResolvedValueOnce({
        disposition: "unavailable",
        reasonCode: "lease_unavailable",
        binding,
      })
      .mockResolvedValueOnce({
        disposition: "executable",
        reasonCode: null,
        binding: adopted,
      });
    vi.mocked(context.bindingClient.claim).mockResolvedValueOnce({ binding: adopted });

    const opened = await supervisor.openSession(openInput(binding));
    expect(opened.sessionId).toBe(binding.sessionId);
    expect(context.bindingClient.claim).toHaveBeenCalledWith(expect.objectContaining({
      ownerInstanceId,
    }));
    expect(context.bindingClient.attach).toHaveBeenCalledTimes(2);
    await supervisor.close();
  });

  it("claims a binding with the owner lease and reports fencing acquisition", async () => {
    const ownerInstanceId = "controller-owner-b";
    const binding = createBinding({
      ownerInstanceId,
      ownerLeaseEpoch: 5,
      ownerLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const context = setup({ binding, ownerInstanceId, leaseTtlMs: 15_000 });
    const supervisor = await context.supervisorPromise;
    vi.mocked(context.bindingClient.claim).mockResolvedValueOnce({ binding });
    const claimed = await supervisor.claimBinding({
      ownerId: binding.ownerId,
      conversationId: binding.conversationId,
      runtimeGeneration: binding.runtimeGeneration,
      harness: binding.harness,
    });
    expect(claimed).toEqual({ binding, acquired: true });
    expect(context.bindingClient.claim).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerInstanceId,
        leaseTtlMs: 15_000,
      }),
    );

    vi.mocked(context.bindingClient.claim).mockResolvedValueOnce({
      binding: { ...binding, phase: "idle" },
      acquired: false,
    });
    const terminal = await supervisor.claimBinding({
      ownerId: binding.ownerId,
      conversationId: binding.conversationId,
      runtimeGeneration: binding.runtimeGeneration,
      harness: binding.harness,
    });
    expect(terminal.acquired).toBe(false);
    await supervisor.close();
  });

  it("makes the Supervisor opt-in when both World variables are absent", () => {
    expect(loadSupervisorSettingsFromEnv({ DATABASE_URL: "postgresql://db" })).toBeNull();
  });

  it("renews a lease with the fresh server expiry when a slow claim resolves after the old expiry", async () => {
    vi.useFakeTimers();
    const binding = createBinding({
      ownerLeaseExpiresAt: new Date(Date.now() + 30_000).toISOString(),
    });
    const context = setup({ binding, leaseTtlMs: 30_000 });
    const supervisor = await context.supervisorPromise;
    try {
      await supervisor.openSession(openInput(binding));
      const renewedExpiresAt = new Date(Date.now() + 90_000).toISOString();
      vi.mocked(context.bindingClient.claim).mockImplementationOnce(async () => {
        // Simulate API response arriving after the previous local expiry passed.
        vi.setSystemTime(Date.now() + 45_000);
        return {
          acquired: true,
          binding: { ...binding, ownerLeaseExpiresAt: renewedExpiresAt, revision: 2 },
        };
      });
      await (supervisor as unknown as { renewLeases(): Promise<void> }).renewLeases();
      expect(await context.fakeAgent.resolveContext(binding.sessionId)).toBeDefined();
      expect(context.fakeAgent.cancel).not.toHaveBeenCalled();
      await supervisor.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("detaches an idle controller without cancelling a new projection on the same run", async () => {
    vi.useFakeTimers();
    const context = setup({ leaseTtlMs: 30_000 });
    const supervisor = await context.supervisorPromise;
    try {
      const { sessionId } = await supervisor.openSession(openInput(context.binding));
      await supervisor.prompt({ sessionId, prompt: "first turn" });
      await supervisor.drive(sessionId);
      vi.mocked(context.bindingClient.advance).mockResolvedValueOnce({
        applied: true, binding: { ...context.binding, phase: "idle", revision: 2 },
      });
      await supervisor.advanceBinding(sessionId, { phase: "idle" });
      // A new projection can reuse the run before the previous owner's idle timer fires.
      vi.mocked(context.bindingClient.claim).mockRejectedValueOnce(
        new HarnessBindingClientError(409, "stale_owner_lease"),
      );
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await context.fakeAgent.resolveContext(sessionId)).toBeUndefined();
      expect(context.fakeAgent.cancel).not.toHaveBeenCalled();
      expect(context.bindingClient.release).not.toHaveBeenCalled();
    } finally {
      await supervisor.close();
      vi.useRealTimers();
    }
  });

  it("checks the projection before sending an explicit cancel on a reused run", async () => {
    const context = setup({ binding: createBinding({ phase: "active" }) });
    const supervisor = await context.supervisorPromise;
    const { sessionId, projectionTurnId } = context.binding;
    try {
      await supervisor.openSession(openInput(context.binding));
      await expect(supervisor.cancel(sessionId, randomUUID())).rejects.toThrow();
      vi.mocked(context.bindingClient.attach).mockResolvedValueOnce({
        disposition: "executable",
        reasonCode: null,
        binding: { ...context.binding, ownerLeaseEpoch: 2 },
      });
      await expect(supervisor.cancel(sessionId, projectionTurnId)).rejects.toThrow();
      expect(context.fakeAgent.cancel).not.toHaveBeenCalled();
      await supervisor.cancel(sessionId, projectionTurnId);
      await supervisor.revokeSession(sessionId, { reason: "session_revoked" });
      expect(context.fakeAgent.cancel).toHaveBeenCalledTimes(1);
    } finally {
      await supervisor.close();
    }
  });

  it("interrupts the local reader at the last confirmed expiry without cancelling a successor", async () => {
    vi.useFakeTimers();
    const binding = createBinding({
      ownerLeaseExpiresAt: new Date(Date.now() + 15_000).toISOString(),
    });
    const context = setup({ binding, leaseTtlMs: 30_000 });
    const supervisor = await context.supervisorPromise;
    const revoked: HarnessSessionRevokedEvent[] = [];
    supervisor.setSessionRevokedHandler((event) => revoked.push(event));
    try {
      await supervisor.openSession(openInput(binding));
      vi.mocked(context.bindingClient.claim).mockRejectedValue(new Error("api unreachable"));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(revoked).toEqual([]);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(revoked).toEqual([{
        sessionId: binding.sessionId,
        conversationId: binding.conversationId,
        reason: "lease_expired",
        interruptsTurn: true,
      }]);
      expect(context.fakeAgent.cancel).not.toHaveBeenCalled();
      expect(await context.fakeAgent.resolveContext(binding.sessionId)).toBeUndefined();
      await supervisor.close();
      expect(revoked).toHaveLength(1);
      expect(context.fakeAgent.cancel).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never cancels runs or interrupts active turns on idle expiry or default revocation", async () => {
    vi.useFakeTimers();
    const context = setup({ idleSessionTtlMs: 5_000 });
    const supervisor = await context.supervisorPromise;
    const revoked: HarnessSessionRevokedEvent[] = [];
    supervisor.setSessionRevokedHandler((event) => revoked.push(event));
    try {
      await supervisor.openSession(openInput(context.binding));
      await supervisor.prompt({ sessionId: context.binding.sessionId, prompt: "long running task" });
      // Idle timer is armed by prompt() finally; firing it must behave as pure credential cleanup.
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.advanceTimersByTimeAsync(50);
      expect(await context.fakeAgent.resolveContext(context.binding.sessionId)).toBeUndefined();
      expect(revoked).toEqual([{
        sessionId: context.binding.sessionId,
        conversationId: context.binding.conversationId,
        reason: "cleanup",
        interruptsTurn: false,
      }]);
      expect(context.fakeAgent.cancel).not.toHaveBeenCalled();

      await supervisor.openSession(openInput(context.binding));
      revoked.length = 0;
      await supervisor.revokeSession(context.binding.sessionId);
      expect(revoked).toHaveLength(1);
      expect(revoked[0]!.interruptsTurn).toBe(false);
      expect(context.fakeAgent.cancel).not.toHaveBeenCalled();
      await supervisor.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never interrupts in-flight runs on replacement handoff or graceful shutdown", async () => {
    const context = setup();
    const supervisor = await context.supervisorPromise;
    const revoked: HarnessSessionRevokedEvent[] = [];
    supervisor.setSessionRevokedHandler((event) => revoked.push(event));
    await supervisor.openSession(openInput(context.binding));
    // Re-attach / credential rotation on the same durable session is a replacement handoff.
    await supervisor.openSession(openInput(context.binding));
    await supervisor.close();
    expect(revoked.filter((event) => event.interruptsTurn)).toEqual([]);
    expect(context.fakeAgent.cancel).not.toHaveBeenCalled();
  });

  it("rejects lease-lost context resolution with non-retryable HarnessSandboxAuthenticationError", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const binding = createBinding({
      ownerLeaseExpiresAt: new Date(Date.now() + 30_000).toISOString(),
    });
    const context = setup({ binding, leaseTtlMs: 30_000 });
    const supervisor = await context.supervisorPromise;
    try {
      await supervisor.openSession(openInput(binding));
      vi.setSystemTime(Date.now() + 31_000);
      await expect(context.fakeAgent.resolveContext(binding.sessionId)).rejects.toSatisfy(
        (error: unknown) => HarnessSandboxAuthenticationError.isInstance(error),
      );
      await supervisor.close();
    } finally {
      vi.useRealTimers();
    }
  });
});