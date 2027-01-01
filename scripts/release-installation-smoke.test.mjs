import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { administratorId, assertCleanDaemon, assertPreserved, configureInstalledHarness, createSmokeCertificates, ensureInstalledAgentPackage, installationBudget, installedAgentBootstrap, parseEnvironment, parseInstallTimings, publishedInstallationFixture, readSystemCaBundle, redactOutput, requireProbeCompletion, resourcePeaks, runInstallationSmoke, runManager, runSmokeCommand, verificationPassword, verifyDefaultWorldEnvironment, verifyHarnessTurns, verifyInstalledContainers, verifyInstalledReadiness, verifyInstalledResources, verifyInstalledWorker, verifyManagerInstall, verifyManagerReady, verifyReadyStatus, verifyTelemetryIsolation } from "./release-installation-smoke.mjs"
import { createHarnessModelFixture, harnessFixtureCancellation, harnessFixtureModel, harnessFixtureTurns } from "./fixtures/installed-harness-model.mjs"

test("smoke TLS uses a temporary CA signing a non-self-signed loopback server certificate", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "linksense-smoke-cert-test-"))
  try {
    const certificate = path.join(directory, "certificate.pem")
    const privateKey = path.join(directory, "private-key.pem")
    const caBundle = path.join(directory, "ca-bundle.pem")
    await createSmokeCertificates({ directory, certificate, privateKey, caBundle })
    const verify = spawnSync("openssl", ["verify", "-CAfile", caBundle, certificate], { encoding: "utf8" })
    assert.equal(verify.status, 0, verify.stderr)
    const text = spawnSync("openssl", ["x509", "-in", certificate, "-noout", "-text"], { encoding: "utf8" }).stdout
    assert.match(text, /CA:FALSE/u)
    assert.match(text, /IP Address:127\.0\.0\.1/u)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("an upgrade-only installation acceptance requires published baseline assets", async () => {
  await assert.rejects(runInstallationSmoke({ edition: "full", suite: "upgrade" }), /requires previous release assets/u)
  await assert.rejects(runInstallationSmoke({ edition: "full", suite: "unknown" }), /Invalid installation smoke suite/u)
})

test("readiness waits for an initial or upgraded Agent selection and then verifies the saved Agent", async () => {
  const request = bootstrap => async route => {
    if (route === "/system/health/ready") return { status: "ready" }
    assert.equal(route, "/system/bootstrap")
    return bootstrap
  }
  for (const harness of ["codex", "pi", "dsh", "claude", "ai-sdk"]) {
    await verifyInstalledReadiness(request({
      initialized: true,
      initial_setup_required: false,
      default_ai_harness_selection_required: false,
      ai_harness: harness,
    }), harness)
  }
  await verifyInstalledReadiness(request({ initialized: false }), "pi")
  for (const setup of [true, false]) {
    const pending = request({
      initialized: true,
      initial_setup_required: setup,
      default_ai_harness_selection_required: true,
      ai_harness: "codex",
    })
    await verifyInstalledReadiness(pending, "claude", { allowPendingSetup: true })
    await assert.rejects(verifyInstalledReadiness(pending, "codex"), /still requires Agent or model setup/u)
  }
  for (const bootstrap of [
    { initialized: true, initial_setup_required: false, ai_harness: "codex" },
    { initialized: true, initial_setup_required: false },
    { initialized: true, initial_setup_required: false, ai_harness: "unknown" },
  ]) {
    await assert.rejects(verifyInstalledReadiness(request(bootstrap), "pi"), /bootstrap agent runtime/u)
  }
})

test("a pre-Agent release verifies the existing Codex installation without an Agent setting", async () => {
  const request = async route => {
    if (route === "/system/bootstrap") return { initialized: true }
    assert.equal(route, "/system/health/ready")
  }
  await verifyInstalledReadiness(request, "codex")
  await assert.rejects(verifyInstalledReadiness(request, "pi"), /bootstrap agent runtime/u)
})

test("only matching API and Worker images with Agent settings enter the Agent runtime smoke", async () => {
  const bootstrap = { initialized: true, initial_setup_required: true, ai_harness: "codex" }
  const request = async route => {
    assert.equal(route, "/system/bootstrap")
    return bootstrap
  }
  assert.equal(await installedAgentBootstrap(async () => ({ initialized: true })), undefined)
  assert.deepEqual(await installedAgentBootstrap(request), bootstrap)
  assert.deepEqual(await installedAgentBootstrap(request, { scope: "source-installer-with-published-runtime" }), bootstrap)
  assert.equal(await installedAgentBootstrap(() => assert.fail("Mixed images"), {
    localImages: { api: { digest: "fixture" } },
  }), undefined)
})

test("installation smoke requires model setup with Codex preselected on fresh installs and World enabled after upgrade", async () => {
  const routes = []
  const request = async (route, options) => {
    routes.push({ route, method: options?.method })
    if (route.endsWith("/prepare")) return { status: "ready" }
    return { selected: "codex", selection_required: false }
  }
  const preselected = { initialized: true, initial_setup_required: true, default_ai_harness_selection_required: false, ai_harness: "codex" }
  assert.equal(await configureInstalledHarness(request, "fixture-session", "codex", preselected, { requireSetup: true }), true)
  assert.deepEqual(routes, [
    { route: "/admin/ai-harness-settings/prepare", method: "POST" },
    { route: "/admin/ai-harness-settings", method: "PUT" },
  ])
  await assert.rejects(
    configureInstalledHarness(async () => ({}), "fixture-session", "codex", { initialized: true, initial_setup_required: false, ai_harness: "codex" }, { requireSetup: true }),
    /model configuration/u,
  )
  await assert.rejects(
    configureInstalledHarness(async () => ({}), "fixture-session", "codex", { initialized: true, initial_setup_required: true, ai_harness: "pi" }, { requireSetup: true }),
    /durable Codex harness/u,
  )
  verifyDefaultWorldEnvironment({
    WORKFLOW_POSTGRES_MANAGED: "true",
    WORKFLOW_POSTGRES_PASSWORD: "a".repeat(64),
    WORKFLOW_POSTGRES_URL: "postgresql://linksense_world:pw@postgres:5432/linksense_world",
    WORKFLOW_POSTGRES_ENCRYPTION_KEYS: '[{"id":"world-v1"}]',
  })
  assert.throws(() => verifyDefaultWorldEnvironment({}), /managed World/u)
  assert.doesNotMatch("services:\n  runner:\n", /^  world-init:$/mu)
})

test("ensureInstalledAgentPackage waits for package readiness and rejects failures", async () => {
  const bodies = []
  await ensureInstalledAgentPackage(async (route, options) => {
    assert.equal(route, "/admin/ai-harness-settings/prepare")
    bodies.push(options.body)
    return bodies.length < 3 ? { status: "preparing" } : { status: "ready" }
  }, "fixture-session", "codex", { intervalMs: 1 })
  assert.deepEqual(bodies, [
    { harness: "codex", start: true },
    { harness: "codex", start: false },
    { harness: "codex", start: false },
  ])
  await assert.rejects(
    ensureInstalledAgentPackage(async () => ({ status: "failed" }), "fixture-session", "codex", { intervalMs: 1 }),
    /Agent package preparation failed/u,
  )
  await assert.rejects(
    ensureInstalledAgentPackage(async () => ({ status: "preparing" }), "fixture-session", "codex", { timeoutMs: 10, intervalMs: 1 }),
    /timed out/u,
  )
})

test("fresh and upgraded installations save the chosen Agent through the administrator API", async () => {
  for (const { harness, setup } of [
    { harness: "claude", setup: true },
    { harness: "ai-sdk", setup: false },
    { harness: "codex", setup: false },
  ]) {
    const bootstrap = {
      initialized: true,
      initial_setup_required: setup,
      default_ai_harness_selection_required: true,
      ai_harness: "codex",
    }
    const calls = []
    const request = async (route, options) => {
      calls.push({ route, ...options })
      if (route.endsWith("/prepare")) return { status: "ready" }
      return { selected: harness, selection_required: false }
    }
    assert.equal(await configureInstalledHarness(request, "fixture-session", harness, bootstrap, { requireSetup: setup }), setup)
    assert.deepEqual(calls, [
      { route: "/admin/ai-harness-settings/prepare", method: "POST", token: "fixture-session", body: { harness, start: true } },
      { route: "/admin/ai-harness-settings", method: "PUT", token: "fixture-session", body: { harness } },
    ])
    assert.equal(await configureInstalledHarness(() => assert.fail("Agent already persisted"),
      "fixture-session", harness, {
        ...bootstrap, ai_harness: harness, initial_setup_required: false, default_ai_harness_selection_required: false,
      }), false)
  }
})

test("verification accepts only a running Worker without an Agent selector in new releases", () => {
  const image = `registry.example/worker@sha256:${"a".repeat(64)}`
  const manifest = { IMAGE_LINKSENSE_WORKER: image }
  const worker = { Config: { Image: image, Env: [] }, State: { Status: "running" } }
  assert.doesNotThrow(() => verifyInstalledWorker([worker], manifest, "dsh"))
  for (const containers of [[], [worker, worker], [
    { ...worker, Config: { ...worker.Config, Env: ["LINKSENSE_AI_HARNESS=dsh"] } },
  ], [
    { ...worker, Config: { ...worker.Config, Env: ["LINKSENSE_INSTALLED_AI_HARNESS=dsh"] } },
  ], [{ ...worker, State: { Status: "exited" } }], [
    { ...worker, Config: { ...worker.Config, Image: "registry.example/other" } },
  ]]) assert.throws(() => verifyInstalledWorker(containers, manifest, "dsh"))

  const previous = { IMAGE_LINKSENSE_WORKER: image, RESOURCE_AI_HARNESS_FORMAT: "1" }
  const legacyWorker = { ...worker, Config: { Image: image, Env: ["LINKSENSE_AI_HARNESS=dsh"] } }
  assert.doesNotThrow(() => verifyInstalledWorker([legacyWorker], previous, "dsh"))
  assert.throws(() => verifyInstalledWorker([worker], previous, "dsh"), /runtime/u)
  assert.throws(() => verifyInstalledWorker([legacyWorker], previous, "codex"), /runtime/u)
})

for (const [scenario, failure] of [
  ["retained history", null],
  ["lost reply", /expected model reply was not retained/u],
  ["replaced native turn ID", /original native turn ID changed/u],
  ["new Codex thread on follow-up", /did not continue its native thread/u],
]) test(`the legacy Codex probe handles ${scenario}`, async () => {
  const id = "01900000-0000-7000-8000-000000000001"
  const conversation = `/conversations/${id}`
  const turns = harnessFixtureTurns(id).map(({ prompt, reply }, index) => ({
    prompt, reply,
    id: `01900000-0000-7000-8000-00000000000${index + 2}`,
    status: "completed",
    codex_thread_id: "original-thread",
    codex_turn_id: `native-turn-${index + 1}`,
  }))
  let submitted = 0
  let upgraded = false
  let verifiedOldReply = false
  const request = async (route, { body, token }) => {
    assert.equal(token, upgraded ? "updated-session" : "original-session")
    if (route === "/conversations") {
      assert.equal(upgraded, false, "The probe must not create a new conversation after upgrade")
      return { id, ai_harness: "codex" }
    }
    if (route === `${conversation}/turns`) {
      assert.equal(upgraded, submitted === 1, "The follow-up must run on the upgraded release")
      if (upgraded) assert.ok(verifiedOldReply)
      const turn = turns[submitted++]
      assert.equal(body.input_text, turn.prompt)
      return { turn_id: turn.id }
    }
    assert.equal(route, conversation)
    if (upgraded && submitted === 1) verifiedOldReply = true
    const visible = turns.slice(0, submitted)
    return {
      conversation: { ai_harness: "codex" },
      turns: visible.map((turn, index) => {
        if (upgraded && scenario === "replaced native turn ID" && index === 0) return { ...turn, codex_turn_id: "replacement" }
        if (scenario === "new Codex thread on follow-up" && index === 1) return { ...turn, codex_thread_id: "new-thread" }
        return turn
      }),
      messages: upgraded && scenario === "lost reply" ? []
        : visible.map(turn => ({ turn_id: turn.id, role: "assistant", content_text: turn.reply })),
    }
  }
  const run = verifyHarnessTurns(request, "original-session", "codex", id, {
    legacyCodex: true,
    afterFirstTurn: async () => {
      assert.equal(submitted, 1)
      upgraded = true
      return "updated-session"
    },
  })
  if (failure) await assert.rejects(run, failure)
  else await run
  assert.equal(submitted, ["lost reply", "replaced native turn ID"].includes(scenario) ? 1 : 2)
})

test("the installation probe rejects creating a Pi conversation instead of Claude", async () => {
  const id = "01900000-0000-7000-8000-000000000001"
  await assert.rejects(verifyHarnessTurns(async () => ({ id, ai_harness: "pi" }), "fixture-session", "claude", id),
    /conversation agent/u)
})

for (const [harness, streamMatchesTurn, afterRestart] of [
  ["codex", true, "codex"], ["pi", true, "pi"], ["pi", false, "pi"], ["claude", true, "claude"], ["claude", true, "pi"],
]) {
  test(`after restart, ${harness} → ${afterRestart} with matching stream ${streamMatchesTurn} checks the retained agent before stopping a live reply`, async () => {
    const id = "01900000-0000-7000-8000-000000000001"
    const conversation = `/conversations/${id}`
    const expected = [
      harnessFixtureTurns(id)[0],
      { prompt: "Start the installation cancellation check." },
      harnessFixtureTurns(id)[1],
    ]
    const submitted = []
    let restarted = false
    let checkedRetainedHistory = false
    let confirmedCancellation = false
    const request = async (route, { method, body, stream }) => {
      if (route === "/conversations") return { id, ai_harness: harness }
      if (route === `${conversation}/turns`) {
        const index = submitted.length
        assert.equal(body.input_text, expected[index].prompt)
        assert.equal(restarted, index > 0)
        if (index > 0) assert.ok(checkedRetainedHistory)
        if (index === 2) assert.ok(confirmedCancellation)
        const turn = {
          id: `01900000-0000-7000-8000-00000000000${index + 2}`,
          status: index === 1 ? "running" : "completed",
          codex_thread_id: null,
          codex_turn_id: null,
        }
        submitted.push(turn)
        return { turn_id: turn.id }
      }
      if (route === `${conversation}/events`) {
        assert.equal(stream, true)
        const event = {
          conversation_id: id, turn_id: submitted[streamMatchesTurn ? 1 : 0].id,
          event_type: "conversation.message.delta",
          payload: { role: "assistant", delta: "Streaming before cancellation." },
        }
        const bytes = new TextEncoder().encode(`: keepalive\n\ndata: ${JSON.stringify(event)}\n\n`)
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.slice(0, 18))
            controller.enqueue(bytes.slice(18))
            controller.close()
          },
        }), { headers: { "content-type": "text/event-stream" } })
      }
      if (route === `${conversation}/turns/${submitted[1]?.id}/interrupt`) {
        assert.equal(method, "POST")
        assert.equal(submitted[1].status, "running")
        submitted[1].status = "interrupted"
        return { code: "TURN_INTERRUPT_REQUESTED", turn_id: submitted[1].id }
      }
      assert.equal(route, conversation)
      if (restarted && submitted.length === 1) checkedRetainedHistory = true
      return { conversation: { ai_harness: restarted ? afterRestart : harness },
        turns: submitted, messages: submitted.flatMap((turn, index) => expected[index].reply
        ? [{ turn_id: turn.id, role: "assistant", content_text: expected[index].reply }] : []) }
    }
    const probe = verifyHarnessTurns(request, "fixture-session", harness, id, {
      afterFirstTurn: async () => {
        assert.deepEqual(submitted.map(turn => turn.status), ["completed"])
        restarted = true
        return "fixture-session"
      },
      assertModelCancelled: async () => {
        assert.equal(submitted[1].status, "interrupted")
        confirmedCancellation = true
      },
    })
    if (afterRestart !== harness) {
      await assert.rejects(probe, /conversation agent/u)
      assert.equal(submitted.length, 1)
    } else if (streamMatchesTurn) {
      await probe
      assert.deepEqual(submitted.map(turn => turn.status), ["completed", "interrupted", "completed"])
    } else {
      await assert.rejects(probe, /live assistant text/u)
      assert.equal(submitted[1].status, "running")
      assert.equal(confirmedCancellation, false)
    }
  })
}

const harnessTestId = "01900000-0000-7000-8000-000000000001"
const harnessTestKey = "b".repeat(64)
const historyNote = "These are persisted messages from the conversation before this task. Use them as prior conversation context; the current request below is authoritative."
const instructionPrefix = "Installed harness task instructions, environment, and skills.\n".repeat(60)
const instructionSuffix = "\n\n<linksense_goal_round>\nFollow the current request.\n</linksense_goal_round>"
const wrapped = prompt => `${instructionPrefix}${prompt}${instructionSuffix}`
const user = content => ({ role: "user", content })
const assistant = content => ({ role: "assistant", content })
const [first, second] = harnessFixtureTurns(harnessTestId)
const completed = [
  { role: "user", text: first.prompt },
  { role: "assistant", text: first.reply },
]
const interrupted = [...completed, { role: "user", text: harnessFixtureCancellation.prompt }]

function rebuiltHistoryPrompt(entries, prompt, note = historyNote) {
  return [
    "<linksense_conversation_history>",
    note,
    entries.map(entry => JSON.stringify(entry)).join("\n"),
    "</linksense_conversation_history>",
    prompt,
  ].join("\n\n")
}

async function harnessModelRequest(t, options = {}) {
  const server = createHarnessModelFixture(harnessTestId, harnessTestKey, options).listen(0, "127.0.0.1")
  t.after(() => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  await once(server, "listening")
  return (messages, { token = harnessTestKey, signal = AbortSignal.timeout(2000) } = {}) =>
    fetch(`http://127.0.0.1:${server.address().port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ model: harnessFixtureModel, stream: true, messages }),
      signal,
    })
}

test("the isolated model fixture requires authorization and prior context to answer a follow-up", async t => {
  const request = await harnessModelRequest(t)
  const completedReply = async (messages, reply) => {
    const response = await request(messages)
    assert.equal(response.status, 200, JSON.stringify(messages))
    const body = await response.text()
    assert.ok(body.includes(reply))
    assert.ok(body.includes('"role":"assistant"'))
    assert.ok(body.includes('"finish_reason":"stop"'))
    assert.ok(body.includes('"total_tokens":16'))
    assert.ok(body.includes("data: [DONE]"))
    assert.ok(!body.includes(harnessFixtureCancellation.partial))
  }
  assert.equal((await request([user(first.prompt)], { token: "incorrect" })).status, 401)
  for (const messages of [[user(second.prompt)], [user(first.prompt), user(second.prompt)]]) {
    assert.equal((await request(messages)).status, 400)
  }
  const probe = await request([user("Please reply briefly with OK.")])
  assert.equal(probe.status, 200)
  assert.ok((await probe.text()).includes('"content":"OK"'))
  const begun = await request([user(first.prompt)])
  assert.equal(begun.status, 200)
  assert.ok((await begun.text()).includes(first.reply))
  const resumed = await request([user(first.prompt), { role: "assistant", content: first.reply }, user(second.prompt)])
  assert.equal(resumed.status, 200)
  const body = await resumed.text()
  assert.ok(body.includes(second.reply))
  assert.ok(body.includes('"total_tokens":16'))
  const rebuilt = rebuiltHistoryPrompt(interrupted, wrapped(second.prompt))
  const splitAt = rebuilt.lastIndexOf(wrapped(second.prompt)) + 10
  const valid = [
    [[{ role: "system", content: "Installed harness system instructions." }, user(wrapped(first.prompt))], first.reply],
    [[user("Agent instructions"), user(wrapped(first.prompt))], first.reply],
    [[
      { role: "system", content: "Installed harness system instructions." },
      user("Agent instructions"),
      user(wrapped(first.prompt)),
      assistant(wrapped(first.reply)),
      { role: "tool", content: "tool output" },
      user(wrapped(second.prompt)),
    ], second.reply],
    [[user(rebuiltHistoryPrompt(completed, second.prompt))], second.reply],
    [[
      { role: "system", content: "Installed harness system instructions." },
      user(rebuiltHistoryPrompt(completed, wrapped(second.prompt))),
    ], second.reply],
    [[user(`${instructionPrefix}${rebuiltHistoryPrompt(interrupted, wrapped(second.prompt))}${instructionSuffix}`)], second.reply],
    [[user(`instructions: ${harnessFixtureCancellation.prompt}\n${rebuiltHistoryPrompt(interrupted, second.prompt)}`)], second.reply],
    [[user(rebuiltHistoryPrompt([
      ...completed,
      { role: "user", text: harnessFixtureCancellation.prompt },
      { role: "user", text: "Another interrupted input." },
    ], second.prompt))], second.reply],
    [[user(rebuiltHistoryPrompt(completed, second.prompt, "Prior persisted conversation:"))], second.reply],
    [[user(first.prompt), assistant(first.reply), user(rebuiltHistoryPrompt(completed, wrapped(second.prompt)))], second.reply],
    [[
      user([{ type: "text", text: first.prompt }]),
      assistant([{ type: "text", text: first.reply }]),
      user([{ type: "text", text: second.prompt }]),
    ], second.reply],
    [[user([{ type: "text", text: rebuilt.slice(0, splitAt) }, { type: "text", text: rebuilt.slice(splitAt) }])], second.reply],
  ]
  for (const [messages, reply] of valid) await completedReply(messages, reply)
  const validHistory = rebuiltHistoryPrompt(completed, second.prompt)
  const invalid = [
    [user(rebuiltHistoryPrompt([completed[0]], second.prompt))],
    [user(rebuiltHistoryPrompt([{ role: "user", text: first.prompt }, { role: "user", text: first.reply }], second.prompt))],
    [user(rebuiltHistoryPrompt([{ role: "assistant", text: first.reply }, { role: "user", text: first.prompt }], second.prompt))],
    [user(rebuiltHistoryPrompt([{ role: "user", text: first.prompt }, { role: "assistant", text: "Wrong reply" }], second.prompt))],
    [user(rebuiltHistoryPrompt([{ role: "user", text: wrapped(first.prompt) }, completed[1]], second.prompt))],
    [user(rebuiltHistoryPrompt([completed[0], { role: "assistant", text: wrapped(first.reply) }], second.prompt))],
    [user(validHistory.replace(JSON.stringify(completed[0]), '{"role":"user","text":'))],
    [user(rebuiltHistoryPrompt([{ role: "user", text: first.prompt }, { role: "system", text: first.reply }], second.prompt))],
    [user(`${first.prompt}\n${first.reply}`), user(second.prompt)],
    [user(first.prompt), user(first.reply), user(second.prompt)],
    [user(first.prompt), { role: "unknown", content: "wrapper" }, user(second.prompt)],
    [assistant(first.reply), user(first.prompt), user(second.prompt)],
    [user(first.prompt), assistant("Wrong reply"), user(second.prompt)],
    [user(first.prompt), assistant(first.reply), user("Unexpected current question.")],
  ]
  for (const messages of invalid) {
    const response = await request(messages)
    assert.equal(response.status, 400, JSON.stringify(messages))
    await response.arrayBuffer()
  }
})

test("the model fixture holds a partial reply open until the client cancels", { timeout: 5000 }, async t => {
  const cases = [
    {
      followUp: [user(first.prompt), assistant(first.reply), user(harnessFixtureCancellation.prompt), user(second.prompt)],
      cancel: [user(first.prompt), assistant(first.reply), user("Start the installation cancellation check.")],
    },
    {
      followUp: [user(rebuiltHistoryPrompt(interrupted, wrapped(second.prompt)))],
      cancel: [user(`${instructionPrefix}${rebuiltHistoryPrompt(completed, wrapped(harnessFixtureCancellation.prompt))}${instructionSuffix}`)],
    },
  ]
  for (const { followUp, cancel } of cases) {
    let cancelledCount = 0
    const cancelled = Promise.withResolvers()
    const request = await harnessModelRequest(t, {
      onCancellation: () => {
        cancelledCount += 1
        cancelled.resolve()
      },
    })
    const followUpResponse = await request(followUp)
    assert.equal(followUpResponse.status, 200)
    const followBody = await followUpResponse.text()
    assert.ok(followBody.includes(second.reply))
    assert.ok(followBody.includes("data: [DONE]"))
    assert.ok(!followBody.includes(harnessFixtureCancellation.partial))
    assert.equal(cancelledCount, 0)
    const abort = new AbortController()
    const response = await request(cancel, { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(4000)]) })
    assert.equal(response.status, 200)
    const reader = response.body.getReader()
    try {
      let data = ""
      while (!data.includes("Streaming before cancellation.")) {
        const { value, done } = await reader.read()
        assert.equal(done, false)
        data += new TextDecoder().decode(value)
      }
      assert.doesNotMatch(data, /finish_reason":"stop"|\[DONE\]/u)
      abort.abort()
      await cancelled.promise
      assert.equal(cancelledCount, 1)
    } finally {
      abort.abort()
      reader.releaseLock()
    }
  }
})

test("installation accepts only a canonical administrator UUID and never reports the raw response", () => {
  const id = "258d01b5-6316-4ad3-b920-4edc718975a3"
  assert.equal(administratorId({ user: { id } }), id)
  for (const invalid of [null, {}, { user: null }, ...[null, 17, [id], "", id + "\n", id + " ", "--version", "-".repeat(36), "private-value"].map(id => ({ user: { id } }))]) {
    assert.throws(() => administratorId(invalid), { message: "Invalid administrator identity" })
  }
})

test("smoke commands remove every installation Agent selector from child environments", async t => {
  const previous = {
    LINKSENSE_AI_HARNESS: process.env.LINKSENSE_AI_HARNESS,
    LINKSENSE_INSTALLED_AI_HARNESS: process.env.LINKSENSE_INSTALLED_AI_HARNESS,
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  process.env.LINKSENSE_AI_HARNESS = "pi"
  process.env.LINKSENSE_INSTALLED_AI_HARNESS = "claude"
  const probe = ["-c", 'printf "%s:%s" "${LINKSENSE_AI_HARNESS-unset}" "${LINKSENSE_INSTALLED_AI_HARNESS-unset}"']
  const install = await runSmokeCommand("sh", probe, {
    env: { LINKSENSE_AI_HARNESS: "dsh", LINKSENSE_INSTALLED_AI_HARNESS: "ai-sdk" },
  })
  assert.equal(install.stdout, "unset:unset")
})

test("release smoke blocks update checks and rejects statistics volumes on API replicas", async () => {
  const command = await runSmokeCommand("sh", ["-ec", 'echo "$LINKSENSE_UPDATE_CHECK_DISABLED:${LINKSENSE_TELEMETRY_DISABLED-unset}"'], {
    env: { NODE_ENV: "production", LINKSENSE_TELEMETRY_DISABLED: "false", LINKSENSE_TELEMETRY_HOST_OS: "macos" },
  })
  assert.equal(command.stdout.trim(), "true:unset")
  const api = {
    Config: { Labels: { "com.docker.compose.service": "api" }, Env: [
      "LINKSENSE_UPDATE_CHECK_DISABLED=true",
    ] },
    Mounts: [],
  }
  verifyTelemetryIsolation([api, structuredClone(api)])
  assert.throws(() => verifyTelemetryIsolation([{ ...api, Mounts: [{ Name: "linksense-telemetry", Destination: "/srv/linksense/telemetry" }] }]), /volume/iu)
  const second = structuredClone(api)
  second.Config.Env.push("LINKSENSE_TELEMETRY_DISABLED=true")
  assert.throws(() => verifyTelemetryIsolation([second]), /Obsolete/u)
  second.Config.Env = ["LINKSENSE_TELEMETRY_DISABLED=false"]
  assert.throws(() => verifyTelemetryIsolation([api, second]), /Obsolete/u)
  second.Config.Env.shift()
  assert.throws(() => verifyTelemetryIsolation([api, second]), /update check/iu)
  verifyTelemetryIsolation([second], { legacy: true })
  second.Config.Env.push("LINKSENSE_UPDATE_CHECK_DISABLED=false")
  assert.throws(() => verifyTelemetryIsolation([second], { legacy: true }), /update check/iu)
  assert.throws(() => verifyTelemetryIsolation([api, second]), /update check/iu)
})

test("the smoke process uses a fixed relative entry even with spaces and shell metacharacters in the checkout path", async t => {
  const directory = mkdtempSync(path.join(tmpdir(), "linksense shell $()-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(path.join(directory, "entry.sh"), 'printf "%s" "$1"\n')
  const result = await runSmokeCommand("sh", ["./entry.sh", "fixture value"], { cwd: directory })
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stdout, "fixture value")
})

test("the manager smoke invokes the binary with explicit actions and consumes only complete JSON streams", async t => {
  const directory = mkdtempSync(path.join(tmpdir(), "linksense-manager-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const manager = path.join(directory, "manager")
  writeFileSync(manager, `#!/bin/sh
set -eu
test "$*" = "$EXPECTED"
printf '%s\\n' "$EVENTS"
`, { mode: 0o700 })
  const run = async (command, args, options) => {
    const result = await runSmokeCommand(command, args, options)
    assert.equal(result.code, 0)
    return result.stdout.trim()
  }
  for (const [action, args] of [["install", "--yes install full"], ["repair", "--yes repair"], ["upgrade", "--yes upgrade"], ["status", "status"], ["plan", "plan full"], ["check-convert", "check-convert full"], ["convert", "--yes convert full"], ["resume", "--yes resume"]]) {
    const events = [{ type: "start" }, { type: "finish", exit_code: 0 }].map(value => ({ action, elapsed_ms: 0, ...value }))
    const lines = events.map(value => JSON.stringify(value))
    const check = output => runManager(run, manager, action, "full", { EXPECTED: "--json " + args, EVENTS: output })
    assert.deepEqual(await check(lines.join("\n")), events)
    for (const invalid of ["", lines[0], lines[1], `untrusted-output\n${lines[1]}`, [lines[0], lines[1].replace(action, "wrong")].join("\n"),
      [lines[0], lines[1].replace('"exit_code":0', '"exit_code":1')].join("\n"),
      [lines[0], lines[0].replace('"start"', '"failure"'), lines[1]].join("\n")]) {
      await assert.rejects(check(invalid), error => !error.message.includes("untrusted-output"))
    }
  }
})

test("manager network diagnostics require all four checks even when the process reports success", async () => {
  const probes = ["terminal", "docker", "credentials", "pull"].map(code => ({ type: "network", code, source: "pass" }))
  const check = events => runManager(async (_, args) => {
    assert.deepEqual(args, ["--json", "--yes", "network"])
    return [{ type: "start" }, ...events, { type: "finish", exit_code: 0 }]
      .map(event => JSON.stringify({ action: "network", elapsed_ms: 0, ...event })).join("\n")
  }, "manager", "network", "full", {})
  await check(probes)
  for (const probe of probes) {
    await assert.rejects(check(probes.filter(event => event !== probe)), /network checks/u)
    await assert.rejects(check(probes.map(event => event === probe ? { ...event, source: "fail" } : event)), /network checks/u)
  }
  await assert.rejects(check([...probes, probes[0]]), /network checks/u)
  await assert.rejects(check([...probes.slice(0, -1), { ...probes[3], code: "untrusted-output" }]),
    error => error.message.includes("network checks") && !error.message.includes("untrusted-output"))
})

test("manager diagnostics require one archive and keep the installation path out of successful reports", async () => {
  const archive = { type: "archive", archive: "/private/diagnostics/linksense-diagnostics-20261217T081522Z-347.tar.gz" }
  const check = events => runManager(async (_, args, options) => {
    assert.deepEqual(args, ["--json", "--yes", "diagnose"])
    assert.equal(options.quiet, true)
    return [{ type: "start" }, ...events, { type: "finish", exit_code: 0 }]
      .map(event => JSON.stringify({ action: "diagnose", elapsed_ms: 0, ...event })).join("\n")
  }, "manager", "diagnose", "core", {})
  await check([archive])
  await assert.rejects(check([]), /diagnostics archive/u)
  await assert.rejects(check([archive, archive]), /diagnostics archive/u)
})

test("manager interruption waits for a verified image and the process cleanup", async () => {
  const result = await runSmokeCommand(process.execPath, ["-e", `
    process.on("SIGINT", () => { console.log("clean"); process.exitCode = 130; clearInterval(timer) })
    const timer = setInterval(() => {}, 100)
    console.log(JSON.stringify({type:"pull"}))
    setTimeout(() => console.log(JSON.stringify({type:"image"})), 50)
  `], { interruptAfterImage: true, timeout: 2500 })
  assert.equal(result.code, 130)
  assert.match(result.stdout, /"image"\}\nclean\n$/u)
})

test("manager cold install requires all verified images, final stage and real Full capability probe", () => {
  const images = { IMAGE_BUSYBOX: "pinned", IMAGE_DOCLING: "pinned", IMAGE_ELASTICSEARCH: "pinned" }
  const events = [
    { type: "stage", step: 7, total: 7 },
    { type: "image", image: "BUSYBOX", source: "cache" },
    { type: "image", image: "DOCLING", source: "origin" },
    { type: "image", image: "ELASTICSEARCH", source: "origin" },
    { type: "probe", code: "full" },
  ]
  verifyManagerInstall(events, "full", images)
  verifyManagerInstall(events.slice(0, 2), "core", images)
  for (const event of events) assert.throws(() => verifyManagerInstall(events.filter(value => value !== event), "full", images))
  assert.throws(() => verifyManagerInstall([...events, events[1]], "full", images))
  assert.throws(() => verifyManagerInstall([...events.slice(0, -1), { type: "probe", code: "started" }], "full", images))
})

test("cold install peaks count the largest drop in each available resource, including transient pressure", () => {
  const initial = { availableKiB: 8000, diskKiB: 20000, inodes: 500 }
  assert.deepEqual(resourcePeaks([initial, { availableKiB: 4000, diskKiB: 15000, inodes: 510 },
    { availableKiB: 8500, diskKiB: 12000, inodes: 150 }, initial]), {
    samples: 4, memoryKiB: 4000, diskKiB: 8000, inodes: 350,
  })
  assert.deepEqual(resourcePeaks([initial, { ...initial, availableKiB: 8100 }]), {
    samples: 2, memoryKiB: 0, diskKiB: 0, inodes: 0,
  })
})

test("CPU compatibility warnings stay out of machine-readable installation status", async () => {
  const result = await runSmokeCommand("sh", ["-ec", `
    . ./linksense-host.sh
    host_cpu_mode
    printf '%s\\n' '{"version":"v0.3.16","edition":"core","ready":true,"pending":false}'
  `], { cwd: path.resolve(import.meta.dirname, "../deploy/release"), env: { LINKSENSE_CLI_LANGUAGE: "zh-CN", LINKSENSE_CPU_QUOTA_MODE: "compatible" } })
  assert.equal(result.code, 0)
  verifyReadyStatus(JSON.parse(result.stdout), "core", "v0.3.16")
  assert.match(result.stderr, /CPU 兼容模式/u)
  const malformed = await runSmokeCommand("sh", ["-c", "echo broken; echo '{}' >&2; exit 7"])
  assert.equal(malformed.code, 7)
  assert.throws(() => JSON.parse(malformed.stdout))
})

test("only a completed install at or below the edition deadline meets the budget", () => {
  for (const [edition, limitMs] of [["core", 300_000], ["full", 600_000]]) {
    assert.deepEqual(installationBudget(edition, limitMs), { elapsedMs: limitMs, limitMs, passed: true })
    assert.equal(installationBudget(edition, limitMs + 0.1).passed, false)
    assert.throws(() => installationBudget(edition, -1))
  }
  assert.throws(() => installationBudget("unknown", 1))
})

test("published assets must report the exact ready instance through the manager", () => {
  const status = { type: "status", code: "ready", version: "v0.3.16", edition: "full", port: 18081 }
  const check = events => verifyManagerReady(events, "full", "v0.3.16", 18081)
  check([{ type: "start" }, status, { type: "finish" }])
  for (const changes of [{ code: "pending" }, { code: "unavailable" }, { code: undefined }, { edition: "core" }, { version: "v0.3.15" }, { port: 18082 }]) {
    assert.throws(() => check([{ ...status, ...changes }]))
  }
  assert.throws(() => check([]))
  assert.throws(() => check([status, status]))
})

test("a successful command cannot pass by converging later or reporting another installation", () => {
  const status = { version: "v0.3.16", edition: "full", ready: true, pending: false }
  const check = changes => verifyReadyStatus({ ...status, ...changes }, "full", "v0.3.16")
  check({})
  for (const changes of [{ ready: false }, { pending: true }, { pending: undefined }, { ready: "true" }, { version: "v0.3.15" }, { edition: "core" }]) {
    assert.throws(() => check(changes))
  }
})

test("installation HTTPS uses the distribution's available CA bundle and fails closed when none exists", async t => {
  const directory = mkdtempSync(path.join(tmpdir(), "linksense-ca-bundle-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const absent = path.join(directory, "debian-ca-certificates.crt")
  const rpm = path.join(directory, "rpm-ca-bundle.crt")
  writeFileSync(rpm, "trusted-rpm-certificate\n")
  assert.equal((await readSystemCaBundle([absent, rpm])).toString(), "trusted-rpm-certificate\n")
  await assert.rejects(readSystemCaBundle([absent]), /No system CA bundle/u)
  await assert.rejects(readSystemCaBundle([directory, rpm]), { code: "EISDIR" })
})

test("installation accounts use random passwords compatible with previous releases limited to 16 characters", () => {
  const passwords = Array.from({ length: 20 }, verificationPassword)
  assert.equal(new Set(passwords).size, passwords.length)
  for (const password of passwords) {
    assert.ok(password.length >= 8 && password.length <= 16)
    for (const required of [/[A-Z]/u, /[a-z]/u, /[0-9]/u, /[!@#$%^&*]/u]) assert.match(password, required)
  }
})

for (const [tokenizerStep, earlyPublication] of [
  ["prepare_tokenizer", false],
  ["publish_tokenizer", false],
  ["publish_tokenizer", true],
]) {
  test(`the published-version fixture preserves Docker identity and ${earlyPublication ? "early" : "late"} startup order with ${tokenizerStep}`, t => {
    const directory = mkdtempSync(path.join(tmpdir(), "linksense-published-fixture-"))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    const operations = ["fetch_manifest", "fetch_release_resources", "write_env", "write_pending_state", "load_runtime_env", "install_resources", "pull_images", ...(earlyPublication ? [tokenizerStep, "create_install_volumes"] : ["create_install_volumes", tokenizerStep]), "start_stack", "activate_management_cli", "write_success_state"]
    const source = `set -eu
release_base() { printf 'https://fixture.example'; }
${operations.map(name => `${name}() {\n  printf '${name}\\n'; ${name === "write_pending_state" ? "STATE_STARTED_AT=fixture-started;" : name === "load_runtime_env" ? 'test "$docker_platform" = linux-arm64; test "$docker_endpoint" = unix:///var/run/docker.sock;' : name === "write_success_state" ? 'test "$1" = fixture-started;' : name === "pull_images" && earlyPublication ? tokenizerStep : ""}\n}`).join("\n")}
install_action() {
  pull_images
  create_install_volumes
${earlyPublication ? "" : `  ${tokenizerStep}\n`}  start_stack
}
log_stage "Stage 1: run the read-only host preflight."
exit 77
`
    const result = spawnSync("sh", ["-c", publishedInstallationFixture(source)], { encoding: "utf8", env: { ...process.env, TMPDIR: directory, INSTALL_DIR: path.join(directory, "installation"), LINKSENSE_PLATFORM: "linux-arm64", LINKSENSE_DOCKER_SOCKET_SOURCE: "/var/run/docker.sock" } })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.stdout.trim().split("\n"), operations)
    assert.throws(() => publishedInstallationFixture("unsupported installer"), /Unsupported/u)
  })
}

test("the installation gate refuses any existing container, volume, or custom network", () => {
  const clean = { containers: "", volumes: "", networks: "bridge\nhost\nnone\n" }
  assert.doesNotThrow(() => assertCleanDaemon(clean))
  for (const occupied of [{ containers: "business-api" }, { volumes: "customer-data" }, { networks: "bridge\ncustomer-network" }]) {
    assert.throws(() => assertCleanDaemon({ ...clean, ...occupied }), /disposable|existing/u)
  }
})

test("environment parsing preserves complete values without executing shell expressions", () => {
  assert.equal(parseEnvironment("# metadata\nPASSWORD=abc==\nCOMMAND=$(touch unexpected)\n").PASSWORD, "abc==")
  assert.equal(parseEnvironment("COMMAND=$(touch unexpected)\n").COMMAND, "$(touch unexpected)")
  for (const invalid of ["KEY=a\nKEY=b\n", "not an assignment\n", "KEY=value\rinjected"]) assert.throws(() => parseEnvironment(invalid))
})

test("installation timing files require a stable action, version, and stage list", () => {
  const valid = [
    "TIMINGS_FORMAT=1",
    "TIMINGS_ACTION=install",
    "TIMINGS_EDITION=core",
    "TIMINGS_RELEASE_VERSION=v0.3.14",
    "TIMINGS_TOTAL_SECONDS=803",
    "TIMINGS_STAGE_1_NAME=Stage 1: preflight",
    "TIMINGS_STAGE_1_SECONDS=11",
    "TIMINGS_STAGE_2_NAME=Stage 2: pull",
    "TIMINGS_STAGE_2_SECONDS=792",
    "TIMINGS_STAGE_COUNT=2",
    "",
  ].join("\n")
  const timings = parseInstallTimings(valid, "install")
  assert.equal(timings.TIMINGS_STAGE_2_SECONDS, "792")
  assert.throws(() => parseInstallTimings(valid, "repair"))
  assert.throws(() => parseInstallTimings(valid.replace("TIMINGS_STAGE_COUNT=2", "TIMINGS_STAGE_COUNT=3"), "install"))
  assert.throws(() => parseInstallTimings(valid.replace("TIMINGS_RELEASE_VERSION=v0.3.14", "TIMINGS_RELEASE_VERSION=latest"), "install"))
})

test("logs redact credentials, credential-bearing URLs, and bearer tokens", () => {
  const password = "generated-test-password"
  const connection = `postgresql://user:${password}@postgres/linksense`
  const redacted = redactOutput(`${connection}\n${password}\nBearer fixture-token\nnormal status`, [password, connection])
  assert.equal(redacted, "[REDACTED]\n[REDACTED]\nBearer [REDACTED]\nnormal status")
})

test("repair and upgrade verification reject changed secrets or replaced persistent volumes without disclosing values", () => {
  const snapshot = { installedAt: "2026-10-01T00:00:00Z", secrets: { SECRET: "private-value" }, resources: { LINKSENSE_WORKER_MEMORY_MB: "6144" }, volumes: [{ Name: "data", CreatedAt: "original" }] }
  assert.doesNotThrow(() => assertPreserved(snapshot, structuredClone(snapshot)))
  for (const changed of [{ installedAt: "another-time" }, { secrets: { SECRET: "different-value" } }, { resources: { LINKSENSE_WORKER_MEMORY_MB: "4096" } }, { volumes: [{ Name: "data", CreatedAt: "replacement" }] }]) {
    assert.throws(() => assertPreserved(snapshot, { ...snapshot, ...changed }), error => !error.message.includes("private-value") && !error.message.includes("different-value"))
  }
})

test("a zero-exit runtime process requires both the administrator identity and the exact completion marker", () => {
  const id = "258d01b5-6316-4ad3-b920-4edc718975a3"
  const identity = "Administrator SHA256 " + createHash("sha256").update(id).digest("hex")
  const marker = "Installed runtime persistence probe passed."
  assert.doesNotThrow(() => requireProbeCompletion(identity + "\n" + marker + "\n", id))
  for (const output of ["", "processing", `not ${marker}`, identity, marker, `${identity}\nnot ${marker}`, `${identity}x\n${marker}`, `${identity}\n${identity}\n${marker}`]) {
    assert.throws(() => requireProbeCompletion(output, id), error => !error.message.includes(id) && !error.message.includes(identity))
  }
})

for (const edition of ["core", "full"]) {
  test(`${edition} checks every service and requires initialization containers to finish successfully`, () => {
    const roles = { api: "LINKSENSE_API", web: "LINKSENSE_WEB", runner: "LINKSENSE_RUNNER", postgres: "POSTGRES", redis: "REDIS", minio: "MINIO", gateway: "GATEWAY", migrate: "LINKSENSE_MIGRATE", "worker-image": "LINKSENSE_WORKER", "user-data-init": "BUSYBOX", "minio-init": "MINIO_CLIENT", ...(edition === "full" ? { elasticsearch: "ELASTICSEARCH", "elasticsearch-init": "ELASTICSEARCH", "docling-api": "DOCLING", "docling-worker": "DOCLING" } : {}) }
    const manifest = Object.fromEntries(Object.values(roles).map(role => [`IMAGE_${role}`, `registry.example/${role.toLowerCase()}@sha256:${"a".repeat(64)}`]))
    const containers = Object.entries(roles).map(([service, role]) => ({
      Config: { Labels: { "com.docker.compose.service": service }, Image: manifest[`IMAGE_${role}`] },
      State: { Status: ["migrate", "worker-image", "user-data-init", "minio-init", "elasticsearch-init"].includes(service) ? "exited" : "running", ExitCode: 0 },
    }))
    assert.doesNotThrow(() => verifyInstalledContainers(containers, manifest, edition))
    assert.throws(() => verifyInstalledContainers(containers.slice(1), manifest, edition), /services/u)
    for (const [service, field, value] of [["user-data-init", "ExitCode", 1], ["migrate", "Status", "running"], ["api", "Status", "exited"], ["api", "Health", { Status: "unhealthy" }]]) {
      const changed = structuredClone(containers)
      changed.find(container => container.Config.Labels["com.docker.compose.service"] === service).State[field] = value
      assert.throws(() => verifyInstalledContainers(changed, manifest, edition))
    }
    const changed = structuredClone(containers)
    changed[0].Config.Image = "registry.example/unverified:latest"
    assert.throws(() => verifyInstalledContainers(changed, manifest, edition), /image/u)

    const selected = edition === "core" ? "pi" : "dsh"
    assert.doesNotThrow(() => verifyInstalledContainers(containers, manifest, edition, selected))
    for (const [service, value] of [["api", "pi"], ["runner", "codex"]]) {
      const misconfigured = structuredClone(containers)
      misconfigured.find(container => container.Config.Labels["com.docker.compose.service"] === service)
        .Config.Env = [`LINKSENSE_AI_HARNESS=${value}`]
      assert.throws(() => verifyInstalledContainers(misconfigured, manifest, edition, selected), /agent runtime/u)
    }

    const supportingRelease = { ...manifest, RESOURCE_AI_HARNESS_FORMAT: "1" }
    const legacyContainers = structuredClone(containers)
    for (const service of ["api", "runner"]) {
      legacyContainers.find(container => container.Config.Labels["com.docker.compose.service"] === service)
        .Config.Env = [`LINKSENSE_AI_HARNESS=${selected}`]
    }
    assert.doesNotThrow(() => verifyInstalledContainers(legacyContainers, supportingRelease, edition, selected))
    assert.throws(() => verifyInstalledContainers(containers, supportingRelease, edition, selected), /agent runtime/u)
  })
}

test("installed container resource verification rejects changed memory, Node heaps and CPU policy", () => {
  const env = { LINKSENSE_API_MEMORY_MB: "2048", LINKSENSE_API_NODE_OPTIONS: "--max-old-space-size=1536", LINKSENSE_RUNNER_MEMORY_MB: "512", LINKSENSE_RUNNER_NODE_OPTIONS: "--max-old-space-size=256", LINKSENSE_CPU_QUOTA_MODE: "compatible", LINKSENSE_DOCLING_WORKER_CPUS: "0", LINKSENSE_ELASTICSEARCH_MEMORY_MB: "2048" }
  const container = (service, memory, environment, cpus = 0) => ({ Config: { Labels: { "com.docker.compose.service": service }, Env: environment }, HostConfig: { Memory: memory * 1024 ** 2, NanoCpus: cpus } })
  const containers = [container("api", 2048, ["NODE_OPTIONS=--max-old-space-size=1536"]), container("runner", 512, ["NODE_OPTIONS=--max-old-space-size=256", "LINKSENSE_CPU_QUOTA_MODE=compatible"]), container("docling-worker", 8192, [], 0), container("elasticsearch", 2048, [])]
  assert.doesNotThrow(() => verifyInstalledResources(containers, env))
  for (const [index, changed] of [[0, { HostConfig: { Memory: 0 } }], [0, { Config: { ...containers[0].Config, Env: ["NODE_OPTIONS=--max-old-space-size=2048"] } }], [1, { Config: { ...containers[1].Config, Env: ["NODE_OPTIONS=--max-old-space-size=256", "LINKSENSE_CPU_QUOTA_MODE=strict"] } }], [2, { HostConfig: { Memory: 0, NanoCpus: 0 } }], [2, { HostConfig: { NanoCpus: 4e9 } }], [3, { HostConfig: { Memory: 0 } }]]) {
    const different = structuredClone(containers)
    different[index] = { ...different[index], ...changed }
    assert.throws(() => verifyInstalledResources(different, env))
  }
})
