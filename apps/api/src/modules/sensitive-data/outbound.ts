import { randomUUID } from "node:crypto"
import {
  defaultProtectionPolicy,
  sensitiveDataContextLimit,
  usesRuleEngine,
  type LocalDisclosure,
  type ProtectionDecision,
  type RunnerPrivacyMaskingCapture,
} from "@linksense/shared"
import { PrivacyMasker } from "@linksense/shared/privacy-masking-engine"
import { AppError } from "../../lib/errors.js"
import { createLogger } from "../../lib/logger.js"
import type { PrivacyMaskingActivityService } from "../privacy-masking/activity.js"
import type { PrivacyMaskingSettingsService } from "../privacy-masking/service.js"
import type { SensitiveDataService } from "./service.js"

type Disclosure = {
  source: keyof LocalDisclosure
  ownerId: string
  conversationId: string
  turnId: string | null
  content: () => string[]
  signal?: AbortSignal | undefined
}

export type ProtectedDisclosure = <T>(input: Disclosure, send: () => Promise<T>) => Promise<T>

// Search and publication do not have a private reply channel for restoration.
// Reject a sensitive payload instead of publishing placeholders or silently
// changing a query the user approved.
export function createProtectedDisclosure(
  sensitive: Pick<SensitiveDataService, "settings" | "allowsDisclosure">,
  rules: Pick<PrivacyMaskingSettingsService, "runtimeForUser">,
  activity: Pick<PrivacyMaskingActivityService, "record">,
): ProtectedDisclosure {
  const logger = createLogger("data-protection")
  return async (input, send) => {
    const settings = await sensitive.settings.read()
    if (!settings.enabled) return send()
    const policy = settings.policy ?? defaultProtectionPolicy
    const requestId = randomUUID()
    const kinds: RunnerPrivacyMaskingCapture["kinds"] = {}
    let personalRevision: number | undefined
    let action: ProtectionDecision["action"] = "blocked"
    let outcome: ProtectionDecision["outcome"] = "not_sent"
    try {
      if (policy.mode !== "local" && policy.outbound === "deny") throw new AppError("DATA_PROTECTION_BLOCKED")
      const parts = policy.mode === "local" ? [] : input.content()
      const context = parts.join("\n")
      if (Buffer.byteLength(context) > sensitiveDataContextLimit) throw new AppError("DATA_PROTECTION_BLOCKED")
      if (usesRuleEngine(policy.mode)) {
        const runtime = await rules.runtimeForUser(input.ownerId, policy, settings.revision)
        if (!runtime) throw new AppError("PRIVACY_MASKING_SETTINGS_UNAVAILABLE")
        personalRevision = runtime.revision
        const masker = new PrivacyMasker(runtime)
        for (const text of parts) {
          for (const hit of masker.maskText(text).hits) {
            kinds[hit.kind] = (kinds[hit.kind] ?? 0) + 1
          }
        }
      }
      if (Object.keys(kinds).length ||
        !await sensitive.allowsDisclosure(input.ownerId, input.conversationId, settings, input.source, context, input.signal)) {
        throw new AppError("DATA_PROTECTION_BLOCKED")
      }
      input.signal?.throwIfAborted()
      action = "forward"
      outcome = "unknown"
      const result = await send()
      outcome = "accepted"
      return result
    } finally {
      try {
        await activity.record({
          request_id: requestId, owner_id: input.ownerId, conversation_id: input.conversationId,
          turn_id: input.turnId, model: input.source, kinds, hints: [], masked_count: 0,
          decision: {
            revision: settings.revision, source: input.source, action, outcome,
            ...(personalRevision !== undefined && { personal_revision: personalRevision }),
          },
          observed_at: new Date().toISOString(),
        })
      } catch {
        // A failed receipt must never cause a second publication.
        logger.warn({ requestId }, "Protection receipt unavailable")
      }
    }
  }
}
