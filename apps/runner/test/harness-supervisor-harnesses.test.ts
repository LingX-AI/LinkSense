import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  HarnessSupervisor,
  HarnessSupervisorUnavailableError,
} from "../src/controller/harness-supervisor.js";
import type { HarnessBindingClientLike } from "../src/harness/binding-client.js";
import {
  harnessSessionBindingSchema,
  type AiHarnessKind,
  type HarnessSessionBinding,
} from "@linksense/shared";
import type {
  DurableHarnessAgent,
  DurableHarnessSessionContextBase,
  DurableHarnessWorld,
} from "@linksense/ai-adapter/durable-agent";
import type { HarnessWorkerSandbox } from "../src/controller/harness-sandbox-channel.js";

const secret = "s".repeat(40);
const settings = {
  connectionString: "postgresql://world:world@127.0.0.1:5432/world",
  encryptionKeys: [
    {
      id: "k1",
      from: "2020-01-01T00:00:00.000Z",
      key: Buffer.alloc(32, 2).toString("base64"),
    },
  ],
  deploymentId: "linksense-harness-v1",
  queueConcurrency: 1,
  maxPoolSize: 4,
};

const agentIds: Record<AiHarnessKind, string> = {
  "ai-sdk": "linksense-ai-sdk-v1",
  codex: "linksense-codex-v1",
  claude: "linksense-claude-v1",
  pi: "linksense-pi-v1",
  dsh: "linksense-dsh-journal",
};

function bindingFor(harness: AiHarnessKind): HarnessSessionBinding {
  const sessionId = randomUUID();
  return harnessSessionBindingSchema.parse({
    ownerId: randomUUID(),
    conversationId: randomUUID(),
    runtimeGeneration: randomUUID(),
    harness,
    agentId: agentIds[harness],
    sessionId,
    sandboxId: sessionId,
    runId: `run-${harness}`,
    deploymentId: settings.deploymentId,
    projectionTurnId: randomUUID(),
    submissionId: null,
    operationFingerprint: `fingerprint-${harness}`,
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
  });
}

function fakeAgent() {
  const createSession = vi.fn(async (input: { sessionId: string; sandboxId: string; runId?: string }) => ({
    sessionId: input.sessionId,
    sandboxId: input.sandboxId,
    runId: input.runId ?? "run-created",
  }));
  const prompt = vi.fn(async () => ({ submissionId: "submission-1" }));
  const drive = vi.fn(async () => ({ status: "completed" }));
  const readStream = vi.fn(async () => ({ text: "ok" }));
  return {
    createSession,
    prompt,
    drive,
    readStream,
    agent: { createSession, prompt, drive, readStream } as unknown as DurableHarnessAgent,
  };
}

function fakeSandbox() {
  return {
    sandbox: {
      nativeGatewayBaseUrl: "http://127.0.0.1:1234/v1",
      destroy: vi.fn(async () => undefined),
      gatewayRequest: vi.fn(async (options: { onHead(status: number, headers: Record<string, string>): void; onChunk(chunk: Uint8Array): Promise<void> | void }) => {
        options.onHead(200, { "content-type": "application/json" });
        await options.onChunk(Buffer.from("{}"));
      }),
    } as unknown as HarnessWorkerSandbox,
    release: vi.fn(async () => undefined),
  };
}

describe("HarnessSupervisor durable harness definitions", () => {
  it("registers four stable V2 agents, dispatches each harness to its agent, and keeps contexts harness-scoped", async () => {
    const harnesses: Array<Exclude<AiHarnessKind, "dsh">> = ["ai-sdk", "codex", "claude", "pi"];
    const bindings = new Map(harnesses.map((harness) => [harness, bindingFor(harness)]));
    const agents = new Map(harnesses.map((harness) => [harness, fakeAgent()]));
    const resolvers = new Map<
      string,
      (sessionId: string) => Promise<DurableHarnessSessionContextBase | undefined> | DurableHarnessSessionContextBase | undefined
    >();
    const bindingClient: HarnessBindingClientLike = {
      pendingRun: vi.fn(async () => ({ pending: false })),
      probe: vi.fn(async () => undefined),
      attach: vi.fn(async (input) => ({
        disposition: "executable" as const,
        reasonCode: null,
        binding: bindings.get(input.harness)!,
      })),
      reserve: vi.fn(async () => { throw new Error("not used"); }),
      advance: vi.fn(async () => { throw new Error("not used"); }),
      claim: vi.fn(async (input) => ({
        binding: bindings.get(input.harness)!,
      })),
      release: vi.fn(async (input) => ({
        binding: bindings.get(input.harness)!,
      })),
    };
    const worldClose = vi.fn(async () => undefined);
    const supervisor = await HarnessSupervisor.create({
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      bindingClient,
      openWorkerEndpoint: vi.fn(async () => ({ endpoint: "http://127.0.0.1:1", release: vi.fn(async () => undefined) })),
      sharedSecret: secret,
      worldSettings: settings,
      ownerInstanceId: "controller-test",
      migrate: vi.fn(async () => undefined),
      createWorld: vi.fn(() => ({ close: worldClose, start: vi.fn(async () => undefined) }) as unknown as DurableHarnessWorld),
      createAgentForHarness: vi.fn((harness, _world, resolveContext) => {
        resolvers.set(harness, resolveContext);
        return agents.get(harness)!.agent;
      }),
      connectSandbox: vi.fn(async () => fakeSandbox().sandbox),
    });
    try {
      expect(supervisor.registeredAgentIds()).toEqual(Object.values(agentIds).slice(0, 4));
      expect(supervisor.agentId).toBe("linksense-ai-sdk-v1");

      const dshBinding = bindingFor("dsh");
      await expect(supervisor.openSession({
        ownerId: dshBinding.ownerId,
        conversationId: dshBinding.conversationId,
        runtimeGeneration: dshBinding.runtimeGeneration,
        harness: "dsh",
        model: "openai/gpt-5.4",
        reasoningEffort: "high",
        gatewayToken: "D".repeat(43),
      })).rejects.toMatchObject({
        reasonCode: "harness_not_supported",
      });

      for (const harness of harnesses) {
        const binding = bindings.get(harness)!;
        const opened = await supervisor.openSession({
          ownerId: binding.ownerId,
          conversationId: binding.conversationId,
          runtimeGeneration: binding.runtimeGeneration,
          harness,
          model: `model-${harness}`,
          reasoningEffort: "high",
          gatewayToken: "T".repeat(43),
          ...(harness === "codex" ? { collaborationMode: "plan" as const } : {}),
          ...(harness === "claude" ? { contextWindow: 200_000 } : {}),
          ...(harness === "pi" ? { contextWindow: 128_000 } : {}),
        });
        expect(opened).toMatchObject({
          sessionId: binding.sessionId,
          sandboxId: binding.sandboxId,
          runId: `run-${harness}`,
          runIncarnationId: expect.any(String),
        });
        expect(agents.get(harness)!.createSession).toHaveBeenCalledWith({
          sessionId: binding.sessionId,
          sandboxId: binding.sandboxId,
          runId: `run-${harness}`,
        });
        const resolved = await resolvers.get(harness)!(binding.sessionId);
        expect(resolved).toMatchObject({
          model: `model-${harness}`,
          gatewayToken: "T".repeat(43),
        });
        // A resolver for one harness never authorizes a session bound to another.
        const otherHarness = harness === "ai-sdk" ? "codex" : "ai-sdk";
        expect(await resolvers.get(otherHarness)!(binding.sessionId)).toBeUndefined();
      }

      // Promise input drives the selected harness's own agent.
      const codexBinding = bindings.get("codex")!;
      await supervisor.prompt({ sessionId: codexBinding.sessionId, prompt: "hello" });
      await supervisor.drive(codexBinding.sessionId);
      expect(agents.get("codex")!.prompt).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: "hello", options: { sessionId: codexBinding.sessionId } }),
      );
      expect(agents.get("codex")!.drive).toHaveBeenCalledTimes(1);
      expect(agents.get("ai-sdk")!.drive).not.toHaveBeenCalled();
    } finally {
      await supervisor.close();
      expect(worldClose).toHaveBeenCalledTimes(1);
    }
  });

  it("still reports an unavailable harness when a test seam omits another definition", async () => {
    const binding = bindingFor("codex");
    const bindingClient: HarnessBindingClientLike = {
      pendingRun: vi.fn(async () => ({ pending: false })),
      probe: vi.fn(async () => undefined),
      attach: vi.fn(async () => ({
        disposition: "executable" as const,
        reasonCode: null,
        binding,
      })),
      reserve: vi.fn(async () => { throw new Error("not used"); }),
      advance: vi.fn(async () => { throw new Error("not used"); }),
      claim: vi.fn(async () => ({ binding })),
      release: vi.fn(async () => ({ binding })),
    };
    const supervisor = await HarnessSupervisor.create({
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      bindingClient,
      openWorkerEndpoint: vi.fn(async () => ({ endpoint: "http://127.0.0.1:1", release: vi.fn(async () => undefined) })),
      sharedSecret: secret,
      worldSettings: settings,
      migrate: vi.fn(async () => undefined),
      createWorld: vi.fn(() => ({ close: vi.fn(async () => undefined), start: vi.fn(async () => undefined) }) as unknown as DurableHarnessWorld),
      createAgent: vi.fn(() => fakeAgent().agent),
    });
    try {
      const error = await supervisor.openSession({
        ownerId: binding.ownerId,
        conversationId: binding.conversationId,
        runtimeGeneration: binding.runtimeGeneration,
        harness: "codex",
        model: "m",
        reasoningEffort: "high",
        gatewayToken: "T".repeat(43),
      }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(HarnessSupervisorUnavailableError);
      expect(error).toMatchObject({ reasonCode: "harness_not_supported" });
    } finally {
      await supervisor.close();
    }
  });
});
