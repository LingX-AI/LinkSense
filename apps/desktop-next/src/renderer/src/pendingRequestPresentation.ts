import type { TFunction } from 'i18next'
import type { ElicitationRequest, PermissionRequest } from '../../shared/protocol'
import { permissionPresentation } from './permissionPresentation.ts'

export type PendingRequestKind = 'permission' | 'elicitation-form' | 'elicitation-url'

export type PendingRequestInput =
  | { kind: 'permission'; request: PermissionRequest }
  | { kind: 'elicitation'; request: ElicitationRequest }

export interface PendingRequestPresentation {
  kind: PendingRequestKind
  category: string
  status: string
  liveStatus: string
}

export function pendingRequestKind(input: PendingRequestInput): PendingRequestKind {
  if (input.kind === 'permission') return 'permission'
  return input.request.mode === 'url' ? 'elicitation-url' : 'elicitation-form'
}

export function pendingRequestCategory(
  kind: PendingRequestKind,
  t: TFunction,
  permissionCategory?: string,
): string {
  switch (kind) {
    case 'permission':
      return permissionCategory ?? t('permission.category.permission')
    case 'elicitation-form':
      return t('permission.category.question')
    case 'elicitation-url':
      return t('permission.category.securePage')
  }
}

export function pendingRequestPresentation(
  input: PendingRequestInput,
  t: TFunction,
  options?: { category?: string },
): PendingRequestPresentation {
  const kind = pendingRequestKind(input)
  const category = options?.category ?? (input.kind === 'permission'
    ? permissionPresentation(input.request, t).category
    : pendingRequestCategory(kind, t))
  const status = t('permission.status.waiting')
  return {
    kind,
    category,
    status,
    liveStatus: t('permission.status.waitingDetail', { category }),
  }
}
