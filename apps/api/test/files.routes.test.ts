import Fastify, { type FastifyRequest } from "fastify";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { taskArtifactFileTypeSchema } from "@linksense/shared";

import { AppError } from "../src/lib/errors.js";
import { sendAppError } from "../src/lib/http.js";
import { fileRoutes } from "../src/modules/files/routes.js";
import type { AppServices } from "../src/services.js";

const OWNER_ID = "10000000-0000-4000-8000-000000000001";
const CONVERSATION_ID = "20000000-0000-4000-8000-000000000001";
const FILE_ID = "30000000-0000-4000-8000-000000000001";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const apps: Array<ReturnType<typeof Fastify>> = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe("task artifact list route", () => {
  it("lists the authenticated owner's artifacts with validated search and pagination", async () => {
    const listTaskArtifacts = vi.fn(async () => ({
      items: [],
      next_cursor: null,
    }));
    const app = Fastify();
    apps.push(app);
    app.decorate("authenticate", async (request: FastifyRequest) => {
      request.authUser = {
        id: OWNER_ID,
        email: "owner@example.test",
        name: "Owner",
        role: "user",
        status: "active",
        preferredLocale: "zh-CN",
        avatarObjectKey: null,
        authValidAfter: new Date(0),
      };
    });
    await app.register(fileRoutes, {
      prefix: "/conversations",
      services: {
        files: { listTaskArtifacts },
      } as unknown as AppServices,
    });

    const response = await app.inject({
      method: "GET",
      url: "/conversations/artifacts?search=%E6%80%BB%E7%BB%93&limit=25",
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(listTaskArtifacts).toHaveBeenCalledWith(OWNER_ID, {
      search: "总结",
      limit: 25,
    });
    expect(response.json()).toMatchObject({
      success: true,
      data: { items: [], next_cursor: null },
    });
  });

  it.each(taskArtifactFileTypeSchema.options)(
    "combines the %s filter with search and pagination for the authenticated owner",
    async (fileType) => {
      const listTaskArtifacts = vi.fn(async () => ({
        items: [], next_cursor: null,
      }));
      const app = await artifactListApp(listTaskArtifacts);
      const cursor = `2026-08-10T08:30:00.000Z|${FILE_ID}`;
      const query = new URLSearchParams({
        file_type: fileType,
        search: " 总结 ",
        limit: "2",
        cursor,
      });

      const response = await app.inject(`/conversations/artifacts?${query}`);

      expect(response.statusCode, response.body).toBe(200);
      expect(listTaskArtifacts).toHaveBeenCalledWith(OWNER_ID, {
        fileType,
        search: "总结",
        limit: 2,
        cursor,
      });
    },
  );

  it("requires authentication before listing filtered artifacts", async () => {
    const listTaskArtifacts = vi.fn();
    const app = await artifactListApp(listTaskArtifacts, false);

    const response = await app.inject("/conversations/artifacts?file_type=image");

    expect(response.statusCode).toBe(401);
    expect(listTaskArtifacts).not.toHaveBeenCalled();
  });

  it.each([
    "cursor=invalid",
    "file_type=unsupported",
    "file_type=IMAGE",
    "file_type=all",
    "file_type=",
    "file_type=image&file_type=word",
  ])("rejects invalid artifact query %s before calling the service", async (query) => {
    const listTaskArtifacts = vi.fn();
    const app = Fastify();
    apps.push(app);
    app.decorate("authenticate", async (request: FastifyRequest) => {
      request.authUser = {
        id: OWNER_ID,
        email: "owner@example.test",
        name: "Owner",
        role: "user",
        status: "active",
        preferredLocale: "zh-CN",
        avatarObjectKey: null,
        authValidAfter: new Date(0),
      };
    });
    app.setErrorHandler((error, request, reply) =>
      sendAppError(reply, request, error),
    );
    await app.register(fileRoutes, {
      prefix: "/conversations",
      services: {
        files: { listTaskArtifacts },
      } as unknown as AppServices,
    });

    const response = await app.inject({
      method: "GET",
      url: `/conversations/artifacts?${query}`,
    });

    expect(response.statusCode).toBe(400);
    expect(listTaskArtifacts).not.toHaveBeenCalled();
  });
});

async function artifactListApp(
  listTaskArtifacts: ReturnType<typeof vi.fn>,
  authenticated = true,
) {
  return fileRouteApp({ listTaskArtifacts }, authenticated);
}

async function fileRouteApp(
  files: Record<string, unknown>,
  authenticated = true,
) {
  const app = Fastify();
  apps.push(app);
  app.decorate("authenticate", async (request: FastifyRequest) => {
    if (!authenticated) throw new AppError("AUTH_REQUIRED");
    request.authUser = {
      id: OWNER_ID,
      email: "owner@example.test",
      name: "Owner",
      role: "user",
      status: "active",
      preferredLocale: "zh-CN",
      avatarObjectKey: null,
      authValidAfter: new Date(0),
    };
  });
  app.setErrorHandler((error, request, reply) =>
    sendAppError(reply, request, error),
  );
  await app.register(fileRoutes, {
    prefix: "/conversations",
    services: { files } as unknown as AppServices,
  });
  return app;
}

describe("desktop cloud artifact reads", () => {
  it.each([
    ["GET", "content", "readArtifactPreviewDocument"],
    ["POST", "preview", "createArtifactPreviewLink"],
    ["GET", "download", "readArtifactDownload"],
    ["POST", "download", "createDownloadLink"],
  ] as const)("validates and forwards the optional cloud scope for %s %s", async (method, route, handler) => {
    const read = vi.fn(async () => ({
      data: Readable.from([PNG]), filename: "artifact.png", mimeType: "image/png", sizeBytes: PNG.length,
      url: "https://objects.example.test/artifact", expires_at: "2026-12-01T00:00:00.000Z",
    }));
    const app = await fileRouteApp({ [handler]: read });
    const unauthenticated = await fileRouteApp({ [handler]: read }, false);
    const url = `/conversations/${CONVERSATION_ID}/files/${FILE_ID}/${route}`;
    const scopedUrl = `${url}?execution_target=cloud`;

    expect((await unauthenticated.inject({ method, url: scopedUrl })).statusCode).toBe(401);
    for (const value of ["local", "", "cloud&execution_target=cloud"]) {
      expect((await app.inject({ method, url: `${url}?execution_target=${value}` })).statusCode).toBe(400);
    }
    expect(read).not.toHaveBeenCalled();

    expect((await app.inject({ method, url: scopedUrl })).statusCode).toBe(200);
    const scopeArgs = route === "download" ? [expect.any(Object), "cloud"] : ["cloud"];
    expect(read).toHaveBeenCalledWith(OWNER_ID, CONVERSATION_ID, FILE_ID, ...scopeArgs);
  });
});

describe("private image preview route", () => {
  it("serves a preview snapshot with private caching and no download link", async () => {
    const readImagePreviewContent = vi.fn(async () => ({ data: PNG, filename: "preview.png", mimeType: "image/png", sizeBytes: PNG.length }));
    const app = await fileRouteApp({ readImagePreviewContent });
    const response = await app.inject({ method: "GET", url: `/conversations/${CONVERSATION_ID}/files/${FILE_ID}/image-preview` });
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(PNG);
    expect(response.headers).toMatchObject({
      "cache-control": "private, no-store", "x-content-type-options": "nosniff",
      "content-type": "image/png", "content-length": String(PNG.length),
    });
    expect(response.headers["content-disposition"]).toContain("inline;");
    expect(readImagePreviewContent).toHaveBeenCalledWith(OWNER_ID, CONVERSATION_ID, FILE_ID);
  });

  it("requires authentication before accessing preview bytes", async () => {
    const readImagePreviewContent = vi.fn();
    const app = await fileRouteApp({ readImagePreviewContent }, false);
    const response = await app.inject({ method: "GET", url: `/conversations/${CONVERSATION_ID}/files/${FILE_ID}/image-preview` });
    expect(response.statusCode).toBe(401);
    expect(readImagePreviewContent).not.toHaveBeenCalled();
  });

  it("does not expose snapshot details after an ownership rejection", async () => {
    const readImagePreviewContent = vi.fn().mockRejectedValue(new AppError("CONVERSATION_NOT_FOUND"));
    const app = await fileRouteApp({ readImagePreviewContent });
    const response = await app.inject({ method: "GET", url: `/conversations/${CONVERSATION_ID}/files/${FILE_ID}/image-preview` });
    expect(response.statusCode).toBe(404);
    expect(response.body).not.toContain("workspace");
    expect(response.body).not.toContain("preview.png");
  });
});

describe("historical file reference routes", () => {
  it("lists searchable historical files for the authenticated owner", async () => {
    const listReferenceableFiles = vi.fn(async () => ({ items: [], next_cursor: null }));
    const app = await fileRouteApp({ listReferenceableFiles });
    const response = await app.inject(`/conversations/referenceable-files?search=notes&exclude_conversation_id=${CONVERSATION_ID}&limit=20`);
    expect(response.statusCode).toBe(200);
    expect(listReferenceableFiles).toHaveBeenCalledWith(OWNER_ID, {
      search: "notes", excludeConversationId: CONVERSATION_ID, limit: 20,
    });
  });

  it("rejects unauthenticated and invalid searches before listing files", async () => {
    const listReferenceableFiles = vi.fn();
    const unauthenticated = await fileRouteApp({ listReferenceableFiles }, false);
    expect((await unauthenticated.inject("/conversations/referenceable-files")).statusCode).toBe(401);
    const authenticated = await fileRouteApp({ listReferenceableFiles });
    expect((await authenticated.inject("/conversations/referenceable-files?exclude_conversation_id=bad")).statusCode).toBe(400);
    expect(listReferenceableFiles).not.toHaveBeenCalled();
  });

  it("validates the selected file and stages it in the requested task", async () => {
    const referenceFile = vi.fn(async () => ({ id: FILE_ID, filename: "notes.txt", kind: "attachment", status: "staged" }));
    const app = await fileRouteApp({ referenceFile });
    const response = await app.inject({
      method: "POST", url: `/conversations/${CONVERSATION_ID}/attachments/references`,
      payload: { source_file_id: FILE_ID },
    });
    expect(response.statusCode).toBe(201);
    expect(referenceFile).toHaveBeenCalledWith(OWNER_ID, CONVERSATION_ID, FILE_ID, expect.any(Object));
    expect((await app.inject({ method: "POST", url: `/conversations/${CONVERSATION_ID}/attachments/references`, payload: { source_file_id: "bad" } })).statusCode).toBe(400);
    expect(referenceFile).toHaveBeenCalledTimes(1);
  });
});

describe("draft attachment mutation routes", () => {
  it("clears an exact attachment batch with one service operation", async () => {
    const deleteStagedAttachments = vi.fn(async () => undefined);
    const app = Fastify();
    apps.push(app);
    app.decorate("authenticate", async (request: FastifyRequest) => {
      request.authUser = {
        id: OWNER_ID,
        email: "owner@example.test",
        name: "Owner",
        role: "user",
        status: "active",
        preferredLocale: "zh-CN",
        avatarObjectKey: null,
        authValidAfter: new Date(0),
      };
    });
    await app.register(fileRoutes, {
      prefix: "/conversations",
      services: {
        files: { deleteStagedAttachments },
      } as unknown as AppServices,
    });

    const secondFileId = "30000000-0000-4000-8000-000000000002";
    const response = await app.inject({
      method: "DELETE",
      url: `/conversations/${CONVERSATION_ID}/attachments`,
      payload: { file_ids: [FILE_ID, secondFileId] },
    });

    expect(response.statusCode, response.body).toBe(204);
    expect(deleteStagedAttachments).toHaveBeenCalledWith(
      OWNER_ID,
      CONVERSATION_ID,
      [FILE_ID, secondFileId],
      expect.objectContaining({ ipAddress: expect.any(String) }),
    );
  });
});

describe("attachment preview content route", () => {
  it("returns authenticated raw image bytes with private inline headers", async () => {
    const readAttachmentPreviewContent = vi.fn(async () => ({
      data: PNG,
      filename: '报告"预览.png',
      mimeType: "image/png" as const,
      sizeBytes: PNG.byteLength,
    }));
    const app = Fastify();
    apps.push(app);
    app.decorate("authenticate", async (request: FastifyRequest) => {
      request.authUser = {
        id: OWNER_ID,
        email: "owner@example.test",
        name: "Owner",
        role: "user",
        status: "active",
        preferredLocale: "zh-CN",
        avatarObjectKey: null,
        authValidAfter: new Date(0),
      };
    });
    await app.register(fileRoutes, {
      prefix: "/conversations",
      services: {
        files: { readAttachmentPreviewContent },
      } as unknown as AppServices,
    });

    const response = await app.inject({
      method: "GET",
      url: `/conversations/${CONVERSATION_ID}/attachments/${FILE_ID}/content`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(PNG);
    expect(response.headers["content-type"]).toBe("image/png");
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["content-length"]).toBe(String(PNG.byteLength));
    expect(response.headers["content-security-policy"]).toContain(
      "sandbox; default-src 'none'",
    );
    const disposition = response.headers["content-disposition"];
    expect(disposition).toMatch(
      /^inline; filename="[^"\r\n]+"; filename\*=UTF-8''/u,
    );
    expect(disposition).toContain(
      "filename*=UTF-8''%E6%8A%A5%E5%91%8A%22%E9%A2%84%E8%A7%88.png",
    );
    expect(readAttachmentPreviewContent).toHaveBeenCalledWith(
      OWNER_ID,
      CONVERSATION_ID,
      FILE_ID,
    );
  });

  it("returns authenticated XLSX bytes for the shared document preview", async () => {
    const spreadsheet = Buffer.from("xlsx-content");
    const readAttachmentPreviewContent = vi.fn(async () => ({
      data: spreadsheet,
      filename: "出差费用明细.xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" as const,
      sizeBytes: spreadsheet.byteLength,
    }));
    const app = Fastify();
    apps.push(app);
    app.decorate("authenticate", async (request: FastifyRequest) => {
      request.authUser = {
        id: OWNER_ID,
        email: "owner@example.test",
        name: "Owner",
        role: "user",
        status: "active",
        preferredLocale: "zh-CN",
        avatarObjectKey: null,
        authValidAfter: new Date(0),
      };
    });
    await app.register(fileRoutes, {
      prefix: "/conversations",
      services: {
        files: { readAttachmentPreviewContent },
      } as unknown as AppServices,
    });

    const response = await app.inject({
      method: "GET",
      url: `/conversations/${CONVERSATION_ID}/attachments/${FILE_ID}/content`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(spreadsheet);
    expect(response.headers["content-type"]).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(response.headers["content-length"]).toBe(
      String(spreadsheet.byteLength),
    );
    expect(readAttachmentPreviewContent).toHaveBeenCalledWith(
      OWNER_ID,
      CONVERSATION_ID,
      FILE_ID,
    );
  });
});

describe("artifact preview document content route", () => {
  it("returns authenticated PPTX bytes with private inline headers", async () => {
    const presentation = Buffer.from("pptx-content");
    const readArtifactPreviewDocument = vi.fn(async () => ({
      data: Readable.from(presentation),
      filename: 'AI 介绍"终稿.pptx',
      mimeType:
        "application/vnd.openxmlformats-officedocument.presentationml.presentation" as const,
      sizeBytes: presentation.byteLength,
    }));
    const app = Fastify();
    apps.push(app);
    app.decorate("authenticate", async (request: FastifyRequest) => {
      request.authUser = {
        id: OWNER_ID,
        email: "owner@example.test",
        name: "Owner",
        role: "user",
        status: "active",
        preferredLocale: "zh-CN",
        avatarObjectKey: null,
        authValidAfter: new Date(0),
      };
    });
    await app.register(fileRoutes, {
      prefix: "/conversations",
      services: {
        files: { readArtifactPreviewDocument },
      } as unknown as AppServices,
    });

    const response = await app.inject({
      method: "GET",
      url: `/conversations/${CONVERSATION_ID}/files/${FILE_ID}/content`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(presentation);
    expect(response.headers["content-type"]).toBe(
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    );
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["content-length"]).toBe(
      String(presentation.byteLength),
    );
    expect(response.headers["content-disposition"]).toContain(
      "filename*=UTF-8''AI%20%E4%BB%8B%E7%BB%8D%22%E7%BB%88%E7%A8%BF.pptx",
    );
    expect(readArtifactPreviewDocument).toHaveBeenCalledWith(
      OWNER_ID,
      CONVERSATION_ID,
      FILE_ID,
      undefined,
    );
  });

  it.each([
    [
      "DOCX",
      "word-content",
      "方案.docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
    [
      "XLSX",
      "excel-content",
      "预算.xlsx",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ],
    ["HTML", "html-content", "页面.html", "text/html"],
    ["ZIP", "zip-content", "交付资料.zip", "application/zip"],
    ["PDF", "pdf-content", "报告.pdf", "application/pdf"],
    ["code", "code-content", "preview.ts", "text/plain"],
    ["CSV", "csv-content", "records.csv", "text/csv"],
  ] as const)(
    "returns authenticated %s bytes inline",
    async (_label, content, filename, mimeType) => {
      const data = Buffer.from(content);
      const readArtifactPreviewDocument = vi.fn(async () => ({
        data: Readable.from(data),
        filename,
        mimeType,
        sizeBytes: data.byteLength,
      }));
      const app = Fastify();
      apps.push(app);
      app.decorate("authenticate", async (request: FastifyRequest) => {
        request.authUser = {
          id: OWNER_ID,
          email: "owner@example.test",
          name: "Owner",
          role: "user",
          status: "active",
          preferredLocale: "zh-CN",
          avatarObjectKey: null,
          authValidAfter: new Date(0),
        };
      });
      await app.register(fileRoutes, {
        prefix: "/conversations",
        services: {
          files: { readArtifactPreviewDocument },
        } as unknown as AppServices,
      });

      const response = await app.inject({
        method: "GET",
        url: `/conversations/${CONVERSATION_ID}/files/${FILE_ID}/content`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.rawPayload).toEqual(data);
      expect(response.headers["content-type"]).toBe(mimeType);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["content-length"]).toBe(String(data.byteLength));
      expect(response.headers["content-security-policy"]).toContain(
        "sandbox; default-src 'none'",
      );
      expect(response.headers["content-disposition"]).toMatch(
        /^inline; filename="[^"\r\n]+"; filename\*=UTF-8''/u,
      );
      expect(readArtifactPreviewDocument).toHaveBeenCalledWith(
        OWNER_ID,
        CONVERSATION_ID,
        FILE_ID,
        undefined,
      );
    },
  );
});

describe("artifact download content route", () => {
  it.each([
    ["PDF", "报告.pdf", "application/pdf"],
    ["MP3", "旁白.mp3", "audio/mpeg"],
    ["binary", "模型.bin", "application/octet-stream"],
  ] as const)(
    "streams any downloadable %s artifact with attachment headers",
    async (_label, filename, mimeType) => {
      const data = Buffer.from(`download-${filename}`);
      const readArtifactDownload = vi.fn(async () => ({
        data: Readable.from(data),
        filename,
        mimeType,
        sizeBytes: data.byteLength,
      }));
      const app = Fastify();
      apps.push(app);
      app.decorate("authenticate", async (request: FastifyRequest) => {
        request.authUser = {
          id: OWNER_ID,
          email: "owner@example.test",
          name: "Owner",
          role: "user",
          status: "active",
          preferredLocale: "zh-CN",
          avatarObjectKey: null,
          authValidAfter: new Date(0),
        };
      });
      await app.register(fileRoutes, {
        prefix: "/conversations",
        services: {
          files: { readArtifactDownload },
        } as unknown as AppServices,
      });

      const response = await app.inject({
        method: "GET",
        url: `/conversations/${CONVERSATION_ID}/files/${FILE_ID}/download`,
        headers: { "user-agent": "LinkSense Test" },
      });

      expect(response.statusCode).toBe(200);
      expect(response.rawPayload).toEqual(data);
      expect(response.headers["content-type"]).toBe(mimeType);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["content-length"]).toBe(String(data.byteLength));
      expect(response.headers["content-disposition"]).toMatch(
        /^attachment; filename="[^"\r\n]+"; filename\*=UTF-8''/u,
      );
      expect(readArtifactDownload).toHaveBeenCalledWith(
        OWNER_ID,
        CONVERSATION_ID,
        FILE_ID,
        expect.objectContaining({ userAgent: "LinkSense Test" }),
        undefined,
      );
    },
  );
});

describe("artifact media range route", () => {
  it("returns a verified single range with 206 headers without buffering the object", async () => {
    const data = Buffer.from("streamed-media-range");
    const readArtifactPreviewMedia = vi.fn(async () => ({
      data: Readable.from(data),
      filename: "demo.mp4",
      mimeType: "video/mp4" as const,
      sizeBytes: 1_024,
      range: { start: 100, end: 299 },
    }));
    const app = Fastify();
    apps.push(app);
    app.decorate("authenticate", async (request: FastifyRequest) => {
      request.authUser = {
        id: OWNER_ID,
        email: "owner@example.test",
        name: "Owner",
        role: "user",
        status: "active",
        preferredLocale: "zh-CN",
        avatarObjectKey: null,
        authValidAfter: new Date(0),
      };
    });
    await app.register(fileRoutes, {
      prefix: "/conversations",
      services: {
        files: { readArtifactPreviewMedia },
      } as unknown as AppServices,
    });

    const response = await app.inject({
      method: "GET",
      url: `/conversations/${CONVERSATION_ID}/files/${FILE_ID}/media`,
      headers: { range: "bytes=100-299" },
    });

    expect(response.statusCode).toBe(206);
    expect(response.rawPayload).toEqual(data);
    expect(response.headers["content-type"]).toBe("video/mp4");
    expect(response.headers["accept-ranges"]).toBe("bytes");
    expect(response.headers["content-range"]).toBe("bytes 100-299/1024");
    expect(response.headers["content-length"]).toBe("200");
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["content-disposition"]).toContain(
      "filename*=UTF-8''demo.mp4",
    );
    expect(readArtifactPreviewMedia).toHaveBeenCalledWith(
      OWNER_ID,
      CONVERSATION_ID,
      FILE_ID,
      { type: "from", start: 100, end: 299 },
    );
  });

  it("returns the full verified media object with Range capability headers", async () => {
    const data = Buffer.from("full-media");
    const readArtifactPreviewMedia = vi.fn(async () => ({
      data: Readable.from(data),
      filename: "audio.mp3",
      mimeType: "audio/mpeg" as const,
      sizeBytes: data.byteLength,
      range: null,
    }));
    const app = Fastify();
    apps.push(app);
    app.decorate("authenticate", async (request: FastifyRequest) => {
      request.authUser = {
        id: OWNER_ID,
        email: "owner@example.test",
        name: "Owner",
        role: "user",
        status: "active",
        preferredLocale: "zh-CN",
        avatarObjectKey: null,
        authValidAfter: new Date(0),
      };
    });
    await app.register(fileRoutes, {
      prefix: "/conversations",
      services: {
        files: { readArtifactPreviewMedia },
      } as unknown as AppServices,
    });

    const response = await app.inject({
      method: "GET",
      url: `/conversations/${CONVERSATION_ID}/files/${FILE_ID}/media`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(data);
    expect(response.headers["accept-ranges"]).toBe("bytes");
    expect(response.headers["content-length"]).toBe(String(data.byteLength));
    expect(response.headers["content-range"]).toBeUndefined();
    expect(readArtifactPreviewMedia).toHaveBeenCalledWith(
      OWNER_ID,
      CONVERSATION_ID,
      FILE_ID,
      { type: "full" },
    );
  });

  it("rejects malformed or multi-range headers with 416 before reading an artifact", async () => {
    const readArtifactPreviewMedia = vi.fn();
    const app = Fastify();
    apps.push(app);
    app.decorate("authenticate", async (request: FastifyRequest) => {
      request.authUser = {
        id: OWNER_ID,
        email: "owner@example.test",
        name: "Owner",
        role: "user",
        status: "active",
        preferredLocale: "zh-CN",
        avatarObjectKey: null,
        authValidAfter: new Date(0),
      };
    });
    app.setErrorHandler((error, request, reply) =>
      sendAppError(reply, request, error),
    );
    await app.register(fileRoutes, {
      prefix: "/conversations",
      services: {
        files: { readArtifactPreviewMedia },
      } as unknown as AppServices,
    });

    const response = await app.inject({
      method: "GET",
      url: `/conversations/${CONVERSATION_ID}/files/${FILE_ID}/media`,
      headers: { range: "bytes=0-99,200-299" },
    });

    expect(response.statusCode).toBe(416);
    expect(response.json()).toMatchObject({
      success: false,
      error_code: "VALIDATION_ERROR",
    });
    expect(readArtifactPreviewMedia).not.toHaveBeenCalled();
  });
});

describe("artifact image preview route", () => {
  it("returns an authenticated owner-only preview link envelope", async () => {
    const createArtifactPreviewLink = vi.fn(async () => ({
      url: "https://objects.example/preview.png?signature=preview",
      expires_at: "2026-07-14T03:05:00.000Z",
      filename: "预览.png",
    }));
    const app = Fastify();
    apps.push(app);
    app.decorate("authenticate", async (request: FastifyRequest) => {
      request.authUser = {
        id: OWNER_ID,
        email: "owner@example.test",
        name: "Owner",
        role: "user",
        status: "active",
        preferredLocale: "zh-CN",
        avatarObjectKey: null,
        authValidAfter: new Date(0),
      };
    });
    await app.register(fileRoutes, {
      prefix: "/conversations",
      services: {
        files: { createArtifactPreviewLink },
      } as unknown as AppServices,
    });

    const response = await app.inject({
      method: "POST",
      url: `/conversations/${CONVERSATION_ID}/files/${FILE_ID}/preview`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      success: true,
      data: {
        url: "https://objects.example/preview.png?signature=preview",
        expires_at: "2026-07-14T03:05:00.000Z",
        filename: "预览.png",
      },
    });
    expect(createArtifactPreviewLink).toHaveBeenCalledWith(
      OWNER_ID,
      CONVERSATION_ID,
      FILE_ID,
      undefined,
    );
  });

  it("preserves the owner-only not-found response from the service", async () => {
    const createArtifactPreviewLink = vi.fn(async () => {
      throw new AppError("CONVERSATION_NOT_FOUND");
    });
    const app = Fastify();
    apps.push(app);
    app.decorate("authenticate", async (request: FastifyRequest) => {
      request.authUser = {
        id: OWNER_ID,
        email: "owner@example.test",
        name: "Owner",
        role: "user",
        status: "active",
        preferredLocale: "zh-CN",
        avatarObjectKey: null,
        authValidAfter: new Date(0),
      };
    });
    app.setErrorHandler((error, request, reply) =>
      sendAppError(reply, request, error),
    );
    await app.register(fileRoutes, {
      prefix: "/conversations",
      services: {
        files: { createArtifactPreviewLink },
      } as unknown as AppServices,
    });

    const response = await app.inject({
      method: "POST",
      url: `/conversations/${CONVERSATION_ID}/files/${FILE_ID}/preview`,
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({
      success: false,
      error_code: "CONVERSATION_NOT_FOUND",
    });
  });
});
