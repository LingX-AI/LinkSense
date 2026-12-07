import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { connect, createServer as createTcpServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { assertDshRuntime, openDshSession } from "@linksense/ai-adapter";

const [, , bootstrapDir, installedWorkspace] = process.argv;
assert(bootstrapDir, "Pass the installed DSH bootstrap directory");
await assertDshRuntime(bootstrapDir);

const root = await mkdtemp(join(tmpdir(), "linksense-dsh-test-"));
const workspace = installedWorkspace ?? join(root, "workspace");
const sessionId = randomUUID();
const tokens = Array.from({ length: 7 }, () => randomBytes(32).toString("base64url"));
const requests = [];
const turnAbort = new AbortController();
const finishFirstResponse = Promise.withResolvers();
const firstText = Promise.withResolvers();
const heldText = Promise.withResolvers();
const requestHeld = Promise.withResolvers();
const responseClosed = Promise.withResolvers();
const models = tokens.map((_, index) => index < 2 ? "fixture-model" : "second-fixture-model");
const efforts = ["max", "high", "medium", "low", "low", "low", "low"];
const unknownTool = "linksense_fixture_unregistered_noop";
const exec = promisify(execFile);
let rejectedToolFollowups = 0;
let providerError;
const server = createServer(async (request, response) => {
  try {
    const index = requests.length;
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/v1/responses");
    const body = JSON.parse(await new Response(request).text());
    const authorized = request.headers.authorization === `Bearer ${tokens[index]}`;
    if (!authorized && index === 6 && request.headers.authorization === `Bearer ${tokens[5]}`) {
      // The native agent can try to continue before the ACP cancellation arrives.
      // Reject at the loopback boundary; do not send a second provider response.
      assert.equal(++rejectedToolFollowups, 1);
      assert(body.input.some((item) => item.type === "function_call" && item.name === unknownTool));
      assert(body.input.some((item) =>
        item.type === "function_call_output" && typeof item.output === "string" &&
        item.output.includes(`unknown tool "${unknownTool}"`),
      ));
      response.writeHead(400).end();
      return;
    }
    assert(authorized, "DSH did not use the authorized fixture lease");
    assert.equal(body.model, models[index]);
    assert.equal(body.reasoning?.effort, efforts[index]);
    assert.equal(body.tools?.length ?? 0, 0);
    assert.equal(body.store, false);
    assert.equal(body.previous_response_id, undefined);
    assert(body.input.every((item) => item.type === "reasoning" ||
      ((item.type == null || item.type === "message") && ["system", "developer", "user", "assistant"].includes(item.role)),
    ), "DSH text requests must carry inline text history");
    requests.push(body.input);
    response.writeHead(200, { "content-type": "text/event-stream" });
    const hold = index === 2;
    if (hold) response.once("close", responseClosed.resolve);
    if (index === 5) writeToolResponse(response, body.model);
    else await writeResponse(response, body.model, index, hold ? "partial" : `reply ${index}`, hold);
    if (hold) requestHeld.resolve();
  } catch (error) {
    providerError = error;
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
  const first = await prompt("first prompt", undefined, firstText.resolve);
  assert.equal(await bounded(firstText.promise, "DSH did not emit text before model completion"), "reply");
  finishFirstResponse.resolve();
  await bounded(first.result.done);
  const firstBridge = await readBridgeMetadata(join(bridgeDirectory(firstOptions.runtimeHome), "bridge-meta.json"));
  const firstDshPid = await readDshPid(firstBridge.pid);
  assert.ifError(providerError);
  assert.equal(streamedText(first.parts), "reply 0");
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
  await bounded(next.result.done);
  assert.ifError(providerError);
  assert.equal(streamedText(next.parts), "reply 3");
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
  await assert.rejects(bounded(rejectedTool.result.done), /attempted to use a tool/);
  assert.ifError(providerError);
  assert.equal(streamedText(rejectedTool.parts), "");
  const toolBridge = await readBridgeMetadata(join(bridgeDirectory(unknownToolOptions.runtimeHome), "bridge-meta.json"));
  const toolDshPid = await readDshPid(toolBridge.pid);
  // Exercise the bounded kill path on this fixture child only.
  process.kill(toolDshPid, "SIGSTOP");
  await assert.rejects(bounded(active.session.doStop()), /Only a completed DSH turn/);
  assert.equal(requests.length, 6);
  assertExited(toolBridge.pid, toolDshPid);
  await assert.rejects(connectTo("127.0.0.1", toolBridge.port), { code: "ECONNREFUSED" });

  active = await openDshSession({ ...await options(6), resumeFrom: recovered });
  const afterFailure = await prompt("new prompt after failed turns");
  await bounded(afterFailure.result.done);
  assert.ifError(providerError);
  assert.equal(streamedText(afterFailure.parts), "reply 6");
  assertHistory(6, [
    "first prompt", "reply 0", "second prompt", "reply 1", "new prompt after cancellation",
    "[model changed: assistant turns above this point were generated by fixture-model; the session continues with second-fixture-model]",
    "reply 3", "new prompt after failed turns",
  ]);
  assert.equal(requests.length, 7);
  await active.session.doStop();
  assert.deepEqual(await readdir(workspace), []);

  process.stdout.write(`DSH runtime smoke passed: cold resume, model and lease changes, inline text history, no replay, rejected unregistered tool (${rejectedToolFollowups} loopback rejection), cancellation, bounded process cleanup, checkpoint flush enforcement, ${externalAddress ? "loopback-only listener" : "listener cleanup (no non-loopback interface to probe)"}\n`);
} finally {
  turnAbort.abort();
  finishFirstResponse.resolve();
  server.closeAllConnections();
  await Promise.all([active?.session.doDestroy(), new Promise((resolve) => server.close(resolve))]);
  if (process.env.LINKSENSE_DSH_KEEP_SMOKE === "1") process.stdout.write(`DSH fixture: ${root}\n`);
  else await rm(root, { recursive: true, force: true });
}

function assertHistory(index, expected) {
  const messages = requests[index].filter((item) => ["user", "assistant"].includes(item.role));
  assert.deepEqual(messages.map(({ content }) =>
    typeof content === "string" ? content : content.map(({ text }) => text).join("")
  ), expected);
}

function streamedText(parts) {
  assert.equal(parts.some(({ type }) => type.startsWith("tool-") || type === "file-change"), false);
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
        if (args.endsWith("\0--profile\0linksense-text\0")) children.push(Number(pid));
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
      args.slice(-2).join(" ") === "--profile linksense-text");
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
  const location = { item_id: item.id, output_index: 0, content_index: 0 };
  const content = { type: "output_text", text: "", annotations: [] };
  send("response.created", { response: early });
  send("response.output_item.added", { output_index: 0, item });
  send("response.content_part.added", { ...location, part: content });
  if (index === 0) {
    send("response.output_text.delta", { ...location, delta: "reply" });
    await finishFirstResponse.promise;
    if (response.destroyed) return;
    send("response.output_text.delta", { ...location, delta: " 0" });
  } else send("response.output_text.delta", { ...location, delta: text });
  if (hold) return;
  const part = { ...content, text };
  const completed = { ...item, status: "completed", content: [part] };
  send("response.output_text.done", { ...location, text });
  send("response.content_part.done", { ...location, part });
  send("response.output_item.done", { output_index: 0, item: completed });
  complete(completed);
}

function writeToolResponse(response, model) {
  const { send, early, complete } = responseStream(response, model, 5);
  const item = {
    id: "fc_fixture", call_id: "call_fixture", name: unknownTool,
    type: "function_call", status: "in_progress", arguments: "",
  };
  send("response.created", { response: early });
  send("response.output_item.added", { output_index: 0, item });
  send("response.function_call_arguments.done", { item_id: item.id, output_index: 0, arguments: "{}" });
  const completed = { ...item, status: "completed", arguments: "{}" };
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
  return { send, early, complete(output) {
    send("response.completed", {
      response: {
        ...early, status: "completed", output: [output],
        usage: { input_tokens: 11, output_tokens: 5, total_tokens: 16 },
      },
    });
    response.end();
  } };
}
