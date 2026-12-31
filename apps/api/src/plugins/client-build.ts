import {
  buildIdSchema, CLIENT_BUILD_HEADER, SERVER_BUILD_HEADER,
  DESKTOP_HANDOFF_PATH, DESKTOP_LOCAL_MODEL_PATH,
  DESKTOP_LEGACY_BUILD_SENTINEL, DESKTOP_PROTOCOL_HEADER, desktopProtocolVersion,
  desktopProtocolVersionSchema,
} from "@linksense/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { AppError } from "../lib/errors.js";

function hasDesktopProtocol(request: FastifyRequest): boolean {
  if (request.headers[CLIENT_BUILD_HEADER] !== DESKTOP_LEGACY_BUILD_SENTINEL ||
      request.headers.origin !== undefined || request.headers.referer !== undefined ||
      request.headers["sec-fetch-site"] !== undefined) {
    return false;
  }
  // The protocol selects a client contract. Route authentication still runs.
  switch (`${request.method} ${request.routeOptions.url}`) {
    case "POST /api/v1/auth/desktop/authorize":
      // Editor windows use a fresh PKCE code issued to the native bearer session.
      // Interactive browser sign-in continues to use the Web build handshake.
      return request.headers.cookie === undefined && request.headers.authorization?.startsWith("Bearer ") === true;
    case `POST ${DESKTOP_LOCAL_MODEL_PATH}/grant`:
    case `POST ${DESKTOP_LOCAL_MODEL_PATH}/responses`:
    case `POST ${DESKTOP_HANDOFF_PATH}/devices`:
    case `DELETE ${DESKTOP_HANDOFF_PATH}/devices/:deviceId`:
    case `PUT ${DESKTOP_HANDOFF_PATH}/devices/:deviceId/tasks/:taskId`:
    case `DELETE ${DESKTOP_HANDOFF_PATH}/devices/:deviceId/tasks/:taskId`:
    case `GET ${DESKTOP_HANDOFF_PATH}/devices/:deviceId/commands`:
    case `POST ${DESKTOP_HANDOFF_PATH}/devices/:deviceId/commands/:requestId/receipt`:
    case "GET /api/v1/applications":
    case "GET /api/v1/applications/distribution":
    case "POST /api/v1/applications/:id/conversations":
    case "GET /api/v1/capabilities":
    case "PATCH /api/v1/capabilities/:id/preference":
    case "DELETE /api/v1/capabilities/:id":
    case "GET /api/v1/marketplace":
    case "POST /api/v1/marketplace/:listingId/install":
    case "POST /api/v1/marketplace/:listingId/update":
    case "GET /api/v1/knowledge-bases":
    case "GET /api/v1/knowledge-bases/search-capability":
    case "GET /api/v1/knowledge-bases/:id":
    case "POST /api/v1/knowledge-bases/:id/archive":
    case "POST /api/v1/knowledge-bases/:id/restore":
    case "DELETE /api/v1/knowledge-bases/:id":
    case "GET /api/v1/automations":
    case "PATCH /api/v1/automations/:id":
    case "POST /api/v1/automations/:id/run":
    case "DELETE /api/v1/automations/:id":
    case "GET /api/v1/web-sites":
    case "PATCH /api/v1/web-sites/:id":
    case "DELETE /api/v1/web-sites/:id":
    case "GET /api/v1/system/bootstrap":
    case "GET /api/v1/me":
    case "GET /api/v1/me/model-preference":
    case "PUT /api/v1/me/model-preference":
    case "POST /api/v1/auth/refresh":
    case "POST /api/v1/auth/logout":
    case "POST /api/v1/auth/desktop/exchange":
    case "GET /api/v1/conversations":
    case "POST /api/v1/conversations":
    case "GET /api/v1/conversations/:id":
    case "PATCH /api/v1/conversations/:id":
    case "GET /api/v1/conversations/:id/events":
    case "GET /api/v1/conversations/:id/sources":
    case "GET /api/v1/conversations/:id/sensitive-data":
    case "GET /api/v1/conversations/:id/model-preference":
    case "PUT /api/v1/conversations/:id/model-preference":
    case "POST /api/v1/conversations/:id/turns":
    case "POST /api/v1/conversations/:id/turns/:turnId/interrupt":
    case "POST /api/v1/conversations/:id/turns/:turnId/steer":
    case "GET /api/v1/conversations/:id/pending-requests":
    case "POST /api/v1/conversations/:id/pending-requests":
    case "PUT /api/v1/conversations/:id/pending-requests/order":
    case "DELETE /api/v1/conversations/:id/pending-requests/:requestId":
    case "POST /api/v1/conversations/:id/pending-requests/:requestId/start":
    case "POST /api/v1/conversations/:id/pending-requests/:requestId/steer":
    case "POST /api/v1/conversations/:id/pending-requests/:requestId/restore-input":
    case "POST /api/v1/conversations/:id/user-input-requests/:requestId/respond":
    case "POST /api/v1/conversations/:id/plan-reviews/:reviewId/actions":
    case "POST /api/v1/conversations/:id/attachments":
    case "DELETE /api/v1/conversations/:id/attachments/:fileId":
    case "GET /api/v1/conversations/:id/attachments/:fileId/content":
    case "GET /api/v1/conversations/:id/files/:fileId/content":
    case "GET /api/v1/conversations/:id/files/:fileId/download":
      return true;
    default:
      return false;
  }
}

export function registerClientBuildGuard(app: FastifyInstance, buildId: string | null): void {
  app.addHook("onRequest", async (request, reply) => {
    if (!request.url.startsWith("/api/v1/")) return;
    const desktopProtocol = request.headers[DESKTOP_PROTOCOL_HEADER];
    if (desktopProtocol !== undefined && hasDesktopProtocol(request)) {
      const version = String(desktopProtocolVersion);
      reply.header(DESKTOP_PROTOCOL_HEADER, version);
      // Hijacked streams write directly to the socket.
      reply.raw.setHeader(DESKTOP_PROTOCOL_HEADER, version);
      const parsed = desktopProtocolVersionSchema.safeParse(desktopProtocol);
      if (!parsed.success) throw new AppError("VALIDATION_ERROR");
      if (parsed.data !== desktopProtocolVersion) throw new AppError("DESKTOP_UPDATE_REQUIRED");
      return;
    }
    if (buildId !== null) {
      reply.header(SERVER_BUILD_HEADER, buildId);
      // Streaming routes write directly to the socket after hijacking the reply.
      reply.raw.setHeader(SERVER_BUILD_HEADER, buildId);
    }
    const clientBuild = request.headers[CLIENT_BUILD_HEADER];
    // External clients, callbacks, probes and browser resource navigations do
    // not participate in the first-party web build handshake.
    if (buildId === null || clientBuild === undefined || request.method === "OPTIONS") return;
    const parsed = buildIdSchema.safeParse(clientBuild);
    if (!parsed.success) throw new AppError("VALIDATION_ERROR");
    if (parsed.data !== buildId) throw new AppError("CLIENT_UPDATE_REQUIRED");
  });
  app.addHook("onSend", async (request, reply, payload) => {
    if (request.url.startsWith("/api/v1/") && !reply.hasHeader("cache-control")) {
      reply.header("cache-control", "private, no-store");
    }
    return payload;
  });
}
