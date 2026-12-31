import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { openCodexSession } from "../src/codex-session.js";
import type { HarnessTurnEvent } from "../src/harness-v2-session.js";

// Exercise the installed Codex adapter, including its JSON-RPC parser. Only
// the CLI is a fixture, so an SDK update losing a notification fails here.
const server = `#!/usr/bin/env node
const send = message => console.log(JSON.stringify(message));
const scope = { threadId: 'thread', turnId: 'turn' };
const notify = (method, params) => send({ method, params: { ...scope, ...params } });
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { method, id } = JSON.parse(line);
  if (id == null) return;
  const turn = { id: scope.turnId, status: 'inProgress' };
  const result = {
    'thread/start': { thread: { id: scope.threadId }, model: 'fixture' },
    'model/list': { data: [] }, 'skills/list': { data: [] }, 'turn/start': { turn }
  }[method] ?? {};
  send({ id, result });
  if (method !== 'turn/start') return;
  notify('turn/started', { turn });
  const item = { id: 'r', type: 'reasoning', summary: [], content: [] };
  notify('item/started', { item });
  notify('item/reasoning/textDelta', { itemId: 'r', contentIndex: 0, delta: 'Checking ' });
  notify('item/reasoning/textDelta', { itemId: 'r', contentIndex: 0, delta: 'files' });
  notify('item/reasoning/textDelta', { itemId: 'r', contentIndex: 1, delta: 'Next' });
  notify('item/reasoning/summaryTextDelta', { itemId: 'r', summaryIndex: 0, delta: 'Progress' });
  notify('item/completed', { item: { ...item, content: ['Checking files', 'Next'], summary: ['Progress'] } });
  notify('item/completed', { item: { ...item, id: 'r2', content: ['Snapshot only'], encrypted_content: 'never-emit' } });
  notify('item/completed', { item: { ...item, id: 'r3', summary: ['Short summary'] } });
  const image = { type: 'mcpToolCall', server: 'linksense_core', tool: 'view_image', id: 'preview', arguments: { path: 'plot.png' } };
  notify('item/started', { item: { ...image, status: 'inProgress' } });
  notify('item/completed', { item: { ...image, status: 'completed', result: { content: [
    { type: 'text', text: JSON.stringify({ file_id: '249f308d-3d4e-4ee3-85df-063e972160e9' }) },
    { type: 'image', data: 'private-image-data' }
  ] } } });
  const form = { type: 'mcpToolCall', server: 'linksense_core', tool: 'request_user_form', id: 'form', arguments: { title: 'private-form' } };
  notify('item/started', { item: { ...form, status: 'inProgress' } });
  notify('item/completed', { item: { ...form, status: 'failed', error: { message: 'private-form-error' } } });
  notify('item/completed', { item: { type: 'agentMessage', id: 'm', text: 'Done' } });
  notify('turn/completed', { turn: { ...turn, status: 'completed' } });
});
`;

it("streams Codex text parts independently from summaries and retains completion-only reasoning", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-reasoning-"));
  const binary = join(root, "fixture.cjs");
  const events: HarnessTurnEvent[] = [];
  try {
    await writeFile(binary, server, { mode: 0o700 });
    vi.stubEnv("CODEX_BIN", binary);
    const { session } = await openCodexSession({
      sessionId: randomUUID(), workspace: root, runtimeHome: root, model: "fixture",
      reasoningEffort: "medium", gatewayBaseUrl: "http://127.0.0.1:9/v1",
      gatewayToken: randomBytes(32).toString("base64url"), signal: AbortSignal.timeout(8_000),
    });
    const projectToolPreview = vi.fn((_tool: unknown) => undefined);
    try {
      await session.stream({ prompt: "Test", emit: event => events.push(event), projectToolPreview });
    } finally {
      await session.close();
    }
    expect(events.filter(event => event.type === "reasoning-delta")).toEqual([
      { type: "reasoning-delta", id: "r", delta: "Checking " },
      { type: "reasoning-delta", id: "r", delta: "files" },
      { type: "reasoning-delta", id: "r", delta: "\n\nNext" },
      { type: "reasoning-delta", id: "r", delta: "Progress", summary: true },
      { type: "reasoning-delta", id: "r2", delta: "Snapshot only" },
      { type: "reasoning-delta", id: "r3", delta: "Short summary", summary: true },
    ]);
    expect(events.filter(event => event.type === "text-delta")).toEqual([{ type: "text-delta", id: "m", delta: "Done" }]);
    expect(JSON.stringify(events)).not.toContain("never-emit");
    expect(projectToolPreview.mock.calls.map(args => args[0])).toMatchObject([
      { toolCallId: "preview", input: { path: "plot.png" } },
      { toolCallId: "form", input: {} },
    ]);
    expect(events.filter(event => event.type === "tool-call")).toEqual([
      { type: "tool-call", toolCallId: "preview", toolName: "mcp_linksense_core__view_image" },
      { type: "tool-call", toolCallId: "form", toolName: "mcp_linksense_core__request_user_form" },
    ]);
    expect(events.filter(event => event.type === "tool-result")).toEqual([
      { type: "tool-result", toolCallId: "preview", toolName: "mcp_linksense_core__view_image", outcome: "completed", imageFileId: "249f308d-3d4e-4ee3-85df-063e972160e9" },
      { type: "tool-result", toolCallId: "form", toolName: "mcp_linksense_core__request_user_form", outcome: "failed" },
    ]);
    expect(JSON.stringify(events)).not.toContain("private-");
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
}, 12_000);
