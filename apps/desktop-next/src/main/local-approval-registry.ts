import type { ApprovalDelivery, LocalApprovalKind } from '../shared/local-approval.ts'

type ApprovalResponder = (result: unknown) => ApprovalDelivery | Promise<ApprovalDelivery>
type Entry = { respond: ApprovalResponder; sending: boolean }

/** Route each decision to its own pending core request and wait for the receipt. */
export class LocalApprovalRegistry {
  private entries = new Map<string, Entry>()

  register(kind: LocalApprovalKind, key: string, respond: ApprovalResponder): () => void {
    const slot = `${kind}:${key}`
    const entry = { respond, sending: false }
    this.entries.set(slot, entry)
    return () => {
      if (this.entries.get(slot) === entry) this.entries.delete(slot)
    }
  }

  async respond(kind: LocalApprovalKind, key: string, result: unknown): Promise<ApprovalDelivery> {
    const slot = `${kind}:${key}`
    const entry = this.entries.get(slot)
    if (!entry) return { ok: false, reason: 'closed' }
    if (entry.sending) return { ok: false, reason: 'unavailable' }
    entry.sending = true
    let delivery: ApprovalDelivery
    try {
      delivery = await entry.respond(result)
    } catch {
      delivery = { ok: false, reason: 'unavailable' }
    } finally {
      entry.sending = false
    }
    if (this.entries.get(slot) !== entry) return delivery.ok ? delivery : { ok: false, reason: 'closed' }
    if (delivery.ok || delivery.reason === 'closed') this.entries.delete(slot)
    return delivery
  }

  get size(): number {
    return this.entries.size
  }
}
