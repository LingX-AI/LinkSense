import assert from 'node:assert/strict'
import test from 'node:test'

import type { LinkSenseCloudFile } from '../src/shared/linksense.ts'
import {
  cloudAttachmentDraft,
  mergeCloudAttachments,
  stagedCloudAttachments,
} from '../src/renderer/src/cloudAttachments.ts'

function cloudFile(
  patch: Partial<LinkSenseCloudFile> = {},
): LinkSenseCloudFile {
  return {
    id: '00000000-0000-4000-8000-000000000701',
    conversation_id: '00000000-0000-4000-8000-000000000702',
    turn_id: null,
    kind: 'attachment',
    source: 'user_upload',
    status: 'staged',
    filename: 'release-notes.md',
    mime_type: 'text/markdown',
    size_bytes: 42,
    downloadable: false,
    created_at: '2026-12-10T12:00:00.000Z',
    updated_at: '2026-12-10T12:00:00.000Z',
    ...patch,
  }
}

test('staged server attachments restore without a local path', () => {
  const [draft] = stagedCloudAttachments([cloudFile()])
  assert.equal(draft?.path, null)
  assert.equal(draft?.name, 'release-notes.md')
  assert.equal(draft?.fileId, cloudFile().id)
  assert.equal(draft?.state, 'uploaded')
})

test('bound attachments and generated artifacts never enter the composer', () => {
  assert.deepEqual(
    stagedCloudAttachments([
      cloudFile({ turn_id: '00000000-0000-4000-8000-000000000703' }),
      cloudFile({ kind: 'artifact', status: 'registered' }),
      cloudFile({ kind: 'image_preview', status: 'staged' }),
    ]),
    [],
  )
})

test('local attachment deduplication remains path-based', () => {
  const current = [
    cloudAttachmentDraft({
      path: '/tmp/release-notes.md',
      name: 'release-notes.md',
      size: 42,
      mimeType: 'text/markdown',
    }),
  ]
  const merged = mergeCloudAttachments(current, [
    {
      path: '/tmp/release-notes.md',
      name: 'release-notes.md',
      size: 42,
      mimeType: 'text/markdown',
    },
  ])
  assert.equal(merged.duplicates, 1)
  assert.equal(merged.attachments.length, 1)
})
