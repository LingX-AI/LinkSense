import { runtimeServiceSessionHeader } from "@linksense/shared";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

import { AppError } from "../src/lib/errors.js";
import { sendAppError } from "../src/lib/http.js";
import { internalOrganizationMemoryRoutes } from "../src/modules/organization-memory/internal-routes.js";
import { adminOrganizationMemoryRoutes, organizationMemoryRoutes } from "../src/modules/organization-memory/routes.js";

const member = "10000000-0000-4000-8000-000000000001";
const conversationId = "20000000-0000-4000-8000-000000000001";
const turnId = "30000000-0000-4000-8000-000000000001";
const recordId = "40000000-0000-4000-8000-000000000001";
const submissionId = "50000000-0000-4000-8000-000000000001";
const date = "2026-01-01T00:00:00.000Z";
const sharedSecret = "synthetic-runner-secret";
const change = { title: "Public name", body: "Example School", applies_to: null };
const proposal = {
  ...change, id: submissionId, entry_id: null, base_revision_id: null, status: "pending" as const,
  submitted_by: member, submitted_at: date, submitted_by_name: "Member", reviewed_at: null, review_comment: null,
};
const entry = { ...change, id: recordId, revision_id: submissionId, published_at: date };
const listed = { ...proposal, withdrawal: null };
const withdrawal = { id: recordId, status: "approved", submitted_at: date, reviewed_at: date, review_comment: null };
const snapshot = { enabled: true, entries: [entry] };

function createApp() {
  const app = Fastify();
  app.setErrorHandler((error, request, reply) => sendAppError(reply, request, error));
  app.decorate("authenticate", async (request) => {
    const role = request.headers["x-test-actor"];
    if (role !== "user" && role !== "admin") throw new AppError("AUTH_REQUIRED");
    request.authUser = {
      id: member, role, name: "Member", email: "member@example.test", status: "active",
      preferredLocale: "en-US", avatarObjectKey: null, authValidAfter: new Date(date),
    };
  });
  app.decorate("requireAdmin", async (request) => {
    await app.authenticate(request);
    if (request.authUser?.role !== "admin") throw new AppError("FORBIDDEN");
  });
  return app;
}

describe("organization memory HTTP routes", () => {
  it("lets active members read and propose without exposing administrative review or other members' proposals", async () => {
    const app = createApp();
    const service = {
      snapshot: vi.fn().mockResolvedValue(snapshot),
      adminSnapshot: vi.fn().mockResolvedValue({ ...snapshot, deletable_entry_ids: [recordId] }),
      listOwnProposals: vi.fn().mockResolvedValue({ proposals: [listed] }),
      submit: vi.fn().mockResolvedValue(proposal),
      resubmit: vi.fn().mockResolvedValue(proposal),
      setEnabled: vi.fn().mockResolvedValue({ enabled: true }),
      publish: vi.fn().mockResolvedValue(entry),
      pendingProposals: vi.fn().mockResolvedValue({ proposals: [listed] }),
      allProposals: vi.fn().mockResolvedValue({ proposals: [listed] }),
      withdraw: vi.fn().mockResolvedValue(withdrawal),
      reviewWithdrawal: vi.fn().mockResolvedValue(withdrawal),
      deleteProposal: vi.fn().mockResolvedValue(undefined),
      deleteEntry: vi.fn().mockResolvedValue(undefined),
      review: vi.fn().mockResolvedValue({ ...proposal, status: "approved", reviewed_at: date, entry_id: recordId }),
    };
    await app.register(organizationMemoryRoutes, { prefix: "/api/v1", service });
    await app.register(adminOrganizationMemoryRoutes, { prefix: "/api/v1/admin", service });
    try {
      const headers = { "x-test-actor": "user" };
      const memberUrl = "/api/v1/organization-memory";
      const adminUrl = "/api/v1/admin/organization-memory";
      expect((await app.inject({ url: memberUrl })).statusCode).toBe(401);
      const read = await app.inject({ url: memberUrl, headers });
      expect(read.headers["cache-control"]).toBe("private, no-store");
      expect(read.json().data).toEqual(snapshot);
      expect((await app.inject({ url: `${memberUrl}/proposals`, headers })).json().data).toEqual({ proposals: [listed] });
      expect(service.listOwnProposals).toHaveBeenCalledWith(member);
      expect((await app.inject({ method: "POST", url: `${memberUrl}/proposals`, headers, payload: change })).statusCode).toBe(201);
      expect(service.submit).toHaveBeenCalledWith(member, change, expect.any(Object));
      const resubmitUrl = `${memberUrl}/proposals/${submissionId}/resubmit`;
      expect((await app.inject({ method: "POST", url: resubmitUrl, payload: change })).statusCode).toBe(401);
      expect((await app.inject({ method: "POST", url: resubmitUrl, headers, payload: { ...change, status: "approved" } })).statusCode).toBe(400);
      expect((await app.inject({ method: "POST", url: resubmitUrl, headers, payload: change })).statusCode).toBe(201);
      expect(service.resubmit).toHaveBeenCalledExactlyOnceWith(member, submissionId, change, expect.any(Object));
      expect((await app.inject({ method: "POST", url: `${memberUrl}/proposals`, headers, payload: { ...change, entry_id: recordId } })).statusCode).toBe(400);
      const review = { method: "POST" as const, url: `${adminUrl}/proposals/${submissionId}/review`, payload: { decision: "approve" } };
      expect((await app.inject({ ...review, headers })).statusCode).toBe(403);
      expect((await app.inject({ url: `${adminUrl}/proposals`, headers })).statusCode).toBe(403);
      expect(service.review).not.toHaveBeenCalled();
      expect(service.pendingProposals).not.toHaveBeenCalled();

      const adminHeaders = { "x-test-actor": "admin" };
      const deleteEntry = { method: "DELETE" as const, url: `${adminUrl}/entries/${recordId}` };
      expect((await app.inject(deleteEntry)).statusCode).toBe(401);
      expect((await app.inject({ ...deleteEntry, headers })).statusCode).toBe(403);
      expect((await app.inject({ url: adminUrl, headers: adminHeaders })).json().data.deletable_entry_ids).toEqual([recordId]);
      expect((await app.inject({ ...deleteEntry, headers: adminHeaders })).statusCode).toBe(204);
      expect(service.deleteEntry).toHaveBeenCalledExactlyOnceWith(member, recordId, expect.any(Object));
      const withdrawalReview = { method: "POST" as const, url: `${adminUrl}/proposals/${submissionId}/withdrawals/${recordId}/review`, payload: { decision: "approve" } };
      const deletion = { method: "DELETE" as const, url: `${adminUrl}/proposals/${submissionId}` };
      const memberDeletion = { ...deletion, url: `${memberUrl}/proposals/${submissionId}` };
      expect((await app.inject(withdrawalReview)).statusCode).toBe(401);
      expect((await app.inject({ ...withdrawalReview, headers })).statusCode).toBe(403);
      expect((await app.inject({ ...withdrawalReview, headers: adminHeaders, payload: { decision: "publish" } })).statusCode).toBe(400);
      expect((await app.inject({ ...withdrawalReview, headers: adminHeaders })).json().data.status).toBe("approved");
      expect(service.reviewWithdrawal).toHaveBeenCalledExactlyOnceWith(member, submissionId, recordId, { decision: "approve" }, expect.any(Object));
      expect((await app.inject({ ...deletion, headers })).statusCode).toBe(403);
      expect((await app.inject(memberDeletion)).statusCode).toBe(401);
      expect((await app.inject({ ...memberDeletion, headers })).statusCode).toBe(204);
      expect(service.deleteProposal).toHaveBeenCalledWith(member, submissionId, expect.any(Object), "member");
      const withdrawalUrl = `${memberUrl}/proposals/${submissionId}/withdrawals`;
      expect((await app.inject({ method: "POST", url: withdrawalUrl })).statusCode).toBe(401);
      const withdrawn = await app.inject({ method: "POST", url: withdrawalUrl, headers });
      expect(withdrawn.statusCode).toBe(200);
      expect(withdrawn.json().data.status).toBe("approved");
      expect(service.withdraw).toHaveBeenCalledWith(member, submissionId, expect.any(Object));
      expect((await app.inject({ ...deletion, headers: adminHeaders })).statusCode).toBe(204);
      expect((await app.inject({ url: `${adminUrl}/proposals?scope=all`, headers: adminHeaders })).json().data.proposals).toEqual([listed]);
      expect(service.allProposals).toHaveBeenCalledOnce();
      expect((await app.inject({ ...review, headers: adminHeaders })).json().data.status).toBe("approved");
      expect((await app.inject({ method: "PATCH", url: `${adminUrl}/settings`, headers: adminHeaders, payload: { enabled: true } })).statusCode).toBe(200);
      expect((await app.inject({ method: "POST", url: `${adminUrl}/entries`, headers: adminHeaders, payload: change })).statusCode).toBe(201);
    } finally {
      await app.close();
    }
  });

  it("binds runner calls to their trusted owner and validates the complete task locator and proposal ID", async () => {
    const app = createApp();
    const service = {
      taskSnapshot: vi.fn().mockResolvedValue(snapshot),
      taskEntry: vi.fn().mockResolvedValue(entry),
      prepareTaskProposal: vi.fn().mockResolvedValue({ message: "Review this proposal", decision_label: "Submit?", approve_label: "Submit", reject_label: "Cancel", applies_to_label: "Applies to" }),
      submitTaskProposal: vi.fn().mockResolvedValue(proposal),
    };
    await app.register(internalOrganizationMemoryRoutes, { prefix: "/internal/organization-memory", service, sharedSecret });
    try {
      const method = "POST" as const;
      const url = "/internal/organization-memory";
      const payload = { conversationId, turnId };
      const headers = { authorization: `Bearer ${sharedSecret}`, "x-linksense-owner-id": member };
      expect((await app.inject({ method, url: `${url}/full`, payload })).statusCode).toBe(401);
      expect((await app.inject({ method, url: `${url}/full`, headers: { ...headers, [runtimeServiceSessionHeader]: recordId }, payload })).statusCode).toBe(403);
      expect((await app.inject({ method, url: `${url}/full`, headers, payload: { ...payload, owner_id: member } })).statusCode).toBe(400);
      expect(service.taskSnapshot).not.toHaveBeenCalled();
      expect((await app.inject({ method, url: `${url}/full`, headers, payload })).json().data).toEqual(snapshot);
      expect(service.taskSnapshot).toHaveBeenCalledWith({ ownerId: member, ...payload });
      expect((await app.inject({ method, url: `${url}/entry`, headers, payload: { ...payload, entry_id: recordId } })).json().data).toEqual(entry);
      expect((await app.inject({ method, url: `${url}/prepare-proposal`, headers, payload: { ...payload, change } })).statusCode).toBe(200);
      expect((await app.inject({ method, url: `${url}/proposals`, headers, payload: { ...payload, change } })).statusCode).toBe(400);
      expect((await app.inject({ method, url: `${url}/proposals`, headers, payload: { ...payload, change, submissionId } })).statusCode).toBe(201);
      expect(service.submitTaskProposal).toHaveBeenCalledOnce();
      expect(service.submitTaskProposal).toHaveBeenCalledWith({ ownerId: member, ...payload }, change, submissionId);
    } finally {
      await app.close();
    }
  });
});
