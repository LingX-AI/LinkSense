import type { FastifyReply } from "fastify";

import { KnowledgeServiceRequestError } from "./knowledge-service-error.js";

export const knowledgeDownloadIssueInternalPath = "/internal/knowledge/document-download-url";
export const knowledgeDownloadInternalPath = "/internal/knowledge/document-download";

export async function sendKnowledgeDownloadStream(
  reply: FastifyReply,
  upstream: Response,
): Promise<FastifyReply> {
  const body = upstream.body;
  const contentType = upstream.headers.get("content-type");
  const contentLength = upstream.headers.get("content-length");
  const disposition = upstream.headers.get("content-disposition");
  const encoding = upstream.headers.get("content-encoding");
  if (upstream.status !== 200 || !body || !contentType ||
      !contentLength || !/^\d+$/u.test(contentLength) ||
      !disposition?.startsWith("attachment;") ||
      (encoding !== null && encoding !== "identity")) {
    await body?.cancel();
    throw new KnowledgeServiceRequestError("KNOWLEDGE_DOCUMENT_DOWNLOAD_UNAVAILABLE", true, 503);
  }
  return reply
    .type(contentType)
    .header("content-length", contentLength)
    .header("content-disposition", disposition)
    .header("cache-control", "private, no-store")
    .header("x-content-type-options", "nosniff")
    .header("referrer-policy", "no-referrer")
    .send(body);
}
