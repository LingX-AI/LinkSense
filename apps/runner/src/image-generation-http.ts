import { Agent, fetch as undiciFetch } from "undici"

import { imageGenerationErrorFromTransport } from "./image-generation-error.js"

export const imageGenerationInternalPath = "/internal/image-generation/generate"

// All three hops supply a bounded AbortSignal. Undici's 300s header/body
// timers would otherwise cut off an edit before its inference deadline.
const dispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 })

export type ImageGenerationResponse = Pick<Response, "ok" | "status" | "json" | "arrayBuffer"> & {
  headers: Pick<Headers, "get">
}

export async function fetchImageGeneration(
  url: string | URL,
  init: { method: "POST"; headers: Record<string, string>; body: string; signal: AbortSignal },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<ImageGenerationResponse> {
  init.signal.throwIfAborted()
  // The core registry supplies globalThis.fetch by default. Only the package's
  // fetch can safely dispatch through its Agent across Node/Undici versions.
  const send = fetchImpl === globalThis.fetch ? undiciFetch : fetchImpl
  const options = { ...init, dispatcher }
  return send(url, options)
}

export async function readImageGenerationResponse(response: Pick<Response, "json">): Promise<unknown> {
  try {
    return await response.json()
  } catch (error) {
    throw imageGenerationErrorFromTransport(error)
  }
}
