import { Readable } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import { knowledgeDocumentDownloadTicketSchema } from "@linksense/shared";

import { AppError } from "../src/lib/errors.js";
import { KnowledgeDocumentDownloadService } from "../src/modules/knowledge/document-download.js";

const ownerId = "10000000-0000-4000-8000-000000000001";
const conversationId = "20000000-0000-4000-8000-000000000001";
const turnId = "30000000-0000-4000-8000-000000000001";
const otherTurnId = "30000000-0000-4000-8000-000000000002";
const knowledgeBaseId = "40000000-0000-4000-8000-000000000001";
const documentId = "50000000-0000-4000-8000-000000000001";
const documentVersionId = "60000000-0000-4000-8000-000000000001";
const replacementVersionId = "60000000-0000-4000-8000-000000000002";
const documentRef = "document-ref-000000000000000001";
const context = { ownerId, conversationId, turnId };
const actor = { id: ownerId, role: "user", status: "active" };

describe("knowledge document downloads", () => {
  it("denies external principals both original download issuance and redemption", async () => {
    const { service, knowledge, redis } = fixture(null);
    await expect(service.issue({ ...context, document: { document_id: documentId } }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(service.download({ ...context, downloadToken: "untrusted" }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(knowledge.getOriginalDownloadMetadata).not.toHaveBeenCalled();
    expect(redis.get).not.toHaveBeenCalled();
  });

  it("issues an opaque ticket for the current version and redeems that version after replacement", async () => {
    const { service, knowledge, redis, original } = fixture();
    const result = await service.issue({ ...context, document: { document_id: documentId } });
    expect(knowledgeDocumentDownloadTicketSchema.safeParse(result).success).toBe(true);
    expect(result.filename).toBe("原始文件.xlsx");
    expect(knowledge.getOriginalDownloadMetadata).toHaveBeenCalledWith(
      actor, { documentId },
    );
    const expiresAt = Date.parse(result.expires_at);
    expect(expiresAt - Date.now()).toBeGreaterThan(290_000);
    expect(redis.set).toHaveBeenCalledWith(
      expect.any(String), expect.any(String), "PXAT", expiresAt, "NX",
    );
    expect(redis.set.mock.calls[0]?.[0]).not.toContain(result.download_token);

    knowledge.getOriginalDownloadMetadata.mockResolvedValue({
      filename: "replacement.xlsx",
      knowledgeBaseId,
      documentVersionId: replacementVersionId,
    });
    await expect(service.download({ ...context, downloadToken: result.download_token }))
      .resolves.toBe(original);
    expect(knowledge.downloadOriginal).toHaveBeenCalledWith(
      actor, knowledgeBaseId, documentId, documentVersionId,
    );
  });

  it("resolves a document_ref only in its originating turn and preserves its exact version", async () => {
    const { service, knowledge, references } = fixture();
    const document = { document_ref: documentRef };
    await expect(service.issue({ ...context, turnId: otherTurnId, document }))
      .rejects.toMatchObject({ code: "KNOWLEDGE_DOCUMENT_NOT_FOUND" });
    expect(knowledge.getOriginalDownloadMetadata).not.toHaveBeenCalled();
    await expect(service.issue({ ...context, document })).resolves.toMatchObject({ success: true });
    expect(references.readDocument).toHaveBeenCalledWith(turnId, documentRef);
    expect(knowledge.getOriginalDownloadMetadata).toHaveBeenCalledWith(
      actor, { knowledgeBaseId, documentId, documentVersionId },
    );
  });

  it("rejects an unknown ticket, another turn's ticket, and an expired ticket before opening storage", async () => {
    const { service, knowledge, expireAt } = fixture();
    const { download_token, expires_at } = await service.issue({
      ...context, document: { document_id: documentId },
    });
    await expect(service.download({ ...context, turnId: otherTurnId, downloadToken: download_token }))
      .rejects.toMatchObject({ code: "KNOWLEDGE_DOCUMENT_NOT_FOUND" });
    await expect(service.download({ ...context, downloadToken: "b".repeat(43) }))
      .rejects.toMatchObject({ code: "KNOWLEDGE_DOCUMENT_NOT_FOUND" });
    expireAt(Date.parse(expires_at));
    await expect(service.download({ ...context, downloadToken: download_token }))
      .rejects.toMatchObject({ code: "KNOWLEDGE_DOCUMENT_NOT_FOUND" });
    expect(knowledge.downloadOriginal).not.toHaveBeenCalled();
  });

  it("reports an inaccessible document the same way as a missing document", async () => {
    const { service, knowledge, redis } = fixture();
    const request = { ...context, document: { document_id: documentId } };
    knowledge.getOriginalDownloadMetadata.mockRejectedValueOnce(new AppError("KNOWLEDGE_BASE_ACCESS_DENIED"));
    await expect(service.issue(request)).rejects.toMatchObject({ code: "KNOWLEDGE_DOCUMENT_NOT_FOUND" });
    knowledge.getOriginalDownloadMetadata.mockRejectedValueOnce(new AppError("KNOWLEDGE_DOCUMENT_NOT_FOUND"));
    await expect(service.issue(request)).rejects.toMatchObject({ code: "KNOWLEDGE_DOCUMENT_NOT_FOUND" });
    expect(redis.set).not.toHaveBeenCalled();
  });

  it.each([
    "KNOWLEDGE_BASE_ACCESS_DENIED",
    "KNOWLEDGE_DOCUMENT_NOT_FOUND",
    "KNOWLEDGE_ORIGINAL_UNAVAILABLE",
  ] as const)("refuses a previously issued link when download now returns %s", async (code) => {
    const { service, knowledge } = fixture();
    const { download_token } = await service.issue({
      ...context, document: { document_id: documentId },
    });
    knowledge.downloadOriginal.mockRejectedValueOnce(new AppError(code));
    await expect(service.download({ ...context, downloadToken: download_token }))
      .rejects.toMatchObject({ code });
  });

  it("does not create a ticket when the original is unavailable", async () => {
    const { service, knowledge, redis } = fixture();
    knowledge.getOriginalDownloadMetadata.mockRejectedValueOnce(new AppError("KNOWLEDGE_ORIGINAL_UNAVAILABLE"));
    await expect(service.issue({ ...context, document: { document_id: documentId } }))
      .rejects.toMatchObject({ code: "KNOWLEDGE_ORIGINAL_UNAVAILABLE" });
    expect(redis.set).not.toHaveBeenCalled();
  });
});

function fixture(user: typeof actor | null = actor) {
  const prisma = {
    conversationTurn: { findFirst: vi.fn(async () => ({ id: turnId })) },
    conversationTurnStartIntent: { findFirst: vi.fn(async () => null) },
    user: { findUnique: vi.fn(async () => user) },
  } as unknown as ConstructorParameters<typeof KnowledgeDocumentDownloadService>[0];
  let now = Date.now();
  const tickets = new Map<string, { value: string; expires: number }>();
  const redis = {
    set: vi.fn(async (key: string, value: string, _mode: "PXAT", expires: number) => {
      tickets.set(key, { value, expires });
      return "OK" as const;
    }),
    get: vi.fn(async (key: string) => {
      const ticket = tickets.get(key);
      return ticket && ticket.expires > now ? ticket.value : null;
    }),
  };
  const original = {
    filename: "原始文件.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    sizeBytes: 4n,
    stream: Readable.from(Buffer.from([0x50, 0x4b, 0x03, 0x04])),
  };
  const knowledge = {
    getOriginalDownloadMetadata: vi.fn(async () => ({
      filename: original.filename, knowledgeBaseId, documentVersionId,
    })),
    downloadOriginal: vi.fn(async () => original),
  };
  const references = {
    readDocument: vi.fn(async (requestedTurnId: string, ref: string) =>
      requestedTurnId === turnId && ref === documentRef
        ? { knowledgeBaseId, documentId, documentVersionId, contentVerified: false }
        : null,
    ),
  };
  return {
    service: new KnowledgeDocumentDownloadService(prisma, redis, knowledge, references),
    redis,
    knowledge,
    references,
    original,
    expireAt: (timestamp: number) => { now = timestamp; },
  };
}
