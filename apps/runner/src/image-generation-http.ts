import { Agent } from "undici"

import { imageGenerationErrorFromTransport } from "./image-generation-error.js"

export const imageGenerationInternalPath = "/internal/image-generation/generate"

// All three hops supply a bounded AbortSignal. Undici's 300s header/body
// timers would otherwise cut off an edit before its inference deadline.
const dispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 })

export function imageGenerationTransport(signal: AbortSignal): { signal: AbortSignal; dispatcher: Agent } {
  signal.throwIfAborted()
  return { signal, dispatcher }
}

export async function readImageGenerationResponse(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch (error) {
    throw imageGenerationErrorFromTransport(error)
  }
}
