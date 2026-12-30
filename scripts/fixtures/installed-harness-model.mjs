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

const historyOpen = "<linksense_conversation_history>"
const historyClose = "</linksense_conversation_history>"
const connectionTestPrompt = "Please reply briefly with OK."
const ignoredRoles = new Set(["system", "developer", "tool"])

function contentText(content) {
  if (typeof content === "string") return content
  assert.ok(Array.isArray(content) && content.length > 0, "Invalid message content")
  return content.map(part => {
    if (typeof part === "string") return part
    assert.ok(part && typeof part === "object" && !Array.isArray(part), "Invalid message content part")
    assert.equal(part.type, "text")
    assert.equal(typeof part.text, "string")
    return part.text
  }).join("")
}

function parseHistory(text) {
  const open = text.indexOf(historyOpen)
  const close = text.indexOf(historyClose)
  if (open === -1 && close === -1) return null
  assert.ok(open >= 0 && close > open, "Invalid conversation history wrapper")
  assert.equal(text.indexOf(historyOpen, open + 1), -1, "Duplicate conversation history wrapper")
  assert.equal(text.indexOf(historyClose, close + 1), -1, "Duplicate conversation history wrapper")
  const lines = text.slice(open + historyOpen.length, close)
    .split(/\r?\n/u).filter(line => line.trim() !== "")
  // The explanatory note is not part of the data contract; entries start at the first JSON line.
  if (lines.length > 0 && !lines[0].trimStart().startsWith("{")) lines.shift()
  assert.ok(lines.length > 0, "Empty conversation history")
  return {
    entries: lines.map(line => {
      const entry = JSON.parse(line)
      assert.ok(entry && typeof entry === "object" && !Array.isArray(entry), "Invalid conversation history entry")
      assert.ok(entry.role === "user" || entry.role === "assistant", "Invalid conversation history role")
      assert.ok(typeof entry.text === "string" && entry.text.trim() !== "", "Invalid conversation history text")
      return { role: entry.role, text: entry.text }
    }),
    current: text.slice(close + historyClose.length),
  }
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
  const hasOrderedExchange = (entries, matches) => {
    const question = entries.findIndex(entry => matches(entry, "user", first.prompt))
    return question >= 0 && entries.slice(question + 1)
      .some(entry => matches(entry, "assistant", first.reply))
  }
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
    const base = { id: "linksense-release-fixture", model, created: 1 }
    if (!stream) {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ ...base, object: "chat.completion", usage,
        choices: [{ index: 0, message: { role: "assistant", content: "Installation check" }, finish_reason: "stop" }] }))
      return
    }
    const connectionTest = messages.length === 1 && messages[0]?.role === "user" &&
      contentText(messages[0]?.content) === connectionTestPrompt
    let cancelling = false
    let text
    if (connectionTest) {
      text = "OK"
    } else {
      const conversation = []
      for (const message of messages) {
        assert.ok(message && typeof message === "object" && !Array.isArray(message), "Invalid message")
        if (ignoredRoles.has(message.role)) continue
        assert.ok(message.role === "user" || message.role === "assistant", "Invalid message role")
        if (message.role === "assistant" && ((Array.isArray(message.tool_calls) && message.tool_calls.length > 0) ||
          message.content == null || (Array.isArray(message.content) && message.content.length === 0))) continue
        const content = contentText(message.content)
        if (message.role === "assistant" && content.trim() === "") continue
        conversation.push({ role: message.role, text: content })
      }
      assert.ok(conversation.length > 0, "Missing user message")
      const current = conversation.at(-1)
      assert.equal(current.role, "user", "Missing current user message")
      const rebuilt = parseHistory(current.text)
      const currentText = rebuilt ? rebuilt.current : current.text
      const cancellingTurn = currentText.includes(harnessFixtureCancellation.prompt)
      const followsUp = !cancellingTurn && currentText.includes(second.prompt)
      if (!cancellingTurn && !followsUp) assert.ok(currentText.includes(first.prompt), "Unexpected model fixture prompt")
      const nativeMatches = (entry, role, expected) => entry.role === role && entry.text.includes(expected)
      const rebuiltMatches = (entry, role, expected) => entry.role === role && entry.text === expected
      if (cancellingTurn || followsUp) {
        const history = rebuilt ? rebuilt.entries : conversation.slice(0, -1)
        assert.ok(hasOrderedExchange(history, rebuilt ? rebuiltMatches : nativeMatches), "Invalid prior conversation history")
      } else if (rebuilt) {
        assert.ok(rebuilt.entries.some(entry => rebuiltMatches(entry, "user", first.prompt)), "Invalid prior conversation history")
      }
      cancelling = cancellingTurn
      text = cancellingTurn ? harnessFixtureCancellation.partial : followsUp ? second.reply : first.reply
    }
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
