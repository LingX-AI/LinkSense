import { uuidSchema } from "@linksense/shared";

import type { PrismaClient } from "../../generated/prisma/client.js";

/**
 * Pi and DSH turns carry no native Codex turn id, so their reply is not an
 * `item/completed` event. The runner stream API projects it into a single
 * `conversation.message.completed` event whose payload names the assistant
 * message, in the same shape the stream clients already read.
 *
 * A completed turn can still be waiting for that event to leave the runner
 * outbox, so callers keep polling while this returns null.
 */
export async function findHarnessReplyMessage(
  db: Pick<PrismaClient, "conversationEvent">,
  turnId: string,
): Promise<string | null> {
  const event = await db.conversationEvent.findFirst({
    where: {
      turnId,
      eventType: "conversation.message.completed",
      payloadJson: { path: ["role"], equals: "assistant" },
    },
    orderBy: [{ sequenceNo: "desc" }, { id: "desc" }],
    select: { payloadJson: true },
  });
  const payload = event?.payloadJson;
  if (payload === null || payload === undefined || typeof payload !== "object") return null;
  const messageId = "message_id" in payload ? payload.message_id : undefined;
  return typeof messageId === "string" && uuidSchema.safeParse(messageId).success
    ? messageId
    : null;
}
