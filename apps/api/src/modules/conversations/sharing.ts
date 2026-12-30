import {
  conversationShareCreateSchema,
  conversationShareListSchema,
  type ConversationShareList,
  conversationShareSnapshotSchema,
  type ConversationShareCreate,
  type ConversationShareReceipt,
  type ConversationShareSnapshot,
} from "@linksense/shared";

import { z } from "zod";
import type { PrismaClient } from "../../generated/prisma/client.js";
import type { ProtectedDisclosure } from "../sensitive-data/outbound.js";
import { AppError } from "../../lib/errors.js";

// Access fields are server-owned and stripped from user-supplied previews.
const accessSchema = z.object({
  expires_at: z.iso.datetime().optional(),
  revoked_at: z.iso.datetime().optional(),
});

const listRowSchema = z.object({
  id: z.uuid(), created_at: z.date(), expires_at: z.iso.datetime().nullable(),
});

type ConversationReader = {
  get(ownerId: string, conversationId: string): Promise<unknown>;
};

export class ConversationShareService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly conversations: ConversationReader,
    private readonly disclose: ProtectedDisclosure,
  ) {}

  async create(
    ownerId: string,
    conversationId: string,
    input: ConversationShareCreate,
  ): Promise<ConversationShareReceipt> {
    // Validate ownership against the unfiltered task resources. The share
    // transform can omit a completed plan or an answer replaced after preview.
    const source = conversationShareSnapshotSchema.in.parse(
      await this.conversations.get(ownerId, conversationId),
    );
    const { snapshot, expires_in_days } = conversationShareCreateSchema.parse(input);
    const messages = new Map(
      source.messages.map((message) => [message.id, message]),
    );
    const turns = new Set(source.turns.map((turn) => turn.id));
    const files = new Map(source.files.map((file) => [file.id, file]));
    // The owner supplies the frozen preview, including text that may have changed
    // since it was displayed. Only resources from this task may be included.
    if (
      snapshot.conversation.id !== conversationId ||
      snapshot.messages.some((message) => {
        const original = messages.get(message.id);
        return (
          !original ||
          original.role !== message.role ||
          (original.turn_id ?? null) !== (message.turn_id ?? null)
        );
      }) ||
      snapshot.turns.some((turn) => !turns.has(turn.id)) ||
      snapshot.files.some((file) => {
        const original = files.get(file.id);
        return (
          !original ||
          original.status === "staged" ||
          Boolean(original.pending_request_id) ||
          original.kind !== file.kind ||
          original.turn_id !== file.turn_id ||
          (file.conversation_id !== undefined &&
            file.conversation_id !== conversationId)
        );
      })
    )
      throw new AppError("VALIDATION_ERROR");

    const share = await this.disclose({
      source: "share", ownerId, conversationId, turnId: null,
      // API callers can supply free text even in display metadata. Inspect
      // those fields after projection, without including resource identifiers.
      content: () => [
        snapshot.conversation.title,
        snapshot.conversation.created_at,
        snapshot.conversation.updated_at,
        ...snapshot.messages.flatMap(message => [message.content_text, message.created_at, message.updated_at]),
        ...snapshot.files.flatMap(file => [file.filename, file.mime_type, file.status, file.created_at, file.updated_at]),
        ...snapshot.turns.flatMap(turn => [
          turn.started_at, turn.completed_at, turn.interrupt_requested_at,
          turn.interrupted_at, turn.created_at, turn.updated_at,
        ]),
      ].filter((value): value is string => typeof value === "string" && value.length > 0),
    }, () => this.prisma.conversationShare.create({
      data: {
        conversationId,
        ownerId,
        titleSnapshot: snapshot.conversation.title,
        snapshotJson: expires_in_days ? {
          ...snapshot,
          expires_at: new Date(Date.now() + expires_in_days * 86_400_000).toISOString(),
        } : snapshot,
      },
    }));

    return projectConversationShare(share, accessSchema.parse(share.snapshotJson).expires_at);
  }

  async list(ownerId: string, conversationId: string, offset: number): Promise<ConversationShareList> {
    // Read only the access metadata. A single snapshot can contain thousands of messages.
    const now = new Date().toISOString();
    const rows = z.array(listRowSchema).parse(await this.prisma.$queryRaw`
      SELECT id, created_at, snapshot_json ->> 'expires_at' AS expires_at
      FROM conversation_shares
      WHERE owner_id = ${ownerId}::uuid AND conversation_id = ${conversationId}::uuid
        AND NOT (snapshot_json ? 'revoked_at')
        AND (NOT (snapshot_json ? 'expires_at') OR snapshot_json ->> 'expires_at' > ${now})
      ORDER BY created_at DESC, id DESC LIMIT 21 OFFSET ${offset}
    `);
    return conversationShareListSchema.parse({
      links: rows.slice(0, 20).map(row => ({ ...row, created_at: row.created_at.toISOString() })),
      has_more: rows.length > 20,
    });
  }

  async revoke(ownerId: string, conversationId: string, shareId: string): Promise<void> {
    await this.prisma.$transaction(async tx => {
      const where = { id: shareId, ownerId, conversationId };
      const share = await tx.conversationShare.findFirst({ where, select: { snapshotJson: true } });
      if (!share) throw new AppError("CONVERSATION_NOT_FOUND");
      const access = accessSchema.parse(share.snapshotJson);
      if (access.revoked_at) return;
      const snapshot = share.snapshotJson;
      if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) throw new AppError("INTERNAL_ERROR");
      await tx.conversationShare.update({
        where, data: { snapshotJson: { ...snapshot, revoked_at: new Date().toISOString() } },
      });
      await tx.auditLog.create({
        data: {
          actorId: ownerId, action: "conversation_share_revoked", targetType: "conversation",
          targetId: conversationId, result: "success", metadataJson: {},
        },
      });
    });
  }

  async get(
    shareId: string,
  ): Promise<
    ConversationShareReceipt & { snapshot: ConversationShareSnapshot }
  > {
    const share = await this.prisma.conversationShare.findUnique({
      where: { id: shareId },
    });
    if (!share) throw new AppError("CONVERSATION_NOT_FOUND");

    const access = accessSchema.safeParse(share.snapshotJson);
    if (!access.success || access.data.revoked_at ||
        (access.data.expires_at && Date.parse(access.data.expires_at) <= Date.now())) {
      throw new AppError("CONVERSATION_NOT_FOUND");
    }
    const snapshot = conversationShareSnapshotSchema.safeParse(
      share.snapshotJson,
    );
    if (!snapshot.success) throw new AppError("INTERNAL_ERROR");

    return { ...projectConversationShare(share, access.data.expires_at), snapshot: snapshot.data };
  }
}

function projectConversationShare(share: {
  id: string;
  conversationId: string;
  titleSnapshot: string;
  createdAt: Date;
  updatedAt: Date;
}, expiresAt?: string): ConversationShareReceipt {
  return {
    ...(expiresAt ? { expires_at: expiresAt } : {}),
    id: share.id,
    conversation_id: share.conversationId,
    title: share.titleSnapshot,
    url_path: `/share/${share.id}`,
    created_at: share.createdAt.toISOString(),
    updated_at: share.updatedAt.toISOString(),
  };
}
