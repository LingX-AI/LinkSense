import { artifactReferenceSchema, harnessToolFieldsSchema, type ArtifactReference } from "@linksense/shared";
import { z } from "zod";
import type { Prisma } from "../../generated/prisma/client.js";

const receiptSchema = z.object({ file_id: z.uuid(), artifact_ref: artifactReferenceSchema.optional() });
const attemptSchema = harnessToolFieldsSchema.extend({ item_id: z.string() });

interface DeliveryTarget {
  bundle: boolean;
  lastFailure: bigint;
  successes: bigint[];
  receipts: bigint[];
}

function delivered(target: DeliveryTarget): boolean {
  if (target.receipts.some(sequence => sequence > target.lastFailure)) return true;
  // The file API can commit before queued tool notifications reach the API.
  // A receipt already accounted for by an older version cannot prove a replacement.
  const previousVersions = target.successes.filter(sequence => sequence < target.lastFailure).length;
  return target.receipts.length > previousVersions;
}

/**
 * Read only this turn's registration events, under the terminal projection's
 * conversation lock. Tool starts and file commits can arrive in either order.
 * A retry is successful only if the matching file is actually downloadable.
 */
export async function resolveArtifactDelivery(
  tx: Prisma.TransactionClient, conversationId: string, turnId: string,
): Promise<"none" | "delivered" | "failed"> {
  const rows = await tx.conversationEvent.findMany({
    where: {
      conversationId, turnId,
      OR: [
        { eventType: "conversation.artifact.created" },
        {
          eventType: { in: ["conversation.tool.started", "conversation.tool.completed"] },
          payloadJson: { path: ["tool_activity"], equals: "artifact" },
        },
        {
          eventType: "conversation.tool.completed",
          payloadJson: { path: ["artifact_failure"], equals: "registration" },
        },
      ],
    },
    select: { eventType: true, payloadJson: true, sequenceNo: true },
  });
  const expected = new Map<string, DeliveryTarget>();
  const attempts = new Map<string, DeliveryTarget>();
  const results: Array<{ item: string; sequence: bigint; failed: boolean }> = [];
  const receipts = new Map<string, { ref: ArtifactReference | undefined; sequence: bigint }>();
  let attempted = false;
  for (const row of rows) {
    if (row.eventType === "conversation.artifact.created") {
      const receipt = receiptSchema.safeParse(row.payloadJson).data;
      if (receipt) receipts.set(receipt.file_id, { ref: receipt.artifact_ref, sequence: row.sequenceNo });
      continue;
    }
    const call = attemptSchema.safeParse(row.payloadJson).data;
    if (!call) continue;
    if (call.tool_activity === "image" && call.artifact_failure === "registration") return "failed";
    if (call.tool_activity !== "artifact") continue;
    attempted = true;
    if (call.artifact_ref) {
      const ref = call.artifact_ref;
      const target: DeliveryTarget = expected.get(ref.key) ??
        { bundle: false, lastFailure: 0n, successes: [], receipts: [] };
      // A bundle satisfies a single-file request, never the reverse.
      if (ref.web_bundle) target.bundle = true;
      expected.set(ref.key, target);
      attempts.set(call.item_id, target);
    }
    if (call.tool_outcome) {
      results.push({ item: call.item_id, sequence: row.sequenceNo, failed: call.tool_outcome !== "completed" });
    }
  }
  if (!attempted) return "none";
  if (!receipts.size) return "failed";
  for (const result of results) {
    const target = attempts.get(result.item);
    if (result.failed) {
      if (!target) return "failed";
      if (target.lastFailure < result.sequence) target.lastFailure = result.sequence;
    } else {
      target?.successes.push(result.sequence);
    }
  }
  const files = await tx.conversationFile.findMany({
    where: {
      conversationId, turnId, kind: "artifact", status: "registered", downloadable: true,
      id: { in: [...receipts.keys()] },
    },
    select: { id: true },
  });
  for (const file of files) {
    const receipt = receipts.get(file.id);
    if (!receipt?.ref) continue;
    const target = expected.get(receipt.ref.key);
    if (target && (!target.bundle || receipt.ref.web_bundle)) target.receipts.push(receipt.sequence);
  }
  return files.length && [...expected.values()].every(delivered) ? "delivered" : "failed";
}
