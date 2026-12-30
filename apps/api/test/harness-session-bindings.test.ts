import { randomUUID } from "node:crypto";

import type {
  AiHarnessKind,
  RunnerHarnessSessionAdvanceInput,
  RunnerHarnessSessionAttachInput,
  RunnerHarnessRecoveryRuntime,
  RunnerHarnessSessionReserveInput,
} from "@linksense/shared";
import { describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "../src/generated/prisma/client.js";
import { AppError } from "../src/lib/errors.js";
import {
  HarnessSessionBindingService,
  type HarnessSessionModelRuntimeResolver,
} from "../src/modules/conversations/harness-session-bindings.js";

const OWNER_ID = "10000000-0000-4000-8000-000000000011";
const OTHER_OWNER_ID = "10000000-0000-4000-8000-000000000012";
const CONVERSATION_ID = "20000000-0000-4000-8000-000000000011";
const RUNTIME_GENERATION = "30000000-0000-4000-8000-000000000011";
const TURN_ONE = "40000000-0000-4000-8000-000000000011";
const TURN_TWO = "40000000-0000-4000-8000-000000000012";
const DEPLOYMENT_ID = "linksense-deploy-v1";

type ConversationRow = {
  id: string;
  ownerId: string;
  runtimeGeneration: string;
  aiHarness: AiHarnessKind;
  archiveStatus: string;
  applicationId: string | null;
  codexThreadId: string | null;
};
type TurnRow = {
  id: string;
  taskKind: string;
  collaborationMode: string;
  conversationId: string;
  submittedBy: string;
  status: string;
  errorCode: string | null;
  codexThreadId: string | null;
  codexTurnId: string | null;
  interruptRequestedAt: Date | null;
  model: string | null;
  reasoningEffort: string | null;
  capabilityGeneration: string;
  capabilitiesJson: [];
  mcpGeneration: string;
  mcpServersJson: [];
};
type IntentRow = {
  projectionTurnId: string;
  taskKind: string;
  collaborationMode: string;
  ownerId: string;
  conversationId: string;
  runtimeGeneration: string;
  aiHarness: AiHarnessKind;
  applicationId: string | null;
  runnerStatus: string;
  model: string | null;
  reasoningEffort: string | null;
  capabilityGeneration: string;
  capabilitiesJson: [];
  mcpGeneration: string;
  mcpServersJson: [];
};
type BindingRow = {
  conversationId: string;
  runtimeGeneration: string;
  harness: AiHarnessKind;
  ownerId: string;
  agentId: string;
  sessionId: string;
  sandboxId: string;
  runId: string | null;
  deploymentId: string;
  projectionTurnId: string;
  submissionId: string | null;
  operationFingerprint: string;
  phase: string;
  revision: number;
  providerRevision: string | null;
  capabilityGeneration: string | null;
  mcpGeneration: string | null;
  ownerInstanceId: string | null;
  ownerLeaseEpoch: number;
  ownerLeaseExpiresAt: Date | null;
  runIncarnationId: string | null;
  executionScopeJson: unknown;
  createdAt: Date;
  updatedAt: Date;
};

function bindingKey(where: {
  conversationId_runtimeGeneration_harness: {
    conversationId: string;
    runtimeGeneration: string;
    harness: string;
  };
}): string {
  const key = where.conversationId_runtimeGeneration_harness;
  return `${key.conversationId}|${key.runtimeGeneration}|${key.harness}`;
}

class FakePrisma {
  readonly conversations = new Map<string, ConversationRow>();
  readonly turns = new Map<string, TurnRow>();
  readonly intents = new Map<string, IntentRow>();
  readonly messageHistory = new Set<string>();
  readonly bindings = new Map<string, BindingRow>();
  readonly updateManyCalls: Array<Record<string, unknown>> = [];

  readonly tx = {
    $queryRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      const id = String(values[0]);
      return this.conversations.has(id) ? [{ id }] : [];
    },
    conversation: {
      findFirst: async ({ where }: { where: { id: string; ownerId: string } }) => {
        const row = this.conversations.get(where.id);
        if (!row || row.ownerId !== where.ownerId) return null;
        return { ...row };
      },
    },
    conversationMessage: {
      findFirst: async ({ where }: { where: { conversationId: string } }) =>
        this.messageHistory.has(where.conversationId) ? { id: "previous-message" } : null,
    },
    conversationTurn: {
      findFirst: async ({ where }: { where: { conversationId: string } }) =>
        [...this.turns.values()].find((turn) => turn.conversationId === where.conversationId) ?? null,
      findUnique: async ({ where }: { where: { id: string } }) => {
        const row = this.turns.get(where.id);
        return row ? { ...row } : null;
      },
    },
    conversationTurnStartIntent: {
      findUnique: async ({
        where,
      }: {
        where: { projectionTurnId: string };
      }) => {
        const row = this.intents.get(where.projectionTurnId);
        return row ? { ...row } : null;
      },
    },
    harnessSessionBinding: {
      findUnique: async (args: { where: Parameters<typeof bindingKey>[0] | { runId: string } }) => {
        const where = args.where;
        if ("runId" in where) {
          return [...this.bindings.values()].find((row) => row.runId === where.runId) ?? null;
        }
        const row = this.bindings.get(bindingKey(where));
        return row ? { ...row } : null;
      },
      create: async ({ data }: { data: Omit<BindingRow, "createdAt" | "updatedAt"> & { createdAt: Date; updatedAt: Date } }) => {
        const key = `${data.conversationId}|${data.runtimeGeneration}|${data.harness}`;
        if (this.bindings.has(key)) throw new Error("unique constraint");
        if (
          data.runId !== null &&
          [...this.bindings.values()].some((binding) => binding.runId === data.runId)
        ) {
          throw new Error("unique run constraint");
        }
        const row: BindingRow = {
          ...data,
          executionScopeJson:
            data.executionScopeJson !== null &&
            typeof data.executionScopeJson === "object" &&
            "workspace" in data.executionScopeJson
              ? data.executionScopeJson
              : null,
        };
        this.bindings.set(key, row);
        return { ...row };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: {
          conversationId: string;
          runtimeGeneration: string;
          harness: string;
          revision: number;
          phase?: string;
          runId?: string | null;
          ownerInstanceId?: string | null;
          ownerLeaseEpoch?: number;
        };
        data: Partial<BindingRow>;
      }) => {
        this.updateManyCalls.push({ where, data });
        if ("conversationId_runtimeGeneration_harness" in where) {
          throw new Error("Prisma updateMany does not accept compound unique selectors");
        }
        const key = `${where.conversationId}|${where.runtimeGeneration}|${where.harness}`;
        const row = this.bindings.get(key);
        if (
          !row ||
          row.revision !== where.revision ||
          (where.phase !== undefined && row.phase !== where.phase) ||
          (where.runId !== undefined && row.runId !== where.runId) ||
          (where.ownerInstanceId !== undefined &&
            row.ownerInstanceId !== where.ownerInstanceId) ||
          (where.ownerLeaseEpoch !== undefined &&
            row.ownerLeaseEpoch !== where.ownerLeaseEpoch)
        ) {
          return { count: 0 };
        }
        if (
          data.runId !== undefined &&
          data.runId !== null &&
          data.runId !== row.runId &&
          [...this.bindings.values()].some(
            (binding) => binding !== row && binding.runId === data.runId,
          )
        ) {
          throw new Error("unique run constraint");
        }
        const applied =
          "executionScopeJson" in data &&
          !(
            data.executionScopeJson !== null &&
            typeof data.executionScopeJson === "object" &&
            "workspace" in data.executionScopeJson
          )
            ? { ...data, executionScopeJson: null }
            : data;
        Object.assign(row, applied);
        return { count: 1 };
      },
    },
  };

  readonly prisma = {
    $transaction: async <T>(
      callback: (tx: typeof this.tx) => Promise<T>,
    ): Promise<T> => callback(this.tx),
    conversation: this.tx.conversation,
    conversationTurn: this.tx.conversationTurn,
    conversationTurnStartIntent: this.tx.conversationTurnStartIntent,
    harnessSessionBinding: this.tx.harnessSessionBinding,
  };

  addConversation(overrides: Partial<ConversationRow> = {}): ConversationRow {
    const row: ConversationRow = {
      id: CONVERSATION_ID,
      ownerId: OWNER_ID,
      runtimeGeneration: RUNTIME_GENERATION,
      aiHarness: "ai-sdk",
      archiveStatus: "active",
      applicationId: null,
      codexThreadId: null,
      ...overrides,
    };
    this.conversations.set(row.id, row);
    return row;
  }

  addTurn(overrides: Partial<TurnRow> = {}): TurnRow {
    const row: TurnRow = {
      taskKind: "turn", collaborationMode: "plan",
      id: TURN_ONE,
      conversationId: CONVERSATION_ID,
      submittedBy: OWNER_ID,
      status: "running",
      errorCode: null,
      codexThreadId: null,
      codexTurnId: null,
      interruptRequestedAt: null,
      model: "model-original",
      reasoningEffort: "medium",
      capabilityGeneration: "a".repeat(64),
      capabilitiesJson: [],
      mcpGeneration: "b".repeat(64),
      mcpServersJson: [],
      ...overrides,
    };
    this.turns.set(row.id, row);
    return row;
  }

  addIntent(overrides: Partial<IntentRow> = {}): IntentRow {
    const row: IntentRow = {
      taskKind: "turn", collaborationMode: "plan",
      projectionTurnId: TURN_ONE,
      ownerId: OWNER_ID,
      conversationId: CONVERSATION_ID,
      runtimeGeneration: RUNTIME_GENERATION,
      aiHarness: "ai-sdk",
      applicationId: null,
      runnerStatus: "prepared",
      model: "model-original",
      reasoningEffort: "medium",
      capabilityGeneration: "a".repeat(64),
      capabilitiesJson: [],
      mcpGeneration: "b".repeat(64),
      mcpServersJson: [],
      ...overrides,
    };
    this.intents.set(row.projectionTurnId, row);
    return row;
  }
}

function fixture(options: { withModels?: boolean } = {}) {
  const db = new FakePrisma();
  db.addConversation();
  const models: HarnessSessionModelRuntimeResolver = {
    resolveRuntime: vi.fn().mockResolvedValue({}),
  };
  const runtime: RunnerHarnessRecoveryRuntime = {
    model: "model-original",
    reasoningEffort: "medium",
    modelProvider: {
      revision: 1, baseUrl: "https://models.example.test/v1",
      protocolMode: "native_responses", apiKey: "test-model-key",
    },
    appServerProcessLimit: 2,
  };
  const resolveHarnessSessionRecoveryRuntime = vi.fn().mockResolvedValue(runtime);
  const service = new HarnessSessionBindingService(
    db.prisma as unknown as PrismaClient,
    options.withModels === false ? undefined : models,
    { resolveHarnessSessionRecoveryRuntime },
  );
  return { db, models, service, runtime, resolveHarnessSessionRecoveryRuntime };
}

function reserveInput(
  overrides: Partial<RunnerHarnessSessionReserveInput> = {},
): RunnerHarnessSessionReserveInput {
  return {
    ownerId: OWNER_ID,
    conversationId: CONVERSATION_ID,
    runtimeGeneration: RUNTIME_GENERATION,
    harness: "ai-sdk",
    projectionTurnId: TURN_ONE,
    operationFingerprint: "fingerprint-one",
    deploymentId: DEPLOYMENT_ID,
    providerRevision: "provider-rev-1",
    capabilityGeneration: "a".repeat(64),
    mcpGeneration: "b".repeat(64),
    ...overrides,
  };
}

function advanceInput(
  overrides: Partial<RunnerHarnessSessionAdvanceInput> = {},
): RunnerHarnessSessionAdvanceInput {
  return {
    ownerId: OWNER_ID,
    conversationId: CONVERSATION_ID,
    runtimeGeneration: RUNTIME_GENERATION,
    harness: "ai-sdk",
    projectionTurnId: TURN_ONE,
    expectedRevision: 1,
    ...overrides,
  };
}

function attachInput(
  overrides: Partial<RunnerHarnessSessionAttachInput> = {},
): RunnerHarnessSessionAttachInput {
  return {
    ownerId: OWNER_ID,
    conversationId: CONVERSATION_ID,
    runtimeGeneration: RUNTIME_GENERATION,
    harness: "ai-sdk",
    deploymentId: DEPLOYMENT_ID,
    ...overrides,
  };
}

async function expectAppError(
  action: () => Promise<unknown>,
  code: string,
): Promise<void> {
  await expect(action()).rejects.toSatisfy(
    (error: unknown) => error instanceof AppError && error.code === code,
  );
}

describe("HarnessSessionBindingService.pendingRun", () => {
  it("recognizes a pre-lease active run without authorizing another deployment or a terminal run", async () => {
    const { db, service } = fixture();
    db.addTurn();
    await service.reserve(reserveInput());
    const input = { runId: "wrun_existing", deploymentId: DEPLOYMENT_ID };
    expect(await service.pendingRun(input)).toEqual({ pending: false });
    await service.advance(advanceInput({ runId: input.runId, phase: "active" }));
    expect(await service.pendingRun(input)).toEqual({ pending: true });
    expect(await service.pendingRun({ ...input, deploymentId: "other" })).toEqual({ pending: false });
    db.addConversation({ ownerId: OTHER_OWNER_ID });
    expect(await service.pendingRun(input)).toEqual({ pending: false });
    db.addConversation();
    await service.advance(advanceInput({ expectedRevision: 2, phase: "interrupted" }));
    expect(await service.pendingRun(input)).toEqual({ pending: false });
  });
});

describe("HarnessSessionBindingService.route", () => {
  const identity = {
    conversationId: CONVERSATION_ID,
    ownerId: OWNER_ID,
    harness: "ai-sdk" as const,
  };

  it("distinguishes a pending first start, legacy history, and an existing World binding", async () => {
    const { db, service } = fixture();
    db.addIntent();
    await expect(service.route(identity)).resolves.toEqual({ backend: "unbound" });

    db.messageHistory.add(CONVERSATION_ID);
    await expect(service.route(identity)).resolves.toEqual({ backend: "legacy" });
    db.messageHistory.clear();
    db.addTurn({ status: "completed" });
    await expect(service.route(identity)).resolves.toEqual({ backend: "legacy" });

    await service.reserve(reserveInput());
    await service.advance(advanceInput({ phase: "failed" }));
    await expect(service.route(identity)).resolves.toEqual({ backend: "world" });
  });

  it("validates the owner, current generation and application scope before routing", async () => {
    const { db, service } = fixture();
    await expectAppError(
      () => service.route({ ...identity, ownerId: OTHER_OWNER_ID }),
      "CONVERSATION_NOT_FOUND",
    );
    await expectAppError(
      () => service.route({ ...identity, runtimeGeneration: randomUUID() }),
      "CONFLICT",
    );
    const applicationId = randomUUID();
    db.addConversation({ applicationId });
    await expectAppError(() => service.route(identity), "FORBIDDEN");
    await expect(service.route({
      ...identity, serviceSessionId: applicationId, runtimeGeneration: RUNTIME_GENERATION,
    })).resolves.toEqual({ backend: "unbound" });
  });
});

describe("HarnessSessionBindingService.reserve", () => {
  it("creates a stable session identity once and treats an identical reserve as idempotent", async () => {
    const { service } = fixture();

    const first = await service.reserve(reserveInput());
    expect(first.created).toBe(true);
    expect(first.binding).toMatchObject({
      ownerId: OWNER_ID,
      conversationId: CONVERSATION_ID,
      runtimeGeneration: RUNTIME_GENERATION,
      harness: "ai-sdk",
      agentId: "linksense-ai-sdk-v1",
      runId: null,
      deploymentId: DEPLOYMENT_ID,
      projectionTurnId: TURN_ONE,
      submissionId: null,
      operationFingerprint: "fingerprint-one",
      phase: "reserved",
      revision: 1,
      providerRevision: "provider-rev-1",
      capabilityGeneration: "a".repeat(64),
      mcpGeneration: "b".repeat(64),
    });
    expect(first.binding.sessionId).toBe(first.binding.sandboxId);

    const repeated = await service.reserve(reserveInput());
    expect(repeated.created).toBe(false);
    expect(repeated.binding).toEqual(first.binding);

    await expectAppError(
      () => service.reserve(reserveInput({ operationFingerprint: "different" })),
      "CONFLICT",
    );
  });

  it("rejects another active turn and failed bindings, but rotates the turn on a completed idle binding", async () => {
    const { db, service } = fixture();
    db.addTurn({ status: "running" });
    const first = await service.reserve(reserveInput());
    await service.advance(
      advanceInput({
        runId: "wrun_one",
        submissionId: "sub_one",
        phase: "active",
      }),
    );

    await expectAppError(
      () => service.reserve(reserveInput({ projectionTurnId: TURN_TWO })),
      "CONFLICT",
    );

    const activated = await service.advance(
      advanceInput({ expectedRevision: 2, phase: "idle" }),
    );
    expect(activated.binding.revision).toBe(3);
    await expectAppError(
      () => service.reserve(reserveInput({ projectionTurnId: TURN_TWO })),
      "CONFLICT",
    );

    db.addTurn({ status: "completed" });
    const next = await service.reserve(
      reserveInput({
        projectionTurnId: TURN_TWO,
        operationFingerprint: "fingerprint-two",
      }),
    );
    expect(next.created).toBe(false);
    expect(next.binding).toMatchObject({
      sessionId: first.binding.sessionId,
      sandboxId: first.binding.sandboxId,
      runId: "wrun_one",
      projectionTurnId: TURN_TWO,
      operationFingerprint: "fingerprint-two",
      submissionId: null,
      phase: "reserved",
      revision: 4,
    });

    const failedFixture = fixture();
    failedFixture.db.addTurn({ status: "running" });
    await failedFixture.service.reserve(reserveInput());
    await failedFixture.service.advance(
      advanceInput({ runId: "wrun_failed", phase: "failed" }),
    );
    await expectAppError(
      () =>
        failedFixture.service.reserve(
          reserveInput({
            projectionTurnId: TURN_TWO,
            operationFingerprint: "fingerprint-two",
          }),
        ),
      "CONFLICT",
    );
  });

  it.each(["AI_HARNESS_OUTPUT_LIMIT", "AI_HARNESS_NO_OUTPUT", "ARTIFACT_DELIVERY_FAILED"])(
    "allows a new Codex turn on the same idle World session after %s",
    async (errorCode) => {
      const { db, service } = fixture();
      const controller = { harness: "codex", ownerInstanceId: "controller" } as const;
      db.addConversation({ aiHarness: controller.harness });
      db.addTurn();
      const { binding: first } = await service.reserve(reserveInput(controller));
      await service.advance(advanceInput({
        harness: controller.harness, runId: "wrun_one", submissionId: "sub_one", phase: "active",
      }));
      await service.advance(advanceInput({ harness: controller.harness, expectedRevision: 2, phase: "idle" }));
      db.addTurn({ status: "failed", errorCode });
      db.addIntent({ aiHarness: controller.harness, projectionTurnId: TURN_TWO });

      const next = reserveInput({ ...controller, projectionTurnId: TURN_TWO, operationFingerprint: "fingerprint-two" });
      await expectAppError(() => service.reserve({ ...next, deploymentId: "other" }), "CONFLICT");
      const { binding } = await service.reserve(next);
      expect(binding).toMatchObject({
        sessionId: first.sessionId, sandboxId: first.sandboxId, runId: "wrun_one",
        phase: "reserved", projectionTurnId: TURN_TWO, submissionId: null, ownerLeaseEpoch: 2,
      });
      await expect(service.attach(attachInput(controller))).resolves.toMatchObject({
        disposition: "executable", binding,
      });
      expect(db.turns.get(TURN_ONE)).toMatchObject({ status: "failed", errorCode });
    },
  );

  it.each([
    { status: "failed", errorCode: null },
    { status: "failed", errorCode: "AI_HARNESS_TURN_FAILED" },
    { status: "interrupted", errorCode: "AI_HARNESS_OUTPUT_LIMIT" },
    { status: "interrupted", errorCode: "ARTIFACT_DELIVERY_FAILED" },
    { status: "failed", errorCode: "ARTIFACT_DELIVERY_FAILED", submittedBy: OTHER_OWNER_ID },
  ])("rejects reuse of an idle binding after $status with $errorCode", async (turn) => {
    const { db, service } = fixture();
    db.addTurn(turn);
    await service.reserve(reserveInput());
    await service.advance(advanceInput({ runId: "wrun_one", phase: "active" }));
    await service.advance(advanceInput({ expectedRevision: 2, phase: "idle" }));
    await expectAppError(() => service.reserve(reserveInput({ projectionTurnId: TURN_TWO })), "CONFLICT");
  });

  it.each(["failed", "interrupted"] as const)(
    "rotates a %s binding only for a new prepared projection after its previous turn settles",
    async (phase) => {
      const { db, service } = fixture();
      db.addTurn();
      const { binding: first } = await service.reserve(reserveInput({ ownerInstanceId: "old" }));
      const { binding: terminal } = await service.advance(advanceInput({
        runId: "old-run", submissionId: "old-submission", phase,
      }));
      const next = reserveInput({
        projectionTurnId: TURN_TWO, operationFingerprint: "fingerprint-two",
        ownerInstanceId: "new",
      });
      db.addIntent({ projectionTurnId: TURN_TWO });
      await expectAppError(() => service.reserve(next), "CONFLICT");

      db.addTurn({ status: phase });
      db.intents.delete(TURN_TWO);
      await expectAppError(() => service.reserve(next), "CONFLICT");
      await expect(service.reserve(reserveInput({ ownerInstanceId: "new" })))
        .resolves.toEqual({ binding: terminal, created: false });

      db.addIntent({ projectionTurnId: TURN_TWO });
      const replacement = await service.reserve(next);
      expect(replacement.binding).toMatchObject({
        phase: "reserved", projectionTurnId: TURN_TWO, runId: null,
        submissionId: null, runIncarnationId: null, executionScope: null,
        ownerInstanceId: "new", ownerLeaseEpoch: 2, revision: terminal.revision + 1,
      });
      expect(replacement.binding.sessionId).toBe(replacement.binding.sandboxId);
      expect(replacement.binding.sessionId).not.toBe(first.sessionId);
      const repeated = await service.reserve(next);
      expect(repeated.binding.sessionId).toBe(replacement.binding.sessionId);
      expect(repeated.binding.revision).toBe(replacement.binding.revision);
      expect(repeated.binding.ownerLeaseEpoch).toBe(replacement.binding.ownerLeaseEpoch);
    },
  );

  it("keeps a terminal binding fenced while its unprojected start intent is unsettled", async () => {
    const { db, service } = fixture();
    await service.reserve(reserveInput());
    await service.advance(advanceInput({ phase: "failed" }));
    db.addIntent({ runnerStatus: "release_pending" });
    db.addIntent({ projectionTurnId: TURN_TWO });
    const next = reserveInput({ projectionTurnId: TURN_TWO });
    await expectAppError(() => service.reserve(next), "CONFLICT");
    db.intents.delete(TURN_ONE);
    await expect(service.reserve(next)).resolves.toMatchObject({
      binding: { projectionTurnId: TURN_TWO, phase: "reserved", ownerLeaseEpoch: 1 },
    });
  });

  it("recovers a reused run only after its pre-submit reservation and start intent have expired", async () => {
    const { db, service } = fixture();
    db.addTurn({ status: "completed" });
    const first = await service.reserve(reserveInput({ ownerInstanceId: "old" }));
    const fence = { expectedLeaseEpoch: 1, expectedOwnerInstanceId: "old" };
    await service.advance(advanceInput({
      ...fence, runId: "run-first", submissionId: "sub-first", phase: "active",
    }));
    await service.advance(advanceInput({ ...fence, expectedRevision: 2, phase: "idle" }));

    db.addIntent({ projectionTurnId: TURN_TWO });
    const second = await service.reserve(reserveInput({
      ownerInstanceId: "old", projectionTurnId: TURN_TWO, operationFingerprint: "second",
    }));
    expect(second.binding).toMatchObject({
      sessionId: first.binding.sessionId, phase: "reserved", runId: "run-first", submissionId: null,
    });

    const next = reserveInput({
      projectionTurnId: randomUUID(), operationFingerprint: "third", ownerInstanceId: "new",
    });
    db.addIntent({ projectionTurnId: next.projectionTurnId });
    db.intents.delete(TURN_TWO);
    await expectAppError(() => service.reserve(next), "CONFLICT");
    const [row] = db.bindings.values();
    if (!row) throw new Error("expected reservation");
    row.ownerLeaseExpiresAt = new Date(0);
    db.addIntent({ projectionTurnId: TURN_TWO, runnerStatus: "release_pending" });
    await expectAppError(() => service.reserve(next), "CONFLICT");
    db.intents.delete(TURN_TWO);
    await expectAppError(() => service.reserve({ ...next, deploymentId: "another-build" }), "CONFLICT");
    await expectAppError(() => service.reserve({ ...next, projectionTurnId: randomUUID() }), "CONFLICT");
    const replacement = await service.reserve(next);
    expect(replacement.binding).toMatchObject({
      sessionId: first.binding.sessionId, sandboxId: first.binding.sandboxId,
      phase: "reserved", runId: "run-first", projectionTurnId: next.projectionTurnId,
      ownerInstanceId: "new", ownerLeaseEpoch: 3, submissionId: null,
    });
    await expectAppError(() => service.advance(advanceInput({
      projectionTurnId: TURN_TWO, expectedRevision: second.binding.revision,
      expectedLeaseEpoch: 2, expectedOwnerInstanceId: "old", phase: "active",
    })), "CONFLICT");
  });

  it("replaces an empty abandoned reservation only after its lease expires", async () => {
    const { db, service } = fixture();
    const { binding } = await service.reserve(reserveInput({ ownerInstanceId: "old" }));
    db.addIntent({ projectionTurnId: TURN_TWO });
    const next = reserveInput({ projectionTurnId: TURN_TWO, ownerInstanceId: "new" });
    await expectAppError(() => service.reserve(next), "CONFLICT");

    const [previous] = db.bindings.values();
    if (!previous) throw new Error("expected reservation");
    previous.ownerLeaseExpiresAt = new Date(0);
    const replacement = await service.reserve(next);
    expect(replacement.binding).toMatchObject({
      phase: "reserved", runId: null, projectionTurnId: TURN_TWO,
      ownerInstanceId: "new", ownerLeaseEpoch: 2, revision: 2,
    });
    expect(replacement.binding.sessionId).not.toBe(binding.sessionId);
  });

  it("rejects stale generations, mismatched harnesses, archived conversations, and invalid service scope", async () => {
    const { db, service } = fixture();
    await expectAppError(
      () => service.reserve(reserveInput({ ownerId: OTHER_OWNER_ID })),
      "CONVERSATION_NOT_FOUND",
    );
    await expectAppError(
      () => service.reserve(reserveInput({ runtimeGeneration: randomUUID() })),
      "CONFLICT",
    );
    await expectAppError(
      () => service.reserve(reserveInput({ harness: "claude" })),
      "CONFLICT",
    );

    db.conversations.set(CONVERSATION_ID, {
      ...db.conversations.get(CONVERSATION_ID)!,
      archiveStatus: "archived",
    });
    await expectAppError(() => service.reserve(reserveInput()), "CONFLICT");

    const applicationId = "50000000-0000-4000-8000-000000000011";
    db.conversations.set(CONVERSATION_ID, {
      ...db.conversations.get(CONVERSATION_ID)!,
      archiveStatus: "active",
      applicationId,
    });
    await expectAppError(() => service.reserve(reserveInput()), "FORBIDDEN");
    await expectAppError(
      () => service.reserve(reserveInput({ serviceSessionId: randomUUID() })),
      "FORBIDDEN",
    );
    const applied = await service.reserve(
      reserveInput({ serviceSessionId: applicationId }),
    );
    expect(applied.created).toBe(true);
  });
});

describe("HarnessSessionBindingService.advance", () => {
  it("applies conditional revisions, idempotent receipts, and rejects overwrites or stale writes", async () => {
    const { db, service } = fixture();
    db.addTurn();
    await service.reserve(reserveInput());

    await expectAppError(
      () => service.advance(advanceInput({ phase: "active" })),
      "CONFLICT",
    );
    const run = await service.advance(
      advanceInput({ runId: "wrun_one", expectedRevision: 1 }),
    );
    expect(run.applied).toBe(true);
    expect(run.binding).toMatchObject({ runId: "wrun_one", revision: 2 });

    const duplicateRun = await service.advance(
      advanceInput({ runId: "wrun_one", expectedRevision: 1 }),
    );
    expect(duplicateRun.applied).toBe(false);
    expect(duplicateRun.binding.revision).toBe(2);
    await expectAppError(
      () =>
        service.advance(
          advanceInput({ runId: "wrun_two", expectedRevision: 2 }),
        ),
      "CONFLICT",
    );

    const active = await service.advance(
      advanceInput({
        submissionId: "sub_one",
        phase: "active",
        expectedRevision: 2,
      }),
    );
    expect(active.applied).toBe(true);
    expect(active.binding).toMatchObject({
      runId: "wrun_one",
      submissionId: "sub_one",
      phase: "active",
      revision: 3,
    });

    const duplicateActive = await service.advance(
      advanceInput({
        submissionId: "sub_one",
        phase: "active",
        expectedRevision: 1,
      }),
    );
    expect(duplicateActive.applied).toBe(false);
    expect(duplicateActive.binding.revision).toBe(3);
    await expectAppError(
      () =>
        service.advance(
          advanceInput({
            submissionId: "sub_other",
            expectedRevision: 3,
          }),
        ),
      "CONFLICT",
    );
    await expectAppError(
      () =>
        service.advance(
          advanceInput({
            projectionTurnId: TURN_TWO,
            phase: "idle",
            expectedRevision: 3,
          }),
        ),
      "CONFLICT",
    );
    await expectAppError(
      () =>
        service.advance(
          advanceInput({
            phase: "idle",
            expectedRevision: 2,
          }),
        ),
      "CONFLICT",
    );

    const settled = await service.advance(
      advanceInput({ phase: "idle", expectedRevision: 3 }),
    );
    expect(settled.applied).toBe(true);
    expect(settled.binding.phase).toBe("idle");
    expect(settled.binding.revision).toBe(4);
    await expectAppError(
      () =>
        service.advance(
          advanceInput({ phase: "active", expectedRevision: 4 }),
        ),
      "CONFLICT",
    );
    await expectAppError(
      () =>
        service.advance(
          advanceInput({ runId: "wrun_one", phase: "active", expectedRevision: 3 }),
        ),
      "CONFLICT",
    );
  });

  it("rejects unauthorized or missing bindings and invalid service scope", async () => {
    const { service } = fixture();
    await service.reserve(reserveInput());
    await expectAppError(
      () =>
        service.advance(
          advanceInput({ ownerId: OTHER_OWNER_ID, expectedRevision: 1 }),
        ),
      "CONVERSATION_NOT_FOUND",
    );
    await expectAppError(
      () => service.advance(advanceInput({ expectedRevision: 1, phase: "failed", runId: "x", serviceSessionId: randomUUID() })),
      "FORBIDDEN",
    );
    const { service: empty } = fixture();
    await expectAppError(
      () => empty.advance(advanceInput({ expectedRevision: 1 })),
      "CONFLICT",
    );
  });
});

describe("HarnessSessionBindingService owner leases and execution fences", () => {
  const identity = {
    ownerId: OWNER_ID,
    conversationId: CONVERSATION_ID,
    runtimeGeneration: RUNTIME_GENERATION,
    harness: "ai-sdk" as const,
  };

  it("fences live owners, steals only after expiry, and enforces epoch on release and advance", async () => {
    const { db, service } = fixture();
    db.addTurn({ status: "running" });
    const reserved = await service.reserve(
      reserveInput({ ownerInstanceId: "owner-a", leaseTtlMs: 60_000 }),
    );
    expect(reserved.binding).toMatchObject({
      ownerInstanceId: "owner-a",
      ownerLeaseEpoch: 1,
      ownerLeaseExpiresAt: expect.any(String),
    });
    // The same owner renews without bumping its fencing epoch.
    const renewed = await service.claim({
      ...identity,
      deploymentId: DEPLOYMENT_ID,
      ownerInstanceId: "owner-a",
      leaseTtlMs: 60_000,
    });
    expect(renewed.acquired).toBe(true);
    expect(renewed.binding.ownerLeaseEpoch).toBe(1);

    // Another owner cannot steal a live reserved binding.
    await expectAppError(
      () => service.claim({
        ...identity,
        deploymentId: DEPLOYMENT_ID,
        ownerInstanceId: "owner-b",
        leaseTtlMs: 60_000,
      }),
      "CONFLICT",
    );

    // A stale owner/epoch cannot advance the binding.
    await expectAppError(
      () => service.advance(advanceInput({
        expectedRevision: renewed.binding.revision,
        expectedOwnerInstanceId: "owner-b",
        expectedLeaseEpoch: 1,
        runId: "wrun_one",
        phase: "active",
      })),
      "CONFLICT",
    );

    // Simulate an expired lease; owner-b takes over and bumps the epoch.
    const row = [...db.bindings.values()][0]!;
    row.ownerLeaseExpiresAt = new Date(Date.now() - 1_000);
    const stolen = await service.claim({
      ...identity,
      deploymentId: DEPLOYMENT_ID,
      ownerInstanceId: "owner-b",
      leaseTtlMs: 60_000,
    });
    expect(stolen.acquired).toBe(true);
    expect(stolen.binding.ownerInstanceId).toBe("owner-b");
    expect(stolen.binding.ownerLeaseEpoch).toBe(2);

    // The old owner lease is fenced by epoch and cannot advance.
    await expectAppError(
      () => service.advance(advanceInput({
        expectedRevision: stolen.binding.revision,
        expectedOwnerInstanceId: "owner-a",
        expectedLeaseEpoch: 1,
        runId: "wrun_stale",
        phase: "active",
      })),
      "CONFLICT",
    );
    await expectAppError(
      () => service.release({
        ...identity,
        deploymentId: DEPLOYMENT_ID,
        ownerInstanceId: "owner-a",
        ownerLeaseEpoch: 1,
      }),
      "CONFLICT",
    );
    const released = await service.release({
      ...identity,
      deploymentId: DEPLOYMENT_ID,
      ownerInstanceId: "owner-b",
      ownerLeaseEpoch: 2,
    });
    expect(released.binding.ownerInstanceId).toBeNull();
    expect(released.binding.ownerLeaseExpiresAt).toBeNull();

    const next = await service.claim({
      ...identity,
      deploymentId: DEPLOYMENT_ID,
      ownerInstanceId: "owner-a",
      leaseTtlMs: 60_000,
    });
    expect(next.acquired).toBe(true);
    expect(next.binding.ownerLeaseEpoch).toBe(3);
  });

  it("does not renew or acquire a lease for an obsolete projection", async () => {
    const { db, service } = fixture();
    const reserved = await service.reserve(reserveInput());
    await expectAppError(() => service.claim({
      ...attachInput(), projectionTurnId: TURN_TWO, ownerInstanceId: "new",
    }), "CONFLICT");
    expect(db.updateManyCalls).toHaveLength(0);
    expect(await service.claim({
      ...attachInput(), projectionTurnId: TURN_ONE, ownerInstanceId: "new",
    })).toMatchObject({ acquired: true, binding: { sessionId: reserved.binding.sessionId } });
  });

  it("clears run incarnation and execution scope when a new turn reuses an idle binding", async () => {
    const { db, service } = fixture();
    db.addTurn({ status: "running" });
    const reserved = await service.reserve(
      reserveInput({ ownerInstanceId: "owner-a", leaseTtlMs: 60_000 }),
    );
    const firstScope = {
      workspace: "/home/owner/workspace",
      workspaceHeader: "workspace",
      sandboxId: reserved.binding.sandboxId,
      model: "openai/gpt-5.4",
      modelProviderRevision: 1,
    };
    const active = await service.advance(advanceInput({
      expectedRevision: reserved.binding.revision,
      expectedOwnerInstanceId: "owner-a",
      expectedLeaseEpoch: 1,
      runId: "wrun_one",
      runIncarnationId: "inc-one",
      executionScope: firstScope,
      phase: "active",
    }));
    await service.advance(advanceInput({
      expectedRevision: active.binding.revision,
      expectedOwnerInstanceId: "owner-a",
      expectedLeaseEpoch: 1,
      submissionId: "sub-one",
    }));
    const idle = await service.advance(advanceInput({
      expectedRevision: active.binding.revision + 1,
      expectedOwnerInstanceId: "owner-a",
      expectedLeaseEpoch: 1,
      phase: "idle",
    }));
    db.turns.get(TURN_ONE)!.status = "completed";
    const turnTwo = "01900000-0000-7000-8000-000000000099";
    db.addTurn({ id: turnTwo, status: "running" });
    const next = await service.reserve(reserveInput({
      projectionTurnId: turnTwo,
      operationFingerprint: "fingerprint-two",
      ownerInstanceId: "owner-b",
      leaseTtlMs: 60_000,
    }));
    expect(next.created).toBe(false);
    expect(next.binding).toMatchObject({
      ownerInstanceId: "owner-b",
      ownerLeaseEpoch: 2,
      runIncarnationId: null,
      executionScope: null,
      phase: "reserved",
      projectionTurnId: turnTwo,
    });
    const nextActive = await service.advance(advanceInput({
      projectionTurnId: turnTwo,
      expectedRevision: next.binding.revision,
      expectedOwnerInstanceId: "owner-b",
      expectedLeaseEpoch: 2,
      runId: "wrun_one",
      runIncarnationId: "inc-two",
      executionScope: { ...firstScope, model: "anthropic/claude-sonnet-4", modelProviderRevision: 2 },
      phase: "active",
    }));
    expect(nextActive.binding).toMatchObject({
      runId: "wrun_one",
      runIncarnationId: "inc-two",
      executionScope: {
        workspace: "/home/owner/workspace",
        workspaceHeader: "workspace",
        sandboxId: reserved.binding.sandboxId,
        model: "anthropic/claude-sonnet-4",
        modelProviderRevision: 2,
      },
    });
    expect(idle.binding.phase).toBe("idle");
  });

  it("rotates the fencing epoch when the same controller starts a new turn on an idle binding", async () => {
    const { db, service } = fixture();
    db.addTurn({ status: "running" });
    const reserved = await service.reserve(
      reserveInput({ ownerInstanceId: "owner-a", leaseTtlMs: 60_000 }),
    );
    const active = await service.advance(advanceInput({
      expectedRevision: reserved.binding.revision,
      expectedOwnerInstanceId: "owner-a",
      expectedLeaseEpoch: 1,
      runId: "wrun_one",
      phase: "active",
    }));
    await service.advance(advanceInput({
      expectedRevision: active.binding.revision,
      expectedOwnerInstanceId: "owner-a",
      expectedLeaseEpoch: 1,
      phase: "idle",
    }));
    db.turns.get(TURN_ONE)!.status = "completed";
    const turnTwo = "01900000-0000-7000-8000-000000000098";
    db.addTurn({ id: turnTwo, status: "running" });
    const next = await service.reserve(reserveInput({
      projectionTurnId: turnTwo,
      operationFingerprint: "fingerprint-same-owner",
      ownerInstanceId: "owner-a",
      leaseTtlMs: 60_000,
    }));
    expect(next.binding).toMatchObject({
      ownerInstanceId: "owner-a",
      ownerLeaseEpoch: 2,
      phase: "reserved",
      projectionTurnId: turnTwo,
    });
    // A stale release from the previous turn cannot clear the new lease.
    await expectAppError(
      () => service.release({
        ...identity,
        deploymentId: DEPLOYMENT_ID,
        ownerInstanceId: "owner-a",
        ownerLeaseEpoch: 1,
      }),
      "CONFLICT",
    );
    const nextActive = await service.advance(advanceInput({
      projectionTurnId: turnTwo,
      expectedRevision: next.binding.revision,
      expectedOwnerInstanceId: "owner-a",
      expectedLeaseEpoch: 2,
      runId: "wrun_one",
      phase: "active",
    }));
    expect(nextActive.binding.phase).toBe("active");
  });

  it("enforces owner lease, run incarnation immutability, and execution scope fences on advance", async () => {
    const { db, service } = fixture();
    db.addTurn({ status: "running" });
    const reserved = await service.reserve(
      reserveInput({ ownerInstanceId: "owner-a", leaseTtlMs: 60_000 }),
    );
    const scope = {
      workspace: "/home/owner/workspace",
      workspaceHeader: "workspace",
      sandboxId: "60000000-0000-4000-8000-000000000011",
      model: "openai/gpt-5.4",
      modelProviderRevision: 2,
      readableAttachmentPathsFingerprint: "b".repeat(64),
    };
    const active = await service.advance(advanceInput({
      expectedRevision: reserved.binding.revision,
      expectedOwnerInstanceId: "owner-a",
      expectedLeaseEpoch: 1,
      runId: "wrun_one",
      runIncarnationId: "incarnation-1",
      executionScope: scope,
      phase: "active",
    }));
    expect(active.binding).toMatchObject({
      runId: "wrun_one",
      runIncarnationId: "incarnation-1",
      executionScope: scope,
      phase: "active",
    });

    // A changed sandbox/provider scope is rejected even with the right lease.
    await expectAppError(
      () => service.advance(advanceInput({
        expectedRevision: active.binding.revision,
        expectedOwnerInstanceId: "owner-a",
        expectedLeaseEpoch: 1,
        executionScope: { ...scope, modelProviderRevision: 3 },
      })),
      "CONFLICT",
    );
    await expectAppError(
      () => service.advance(advanceInput({
        expectedRevision: active.binding.revision,
        expectedOwnerInstanceId: "owner-a",
        expectedLeaseEpoch: 1,
        executionScope: { ...scope, readableAttachmentPathsFingerprint: "c".repeat(64) },
      })),
      "CONFLICT",
    );
    // The run incarnation cannot be rewritten within the same turn.
    await expectAppError(
      () => service.advance(advanceInput({
        expectedRevision: active.binding.revision,
        expectedOwnerInstanceId: "owner-a",
        expectedLeaseEpoch: 1,
        runIncarnationId: "incarnation-2",
      })),
      "CONFLICT",
    );
    // A matching retry of the same run/scope is idempotent.
    const replay = await service.advance(advanceInput({
      expectedRevision: reserved.binding.revision,
      expectedOwnerInstanceId: "owner-a",
      expectedLeaseEpoch: 1,
      runId: "wrun_one",
      runIncarnationId: "incarnation-1",
      executionScope: scope,
      phase: "active",
    }));
    expect(replay.applied).toBe(false);
    // An expired lease blocks further owner writes even with the right epoch key.
    [...db.bindings.values()][0]!.ownerLeaseExpiresAt = new Date(Date.now() - 1_000);
    await expectAppError(
      () => service.advance(advanceInput({
        expectedRevision: active.binding.revision,
        expectedOwnerInstanceId: "owner-a",
        expectedLeaseEpoch: 1,
        submissionId: "sub_late",
      })),
      "CONFLICT",
    );
  });
});

describe("HarnessSessionBindingService.recover", () => {
  const input = {
    ownerId: OWNER_ID,
    conversationId: CONVERSATION_ID,
    runtimeGeneration: RUNTIME_GENERATION,
    harness: "ai-sdk" as const,
    projectionTurnId: TURN_ONE,
    ownerInstanceId: "controller",
    ownerLeaseEpoch: 1,
    model: "model-original",
    reasoningEffort: "medium" as const,
  };

  async function activeBinding(options: {
    privacyMaskingRevision?: number | null;
    withTurn?: boolean;
  } = { privacyMaskingRevision: null }) {
    const setup = fixture();
    if (options.withTurn === false) setup.db.addIntent();
    else setup.db.addTurn();
    const { binding } = await setup.service.reserve(reserveInput({
      ownerInstanceId: "controller", providerRevision: "1",
    }));
    await setup.service.advance(advanceInput({
      runId: "bound-run", phase: "active", runIncarnationId: "incarnation",
      executionScope: {
        workspace: "/runner/workspace", workspaceHeader: "workspace",
        sandboxId: binding.sandboxId, model: input.model, modelProviderRevision: 1,
        ...(options.privacyMaskingRevision === undefined
          ? {} : { privacyMaskingRevision: options.privacyMaskingRevision }),
      },
    }));
    return setup;
  }

  it.each([true, false])("authorizes only the exact live projection and acquired epoch (projected: %s)", async (withTurn) => {
    const { runtime, service, resolveHarnessSessionRecoveryRuntime, db } = await activeBinding({
      withTurn, privacyMaskingRevision: null,
    });
    await expectAppError(() => service.recover({ ...input, ownerLeaseEpoch: 2 }), "CONFLICT");
    await expectAppError(() => service.recover({ ...input, projectionTurnId: TURN_TWO }), "CONFLICT");
    await expectAppError(() => service.recover({ ...input, model: "substituted-model" }), "CONFLICT");
    await expectAppError(() => service.recover({ ...input, reasoningEffort: "low" }), "CONFLICT");
    expect(resolveHarnessSessionRecoveryRuntime).not.toHaveBeenCalled();
    await expect(service.recover(input)).resolves.toEqual(runtime);
    expect(resolveHarnessSessionRecoveryRuntime).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: CONVERSATION_ID, ownerId: OWNER_ID }),
      {
        taskKind: "turn", collaborationMode: "plan",
        model: input.model, reasoningEffort: input.reasoningEffort,
        capabilityGeneration: "a".repeat(64), capabilitiesJson: [],
        mcpGeneration: "b".repeat(64), mcpServersJson: [],
      },
      input.harness,
    );

    if (withTurn) db.addTurn({ interruptRequestedAt: new Date() });
    else db.addIntent({ runnerStatus: "release_pending" });
    await expectAppError(() => service.recover(input), "CONFLICT");
  });

  it("fails closed for expired leases, unknown initial privacy policy and changed runtime", async () => {
    const old = await activeBinding({});
    await expectAppError(() => old.service.recover(input), "CONFLICT");
    expect(old.resolveHarnessSessionRecoveryRuntime).not.toHaveBeenCalled();

    const changed = await activeBinding();
    changed.resolveHarnessSessionRecoveryRuntime.mockResolvedValueOnce({
      ...changed.runtime, modelProvider: { ...changed.runtime.modelProvider, revision: 2 },
    });
    await expectAppError(() => changed.service.recover(input), "CONFLICT");

    const masked = await activeBinding({ privacyMaskingRevision: 5 });
    await expectAppError(() => masked.service.recover(input), "CONFLICT");

    const [binding] = changed.db.bindings.values();
    if (!binding) throw new Error("expected live binding");
    binding.ownerLeaseExpiresAt = new Date(0);
    await expectAppError(() => changed.service.recover(input), "CONFLICT");
  });

  it.each([{ status: "failed" }, { collaborationMode: "default" }, { taskKind: "compact" }])(
    "withholds credentials when the authorized turn changes during resolution (%o)", async (change) => {
      const { db, runtime, service, resolveHarnessSessionRecoveryRuntime } = await activeBinding();
      resolveHarnessSessionRecoveryRuntime.mockImplementationOnce(async () => {
        db.addTurn(change);
        return runtime;
      });
      await expectAppError(() => service.recover(input), "CONFLICT");
    },
  );
});

describe("HarnessSessionBindingService.attach", () => {
  it("classifies authorization, build compatibility, and business state before resolving a provider", async () => {
    const { db, models, service } = fixture();
    expect(await service.attach(attachInput())).toMatchObject({
      disposition: "terminated",
      reasonCode: "binding_missing",
      binding: null,
    });
    await expectAppError(
      () => service.attach(attachInput({ ownerId: OTHER_OWNER_ID })),
      "CONVERSATION_NOT_FOUND",
    );

    db.addTurn({ status: "running" });
    await service.reserve(reserveInput());

    expect(
      await service.attach(attachInput({ runtimeGeneration: randomUUID() })),
    ).toMatchObject({
      disposition: "terminated",
      reasonCode: "stale_runtime_generation",
    });
    expect(
      await service.attach(attachInput({ harness: "claude" })),
    ).toMatchObject({
      disposition: "terminated",
      reasonCode: "harness_mismatch",
    });
    expect(
      await service.attach(attachInput({ deploymentId: "linksense-deploy-incompatible" })),
    ).toMatchObject({
      disposition: "unavailable",
      reasonCode: "deployment_incompatible",
    });

    const executable = await service.attach(attachInput());
    expect(executable).toMatchObject({
      disposition: "executable",
      reasonCode: null,
    });
    expect(models.resolveRuntime).toHaveBeenCalledWith(OWNER_ID, CONVERSATION_ID);

    vi.mocked(models.resolveRuntime).mockRejectedValueOnce(new Error("revoked"));
    expect(await service.attach(attachInput())).toMatchObject({
      disposition: "unavailable",
      reasonCode: "provider_unavailable",
    });

    db.addTurn({ status: "completed" });
    vi.mocked(models.resolveRuntime).mockClear();
    expect(await service.attach(attachInput())).toMatchObject({
      disposition: "redeliver",
      reasonCode: null,
    });
    expect(models.resolveRuntime).not.toHaveBeenCalled();

    db.addTurn({
      id: TURN_ONE,
      conversationId: CONVERSATION_ID,
      submittedBy: OWNER_ID,
      status: "failed",
    });
    expect(await service.attach(attachInput())).toMatchObject({
      disposition: "terminated",
      reasonCode: "turn_terminated",
    });
  });

  it("checks service scope, archived conversations, start intent fallback, and terminal bindings", async () => {
    const { db, service } = fixture();
    const applicationId = "50000000-0000-4000-8000-000000000012";
    db.conversations.set(CONVERSATION_ID, {
      ...db.conversations.get(CONVERSATION_ID)!,
      applicationId,
    });
    await expectAppError(() => service.attach(attachInput()), "FORBIDDEN");
    await expectAppError(
      () => service.attach(attachInput({ serviceSessionId: randomUUID() })),
      "FORBIDDEN",
    );

    db.addIntent();
    await service.reserve(reserveInput({ serviceSessionId: applicationId }));
    expect(
      await service.attach(attachInput({ serviceSessionId: applicationId })),
    ).toMatchObject({ disposition: "executable", reasonCode: null });

    db.conversations.set(CONVERSATION_ID, {
      ...db.conversations.get(CONVERSATION_ID)!,
      archiveStatus: "archived",
    });
    expect(
      await service.attach(attachInput({ serviceSessionId: applicationId })),
    ).toMatchObject({
      disposition: "terminated",
      reasonCode: "conversation_inactive",
    });

    const intentFixture = fixture();
    intentFixture.db.addIntent();
    await intentFixture.service.reserve(reserveInput());
    expect(await intentFixture.service.attach(attachInput())).toMatchObject({
      disposition: "executable",
      reasonCode: null,
    });

    const missingTurnFixture = fixture();
    await missingTurnFixture.service.reserve(reserveInput());
    expect(
      await missingTurnFixture.service.attach(attachInput()),
    ).toMatchObject({
      disposition: "unavailable",
      reasonCode: "business_turn_missing",
    });

    const terminatedFixture = fixture();
    terminatedFixture.db.addTurn();
    await terminatedFixture.service.reserve(reserveInput());
    await terminatedFixture.service.advance(
      advanceInput({ runId: "wrun_interrupted", phase: "interrupted" }),
    );
    expect(
      await terminatedFixture.service.attach(attachInput()),
    ).toMatchObject({
      disposition: "terminated",
      reasonCode: "binding_terminated",
    });
  });
});