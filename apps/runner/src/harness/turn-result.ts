import {
  AI_HARNESS_NO_OUTPUT,
  AI_HARNESS_OUTPUT_LIMIT,
  AI_HARNESS_TURN_FAILED,
  harnessFinishReasonSchema,
  harnessLimitReasonSchema,
  type HarnessFinishReason,
} from "@linksense/shared";

export type HarnessTurnResult = {
  status: "completed" | "failed";
  reason: HarnessFinishReason;
  resumeUnavailable?: true;
  failure?: typeof AI_HARNESS_NO_OUTPUT | typeof AI_HARNESS_OUTPUT_LIMIT | typeof AI_HARNESS_TURN_FAILED;
};

/** Only signal a change in the provider limit, never a new prompt.
 * Codex and Claude can close their stream with an SDK error instead of
 * returning a length finish. A later request can recover before settlement. */
export function childModelObserver(notify?: (active: boolean) => Promise<void>) {
  let latest: HarnessFinishReason | undefined;
  return {
    get latest() { return latest; },
    async record(reason: HarnessFinishReason): Promise<void> {
      const previous = latest;
      latest = reason;
      if (!notify || previous === reason) return;
      const active = harnessLimitReasonSchema.safeParse(reason).success;
      if (active !== harnessLimitReasonSchema.safeParse(previous).success) await notify(active);
    },
  };
}

/** A limit on an intermediate request is superseded by a later successful request. */
export function harnessTurnResult(
  finish: unknown,
  raw: unknown,
  lastRequest: HarnessFinishReason | undefined,
  hasText: boolean,
): HarnessTurnResult {
  const native = harnessFinishReasonSchema.safeParse(finish).data ?? "other";
  const limit = harnessLimitReasonSchema.safeParse(raw).data ??
    harnessLimitReasonSchema.safeParse(native).data ?? harnessLimitReasonSchema.safeParse(lastRequest).data;
  if (lastRequest === "content_filter" || native === "content-filter" || native === "content_filter") {
    return { status: "failed", reason: "content_filter", failure: AI_HARNESS_TURN_FAILED };
  }
  if (limit) return { status: "failed", reason: limit, failure: AI_HARNESS_OUTPUT_LIMIT };
  if (native !== "stop" || lastRequest === "incomplete") {
    return { status: "failed", reason: lastRequest === "incomplete" ? lastRequest : native, failure: AI_HARNESS_TURN_FAILED };
  }
  const reason = raw === "end_turn" || raw === "end-turn" || raw === "completed" ? raw : native;
  // File registration is authoritative in the API transaction. A tool call
  // alone does not establish that the user has a downloadable artifact.
  return hasText ? { status: "completed", reason } : { status: "failed", reason, failure: AI_HARNESS_NO_OUTPUT };
}

// An SDK can terminate its stream with an error after the provider has
// already confirmed truncation. Keep the evidence without claiming that an
// unfinished session was saved. Other errors keep their original outcome.
export function failedHarnessLimit(
  finish: unknown, raw: unknown, lastRequest: HarnessFinishReason | undefined,
): HarnessTurnResult | undefined {
  const result = harnessTurnResult(finish, raw, lastRequest, false);
  return result.failure === AI_HARNESS_OUTPUT_LIMIT ? { ...result, resumeUnavailable: true } : undefined;
}

export function reusableTurn(result: HarnessTurnResult | undefined): boolean {
  if (result?.resumeUnavailable) return false;
  return result?.failure === AI_HARNESS_OUTPUT_LIMIT || result?.failure === AI_HARNESS_NO_OUTPUT;
}
