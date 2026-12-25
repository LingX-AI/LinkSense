import assert from 'node:assert/strict'
import test from 'node:test'

import type { LinkSenseCloudDetail } from '../src/shared/linksense.ts'
import { submitCloudDraft, type CloudSubmission } from '../src/renderer/src/cloudSubmission.ts'

const input = {
  conversationId: '00000000-0000-4000-8000-000000000501',
  text: 'hello',
  accountScope: '{"origin":"https://cloud.example","accountId":"account-1"}',
  collaborationMode: 'default',
  priorityCapabilityIds: [],
  knowledgeBaseIds: [],
} as const

function detail(status: 'running' | 'completed'): LinkSenseCloudDetail {
  return {
    conversation: { id: input.conversationId, execution_status: status },
    startingTurn: null,
    acceptedSubmissionKeys: [],
    files: [],
  } as unknown as LinkSenseCloudDetail
}

function options(saved: CloudSubmission[]) {
  return {
    input,
    delivery: 'send' as const,
    draft: { text: 'hello', fileNames: [] },
    files: [],
    previous: null,
    annotationUploads: [],
    hasCurrentAccount: () => true,
    onUpload: () => undefined,
    saveAnnotationUploads: () => undefined,
    saveSubmission: (submission: CloudSubmission) => saved.push(submission),
  }
}

const unused = () => { throw new Error('unused upload API') }

test('a stale send conflict is admitted to the queue when the server reports an active turn', async () => {
  const saved: CloudSubmission[] = []
  const queued: Array<{ idempotencyKey?: string }> = []
  let detailStatus: 'running' | 'completed' = 'running'
  const api = {
    linksenseCloudGet: async () => detail(detailStatus),
    linksenseCloudSend: async () => { throw new Error('CONFLICT: The current state conflicts with this action. Refresh and try again.') },
    linksenseCloudQueue: async (request: { idempotencyKey?: string }) => { queued.push(request) },
    linksenseCloudRemoveAttachment: unused,
    linksenseCloudUploadAttachment: unused,
    linksenseCloudUploadPastedImage: unused,
  }
  const result = await submitCloudDraft(api, options(saved))
  assert.equal(result.submission.delivery, 'queue')
  assert.equal(result.confirmed, null)
  assert.equal(result.receipt, null)
  assert.equal(queued.length, 1)
  assert.equal(queued[0]?.idempotencyKey, result.submission.id)
  assert.equal(saved.at(-1)?.delivery, 'queue')

  detailStatus = 'completed'
})

test('a send conflict without an active turn is not silently queued', async () => {
  const saved: CloudSubmission[] = []
  let queueCalls = 0
  const api = {
    linksenseCloudGet: async () => detail('completed'),
    linksenseCloudSend: async () => { throw new Error('CONFLICT: The current state conflicts with this action. Refresh and try again.') },
    linksenseCloudQueue: async () => { queueCalls += 1 },
    linksenseCloudRemoveAttachment: unused,
    linksenseCloudUploadAttachment: unused,
    linksenseCloudUploadPastedImage: unused,
  }
  await assert.rejects(() => submitCloudDraft(api, options(saved)), /CONFLICT/u)
  assert.equal(queueCalls, 0)
})
