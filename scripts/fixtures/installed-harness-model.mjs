import assert from "node:assert/strict"
import { createServer } from "node:http"
import path from "node:path"
import { pathToFileURL } from "node:url"

export const harnessFixtureModel = "linksense-release-fixture"
export const harnessModelReady = "Installed harness model ready."
export const harnessModelCancelled = "Installed harness model request cancelled."
export const harnessFixtureCancellation = {
  prompt: "Start the installation cancellation check.",
  partial: "Streaming before cancellation.",
}

export function harnessFixtureTurns(id) {
  return [
    { prompt: `Remember the installation check ${id}.`, reply: `Remembered ${id}.` },
    { prompt: "Repeat the remembered installation check.", reply: `Resumed ${id}.` },
  ]
}

export function createHarnessModelFixture(id, key, { onCancellation } = {}) {
  assert.match(id, /^[0-9a-f-]{36}$/u)
  assert.match(key, /^[0-9a-f]{64}$/u)
  const [first, second] = harnessFixtureTurns(id)
  const usage = { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 }
  return createServer((request, response) => {
    handle(request, response).catch(() => {
      if (response.headersSent) response.destroy()
      else response.writeHead(400).end()
    })
  })

  async function handle(request, response) {
    if (request.headers.authorization !== `Bearer ${key}`) {
      response.writeHead(401).end()
      return
    }
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end()
      return
    }
    const chunks = []
    let bytes = 0
    for await (const chunk of request) {
      bytes += chunk.length
      assert.ok(bytes <= 1024 * 1024)
      chunks.push(chunk)
    }
    const { model, messages, stream } = JSON.parse(Buffer.concat(chunks))
    assert.equal(model, harnessFixtureModel)
    assert.ok(Array.isArray(messages))
    const has = (role, text) => messages.some(message => message.role === role &&
      (typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? null)).includes(text))
    const base = { id: "linksense-release-fixture", model, created: 1 }
    if (!stream) {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ ...base, object: "chat.completion", usage,
        choices: [{ index: 0, message: { role: "assistant", content: "Installation check" }, finish_reason: "stop" }] }))
      return
    }
    const connectionTest = messages.length === 1 && messages[0]?.role === "user" &&
      messages[0]?.content === "Please reply briefly with OK."
    if (!connectionTest) assert.ok(has("user", first.prompt))
    const latestInput = messages.findLast(message => message.role === "user")
    const matchesLatestInput = text => (typeof latestInput?.content === "string"
      ? latestInput.content : JSON.stringify(latestInput?.content ?? null)).includes(text)
    const followsUp = matchesLatestInput(second.prompt)
    const cancelling = matchesLatestInput(harnessFixtureCancellation.prompt)
    if (followsUp || cancelling) assert.ok(has("assistant", first.reply))
    const text = connectionTest ? "OK" : cancelling ? harnessFixtureCancellation.partial : followsUp ? second.reply : first.reply
    if (cancelling) response.once("close", () => {
      if (!response.writableEnded) onCancellation?.()
    })
    response.writeHead(200, { "content-type": "text/event-stream" })
    const send = (choices, measurement = null) => response.write(`data: ${JSON.stringify({
      ...base, object: "chat.completion.chunk", choices, usage: measurement,
    })}\n\n`)
    send([{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }])
    if (cancelling) return
    send([{ index: 0, delta: {}, finish_reason: "stop" }])
    send([], usage)
    response.end("data: [DONE]\n\n")
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  createHarnessModelFixture(process.env.LINKSENSE_FIXTURE_ID, process.env.LINKSENSE_FIXTURE_KEY, {
    onCancellation: () => console.log(harnessModelCancelled),
  })
    .listen(4000, "0.0.0.0", () => console.log(harnessModelReady))
}
