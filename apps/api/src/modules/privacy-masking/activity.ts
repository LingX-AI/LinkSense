import {
  PRIVACY_MASKING_ACTIVITY_PAGE_SIZE,
  PRIVACY_MASKING_ACTIVITY_RETENTION_DAYS,
  privacyMaskingActivityResponseSchema,
  protectionDecisionSchema,
  privacyMaskingHintSchema,
  PRIVACY_MASKING_ACTIVITY_HINT_LIMIT,
  type PrivacyMaskingActivityQuery,
  type PrivacyMaskingActivityResponse,
  type RunnerPrivacyMaskingCapture,
} from "@linksense/shared";

import { z } from "zod";
import { sanitizeAuditMetadata } from "../audit/service.js";
import type { PrismaClient } from "../../generated/prisma/client.js";

const dayMs = 24 * 60 * 60 * 1000;

const detailsSchema = z.strictObject({
  decision: protectionDecisionSchema,
  hints: z.array(privacyMaskingHintSchema).max(PRIVACY_MASKING_ACTIVITY_HINT_LIMIT),
});

// Historical rows only contain a list of replacement hints. They cannot
// establish a delivery outcome, so leave the decision unspecified.
function activityDetails(raw: unknown) {
  if (Array.isArray(raw)) return { hints: raw };
  return detailsSchema.parse(raw);
}

export class PrivacyMaskingActivityService {
  constructor(private readonly prisma: PrismaClient) {}

  async record(capture: RunnerPrivacyMaskingCapture): Promise<void> {
    const createdAt = new Date(capture.observed_at);
    const cutoff = new Date(
      createdAt.getTime() -
        PRIVACY_MASKING_ACTIVITY_RETENTION_DAYS * dayMs,
    );
    await this.prisma.$transaction(async (tx) => {
      const inserted = await tx.userPrivacyMaskingRecord.createMany({
        data: [
          {
            userId: capture.owner_id,
            conversationId: capture.conversation_id,
            turnId: capture.turn_id,
            requestId: capture.request_id,
            model: capture.model,
            maskedCount: capture.masked_count,
            kinds: capture.kinds,
            hints: capture.decision ? { decision: capture.decision, hints: capture.hints } : capture.hints,
            createdAt,
          },
        ],
        skipDuplicates: true,
      });
      const { decision } = capture;
      if (inserted.count && decision && (decision.action !== "forward" || decision.outcome !== "accepted")) {
        await tx.auditLog.create({
          data: {
            actorId: capture.owner_id,
            targetId: capture.conversation_id,
            targetType: "conversation",
            action: "data_protection_decided",
            result: decision.action === "blocked" ? "rejected" : decision.outcome === "accepted" ? "success" : "failed",
            metadataJson: sanitizeAuditMetadata("data_protection_decided", {
              ...decision, request_id: capture.request_id, turn_id: capture.turn_id, masked_count: capture.masked_count,
            }),
          },
        });
      }
      await tx.userPrivacyMaskingRecord.deleteMany({
        where: { userId: capture.owner_id, createdAt: { lt: cutoff } },
      });
    });
  }

  async listForUser(
    userId: string,
    query: PrivacyMaskingActivityQuery,
  ): Promise<PrivacyMaskingActivityResponse> {
    const since = new Date(Date.now() - query.days * dayMs);
    const before = query.before ? new Date(query.before) : undefined;
    const [summary, rows] = await Promise.all([
      this.prisma.userPrivacyMaskingRecord.aggregate({
        where: { userId, createdAt: { gte: since } },
        _sum: { maskedCount: true },
        _count: { _all: true },
      }),
      this.prisma.userPrivacyMaskingRecord.findMany({
        where: {
          userId,
          createdAt: {
            gte: since,
            ...(before && !query.before_id ? { lt: before } : {}),
          },
          ...(before && query.before_id
            ? { OR: [{ createdAt: { lt: before } }, { createdAt: before, id: { lt: query.before_id } }] }
            : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: PRIVACY_MASKING_ACTIVITY_PAGE_SIZE + 1,
      }),
    ]);
    const page = rows.slice(0, PRIVACY_MASKING_ACTIVITY_PAGE_SIZE);
    const last = page.at(-1);
    return privacyMaskingActivityResponseSchema.parse({
      summary: {
        masked_count: summary._sum.maskedCount ?? 0,
        request_count: summary._count._all,
      },
      records: page.map((row) => ({
        id: row.id,
        model: row.model,
        masked_count: row.maskedCount,
        kinds: row.kinds,
        ...activityDetails(row.hints),
        request_id: row.requestId,
        created_at: row.createdAt.toISOString(),
      })),
      next_before:
        rows.length > PRIVACY_MASKING_ACTIVITY_PAGE_SIZE && last
          ? last.createdAt.toISOString()
          : null,
    });
  }
}
