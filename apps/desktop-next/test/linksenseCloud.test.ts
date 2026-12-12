import assert from 'node:assert/strict'
import test from 'node:test'

import type { ConversationEvent } from '@linksense/shared'

import type { LinkSenseAuthClient } from '../src/main/linksense-auth.ts'
import { LinkSenseCloudClient } from '../src/main/linksense-cloud.ts'

const conversationId = '00000000-0000-4000-8000-000000000501'
const ownerId = '00000000-0000-4000-8000-000000000502'
const turnId = '00000000-0000-4000-8000-000000000503'
const messageId = '00000000-0000-4000-8000-000000000504'
const fileId = '00000000-0000-4000-8000-000000000505'

function envelope(data: unknown): Response {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function conversation() {
  return {
    id: conversationId,
    owner_id: ownerId,
    title: 'Cloud task',
    title_source: 'fallback',
    archive_status: 'active',
    archived_at: null,
    pinned_at: null,
    project_id: null,
    sort_order: null,
    codex_thread_id: 'thread-1',
    agents_template_version: null,
    collaboration_mode: 'default',
    last_turn_status: 'completed',
    execution_status: 'completed',
    last_run_at: '2026-12-10T12:00:00.000Z',
    has_unread_completion: false,
    has_automation: false,
    selected_knowledge_base_ids: [],
    application: null,
    created_at: '2026-12-10T11:00:00.000Z',
    updated_at: '2026-12-10T12:00:00.000Z',
  }
}

function detail() {
  return {
    conversation: conversation(),
    messages: [
      {
        id: messageId,
        conversation_id: conversationId,
        turn_id: turnId,
        sequence_no: 1,
        role: 'assistant',
        content_text: 'Finished.',
        created_at: '2026-12-10T11:59:00.000Z',
        updated_at: '2026-12-10T11:59:00.000Z',
      },
    ],
    turns: [
      {
        id: turnId,
        conversation_id: conversationId,
        sequence_no: 1,
        submitted_by: ownerId,
        codex_thread_id: 'thread-1',
        codex_turn_id: 'turn-1',
        status: 'completed',
        task_kind: 'turn',
        collaboration_mode: 'default',
        submit_mode: 'normal',
        idempotency_key: null,
        knowledge_base_ids: [],
        model: null,
        started_at: '2026-12-10T11:58:00.000Z',
        completed_at: '2026-12-10T12:00:00.000Z',
        interrupt_requested_at: null,
        interrupted_at: null,
        error_code: null,
        error_message: null,
        created_at: '2026-12-10T11:58:00.000Z',
        updated_at: '2026-12-10T12:00:00.000Z',
      },
    ],
    starting_turn: null,
    user_input_requests: [],
    plan_reviews: [],
    events: [],
    last_event_id: `${conversationId}:8`,
  }
}

function conversationFile() {
  return {
    id: fileId,
    conversation_id: conversationId,
    pending_request_id: null,
    turn_id: turnId,
    kind: 'attachment',
    source: 'user_upload',
    status: 'bound',
    filename: 'release-notes.md',
    mime_type: 'text/markdown',
    size_bytes: 18,
    checksum_sha256: 'a'.repeat(64),
    storage_backend: 'workspace',
    workspace_relative_path: `attachments/${fileId}/release-notes.md`,
    downloadable: false,
    created_at: '2026-12-10T11:58:00.000Z',
    updated_at: '2026-12-10T11:58:00.000Z',
  }
}

test('cloud client lists and projects conversations without exposing transport fields', async () => {
  const paths: string[] = []
  const auth = {
    authorizedRequest: async (path: string) => {
      paths.push(path)
      return envelope({
        items: [conversation()],
        next_cursor: 'next',
        total_count: 1,
      })
    },
  } as unknown as LinkSenseAuthClient
  const client = new LinkSenseCloudClient(auth)
  const page = await client.list({ search: 'cloud', limit: 20 })
  assert.equal(page.items[0]?.title, 'Cloud task')
  assert.equal(page.nextCursor, 'next')
  assert.equal(paths[0]?.includes('search=cloud'), true)
  assert.equal('owner_id' in (page.items[0] ?? {}), false)
})

test('cloud client reads a task snapshot and sends a text turn', async () => {
  const requests: Array<{
    path: string
    init?: RequestInit
  }> = []
  const auth = {
    authorizedRequest: async (path: string, init?: RequestInit) => {
      requests.push({ path, init })
      if (path.endsWith('/turns')) {
        return new Response(
          JSON.stringify({
            data: { turn_id: turnId, accepted: true, status: 'starting' },
          }),
          {
            status: 202,
            headers: { 'content-type': 'application/json' },
          },
        )
      }
      return envelope(detail())
    },
  } as unknown as LinkSenseAuthClient
  const client = new LinkSenseCloudClient(auth)
  const snapshot = await client.get(conversationId)
  assert.equal(snapshot.messages[0]?.content_text, 'Finished.')
  assert.equal(snapshot.lastEventId, `${conversationId}:8`)

  const receipt = await client.send(conversationId, 'Continue', {
    idempotencyKey: 'retry-1',
  })
  assert.deepEqual(receipt, { turnId, status: 'starting' })
  const body = JSON.parse(String(requests[1]?.init?.body)) as Record<string, unknown>
  assert.equal(body.input_text, 'Continue')
  assert.equal(body.idempotency_key, 'retry-1')
  assert.deepEqual(body.priority_capability_ids, [])
  assert.deepEqual(body.knowledge_base_ids, [])
})

test('cloud detail maps staged files without inventing attachment ids', async () => {
  const requests: Array<{ path: string; init?: RequestInit }> = []
  const auth = {
    authorizedRequest: async (path: string, init?: RequestInit) => {
      requests.push({ path, init })
      if (path.endsWith('/turns')) {
        return new Response(
          JSON.stringify({
            data: { turn_id: turnId, accepted: true, status: 'starting' },
          }),
          { status: 202, headers: { 'content-type': 'application/json' } },
        )
      }
      return envelope({ ...detail(), files: [conversationFile()] })
    },
  } as unknown as LinkSenseAuthClient
  const client = new LinkSenseCloudClient(auth)
  const snapshot = await client.get(conversationId)
  assert.equal(snapshot.files[0]?.filename, 'release-notes.md')
  assert.equal(snapshot.files[0]?.kind, 'attachment')
  await client.send(conversationId, 'Review the attachment')
  const body = JSON.parse(String(requests[1]?.init?.body)) as Record<string, unknown>
  assert.equal('file_ids' in body, false)
})

test('cloud client uploads, removes, and reads attachment content', async () => {
  const requests: Array<{ path: string; init?: RequestInit }> = []
  const auth = {
    authorizedRequest: async (path: string, init?: RequestInit) => {
      requests.push({ path, init })
      if (init?.method === 'DELETE') return new Response(null, { status: 204 })
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ data: conversationFile() }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('attachment bytes', {
        status: 200,
        headers: { 'content-type': 'text/markdown' },
      })
    },
  } as unknown as LinkSenseAuthClient
  const client = new LinkSenseCloudClient(auth)
  const uploaded = await client.uploadAttachment(
    conversationId,
    'release-notes.md',
    new Blob(['desktop attachment']),
  )
  assert.equal(uploaded.id, fileId)
  assert.equal(requests[0]?.init?.body instanceof FormData, true)
  await client.deleteAttachment(conversationId, fileId)
  assert.equal(requests[1]?.init?.method, 'DELETE')
  const content = await client.fileContent(conversationId, fileId, 'attachment')
  assert.equal(await content.text(), 'attachment bytes')
  assert.equal(
    requests[2]?.path,
    `/api/v1/conversations/${conversationId}/attachments/${fileId}/content`,
  )
  await client.fileDownload(conversationId, fileId, 'artifact')
  assert.equal(
    requests[3]?.path,
    `/api/v1/conversations/${conversationId}/files/${fileId}/download`,
  )
})

test('cloud stream forwards validated events and stops when aborted', async () => {
  const event: ConversationEvent = {
    id: messageId,
    conversation_id: conversationId,
    turn_id: turnId,
    sequence_no: 9,
    visibility: 'user_visible',
    sse_event_id: `${conversationId}:9`,
    created_at: '2026-12-10T12:00:00.000Z',
    event_type: 'conversation.status.changed',
    payload: {
      schema_version: 1,
      turn_id: turnId,
      turn_status: 'completed',
      conversation_execution_status: 'completed',
    },
  } as ConversationEvent
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          `id: ${conversationId}:9\nevent: message\ndata: ${JSON.stringify(event)}\n\n`,
        ),
      )
      controller.close()
    },
  })
  const auth = {
    authorizedRequest: async () => new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    }),
  } as unknown as LinkSenseAuthClient
  const client = new LinkSenseCloudClient(auth)
  const controller = new AbortController()
  const received: ConversationEvent[] = []
  await client.stream(
    conversationId,
    `${conversationId}:8`,
    controller.signal,
    value => {
      received.push(value)
      controller.abort()
    },
    () => undefined,
  )
  assert.equal(received.length, 1)
  assert.equal(received[0]?.event_type, 'conversation.status.changed')
})

test('cloud client submits user input and plan review actions', async () => {
  const requests: Array<{ path: string; body: unknown }> = []
  const auth = {
    authorizedRequest: async (path: string, init?: RequestInit) => {
      requests.push({
        path,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      })
      return envelope({ accepted: true })
    },
  } as unknown as LinkSenseAuthClient
  const client = new LinkSenseCloudClient(auth)
  await client.respondToUserInput(conversationId, messageId, {
    action: 'accept',
    content: { 'question-1': 'Yes' },
  })
  await client.reviewPlan({
    conversationId,
    reviewId: messageId,
    action: 'revise',
    feedback: 'Add the migration step',
    idempotencyKey: 'review-1',
  })
  assert.equal(
    requests[0]?.path,
    `/api/v1/conversations/${conversationId}/user-input-requests/${messageId}/respond`,
  )
  assert.deepEqual(requests[0]?.body, {
    action: 'accept',
    content: { 'question-1': 'Yes' },
  })
  assert.equal(
    requests[1]?.path,
    `/api/v1/conversations/${conversationId}/plan-reviews/${messageId}/actions`,
  )
  assert.deepEqual(requests[1]?.body, {
    action: 'revise',
    feedback: 'Add the migration step',
    idempotency_key: 'review-1',
  })
})

test('cloud attention events are identified for a detail refresh', async () => {
  const { isCloudAttentionEvent } = await import(
    '../src/renderer/src/cloudEvents.ts'
  )
  assert.equal(
    isCloudAttentionEvent({
      event_type: 'conversation.user_input_request.updated',
    } as ConversationEvent),
    true,
  )
  assert.equal(
    isCloudAttentionEvent({
      event_type: 'conversation.plan_review.updated',
    } as ConversationEvent),
    true,
  )
  assert.equal(
    isCloudAttentionEvent({
      event_type: 'conversation.message.delta',
    } as ConversationEvent),
    false,
  )
})
