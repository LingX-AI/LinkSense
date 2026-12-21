import type { ApprovalDelivery } from '../../shared/local-approval'
import type {
  ElicitationRequest,
  ElicitationResponse,
  PermissionRequest,
  PermissionResponse,
} from '../../shared/protocol'

export interface PendingApproval<Request extends { request_id: string }, Response> {
  request: Request
  respond(response: Response): Promise<ApprovalDelivery>
}

export type PendingPermission = PendingApproval<PermissionRequest, PermissionResponse | null>
export type PendingElicitation = PendingApproval<ElicitationRequest, ElicitationResponse | null>

/** Keeps one entry per request id; a re-delivered request replaces its older card. */
export function trackPending<Item extends { request: { request_id: string } }>(
  items: readonly Item[],
  item: Item,
): Item[] {
  return [...items.filter(existing => existing.request.request_id !== item.request.request_id), item]
}

export function removePending<Item extends { request: { request_id: string } }>(
  items: readonly Item[],
  requestId: string,
): Item[] {
  return items.filter(existing => existing.request.request_id !== requestId)
}

/** Only the active task's own request is shown; other tasks' and agents' requests stay queued. */
export function pendingForTask<Item extends { request: { task_id: string } }>(
  items: readonly Item[],
  taskId: string | null,
): Item | null {
  return taskId === null ? null : items.find(item => item.request.task_id === taskId) ?? null
}

/** Delivers a decision to its own request. Failures leave the request pending for retry. */
export async function deliverPending<Request extends { request_id: string }, Response>(
  item: PendingApproval<Request, Response>,
  response: Response,
): Promise<ApprovalDelivery> {
  try {
    return await item.respond(response)
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
}
