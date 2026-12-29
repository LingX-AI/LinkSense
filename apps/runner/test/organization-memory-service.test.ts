import { describe, expect, it, vi } from "vitest";
import { organizationMemoryEntrySchema, organizationMemorySnapshotSchema } from "@linksense/shared";

import {
  organizationMemoryProposalCoreMcpModule,
  organizationMemoryReadCoreMcpModule,
} from "../src/mcp/core-services/organization-memory-service.js";
import { organizationMemoryConfirmationForm } from "../src/organization-memory-tool.js";

const token = "worker-test-token-00000000000000000000000000";
const endpoint = "http://localhost/mcp-current-user/task/organization-memory";
const entryId = "10000000-0000-4000-8000-000000000001";
const revisionId = "10000000-0000-4000-8000-000000000002";
const environment = {
  LINKSENSE_CURRENT_USER_ENDPOINT: "http://localhost/mcp-current-user/task/info",
  LINKSENSE_CURRENT_USER_TOKEN: token,
};
const signal = new AbortController().signal;
const entry = {
  id: entryId,
  revision_id: revisionId,
  title: "学校对外统一称呼",
  body: "海川实验学校",
  applies_to: null,
  published_at: "2026-12-09T00:00:00.000Z",
};

describe("organization memory MCP tools", () => {
  it("directs each related turn to fresh memory before other sources", () => {
    const module = organizationMemoryReadCoreMcpModule.create({ environment, workspaceRoot: "/tmp" });
    const description = module.tools.find(({ name }) => name === "get_full_organization_memory")?.description;
    expect(description).toContain("Only use this when the task needs");
    expect(description).toContain("general news");
    expect(description).not.toContain("If unsure");
    expect(description).toContain("even if the same question was answered earlier");
    expect(description).toContain("Prefer matching current entries");
    expect(description).toContain("avoid redundant web or browser searches");
    expect(description).toContain("explicitly requests verification");
    expect(description).toContain("disabled, empty, or unavailable");
    expect(description).toContain("reference data");
  });

  it("returns the complete published collection with no query or pagination", async () => {
    const another = { ...entry, id: revisionId, revision_id: entryId, title: "公文落款", body: "校办公室" };
    const snapshot = { enabled: true, entries: [entry, another] };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(snapshot));
    const module = organizationMemoryReadCoreMcpModule.create({ environment, workspaceRoot: "/tmp", fetch });

    await expect(module.callTool({ toolName: "get_full_organization_memory", argumentsValue: undefined, signal }))
      .resolves.toEqual({ isError: false, content: [{ type: "text", text: JSON.stringify(organizationMemorySnapshotSchema.parse(snapshot)) }] });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(new URL(endpoint), expect.objectContaining({
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ operation: "full" }),
    }));
  });

  it("reads changed and disabled organization memory anew on subsequent calls", async () => {
    const current = { ...entry, body: "18:30", revision_id: "10000000-0000-4000-8000-000000000003" };
    const snapshots = [
      { enabled: true, entries: [{ ...entry, body: "18:00" }] },
      { enabled: true, entries: [current] },
      { enabled: false, entries: [] },
    ];
    const fetch = vi.fn<typeof globalThis.fetch>();
    for (const snapshot of snapshots) fetch.mockResolvedValueOnce(Response.json(snapshot));
    const module = organizationMemoryReadCoreMcpModule.create({ environment, workspaceRoot: "/tmp", fetch });

    for (const snapshot of snapshots) {
      await expect(module.callTool({ toolName: "get_full_organization_memory", argumentsValue: {}, signal }))
        .resolves.toEqual({ isError: false, content: [{ type: "text", text: JSON.stringify(organizationMemorySnapshotSchema.parse(snapshot)) }] });
    }
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("rejects extra full-read arguments and supports a verified single entry ID", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(entry));
    const module = organizationMemoryReadCoreMcpModule.create({ environment, workspaceRoot: "/tmp", fetch });

    await expect(module.callTool({ toolName: "get_full_organization_memory", argumentsValue: { limit: 1 }, signal }))
      .resolves.toMatchObject({ isError: true });
    expect(fetch).not.toHaveBeenCalled();
    await expect(module.callTool({ toolName: "get_organization_memory_entry", argumentsValue: { entry_id: entryId }, signal }))
      .resolves.toMatchObject({ isError: false, content: [{ type: "text", text: JSON.stringify(organizationMemoryEntrySchema.parse(entry)) }] });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(new URL(endpoint), expect.objectContaining({
      body: JSON.stringify({ operation: "entry", entry_id: entryId }),
    }));
  });

  it("waits for the broker's required confirmation and reports cancellation", async () => {
    const result = { outcome: "cancelled" };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(result));
    const module = organizationMemoryProposalCoreMcpModule.create({ environment, workspaceRoot: "/tmp", fetch });
    const change = { title: entry.title, body: entry.body, entry_id: entryId, base_revision_id: revisionId };

    await expect(module.callTool({ toolName: "propose_organization_memory_update", argumentsValue: { ...change, confirmed: true }, signal }))
      .resolves.toMatchObject({ isError: true });
    expect(fetch).not.toHaveBeenCalled();
    await expect(module.callTool({ toolName: "propose_organization_memory_update", argumentsValue: change, signal }))
      .resolves.toEqual({ isError: false, content: [{ type: "text", text: JSON.stringify(result) }] });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(new URL(endpoint), expect.objectContaining({
      body: JSON.stringify({ operation: "propose", change }), signal,
    }));
  });

  it("keeps a maximum-length proposal visible within the existing form limit", () => {
    const fenceLine = "`".repeat(42);
    const body = `${`${fenceLine}\n`.repeat(69)}${"B".repeat(33)}`;
    const change = { title: "T".repeat(160), body, applies_to: "A".repeat(500) };
    const form = organizationMemoryConfirmationForm(change, {
      message: "M".repeat(120),
      decision_label: "Submit the proposal?",
      approve_label: "Submit for review",
      reject_label: "Cancel",
      applies_to_label: "S".repeat(40),
    });
    expect(body).toHaveLength(3000);
    expect(form.message.length).toBeLessThanOrEqual(4000);
    expect(form.message.replaceAll("\u200B", "")).toContain(body);
    expect(form.message).toContain(`\u200B${fenceLine}\n`);
    expect(form.message).toContain(change.applies_to);
    expect(form.waitingPolicy).toEqual({ kind: "required" });
  });
});
