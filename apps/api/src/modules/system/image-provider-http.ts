import type { ImageGenerationRequest } from "@linksense/shared"
import { Agent } from "undici"

import { AppError } from "../../lib/errors.js"
import { readResponseWithLimit } from "../../lib/safe-http-fetch.js"

export const MAX_PROVIDER_ERROR_BYTES = 64 * 1024

// An edit may not send headers until inference finishes. The shared signal
// bounds both waiting for headers and reading the body, including downloads.
const dispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 })

export class ImageProviderHttp {
  constructor(
    private readonly fetchImpl: typeof fetch,
    readonly signal: AbortSignal,
    private readonly apiKey: string,
    private readonly request: Pick<ImageGenerationRequest, "prompt" | "negative_prompt">,
  ) {}

  async fetch(url: string | URL, init: RequestInit = {}): Promise<Response> {
    this.signal.throwIfAborted()
    const options = { ...init, signal: this.signal, dispatcher }
    return this.fetchImpl(url, options)
  }

  async json(response: Response, byteLimit: number, kind: "result" | "prediction" = "result"): Promise<unknown> {
    if (!response.ok) throw await this.httpError(response)
    const bytes = await readProviderResponse(response, byteLimit)
    let body: unknown
    try {
      body = JSON.parse(new TextDecoder().decode(bytes))
    } catch {
      throw new AppError("IMAGE_GENERATION_OUTPUT_INVALID")
    }
    const record = asObject(body)
    // A failed prediction carries its own status and ID. Other gateways may
    // return a rejection envelope with a successful HTTP status.
    if (kind === "prediction" && (record.status === "failed" || record.status === "canceled")) return body
    if (record.error || record.success === false || record.status === "failed") {
      throw this.rejection(body, response)
    }
    return body
  }

  async httpError(response: Response): Promise<AppError> {
    let body: unknown
    try {
      const text = new TextDecoder().decode(await readProviderResponse(response, MAX_PROVIDER_ERROR_BYTES)).trim()
      if (text.startsWith("{") || text.startsWith("[") || text.startsWith('"')) {
        body = JSON.parse(text)
      } else if (!text.startsWith("<")) {
        body = text
      }
    } catch {
      // Even an unreadable/oversized body still has an HTTP status and request ID.
    }
    return this.rejection(body, response)
  }

  rejection(body: unknown, response?: Response): AppError {
    const record = asObject(body)
    const nested = asObject(record.error)
    const code = firstString(record.code, record.Code, record.error_code, record.name, nested.code, nested.type)
    const message = firstString(
      nested.message, record.message, record.Message, errorDetail(record.errors),
      errorDetail(record.detail), errorDetail(record.error), body, response?.statusText,
    )
    const requestId = firstString(
      record.request_id, record.requestId, record.RequestId, record.id,
      response?.headers.get("x-request-id"), response?.headers.get("x-acs-request-id"),
    )
    const status = response?.status ?? 422
    const retryable = [408, 425, 429].includes(status) || status >= 500
    const sensitive = [this.apiKey, this.request.prompt, this.request.negative_prompt]
    const providerCode = safeIdentifier(code, sensitive)
    const providerRequestId = safeIdentifier(requestId, sensitive)
    const providerMessage = message && redactMessage(message, sensitive)
    const params = {
      ...(providerCode ? { provider_code: providerCode } : {}),
      ...(providerMessage ? { provider_message: providerMessage } : {}),
      ...(providerRequestId ? { provider_request_id: providerRequestId } : {}),
    }
    return new AppError(
      retryable ? "IMAGE_GENERATION_UNAVAILABLE" : "IMAGE_GENERATION_PROVIDER_REJECTED",
      Object.keys(params).length ? params : undefined,
    )
  }
}

export async function readProviderResponse(response: Response, byteLimit: number): Promise<Buffer> {
  if (!response.body) throw new AppError("IMAGE_GENERATION_OUTPUT_INVALID")
  if (Number(response.headers.get("content-length")) > byteLimit) {
    await response.body.cancel().catch(() => {})
    throw new AppError("IMAGE_GENERATION_OUTPUT_INVALID")
  }
  return readResponseWithLimit(response.body, byteLimit, "IMAGE_GENERATION_OUTPUT_INVALID")
}

function safeIdentifier(value: string | undefined, sensitive: (string | undefined)[]): string | undefined {
  if (!value || !/^[\w.:-]{1,240}$/u.test(value) || /^sk-/iu.test(value) ||
    sensitive.some((part) => part && value.includes(part))) return undefined
  return value
}

function redactMessage(message: string, sensitive: (string | undefined)[]): string {
  // Redact before truncating so an echoed credential or data URL cannot leak a prefix.
  for (const part of sensitive) {
    if (part) message = message.replaceAll(part, "[redacted]")
  }
  return message
    .replace(/(?:(?:https?|file):\/\/|data:[^\s,]*;base64,)[^\s"'<>]+/giu, "[redacted]")
    .replace(/(?<![\w/])(?:[a-z]:\\|\/(?:[^\s/]+\/)+)[^\s"'<>]*/giu, "[redacted]")
    .replace(/\b(?:Bearer|Basic)\s+[\w.~+/=-]+|(?<![\w-])Key\s+[\w.~+/=-]{8,}/giu, "[redacted]")
    .replace(/\b(?:authorization|(?:x-)?api[_-]?key|access[_-]?token|token|secret|password)["']?\s*[:=]\s*["']?[^\s"',;]+/giu, "[redacted]")
    .replace(/\bsk-[\w-]+|[A-Za-z0-9+/_-]{64,}={0,2}/gu, "[redacted]")
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .trim().slice(0, 1_000)
}

function errorDetail(value: unknown): string | undefined {
  if (Array.isArray(value)) return value.slice(0, 10).map(detailMessage).filter(Boolean).join("; ")
  return detailMessage(value)
}

function detailMessage(value: unknown): string | undefined {
  const record = asObject(value)
  return firstString(value, record.message, record.msg, record.detail, record.reason, record.title)
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.length <= MAX_PROVIDER_ERROR_BYTES && value.trim()) return value.trim()
  }
  return undefined
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
