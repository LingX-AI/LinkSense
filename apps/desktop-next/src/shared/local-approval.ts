import { z } from 'zod'

export type LocalApprovalKind = 'permission' | 'elicitation'

/** Outcome of handing a renderer's local approval decision back to the core process. */
export const approvalDeliverySchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), reason: z.enum(['closed', 'unavailable']) }),
])
export type ApprovalDelivery = z.infer<typeof approvalDeliverySchema>

const formValue = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])
const elicitationResult = z.discriminatedUnion('action', [
  z.object({ action: z.literal('accept'), content: z.record(z.string(), formValue).optional() }),
  z.object({ action: z.literal('decline') }),
  z.object({ action: z.literal('cancel') }),
])

export const approvalResponseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('permission'), key: z.string().min(1),
    result: z.object({ option_id: z.string().min(1).nullable() }) }),
  z.object({ kind: z.literal('elicitation'), key: z.string().min(1), result: elicitationResult }),
])

export type ApprovalResponsePayload = z.infer<typeof approvalResponseSchema>
