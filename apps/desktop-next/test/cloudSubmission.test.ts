import assert from 'node:assert/strict'
import test from 'node:test'

import { CONVERSATION_TURN_ACTIVE } from '@linksense/shared'
import type { LinkSenseCloudDetail, LinkSenseCloudSendInput } from '../src/shared/linksense.ts'
import { readableCloudError, submitCloudDraft, type CloudSubmission } from '../src/renderer/src/cloudSubmission.ts'

const input: LinkSenseCloudSendInput = {
  conversationId: '00000000-0000-4000-8000-000000000501',
  text: 'hello',
  accountScope: '{"origin":"https://cloud.example","accountId":"account-1"}',
  collaborationMode: 'default',
  priorityCapabilityIds: [],
  knowledgeBaseIds: [],
}
const activeTurnConflict = CONVERSATION_TURN_ACTIVE + ': CONFLICT: A turn is active'

function detail(status: 'running' | 'completed', acceptedSubmissionKeys: string[] = []): LinkSenseCloudDetail {
  return {
    conversation: {
      id: input.conversationId,
      title: 'Draft',
      project_id: null,
      execution_status: status,
      last_turn_status: status,
      has_unread_completion: false,
      last_run_at: null,
      created_at: '2026-12-10T11:00:00.000Z',
      updated_at: '2026-12-10T11:00:00.000Z',
    },
    startingTurn: null,
    acceptedSubmissionKeys,
    messages: [],
    turns: [],
    files: [],
    events: [],
    planReviews: [],
    userInputRequests: [],
    lastEventId: null,
  }
}

function fixture(options: { status?: 'running' | 'completed'; sendError?: string } = {}) {
  const saved: CloudSubmission[] = []
  const queued: LinkSenseCloudSendInput[] = []
  const unused = (): never => assert.fail('Draft has no attachments')
  const api = {
    linksenseCloudGet: async () => detail(options.status ?? 'running'),
    linksenseCloudSend: async () => { throw new Error(options.sendError ?? activeTurnConflict) },
    linksenseCloudQueue: async (request: LinkSenseCloudSendInput) => { queued.push(request) },
    linksenseCloudRemoveAttachment: unused,
    linksenseCloudUploadAttachment: unused,
    linksenseCloudUploadPastedImage: unused,
  }
  const submission = {
    input,
    delivery: 'send' as const,
    draft: { text: 'hello', fileNames: [] },
    files: [],
    previous: null,
    annotationUploads: [],
    hasCurrentAccount: () => true,
    onUpload: unused,
    saveAnnotationUploads: unused,
    saveSubmission: (value: CloudSubmission) => { saved.push(value) },
  }
  return { api, queued, saved, submission }
}

test('a send rejected because a turn started queues once with the original submission key', async () => {
  const { api, queued, saved, submission } = fixture()
  const result = await submitCloudDraft(api, submission)
  assert.equal(result.submission.delivery, 'queue')
  assert.equal(result.confirmed, null)
  assert.equal(result.receipt, null)
  assert.deepEqual(queued.map(request => request.idempotencyKey), [saved[0].id])
  assert.equal(saved.at(-1)?.delivery, 'queue')
})

test('an unrelated conflict or a now-idle conversation does not automatically queue', async () => {
  for (const configuration of [
    { sendError: 'CONFLICT: The submission differs' },
    { status: 'completed' as const },
  ]) {
    const { api, queued, submission } = fixture(configuration)
    await assert.rejects(submitCloudDraft(api, submission), /CONFLICT/u)
    assert.deepEqual(queued, [])
  }
})

test('an ambiguous queue response after switching delivery reconciles an accepted submission', async () => {
  const { api, queued, saved, submission } = fixture()
  let accepted: string | undefined
  await submitCloudDraft({
    ...api,
    linksenseCloudGet: async () => detail('running', accepted ? [accepted] : []),
    linksenseCloudQueue: async request => {
      await api.linksenseCloudQueue(request)
      accepted = request.idempotencyKey
      throw new Error('Response lost')
    },
  }, submission).then(result => {
    assert.equal(result.submission.delivery, 'queue')
    assert.deepEqual(result.confirmed?.acceptedSubmissionKeys, [saved[0].id])
  })
  assert.equal(queued.length, 1)
})

test('cloud submission keeps the rejection prefix and original reason without credentials', () => {
  assert.equal(readableCloudError(new Error("Error invoking remote method 'cloud': Error: CONFLICT: Busy. Bearer fixture-value")),
    'CONFLICT: Busy. Bearer [redacted]')
})
