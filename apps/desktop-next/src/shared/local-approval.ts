import { z } from 'zod'

export type LocalApprovalKind = 'permission' | 'elicitation'

/** Outcome of handing a renderer's local approval decision back to the core process. */
export type ApprovalDelivery =
  | { ok: true }
  | { ok: false; reason: 'closed' | 'unavailable' }

export const approvalResponseSchema = z.object({
  kind: z.enum(['permission', 'elicitation']),
  key: z.string().min(1),
  result: z.unknown(),
})

export type ApprovalResponsePayload = z.infer<typeof approvalResponseSchema>
