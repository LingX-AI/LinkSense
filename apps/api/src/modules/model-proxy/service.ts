import { addAbortListener } from "node:events"

import {
  CONTEXT_LENGTH_EXCEEDED,
  isContextLengthExceededError,
  modelGatewayFailureCode,
  nativeProviderFailureCode,
  type ModelServiceProvider,
} from "@linksense/shared"
import { createParser, type EventSourceMessage } from "eventsource-parser"
import { z } from "zod"

import { AppError } from "../../lib/errors.js"

const responseLimit = 32 * 1024 * 1024
const objectSchema = z.record(z.string(), z.unknown())

export function isOfficialChatStreamUsageEndpoint(
  provider: ModelServiceProvider,
  url: URL,
): boolean {
  switch (provider) {
    case "openai":
      return (
        url.hostname === "api.openai.com" &&
        url.pathname.replace(/\/+$/u, "") === "/v1"
      )
    case "azure_openai":
      return (
        (url.hostname.endsWith(".openai.azure.com") ||
          url.hostname.endsWith(".cognitiveservices.azure.com")) &&
        url.pathname.includes("/openai")
      )
    case "deepseek":
      return url.hostname === "api.deepseek.com"
    case "google":
      return (
        url.hostname === "generativelanguage.googleapis.com" &&
        url.pathname.includes("/openai")
      )
    case "alibaba":
      return (
        url.hostname === "dashscope.aliyuncs.com" &&
        url.pathname.includes("/compatible-mode")
      )
    case "anthropic":
      return (
        url.hostname === "api.anthropic.com" &&
        url.pathname.startsWith("/v1")
      )
    default:
      return false
  }
}

export async function redactProviderError(
  upstream: Response,
  signal: AbortSignal,
): Promise<{ ok: false; status: number; code: string }> {
  const status =
    upstream.status >= 400 && upstream.status <= 599 ? upstream.status : 502
  if (status === upstream.status && upstream.body) {
    try {
      const payload: unknown = JSON.parse(
        await readText(upstream.body, signal, 64 * 1024),
      )
      const code = isContextLengthExceededError(payload, status)
        ? CONTEXT_LENGTH_EXCEEDED
        : nativeProviderFailureCode(payload)
      if (code) return { ok: false, status, code }
    } catch {
      signal.throwIfAborted()
    }
  } else {
    void upstream.body?.cancel().catch(() => undefined)
  }
  return { ok: false, status, code: modelGatewayFailureCode(status) }
}

export async function withinModelDeadline<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  let stop: Disposable | undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    stop = addAbortListener(signal, () =>
      reject(new AppError("RUNNER_UNAVAILABLE")),
    )
  })
  try {
    return await Promise.race([work, aborted])
  } finally {
    stop?.[Symbol.dispose]()
  }
}

export async function readText(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  limit = responseLimit,
  idleTimeoutMs?: number,
): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of boundedStream(
    body,
    signal,
    limit,
    idleTimeoutMs,
  )) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString("utf8")
}

export async function* providerEvents(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  idleTimeoutMs?: number,
): AsyncGenerator<EventSourceMessage> {
  const decoder = new TextDecoder()
  const frames: EventSourceMessage[] = []
  const parser = createParser({
    maxBufferSize: responseLimit,
    onEvent: (frame) => {
      frames.push(frame)
    },
    onError: (error) => {
      if (error.type === "max-buffer-size-exceeded") {
        throw new AppError("MODEL_PROVIDER_CONNECTION_FAILED")
      }
    },
  })
  for await (const chunk of boundedStream(
    body,
    signal,
    responseLimit,
    idleTimeoutMs,
  )) {
    parser.feed(decoder.decode(chunk, { stream: true }))
    for (const frame of frames) {
      signal.throwIfAborted()
      yield frame
    }
    frames.length = 0
  }
}

export function failedProviderPayload(value: Record<string, unknown>): boolean {
  return (
    value.type === "response.failed" ||
    value.type === "error" ||
    value.type === "response.error" ||
    (value.error !== undefined && value.error !== null)
  )
}

export function parseProviderObject(value: string): Record<string, unknown> {
  try {
    return objectSchema.parse(JSON.parse(value))
  } catch {
    throw new AppError("MODEL_PROVIDER_CONNECTION_FAILED")
  }
}

export function sanitizeFailure(
  value: Record<string, unknown>,
  event?: string,
): Record<string, unknown> {
  const type = typeof value.type === "string" ? value.type : event
  const failed = event === "response.failed" || type === "response.failed"
  const response = objectSchema.safeParse(value.response)
  const payload = response.success ? response.data : value
  if (
    !failed &&
    event !== "error" &&
    type !== "error" &&
    event !== "response.error" &&
    type !== "response.error" &&
    !value.error &&
    !payload.error
  ) {
    return value
  }
  const code = nativeProviderFailureCode(value) ?? "model_provider_error"
  if (failed) {
    return {
      type: "response.failed",
      response: { status: "failed", error: { code } },
    }
  }
  return type
    ? { type: "error", code, error: { code } }
    : { error: { code } }
}

async function* boundedStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  limit = responseLimit,
  idleTimeoutMs?: number,
): AsyncGenerator<Buffer> {
  const reader = body.getReader()
  const cancellation = () => {
    void reader.cancel().catch(() => undefined)
  }
  signal.addEventListener("abort", cancellation, { once: true })
  let bytes = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const readSignal =
        idleTimeoutMs === undefined
          ? signal
          : AbortSignal.any([signal, AbortSignal.timeout(idleTimeoutMs)])
      const part = await withinModelDeadline(reader.read(), readSignal)
      signal.throwIfAborted()
      if (part.done) return
      bytes += part.value.byteLength
      if (bytes > limit) {
        throw new AppError("MODEL_PROVIDER_CONNECTION_FAILED")
      }
      yield Buffer.from(part.value)
    }
  } finally {
    signal.removeEventListener("abort", cancellation)
    cancellation()
    reader.releaseLock()
  }
}
