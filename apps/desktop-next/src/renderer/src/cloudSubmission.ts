import { CONVERSATION_TURN_ACTIVE } from '@linksense/shared'
import { z } from 'zod'
import type { BrowserAnnotationDraft } from '../../shared/in-app-browser.ts'
import type { LinkSenseCloudDetail, LinkSenseCloudSendInput, LinkSenseCloudSendReceipt } from '../../shared/linksense.ts'
import type { LinkSenseApi } from '../../shared/protocol.ts'
import { stagedCloudAttachments, type CloudAttachmentDraft } from './cloudAttachments.ts'
import { cloudExecutionBusy } from './cloudEvents.ts'
import { readDraft, saveDraft } from './taskDrafts.ts'

const fingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/u)
const submissionSchema = z.strictObject({
  id: z.uuid(),
  delivery: z.enum(['send', 'queue']),
  fingerprint: fingerprintSchema,
  draftFingerprint: fingerprintSchema,
  attachmentIds: z.array(z.string().min(1)),
  queueRejected: z.literal(true).optional(),
  sendRejected: z.literal(true).optional(),
})
export type CloudSubmission = z.infer<typeof submissionSchema>

const annotationUploadsSchema = z.array(z.strictObject({
  annotationId: z.uuid(), fingerprint: fingerprintSchema, fileId: z.uuid(), accepted: z.literal(true).optional(),
}))
export type CloudAnnotationUpload = z.infer<typeof annotationUploadsSchema>[number]

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function readCloudAnnotationUploads(storage: StorageLike, draftKey: string): CloudAnnotationUpload[] {
  try {
    const raw = storage.getItem(`${draftKey}.annotation-files`)
    return raw ? annotationUploadsSchema.parse(JSON.parse(raw)) : []
  } catch {
    return []
  }
}

export function saveCloudAnnotationUploads(storage: StorageLike, draftKey: string, uploads: CloudAnnotationUpload[]): void {
  try {
    const key = `${draftKey}.annotation-files`
    if (uploads.length) storage.setItem(key, JSON.stringify(uploads))
    else storage.removeItem(key)
  } catch {
    // Keep acknowledged uploads in memory if storage is unavailable.
  }
}

export function readCloudSubmission(storage: StorageLike, draftKey: string): CloudSubmission | null {
  try {
    const value = storage.getItem(`${draftKey}.submission`)
    return value ? submissionSchema.parse(JSON.parse(value)) : null
  } catch {
    return null
  }
}

export function saveCloudSubmission(storage: StorageLike, draftKey: string, submission: CloudSubmission | null): void {
  try {
    const key = `${draftKey}.submission`
    if (submission) storage.setItem(key, JSON.stringify(submission))
    else storage.removeItem(key)
  } catch {
    // Preserve retry identity in memory when storage is unavailable.
  }
}

export async function cloudSubmissionFingerprint(values: readonly unknown[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(values))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function cloudDraftFingerprint(draft: NonNullable<ReturnType<typeof readDraft>>): Promise<string> {
  return cloudSubmissionFingerprint([draft.text, draft.quotes ?? [], draft.mentions ?? [], draft.fileNames])
}

export async function consumeCloudSubmissionDraft(
  storage: StorageLike, draftKey: string, submission: CloudSubmission,
): Promise<boolean> {
  const draft = readDraft(storage, draftKey)
  if (!draft || await cloudDraftFingerprint(draft) !== submission.draftFingerprint) return false
  // The composer can write a newer draft while the digest is running.
  if (JSON.stringify(readDraft(storage, draftKey)) !== JSON.stringify(draft)) return false
  saveDraft(storage, draftKey, { text: '', fileNames: [] })
  return true
}

export function readableCloudError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw
    .replace(/^(?:Error:\s*)?Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
}

export type CloudSubmissionFile = { attachment: CloudAttachmentDraft; annotation?: BrowserAnnotationDraft }
type SubmissionApi = Pick<LinkSenseApi,
  'linksenseCloudGet' | 'linksenseCloudQueue' | 'linksenseCloudSend' | 'linksenseCloudRemoveAttachment' |
  'linksenseCloudUploadAttachment' | 'linksenseCloudUploadPastedImage'>

type SubmissionOptions = {
  input: LinkSenseCloudSendInput
  delivery: CloudSubmission['delivery']
  draft: NonNullable<ReturnType<typeof readDraft>>
  files: readonly CloudSubmissionFile[]
  previous: CloudSubmission | null
  annotationUploads: CloudAnnotationUpload[]
  hasCurrentAccount(): boolean
  onUpload(file: CloudAttachmentDraft, fileId?: string): void
  saveAnnotationUploads(uploads: CloudAnnotationUpload[]): void
  saveSubmission(submission: CloudSubmission): void
}

async function prepareCloudSubmissionFiles(
  api: SubmissionApi, options: SubmissionOptions,
  snapshot: () => Promise<LinkSenseCloudDetail>, fingerprintFor: (ids: string[]) => Promise<string>,
  assertAccount: () => void,
): Promise<{ fileIds: string[]; inspection: LinkSenseCloudDetail | null }> {
  const { input, files, previous, saveAnnotationUploads, onUpload } = options
  let uploads = options.annotationUploads
  const wanted = new Map(await Promise.all(files.flatMap(({ attachment, annotation }) => annotation?.screenshot
    ? [cloudSubmissionFingerprint([annotation.screenshot.mimeType, annotation.screenshot.data]).then(fingerprint =>
        [attachment.id, { annotationId: annotation.id, fingerprint }] as const)] : [])))
  const knownUpload = (attachmentId: string) => {
    const image = wanted.get(attachmentId)
    return image && uploads.find(upload => !upload.accepted &&
      upload.annotationId === image.annotationId && upload.fingerprint === image.fingerprint)
  }
  const inspection = uploads.length ? await snapshot() : null
  if (inspection) {
    const knownIds = files.flatMap(({ attachment }) => attachment.fileId ?? knownUpload(attachment.id)?.fileId ?? [])
    const unchanged = previous && knownIds.length === files.length && await fingerprintFor(knownIds) === previous.fingerprint
    const admitted = previous && inspection.acceptedSubmissionKeys?.includes(previous.id)
    if (admitted && unchanged) return { fileIds: knownIds, inspection }
    const staged = new Set(stagedCloudAttachments(inspection.files).map(file => file.fileId))
    const wantedIds = new Set([...wanted.keys()].map(id => knownUpload(id)?.fileId))
    if (unchanged && uploads.some(upload => wantedIds.has(upload.fileId) && !staged.has(upload.fileId))) {
      throw new Error('CLOUD_ANNOTATION_STAGED')
    }
    const stale = uploads.filter(upload => staged.has(upload.fileId) &&
      (!wantedIds.has(upload.fileId) || admitted && previous.attachmentIds.includes(upload.fileId)))
    for (const upload of stale) {
      assertAccount()
      await api.linksenseCloudRemoveAttachment(input.conversationId, upload.fileId, input.accountScope)
    }
    if (stale.length) {
      // The server can acknowledge deletion while retaining a reserved staged file.
      const remaining = new Set(stagedCloudAttachments((await snapshot()).files).map(file => file.fileId))
      if (stale.some(upload => remaining.has(upload.fileId))) throw new Error('CLOUD_ANNOTATION_STAGED')
    }
    uploads = uploads.filter(upload => staged.has(upload.fileId) && !stale.includes(upload))
    saveAnnotationUploads(uploads)
  }
  const fileIds: string[] = []
  for (const { attachment } of files) {
    assertAccount()
    const fileId = attachment.fileId ?? knownUpload(attachment.id)?.fileId
    if (fileId) {
      fileIds.push(fileId)
      continue
    }
    const { path, pastedImage } = attachment
    onUpload(attachment)
    const uploaded = path
      ? await api.linksenseCloudUploadAttachment(input.conversationId, path, input.accountScope)
      : pastedImage ? await api.linksenseCloudUploadPastedImage(
          input.conversationId, input.accountScope, pastedImage.type, await pastedImage.arrayBuffer(),
        ) : null
    if (!uploaded) throw new Error('CLOUD_ATTACHMENT_REQUIRED')
    fileIds.push(uploaded.id)
    const image = wanted.get(attachment.id)
    if (image) {
      uploads = [...uploads, { ...image, fileId: uploaded.id }]
      saveAnnotationUploads(uploads)
    }
    onUpload(attachment, uploaded.id)
  }
  return { fileIds, inspection }
}

function cloudDetailBusy(detail: LinkSenseCloudDetail | null): boolean {
  return detail !== null && (detail.startingTurn !== null ||
    cloudExecutionBusy(detail.conversation.execution_status, detail.queuedMessages))
}

type SubmissionResult = {
  submission: CloudSubmission
  confirmed: LinkSenseCloudDetail | null
  receipt: LinkSenseCloudSendReceipt | null
}

export async function submitCloudDraft(api: SubmissionApi, options: SubmissionOptions): Promise<SubmissionResult> {
  const { input, delivery, previous, draft, saveSubmission, hasCurrentAccount } = options
  const assertAccount = () => { if (!hasCurrentAccount()) throw new Error('LinkSense account changed') }
  const snapshot = () => api.linksenseCloudGet(input.conversationId, input.accountScope)
  const fingerprintFor = (ids: string[]) => cloudSubmissionFingerprint([input.text.trim(), input.collaborationMode,
    input.priorityCapabilityIds, input.knowledgeBaseIds, [...ids].sort()])
  assertAccount()
  const { fileIds, inspection } = await prepareCloudSubmissionFiles(api, options, snapshot, fingerprintFor, assertAccount)
  const [fingerprint, draftFingerprint] = await Promise.all([fingerprintFor(fileIds), cloudDraftFingerprint(draft)])
  const retry = previous?.fingerprint === fingerprint ? previous : null
  const retrySnapshot = retry ? inspection ?? await snapshot().catch(() => null) : null
  const confirmed = retry && retrySnapshot?.acceptedSubmissionKeys?.includes(retry.id) ? retrySnapshot : null
  const running = cloudDetailBusy(retrySnapshot)
  const rejected = retry?.delivery === 'send' ? retry.sendRejected : retry?.queueRejected
  // Only a known admission rejection can move a retry to the other endpoint.
  const canChangeDelivery = rejected && retrySnapshot?.acceptedSubmissionKeys && !confirmed &&
    (delivery === 'queue' ? running : !running)
  const submission: CloudSubmission = {
    id: retry?.id ?? crypto.randomUUID(), delivery: canChangeDelivery ? delivery : retry?.delivery ?? delivery,
    fingerprint, draftFingerprint, attachmentIds: fileIds,
  }
  if (confirmed) return { submission, confirmed, receipt: null }

  const submit = async (attempt: CloudSubmission): Promise<SubmissionResult> => {
    assertAccount()
    saveSubmission(attempt)
    const request = { ...input, idempotencyKey: attempt.id }
    try {
      const receipt = attempt.delivery === 'queue'
        ? await api.linksenseCloudQueue(request).then(() => null) : await api.linksenseCloudSend(request)
      return { submission: attempt, confirmed: null, receipt }
    } catch (error) {
      const detail = hasCurrentAccount() ? await snapshot().catch(() => null) : null
      if (detail?.acceptedSubmissionKeys?.includes(attempt.id)) return { submission: attempt, confirmed: detail, receipt: null }
      if (hasCurrentAccount() && (retry?.delivery !== attempt.delivery || rejected)) {
        const message = readableCloudError(error)
        if (attempt.delivery === 'queue' && /^(PENDING_REQUEST_LIMIT_REACHED|PLAN_REVIEW_PENDING):/u.test(message)) {
          saveSubmission({ ...attempt, queueRejected: true })
        } else if (attempt.delivery === 'send' && message.startsWith(CONVERSATION_TURN_ACTIVE + ': ')) {
          // Only a definite admission rejection may move this submission to the queue.
          if (detail?.acceptedSubmissionKeys && cloudDetailBusy(detail)) {
            return submit({ ...attempt, delivery: 'queue' })
          }
          saveSubmission({ ...attempt, sendRejected: true })
        }
      }
      throw error
    }
  }

  return submit(submission)
}
