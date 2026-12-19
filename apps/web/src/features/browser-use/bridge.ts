import { z } from "zod"
import { createRandomUuid } from "@/lib/random-uuid"
import {
  browserUsePreviewSchema,
  type browserUsePairingSchema,
} from "@linksense/shared"

const responseSchema = z.object({
  source: z.literal("linksense-extension"),
  id: z.string(),
  result: z.object({
    detected: z.boolean().optional(),
    ok: z.boolean().optional(),
    pairing_mode: z
      .enum([
        "connected",
        "reconnecting",
        "automatic",
        "confirmation",
        "pending",
        "blocked",
      ])
      .optional(),
    preview: browserUsePreviewSchema.optional(),
  }),
})
export function browserExtensionRequest(
  type: "detect" | "pair" | "preview" | "activate" | "open_extensions",
  pairing?: z.infer<typeof browserUsePairingSchema>,
  options?: {
    owner_id?: string
    automatic?: boolean
    resume?: boolean
    conversation_id?: string
    tab_id?: number
    signal?: AbortSignal
  }
): Promise<z.infer<typeof responseSchema>["result"]> {
  if (typeof window === "undefined") {
    return Promise.resolve({ detected: false })
  }
  return new Promise((resolve) => {
    const targetWindow = window
    const targetOrigin = location.origin
    const addMessageListener = targetWindow.addEventListener.bind(targetWindow)
    const removeMessageListener =
      targetWindow.removeEventListener.bind(targetWindow)
    const { signal, ...messageOptions } = options ?? {}
    const id = createRandomUuid()
    let settled = false
    let listening = false
    const finish = (result: z.infer<typeof responseSchema>["result"]) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (listening) removeMessageListener("message", receive)
      signal?.removeEventListener("abort", abort)
      resolve(result)
    }
    const receive = (event: MessageEvent<unknown>) => {
      if (event.source !== targetWindow || event.origin !== targetOrigin) return
      const response = responseSchema.safeParse(event.data)
      if (response.success && response.data.id === id)
        finish(response.data.result)
    }
    const abort = () => finish({ detected: false })
    const timer = setTimeout(
      () => finish({ detected: false }),
      type === "pair" ? 15_000 : type === "activate" ? 5000 : 1500
    )
    if (signal?.aborted) {
      finish({ detected: false })
      return
    }
    signal?.addEventListener("abort", abort, { once: true })
    addMessageListener("message", receive)
    listening = true
    targetWindow.postMessage(
      {
        source: "linksense-web",
        type,
        id,
        ...(pairing ? { pairing } : {}),
        ...messageOptions,
      },
      targetOrigin
    )
  })
}
