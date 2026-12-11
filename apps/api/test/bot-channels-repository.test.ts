import { describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "../src/generated/prisma/client.js";
import { PrismaBotChannelRepository } from "../src/modules/bot-channels/repository.js";

const TURN_ID = "40000000-0000-4000-8000-000000000001";
const FINAL_MESSAGE_ID = "50000000-0000-4000-8000-000000000001";

function completedTurn(findEvent: ReturnType<typeof vi.fn>) {
  const prisma = {
    conversationTurn: {
      findUnique: vi.fn(async () => ({
        status: "completed",
        errorCode: null,
        collaborationMode: "default",
        codexTurnId: null,
      })),
    },
    conversationEvent: { findFirst: findEvent },
    conversationMessage: {
      findFirst: vi.fn(async () => ({ contentText: "最终结果" })),
    },
  };
  return {
    prisma,
    repository: new PrismaBotChannelRepository(
      prisma as unknown as PrismaClient,
    ),
  };
}

describe("PrismaBotChannelRepository.getTurnOutcome", () => {
  it("delivers the projected reply of a Pi or DSH turn that has no native turn id", async () => {
    const findEvent = vi.fn(async () => ({
      payloadJson: {
        schema_version: 1,
        message_id: FINAL_MESSAGE_ID,
        role: "assistant",
        item_id: TURN_ID,
      },
    }));
    const { repository, prisma } = completedTurn(findEvent);

    await expect(repository.getTurnOutcome(TURN_ID)).resolves.toEqual({
      status: "completed",
      text: "最终结果",
    });
    expect(findEvent).toHaveBeenCalledTimes(1);
    expect(findEvent).toHaveBeenCalledWith({
      where: {
        turnId: TURN_ID,
        eventType: "conversation.message.completed",
        payloadJson: { path: ["role"], equals: "assistant" },
      },
      orderBy: [{ sequenceNo: "desc" }, { id: "desc" }],
      select: { payloadJson: true },
    });
    expect(prisma.conversationMessage.findFirst).toHaveBeenCalledWith({
      where: { id: FINAL_MESSAGE_ID, turnId: TURN_ID, role: "assistant" },
      select: { contentText: true },
    });
  });

  it("keeps a Pi or DSH turn running until its projected reply is persisted", async () => {
    const { repository, prisma } = completedTurn(vi.fn(async () => null));

    await expect(repository.getTurnOutcome(TURN_ID)).resolves.toEqual({
      status: "running",
    });
    expect(prisma.conversationMessage.findFirst).not.toHaveBeenCalled();
  });

  it("settles an empty Pi or DSH reply once its terminal status is persisted", async () => {
    const findEvent = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "terminal" });
    const { repository, prisma } = completedTurn(findEvent);

    await expect(repository.getTurnOutcome(TURN_ID)).resolves.toEqual({
      status: "completed",
      text: null,
    });
    expect(findEvent).toHaveBeenLastCalledWith({
      where: {
        turnId: TURN_ID,
        eventType: "conversation.status.changed",
        payloadJson: { path: ["turn_status"], equals: "completed" },
      },
      select: { id: true },
    });
    expect(prisma.conversationMessage.findFirst).not.toHaveBeenCalled();
  });
});
