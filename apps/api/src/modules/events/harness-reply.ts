import { uuidSchema } from "@linksense/shared";

import type { PrismaClient } from "../../generated/prisma/client.js";

type HarnessTurnOutcome =
  | { status: "running" }
  | { status: "completed"; text: string | null };

export async function readHarnessTurnOutcome(
  db: Pick<PrismaClient, "conversationEvent" | "conversationMessage">,
  turnId: string,
  formatText: (text: string) => string = (text) => text,
): Promise<HarnessTurnOutcome> {
  const messageId = await findHarnessReplyMessage(db, turnId);
  if (messageId) {
    const message = await db.conversationMessage.findFirst({
      where: { id: messageId, turnId, role: "assistant" },
      select: { contentText: true },
    });
    if (message) return { status: "completed", text: formatText(message.contentText) };
  }

  // The Runner publishes assistant output before the terminal event. Once
  // that event is persisted, a missing message means there was no reply text.
  const terminal = await db.conversationEvent.findFirst({
    where: {
      turnId,
      eventType: "conversation.status.changed",
      payloadJson: { path: ["turn_status"], equals: "completed" },
    },
    select: { id: true },
  });
  return terminal ? { status: "completed", text: null } : { status: "running" };
}

/**
 * Pi and DSH turns carry no native Codex turn id, so their reply is not an
 * `item/completed` event. The runner stream API projects it into a single
 * `conversation.message.completed` event whose payload names the assistant
 * message, in the same shape the stream clients already read.
 *
 * A completed turn may have no projected reply while the Runner outbox is
 * still delivering its events, or when the Agent returned no text.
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
