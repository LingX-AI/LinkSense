// Run inside the old, candidate, then old Worker with one disposable shared
// history directory. Each process opens the native, image-owned adapters.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { AGENT_RUNTIME_VERSION, openDshSession, openPiSession } from "@linksense/ai-adapter";
import { AGENT_RUNTIME_COMPATIBILITY, compareAgentRuntimeVersions } from "@linksense/shared";
import pino from "pino";
import { CodexJsonRpcClient } from "./dist/codex/json-rpc-client.js";

const [, , stage, directory, version] = process.argv;
const step = ["seed", "upgrade", "rollback"].indexOf(stage);
assert(step >= 0 && directory && version, "Pass a history stage, disposable directory and target version");
const root = join(await realpath(directory), "runtime-check");
const workspace = join(root, "project");
const identityPath = join(root, "identity.json");
if (step === 0) {
  assert(compareAgentRuntimeVersions(AGENT_RUNTIME_VERSION.version, version) < 0, "Increase the adapter version before publishing");
  await mkdir(root, { mode: 0o700 });
  await mkdir(workspace);
  await writeFile(identityPath, JSON.stringify({
    compatibility: AGENT_RUNTIME_COMPATIBILITY,
    previous: AGENT_RUNTIME_VERSION,
    sessionId: randomUUID(),
  }));
}
const identity = JSON.parse(await readFile(identityPath, "utf8"));
assert.deepEqual(AGENT_RUNTIME_COMPATIBILITY, identity.compatibility);
if (step === 1) assert.equal(AGENT_RUNTIME_VERSION.version, version);
else assert.deepEqual(AGENT_RUNTIME_VERSION, identity.previous);

const model = "gpt-6-astra";
const token = randomBytes(32).toString("base64url");
const input = index => `linksense-history-${identity.sessionId}-prompt-${index}`;
const reply = index => `linksense-history-${identity.sessionId}-reply-${index}`;
let requests = 0;
let lastModelInput = "";
let failure;
let currentHarness;
let turnIndex;
const provider = createServer(async (request, response) => {
  try {
    const claude = currentHarness === "claude";
    if (claude && request.url === "/api/hello") {
      response.writeHead(404).end();
      return;
    }
    assert.equal(request.method, "POST");
    if (claude) assert.equal(request.url?.split("?")[0], "/v1/messages");
    else assert.equal(request.url, "/v1/responses");
    assert(request.headers.authorization === `Bearer ${token}`, "Unexpected gateway lease");
    const body = await new Response(request).json();
    if (claude) assert.equal(body.model, model);
    const context = JSON.stringify(claude ? body.messages : body.input);
    lastModelInput = context;
    for (let i = 0; i <= turnIndex; i++) {
      assert.equal(context.split(input(i)).length, 2, "A user prompt was dropped or replayed");
      if (i < turnIndex) assert(context.includes(reply(i)), "Prior assistant output was dropped");
    }
    requests++;
    response.writeHead(200, { "content-type": "text/event-stream" });
    let sequence = 0;
    const send = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({
      type, ...(claude ? {} : { sequence_number: sequence++ }), ...data,
    })}\n\n`);
    if (claude) {
      const usage = { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
      send("message_start", { message: {
        id: `msg_${randomUUID()}`, type: "message", role: "assistant", model, content: [],
        stop_reason: null, stop_sequence: null, usage,
      } });
      send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", { index: 0, delta: { type: "text_delta", text: reply(turnIndex) } });
      send("content_block_stop", { index: 0 });
      send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage });
      send("message_stop", {});
      response.end();
      return;
    }
    const early = { id: `resp_${randomUUID()}`, object: "response", model, created_at: 1, status: "in_progress", output: [] };
    const item = { id: `msg_${randomUUID()}`, type: "message", role: "assistant", phase: "final_answer", status: "in_progress", content: [] };
    const location = { item_id: item.id, output_index: 0, content_index: 0 };
    const part = { type: "output_text", text: reply(step), annotations: [] };
    const completed = { ...item, status: "completed", content: [part] };
    send("response.created", { response: early });
    send("response.output_item.added", { output_index: 0, item });
    send("response.content_part.added", { ...location, part: { ...part, text: "" } });
    send("response.output_text.delta", { ...location, delta: part.text });
    send("response.output_text.done", { ...location, text: part.text });
    send("response.content_part.done", { ...location, part });
    send("response.output_item.done", { output_index: 0, item: completed });
    send("response.completed", { response: { ...early, status: "completed", output: [completed],
      usage: { input_tokens: 11, output_tokens: 5, total_tokens: 16 } } });
    response.end();
  } catch (error) {
    failure = error;
    if (response.headersSent) response.destroy();
    else response.writeHead(400).end();
  }
});
provider.listen(0, "127.0.0.1");
await once(provider, "listening");
const gatewayBaseUrl = `http://127.0.0.1:${provider.address().port}/v1`;

async function codexTurn() {
  const userHome = join(root, "codex");
  const codexHome = join(userHome, ".codex");
  const threadFile = join(root, "thread.id");
  if (step === 0) {
    await mkdir(codexHome, { recursive: true });
    await writeFile(join(codexHome, "config.toml"), [
      'model_provider="link-sense"', 'forced_login_method="api"',
      "check_for_update_on_startup=false", 'web_search="disabled"',
      "[features]", "memories=false", "hooks=false", "plugins=false",
    ].join("\n"));
  }
  const client = new CodexJsonRpcClient({
    command: "codex", userHome, codexHome, logger: pino({ enabled: false }),
    requestTimeoutMs: 20_000,
    extraEnvironment: { LINKSENSE_MODEL_GATEWAY_TOKEN: token },
    configOverrides: [
      'model_providers.link-sense.name="LinkSense"',
      `model_providers.link-sense.base_url=${JSON.stringify(gatewayBaseUrl)}`,
      'model_providers.link-sense.wire_api="responses"',
      'model_providers.link-sense.env_key="LINKSENSE_MODEL_GATEWAY_TOKEN"',
      "model_providers.link-sense.requires_openai_auth=false",
      "model_providers.link-sense.supports_websockets=false",
    ],
  });
  try {
    const completed = Promise.withResolvers();
    client.on("notification", event => {
      if (event.method === "turn/completed") completed.resolve(event.params.turn);
    });
    await client.initialize();
    const previous = step > 0 ? await readFile(threadFile, "utf8") : undefined;
    const runtime = {
      model, modelProvider: "link-sense", cwd: workspace, runtimeWorkspaceRoots: [workspace],
      approvalPolicy: "never", sandbox: "danger-full-access",
    };
    const { thread } = await client.request(previous ? "thread/resume" : "thread/start", {
      ...runtime,
      ...(previous ? { threadId: previous, excludeTurns: true } : {}),
    });
    if (previous) assert.equal(thread.id, previous);
    else await writeFile(threadFile, thread.id);
    // Only the candidate must implement the new transport and fork boundary.
    const atLimit = "应用🙂".repeat(4_000);
    const additionalContext = stage === "upgrade"
      ? (await import("./dist/codex/additional-context.js")).prepareCodexAdditionalContext({
          instructions: { kind: "application", value: atLimit },
          reference: { kind: "untrusted", value: "文档🙂".repeat(4_000) + "!" },
        })
      : undefined;
    const { turn } = await client.request("turn/start", {
      threadId: thread.id, model, clientUserMessageId: randomUUID(), additionalContext,
      input: [{ type: "text", text: input(step), text_elements: [] }],
      approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" },
    });
    const result = await Promise.race([completed.promise,
      delay(20_000, undefined, { ref: false }).then(() => { throw new Error("Codex history turn timed out"); })]);
    assert.equal(result.id, turn.id);
    assert.equal(result.status, "completed");
    if (stage === "upgrade") {
      assert(lastModelInput.includes(atLimit), "Codex split or truncated a 40,000-byte entry");
      for (const entry of Object.values(additionalContext)) {
        assert(lastModelInput.includes(JSON.stringify(entry.value).slice(1, -1)), "Missing Codex context content");
      }
      const { thread: fork } = await client.request("thread/fork", {
        ...runtime, threadId: thread.id, beforeTurnId: turn.id, deferGoalContinuation: true,
      });
      assert.notEqual(fork.id, thread.id);
      assert.equal(fork.turns.length, 1);
      const prefix = JSON.stringify(fork.turns);
      assert(prefix.includes(input(0)) && !prefix.includes(input(1)), "Codex fork included the wrong history");
      console.log("Verified Codex native context and regeneration boundary");
    }
  } finally {
    await client.close();
  }
}

async function harnessTurn(harness, step) {
  const receipt = join(root, `${harness}.json`);
  const runtimeHome = join(root, `${harness}-${step}`);
  const nativeHistoryPath = join(runtimeHome, "native-history");
  await mkdir(runtimeHome, { mode: 0o700 });
  if (step > 0) await copyFile(join(root, `${harness}-${step - 1}`, "native-history"), nativeHistoryPath);
  const options = {
    sessionId: identity.sessionId, nativeHistoryPath, workspace, gatewayBaseUrl, gatewayToken: token,
    model, reasoningEffort: "medium", signal: AbortSignal.timeout(30_000),
    ...(step > 0 ? { resumeFrom: JSON.parse(await readFile(receipt, "utf8")) } : {}),
  };
  let active;
  if (harness === "pi") active = await openPiSession(options);
  else if (harness === "claude") {
    const { openClaudeSession } = await import("@linksense/ai-adapter");
    active = await openClaudeSession({ ...options, runtimeHome });
  } else active = await openDshSession({
    ...options, runtimeHome, bootstrapDir: process.env.LINKSENSE_DSH_BOOTSTRAP_DIR,
  });
  const parts = [];
  try {
    const turn = await active.session.doPromptTurn({
      prompt: input(step), model: active.model, tools: [], skills: [], emit: part => parts.push(part),
    });
    await turn.done;
    assert.equal(parts.at(-1)?.type, "finish");
    assert.equal(parts.filter(part => part.type === "text-delta").map(part => part.delta).join(""), reply(step));
    const checkpoint = await active.session.doStop();
    assert(!JSON.stringify(checkpoint).includes(token));
    if (harness === "claude") assert(!(await readFile(nativeHistoryPath, "utf8")).includes(token));
    await writeFile(receipt, JSON.stringify(checkpoint));
  } finally {
    await active.session.doDestroy();
  }
}

try {
  const harnesses = ["codex", "pi", "dsh"];
  if (stage === "upgrade") assert(AGENT_RUNTIME_VERSION.components.runtimes.claude, "Candidate must include Claude");
  if (AGENT_RUNTIME_VERSION.components.runtimes.claude) harnesses.push("claude");
  for (const harness of harnesses) {
    currentHarness = harness;
    // A three-Agent predecessor cannot seed or reopen Claude. Require both
    // a fresh turn and a cold resume on the first candidate that ships it.
    const rounds = harness === "claude" && !identity.previous.components.runtimes.claude ? [0, 1] : [step];
    for (const index of rounds) {
      turnIndex = index;
      const before = requests;
      try {
        if (harness === "codex") await codexTurn();
        else await harnessTurn(harness, index);
      } finally {
        assert.ifError(failure);
      }
      assert.equal(requests, before + 1, `${harness} must continue exactly one native turn`);
      console.log(`Verified ${harness} history at ${stage} turn ${index} on ${AGENT_RUNTIME_VERSION.version}`);
    }
  }
} finally {
  provider.closeAllConnections();
  await new Promise(resolve => provider.close(resolve));
}
