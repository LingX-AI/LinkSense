import { describe, expect, it, vi } from "vitest";

import { findHarnessReplyMessage } from "../src/modules/events/harness-reply.js";

const TURN_ID = "40000000-0000-4000-8000-000000000001";
const MESSAGE_ID = "50000000-0000-4000-8000-000000000001";

function prismaWithEvent(payloadJson: unknown) {
  const findFirst = vi.fn(async () => (payloadJson ? { payloadJson } : null));
  return {
    findFirst,
    prisma: { conversationEvent: { findFirst } } as never,
  };
}

const projectedReply = {
  schema_version: 1,
  message_id: MESSAGE_ID,
  role: "assistant",
  item_id: TURN_ID,
};

describe("findHarnessReplyMessage", () => {
  it("reads the projected reply of a Pi or DSH turn", async () => {
    const { prisma, findFirst } = prismaWithEvent(projectedReply);

    await expect(findHarnessReplyMessage(prisma, TURN_ID)).resolves.toBe(
      MESSAGE_ID,
    );
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        turnId: TURN_ID,
        eventType: "conversation.message.completed",
        payloadJson: { path: ["role"], equals: "assistant" },
      },
      orderBy: [{ sequenceNo: "desc" }, { id: "desc" }],
      select: { payloadJson: true },
    });
  });

  it("waits while a completed turn has no projected reply yet", async () => {
    const { prisma } = prismaWithEvent(null);

    await expect(findHarnessReplyMessage(prisma, TURN_ID)).resolves.toBeNull();
  });

  it("ignores a malformed message id instead of delivering another message", async () => {
    const { prisma } = prismaWithEvent({ ...projectedReply, message_id: "not-a-uuid" });

    await expect(findHarnessReplyMessage(prisma, TURN_ID)).resolves.toBeNull();
  });
});
