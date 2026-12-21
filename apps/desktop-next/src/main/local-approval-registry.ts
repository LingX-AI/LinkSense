import type { ApprovalDelivery, LocalApprovalKind } from '../shared/local-approval.ts'

type ApprovalResponder = (result: unknown) => void

/**
 * Routes a renderer approval decision to the pending core request it answers.
 * Entries are scoped by kind and request key so a decision cannot reach another
 * task's or agent's request, and stale decisions after a switch are reported closed.
 */
export class LocalApprovalRegistry {
  private entries = new Map<string, ApprovalResponder>()

  register(kind: LocalApprovalKind, key: string, respond: ApprovalResponder): () => void {
    const slot = `${kind}:${key}`
    this.entries.set(slot, respond)
    return () => {
      if (this.entries.get(slot) === respond) this.entries.delete(slot)
    }
  }

  respond(kind: LocalApprovalKind, key: string, result: unknown): ApprovalDelivery {
    const slot = `${kind}:${key}`
    const respond = this.entries.get(slot)
    if (!respond) return { ok: false, reason: 'closed' }
    this.entries.delete(slot)
    try {
      respond(result)
    } catch {
      return { ok: false, reason: 'unavailable' }
    }
    return { ok: true }
  }

  get size(): number {
    return this.entries.size
  }
}
