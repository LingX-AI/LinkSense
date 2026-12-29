import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { connect, createServer as createTcpServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { assertDshRuntime, openDshSession } from "@linksense/ai-adapter";

const [, , bootstrapDir, installedWorkspace] = process.argv;
assert(bootstrapDir, "Pass the installed DSH bootstrap directory");
await assertDshRuntime(bootstrapDir);
const manifest = JSON.parse(await readFile(join(bootstrapDir, "package.json"), "utf8"));
const installed = JSON.parse(await readFile(join(bootstrapDir, "node_modules/@deepseek-ai/dsh/package.json"), "utf8"));
assert.equal(manifest.engines.node, installed.engines.node, "Dev Host must check the installed DSH Node range");

const root = await mkdtemp(join(tmpdir(), "linksense-dsh-test-"));
const workspace = installedWorkspace ?? join(root, "workspace");
const sessionId = randomUUID();
const tokens = Array.from({ length: 24 }, () => randomBytes(32).toString("base64url"));
// The session lease that owns each provider request, in request order.
const requestSession = [0, 1, 2, 3, 4, 5, 5, 7, 7, 7, 10, 10, 11, 11, 11, 12, 13, 14, 15, 16, 16, 16, 16, 16, 17, 17, 18, 19, 20, 20, 20, 20, 21, 22, 23];
const requests = [];
const turnAbort = new AbortController();
// One provider burst exceeds both the former 1,024 pending frame limit and
// one Runner text event. Exercise the real ACP transport and cold resume.
const burst = Array.from({ length: 4_500 }, (_, index) => `片${index}🚀`);
const finishFirstResponse = Promise.withResolvers();
const firstThought = Promise.withResolvers();
const finishFirstThought = Promise.withResolvers();
const firstText = Promise.withResolvers();
const heldText = Promise.withResolvers();
const requestHeld = Promise.withResolvers();
const responseClosed = Promise.withResolvers();
const models = tokens.map((_, index) => index < 2 ? "fixture-model" : "second-fixture-model");
const efforts = tokens.map((_, index) => ["max", "high", "medium"][index] ?? "low");
const unknownTool = "linksense_fixture_unregistered_noop";
// The builtin tools the profile must advertise and execute in the workspace.
const outside = join(root, "unrelated");
const attachment = join(root, "shared.txt");
const canary = randomUUID();
const planResponse = "<proposed_plan>\n# New file\nCreate a reviewed file.\n</proposed_plan>";
const writtenFile = "dsh-smoke.txt";
const writtenText = "written by the DSH write tool\n";
// The core MCP fixture proves the session's native MCP support delivers a
// LinkSense-style business tool to the model and returns its result.
const coreMcpMarker = `core-${randomUUID()}`;
const movedMcpMarker = `core-${randomUUID()}`;
const coreMcpToolName = "mcp__linksense_core__fixture_core_tool";
const coreMcpServer = {
  linksense_core: {
    command: process.execPath,
    args: [fileURLToPath(new URL("./fixtures/core-mcp-fixture-server.mjs", import.meta.url))],
    env: { LINKSENSE_FIXTURE_MARKER: coreMcpMarker },
  },
};
const movedMcpServer = {
  linksense_core: { ...coreMcpServer.linksense_core, env: { LINKSENSE_FIXTURE_MARKER: movedMcpMarker } },
};
const exec = promisify(execFile);
let providerError;
const server = createServer(async (request, response) => {
  try {
    const index = requests.length;
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/v1/responses");
    const body = JSON.parse(await new Response(request).text());
    // A tool turn continues with follow-up requests on the lease of the
    // session that started it.
    const session = requestSession[index];
    assert(request.headers.authorization === `Bearer ${tokens[session]}`,
      "DSH did not use the authorized fixture lease");
    assert.equal(body.model, models[session]);
    if (session >= 21) assert.equal(body.max_output_tokens, 32768);
    assert.equal(body.reasoning?.effort, efforts[session]);
    const toolNames = (body.tools ?? []).map((tool) => tool.name ?? tool.function?.name);
    assert(!toolNames.includes("exit_plan_mode"), "a resumed agent cannot approve its own plan");
    if (session === 16) {
      assert.deepEqual(toolNames.toSorted(), [coreMcpToolName, "read"], "Plan is read-only and approval belongs to LinkSense");
    }
    for (const expected of session === 16 ? ["read"] : ["read", "write", "edit", "bash"]) {
      assert(toolNames.includes(expected), `DSH must advertise the builtin ${expected} tool; got ${toolNames.join(", ")}`);
    }
    if (index >= 10) {
      assert(toolNames.includes(coreMcpToolName),
        `DSH must advertise the core MCP tool; got ${toolNames.join(", ")}`);
    }
    assert.notEqual(body.tool_choice, "none", "tools must be selectable");
    assert.equal(body.store, false);
    assert.equal(body.previous_response_id, undefined);
    requests.push(body.input);
    response.writeHead(200, { "content-type": "text/event-stream" });
    const hold = index === 2;
    if (hold) response.once("close", responseClosed.resolve);
    if (index === 6) {
      // The model continues after DSH reports the unknown tool as a tool error.
      assert(body.input.some((item) => item.type === "function_call" && item.name === unknownTool));
      assert(body.input.some((item) =>
        item.type === "function_call_output" && typeof item.output === "string" &&
        item.output.includes(`unknown tool "${unknownTool}"`),
      ), "DSH must report an unknown tool to the model instead of failing the turn");
    }
    if (index === 7) {
      writeToolCall(response, body.model, index, "write", {
        // DSH's write tool takes `file_path`, not `path`.
        file_path: writtenFile, content: writtenText,
      });
      return;
    }
    if (index === 8) {
      assert(body.input.some((item) => item.type === "function_call_output"), "the write result must return to the model");
      writeToolCall(response, body.model, index, "bash", {
        command: `cat ${writtenFile}`, description: "Read the file written by the previous tool",
      });
      return;
    }
    if (index === 9) {
      const outputs = body.input.filter((item) => item.type === "function_call_output");
      assert(outputs.some((item) => String(item.output).includes(writtenText.trim())),
        `bash must read the written file; got ${JSON.stringify(outputs.map((item) => item.output))}`);
    }
    if (index === 10) {
      writeToolCall(response, body.model, index, coreMcpToolName, { input: "handbook" });
      return;
    }
    if (index === 11) {
      const outputs = body.input.filter((item) => item.type === "function_call_output");
      assert(outputs.some((item) => String(item.output).includes(coreMcpMarker) && String(item.output).includes("handbook")),
        `the core MCP result must return to the model; got ${JSON.stringify(outputs.map((item) => item.output))}`);
    }
    if (index === 12) {
      assert(body.input.some((item) => item.role === "assistant" && JSON.stringify(item).includes("core reply")),
        "moving the task must preserve the native conversation history");
      writeToolCall(response, body.model, index, coreMcpToolName, { input: "new turn" });
      return;
    }
    if (index === 13) {
      const outputs = body.input.filter((item) => item.type === "function_call_output");
      assert(outputs.some((item) => String(item.output).includes(movedMcpMarker) && String(item.output).includes("new turn")),
        "the resumed session must call MCP with the new turn credentials");
      writeToolCall(response, body.model, index, "write", {
        file_path: writtenFile, content: writtenText,
      });
      return;
    }
    if (index === 18) {
      for (const marker of ["core reply", "history turn 12", "history turn 14"]) {
        assert(body.input.some((item) => JSON.stringify(item).includes(marker)),
          `resumed history must contain ${marker}`);
      }
    }
    if (index === 19) return writeToolCall(response, body.model, index, "read", { file_path: "outside-link" });
    const lastToolResult = () => String(body.input.filter((item) => item.type === "function_call_output").at(-1)?.output);
    if (index === 20) {
      assert(!lastToolResult().includes(canary), "read through a symlink must not expose an outside file");
      assert.match(lastToolResult(), /denied|outside/i);
      return writeToolCall(response, body.model, index, "read", { file_path: attachment });
    }
    if (index === 21) {
      assert.match(lastToolResult(), /selected attachment/);
      return writeToolCall(response, body.model, index, "read", { file_path: writtenFile });
    }
    if (index === 22) {
      assert(lastToolResult().includes(writtenText.trim()));
      return writeToolCall(response, body.model, index, "write", { file_path: writtenFile, content: "not approved" });
    }
    if (index === 23) {
      assert.match(lastToolResult(), /unknown tool|denied/i);
      return await writeResponse(response, body.model, index, planResponse, false);
    }
    if (index === 24) return writeToolCall(response, body.model, index, "write", { file_path: writtenFile, content: "approved" });
    if (index === 26 || index === 27) {
      return await writeResponse(response, body.model, index,
        `Round ${index}\n<goal_outcome>${index === 26 ? "continue" : "complete"}</goal_outcome>`, false);
    }
    if (index === 28) {
      for (const name of ["grep", "glob", "apply_patch"]) assert(toolNames.includes(name), `Missing native ${name}`);
      return writeToolCall(response, body.model, index, "glob", { pattern: "*.txt" });
    }
    if (index === 29) {
      assert(lastToolResult().includes(writtenFile), "glob must search the resumed workspace");
      return writeToolCall(response, body.model, index, "grep", { pattern: "approved", path: writtenFile });
    }
    if (index === 30) {
      assert.match(lastToolResult(), /approved/);
      return writeToolCall(response, body.model, index, "apply_patch", {
        input: `*** Begin Patch\n*** Update File: ${writtenFile}\n@@\n-approved\n+patched\n*** End Patch`,
      });
    }
    if (index === 31) assert(lastToolResult().includes(writtenFile), "apply_patch must report the updated file");
    if (index === 3) return await writeResponse(response, body.model, index, burst.join(""), false);
    if (index === 5) writeToolResponse(response, body.model, unknownTool);
    else await writeResponse(response, body.model, index, index === 9 ? "tool reply" : index === 11 ? "core reply" : hold ? "partial" : `reply ${index}`, hold);
    if (hold) requestHeld.resolve();
  } catch (error) {
    providerError = error;
    if (process.env.LINKSENSE_DSH_SMOKE_DEBUG === "1") console.error("fixture rejection:", error);
    requestHeld.reject(error);
    if (response.headersSent) response.destroy();
    else response.writeHead(400).end();
  }
});
requestHeld.promise.catch(() => {});

let active;
try {
  if (!installedWorkspace) await mkdir(workspace);
  assert.deepEqual(await readdir(workspace), []);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const gatewayBaseUrl = `http://127.0.0.1:${address.port}/v1`;
  const options = async (index) => {
    const runtimeHome = join(root, `home-${index}`);
    await mkdir(runtimeHome, { mode: 0o700 });
    return {
      bootstrapDir, runtimeHome, workspace, sessionId, gatewayBaseUrl,
      model: models[index], reasoningEffort: efforts[index], gatewayToken: tokens[index],
      signal: AbortSignal.timeout(20_000),
    };
  };
  const prompt = async (text, signal, onText) => {
    const parts = [];
    const result = await active.session.doPromptTurn({
      prompt: text, model: active.model, tools: [], skills: [],
      abortSignal: signal, emit: (part) => {
        parts.push(part);
        if (part.type === "reasoning-delta") firstThought.resolve(part.delta);
        if (part.type === "text-delta") onText?.(part.delta);
      },
    });
    // The held turn can reject during fixture teardown, before its assertion.
    result.done.catch(() => {});
    return { result, parts };
  };
  const closeReceipt = (runtimeHome) => join(bridgeDirectory(runtimeHome), "dsh-closed-session");
  function bridgeDirectory(runtimeHome) {
    return join(runtimeHome, ".ai-sdk-harness", ".agent-runs", sessionId, "bridge");
  }

  const firstOptions = await options(0);
  active = await openDshSession(firstOptions);
  await assert.rejects(active.session.doCompact({}), /compaction/i);
  const first = await prompt("first prompt", undefined, firstText.resolve);
  assert.equal(await bounded(firstThought.promise, "DSH held its first thought until block completion"), "Checking");
  finishFirstThought.resolve();
  assert.equal(await bounded(firstText.promise, "DSH did not emit text before model completion"), "reply");
  finishFirstResponse.resolve();
  await bounded(first.result.done);
  const firstBridge = await readBridgeMetadata(join(bridgeDirectory(firstOptions.runtimeHome), "bridge-meta.json"));
  const firstDshPid = await readDshPid(firstBridge.pid);
  assert.ifError(providerError);
  assert.equal(streamedText(first.parts), "reply 0");
  const thoughts = first.parts.filter(({ type }) => type === "reasoning-delta");
  assert(thoughts.length >= 2, "DSH must stream reasoning deltas");
  assert.equal(thoughts.map(({ delta }) => delta).join(""), "Checking inputs.");
  assert(first.parts.findIndex(part => part.type === "reasoning-delta") <
    first.parts.findIndex(part => part.type === "text-delta"), "DSH reasoning must precede its visible text");
  await assertWorkspaceContext(0, workspace);
  assert.equal(first.parts.at(-1)?.type, "finish");
  const checkpoint = await active.session.doStop();
  assertExited(firstBridge.pid, firstDshPid);
  assert.equal(
    await readFile(closeReceipt(firstOptions.runtimeHome), "utf8"),
    checkpoint.data.nativeState.acpSessionId,
  );
  assert(tokens.every((token) => !JSON.stringify(checkpoint).includes(token)));

  const secondOptions = await options(1);
  await assert.rejects(openDshSession({
    ...secondOptions, sessionId: randomUUID(), resumeFrom: checkpoint,
  }), /Invalid DSH resume state/);
  active = await openDshSession({ ...secondOptions, resumeFrom: checkpoint });
  assert.equal(active.session.isResume, true);
  assert.equal(requests.length, 1);
  const second = await prompt("second prompt");
  await bounded(second.result.done);
  assert.ifError(providerError);
  assert.equal(streamedText(second.parts), "reply 1");
  assertHistory(1, ["first prompt", "reply 0", "second prompt"]);
  const latest = await active.session.doStop();
  assert(tokens.every((token) => !JSON.stringify(latest).includes(token)));

  const heldOptions = await options(2);
  active = await openDshSession({ ...heldOptions, resumeFrom: latest });
  const held = await prompt("cancel this prompt", turnAbort.signal, heldText.resolve);
  await bounded(requestHeld.promise);
  assert.equal(await bounded(heldText.promise), "partial");
  const metadataPath = join(bridgeDirectory(heldOptions.runtimeHome), "bridge-meta.json");
  const { port, pid: heldBridgePid } = await readBridgeMetadata(metadataPath);
  const heldDshPid = await readDshPid(heldBridgePid);
  const externalAddress = Object.values(networkInterfaces()).flat().find((entry) =>
    entry?.family === "IPv4" && !entry.internal,
  );
  await connectTo("127.0.0.1", port);
  if (externalAddress) {
    // Binding this port on a separate local address fails if ACP binds wildcard.
    const probe = createTcpServer((socket) => socket.destroy());
    probe.listen({ host: externalAddress.address, port, exclusive: true });
    await once(probe, "listening");
    await new Promise((resolve) => probe.close(resolve));
  }
  const reason = new Error("fixture cancellation");
  turnAbort.abort(reason);
  await assert.rejects(bounded(held.result.done), (error) => error === reason);
  await bounded(responseClosed.promise);
  assert.equal(streamedText(held.parts), "partial");
  const cancelled = held.parts.at(-1);
  assert.equal(cancelled?.type, "finish");
  assert.equal(cancelled.finishReason.raw, "cancelled");
  assert.equal(cancelled.finishReason.unified, "other");
  await assert.rejects(active.session.doStop(), /Only a completed DSH turn/);
  assertExited(heldBridgePid, heldDshPid);
  await assert.rejects(connectTo("127.0.0.1", port), { code: "ECONNREFUSED" });
  assert.equal(requests.length, 3);

  active = await openDshSession({ ...await options(3), resumeFrom: latest });
  const next = await prompt("new prompt after cancellation");
  await bounded(next.result.done, "DSH did not finish a burst of streamed text");
  assert.ifError(providerError);
  assert.equal(streamedText(next.parts), burst.join(""));
  assertHistory(3, [
    "first prompt", "reply 0", "second prompt", "reply 1", "new prompt after cancellation",
    // The DSH agent records the model change as a model-facing context notice.
    "[model changed: assistant turns above this point were generated by fixture-model; the session continues with second-fixture-model]",
  ]);
  assert.equal(requests.length, 4);
  const recovered = await active.session.doStop();

  const receiptFailureOptions = await options(4);
  active = await openDshSession({ ...receiptFailureOptions, resumeFrom: recovered });
  const receiptFailure = await prompt("complete without a valid close receipt");
  await bounded(receiptFailure.result.done);
  assert.ifError(providerError);
  // Prevent the bridge from creating the validated close receipt after flush.
  await writeFile(closeReceipt(receiptFailureOptions.runtimeHome), "unconfirmed", { flag: "wx" });
  await assert.rejects(active.session.doStop(), /DSH did not confirm journal flush/);
  assert.equal(requests.length, 5);

  const unknownToolOptions = await options(5);
  active = await openDshSession({ ...unknownToolOptions, resumeFrom: recovered });
  const rejectedTool = await prompt("fixture for an unregistered tool");
  await bounded(rejectedTool.result.done);
  assert.ifError(providerError);
  // An unknown tool is reported to the model as a failed tool result; the
  // turn then completes instead of failing like the former text-only guard.
  assert.equal(streamedText(rejectedTool.parts), "reply 6");
  assert(rejectedTool.parts.some((part) => part.type === "tool-call" && part.toolName === unknownTool));
  const unknownResult = rejectedTool.parts.find((part) => part.type === "tool-result" && part.isError === true);
  assert(unknownResult, "an unknown tool must produce an errored tool result");
  const toolBridge = await readBridgeMetadata(join(bridgeDirectory(unknownToolOptions.runtimeHome), "bridge-meta.json"));
  const toolDshPid = await readDshPid(toolBridge.pid);
  const afterUnknownTool = await active.session.doStop();
  assert.equal(requests.length, 7);

  // The builtin tools run against the task workspace: write a file, read it
  // back through bash, and answer. Isolation is the Worker's responsibility.
  active = await openDshSession({ ...await options(7), resumeFrom: afterUnknownTool });
  const tooled = await prompt("use the builtin tools in my workspace");
  await bounded(tooled.result.done);
  assert.ifError(providerError);
  assert.equal(streamedText(tooled.parts), "tool reply");
  assert.equal(await readFile(join(workspace, writtenFile), "utf8"), writtenText);
  const toolCalls = tooled.parts.filter((part) => part.type === "tool-call").map(({ toolName }) => toolName);
  // The declared builtin tools are reported under their cross-harness names,
  // the same names the other agents use; the file content above proves the
  // write reached the task workspace.
  assert.deepEqual(toolCalls, ["write", "bash"]);
  assert(tooled.parts.filter((part) => part.type === "tool-result").every((part) => part.isError !== true));
  assert.equal(requests.length, 10);
  await active.session.doStop();
  assert.deepEqual((await readdir(workspace)).sort(), [writtenFile]);
  // The fixture child must still exit cleanly after exercising real tools.
  assertExited(toolBridge.pid, toolDshPid);
  await assert.rejects(connectTo("127.0.0.1", toolBridge.port), { code: "ECONNREFUSED" });

  // The core business tool arrives through DSH's native mcp-client plugin and
  // its result returns to the model, exactly as the builtin tools above.
  // The MCP server set belongs to the session configuration fingerprint, so
  // the core-tool session starts fresh instead of resuming a checkpoint that
  // was captured without it — the same contract as Codex's per-turn MCP env.
  const coreOptions = await options(10);
  active = await openDshSession({
    ...coreOptions, mcpServers: coreMcpServer,
  });
  const coreTurn = await prompt("use the LinkSense core tool");
  await bounded(coreTurn.result.done);
  assert.ifError(providerError);
  assert.equal(streamedText(coreTurn.parts), "core reply");
  const coreCalls = coreTurn.parts.filter((part) => part.type === "tool-call");
  assert.equal(coreCalls.length, 1);
  assert.equal(coreCalls[0].toolName, coreMcpToolName);
  assert.equal(coreCalls[0].dynamic, true);
  assert(coreTurn.parts.filter((part) => part.type === "tool-result").every((part) => part.isError !== true));
  assert.equal(requests.length, 12);
  const coreBridge = await readBridgeMetadata(join(bridgeDirectory(coreOptions.runtimeHome), "bridge-meta.json"));
  const beforeMove = await active.session.doStop();
  await assert.rejects(connectTo("127.0.0.1", coreBridge.port), { code: "ECONNREFUSED" });

  const movedWorkspace = join(root, "project café", "moved workspace");
  await mkdir(movedWorkspace, { recursive: true });
  active = await openDshSession({
    ...await options(11), workspace: movedWorkspace, resumeFrom: beforeMove, mcpServers: movedMcpServer,
  });
  const movedTurn = await prompt("continue the task in its new project");
  await bounded(movedTurn.result.done);
  assert.ifError(providerError);
  assert.equal(streamedText(movedTurn.parts), "reply 14");
  await assertWorkspaceContext(12, movedWorkspace);
  assert.equal(await readFile(join(movedWorkspace, writtenFile), "utf8"), writtenText);
  let history = await active.session.doStop();
  assert.equal(history.data.nativeState.acpSessionId, beforeMove.data.nativeState.acpSessionId);
  assert.equal(requests.length, 15);

  let historyPath;
  let journalSize;
  const finalWorkspace = join(root, "third workspace");
  await mkdir(finalWorkspace);
  for (let index = 12; index <= 15; index++) {
    const sessionOptions = await options(index);
    const previousHistoryPath = historyPath;
    historyPath = join(sessionOptions.runtimeHome, "native-history");
    if (previousHistoryPath) await writeFile(historyPath, await readFile(previousHistoryPath), { mode: 0o600 });
    active = await openDshSession({
      ...sessionOptions, workspace: index === 15 ? finalWorkspace : movedWorkspace,
      resumeFrom: history, nativeHistoryPath: historyPath,
      mcpServers: coreMcpServer, contextWindow: 1_000_000,
    });
    const promptText = index < 15 ? `history turn ${index}\n${"x".repeat(800_000)}` : "continue after the old checkpoint limit";
    const next = await prompt(promptText);
    await bounded(next.result.done);
    assert.ifError(providerError);
    assert.equal(streamedText(next.parts), `reply ${index + 3}`);
    history = await active.session.doStop();
    journalSize = (await readFile(historyPath)).length;
    assert(!JSON.stringify(history).includes("x".repeat(32)), "the receipt must not carry the native log");
  }
  assert(journalSize > 4 * 1024 * 1024);
  assert.equal(JSON.parse((await readFile(historyPath, "utf8")).split("\n", 1)[0]).cwd,
    await realpath(finalWorkspace));
  assert.equal(requests.length, 19);
  await assertWorkspaceContext(18, finalWorkspace);

  await writeFile(outside, canary);
  await symlink(outside, join(movedWorkspace, "outside-link"));
  await writeFile(attachment, "selected attachment");
  const modes = { workspace: movedWorkspace, mcpServers: coreMcpServer };
  const planOptions = await options(16);
  await assert.rejects(openDshSession({
    ...planOptions, collaborationMode: "plan", goal: { objective: "Run without approval" },
  }), /planning turn cannot execute a goal/);
  active = await openDshSession({
    ...planOptions, ...modes, collaborationMode: "plan", readableAttachmentPaths: [attachment],
  });
  const proposal = await prompt("propose a change");
  await bounded(proposal.result.done);
  assert.ifError(providerError);
  assert.equal(streamedText(proposal.parts), planResponse);
  assert.equal(await readFile(join(movedWorkspace, writtenFile), "utf8"), writtenText);
  let saved = await active.session.doStop();
  const events = (type) => saved.data.journal.trim().split("\n").map((line) => JSON.parse(line))
    .filter((event) => event.type === type).map((event) => event.data);
  assert.deepEqual(events("plan/mode"), [{ active: true }]);
  active = await openDshSession({ ...await options(17), ...modes, resumeFrom: saved, collaborationMode: "default" });
  const approved = await prompt("implement the approved proposal");
  await bounded(approved.result.done);
  assert.ifError(providerError);
  assert.equal(await readFile(join(movedWorkspace, writtenFile), "utf8"), "approved");
  saved = await active.session.doStop();
  assert.deepEqual(events("plan/mode"), [{ active: true }, { active: false }]);
  for (const index of [18, 19]) {
    active = await openDshSession({
      ...await options(index), ...modes, resumeFrom: saved, goal: { objective: "Check the reviewed change" },
    });
    const round = await prompt("perform one round");
    await bounded(round.result.done);
    assert.ifError(providerError);
    saved = await active.session.doStop();
    assert.equal(requests.length, index + 9, "only LinkSense can dispatch the next round");
  }
  assert.deepEqual(events("goal/change").map((change) => change.operation), ["create", "resume", "complete"]);

  active = await openDshSession({ ...await options(20), ...modes, resumeFrom: saved });
  const search = await prompt("find and patch the approved edit in this project");
  try {
    await bounded(search.result.done);
  } finally {
    assert.ifError(providerError);
  }
  assert.equal((await readFile(join(movedWorkspace, writtenFile), "utf8")).trimEnd(), "patched");
  assert.deepEqual(search.parts.filter((part) => part.type === "tool-call").map((part) => part.toolName),
    ["glob", "grep", "apply_patch"]);
  assert.deepEqual(search.parts.filter((part) => part.type === "tool-result" && !part.isError).map((part) => part.toolName),
    ["glob", "grep", "apply_patch"]);
  assert.equal(streamedText(search.parts), "reply 31");
  saved = await active.session.doStop();
  for (const session of [21, 22, 23]) {
    active = await openDshSession({
      ...await options(session), ...modes, resumeFrom: saved, maxOutputTokens: 32768, contextWindow: 131072,
    });
    const step = await prompt(["partial fixture", "continue after partial", "continue after reasoning"][session - 21]);
    try { await bounded(step.result.done); } finally { assert.ifError(providerError); }
    const finish = step.parts.findLast(part => part.type === "finish")?.finishReason;
    assert.equal(finish?.unified, session === 23 ? "stop" : "length", JSON.stringify(finish));
    assert.equal(streamedText(step.parts), session === 22 ? "" : "reply " + (session + 11));
    saved = await active.session.doStop();
    assert.equal(requests.length, session + 12, "truncation must not resubmit a prompt");
  }
  assert(JSON.stringify(requests[33]).includes("reply 32"), "partial answer missing on resume");
  assert(JSON.stringify(requests[34]).includes("continue after partial"), "reasoning-only request lost");
  assert.equal((await readFile(join(movedWorkspace, writtenFile), "utf8")).trimEnd(), "patched");
  assert.equal(requests.length, requestSession.length);

  process.stdout.write(`DSH runtime smoke passed: truncated reply and reasoning-only resume, native Plan and Goal, cold resume, model and lease changes, cross-project continuation, history beyond 4 MiB, no replay, unknown tool reported to the model, builtin write, bash, glob, grep and apply_patch tools in the workspace, core MCP business tool round-trip, cancellation, bounded process cleanup, checkpoint flush enforcement, ${externalAddress ? "loopback-only listener" : "listener cleanup (no non-loopback interface to probe)"}\n`);
} finally {
  turnAbort.abort();
  finishFirstThought.resolve();
  finishFirstResponse.resolve();
  server.closeAllConnections();
  await Promise.all([active?.session.doDestroy(), new Promise((resolve) => server.close(resolve))]);
  if (process.env.LINKSENSE_DSH_KEEP_SMOKE === "1") process.stdout.write(`DSH fixture: ${root}\n`);
  else await rm(root, { recursive: true, force: true });
}

async function assertWorkspaceContext(index, directory) {
  const context = requests[index].filter((item) => item.role === "user")
    .flatMap(({ content }) => typeof content === "string" ? [content] : content.map(({ text }) => text))
    .findLast((text) => text?.startsWith("<system-reminder>") && text.includes("Current working directory:"));
  assert(context?.includes(`Current working directory: ${JSON.stringify(await realpath(directory))}.`),
    "the last native context must identify the active workspace");
}

function assertHistory(index, expected) {
  const messages = requests[index].filter((item) => ["user", "assistant"].includes(item.role));
  // The working-directory plugin adds a session context notice as a user
  // message; it is harness guidance, not part of the conversation history.
  assert.deepEqual(messages.map(({ content }) =>
    typeof content === "string" ? content : content.map(({ text }) => text).join("")
  ).filter((text) => !text.startsWith("<system-reminder>")), expected);
}

function streamedText(parts) {
  return parts.filter(({ type }) => type === "text-delta").map(({ delta }) => delta).join("");
}

async function readBridgeMetadata(path) {
  for (let attempt = 0; attempt < 30; attempt++) {
    // Upstream rewrites best-effort metadata in place; the file can be empty.
    const value = await readFile(path, "utf8");
    try {
      const { port, pid } = JSON.parse(value);
      if (Number.isInteger(port) && port > 0 && port <= 65_535 && Number.isInteger(pid) && pid > 1) {
        return { port, pid };
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    await delay(20);
  }
  throw new Error("DSH bridge address was not recorded");
}

async function readDshPid(bridgePid) {
  if (process.platform === "linux") {
    const children = [];
    for (const pid of await readdir("/proc")) {
      if (!/^[1-9]\d*$/u.test(pid)) continue;
      try {
        const status = await readFile(`/proc/${pid}/status`, "utf8");
        if (Number(status.match(/^PPid:\s+(\d+)$/mu)?.[1]) !== bridgePid) continue;
        const args = await readFile(`/proc/${pid}/cmdline`, "utf8");
        if (args.endsWith("\0--profile\0linksense\0")) children.push(Number(pid));
      } catch (error) {
        if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error;
      }
    }
    assert.equal(children.length, 1, "Expected one DSH child of the fixture bridge");
    return children[0];
  }
  const { stdout } = await exec("/bin/ps", ["-ax", "-o", "pid=", "-o", "ppid=", "-o", "args="], {
    timeout: 2_000,
  });
  const children = stdout.split("\n").map((line) => line.trim().split(/\s+/u))
    .filter(([, parent, ...args]) => Number(parent) === bridgePid &&
      args.slice(-2).join(" ") === "--profile linksense");
  assert.equal(children.length, 1, "Expected one DSH child of the fixture bridge");
  const pid = Number(children[0][0]);
  assert(Number.isInteger(pid) && pid > 1);
  return pid;
}

function assertExited(...pids) {
  for (const pid of pids) {
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  }
}

function connectTo(host, port) {
  const socket = connect({ host, port, timeout: 2_000 });
  return new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
    socket.once("timeout", () => reject(new Error("DSH listener probe timed out")));
  }).finally(() => socket.destroy());
}

async function bounded(promise, message = "DSH fixture timed out") {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), 15_000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function writeResponse(response, model, index, text, hold) {
  const { send, early, complete } = responseStream(response, model, index);
  const item = {
    id: `msg_fixture_${index}`, type: "message", role: "assistant", status: "in_progress", content: [],
  };
  const outputIndex = index === 0 ? 1 : 0;
  const location = { item_id: item.id, output_index: outputIndex, content_index: 0 };
  const content = { type: "output_text", text: "", annotations: [] };
  send("response.created", { response: early });
  let reasoning;
  if (index === 0 || index === 33) {
    const id = "rs_fixture_" + index;
    const fields = { item_id: id, output_index: 0, summary_index: 0 };
    const summary = { type: "summary_text", text: "Checking inputs." };
    send("response.output_item.added", { output_index: 0, item: { id, type: "reasoning", summary: [] } });
    send("response.reasoning_summary_part.added", { ...fields, part: { type: "summary_text", text: "" } });
    if (index === 0) {
      send("response.reasoning_summary_text.delta", { ...fields, delta: "Checking" });
      await finishFirstThought.promise;
      if (response.destroyed) return;
      send("response.reasoning_summary_text.delta", { ...fields, delta: " inputs." });
    } else send("response.reasoning_summary_text.delta", { ...fields, delta: summary.text });
    send("response.reasoning_summary_text.done", { ...fields, text: summary.text });
    send("response.reasoning_summary_part.done", { ...fields, part: summary });
    reasoning = { id, type: "reasoning", summary: [summary] };
    send("response.output_item.done", { output_index: 0, item: reasoning });
  }
  if (index === 33) return complete(reasoning);
  send("response.output_item.added", { output_index: outputIndex, item });
  send("response.content_part.added", { ...location, part: content });
  if (index === 0) {
    send("response.output_text.delta", { ...location, delta: "reply" });
    await finishFirstResponse.promise;
    if (response.destroyed) return;
    send("response.output_text.delta", { ...location, delta: " 0" });
  } else if (index === 3) {
    for (const delta of burst) send("response.output_text.delta", { ...location, delta });
  } else send("response.output_text.delta", { ...location, delta: text });
  if (hold) return;
  const part = { ...content, text };
  const completed = { ...item, status: "completed", content: [part] };
  send("response.output_text.done", { ...location, text });
  send("response.content_part.done", { ...location, part });
  send("response.output_item.done", { output_index: outputIndex, item: completed });
  complete(...(reasoning ? [reasoning, completed] : [completed]));
}

function writeToolResponse(response, model, toolName) {
  const { send, early, complete } = responseStream(response, model, 5);
  // Sharing apply_patch's input shape must not misidentify an unknown tool.
  const argumentsJson = JSON.stringify({ input: "unregistered" });
  const item = {
    id: "fc_fixture", call_id: "call_fixture", name: toolName,
    type: "function_call", status: "in_progress", arguments: "",
  };
  send("response.created", { response: early });
  send("response.output_item.added", { output_index: 0, item });
  send("response.function_call_arguments.done", { item_id: item.id, output_index: 0, arguments: argumentsJson });
  const completed = { ...item, status: "completed", arguments: argumentsJson };
  send("response.output_item.done", { output_index: 0, item: completed });
  complete(completed);
}

/** Stream one completed function call so DSH executes the named builtin tool. */
function writeToolCall(response, model, index, toolName, args) {
  const { send, early, complete } = responseStream(response, model, index);
  const argumentsJson = JSON.stringify(args);
  const item = {
    // Provider IDs need not contain the tool name. ACP must carry it separately.
    id: `fc_fixture_${index}`, call_id: `call_fixture_${index}`, name: toolName,
    type: "function_call", status: "in_progress", arguments: "",
  };
  send("response.created", { response: early });
  send("response.output_item.added", { output_index: 0, item });
  send("response.function_call_arguments.done", { item_id: item.id, output_index: 0, arguments: argumentsJson });
  const completed = { ...item, status: "completed", arguments: argumentsJson };
  send("response.output_item.done", { output_index: 0, item: completed });
  complete(completed);
}

function responseStream(response, model, index) {
  let sequence = 0;
  const send = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({
    type, sequence_number: sequence++, ...data,
  })}\n\n`);
  const early = {
    id: `resp_fixture_${index}`, object: "response", model, created_at: 1, status: "in_progress", output: [],
  };
  return { send, early, complete(...output) {
    const truncated = index === 32 || index === 33;
    send(truncated ? "response.incomplete" : "response.completed", {
      response: {
        ...early, status: truncated ? "incomplete" : "completed", output,
        ...(truncated ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
        usage: truncated ? { input_tokens: 11, output_tokens: 32768, total_tokens: 32779,
          output_tokens_details: { reasoning_tokens: index === 33 ? 32768 : 32760 } }
          : { input_tokens: 11, output_tokens: 5, total_tokens: 16 },
      },
    });
    response.end();
  } };
}
