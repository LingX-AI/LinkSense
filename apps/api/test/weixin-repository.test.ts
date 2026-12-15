import { describe, expect, it, vi } from "vitest";
import type { CodexMessagePhase } from "@linksense/shared";

import type { PrismaClient } from "../src/generated/prisma/client.js";
import { PrismaWeixinRepository } from "../src/modules/weixin/repository.js";

const OWNER_ID = "10000000-0000-4000-8000-000000000001";
const CONNECTION_ID = "20000000-0000-4000-8000-000000000001";
const PEER_ID = "30000000-0000-4000-8000-000000000001";
const TURN_ID = "50000000-0000-4000-8000-000000000001";
const FINAL_MESSAGE_ID = "70000000-0000-4000-8000-000000000001";
const OTHER_MESSAGE_ID = "70000000-0000-4000-8000-000000000002";
const NOW = new Date("2026-08-13T08:00:00.000Z");

const connection = {
  id: CONNECTION_ID,
  ownerId: OWNER_ID,
  applicationId: null,
  applicationName: null,
  ilinkBotId: "bot-id",
  ilinkUserId: "user-id",
  apiBaseUrl: "https://ilinkai.weixin.qq.com",
  encryptedState: "encrypted",
  encryptionKeyId: "key-id",
  status: "active",
  lastPollAt: null,
  lastInboundAt: null,
  lastErrorCode: null,
  lastErrorAt: null,
  nextIngestOrder: 0n,
  createdAt: NOW,
  updatedAt: NOW,
};

const nativeCompletion = { eventType: "turn/completed", sequenceNo: 229n };

function assistantOutput(
  sequenceNo: bigint,
  phase: CodexMessagePhase | null,
  messageId = FINAL_MESSAGE_ID,
) {
  return {
    eventType: "item/completed",
    sequenceNo,
    itemType: "agentMessage",
    phase,
    delivery: null,
    messageId,
    supersededMessageId: null,
  };
}

function projectedTurn(
  events: readonly object[],
  collaborationMode = "default",
  codexTurnId: string | null = "native-turn",
) {
  const readMessage = vi.fn(async () => ({ contentText: "任务结果" }));
  const findEvent = vi.fn<
    () => Promise<{ payloadJson: Record<string, unknown> } | null>
  >(async () => null);
  const prisma = {
    conversationTurn: {
      findUnique: vi.fn(async () => ({
        status: "completed",
        errorCode: null,
        collaborationMode,
        codexTurnId,
      })),
    },
    $queryRaw: vi.fn(async () => events),
    conversationMessage: { findFirst: readMessage },
    conversationEvent: { findFirst: findEvent },
  };
  const repository = new PrismaWeixinRepository(
    prisma as unknown as PrismaClient,
  );
  return { repository, readMessage, prisma, findEvent };
}

describe("PrismaWeixinRepository", () => {
  it("excludes inactive owners from polling and durable work", async () => {
    const inbound = {
      id: "40000000-0000-4000-8000-000000000001",
      connectionId: CONNECTION_ID,
    };
    const prisma = {
      $queryRaw: vi.fn(async () => [{ id: CONNECTION_ID }]),
      weixinConnection: {
        findMany: vi.fn(async () => [connection]),
      },
      weixinInboundMessage: {
        findMany: vi.fn(async () => [inbound]),
      },
      user: {
        findMany: vi.fn(async () => []),
      },
    };
    const repository = new PrismaWeixinRepository(
      prisma as unknown as PrismaClient,
    );

    await expect(repository.listActiveConnections()).resolves.toEqual([]);
    await expect(repository.listPendingInbound(NOW, 20)).resolves.toEqual([]);
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { id: { in: [OWNER_ID] }, status: "active" },
      select: { id: true },
    });
  });

  it("checks pending delivery state by the unbounded peer session relation", async () => {
    const prisma = {
      weixinPeerSession: {
        findUnique: vi.fn(async () => ({ id: PEER_ID })),
      },
      weixinOutboundDelivery: {
        count: vi.fn(async () => 1),
      },
    };
    const repository = new PrismaWeixinRepository(
      prisma as unknown as PrismaClient,
    );

    await expect(
      repository.hasUnsentDeliveryForPeer(CONNECTION_ID, "wx-user"),
    ).resolves.toBe(true);
    expect(prisma.weixinOutboundDelivery.count).toHaveBeenCalledWith({
      where: {
        connectionId: CONNECTION_ID,
        peerSessionId: PEER_ID,
        status: { in: ["pending", "processing"] },
      },
    });
  });

  it("rejects a stale poll before it can overwrite the cursor or insert messages", async () => {
    const tx = {
      weixinConnection: {
        findUnique: vi.fn(async () => ({
          status: "active",
          encryptedState: "old-state",
          nextIngestOrder: 4n,
        })),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      weixinInboundMessage: {
        createMany: vi.fn(async () => ({ count: 0 })),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (action) => action(tx)),
    };
    const repository = new PrismaWeixinRepository(
      prisma as unknown as PrismaClient,
    );

    await expect(
      repository.persistPoll({
        connectionId: CONNECTION_ID,
        expectedEncryptedState: "old-state",
        encryptedState: "new-state",
        encryptionKeyId: "key-id",
        polledAt: NOW,
        messages: [
          {
            id: "40000000-0000-4000-8000-000000000001",
            peerUserId: "user-id",
            messageKey: "message-key",
            contentText: "hello",
            encryptedContext: "encrypted-context",
            encryptionKeyId: "key-id",
            sourceSequence: 9n,
            receivedAt: NOW,
          },
        ],
      }),
    ).resolves.toBe(false);
    expect(tx.weixinConnection.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ encryptedState: "old-state" }),
      }),
    );
    expect(tx.weixinInboundMessage.createMany).not.toHaveBeenCalled();
  });

  it("only advances delivery progress for the current claim and never regresses", async () => {
    const prisma = {
      weixinOutboundDelivery: {
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
    };
    const repository = new PrismaWeixinRepository(
      prisma as unknown as PrismaClient,
    );

    await expect(
      repository.markDeliveryChunkSent(
        "50000000-0000-4000-8000-000000000001",
        "60000000-0000-4000-8000-000000000001",
        3,
      ),
    ).resolves.toBe(true);
    expect(prisma.weixinOutboundDelivery.updateMany).toHaveBeenCalledWith({
      where: {
        id: "50000000-0000-4000-8000-000000000001",
        status: "processing",
        processingToken: "60000000-0000-4000-8000-000000000001",
        sentChunkCount: { lt: 3 },
      },
      data: { sentChunkCount: 3, lastErrorCode: null },
    });
  });

  it("treats a not-yet-projected accepted turn as still running", async () => {
    const prisma = {
      conversationTurn: {
        findUnique: vi.fn(async () => null),
      },
    };
    const repository = new PrismaWeixinRepository(
      prisma as unknown as PrismaClient,
    );

    await expect(
      repository.getTurnOutcome("50000000-0000-4000-8000-000000000001"),
    ).resolves.toEqual({ status: "running" });
  });

  it("waits for native completion before sending an unphased update", async () => {
    const { repository, readMessage } = projectedTurn([
      assistantOutput(56n, null),
    ]);
    await expect(repository.getTurnOutcome(TURN_ID)).resolves.toEqual({
      status: "running",
    });
    expect(readMessage).not.toHaveBeenCalled();
  });

  it("prefers the explicit final answer over newer unphased output", async () => {
    const { repository, readMessage } = projectedTurn([
      nativeCompletion,
      assistantOutput(227n, null, OTHER_MESSAGE_ID),
      assistantOutput(226n, "final_answer"),
    ]);
    await expect(repository.getTurnOutcome(TURN_ID)).resolves.toEqual({
      status: "completed",
      text: "任务结果",
    });
    expect(readMessage).toHaveBeenCalledWith({
      where: { id: FINAL_MESSAGE_ID, turnId: TURN_ID, role: "assistant" },
      select: { contentText: true },
    });
  });

  it("can send an explicit final answer when completion was reconciled", async () => {
    const { repository } = projectedTurn([
      assistantOutput(227n, "final_answer"),
    ]);
    await expect(repository.getTurnOutcome(TURN_ID)).resolves.toEqual({
      status: "completed",
      text: "任务结果",
    });
  });

  it.each([null, "partial_answer"] as const)(
    "delivers the latest assistant answer after native completion with phase %s",
    async (phase) => {
      const { repository, readMessage } = projectedTurn([
        nativeCompletion,
        assistantOutput(227n, phase),
        assistantOutput(56n, null, OTHER_MESSAGE_ID),
      ]);
      await expect(repository.getTurnOutcome(TURN_ID)).resolves.toEqual({
        status: "completed",
        text: "任务结果",
      });
      expect(readMessage).toHaveBeenCalledWith({
        where: { id: FINAL_MESSAGE_ID, turnId: TURN_ID, role: "assistant" },
        select: { contentText: true },
      });
    },
  );

  it("ignores a final answer superseded by a stop hook", async () => {
    const { repository, readMessage } = projectedTurn([
      nativeCompletion,
      assistantOutput(227n, null),
      {
        eventType: "hook/completed",
        sequenceNo: 100n,
        supersededMessageId: OTHER_MESSAGE_ID,
      },
      assistantOutput(56n, "final_answer", OTHER_MESSAGE_ID),
    ]);
    await expect(repository.getTurnOutcome(TURN_ID)).resolves.toEqual({
      status: "completed",
      text: "任务结果",
    });
    expect(readMessage).toHaveBeenCalledWith({
      where: { id: FINAL_MESSAGE_ID, turnId: TURN_ID, role: "assistant" },
      select: { contentText: true },
    });
  });

  it("prefers the completed plan over unphased output in plan mode", async () => {
    const { repository, readMessage } = projectedTurn(
      [
        nativeCompletion,
        assistantOutput(227n, null, OTHER_MESSAGE_ID),
        { ...assistantOutput(226n, null), itemType: "plan" },
      ],
      "plan",
    );
    await expect(repository.getTurnOutcome(TURN_ID)).resolves.toEqual({
      status: "completed",
      text: "任务结果",
    });
    expect(readMessage).toHaveBeenCalledWith({
      where: { id: FINAL_MESSAGE_ID, turnId: TURN_ID, role: "assistant" },
      select: { contentText: true },
    });
  });

  it("reports completion without text when only progress or async messages preceded it", async () => {
    const { repository, readMessage } = projectedTurn([
      assistantOutput(230n, "final_answer"),
      nativeCompletion,
      { ...assistantOutput(227n, null), delivery: "async" },
      assistantOutput(226n, "commentary"),
      { ...assistantOutput(225n, null), itemType: "commandExecution" },
    ]);
    await expect(repository.getTurnOutcome(TURN_ID)).resolves.toEqual({
      status: "completed",
      text: null,
    });
    expect(readMessage).not.toHaveBeenCalled();
  });

  it("delivers the projected reply of a Pi or DSH turn that has no native turn id", async () => {
    const { repository, readMessage, prisma, findEvent } = projectedTurn([], "default", null);
    findEvent.mockResolvedValue({
      payloadJson: {
        schema_version: 1,
        message_id: FINAL_MESSAGE_ID,
        role: "assistant",
        item_id: TURN_ID,
      },
    });

    await expect(repository.getTurnOutcome(TURN_ID)).resolves.toEqual({
      status: "completed",
      text: "任务结果",
    });
    expect(readMessage).toHaveBeenCalledWith({
      where: { id: FINAL_MESSAGE_ID, turnId: TURN_ID, role: "assistant" },
      select: { contentText: true },
    });
    // Codex event tables are irrelevant to a Pi or DSH turn.
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("keeps a Pi or DSH turn running until its reply and terminal status are persisted", async () => {
    const { repository, readMessage } = projectedTurn([], "default", null);

    await expect(repository.getTurnOutcome(TURN_ID)).resolves.toEqual({
      status: "running",
    });
    expect(readMessage).not.toHaveBeenCalled();
  });

  it("sends the empty reply notice when a Pi or DSH turn ends without reply text", async () => {
    const { repository, readMessage, findEvent } = projectedTurn([], "default", null);
    findEvent.mockResolvedValueOnce(null).mockResolvedValueOnce({
      payloadJson: { schema_version: 1, turn_status: "completed" },
    });

    await expect(repository.getTurnOutcome(TURN_ID)).resolves.toEqual({
      status: "completed",
      text: null,
    });
    expect(readMessage).not.toHaveBeenCalled();
  });
});
