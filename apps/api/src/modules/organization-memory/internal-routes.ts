import { timingSafeEqual } from "node:crypto";

import {
  organizationMemoryConfirmationSchema,
  organizationMemoryEntrySchema,
  organizationMemoryProposalSchema,
  organizationMemorySnapshotSchema,
  organizationMemoryTaskChangeSchema,
  organizationMemoryTaskEntrySchema,
  organizationMemoryTaskProposalSchema,
  organizationMemoryTaskSchema,
  runtimeServiceSessionHeader,
} from "@linksense/shared";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";

import { AppError } from "../../lib/errors.js";
import { ok } from "../../lib/http.js";
import type { OrganizationMemoryService } from "./service.js";

type TaskOperations = Pick<OrganizationMemoryService, "taskSnapshot" | "taskEntry" | "prepareTaskProposal" | "submitTaskProposal">;
const bodyLimit = 32_768;

export const internalOrganizationMemoryRoutes: FastifyPluginAsync<{ service: TaskOperations; sharedSecret: string }> =
  async (app, { service, sharedSecret }) => {
    const expected = Buffer.from(sharedSecret);
    app.addHook("onRequest", async (request) => {
      const supplied = Buffer.from(request.headers.authorization?.replace(/^Bearer\s+/iu, "") ?? "");
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new AppError("AUTH_REQUIRED");
      if (request.headers[runtimeServiceSessionHeader] !== undefined) throw new AppError("FORBIDDEN");
    });
    app.addHook("onSend", async (_request, reply) => { reply.header("cache-control", "private, no-store"); });

    app.post("/full", { bodyLimit }, async (request) => {
      const task = organizationMemoryTaskSchema.parse(request.body);
      const result = await service.taskSnapshot({ ownerId: ownerId(request), ...task });
      return ok(organizationMemorySnapshotSchema.parse(result), request);
    });

    app.post("/entry", { bodyLimit }, async (request) => {
      const { entry_id, ...task } = organizationMemoryTaskEntrySchema.parse(request.body);
      const result = await service.taskEntry({ ownerId: ownerId(request), ...task }, entry_id);
      return ok(organizationMemoryEntrySchema.parse(result), request);
    });

    app.post("/prepare-proposal", { bodyLimit }, async (request) => {
      const { change, ...task } = organizationMemoryTaskChangeSchema.parse(request.body);
      const result = await service.prepareTaskProposal({ ownerId: ownerId(request), ...task }, change);
      return ok(organizationMemoryConfirmationSchema.parse(result), request);
    });

    app.post("/proposals", { bodyLimit }, async (request, reply) => {
      const { change, submissionId, ...task } = organizationMemoryTaskProposalSchema.parse(request.body);
      const result = await service.submitTaskProposal({ ownerId: ownerId(request), ...task }, change, submissionId);
      return reply.code(201).send(ok(organizationMemoryProposalSchema.parse(result), request));
    });
  };

function ownerId(request: FastifyRequest): string {
  return z.uuid().parse(request.headers["x-linksense-owner-id"]);
}
