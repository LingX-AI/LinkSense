import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { RunnerHarnessTurnEvent, RunnerHarnessUsage } from "@linksense/shared";

import { HttpRunnerEventSink } from "../src/event-sink.js";
import {
  DurableTextBuffer,
  DurableTurnProjector,
  durableDeliveryId,
} from "../src/harness/durable-projection.js";
import type { RunnerEventOutboxDeliveryInput } from "../src/workspace/event-outbox.js";
import { maxHarnessDeltaCharacters } from "../src/harness/protocol.js";
import { deferred } from "./deferred.js";
import { WorkspaceManager } from "../src/workspace/workspace-manager.js";

const conversationId = "01900000-0000-7000-8000-000000000011";
const ownerId = "01900000-0000-7000-8000-000000000012";
const runtimeGeneration = "01900000-0000-7000-8000-000000000013";
const turnId = "01900000-0000-7000-8000-000000000014";
const requestId = "01900000-0000-7000-8000-000000000015";
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })));
});

describe("durable AI SDK turn projection", () => {
  it("deduplicates a replayed reasoning boundary before and after outbox delivery", async () => {
    const { sink, delivered } = await fixture();
    const options = { conversationId, harness: "pi" as const, runtimeGeneration, turnId, sink };
    const payload = { schema_version: 1, index: 1, kind: "reasoning", item_id: "thought-1", streaming: false, text: "Looking up results" } as const;
    const projector = await DurableTurnProjector.open(options);
    await projector.activity(payload);
    const restarted = await DurableTurnProjector.open(options);
    await restarted.activity(payload);
    await sink.flushConversation(conversationId, 5_000);
    const flushed = await DurableTurnProjector.open(options);
    await flushed.activity(payload);
    await flushed.activity({ ...payload, index: 2, text: "Next step" });
    await sink.flushConversation(conversationId, 5_000);
    expect(delivered.flatMap(batch => batch.events).map(({event}) => event.payload)).toEqual([
      payload, { ...payload, index: 2, text: "Next step" },
    ]);
  });

  it("chunks a large restored answer on character boundaries and does not emit its prefix twice", async () => {
    const { sink, delivered } = await fixture();
    const options = { conversationId, harness: "codex" as const, runtimeGeneration, turnId, sink };
    const text = "x".repeat(16_383) + "🚲中文" + "y".repeat(1_000_000);
    const projector = await DurableTurnProjector.open(options);
    await projector.pushText(text);
    await sink.flushConversation(conversationId, 5_000);
    const restarted = await DurableTurnProjector.open(options);
    await restarted.pushText(text + "!");
    await sink.flushConversation(conversationId, 5_000);
    const chunks = delivered.flatMap(batch => batch.events).flatMap(({ event }) =>
      event.eventType === "conversation.message.delta" ? [event.payload.delta] : []);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every(chunk => chunk.length <= 16_384 && !/[\uD800-\uDBFF]$/u.test(chunk))).toBe(true);
    expect(chunks.at(-1)).toBe("!");
    expect(chunks.join("")).toBe(text + "!");
  });

  it("bounds read-ahead and wakes the reader on a failed write without silently retrying", async () => {
    const gate = deferred<void>();
    const failure = new Error("disk unavailable");
    const write = vi.fn(async () => { await gate.promise; throw failure; });
    const wake = vi.fn();
    const buffer = new DurableTextBuffer(write, wake);
    expect(buffer.append("")).toBeUndefined();
    expect(buffer.append("a")).toBeUndefined();
    expect(write).toHaveBeenCalledExactlyOnceWith("a");
    expect(buffer.append("b".repeat(maxHarnessDeltaCharacters - 1))).toBeUndefined();
    const blocked = buffer.append("c");
    expect(blocked).toBeInstanceOf(Promise);
    gate.resolve();
    await expect(blocked).rejects.toBe(failure);
    await expect(buffer.flush()).rejects.toBe(failure);
    expect(wake).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledOnce();
  });

  it("keeps a coalesced range pending when its watermark fails and resumes with different boundaries", async () => {
    const { sink, delivered, outbox, manager, fakeFetch } = await fixture();
    const options = { conversationId, harness: "ai-sdk" as const, runtimeGeneration, turnId, sink };
    const first = await DurableTurnProjector.open(options);
    await first.pushText("first");
    await sink.flushConversation(conversationId, 2_000);
    vi.spyOn(sink, "writeDurableProjection").mockRejectedValueOnce(new Error("disk unavailable"));
    await expect(first.pushText("first合并🚲")).rejects.toThrow("disk unavailable");
    await sink.close();
    expect(await outbox.list(conversationId)).toMatchObject([{ event: { payload: { delta: "合并🚲" } } }]);
    const resumed = new HttpRunnerEventSink("http://api.local", "shared-secret", manager, { fetch: fakeFetch });
    const next = await DurableTurnProjector.open({ ...options, sink: resumed });
    await next.pushText("first合");
    await next.pushText("first合并🚲tail");
    await resumed.flushConversation(conversationId, 2_000);
    await resumed.close();
    const text = delivered.flatMap(batch => batch.events).flatMap(({ event }) =>
      event.eventType === "conversation.message.delta" ? [event.payload.delta] : []);
    expect(text).toEqual(["first", "合并🚲", "tail"]);
  });

  it("keeps long tool ids distinct across restarts and handles reserved object keys", async () => {
    const { sink, delivered } = await fixture();
    const options = { conversationId, harness: "codex" as const, runtimeGeneration, turnId, sink };
    const ids = ["a".repeat(200) + "1", "a".repeat(200) + "2", "__proto__", "constructor"];
    for (let attempt = 0; attempt < 2; attempt++) {
      const projector = await DurableTurnProjector.open(options);
      for (const id of ids) {
        await projector.toolStarted(id, "apply_patch");
        await projector.toolCompleted(id, "apply_patch");
      }
      await sink.flushConversation(conversationId, 2_000);
    }
    const items = delivered.flatMap(batch => batch.events).flatMap(({ event }) =>
      event.eventType === "conversation.tool.completed" ? [event.payload.item_id] : []);
    expect(items).toHaveLength(ids.length);
    expect(new Set(items).size).toBe(ids.length);
    expect(items.every(id => id.length <= 160)).toBe(true);
  });

  it("projects only the unconfirmed suffix after restart and keeps tool, usage and terminal events idempotent", async () => {
    const { sink, delivered } = await fixture();
    const options = {
      conversationId,
      harness: "ai-sdk" as const,
      runtimeGeneration,
      turnId,
      submissionId: "submission-1",
      sink,
    };
    const first = await DurableTurnProjector.open(options);
    await first.pushText("Hello");
    await first.toolStarted("call_read_1", "readFile");
    await first.toolCompleted("call_read_1", "readFile");
    await first.usage(usage());
    await first.usage(usage());
    await sink.flushConversation(conversationId, 2_000);
    const beforeRestart = delivered.flatMap(batch => batch.events);
    expect(beforeRestart.map(({ event }) => event.eventType)).toEqual([
      "conversation.message.delta",
      "conversation.tool.started",
      "conversation.tool.completed",
      "linksense/harness/usage",
    ]);

    const restarted = await DurableTurnProjector.open(options);
    await restarted.pushText("Hello world");
    await restarted.toolStarted("call_read_1", "readFile");
    await restarted.toolCompleted("call_read_1", "readFile");
    await restarted.usage(usage());
    await restarted.complete("Hello world", "completed");
    expect(await restarted.complete("Hello world", "failed")).toBe(false);
    await sink.flushConversation(conversationId, 2_000);

    const all = delivered.flatMap(batch => batch.events);
    const deltas = all.filter(({ event }) => event.eventType === "conversation.message.delta")
      .map(({ event }) => event.eventType === "conversation.message.delta" ? event.payload.delta : "");
    expect(deltas).toEqual(["Hello", " world"]);
    expect(all.filter(({ event }) => event.eventType === "conversation.tool.started")).toHaveLength(1);
    expect(all.filter(({ event }) => event.eventType === "conversation.tool.completed")).toHaveLength(1);
    expect(all.filter(({ event }) => event.eventType === "linksense/harness/usage")).toHaveLength(1);
    expect(all.filter(({ event }) => event.eventType === "conversation.message.completed")).toHaveLength(1);
    const terminals = all.filter(({ event }) => event.eventType === "conversation.status.changed");
    expect(terminals).toHaveLength(1);
    expect(terminals[0]?.event.eventType === "conversation.status.changed" ? terminals[0].event.payload.turn_status : null).toBe("completed");
    expect(restarted.terminalStatus).toBe("completed");
    expect(new Set(all.map(({ deliveryId }) => deliveryId)).size).toBe(all.length);
  });

  it("reconciles a pending outbox delta when the process stopped before persisting the watermark", async () => {
    const { sink, outbox, delivered } = await fixture();
    const identity = `ai-sdk:${runtimeGeneration}:${turnId}`;
    const deliveryId = durableDeliveryId(`text-delta:${identity}:0:7`);
    const pending: RunnerEventOutboxDeliveryInput = {
      deliveryId,
      event: harnessEvent({
        eventType: "conversation.message.delta",
        visibility: "user_visible",
        payload: { schema_version: 1, item_id: turnId, delta: "pending" },
      }),
    };
    await outbox.appendBatchWithDeliveryIds(conversationId, [pending]);
    const projector = await DurableTurnProjector.open({
      conversationId,
      harness: "ai-sdk",
      runtimeGeneration,
      turnId,
      sink,
    });
    expect(projector.confirmedText).toBe("pending");
    await projector.pushText("pending-suffix");
    await sink.flushConversation(conversationId, 2_000);
    expect(await outbox.list(conversationId)).toEqual([]);
    const events = delivered.flatMap(batch => batch.events);
    expect(events.map(({ event }) => event.eventType === "conversation.message.delta" ? event.payload.delta : null))
      .toEqual(["pending", "-suffix"]);
    expect(events[0]?.deliveryId).toBe(deliveryId);
  });

  it("fails closed when a resumed stream diverges from the confirmed prefix", async () => {
    const { sink } = await fixture();
    const projector = await DurableTurnProjector.open({
      conversationId,
      harness: "ai-sdk",
      runtimeGeneration,
      turnId,
      sink,
    });
    await projector.pushText("Hello");
    await expect(projector.pushText("Goodbye")).rejects.toThrow("diverged");
  });

  it("corrects the saved draft at completion without publishing a conflicting delta", async () => {
    const { sink, delivered } = await fixture();
    const options = { conversationId, harness: "ai-sdk" as const, runtimeGeneration, turnId, sink };
    const projector = await DurableTurnProjector.open(options);
    await projector.pushText("withdrawn");
    await projector.complete("final", "completed");
    await sink.flushConversation(conversationId, 2_000);
    const events = delivered.flatMap(batch => batch.events.map(({ event }) => event));
    expect(events.map(event => event.eventType)).toEqual([
      "conversation.message.delta", "conversation.message.completed", "conversation.status.changed",
    ]);
    expect(events[1]?.payload).toMatchObject({ text: "final" });
    const restored = await DurableTurnProjector.open(options);
    expect(restored.confirmedText).toBe("final");
    expect(restored.terminalStatus).toBe("completed");
  });

  it("rejects reusing a deterministic delivery id with a different payload", async () => {
    const { outbox } = await fixture();
    const deliveryId = durableDeliveryId("fixed");
    const first = harnessEvent({
      eventType: "conversation.message.delta",
      visibility: "user_visible",
      payload: { schema_version: 1, item_id: turnId, delta: "a" },
    });
    const second = harnessEvent({
      eventType: "conversation.message.delta",
      visibility: "user_visible",
      payload: { schema_version: 1, item_id: turnId, delta: "b" },
    });
    await outbox.appendBatchWithDeliveryIds(conversationId, [{ deliveryId, event: first }]);
    await expect(outbox.appendBatchWithDeliveryIds(conversationId, [{ deliveryId, event: second }]))
      .rejects.toThrow("collision");
  });
});

function harnessEvent(
  input: Omit<Extract<RunnerHarnessTurnEvent, { eventType: "conversation.message.delta" }>, "harness" | "turnId" | "runtimeGeneration">,
): RunnerHarnessTurnEvent {
  return {
    harness: "ai-sdk",
    turnId,
    runtimeGeneration,
    ...input,
  } as RunnerHarnessTurnEvent;
}

function usage(): RunnerHarnessUsage {
  return {
    request_id: requestId,
    model: "fixture-model",
    measurement_method: "provider",
    token_usage: {
      total_tokens: 12,
      input_tokens: 8,
      cached_input_tokens: 0,
      output_tokens: 4,
      reasoning_output_tokens: 0,
    },
    pricing: {
      input_price_per_million: "0",
      cached_input_price_per_million: "0",
      output_price_per_million: "0",
    },
    observed_at: "2026-12-21T00:00:00.000Z",
  };
}

async function fixture() {
  const root = await fs.mkdtemp(join(tmpdir(), "linksense-durable-projection-"));
  roots.push(root);
  const manager = new WorkspaceManager(root, undefined, { fixedOwnerId: ownerId });
  const delivered: Array<{ events: Array<{ deliveryId: string; event: RunnerHarnessTurnEvent }> }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/internal/runner/events") {
      const body = JSON.parse(String(init?.body)) as { events: Array<{ deliveryId: string; event: RunnerHarnessTurnEvent }> };
      // Simulate API dedupe by delivery id across retries.
      const seen = new Set(delivered.flatMap(batch => batch.events.map(entry => entry.deliveryId)));
      const fresh = body.events.filter(entry => !seen.has(entry.deliveryId));
      if (fresh.length > 0) delivered.push({ events: fresh });
      return new Response(JSON.stringify({
        success: true,
        data: { accepted_delivery_ids: body.events.map(entry => entry.deliveryId) },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ success: true, data: {} }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const sink = new HttpRunnerEventSink("http://api.local", "shared-secret", manager, {
    fetch: fakeFetch,
    retryBaseMs: 1,
    retryMaxMs: 5,
  });
  const { RunnerEventOutboxStore } = await import("../src/workspace/event-outbox.js");
  const outbox = new RunnerEventOutboxStore(manager);
  return { manager, sink, delivered, outbox, fakeFetch };
}
