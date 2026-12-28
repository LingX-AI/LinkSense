import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.doUnmock("@linksense/shared"));

async function start(settings) {
  vi.resetModules();
  const loadShared = vi.fn();
  vi.doMock("@linksense/shared", async (original) => {
    loadShared();
    return original();
  });
  const { apply } = await import("../src/dsh-bridge/linksense-modes.mjs");
  const hooks = new Map();
  const goal = { objective: settings.objective };
  const ctx = {
    fs: { resolve: async (path) => ({ targetKey: path }) },
    on: (name, listener) => hooks.set(name, listener),
    goals: { get: () => goal, complete: vi.fn(), block: vi.fn(), pause: vi.fn() },
    systemPrompt: { section: vi.fn(), getSectionOrder: () => 0 },
    provide: vi.fn(),
  };
  await apply(ctx, { settings: Buffer.from(JSON.stringify({ workspace: "/work", attachments: [], ...settings })).toString("base64url") });
  expect(ctx.systemPrompt.section).toHaveBeenCalledWith(expect.objectContaining({ name: "linksense:shell-guidance" }));
  expect(ctx.provide).toHaveBeenCalledWith("linksenseModes", { ready: true });
  return { ctx, hooks, goal, loadShared };
}

it.each([false, true])("prepares DSH without loading goal evaluation for plan=%s", async (plan) => {
  const { hooks, loadShared } = await start({ plan });
  expect(loadShared).not.toHaveBeenCalled();
  expect(hooks.has("tools/pre-execute")).toBe(plan);
  expect(hooks.has("agent/status")).toBe(false);
});

it("registers goal evaluation before DSH accepts turns and completes only after idle", async () => {
  const { ctx, hooks, goal, loadShared } = await start({ objective: "Check results" });
  expect(loadShared).toHaveBeenCalledOnce();
  const agent = { session: {} };
  const emit = hooks.get("session/event");
  emit(agent.session, { type: "turn/start" });
  emit(agent.session, {
    type: "assistant/message",
    data: { message: { content: [{ type: "text", text: "Verified\n<goal_outcome>complete</goal_outcome>" }] } },
  });
  emit(agent.session, { type: "turn/end", data: { reason: { kind: "completed" } } });
  expect(ctx.goals.complete).not.toHaveBeenCalled();
  hooks.get("agent/status")({ agent, status: "idle" });
  expect(ctx.goals.complete).toHaveBeenCalledExactlyOnceWith(agent, goal);
  expect(ctx.goals.block).not.toHaveBeenCalled();
});
