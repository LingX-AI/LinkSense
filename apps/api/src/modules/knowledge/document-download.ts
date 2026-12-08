import { createHash, randomBytes } from "node:crypto";

import dayjs from "dayjs";
import { z } from "zod";

import {
  uuidSchema,
  type KnowledgeDocumentDownloadInput,
  type KnowledgeDocumentDownloadTicket,
} from "@linksense/shared";

import { AppError } from "../../lib/errors.js";
import type { TurnKnowledgeDocumentReferenceStore } from "./knowledge-document-ref-store.js";
import type { KnowledgeService } from "./service.js";
import { resolveKnowledgeTurnActor, type KnowledgeTurnDatabase, type KnowledgeTurnLocator } from "./turn-scope.js";
import type { KnowledgeOriginalFile } from "./types.js";

const DOWNLOAD_URL_TTL_MINUTES = 5;
const downloadTargetSchema = z.strictObject({
  knowledgeBaseId: uuidSchema,
  documentId: uuidSchema,
  documentVersionId: uuidSchema,
});

type DownloadRedis = {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    mode: "PXAT",
    expiry: number,
    condition: "NX",
  ): Promise<"OK" | null>;
};

export class KnowledgeDocumentDownloadService {
  constructor(
    private readonly prisma: KnowledgeTurnDatabase,
    private readonly redis: DownloadRedis,
    private readonly knowledge: Pick<KnowledgeService, "getOriginalDownloadMetadata" | "downloadOriginal">,
    private readonly references: Pick<TurnKnowledgeDocumentReferenceStore, "readDocument">,
  ) {}

  async issue(
    input: KnowledgeTurnLocator & { document: KnowledgeDocumentDownloadInput },
  ): Promise<KnowledgeDocumentDownloadTicket> {
    const actor = await resolveKnowledgeTurnActor(this.prisma, input);
    const target = await this.#locateDocument(input.turnId, input.document);
    const metadata = await this.knowledge.getOriginalDownloadMetadata(
      actor,
      target,
    ).catch((error: unknown) => {
      // A supplied document ID must not reveal whether a private document exists.
      if (
        error instanceof AppError &&
        (error.code === "KNOWLEDGE_BASE_NOT_FOUND" ||
          error.code === "KNOWLEDGE_BASE_ACCESS_DENIED" ||
          error.code === "KNOWLEDGE_BASE_DISABLED")
      ) {
        throw new AppError("KNOWLEDGE_DOCUMENT_NOT_FOUND");
      }
      throw error;
    });

    const token = randomBytes(32).toString("base64url");
    const expiresAt = dayjs().add(DOWNLOAD_URL_TTL_MINUTES, "minute");
    const stored = await this.redis.set(
      downloadKey(input.turnId, token),
      JSON.stringify({
        documentId: target.documentId,
        knowledgeBaseId: metadata.knowledgeBaseId,
        documentVersionId: metadata.documentVersionId,
      }),
      "PXAT",
      expiresAt.valueOf(),
      "NX",
    );
    if (stored !== "OK") throw new AppError("KNOWLEDGE_ORIGINAL_UNAVAILABLE");

    return {
      success: true,
      filename: metadata.filename,
      expires_at: expiresAt.toISOString(),
      download_token: token,
    };
  }

  async download(
    input: KnowledgeTurnLocator & { downloadToken: string },
  ): Promise<KnowledgeOriginalFile> {
    const actor = await resolveKnowledgeTurnActor(this.prisma, input);
    const stored = await this.redis.get(downloadKey(input.turnId, input.downloadToken));
    if (stored === null) throw new AppError("KNOWLEDGE_DOCUMENT_NOT_FOUND");
    const target = downloadTargetSchema.parse(JSON.parse(stored));
    return this.knowledge.downloadOriginal(
      actor,
      target.knowledgeBaseId,
      target.documentId,
      target.documentVersionId,
    );
  }

  async #locateDocument(
    turnId: string,
    document: KnowledgeDocumentDownloadInput,
  ): Promise<{
    documentId: string;
    knowledgeBaseId?: string;
    documentVersionId?: string;
  }> {
    if ("document_id" in document) return { documentId: document.document_id };
    const reference = await this.references.readDocument(turnId, document.document_ref);
    if (reference === null) throw new AppError("KNOWLEDGE_DOCUMENT_NOT_FOUND");
    return {
      knowledgeBaseId: reference.knowledgeBaseId,
      documentId: reference.documentId,
      documentVersionId: reference.documentVersionId,
    };
  }
}

function downloadKey(turnId: string, token: string): string {
  const digest = createHash("sha256").update(token).digest("hex");
  return `linksense:knowledge-document-download:${turnId}:${digest}`;
}
