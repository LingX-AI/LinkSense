import {
  adminOrganizationMemorySnapshotSchema,
  organizationMemoryChangeSchema,
  organizationMemoryEntrySchema,
  organizationMemoryProposalListSchema,
  organizationMemoryProposalSchema,
  organizationMemoryReviewInputSchema,
  organizationMemorySettingsInputSchema,
  organizationMemorySnapshotSchema,
  organizationMemoryWithdrawalSchema,
} from "@linksense/shared";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";

import { ok } from "../../lib/http.js";
import type { AuthenticatedRequest } from "../../plugins/authentication.js";
import type { AuditContext } from "../audit/service.js";
import type { OrganizationMemoryService } from "./service.js";

const bodyLimit = 32_768;
const reviewParamsSchema = z.strictObject({ id: z.uuid() });
const withdrawalReviewParamsSchema = reviewParamsSchema.extend({ withdrawalId: z.uuid() });
const listQuerySchema = z.strictObject({ scope: z.literal("all").optional() });
type MemberOperations = Pick<OrganizationMemoryService, "snapshot" | "listOwnProposals" | "submit" | "resubmit" | "withdraw" | "deleteProposal">;
type AdministratorOperations = Pick<OrganizationMemoryService, "adminSnapshot" | "setEnabled" | "publish" | "deleteEntry" | "pendingProposals" | "allProposals" | "review" | "reviewWithdrawal" | "deleteProposal">;

export const organizationMemoryRoutes: FastifyPluginAsync<{ service: MemberOperations }> = async (app, { service }) => {
  app.addHook("preHandler", app.authenticate);
  app.addHook("onSend", async (_request, reply) => { reply.header("cache-control", "private, no-store"); });

  app.get("/organization-memory", async (request) =>
    ok(organizationMemorySnapshotSchema.parse(await service.snapshot()), request));

  app.get("/organization-memory/proposals", async (request) =>
    ok(organizationMemoryProposalListSchema.parse(await service.listOwnProposals(actorId(request))), request));

  app.post("/organization-memory/proposals", { bodyLimit }, async (request, reply) => {
    const change = organizationMemoryChangeSchema.parse(request.body);
    const result = await service.submit(actorId(request), change, auditContext(request));
    return reply.code(201).send(ok(organizationMemoryProposalSchema.parse(result), request));
  });

  app.post("/organization-memory/proposals/:id/resubmit", { bodyLimit }, async (request, reply) => {
    const { id } = reviewParamsSchema.parse(request.params);
    const change = organizationMemoryChangeSchema.parse(request.body);
    const result = await service.resubmit(actorId(request), id, change, auditContext(request));
    return reply.code(201).send(ok(organizationMemoryProposalSchema.parse(result), request));
  });

  app.post("/organization-memory/proposals/:id/withdrawals", { bodyLimit }, async (request) => {
    const { id } = reviewParamsSchema.parse(request.params);
    const result = await service.withdraw(actorId(request), id, auditContext(request));
    return ok(organizationMemoryWithdrawalSchema.parse(result), request);
  });

  app.delete("/organization-memory/proposals/:id", async (request, reply) => {
    const { id } = reviewParamsSchema.parse(request.params);
    await service.deleteProposal(actorId(request), id, auditContext(request), "member");
    return reply.code(204).send();
  });
};

export const adminOrganizationMemoryRoutes: FastifyPluginAsync<{ service: AdministratorOperations }> = async (app, { service }) => {
  app.addHook("preHandler", app.requireAdmin);
  app.addHook("onSend", async (_request, reply) => { reply.header("cache-control", "private, no-store"); });

  app.get("/organization-memory", async (request) =>
    ok(adminOrganizationMemorySnapshotSchema.parse(await service.adminSnapshot()), request));

  app.patch("/organization-memory/settings", { bodyLimit }, async (request) => {
    const input = organizationMemorySettingsInputSchema.parse(request.body);
    const result = await service.setEnabled(actorId(request), input, auditContext(request));
    return ok(organizationMemorySettingsInputSchema.parse(result), request);
  });

  app.post("/organization-memory/entries", { bodyLimit }, async (request, reply) => {
    const change = organizationMemoryChangeSchema.parse(request.body);
    const result = await service.publish(actorId(request), change, auditContext(request));
    return reply.code(change.entry_id ? 200 : 201).send(ok(organizationMemoryEntrySchema.parse(result), request));
  });

  app.delete("/organization-memory/entries/:id", async (request, reply) => {
    const { id } = reviewParamsSchema.parse(request.params);
    await service.deleteEntry(actorId(request), id, auditContext(request));
    return reply.code(204).send();
  });

  app.get("/organization-memory/proposals", async (request) => {
    const { scope } = listQuerySchema.parse(request.query);
    const result = scope === "all" ? await service.allProposals() : await service.pendingProposals();
    return ok(organizationMemoryProposalListSchema.parse(result), request);
  });

  app.post("/organization-memory/proposals/:id/review", { bodyLimit }, async (request) => {
    const { id } = reviewParamsSchema.parse(request.params);
    const input = organizationMemoryReviewInputSchema.parse(request.body);
    const result = await service.review(actorId(request), id, input, auditContext(request));
    return ok(organizationMemoryProposalSchema.parse(result), request);
  });

  app.post("/organization-memory/proposals/:id/withdrawals/:withdrawalId/review", { bodyLimit }, async (request) => {
    const { id, withdrawalId } = withdrawalReviewParamsSchema.parse(request.params);
    const input = organizationMemoryReviewInputSchema.parse(request.body);
    const result = await service.reviewWithdrawal(actorId(request), id, withdrawalId, input, auditContext(request));
    return ok(organizationMemoryWithdrawalSchema.parse(result), request);
  });

  app.delete("/organization-memory/proposals/:id", async (request, reply) => {
    const { id } = reviewParamsSchema.parse(request.params);
    await service.deleteProposal(actorId(request), id, auditContext(request), "admin");
    return reply.code(204).send();
  });
};

function actorId(request: FastifyRequest): string {
  return (request as AuthenticatedRequest).authUser.id;
}

function auditContext(request: FastifyRequest): AuditContext {
  return { ipAddress: request.ip, userAgent: request.headers["user-agent"] ?? null };
}
