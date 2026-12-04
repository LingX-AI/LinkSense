import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  open,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, relative, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import { isDeepStrictEqual } from "node:util";

import {
  conversationEventSchema,
  desktopArtifactMaxBytes,
  desktopArtifactPathDigestSchema,
  INTERACTIVE_APPLICATION_FILE_SOURCE,
  interactiveApplicationFileSchema,
  type InteractiveApplicationFile,
  isMeaninglessTemporaryUploadFilename,
  workspacePermissionPolicy,
  webBundleManifestSchema,
  type TaskArtifactFileType,
  imagePreviewMimeTypeSchema,
  MAX_IMAGE_PREVIEW_BYTES,
  type ImagePreviewRegistration,
} from "@linksense/shared";
import { detectCfbf } from "@file-type/cfbf";
import { FileTypeParser } from "file-type";
import { z } from "zod";

import type { AppConfig } from "../../config.js";
import {
  Prisma,
  type PrismaClient,
} from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import { readStableRegularFile } from "../../lib/stable-regular-file.js";
import { ensureSharedWorkspaceDirectory } from "../../lib/shared-workspace-directory.js";
import {
  resolveConversationWorkspaceEntry,
  resolveConversationWorkspaceRoot,
} from "../../lib/user-runtime-paths.js";
import type { ObjectStorage } from "../../adapters/object-storage.js";
import type { LinkSenseRedis } from "../../adapters/redis.js";
import {
  sanitizeAuditMetadata,
  type AuditContext,
  type AuditService,
} from "../audit/service.js";
import {
  projectTaskTitle,
  type ConversationService,
} from "../conversations/service.js";
import { nextConversationEventSequence } from "../events/sequence.js";
import { taskArtifactFileTypeFilter } from "./task-artifact-file-type-filter.js";
import { getOrCreateArtifactThumbnail } from "./artifact-thumbnail.js";
import { captureWebBundle } from "../web-sites/bundle.js";
import type { WebBundleManifest } from "@linksense/shared";
import { desktopArtifactObjectKey } from "./desktop-artifact-storage.js";

export interface FileCleanupScheduler {
  enqueueObjectDelete(objectKey: string): Promise<void>;
  enqueueWorkspaceDirectoryRemoval(
    ownerId: string,
    conversationId: string,
    absolutePath: string,
  ): Promise<void>;
}

/**
 * Parsed from a single HTTP Range header by the route layer. Keeping the
 * syntactic parsing out of the storage adapter makes the service responsible
 * for resolving it against the verified object size.
 */
export type ArtifactPreviewMediaRangeRequest =
  | { type: "full" }
  | { type: "from"; start: number; end?: number }
  | { type: "suffix"; length: number };

type TaskArtifactCursor = {
  createdAt: Date;
  id: string;
};

type TaskArtifactRow = {
  id: string;
  conversationId: string;
  conversationTitle: string;
  conversationTitleSource: string;
  conversationArchiveStatus: string;
  turnId: string | null;
  source: string;
  filename: string;
  mimeType: string | null;
  sizeBytes: bigint;
  createdAt: Date;
  updatedAt: Date;
};

type WorkspaceFilePreviewContent = {
  data: Buffer;
  filename: string;
  mimeType: AttachmentPreviewMimeType;
  sizeBytes: number;
};

type ReferenceableFileRow = TaskArtifactRow & {
  kind: "attachment" | "artifact";
};

type ReferenceableFileSummary = {
  id: string;
  conversation_id: string;
  kind: "attachment" | "artifact";
  filename: string;
  mime_type: string | null;
  size_bytes: number;
  created_at: string;
  task: {
    id: string;
    title: string;
    archive_status: string;
  };
};

const desktopArtifactIdSchema = z
  .uuid()
  .transform((value) => value.toLowerCase());

/**
 * A desktop artifact receipt whose bytes were already streamed, byte-verified
 * (size, MIME, SHA-256) and committed by the upload-confirmation step. Every
 * identifier is server-issued; the device never chooses ids or object keys.
 */
const verifiedDesktopArtifactInputSchema = z.strictObject({
  ownerId: desktopArtifactIdSchema,
  conversationId: desktopArtifactIdSchema,
  projectionTurnId: desktopArtifactIdSchema,
  artifactId: desktopArtifactIdSchema,
  displayName: z.string().min(1).max(260),
  mimeType: z.string().min(1).max(160),
  sizeBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  multipart: z.literal(true).optional(),
  webBundle: webBundleManifestSchema.optional(),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/iu)
    .transform((value) => value.toLowerCase()),
  desktopSourcePathDigest: desktopArtifactPathDigestSchema.optional(),
});

export type VerifiedDesktopArtifactInput = z.infer<
  typeof verifiedDesktopArtifactInputSchema
>;

export function parseTaskArtifactCursor(
  value: string,
): TaskArtifactCursor | null {
  const separator = value.indexOf("|");
  if (separator < 0) return null;
  const createdAt = new Date(value.slice(0, separator));
  const id = value.slice(separator + 1);
  if (Number.isNaN(createdAt.getTime()) || !isUuid(id)) return null;
  return { createdAt, id };
}

export class FileService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly conversations: ConversationService,
    private readonly storage: ObjectStorage,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
    private readonly redis: LinkSenseRedis,
    private readonly cleanup: FileCleanupScheduler,
    private readonly removeDirectory: (
      absolutePath: string,
    ) => Promise<void> = (absolutePath) =>
      rm(absolutePath, { recursive: true, force: true }),
  ) {}

  async listTaskArtifacts(
    ownerId: string,
    input: {
      search?: string;
      fileType?: TaskArtifactFileType;
      cursor?: string;
      limit: number;
    },
  ) {
    const cursor = input.cursor
      ? parseTaskArtifactCursor(input.cursor)
      : null;
    if (input.cursor && !cursor) throw new AppError("VALIDATION_ERROR");
    const cursorFilter = cursor
      ? Prisma.sql`AND (
          f.created_at < ${cursor.createdAt}
          OR (f.created_at = ${cursor.createdAt} AND f.id < CAST(${cursor.id} AS uuid))
        )`
      : Prisma.empty;
    const searchFilter = input.search
      ? Prisma.sql`AND (
          strpos(lower(f.filename), lower(${input.search})) > 0
          OR strpos(lower(c.title), lower(${input.search})) > 0
        )`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<TaskArtifactRow[]>(Prisma.sql`
      SELECT
        f.id,
        f.conversation_id AS "conversationId",
        c.title AS "conversationTitle",
        c.title_source AS "conversationTitleSource",
        c.archive_status AS "conversationArchiveStatus",
        f.turn_id AS "turnId",
        f.source,
        f.filename,
        f.mime_type AS "mimeType",
        f.size_bytes AS "sizeBytes",
        f.created_at AS "createdAt",
        f.updated_at AS "updatedAt"
      FROM conversation_files AS f
      INNER JOIN conversations AS c ON c.id = f.conversation_id
      WHERE c.owner_id = CAST(${ownerId} AS uuid)
        AND f.kind = 'artifact'
        AND f.source IN ('agent_generated', 'system_generated')
        AND f.status = 'registered'
        AND f.downloadable = TRUE
        AND f.storage_backend = 'minio'
        AND f.minio_object_key IS NOT NULL
        ${cursorFilter}
        ${searchFilter}
        ${input.fileType ? taskArtifactFileTypeFilter(input.fileType) : Prisma.empty}
      ORDER BY f.created_at DESC, f.id DESC
      LIMIT ${input.limit + 1}
    `);
    const selected = rows.slice(0, input.limit);
    return {
      items: selected.map(projectTaskArtifact),
      next_cursor:
        rows.length > input.limit
          ? selected.at(-1)
            ? encodeTaskArtifactCursor(selected.at(-1)!)
            : null
          : null,
    };
  }

  async listReferenceableFiles(
    ownerId: string,
    input: {
      search?: string;
      excludeConversationId?: string;
      cursor?: string;
      limit: number;
    },
  ): Promise<{ items: ReferenceableFileSummary[]; next_cursor: string | null }> {
    const cursor = input.cursor ? parseTaskArtifactCursor(input.cursor) : null;
    if (input.cursor && !cursor) throw new AppError("VALIDATION_ERROR");
    const rows = await this.prisma.$queryRaw<ReferenceableFileRow[]>(Prisma.sql`
      SELECT
        f.id,
        f.conversation_id AS "conversationId",
        c.title AS "conversationTitle",
        c.title_source AS "conversationTitleSource",
        c.archive_status AS "conversationArchiveStatus",
        f.turn_id AS "turnId",
        f.kind,
        f.source,
        f.filename,
        f.mime_type AS "mimeType",
        f.size_bytes AS "sizeBytes",
        f.created_at AS "createdAt",
        f.updated_at AS "updatedAt"
      FROM conversation_files AS f
      INNER JOIN conversations AS c ON c.id = f.conversation_id
      WHERE c.owner_id = CAST(${ownerId} AS uuid)
        AND f.size_bytes >= 0
        AND f.size_bytes <= ${this.config.upload.maxFileSizeBytes}
        AND (
          (f.kind = 'artifact' AND f.source IN ('agent_generated', 'system_generated')
            AND f.status = 'registered' AND f.downloadable = TRUE
            AND f.storage_backend = 'minio' AND f.minio_object_key IS NOT NULL)
          OR (f.kind = 'attachment' AND f.source = 'user_upload'
            AND f.status = 'bound' AND f.storage_backend = 'workspace'
            AND f.workspace_root_rel_path IS NOT NULL
            AND f.workspace_relative_path IS NOT NULL
            AND f.checksum_sha256 IS NOT NULL)
        )
        ${input.excludeConversationId
          ? Prisma.sql`AND f.conversation_id <> CAST(${input.excludeConversationId} AS uuid)`
          : Prisma.empty}
        ${input.search
          ? Prisma.sql`AND strpos(lower(f.filename), lower(${input.search})) > 0`
          : Prisma.empty}
        ${cursor
          ? Prisma.sql`AND (
              f.created_at < ${cursor.createdAt}
              OR (f.created_at = ${cursor.createdAt} AND f.id < CAST(${cursor.id} AS uuid))
            )`
          : Prisma.empty}
      ORDER BY f.created_at DESC, f.id DESC
      LIMIT ${input.limit + 1}
    `);
    const selected = rows.slice(0, input.limit);
    const last = selected.at(-1);
    return {
      items: selected.map(projectReferenceableFile),
      next_cursor: rows.length > input.limit && last
        ? encodeTaskArtifactCursor(last)
        : null,
    };
  }

  async referenceFile(
    ownerId: string,
    conversationId: string,
    sourceFileId: string,
    context: AuditContext,
  ): Promise<ReturnType<typeof projectFile>> {
    await this.conversations.assertOwner(ownerId, conversationId);
    const source = await this.prisma.conversationFile.findFirst({
      where: { id: sourceFileId },
    });
    if (!source || source.conversationId === conversationId) {
      throw new AppError("NOT_FOUND");
    }
    await this.conversations.assertOwner(ownerId, source.conversationId);
    if (
      source.sizeBytes < 0n ||
      source.sizeBytes > BigInt(this.config.upload.maxFileSizeBytes) ||
      !(
        (source.kind === "artifact" &&
          (source.source === "agent_generated" || source.source === "system_generated") &&
          source.status === "registered" && source.downloadable &&
          source.storageBackend === "minio" && source.minioObjectKey) ||
        (source.kind === "attachment" && source.source === "user_upload" &&
          source.status === "bound" && source.storageBackend === "workspace" &&
          source.workspaceRootRelPath && source.workspaceRelativePath &&
          source.checksumSha256)
      )
    ) {
      throw new AppError("NOT_FOUND");
    }

    let data: Buffer;
    if (source.storageBackend === "minio" && source.minioObjectKey) {
      try {
        const size = await this.storage.getObjectSize(source.minioObjectKey);
        if (size !== Number(source.sizeBytes)) throw new AppError("NOT_FOUND");
        const stream = await this.storage.getObjectStream(source.minioObjectKey);
        data = Buffer.alloc(size);
        let bytes = 0;
        try {
          for await (const chunk of stream) {
            if (!(chunk instanceof Uint8Array)) throw new AppError("NOT_FOUND");
            if (bytes + chunk.byteLength > size) throw new AppError("NOT_FOUND");
            data.set(chunk, bytes);
            bytes += chunk.byteLength;
          }
        } finally {
          stream.destroy();
        }
        if (bytes !== size) throw new AppError("NOT_FOUND");
      } catch {
        throw new AppError("NOT_FOUND");
      }
    } else if (
      source.storageBackend === "workspace" &&
      source.workspaceRootRelPath && source.workspaceRelativePath
    ) {
      try {
        const root = await realpath(workspaceRoot(
          this.config.workspaceRoot, ownerId, source.workspaceRootRelPath,
        ));
        const candidate = resolve(root, source.workspaceRelativePath);
        assertDescendant(root, candidate);
        const actual = await realpath(candidate);
        if (actual !== candidate) throw new AppError("NOT_FOUND");
        assertDescendant(root, actual);
        const pathStats = await lstat(actual);
        if (!pathStats.isFile()) throw new AppError("NOT_FOUND");
        data = await readStableRegularFile(actual, pathStats, {
          maximumBytes: this.config.upload.maxFileSizeBytes,
          invalidFileError: () => new AppError("NOT_FOUND"),
          fileTooLargeError: () => new AppError("NOT_FOUND"),
        });
      } catch {
        throw new AppError("NOT_FOUND");
      }
    } else {
      throw new AppError("NOT_FOUND");
    }
    if (
      BigInt(data.byteLength) !== source.sizeBytes ||
      (source.checksumSha256 && sha256(data) !== source.checksumSha256.toLowerCase())
    ) {
      throw new AppError("NOT_FOUND");
    }
    return this.uploadAttachment(ownerId, conversationId, {
      filename: source.filename,
      ...(source.mimeType ? { reportedMimeType: source.mimeType } : {}),
      data,
    }, context);
  }

  async listInteractiveAttachments(
    ownerId: string,
    conversationId: string,
  ): Promise<{ items: InteractiveApplicationFile[] }> {
    await this.conversations.assertInteractiveFileAccess(ownerId, conversationId);
    const files = await this.prisma.conversationFile.findMany({
      where: {
        conversationId,
        kind: "attachment",
        source: INTERACTIVE_APPLICATION_FILE_SOURCE,
        status: { in: ["staged", "bound"] },
      },
      orderBy: { createdAt: "asc" },
    });
    return {
      items: files.map((file) => interactiveApplicationFileSchema.parse({
        id: file.id,
        filename: file.filename,
        mime_type: file.mimeType,
        size_bytes: Number(file.sizeBytes),
        status: file.status,
        turn_id: file.turnId,
      })),
    };
  }

  async uploadAttachment(
    ownerId: string,
    conversationId: string,
    input: {
      filename: string;
      reportedMimeType?: string;
      data: Buffer;
      interactive?: boolean;
    },
    context: AuditContext,
  ) {
    return this.withConversationLock(conversationId, async () => {
      const conversation = await this.conversations.assertOwner(ownerId, conversationId);
      if (input.interactive) {
        await this.conversations.assertInteractiveFileAccess(ownerId, conversationId);
      }
      const count = await this.prisma.conversationFile.count({
        where: { conversationId, kind: "attachment" },
      });
      if (
        count >= this.config.upload.maxFilesPerConversation ||
        input.data.byteLength > this.config.upload.maxFileSizeBytes
      ) {
        throw new AppError("FILE_LIMIT_EXCEEDED");
      }
      const filename = safeFilename(input.filename);
      if (isMeaninglessTemporaryUploadFilename(filename)) {
        throw new AppError("ATTACHMENT_TEMPORARY_FILE_SKIPPED");
      }
      const detectedMimeType = normalizeMime(
        (await detectFileType(input.data))?.mime,
      );
      const inferredMimeType =
        !detectedMimeType && hasCfbfSignature(input.data)
          ? undefined
          : mimeTypeFromFilename(filename);
      const reportedMimeType = normalizeMime(input.reportedMimeType);
      const mimeType = resolveAttachmentUploadMimeType(
        detectedMimeType,
        inferredMimeType,
        reportedMimeType,
      );
      const id = randomUUID();
      const relPath = `attachments/${id}/${filename}`;
      const destination = workspaceEntry(
        this.config.workspaceRoot,
        ownerId,
        conversation.workspaceRelPath,
        relPath,
      );
      await ensureSharedWorkspaceDirectory(
        workspaceRoot(
          this.config.workspaceRoot,
          ownerId,
          conversation.workspaceRelPath,
        ),
        dirname(destination),
      );
      await writeFile(destination, input.data, {
        flag: "wx",
        mode: workspacePermissionPolicy.sharedReadableFile,
      });

      try {
        const result = await this.prisma.$transaction(async (tx) => {
          const lockedConversation = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id
            FROM conversations
            WHERE id = ${conversationId}::uuid
              AND owner_id = ${ownerId}::uuid
            FOR UPDATE
          `;
          if (lockedConversation.length !== 1) {
            throw new AppError("CONVERSATION_NOT_FOUND");
          }
          const file = await tx.conversationFile.create({
            data: {
              id,
              conversationId,
              kind: "attachment",
              source: input.interactive
                ? INTERACTIVE_APPLICATION_FILE_SOURCE
                : "user_upload",
              status: "staged",
              filename,
              mimeType,
              sizeBytes: BigInt(input.data.byteLength),
              checksumSha256: sha256(input.data),
              storageBackend: "workspace",
              workspaceRelativePath: relPath,
              workspaceRootRelPath: conversation.workspaceRelPath,
              downloadable: false,
              createdBy: ownerId,
            },
          });
          const sequenceNo = await nextConversationEventSequence(
            tx,
            conversationId,
          );
          const event = await tx.conversationEvent.create({
            data: {
              conversationId,
              sequenceNo,
              eventType: "conversation.file.created",
              visibility: "user_visible",
              payloadJson: {
                schema_version: 1,
                file_id: file.id,
                display_name: file.filename,
                mime_type: file.mimeType,
                size_bytes: Number(file.sizeBytes),
              },
              sseEventId: `${conversationId}:${sequenceNo}`,
            },
          });
          await tx.auditLog.create({
            data: {
              actorId: ownerId,
              action: "conversation_attachment_uploaded",
              targetType: "conversation_file",
              targetId: file.id,
              result: "success",
              metadataJson: sanitizeAuditMetadata(
                "conversation_attachment_uploaded",
                {
                  conversation_id: conversationId,
                  mime_type: file.mimeType,
                  size_bytes: Number(file.sizeBytes),
                },
              ),
              ipAddress: context.ipAddress ?? null,
              userAgent: context.userAgent ?? null,
            },
          });
          return { file, event };
        });
        await this.redis
          .publishConversationEvent(
            conversationId,
            projectFileEvent(result.event),
          )
          .catch(() => undefined);
        return projectFile(result.file);
      } catch (error) {
        await this.removeWorkspaceDirectoryOrEnqueue(
          ownerId,
          conversationId,
          dirname(destination),
        );
        throw error;
      }
    });
  }

  async deleteStagedAttachment(
    ownerId: string,
    conversationId: string,
    fileId: string,
    context: AuditContext,
  ): Promise<void> {
    await this.deleteStagedAttachments(
      ownerId,
      conversationId,
      [fileId],
      context,
    );
  }

  async deleteStagedAttachments(
    ownerId: string,
    conversationId: string,
    fileIds: readonly string[],
    context: AuditContext,
    interactive = false,
  ): Promise<void> {
    const requestedFileIds = [...new Set(fileIds)];
    if (requestedFileIds.length === 0) return;

    const result = await this.withConversationLock(conversationId, async () => {
      await this.conversations.assertOwner(ownerId, conversationId);
      if (interactive) {
        await this.conversations.assertInteractiveFileAccess(ownerId, conversationId);
      }
      return this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id
          FROM conversation_files
          WHERE conversation_id = ${conversationId}::uuid
            AND kind = 'attachment'
            AND status = 'staged'
            AND id IN (${Prisma.join(
              requestedFileIds.map((id) => Prisma.sql`${id}::uuid`),
            )})
          ORDER BY id
          FOR UPDATE
        `;
        if (interactive && locked.length !== requestedFileIds.length) {
          throw new AppError("CONFLICT");
        }
        if (locked.length === 0) return { files: [], events: [] };

        const lockedIds = locked.map((file) => file.id);
        const protectedRows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT DISTINCT referenced_file.id
          FROM (
            SELECT attachment.value->>'id' AS id
            FROM conversation_turn_start_intents AS intent
            CROSS JOIN LATERAL jsonb_array_elements(intent.attachments_json)
              AS attachment(value)
            WHERE intent.conversation_id = ${conversationId}::uuid
              AND attachment.value->>'id' IN (${Prisma.join(lockedIds)})

            UNION

            SELECT intent.message_display_json->>'file_id' AS id
            FROM conversation_turn_start_intents AS intent
            WHERE intent.conversation_id = ${conversationId}::uuid
              AND intent.message_display_json->>'file_id' IN (${Prisma.join(
                lockedIds,
              )})
          ) AS referenced_file
          WHERE referenced_file.id IS NOT NULL
        `;
        const protectedIds = new Set(protectedRows.map((row) => row.id));
        const deletableIds = lockedIds.filter((id) => !protectedIds.has(id));
        if (interactive && deletableIds.length !== requestedFileIds.length) {
          throw new AppError("CONFLICT");
        }
        if (deletableIds.length === 0) return { files: [], events: [] };

        const files = await tx.conversationFile.findMany({
          where: {
            id: { in: deletableIds },
            ...(interactive ? { source: INTERACTIVE_APPLICATION_FILE_SOURCE } : {}),
            conversationId,
            kind: "attachment",
            status: "staged",
          },
          orderBy: { id: "asc" },
        });
        if (interactive && files.length !== requestedFileIds.length) {
          throw new AppError("NOT_FOUND");
        }
        if (files.length === 0) return { files: [], events: [] };
        await tx.conversationFile.deleteMany({
          where: { id: { in: files.map((file) => file.id) } },
        });

        const firstSequenceNo = await nextConversationEventSequence(
          tx,
          conversationId,
        );
        const events = await tx.conversationEvent.createManyAndReturn({
          data: files.map((file, index) => {
            const sequenceNo = firstSequenceNo + BigInt(index);
            return {
              conversationId,
              sequenceNo,
              eventType: "conversation.file.updated",
              visibility: "user_visible",
              payloadJson: {
                schema_version: 1,
                file_id: file.id,
                status: "removed",
              },
              sseEventId: `${conversationId}:${sequenceNo}`,
            };
          }),
        });
        await tx.auditLog.createMany({
          data: files.map((file) => ({
            actorId: ownerId,
            action: "conversation_staged_attachment_removed",
            targetType: "conversation_file",
            targetId: file.id,
            result: "success",
            metadataJson: sanitizeAuditMetadata(
              "conversation_staged_attachment_removed",
              { conversation_id: conversationId },
            ),
            ipAddress: context.ipAddress ?? null,
            userAgent: context.userAgent ?? null,
          })),
        });
        events.sort((left, right) =>
          left.sequenceNo < right.sequenceNo ? -1 : 1,
        );
        return { files, events };
      });
    });

    for (const file of result.files) {
      if (file.workspaceRelativePath && file.workspaceRootRelPath) {
        const root = workspaceRoot(
          this.config.workspaceRoot,
          ownerId,
          file.workspaceRootRelPath,
        );
        const target = workspaceEntry(
          this.config.workspaceRoot,
          ownerId,
          file.workspaceRootRelPath,
          file.workspaceRelativePath,
        );
        const attachmentDirectory = dirname(target);
        assertDescendant(root, attachmentDirectory);
        await this.removeWorkspaceDirectoryOrEnqueue(
          ownerId,
          conversationId,
          attachmentDirectory,
        );
      }
    }
    for (const event of result.events) {
      await this.redis
        .publishConversationEvent(
          conversationId,
          projectFileEvent(event),
        )
        .catch(() => undefined);
    }
  }

  async readAttachmentPreviewContent(
    ownerId: string,
    conversationId: string,
    fileId: string,
  ): Promise<WorkspaceFilePreviewContent> {
    return this.readWorkspacePreviewContent(
      ownerId, conversationId, fileId, "attachment",
    );
  }

  async readImagePreviewContent(
    ownerId: string,
    conversationId: string,
    fileId: string,
  ): Promise<WorkspaceFilePreviewContent> {
    return this.readWorkspacePreviewContent(
      ownerId, conversationId, fileId, "image_preview",
    );
  }

  private async readWorkspacePreviewContent(
    ownerId: string,
    conversationId: string,
    fileId: string,
    kind: "attachment" | "image_preview",
  ): Promise<WorkspaceFilePreviewContent> {
    const allowedStatuses = kind === "attachment"
      ? ["staged", "bound"]
      : ["registered"];
    await this.conversations.assertOwner(ownerId, conversationId);
    const file = await this.prisma.conversationFile.findFirst({
      where: {
        id: fileId,
        conversationId,
        kind,
        status: { in: allowedStatuses },
        storageBackend: "workspace",
      },
      select: {
        filename: true,
        mimeType: true,
        status: true,
        sizeBytes: true,
        checksumSha256: true,
        workspaceRelativePath: true,
        workspaceRootRelPath: true,
      },
    });
    const previewMimeType = resolveAttachmentPreviewMimeType(
      file?.filename ?? "",
      file?.mimeType ?? null,
    );
    const maximumPreviewSize = previewMimeType
      ? maximumAttachmentPreviewSize(previewMimeType, this.config)
      : 0;
    if (
      !file ||
      !allowedStatuses.includes(file.status) ||
      !previewMimeType ||
      (kind === "image_preview" &&
        !imagePreviewMimeTypeSchema.safeParse(previewMimeType).success) ||
      !file.workspaceRelativePath ||
      !file.workspaceRootRelPath ||
      !file.checksumSha256 ||
      file.sizeBytes <= 0n ||
      (kind === "image_preview" &&
        file.sizeBytes > BigInt(MAX_IMAGE_PREVIEW_BYTES)) ||
      file.sizeBytes > BigInt(maximumPreviewSize)
    ) {
      throwAttachmentPreviewUnavailable();
    }

    const root = await realpath(
      workspaceRoot(this.config.workspaceRoot, ownerId, file.workspaceRootRelPath),
    ).catch(throwAttachmentPreviewUnavailable);
    const candidate = resolve(root, file.workspaceRelativePath);
    assertAttachmentPreviewDescendant(root, candidate);
    const actual = await realpath(candidate).catch(
      throwAttachmentPreviewUnavailable,
    );
    if (actual !== candidate) throwAttachmentPreviewUnavailable();
    assertAttachmentPreviewDescendant(root, actual);
    const pathStats = await lstat(actual).catch(
      throwAttachmentPreviewUnavailable,
    );
    if (!pathStats.isFile()) throwAttachmentPreviewUnavailable();

    const data = await readStableRegularFile(actual, pathStats, {
      maximumBytes: maximumPreviewSize,
      invalidFileError: () => new AppError("NOT_FOUND"),
      fileTooLargeError: () => new AppError("NOT_FOUND"),
    }).catch(throwAttachmentPreviewUnavailable);
    if (
      BigInt(data.byteLength) !== file.sizeBytes ||
      sha256(data) !== file.checksumSha256.toLowerCase()
    ) {
      throwAttachmentPreviewUnavailable();
    }
    const detectedMimeType = normalizeMime((await detectFileType(data))?.mime);
    const verifiedMimeType = resolveVerifiedMimeType(
      detectedMimeType,
      mimeTypeFromFilename(file.filename),
      normalizeMime(file.mimeType ?? undefined),
    );
    if (
      verifiedMimeType !== previewMimeType ||
      ((isPreviewImageMimeType(previewMimeType) ||
        isPreviewMediaMimeType(previewMimeType)) &&
        (previewMimeType === "image/svg+xml"
          ? detectedMimeType !== undefined && detectedMimeType !== previewMimeType
          : detectedMimeType !== previewMimeType))
    ) {
      throwAttachmentPreviewUnavailable();
    }

    return {
      data,
      filename: file.filename,
      mimeType: previewMimeType,
      sizeBytes: data.byteLength,
    };
  }

  async registerImagePreview(
    input: ImagePreviewRegistration & { ownerId: string },
  ): Promise<{ file_id: string }> {
    return this.withConversationLock(input.conversationId, async () => {
      const conversation = await this.conversations.assertOwner(
        input.ownerId, input.conversationId,
      );
      const turn = await this.prisma.conversationTurn.findFirst({
        where: {
          conversationId: input.conversationId,
          codexTurnId: input.turnId,
          submittedBy: input.ownerId,
          status: "running",
        },
      });
      if (!turn) throw new AppError("FORBIDDEN");
      const root = await realpath(
        workspaceRoot(
          this.config.workspaceRoot, input.ownerId, conversation.workspaceRelPath,
        ),
      );
      const candidate = resolve(root, input.workspaceRelativePath);
      assertAttachmentPreviewDescendant(root, candidate);
      const actual = await realpath(candidate).catch(
        throwAttachmentPreviewUnavailable,
      );
      assertAttachmentPreviewDescendant(root, actual);
      const info = await lstat(actual).catch(throwAttachmentPreviewUnavailable);
      const data = await readStableRegularFile(actual, info, {
        maximumBytes: Math.min(
          MAX_IMAGE_PREVIEW_BYTES, this.config.upload.maxFileSizeBytes,
        ),
        invalidFileError: () => new AppError("NOT_FOUND"),
        fileTooLargeError: () => new AppError("FILE_LIMIT_EXCEEDED"),
      });
      const detectedMime = imagePreviewMimeTypeSchema.safeParse(
        (await detectFileType(data))?.mime,
      );
      if (!detectedMime.success || detectedMime.data !== input.mimeType) {
        throw new AppError("VALIDATION_ERROR");
      }
      const filename = artifactDisplayName(input.displayName, detectedMime.data);
      const checksumSha256 = sha256(data);
      const existing = await this.prisma.conversationFile.findFirst({
        where: {
          conversationId: input.conversationId,
          mimeType: detectedMime.data,
          checksumSha256,
          sizeBytes: BigInt(data.byteLength),
          storageBackend: "workspace",
          workspaceRootRelPath: conversation.workspaceRelPath,
          OR: [
            { kind: "attachment", status: "bound", pendingRequestId: null },
            { kind: "image_preview", status: "registered", turnId: turn.id },
          ],
        },
        select: { id: true },
        orderBy: { createdAt: "asc" },
      });
      if (existing) return { file_id: existing.id };

      const id = randomUUID();
      const relativePath = `.linksense/image-previews/${id}/${filename}`;
      const destination = resolve(root, relativePath);
      await ensureSharedWorkspaceDirectory(root, dirname(destination));
      try {
        await writeFile(destination, data, {
          flag: "wx", mode: workspacePermissionPolicy.sharedReadonlyFile,
        });
        const event = await this.prisma.$transaction(async (tx) => {
          await tx.conversationFile.create({
            data: {
              id,
              conversationId: input.conversationId,
              turnId: turn.id,
              kind: "image_preview",
              source: "system_generated",
              status: "registered",
              filename,
              mimeType: detectedMime.data,
              sizeBytes: BigInt(data.byteLength),
              checksumSha256,
              storageBackend: "workspace",
              workspaceRelativePath: relativePath,
              workspaceRootRelPath: conversation.workspaceRelPath,
              downloadable: false,
            },
          });
          const sequenceNo = await nextConversationEventSequence(
            tx, input.conversationId,
          );
          return tx.conversationEvent.create({
            data: {
              conversationId: input.conversationId,
              turnId: turn.id,
              sequenceNo,
              eventType: "conversation.file.created",
              visibility: "user_collapsed",
              payloadJson: {
                schema_version: 1,
                file_id: id,
                display_name: filename,
                mime_type: detectedMime.data,
                size_bytes: data.byteLength,
              },
              sseEventId: `${input.conversationId}:${sequenceNo}`,
            },
          });
        });
        await this.redis
          .publishConversationEvent(input.conversationId, projectFileEvent(event))
          .catch(() => undefined);
        return { file_id: id };
      } catch (error) {
        await this.removeWorkspaceDirectoryOrEnqueue(
          input.ownerId, input.conversationId, dirname(destination),
        );
        throw error;
      }
    });
  }

  async registerArtifact(input: {
    ownerId: string;
    conversationId: string;
    codexTurnId: string;
    workspaceRelativePath: string;
    displayName: string;
    mimeType?: string;
    artifactKind?: string;
    webRootRelativePath?: string;
  }) {
    return this.withConversationLock(input.conversationId, async () => {
      const turn = await this.prisma.conversationTurn.findFirst({
        where: {
          conversationId: input.conversationId,
          codexTurnId: input.codexTurnId,
          submittedBy: input.ownerId,
          status: "running",
        },
      });
      if (!turn) throw new AppError("FORBIDDEN");
      const conversation = await this.conversations.assertOwner(input.ownerId, input.conversationId);
      const root = await realpath(
        workspaceRoot(
          this.config.workspaceRoot,
          input.ownerId,
          conversation.workspaceRelPath,
        ),
      );
      const candidate = resolve(root, input.workspaceRelativePath);
      assertDescendant(root, candidate);
      const actual = await realpath(candidate).catch(() => {
        throw new AppError("ARTIFACT_NOT_FOUND");
      });
      assertDescendant(root, actual);
      const pathStats = await lstat(actual).catch(() => {
        throw new AppError("ARTIFACT_NOT_FOUND");
      });
      if (!pathStats.isFile()) {
        throw new AppError("ARTIFACT_REGISTRATION_INVALID");
      }
      const data = await readStableRegularFile(actual, pathStats, {
        maximumBytes: this.config.upload.maxFileSizeBytes,
        invalidFileError: () =>
          new AppError("ARTIFACT_REGISTRATION_INVALID"),
        fileTooLargeError: () => new AppError("FILE_LIMIT_EXCEEDED"),
      });
      const detectedMimeType = normalizeMime(
        (await detectFileType(data))?.mime,
      );
      const inferredMimeType = mimeTypeFromFilename(actual);
      const reportedMimeType = normalizeMime(input.mimeType);
      const mimeType = resolveArtifactMimeType(
        detectedMimeType,
        inferredMimeType,
        reportedMimeType,
      );
      const id = randomUUID();
      const displayName = artifactDisplayName(
        input.displayName || basename(actual),
        mimeType,
      );
      const objectKey = `conversations/${input.conversationId}/artifacts/${id}/${displayName}`;
      await this.storage.putObject(objectKey, data, {
        "content-type": mimeType,
      });
      let webBundle: WebBundleManifest | null = null;
      try {
        if (input.webRootRelativePath) {
          if (mimeType !== "text/html") throw new AppError("WEB_SITE_BUNDLE_INVALID");
          webBundle = await captureWebBundle({ workspaceRoot: root, directory: input.webRootRelativePath,
            entry: actual, entryData: data, fileId: id, storage: this.storage,
            cleanup: (key) => this.removeObjectOrEnqueue(input.conversationId, key),
          });
        }
        const file = await this.prisma.$transaction((tx) =>
          this.createArtifactRecord(tx, {
            ownerId: input.ownerId,
            conversationId: input.conversationId,
            turnId: turn.id,
            fileId: id,
            displayName,
            mimeType,
            sizeBytes: BigInt(data.byteLength),
            checksumSha256: sha256(data),
            objectKey,
            webBundle,
          }),
        );
        await this.publishArtifactEvents(
          input.conversationId,
          turn.id,
          file.created,
          file.eventSequence,
          file.systemCapabilityEventId,
        );
        return {
          success: true,
          artifact_id: file.created.id,
          file_id: file.created.id,
          display_name: file.created.filename,
          download_card_event_id: file.created.downloadCardEventId,
        };
      } catch (error) {
        await this.removeObjectOrEnqueue(input.conversationId, objectKey);
        if (webBundle) await Promise.all(webBundle.files.map(file => this.removeObjectOrEnqueue(input.conversationId, file.object_key)));
        throw error;
      }
    });
  }

  /**
   * Registers an artifact whose final object was already streamed and
   * byte-verified (size, MIME, SHA-256) by the desktop upload-confirmation
   * step. Identity and the object key are server-issued, so replaying the same
   * receipt is an idempotent read: it creates no new events or audit rows and
   * never rewrites or deletes the committed artifact.
   *
   * Everything runs under the conversation lock in one transaction:
   *  1. lock the owned, active, local conversation row;
   *  2. run `check(tx)`, which must fence the exact device, run, turn and
   *     revocation state (the orchestrator locks the device/owner rows there);
   *  3. read the exact running, non-interrupted, non-completed turn;
   *  4. only then read or create the artifact row and its receipt.
   *
   * The fence precedes the receipt read, so a revoked or finished run cannot
   * replay a committed artifact, and there is no expiry or terminal grace.
   *
   * The object belongs to the caller. This method must not delete it: a failed
   * registration leaves the bytes for the orchestrator to reconcile instead of
   * destroying an object whose write may have succeeded.
   */
  async registerVerifiedDesktopArtifact(
    input: VerifiedDesktopArtifactInput,
    check: (tx: Prisma.TransactionClient) => Promise<void>,
  ) {
    const parsed = verifiedDesktopArtifactInputSchema.safeParse(input);
    if (!parsed.success) throw new AppError("VALIDATION_ERROR");
    const verified = parsed.data;
    const mimeType = normalizeMime(verified.mimeType);
    if (!isStructuredMimeType(mimeType)) {
      throw new AppError("ARTIFACT_REGISTRATION_INVALID");
    }
    if (verified.sizeBytes > (verified.multipart ? desktopArtifactMaxBytes : this.config.upload.maxFileSizeBytes)) {
      throw new AppError("FILE_LIMIT_EXCEEDED");
    }
    if (verified.webBundle && mimeType !== "text/html") throw new AppError("ARTIFACT_REGISTRATION_INVALID");
    const displayName = artifactDisplayName(verified.displayName, mimeType);
    const objectKey = desktopArtifactObjectKey(
      verified.conversationId,
      verified.artifactId,
    );
    const sizeBytes = BigInt(verified.sizeBytes);

    return this.withConversationLock(verified.conversationId, async () => {
      const outcome = await this.prisma.$transaction(async (tx) => {
        // Same lock as the attachment, deletion, and desktop projection flows,
        // so ownership, archive state, and the execution target cannot change
        // while this receipt is validated and committed.
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id
          FROM conversations
          WHERE id = ${verified.conversationId}::uuid
            AND owner_id = ${verified.ownerId}::uuid
            AND archive_status = 'active'
            AND execution_target = 'local'
          FOR UPDATE
        `;
        if (locked.length !== 1) throw new AppError("FORBIDDEN");

        await check(tx);

        const turn = await tx.conversationTurn.findFirst({
          where: {
            id: verified.projectionTurnId,
            conversationId: verified.conversationId,
            submittedBy: verified.ownerId,
            status: "running",
            interruptRequestedAt: null,
            completedAt: null,
          },
          select: { id: true },
        });
        if (!turn) throw new AppError("FORBIDDEN");

        const committed = await tx.conversationFile.findFirst({
          where: { id: verified.artifactId },
        });
        if (committed) {
          assertCommittedDesktopArtifact(committed, {
            conversationId: verified.conversationId,
            turnId: turn.id,
            displayName,
            mimeType,
            sizeBytes,
            checksumSha256: verified.sha256,
            objectKey,
          });
          // A replay never changes an existing binding. Old artifacts have no
          // digest and stay replayable; when both sides carry one it must match.
          if (committed.desktopSourcePathDigest && verified.desktopSourcePathDigest &&
              committed.desktopSourcePathDigest !== verified.desktopSourcePathDigest) {
            throw new AppError("CONFLICT");
          }
          if (verified.webBundle) {
            const bundle = await tx.webArtifactBundle.findFirst({
              where: { fileId: committed.id, ownerId: verified.ownerId, conversationId: verified.conversationId },
            });
            const archived = webBundleManifestSchema.safeParse(bundle?.manifestJson);
            if (!archived.success || !isDeepStrictEqual(archived.data, verified.webBundle)) throw new AppError("CONFLICT");
          }
          return { artifact: committed, turnId: turn.id, created: null };
        }

        const created = await this.createArtifactRecord(tx, {
          ownerId: verified.ownerId,
          conversationId: verified.conversationId,
          turnId: turn.id,
          fileId: verified.artifactId,
          displayName,
          mimeType,
          sizeBytes,
          checksumSha256: verified.sha256,
          objectKey,
          ...(verified.desktopSourcePathDigest && { desktopSourcePathDigest: verified.desktopSourcePathDigest }),
          ...(verified.webBundle && { webBundle: verified.webBundle }),
        });
        return { artifact: created.created, turnId: turn.id, created };
      });

      if (outcome.created) {
        await this.publishArtifactEvents(
          verified.conversationId,
          outcome.turnId,
          outcome.created.created,
          outcome.created.eventSequence,
          outcome.created.systemCapabilityEventId,
        );
      }
      return {
        success: true,
        artifact_id: outcome.artifact.id,
        file_id: outcome.artifact.id,
        display_name: outcome.artifact.filename,
        download_card_event_id: outcome.artifact.downloadCardEventId,
      };
    });
  }

  /**
   * The single artifact publication path shared by the cloud workspace flow and
   * the verified desktop flow: file row, optional web bundle, capability event,
   * download-card event, and audit row commit together or not at all.
   */
  private async createArtifactRecord(
    tx: Prisma.TransactionClient,
    input: {
      ownerId: string;
      conversationId: string;
      turnId: string;
      fileId: string;
      displayName: string;
      mimeType: string;
      sizeBytes: bigint;
      checksumSha256: string;
      objectKey: string;
      desktopSourcePathDigest?: string;
      webBundle?: WebBundleManifest | null;
    },
  ) {
    const eventSequence = await nextConversationEventSequence(
      tx,
      input.conversationId,
    );
    const downloadCardEventId = randomUUID();
    const systemCapabilityEventId = randomUUID();
    const created = await tx.conversationFile.create({
      data: {
        id: input.fileId,
        conversationId: input.conversationId,
        turnId: input.turnId,
        kind: "artifact",
        source: "agent_generated",
        status: "registered",
        filename: input.displayName,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        checksumSha256: input.checksumSha256,
        ...(input.desktopSourcePathDigest && {
          desktopSourcePathDigest: input.desktopSourcePathDigest,
          createdBy: input.ownerId,
        }),
        storageBackend: "minio",
        minioObjectKey: input.objectKey,
        downloadable: true,
        downloadCardEventId,
      },
    });
    if (input.webBundle) {
      await tx.webArtifactBundle.create({
        data: {
          fileId: input.fileId,
          ownerId: input.ownerId,
          conversationId: input.conversationId,
          manifestJson: input.webBundle,
        },
      });
    }
    await tx.conversationEvent.create({
      data: {
        id: systemCapabilityEventId,
        conversationId: input.conversationId,
        turnId: input.turnId,
        sequenceNo: eventSequence,
        eventType: "conversation.system_capability.used",
        visibility: "user_collapsed",
        payloadJson: {
          schema_version: 1,
          system_capability_key: "linksense_file_service",
          usage_type: "system_file_service",
          name: "LinkSense File Service",
          safe_summary: "registered downloadable artifact",
        },
        sseEventId: `${input.conversationId}:${eventSequence}`,
      },
    });
    await tx.conversationEvent.create({
      data: {
        id: downloadCardEventId,
        conversationId: input.conversationId,
        turnId: input.turnId,
        sequenceNo: eventSequence + 1n,
        eventType: "conversation.artifact.created",
        visibility: "user_visible",
        payloadJson: {
          schema_version: 1,
          file_id: created.id,
          display_name: created.filename,
          mime_type: created.mimeType,
          size_bytes: Number(created.sizeBytes),
        },
        sseEventId: `${input.conversationId}:${eventSequence + 1n}`,
      },
    });
    await tx.auditLog.create({
      data: {
        actorId: input.ownerId,
        action: "conversation_artifact_registered",
        targetType: "conversation_file",
        targetId: created.id,
        result: "success",
        metadataJson: sanitizeAuditMetadata(
          "conversation_artifact_registered",
          {
            conversation_id: input.conversationId,
            turn_id: input.turnId,
            size_bytes: Number(created.sizeBytes),
            mime_type: created.mimeType,
          },
        ),
      },
    });
    return { created, eventSequence, systemCapabilityEventId };
  }

  private async publishArtifactEvents(
    conversationId: string,
    turnId: string,
    created: {
      id: string;
      filename: string;
      mimeType: string | null;
      sizeBytes: bigint;
      downloadCardEventId: string | null;
    },
    eventSequence: bigint,
    systemCapabilityEventId: string,
  ): Promise<void> {
    const systemCapabilityEvent = {
      id: systemCapabilityEventId,
      conversation_id: conversationId,
      turn_id: turnId,
      sequence_no: Number(eventSequence),
      event_type: "conversation.system_capability.used",
      visibility: "user_collapsed",
      payload: {
        schema_version: 1,
        system_capability_key: "linksense_file_service",
        usage_type: "system_file_service",
        name: "LinkSense File Service",
        safe_summary: "registered downloadable artifact",
      },
      sse_event_id: `${conversationId}:${eventSequence}`,
      created_at: new Date().toISOString(),
    };
    const artifactEvent = {
      id: created.downloadCardEventId,
      conversation_id: conversationId,
      turn_id: turnId,
      sequence_no: Number(eventSequence + 1n),
      event_type: "conversation.artifact.created",
      visibility: "user_visible",
      payload: {
        schema_version: 1,
        file_id: created.id,
        display_name: created.filename,
        mime_type: created.mimeType,
        size_bytes: Number(created.sizeBytes),
      },
      sse_event_id: `${conversationId}:${eventSequence + 1n}`,
      created_at: new Date().toISOString(),
    };
    await this.redis
      .publishConversationEvent(conversationId, systemCapabilityEvent)
      .catch(() => undefined);
    await this.redis
      .publishConversationEvent(conversationId, artifactEvent)
      .catch(() => undefined);
  }

  async createDownloadLink(
    ownerId: string,
    conversationId: string,
    fileId: string,
    context: AuditContext,
    executionTarget?: "cloud",
  ) {
    return this.withConversationLock(conversationId, async () => {
      try {
        await this.conversations.assertOwner(ownerId, conversationId, executionTarget);
      } catch (error) {
        await this.audit
          .write({
            ...context,
            actorId: ownerId,
            action: "artifact_download_link_rejected",
            targetType: "conversation_file",
            targetId: fileId,
            result: "rejected",
            metadata: {
              conversation_id: conversationId,
              reason_code: "CONVERSATION_NOT_FOUND",
            },
          })
          .catch(() => undefined);
        throw error;
      }
      const file = await this.prisma.conversationFile.findFirst({
        where: {
          id: fileId,
          conversationId,
          kind: "artifact",
          downloadable: true,
        },
      });
      if (!file?.minioObjectKey) {
        await this.audit.write({
          ...context,
          actorId: ownerId,
          action: "artifact_download_link_rejected",
          targetType: "conversation_file",
          targetId: fileId,
          result: "rejected",
          metadata: { conversation_id: conversationId },
        });
        throw new AppError("ARTIFACT_NOT_FOUND");
      }
      const url = await this.storage.presignedGetObject(
        file.minioObjectKey,
        this.config.minio.downloadTtlSeconds,
      );
      await this.audit.write({
        ...context,
        actorId: ownerId,
        action: "artifact_download_link_issued",
        targetType: "conversation_file",
        targetId: fileId,
        result: "success",
        metadata: {
          conversation_id: conversationId,
          expires_seconds: this.config.minio.downloadTtlSeconds,
        },
      });
      return {
        url,
        expires_at: new Date(
          Date.now() + this.config.minio.downloadTtlSeconds * 1_000,
        ).toISOString(),
        filename: file.filename,
      };
    });
  }

  async readArtifactDownload(
    ownerId: string,
    conversationId: string,
    fileId: string,
    context: AuditContext,
    executionTarget?: "cloud",
  ): Promise<{
    data: Readable;
    filename: string;
    mimeType: string;
    sizeBytes: number;
  }> {
    try {
      await this.conversations.assertOwner(ownerId, conversationId, executionTarget);
    } catch (error) {
      await this.audit
        .write({
          ...context,
          actorId: ownerId,
          action: "artifact_download_rejected",
          targetType: "conversation_file",
          targetId: fileId,
          result: "rejected",
          metadata: {
            conversation_id: conversationId,
            reason_code: "CONVERSATION_NOT_FOUND",
          },
        })
        .catch(() => undefined);
      throw error;
    }

    const file = await this.prisma.conversationFile.findFirst({
      where: {
        id: fileId,
        conversationId,
        kind: "artifact",
        downloadable: true,
        storageBackend: "minio",
      },
      select: {
        filename: true,
        mimeType: true,
        minioObjectKey: true,
        sizeBytes: true,
      },
    });
    if (
      !file?.minioObjectKey ||
      file.sizeBytes <= 0n ||
      file.sizeBytes > BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      await this.audit.write({
        ...context,
        actorId: ownerId,
        action: "artifact_download_rejected",
        targetType: "conversation_file",
        targetId: fileId,
        result: "rejected",
        metadata: { conversation_id: conversationId },
      });
      throw new AppError("ARTIFACT_NOT_FOUND");
    }

    const sizeBytes = Number(file.sizeBytes);
    const storedSizeBytes = await this.storage.getObjectSize(
      file.minioObjectKey,
    );
    if (storedSizeBytes !== sizeBytes || storedSizeBytes <= 0) {
      await this.audit.write({
        ...context,
        actorId: ownerId,
        action: "artifact_download_rejected",
        targetType: "conversation_file",
        targetId: fileId,
        result: "rejected",
        metadata: {
          conversation_id: conversationId,
          reason_code: "OBJECT_SIZE_MISMATCH",
        },
      });
      throw new AppError("ARTIFACT_NOT_FOUND");
    }

    await this.audit.write({
      ...context,
      actorId: ownerId,
      action: "artifact_download_started",
      targetType: "conversation_file",
      targetId: fileId,
      result: "success",
      metadata: {
        conversation_id: conversationId,
        size_bytes: sizeBytes,
        mime_type: file.mimeType,
      },
    });
    return {
      data: await this.storage.getObjectStream(file.minioObjectKey),
      filename: file.filename,
      mimeType: file.mimeType || "application/octet-stream",
      sizeBytes,
    };
  }

  async createArtifactPreviewLink(
    ownerId: string,
    conversationId: string,
    fileId: string,
    executionTarget?: "cloud",
  ) {
    await this.conversations.assertOwner(ownerId, conversationId, executionTarget);
    const file = await this.prisma.conversationFile.findFirst({
      where: {
        id: fileId,
        conversationId,
        kind: "artifact",
        downloadable: true,
        storageBackend: "minio",
        mimeType: { in: [...PREVIEW_LINK_MIME_TYPES] },
      },
      select: {
        filename: true,
        kind: true,
        downloadable: true,
        storageBackend: true,
        mimeType: true,
        minioObjectKey: true,
        sizeBytes: true,
      },
    });
    if (
      !file ||
      file.kind !== "artifact" ||
      !file.downloadable ||
      file.storageBackend !== "minio" ||
      !isPreviewLinkMimeType(file.mimeType) ||
      !matchesPreviewFilename(file.filename, file.mimeType) ||
      !file.minioObjectKey ||
      file.sizeBytes <= 0n ||
      file.sizeBytes >
        BigInt(maximumPreviewLinkSize(file.mimeType, this.config))
    ) {
      throw new AppError("ARTIFACT_NOT_FOUND");
    }

    const storedSizeBytes = await this.storage.getObjectSize(
      file.minioObjectKey,
    );
    if (storedSizeBytes !== Number(file.sizeBytes)) {
      throw new AppError("ARTIFACT_NOT_FOUND");
    }

    const url = await this.storage.presignedGetObject(
      file.minioObjectKey,
      this.config.minio.downloadTtlSeconds,
    );
    return {
      url,
      expires_at: new Date(
        Date.now() + this.config.minio.downloadTtlSeconds * 1_000,
      ).toISOString(),
      filename: file.filename,
    };
  }

  async readArtifactThumbnail(
    ownerId: string,
    conversationId: string,
    fileId: string,
  ): Promise<Buffer> {
    await this.conversations.assertOwner(ownerId, conversationId);
    const where = {
      id: fileId, conversationId, kind: "artifact", status: "registered",
      downloadable: true, storageBackend: "minio",
    };
    const file = await this.prisma.conversationFile.findFirst({
      where,
      select: {
        filename: true, mimeType: true, minioObjectKey: true,
        sizeBytes: true, checksumSha256: true,
      },
    });
    if (
      !file || !isPreviewArtifactImageMimeType(file.mimeType) ||
      !matchesPreviewFilename(file.filename, file.mimeType) || !file.minioObjectKey
    ) {
      throw new AppError("ARTIFACT_NOT_FOUND");
    }
    return getOrCreateArtifactThumbnail({
      source: {
        conversationId, fileId, objectKey: file.minioObjectKey,
        mimeType: file.mimeType, sizeBytes: Number(file.sizeBytes),
        checksumSha256: file.checksumSha256,
      },
      storage: this.storage,
      coordinator: this.redis,
      maximumSourceBytes: Math.min(this.config.upload.maxFileSizeBytes, 20 * 1024 * 1024),
      assertCurrent: async () => {
        const current = await this.prisma.conversationFile.findFirst({
          where: { ...where, minioObjectKey: file.minioObjectKey },
          select: { id: true },
        });
        if (!current) throw new AppError("ARTIFACT_NOT_FOUND");
      },
      scheduleRemoval: (key) => this.cleanup.enqueueObjectDelete(key),
    });
  }

  /**
   * Streams a verified media artifact without buffering it in the API process.
   * The route converts the resolved range into the corresponding HTTP 200/206
   * response. This route is an authenticated fallback; browser media elements
   * normally use the short-lived object URL from createArtifactPreviewLink.
   */
  async readArtifactPreviewMedia(
    ownerId: string,
    conversationId: string,
    fileId: string,
    requestedRange: ArtifactPreviewMediaRangeRequest,
  ): Promise<{
    data: Readable;
    filename: string;
    mimeType: PreviewMediaMimeType;
    sizeBytes: number;
    range: { start: number; end: number } | null;
  }> {
    await this.conversations.assertOwner(ownerId, conversationId);
    const file = await this.prisma.conversationFile.findFirst({
      where: {
        id: fileId,
        conversationId,
        kind: "artifact",
        downloadable: true,
        storageBackend: "minio",
        mimeType: { in: [...PREVIEW_MEDIA_MIME_TYPES] },
      },
      select: {
        filename: true,
        kind: true,
        downloadable: true,
        storageBackend: true,
        mimeType: true,
        minioObjectKey: true,
        sizeBytes: true,
      },
    });
    if (
      !file ||
      file.kind !== "artifact" ||
      !file.downloadable ||
      file.storageBackend !== "minio" ||
      !isPreviewMediaMimeType(file.mimeType) ||
      !matchesPreviewFilename(file.filename, file.mimeType) ||
      !file.minioObjectKey ||
      file.sizeBytes <= 0n ||
      file.sizeBytes > BigInt(maximumPreviewMediaSize(this.config))
    ) {
      throw new AppError("ARTIFACT_NOT_FOUND");
    }

    const sizeBytes = Number(file.sizeBytes);
    const storedSizeBytes = await this.storage.getObjectSize(
      file.minioObjectKey,
    );
    if (
      storedSizeBytes !== sizeBytes ||
      storedSizeBytes <= 0 ||
      storedSizeBytes > maximumPreviewMediaSize(this.config)
    ) {
      throw new AppError("ARTIFACT_NOT_FOUND");
    }

    const range = resolveArtifactPreviewMediaRange(requestedRange, sizeBytes);
    return {
      data:
        range === null
          ? await this.storage.getObjectStream(file.minioObjectKey)
          : await this.storage.getObjectRangeStream(
              file.minioObjectKey,
              range.start,
              range.end - range.start + 1,
            ),
      filename: file.filename,
      mimeType: file.mimeType,
      sizeBytes,
      range,
    };
  }

  async readArtifactPreviewDocument(
    ownerId: string,
    conversationId: string,
    fileId: string,
    executionTarget?: "cloud",
  ): Promise<{
    data: Readable;
    filename: string;
    mimeType: PreviewContentMimeType;
    sizeBytes: number;
  }> {
    await this.conversations.assertOwner(ownerId, conversationId, executionTarget);
    const file = await this.prisma.conversationFile.findFirst({
      where: {
        id: fileId,
        conversationId,
        kind: "artifact",
        downloadable: true,
        storageBackend: "minio",
      },
      select: {
        filename: true,
        kind: true,
        downloadable: true,
        storageBackend: true,
        mimeType: true,
        minioObjectKey: true,
        sizeBytes: true,
      },
    });
    const previewMimeType = resolvePreviewContentMimeType(
      file?.filename ?? "",
      file?.mimeType ?? null,
    );
    if (
      !file ||
      file.kind !== "artifact" ||
      !file.downloadable ||
      file.storageBackend !== "minio" ||
      !previewMimeType ||
      !file.minioObjectKey
    ) {
      throw new AppError("ARTIFACT_NOT_FOUND");
    }

    const maximumPreviewSize = maximumPreviewContentSize(
      previewMimeType,
      this.config,
    );
    if (file.sizeBytes <= 0n || file.sizeBytes > BigInt(maximumPreviewSize)) {
      throw new AppError("ARTIFACT_NOT_FOUND");
    }

    const sizeBytes = Number(file.sizeBytes);
    const storedSizeBytes = await this.storage.getObjectSize(
      file.minioObjectKey,
    );
    if (
      storedSizeBytes !== sizeBytes ||
      storedSizeBytes <= 0 ||
      storedSizeBytes > maximumPreviewSize
    ) {
      throw new AppError("ARTIFACT_NOT_FOUND");
    }

    return {
      data: await this.storage.getObjectStream(file.minioObjectKey),
      filename: file.filename,
      mimeType: previewMimeType,
      sizeBytes,
    };
  }

  /** @deprecated Use readArtifactPreviewDocument for previewable documents. */
  async readArtifactOfficeDocument(
    ownerId: string,
    conversationId: string,
    fileId: string,
  ) {
    return this.readArtifactPreviewDocument(ownerId, conversationId, fileId);
  }

  /** @deprecated Use readArtifactPreviewDocument for previewable documents. */
  async readArtifactPresentation(
    ownerId: string,
    conversationId: string,
    fileId: string,
  ) {
    return this.readArtifactPreviewDocument(ownerId, conversationId, fileId);
  }

  private async withConversationLock<T>(
    conversationId: string,
    action: () => Promise<T>,
  ): Promise<T> {
    let token: string | null = null;
    for (let attempt = 0; attempt < 400 && !token; attempt += 1) {
      token = await this.redis.acquireConversationLock(
        conversationId,
        120_000,
      );
      if (!token) {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
      }
    }
    if (!token) throw new AppError("CONFLICT");
    try {
      return await action();
    } finally {
      await this.redis
        .releaseConversationLock(conversationId, token)
        .catch(() => undefined);
    }
  }

  private async removeWorkspaceDirectoryOrEnqueue(
    ownerId: string,
    conversationId: string,
    absolutePath: string,
  ): Promise<void> {
    try {
      await this.removeDirectory(absolutePath);
    } catch {
      await this.cleanup
        .enqueueWorkspaceDirectoryRemoval(ownerId, conversationId, absolutePath)
        .catch(() =>
          this.writeCleanupEnqueueFailure(conversationId, "workspace"),
        );
    }
  }

  private async removeObjectOrEnqueue(
    conversationId: string,
    objectKey: string,
  ): Promise<void> {
    try {
      await this.storage.removeObject(objectKey);
    } catch {
      await this.cleanup
        .enqueueObjectDelete(objectKey)
        .catch(() =>
          this.writeCleanupEnqueueFailure(conversationId, "object_storage"),
        );
    }
  }

  private async writeCleanupEnqueueFailure(
    conversationId: string,
    resourceType: "workspace" | "object_storage",
  ): Promise<void> {
    await this.audit
      .write({
        actorId: null,
        action: "file_cleanup_enqueue_failed",
        targetType: "conversation",
        targetId: conversationId,
        result: "failed",
        metadata: {
          conversation_id: conversationId,
          resource_type: resourceType,
          reason_code: "CLEANUP_QUEUE_UNAVAILABLE",
        },
      })
      .catch(() => undefined);
  }
}

function safeFilename(input: string): string {
  const value = Array.from(basename(input).normalize("NFC"))
    .map((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint < 32 || codePoint === 127 ? "_" : character;
    })
    .join("");
  if (
    !value ||
    value === "." ||
    value === ".." ||
    Array.from(value).length > 260
  ) {
    throw new AppError("ATTACHMENT_UPLOAD_INVALID");
  }
  return value;
}

function assertDescendant(root: string, candidate: string): void {
  const rel = relative(root, candidate);
  if (
    !rel ||
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    resolve(candidate) === resolve(root)
  ) {
    throw new AppError("FORBIDDEN");
  }
}

function workspaceRoot(
  configuredRoot: string,
  ownerId: string,
  workspaceRootRelPath: string,
): string {
  try {
    return resolveConversationWorkspaceRoot(
      configuredRoot,
      ownerId,
      workspaceRootRelPath,
    );
  } catch {
    throw new AppError("FORBIDDEN");
  }
}

function workspaceEntry(
  configuredRoot: string,
  ownerId: string,
  workspaceRootRelPath: string,
  workspaceRelativePath: string,
): string {
  try {
    return resolveConversationWorkspaceEntry(
      configuredRoot,
      ownerId,
      workspaceRootRelPath,
      workspaceRelativePath,
    );
  } catch {
    throw new AppError("FORBIDDEN");
  }
}

const CANONICAL_MIME_TYPES = new Map<string, string>([
  ["application/x-lzip", "application/lzip"],
  ["application/x.ms.shortcut", "application/x-ms-shortcut"],
  ["application/x.apple.alias", "application/x-ft-apple.alias"],
  ["application/x.autodesk.fbx", "application/x-ft-fbx"],
  ["application/vnd.google.draco", "application/x-ft-draco"],
  ["application/x-zip-compressed", "application/zip"],
  ["application/zip-compressed", "application/zip"],
  ["application/x-compressed", "application/zip"],
  ["application/rar", "application/vnd.rar"],
  ["application/x-rar-compressed", "application/vnd.rar"],
  ["application/x-gzip", "application/gzip"],
  ["audio/x-m4a", "audio/mp4"],
  ["audio/x-wav", "audio/wav"],
  ["audio/vnd.wave", "audio/wav"],
  ["audio/x-aac", "audio/aac"],
  ["audio/x-flac", "audio/flac"],
  ["video/x-m4v", "video/mp4"],
]);

const DEFAULT_ARTIFACT_MIME_TYPE = "application/octet-stream";

function normalizeMime(input?: string): string | undefined {
  const value = input?.split(";", 1)[0]?.trim().toLowerCase();
  return value ? (CANONICAL_MIME_TYPES.get(value) ?? value) : undefined;
}

function resolveVerifiedMimeType(
  detectedMimeType: string | undefined,
  inferredMimeType: string | undefined,
  reportedMimeType: string | undefined,
): string | undefined {
  const genericReportedMimeType =
    reportedMimeType === "application/octet-stream";
  const specificReportedMimeType = genericReportedMimeType
    ? undefined
    : reportedMimeType;

  if (
    (detectedMimeType &&
      specificReportedMimeType &&
      detectedMimeType !== specificReportedMimeType) ||
    (detectedMimeType &&
      inferredMimeType &&
      detectedMimeType !== inferredMimeType) ||
    (!detectedMimeType &&
      specificReportedMimeType &&
      inferredMimeType &&
      specificReportedMimeType !== inferredMimeType) ||
    (!detectedMimeType && genericReportedMimeType && inferredMimeType)
  ) {
    return undefined;
  }

  return detectedMimeType ?? inferredMimeType ?? specificReportedMimeType;
}

function resolveAttachmentUploadMimeType(
  detectedMimeType: string | undefined,
  inferredMimeType: string | undefined,
  reportedMimeType: string | undefined,
): string {
  if (detectedMimeType) return detectedMimeType;
  if (inferredMimeType) return inferredMimeType;
  if (isStructuredMimeType(reportedMimeType)) return reportedMimeType;
  return DEFAULT_ARTIFACT_MIME_TYPE;
}

function resolveArtifactMimeType(
  detectedMimeType: string | undefined,
  inferredMimeType: string | undefined,
  reportedMimeType: string | undefined,
): string {
  const genericReportedMimeType =
    reportedMimeType === DEFAULT_ARTIFACT_MIME_TYPE;
  const specificReportedMimeType =
    genericReportedMimeType || !isStructuredMimeType(reportedMimeType)
      ? undefined
      : reportedMimeType;

  if (
    (detectedMimeType &&
      specificReportedMimeType &&
      detectedMimeType !== specificReportedMimeType) ||
    (detectedMimeType &&
      inferredMimeType &&
      detectedMimeType !== inferredMimeType) ||
    (!detectedMimeType &&
      specificReportedMimeType &&
      inferredMimeType &&
      specificReportedMimeType !== inferredMimeType)
  ) {
    throw new AppError("ARTIFACT_REGISTRATION_INVALID");
  }

  return (
    detectedMimeType ??
    inferredMimeType ??
    specificReportedMimeType ??
    DEFAULT_ARTIFACT_MIME_TYPE
  );
}

/**
 * Resolves the verified metadata for artifact bytes whose size and checksum the
 * caller already checked. Artifact registration and the API upload-confirmation
 * controller share this policy so neither can persist a name/type combination
 * the other would reject: the same content parser, MIME normalization, safe
 * filename rules, and extension reconciliation apply before any object write.
 *
 * The declared filename is treated as a display name; only its basename is kept.
 */
export async function resolveVerifiedArtifactMetadata(input: {
  filename: string;
  displayName?: string;
  reportedMimeType?: string;
  signal?: AbortSignal;
} & ({ data: Buffer; verifiedPath?: never } | { data?: never; verifiedPath: string })): Promise<{ filename: string; mimeType: string }> {
  const detectedMimeType = normalizeMime(
    (await (input.data ? detectFileType(input.data) : detectVerifiedArtifactFile(input.verifiedPath, input.signal)))?.mime,
  );
  const inferredMimeType = mimeTypeFromFilename(input.filename);
  const reportedMimeType = normalizeMime(input.reportedMimeType);
  const mimeType = resolveArtifactMimeType(
    detectedMimeType,
    inferredMimeType,
    reportedMimeType,
  );
  return { filename: artifactDisplayName(input.displayName ?? input.filename, mimeType), mimeType };
}

async function detectVerifiedArtifactFile(filename: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const prefix = Buffer.alloc(MAXIMUM_CFBF_CLSID_PROBE_BYTES);
  await using handle = await open(filename, "r");
  const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
  if (bytesRead < 2) return undefined;
  const useCfbf = shouldUseCfbfDetector(prefix.subarray(0, bytesRead));
  return new FileTypeParser({
    ...(useCfbf && { customDetectors: [detectCfbf] }),
    maxBufferSize: 16 * 1024 * 1024,
    ...(signal && { signal }),
  }).fromFile(filename);
}

function isStructuredMimeType(value: string | undefined): value is string {
  return value
    ? /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/iu.test(value)
    : false;
}

function detectFileType(data: Buffer) {
  if (shouldUseCfbfDetector(data)) {
    return new FileTypeParser({
      customDetectors: [detectCfbf],
    }).fromBuffer(data);
  }
  return new FileTypeParser().fromBuffer(data);
}

const CFBF_SIGNATURE = Buffer.from("d0cf11e0a1b11ae1", "hex");
const MAXIMUM_CFBF_CLSID_PROBE_BYTES = 64 * 1024;

function hasCfbfSignature(data: Buffer): boolean {
  return data.subarray(0, CFBF_SIGNATURE.byteLength).equals(CFBF_SIGNATURE);
}

function shouldUseCfbfDetector(data: Buffer): boolean {
  if (
    data.byteLength < 52 ||
    !hasCfbfSignature(data)
  ) {
    return false;
  }

  const sectorShift = data.readUInt16LE(30);
  if (sectorShift !== 9 && sectorShift !== 12) return false;

  const firstDirectorySector = data.readUInt32LE(48);
  if (firstDirectorySector >= 0xfffffffe) return false;

  const requiredLength =
    512 + firstDirectorySector * 2 ** sectorShift + 16 + 80;
  return (
    requiredLength <= data.byteLength &&
    requiredLength <= MAXIMUM_CFBF_CLSID_PROBE_BYTES
  );
}

function mimeTypeFromFilename(filename: string): string | undefined {
  const artifactFilename = normalizedArtifactFilename(filename);
  if (!artifactFilename) return undefined;
  if (isEnvironmentFilename(artifactFilename)) return "text/plain";
  const exactMimeType = ARTIFACT_MIME_BY_FILENAME.get(artifactFilename);
  if (exactMimeType) return exactMimeType;
  const separator = artifactFilename.lastIndexOf(".");
  const extension =
    separator > -1 ? artifactFilename.slice(separator + 1) : artifactFilename;
  return extension ? ARTIFACT_MIME_BY_EXTENSION.get(extension) : undefined;
}

function normalizedArtifactFilename(filename: string): string {
  return basename(filename).trim().toLocaleLowerCase("en-US");
}

function isEnvironmentFilename(filename: string): boolean {
  return (
    filename === ".env" ||
    filename.startsWith(".env.") ||
    filename.endsWith(".env") ||
    filename.includes(".env.")
  );
}

function artifactDisplayName(input: string, mimeType: string): string {
  const filename = safeFilename(input);
  const inferredMimeType = mimeTypeFromFilename(filename);
  if (inferredMimeType) {
    if (inferredMimeType !== mimeType) {
      throw new AppError("ARTIFACT_REGISTRATION_INVALID");
    }
    return filename;
  }
  if (filename.includes(".")) return filename;
  const extension = ARTIFACT_EXTENSION_BY_MIME.get(mimeType);
  return extension ? `${filename}.${extension}` : filename;
}

/**
 * A committed desktop receipt may be replayed only while every observable
 * field still matches the verified upload. Anything else is a conflicting
 * receipt for the same server-issued artifact id.
 */
function assertCommittedDesktopArtifact(
  file: {
    conversationId: string;
    turnId: string | null;
    kind: string;
    source: string;
    status: string;
    filename: string;
    mimeType: string | null;
    sizeBytes: bigint;
    checksumSha256: string | null;
    storageBackend: string;
    minioObjectKey: string | null;
    downloadable: boolean;
  },
  expected: {
    conversationId: string;
    turnId: string;
    displayName: string;
    mimeType: string;
    sizeBytes: bigint;
    checksumSha256: string;
    objectKey: string;
  },
): void {
  if (
    file.conversationId !== expected.conversationId ||
    file.turnId !== expected.turnId ||
    file.kind !== "artifact" ||
    file.source !== "agent_generated" ||
    file.status !== "registered" ||
    !file.downloadable ||
    file.storageBackend !== "minio" ||
    file.minioObjectKey !== expected.objectKey ||
    file.filename !== expected.displayName ||
    file.mimeType !== expected.mimeType ||
    file.sizeBytes !== expected.sizeBytes ||
    file.checksumSha256?.toLowerCase() !== expected.checksumSha256
  ) {
    throw new AppError("CONFLICT");
  }
}

const ARTIFACT_MIME_BY_EXTENSION = new Map([
  ["pdf", "application/pdf"],
  ["txt", "text/plain"],
  ["log", "text/plain"],
  ["conf", "text/plain"],
  ["cfg", "text/plain"],
  ["ini", "text/plain"],
  ["env", "text/plain"],
  ["c", "text/plain"],
  ["cc", "text/plain"],
  ["cpp", "text/plain"],
  ["cxx", "text/plain"],
  ["h", "text/plain"],
  ["hpp", "text/plain"],
  ["cs", "text/plain"],
  ["go", "text/plain"],
  ["java", "text/plain"],
  ["js", "text/javascript"],
  ["jsx", "text/plain"],
  ["ts", "text/plain"],
  ["tsx", "text/plain"],
  ["php", "text/plain"],
  ["py", "text/plain"],
  ["rb", "text/plain"],
  ["rs", "text/plain"],
  ["scala", "text/plain"],
  ["sh", "text/plain"],
  ["bash", "text/plain"],
  ["zsh", "text/plain"],
  ["sql", "text/plain"],
  ["toml", "text/plain"],
  ["vue", "text/plain"],
  ["svelte", "text/plain"],
  ["cnf", "text/plain"],
  ["config", "text/plain"],
  ["diff", "text/plain"],
  ["example", "text/plain"],
  ["json5", "application/json"],
  ["jsonl", "application/json"],
  ["less", "text/css"],
  ["list", "text/plain"],
  ["lock", "text/plain"],
  ["patch", "text/plain"],
  ["pem", "text/plain"],
  ["plist", "application/xml"],
  ["prisma", "text/plain"],
  ["properties", "text/plain"],
  ["proto", "text/plain"],
  ["scss", "text/css"],
  ["service", "text/plain"],
  ["text", "text/plain"],
  ["timer", "text/plain"],
  ["csv", "text/csv"],
  ["md", "text/markdown"],
  ["json", "application/json"],
  ["yaml", "application/yaml"],
  ["yml", "application/yaml"],
  ["xml", "application/xml"],
  ["css", "text/css"],
  ["mjs", "text/javascript"],
  ["cjs", "text/javascript"],
  ["zip", "application/zip"],
  ["7z", "application/x-7z-compressed"],
  ["rar", "application/vnd.rar"],
  ["gz", "application/gzip"],
  ["tgz", "application/gzip"],
  ["tar", "application/x-tar"],
  ["bz2", "application/x-bzip2"],
  ["xz", "application/x-xz"],
  ["zst", "application/zstd"],
  ["png", "image/png"],
  ["svg", "image/svg+xml"],
  ["svgz", "image/svg+xml"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["webp", "image/webp"],
  ["gif", "image/gif"],
  ["avif", "image/avif"],
  ["mp3", "audio/mpeg"],
  ["m4a", "audio/mp4"],
  ["wav", "audio/wav"],
  ["ogg", "audio/ogg"],
  ["oga", "audio/ogg"],
  ["opus", "audio/opus"],
  ["aac", "audio/aac"],
  ["flac", "audio/flac"],
  ["weba", "audio/webm"],
  ["aif", "audio/aiff"],
  ["aiff", "audio/aiff"],
  ["3ga", "audio/3gpp"],
  ["mp4", "video/mp4"],
  ["m4v", "video/mp4"],
  ["webm", "video/webm"],
  ["ogv", "video/ogg"],
  ["mov", "video/quicktime"],
  ["mkv", "video/x-matroska"],
  ["avi", "video/x-msvideo"],
  ["mpeg", "video/mpeg"],
  ["mpg", "video/mpeg"],
  ["3gp", "video/3gpp"],
  ["3g2", "video/3gpp2"],
  ["htm", "text/html"],
  ["html", "text/html"],
  [
    "docx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
  ["xls", "application/vnd.ms-excel"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [
    "pptx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ],
]);

const ARTIFACT_MIME_BY_FILENAME = new Map([
  ["authors", "text/plain"],
  ["changelog", "text/markdown"],
  ["codeowners", "text/plain"],
  ["contributing", "text/markdown"],
  ["copying", "text/plain"],
  ["credits", "text/plain"],
  ["dockerfile", "text/plain"],
  ["gemfile", "text/plain"],
  ["justfile", "text/plain"],
  ["license", "text/plain"],
  ["makefile", "text/plain"],
  ["notice", "text/plain"],
  ["procfile", "text/plain"],
  ["rakefile", "text/plain"],
  ["readme", "text/markdown"],
  ["security", "text/markdown"],
  ["vagrantfile", "text/plain"],
]);

const TEXT_PREVIEW_FALLBACK_EXTENSIONS = new Set([
  "cfg",
  "cnf",
  "conf",
  "config",
  "diff",
  "env",
  "example",
  "ini",
  "list",
  "log",
  "patch",
  "pem",
  "properties",
  "service",
  "text",
  "timer",
  "txt",
]);

const ARTIFACT_EXTENSION_BY_MIME = new Map([
  ["application/pdf", "pdf"],
  ["text/plain", "txt"],
  ["text/csv", "csv"],
  ["text/markdown", "md"],
  ["application/json", "json"],
  ["application/yaml", "yaml"],
  ["application/xml", "xml"],
  ["text/css", "css"],
  ["text/javascript", "js"],
  ["application/zip", "zip"],
  ["application/x-7z-compressed", "7z"],
  ["application/vnd.rar", "rar"],
  ["application/gzip", "gz"],
  ["application/x-tar", "tar"],
  ["application/x-bzip2", "bz2"],
  ["application/x-xz", "xz"],
  ["application/zstd", "zst"],
  ["image/png", "png"],
  ["image/svg+xml", "svg"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
  ["image/avif", "avif"],
  ["audio/mpeg", "mp3"],
  ["audio/mp4", "m4a"],
  ["audio/wav", "wav"],
  ["audio/ogg", "ogg"],
  ["audio/opus", "opus"],
  ["audio/aac", "aac"],
  ["audio/flac", "flac"],
  ["audio/webm", "weba"],
  ["audio/aiff", "aiff"],
  ["audio/3gpp", "3ga"],
  ["audio/3gpp2", "3ga"],
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
  ["video/ogg", "ogv"],
  ["video/quicktime", "mov"],
  ["video/x-matroska", "mkv"],
  ["video/x-msvideo", "avi"],
  ["video/mpeg", "mpeg"],
  ["video/3gpp", "3gp"],
  ["video/3gpp2", "3g2"],
  ["text/html", "html"],
  [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "docx",
  ],
  ["application/vnd.ms-excel", "xls"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
  [
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "pptx",
  ],
]);

const PREVIEW_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/svg+xml",
] as const;

const PREVIEW_ARTIFACT_IMAGE_MIME_TYPES = PREVIEW_IMAGE_MIME_TYPES;

const PREVIEW_MEDIA_MIME_TYPES = [
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
  "audio/ogg",
  "audio/opus",
  "audio/aac",
  "audio/flac",
  "audio/webm",
  "audio/aiff",
  "audio/3gpp",
  "audio/3gpp2",
  "video/mp4",
  "video/webm",
  "video/ogg",
  "video/quicktime",
  "video/x-matroska",
  "video/x-msvideo",
  "video/mpeg",
  "video/3gpp",
  "video/3gpp2",
] as const;

const PREVIEW_TEXT_MIME_TYPES = [
  "text/plain",
  "text/csv",
  "text/markdown",
  "application/json",
  "application/yaml",
  "application/xml",
  "text/css",
  "text/javascript",
] as const;

const PREVIEW_DOCUMENT_MIME_TYPES = [
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/html",
  "application/zip",
] as const;

const PREVIEW_CONTENT_MIME_TYPES = [
  ...PREVIEW_DOCUMENT_MIME_TYPES,
  "application/pdf",
  ...PREVIEW_TEXT_MIME_TYPES,
] as const;

const PREVIEW_LINK_MIME_TYPES = [
  ...PREVIEW_ARTIFACT_IMAGE_MIME_TYPES,
  ...PREVIEW_MEDIA_MIME_TYPES,
] as const;

const MAXIMUM_HTML_PREVIEW_SIZE_BYTES = 10 * 1024 * 1024;
const MAXIMUM_ZIP_PREVIEW_SIZE_BYTES = 50 * 1024 * 1024;
const MAXIMUM_PDF_PREVIEW_SIZE_BYTES = 50 * 1024 * 1024;
const MAXIMUM_TEXT_PREVIEW_SIZE_BYTES = 5 * 1024 * 1024;
const MAXIMUM_IMAGE_PREVIEW_SIZE_BYTES = 50 * 1024 * 1024;
const MAXIMUM_MEDIA_PREVIEW_SIZE_BYTES = 500 * 1024 * 1024;

type PreviewContentMimeType = (typeof PREVIEW_CONTENT_MIME_TYPES)[number];

type PreviewImageMimeType = (typeof PREVIEW_IMAGE_MIME_TYPES)[number];

type PreviewArtifactImageMimeType =
  (typeof PREVIEW_ARTIFACT_IMAGE_MIME_TYPES)[number];

type PreviewMediaMimeType = (typeof PREVIEW_MEDIA_MIME_TYPES)[number];

type PreviewLinkMimeType = (typeof PREVIEW_LINK_MIME_TYPES)[number];

type AttachmentPreviewMimeType =
  PreviewContentMimeType | PreviewImageMimeType | PreviewMediaMimeType;

function isPreviewImageMimeType(
  value: string | null,
): value is PreviewImageMimeType {
  return PREVIEW_IMAGE_MIME_TYPES.some((mimeType) => mimeType === value);
}

function isPreviewArtifactImageMimeType(
  value: string | null,
): value is PreviewArtifactImageMimeType {
  return PREVIEW_ARTIFACT_IMAGE_MIME_TYPES.some(
    (mimeType) => mimeType === value,
  );
}

function isPreviewMediaMimeType(
  value: string | null,
): value is PreviewMediaMimeType {
  return PREVIEW_MEDIA_MIME_TYPES.some((mimeType) => mimeType === value);
}

function isPreviewContentMimeType(
  value: string | null,
): value is PreviewContentMimeType {
  return PREVIEW_CONTENT_MIME_TYPES.some((mimeType) => mimeType === value);
}

function isPreviewTextMimeType(value: string | null): boolean {
  return value
    ? value.startsWith("text/") ||
        PREVIEW_TEXT_MIME_TYPES.some((mimeType) => mimeType === value)
    : false;
}

function isGenericTextCompatibleMimeType(value: string | null): boolean {
  return (
    value === null ||
    value === DEFAULT_ARTIFACT_MIME_TYPE ||
    isPreviewTextMimeType(value)
  );
}

function resolvePreviewContentMimeType(
  filename: string,
  storedMimeType: string | null,
): PreviewContentMimeType | undefined {
  const mimeType =
    storedMimeType?.split(";", 1)[0]?.trim().toLowerCase() ?? null;
  const inferredMimeType = mimeTypeFromFilename(filename);
  if (
    mimeType &&
    isPreviewContentMimeType(mimeType) &&
    inferredMimeType === mimeType
  ) {
    return mimeType;
  }
  if (
    isKnownPreviewTextFilename(filename) &&
    isGenericTextCompatibleMimeType(mimeType)
  ) {
    return isPreviewContentMimeType(mimeType) && isPreviewTextMimeType(mimeType)
      ? mimeType
      : "text/plain";
  }
  if (
    mimeType &&
    isPreviewTextMimeType(mimeType) &&
    isPreviewTextFilenameCandidate(filename)
  ) {
    return isPreviewContentMimeType(mimeType) ? mimeType : "text/plain";
  }
  return undefined;
}

function resolveAttachmentPreviewMimeType(
  filename: string,
  storedMimeType: string | null,
): AttachmentPreviewMimeType | undefined {
  const mimeType = normalizeMime(storedMimeType ?? undefined);
  if (
    mimeType &&
    (isPreviewImageMimeType(mimeType) || isPreviewMediaMimeType(mimeType)) &&
    matchesPreviewFilename(filename, mimeType)
  ) {
    return mimeType;
  }
  return resolvePreviewContentMimeType(filename, storedMimeType);
}

function isPreviewLinkMimeType(
  value: string | null,
): value is PreviewLinkMimeType {
  return PREVIEW_LINK_MIME_TYPES.some((mimeType) => mimeType === value);
}

function matchesPreviewFilename(
  filename: string,
  mimeType: PreviewContentMimeType | PreviewLinkMimeType,
): boolean {
  if (mimeType === "image/svg+xml") {
    return normalizedArtifactFilename(filename).endsWith(".svg");
  }
  return mimeTypeFromFilename(filename) === mimeType;
}

function isKnownPreviewTextFilename(filename: string): boolean {
  const inferredMimeType = mimeTypeFromFilename(filename);
  if (inferredMimeType && !isPreviewTextMimeType(inferredMimeType)) {
    return false;
  }
  if (inferredMimeType && isPreviewTextMimeType(inferredMimeType)) {
    return true;
  }
  const artifactFilename = normalizedArtifactFilename(filename);
  if (!artifactFilename) return false;
  const separator = artifactFilename.lastIndexOf(".");
  if (separator < 0) {
    return ARTIFACT_MIME_BY_FILENAME.has(artifactFilename);
  }
  const extension = artifactFilename.slice(separator + 1);
  return TEXT_PREVIEW_FALLBACK_EXTENSIONS.has(extension);
}

function isPreviewTextFilenameCandidate(filename: string): boolean {
  const inferredMimeType = mimeTypeFromFilename(filename);
  if (inferredMimeType && !isPreviewTextMimeType(inferredMimeType)) {
    return false;
  }
  return Boolean(normalizedArtifactFilename(filename));
}

function maximumPreviewContentSize(
  mimeType: PreviewContentMimeType,
  config: AppConfig,
): number {
  if (mimeType === "text/html") {
    return Math.min(
      config.upload.maxFileSizeBytes,
      MAXIMUM_HTML_PREVIEW_SIZE_BYTES,
    );
  }
  if (mimeType === "application/zip" || mimeType === "application/pdf") {
    return Math.min(
      config.upload.maxFileSizeBytes,
      mimeType === "application/zip"
        ? MAXIMUM_ZIP_PREVIEW_SIZE_BYTES
        : MAXIMUM_PDF_PREVIEW_SIZE_BYTES,
    );
  }
  if (PREVIEW_TEXT_MIME_TYPES.some((value) => value === mimeType)) {
    return Math.min(
      config.upload.maxFileSizeBytes,
      MAXIMUM_TEXT_PREVIEW_SIZE_BYTES,
    );
  }
  return config.upload.maxFileSizeBytes;
}

function maximumPreviewMediaSize(config: AppConfig): number {
  return Math.min(
    config.upload.maxFileSizeBytes,
    MAXIMUM_MEDIA_PREVIEW_SIZE_BYTES,
  );
}

function maximumAttachmentPreviewSize(
  mimeType: AttachmentPreviewMimeType,
  config: AppConfig,
): number {
  if (isPreviewImageMimeType(mimeType)) {
    return Math.min(
      config.upload.maxFileSizeBytes,
      MAXIMUM_IMAGE_PREVIEW_SIZE_BYTES,
    );
  }
  if (isPreviewMediaMimeType(mimeType)) {
    return maximumPreviewMediaSize(config);
  }
  return maximumPreviewContentSize(mimeType, config);
}

function maximumPreviewLinkSize(
  mimeType: PreviewLinkMimeType,
  config: AppConfig,
): number {
  return isPreviewArtifactImageMimeType(mimeType)
    ? Math.min(config.upload.maxFileSizeBytes, MAXIMUM_IMAGE_PREVIEW_SIZE_BYTES)
    : maximumPreviewMediaSize(config);
}

export function parseArtifactPreviewMediaRange(
  value: unknown,
): ArtifactPreviewMediaRangeRequest {
  if (value === undefined) return { type: "full" };
  if (typeof value !== "string") throwRangeNotSatisfiable();

  const match = /^bytes=(\d*)-(\d*)$/u.exec(value.trim());
  if (!match) throwRangeNotSatisfiable();
  const [, startValue, endValue] = match;
  if (!startValue && !endValue) throwRangeNotSatisfiable();

  if (!startValue) {
    const length = parseRangeInteger(endValue);
    if (length <= 0) throwRangeNotSatisfiable();
    return { type: "suffix", length };
  }

  const start = parseRangeInteger(startValue);
  if (!endValue) return { type: "from", start };
  const end = parseRangeInteger(endValue);
  if (end < start) throwRangeNotSatisfiable();
  return { type: "from", start, end };
}

function resolveArtifactPreviewMediaRange(
  requestedRange: ArtifactPreviewMediaRangeRequest,
  sizeBytes: number,
): { start: number; end: number } | null {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
    throwRangeNotSatisfiable();
  }
  if (requestedRange.type === "full") return null;

  if (requestedRange.type === "suffix") {
    const length = Math.min(requestedRange.length, sizeBytes);
    return { start: sizeBytes - length, end: sizeBytes - 1 };
  }

  if (requestedRange.start >= sizeBytes) throwRangeNotSatisfiable();
  const end = Math.min(requestedRange.end ?? sizeBytes - 1, sizeBytes - 1);
  if (end < requestedRange.start) throwRangeNotSatisfiable();
  return { start: requestedRange.start, end };
}

function parseRangeInteger(value: string | undefined): number {
  if (!value || !/^\d+$/u.test(value)) throwRangeNotSatisfiable();
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throwRangeNotSatisfiable();
  return parsed;
}

function throwRangeNotSatisfiable(): never {
  throw new AppError("VALIDATION_ERROR", undefined, 416);
}

function throwAttachmentPreviewUnavailable(): never {
  throw new AppError("NOT_FOUND");
}

function assertAttachmentPreviewDescendant(
  root: string,
  candidate: string,
): void {
  try {
    assertDescendant(root, candidate);
  } catch {
    throwAttachmentPreviewUnavailable();
  }
}

function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function projectFileEvent(row: {
  id: string;
  conversationId: string;
  turnId: string | null;
  sequenceNo: bigint;
  eventType: string;
  visibility: string;
  payloadJson: unknown;
  sseEventId: string;
  createdAt: Date;
}) {
  return conversationEventSchema.parse({
    id: row.id,
    conversation_id: row.conversationId,
    turn_id: row.turnId,
    sequence_no: Number(row.sequenceNo),
    event_type: row.eventType,
    visibility: row.visibility,
    payload:
      row.payloadJson &&
      typeof row.payloadJson === "object" &&
      !Array.isArray(row.payloadJson)
        ? row.payloadJson
        : {},
    sse_event_id: row.sseEventId,
    created_at: row.createdAt.toISOString(),
  });
}

function projectTaskArtifact(row: TaskArtifactRow) {
  return {
    id: row.id,
    conversation_id: row.conversationId,
    turn_id: row.turnId,
    kind: "artifact" as const,
    source: row.source,
    status: "registered" as const,
    filename: row.filename,
    mime_type: row.mimeType,
    size_bytes: Number(row.sizeBytes),
    storage_backend: "minio" as const,
    downloadable: true,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    task: {
      id: row.conversationId,
      title: projectTaskTitle(
        row.conversationTitle,
        row.conversationTitleSource,
      ),
      archive_status: row.conversationArchiveStatus,
    },
  };
}

function projectReferenceableFile(row: ReferenceableFileRow): ReferenceableFileSummary {
  return {
    id: row.id,
    conversation_id: row.conversationId,
    kind: row.kind,
    filename: row.filename,
    mime_type: row.mimeType,
    size_bytes: Number(row.sizeBytes),
    created_at: row.createdAt.toISOString(),
    task: {
      id: row.conversationId,
      title: projectTaskTitle(row.conversationTitle, row.conversationTitleSource),
      archive_status: row.conversationArchiveStatus,
    },
  };
}

function encodeTaskArtifactCursor(row: TaskArtifactRow): string {
  return `${row.createdAt.toISOString()}|${row.id}`;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
    value,
  );
}

export const fileServiceTesting = {
  safeFilename,
  assertDescendant,
  normalizeMime,
  readStableRegularFile,
  parseArtifactPreviewMediaRange,
};

function projectFile(row: {
  id: string;
  conversationId: string;
  pendingRequestId: string | null;
  turnId: string | null;
  kind: string;
  source: string;
  status: string;
  filename: string;
  mimeType: string | null;
  sizeBytes: bigint;
  checksumSha256: string | null;
  storageBackend: string;
  workspaceRelativePath: string | null;
  downloadable: boolean;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    conversation_id: row.conversationId,
    pending_request_id: row.pendingRequestId,
    turn_id: row.turnId,
    kind: row.kind,
    source: row.source,
    status: row.status,
    filename: row.filename,
    mime_type: row.mimeType,
    size_bytes: Number(row.sizeBytes),
    checksum_sha256: row.checksumSha256,
    storage_backend: row.storageBackend,
    workspace_relative_path: row.workspaceRelativePath,
    downloadable: row.downloadable,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
