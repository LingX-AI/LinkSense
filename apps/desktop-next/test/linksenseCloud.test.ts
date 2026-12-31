import assert from 'node:assert/strict'
import test from 'node:test'

import type { ConversationEvent } from '@linksense/shared'

import { LinkSenseSessionExpiredError, linkSenseAccountScope, type LinkSenseAuthClient } from '../src/main/linksense-auth.ts'
import { CLOUD_TURN_OPERATION_TIMEOUT_MS, cloudSendInputSchema, LinkSenseCloudClient } from '../src/main/linksense-cloud.ts'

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

const exportAccount = {
  origin: 'https://cloud.example',
  signedIn: true,
  instance: { id: 'cloud', displayName: 'Cloud', minimumDesktopVersion: '0.1.0' },
  user: { id: ownerId, role: 'user' as const, name: 'Owner', email: 'owner@example.org' },
  bootstrap: null,
}

function exportDetail(aroundTurn?: number) {
  const base = detail()
  const turns = Array.from({ length: 43 }, (_, i) => ({
    ...base.turns[0],
    sequence_no: i + 1,
    id: '00000000-0000-4000-8000-' + String(100 + i).padStart(12, '0'),
  }))
  const messages = turns.map((turn, i) => ({
    ...base.messages[0],
    id: '00000000-0000-4000-8000-' + String(200 + i).padStart(12, '0'),
    turn_id: turn.id,
    sequence_no: i + 1,
    content_text: 'Reply ' + String(i + 1),
  }))
  const start = aroundTurn === undefined ? turns.length - 20 : Math.floor((aroundTurn - 1) / 20) * 20
  return {
    ...base,
    turns,
    messages: messages.slice(start, start + 20),
    files: [{ ...conversationFile(), turn_id: turns[0].id }],
    history: {
      scope_id: turns[0].id,
      index: turns.map((turn, i) => ({
        turn_id: turn.id, sequence_no: turn.sequence_no,
        message_id: messages[i].id, created_at: turn.created_at, has_content: true,
      })),
      turn_ids: turns.slice(start, start + 20).map(turn => turn.id),
    },
  }
}

test('cloud export uses scoped around_turn requests and includes overlapping history pages once in order', async () => {
  const requests: Array<string | null> = []
  const scope = linkSenseAccountScope(exportAccount)!
  const auth = {
    status: () => exportAccount,
    authorizedRequest: async (path: string, init: RequestInit, actualScope: string) => {
      assert.equal(actualScope, scope)
      assert.ok(init.signal)
      const query = new URL(path, exportAccount.origin).searchParams.get('around_turn')
      requests.push(query)
      const page = exportDetail(query === null ? undefined : Number(query))
      if (query !== null) {
        page.history.index.push({
          ...page.history.index.at(-1)!, turn_id: turnId, sequence_no: 44, message_id: messageId,
        })
        page.files.push({ ...conversationFile(), id: messageId, turn_id: turnId, filename: 'newer.md' })
      }
      return envelope(page)
    },
  } as unknown as LinkSenseAuthClient
  const result = await new LinkSenseCloudClient(auth).exportHistory(conversationId, scope)
  assert.deepEqual(requests, [null, '1', '21'])
  assert.deepEqual(result.messages.map(item => item.sequence_no), Array.from({ length: 43 }, (_, i) => i + 1))
  assert.deepEqual(result.history?.turn_ids, result.turns.map(turn => turn.id))
  assert.equal(result.files.length, 1)
  assert.equal(result.files[0].filename, 'release-notes.md')
  assert.doesNotMatch(JSON.stringify(result.files), /checksum_sha256|storage_backend/)
})

test('cloud export rejects an incomplete page, a changed history or an account switch', async () => {
  const scope = linkSenseAccountScope(exportAccount)!
  for (const failure of ['page', 'history', 'account', 'old-server']) {
    let requests = 0
    let account = exportAccount
    const auth = {
      status: () => account,
      authorizedRequest: async () => {
        requests++
        if (failure === 'old-server') return envelope(detail())
        if (requests === 1) return envelope(exportDetail())
        const earlier = exportDetail(1)
        if (failure === 'page') return envelope(exportDetail())
        if (failure === 'history') earlier.history.index[1].turn_id = turnId
        if (failure === 'account') account = { ...exportAccount, user: { ...exportAccount.user, id: fileId } }
        return envelope(earlier)
      },
    } as unknown as LinkSenseAuthClient
    await assert.rejects(new LinkSenseCloudClient(auth).exportHistory(conversationId, scope), {
      message: /history|session expired/iu,
    })
    assert.equal(requests, failure === 'old-server' ? 1 : 2)
  }
})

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

test('cloud detail projects optional context usage without invalidating legacy or malformed detail', async () => {
  const snapshot = { used_tokens: 0, model_context_window: 96000, updated_at: '2026-12-10T12:00:00.000Z' }
  let modelContextUsage: unknown = snapshot
  const auth = {
    authorizedRequest: async () => envelope({ ...detail(), model_context_usage: modelContextUsage }),
  } as unknown as LinkSenseAuthClient
  const client = new LinkSenseCloudClient(auth)
  assert.deepEqual((await client.get(conversationId)).modelContextUsage, {
    usedTokens: 0, modelContextWindow: 96000, updatedAt: snapshot.updated_at,
  })
  modelContextUsage = undefined
  assert.equal((await client.get(conversationId)).modelContextUsage, null)
  modelContextUsage = { ...snapshot, used_tokens: -1 }
  assert.equal((await client.get(conversationId)).modelContextUsage, null)
  modelContextUsage = { ...snapshot, model_context_window: null }
  assert.equal((await client.get(conversationId)).modelContextUsage?.modelContextWindow, null)
  modelContextUsage = {
    ...snapshot, used_tokens: 52_000, model_context_window: null,
    model: 'model-a', measurement_method: 'provider',
    input_tokens: 40_000, cached_input_tokens: 10_000, output_tokens: 12_000, reasoning_output_tokens: 2_000,
  }
  assert.deepEqual((await client.get(conversationId)).modelContextUsage, {
    usedTokens: 52_000, modelContextWindow: null, updatedAt: snapshot.updated_at,
    model: 'model-a', measurementMethod: 'provider',
    breakdown: { inputTokens: 40_000, cachedInputTokens: 10_000, outputTokens: 12_000, reasoningOutputTokens: 2_000 },
  })
})

test('cloud detail keeps the thread goal snapshot alongside the active goal flag', async () => {
  const goal = {
    thread_id: conversationId,
    objective: 'Ship the unified composer',
    status: 'active',
    token_budget: 120_000,
    tokens_used: 18_400,
    time_used_seconds: 125,
    created_at: '2026-12-10T11:00:00.000Z',
    updated_at: '2026-12-10T12:00:00.000Z',
  }
  let rawGoal: unknown = goal
  const auth = {
    authorizedRequest: async () => envelope({ ...detail(), goal: rawGoal }),
  } as unknown as LinkSenseAuthClient
  const client = new LinkSenseCloudClient(auth)
  const active = await client.get(conversationId)
  assert.equal(active.hasActiveGoal, true)
  assert.deepEqual(active.goal, goal)
  rawGoal = null
  const cleared = await client.get(conversationId)
  assert.equal(cleared.hasActiveGoal, false)
  assert.equal(cleared.goal, null)
})

test('the persisted harness survives list, create, detail and read receipts, including legacy snapshots', async () => {
  for (const harness of ['pi', 'dsh', 'codex', undefined]) {
    const row = { ...conversation(), ai_harness: harness, codex_thread_id: null }
    const auth = {
      authorizedRequest: async (path: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          assert.deepEqual(JSON.parse(String(init.body)), { collaboration_mode: 'default' })
          return Response.json({ data: row }, { status: 201 })
        }
        if (init?.method === 'PATCH') return envelope(row)
        if (path.endsWith(conversationId)) return envelope({
          ...detail(), conversation: row,
          turns: detail().turns.map(turn => ({ ...turn, codex_thread_id: null, codex_turn_id: null })),
        })
        return envelope({ items: [row] })
      },
    } as unknown as LinkSenseAuthClient
    const client = new LinkSenseCloudClient(auth)
    assert.equal((await client.list()).items[0]?.ai_harness, harness ?? 'codex')
    assert.equal((await client.create()).ai_harness, harness ?? 'codex')
    assert.equal((await client.get(conversationId)).conversation.ai_harness, harness ?? 'codex')
    assert.equal(await client.markRead(conversationId, 'active'), false)
  }
  const unknown = {
    authorizedRequest: async () => envelope({ items: [{ ...conversation(), ai_harness: 'unknown' }] }),
  } as unknown as LinkSenseAuthClient
  await assert.rejects(new LinkSenseCloudClient(unknown).list())
})

test('application conversations and archived snapshots cannot silently opt into model changes', async () => {
  for (const [changes, expected] of [
    [{}, false],
    [{ archive_status: 'archived' }, true],
    [{ application: { id: fileId, name: 'Managed', kind: 'standard' } }, true],
    [{ application: { id: fileId, name: 'Interactive', kind: 'interactive' } }, true],
  ] as const) {
    const auth = {
      authorizedRequest: async () => envelope({ ...detail(), conversation: { ...conversation(), ...changes } }),
    } as unknown as LinkSenseAuthClient
    const result = await new LinkSenseCloudClient(auth).get(conversationId)
    assert.equal(result.conversation.modelLocked, expected)
  }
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

test('cloud footer reads scoped totals and tolerates an instance without the stats endpoint', async () => {
  const stats = { project_name: 'Cloud fixture', tokens: { input_tokens: '1000', output_tokens: '83' } }
  const requests: string[][] = []
  const auth = {
    authorizedRequest: async (path: string, _init: RequestInit, scope: string) => {
      requests.push([path, scope])
      return requests.length === 1 ? envelope(stats) : new Response(null, { status: 404 })
    },
  } as unknown as LinkSenseAuthClient
  const client = new LinkSenseCloudClient(auth)
  assert.deepEqual(await client.sessionStats(conversationId, 'fixture-account'), stats)
  assert.equal(await client.sessionStats(conversationId, 'fixture-account'), null)
  assert.deepEqual(requests, Array.from({ length: 2 }, () =>
    [`/api/v1/conversations/${conversationId}/session-stats`, 'fixture-account']))
})

test('cloud queue uses the same scoped pending requests as Web, including taking one back', async () => {
  const pendingId = '00000000-0000-4000-8000-000000000506'
  const scope = 'fixture-account'
  const pending = {
    id: pendingId,
    conversation_id: conversationId,
    queue_no: 1,
    submitted_by: ownerId,
    input_text: 'After this turn',
    priority_capability_ids: [],
    knowledge_base_ids: [],
    collaboration_mode: 'default',
    status: 'waiting_previous_turn',
    block_code: null,
    idempotency_key: 'queued-follow-up',
    last_start_checked_at: null,
    created_at: '2026-12-10T12:00:00.000Z',
    updated_at: '2026-12-10T12:00:00.000Z',
  }
  const paths: string[] = []
  const queuePath = `/api/v1/conversations/${conversationId}/pending-requests`
  const auth = {
    authorizedRequest: async (path: string, init?: RequestInit, account?: string) => {
      paths.push(path)
      if (init?.method === 'POST') {
        assert.equal(account, scope)
        if (path === queuePath) {
          assert.deepEqual(JSON.parse(String(init.body)), {
            input_text: pending.input_text, priority_capability_ids: [], knowledge_base_ids: [],
            collaboration_mode: 'default', idempotency_key: pending.idempotency_key,
          })
          return Response.json({ data: pending }, { status: 201 })
        }
        assert.equal(path, `${queuePath}/${pendingId}/restore-input`)
        return envelope({
          pending_request_id: pendingId, input_text: pending.input_text,
          priority_capability_ids: [], knowledge_base_ids: [],
        })
      }
      return envelope({
      ...detail(), pending_requests: [pending],
      turns: detail().turns.map(turn => ({ ...turn, idempotency_key: 'promoted-follow-up' })),
      starting_turn: {
        turn_id: turnId, task_kind: 'turn', idempotency_key: 'starting-follow-up',
        input_text: 'A starting turn', created_at: '2026-12-10T12:00:00.000Z',
        message_display: null, attachments: [],
      },
        files: [{ ...conversationFile(), turn_id: null, pending_request_id: pendingId, status: 'pending' }],
      })
    },
  } as unknown as LinkSenseAuthClient
  const client = new LinkSenseCloudClient(auth)
  const input = { conversationId, accountScope: scope, text: pending.input_text, idempotencyKey: pending.idempotency_key }
  await assert.rejects(client.queue({ ...input, accountScope: '' }))
  await assert.rejects(client.queueAction({ conversationId, accountScope: scope, pendingId, action: 'steer' }))
  await client.queue(input)
  const snapshot = await client.get(conversationId, scope)
  assert.deepEqual(snapshot.queuedMessages, [{
    id: pendingId, text: pending.input_text, status: pending.status, attachmentCount: 1, canRecall: true,
  }])
  assert.deepEqual(snapshot.acceptedSubmissionKeys, ['starting-follow-up', 'promoted-follow-up', 'queued-follow-up'])
  assert.deepEqual(await client.queueAction({ conversationId, accountScope: scope, pendingId, action: 'recall' }), {
    text: pending.input_text, priorityCapabilityIds: [], knowledgeBaseIds: [],
  })
  assert.deepEqual(paths, [queuePath, `/api/v1/conversations/${conversationId}`, `${queuePath}/${pendingId}/restore-input`])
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
  assert.equal(snapshot.files[0]?.workspacePath, conversationFile().workspace_relative_path)
  await client.send(conversationId, 'Review the attachment')
  const body = JSON.parse(String(requests[1]?.init?.body)) as Record<string, unknown>
  assert.equal('file_ids' in body, false)
})

test('cloud sends selected skills and knowledge IDs and restores the conversation knowledge selection', async () => {
  const requests: Array<{ path: string; init?: RequestInit; scope?: string }> = []
  const client = new LinkSenseCloudClient({
    authorizedRequest: async (path: string, init?: RequestInit, scope?: string) => {
      requests.push({ path, init, scope })
      if (init?.method !== 'POST') {
        return envelope({ ...detail(), conversation: { ...conversation(), selected_knowledge_base_ids: [fileId] } })
      }
      return Response.json({ data: { turn_id: turnId, accepted: true, status: 'running' } }, { status: 202 })
    },
  } as unknown as LinkSenseAuthClient)
  const selected = ['builtin:capability:linksense-docs', messageId]
  const snapshot = await client.get(conversationId)
  assert.deepEqual(snapshot.conversation.selected_knowledge_base_ids, [fileId])
  await client.send(conversationId, 'Compare', {
    accountScope: 'current-account',
    priorityCapabilityIds: selected,
    knowledgeBaseIds: [fileId],
  })
  assert.equal(requests[1].scope, 'current-account')
  assert.deepEqual(JSON.parse(String(requests[1].init?.body)), {
    input_text: 'Compare',
    priority_capability_ids: selected,
    knowledge_base_ids: [fileId],
    collaboration_mode: 'default',
  })
  await assert.rejects(client.send(conversationId, 'Compare', { priorityCapabilityIds: ['builtin:unknown'] }))
  await assert.rejects(client.send(conversationId, 'Compare', { knowledgeBaseIds: [fileId, fileId] }))
  assert.equal(requests.length, 2)
})

test('cloud send preserves only the explicit active-turn rejection through IPC errors', async () => {
  for (const [status, error_code, params, expected] of [
    [409, 'CONFLICT', { reason_code: 'CONVERSATION_TURN_ACTIVE' }, /^CONVERSATION_TURN_ACTIVE: CONFLICT:/u],
    [409, 'CONFLICT', {}, /^CONFLICT:/u],
    [500, 'CONFLICT', { reason_code: 'CONVERSATION_TURN_ACTIVE' }, /^CONFLICT:/u],
  ] as const) {
    const client = new LinkSenseCloudClient({
      authorizedRequest: async () => Response.json({ error_code, params, message: 'Server response' }, { status }),
    } as unknown as LinkSenseAuthClient)
    await assert.rejects(client.send(conversationId, 'Follow up'), { message: expected })
  }
})

test('desktop submissions require the active account scope, typed identifiers and no extra IPC fields', () => {
  const input = { conversationId, text: 'Compare' }
  assert.equal(cloudSendInputSchema.safeParse(input).success, false)
  const scoped = { ...input, accountScope: 'example', priorityCapabilityIds: [messageId], knowledgeBaseIds: [fileId] }
  assert.equal(cloudSendInputSchema.safeParse(scoped).success, true)
  // The server verifies staged attachments before accepting a file-only turn.
  assert.equal(cloudSendInputSchema.safeParse({ ...scoped, text: '' }).success, true)
  assert.equal(cloudSendInputSchema.safeParse({ ...scoped, knowledgeBaseIds: ['other'] }).success, false)
  assert.equal(cloudSendInputSchema.safeParse({ ...scoped, priorityCapabilityIds: [messageId, messageId] }).success, false)
  assert.equal(cloudSendInputSchema.safeParse({ ...scoped, origin: 'other' }).success, false)
})

test('cloud turn operations wait longer than the durable API runner wait limit', () => {
  // apps/api/src/adapters/runner.ts waits up to 60s for durable start/steer
  // operations; the desktop request budget must cover that plus response time.
  assert.ok(CLOUD_TURN_OPERATION_TIMEOUT_MS > 60_000)
})

test('cloud steering targets only the running turn and validates its receipt without starting a turn', async () => {
  const paths: string[] = []
  const input = { conversationId, turnId, text: 'Keep totals', idempotencyKey: fileId, accountScope: 'current-account' }
  const responses = [
    envelope({ turn_id: turnId, accepted: true }),
    envelope({ turn_id: messageId, accepted: true }),
    Response.json({ error_code: 'TURN_STEER_REQUEST_FAILED' }, { status: 409 }),
  ]
  const client = new LinkSenseCloudClient({
    authorizedRequest: async (path: string, init?: RequestInit, scope?: string) => {
      paths.push(path)
      assert.equal(scope, input.accountScope)
      assert.equal(init?.method, 'POST')
      assert.deepEqual(JSON.parse(String(init.body)), { text: input.text, idempotency_key: fileId })
      return responses.shift()
    },
  } as unknown as LinkSenseAuthClient)
  await client.steer(input)
  await assert.rejects(client.steer(input))
  await assert.rejects(client.steer(input), /TURN_STEER_REQUEST_FAILED/)
  await assert.rejects(client.steer({ ...input, idempotencyKey: 'not-a-uuid' }))
  await assert.rejects(client.steer({ ...input, text: '  ' }))
  assert.deepEqual(paths, Array(3).fill(`/api/v1/conversations/${conversationId}/turns/${turnId}/steer`))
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

test('a timed-out cloud side chat interrupts its child turn with a fresh signal', async () => {
  const child = '00000000-0000-4000-8000-000000000506'
  const controller = new AbortController()
  const timeout = new DOMException('Deadline reached', 'TimeoutError')
  const interrupts: Array<[string, boolean | undefined, string | undefined]> = []
  const auth = {
    authorizedRequest: async (path: string, init?: RequestInit, scope?: string) => {
      if (path.endsWith('/side-chat')) {
        return envelope({ conversation_id: child, parent_conversation_id: conversationId, reference: {
          id: fileId, source_conversation_id: conversationId, source_message_id: messageId,
          selection_text: 'Excerpt', include_recent_messages: true, source_title: 'Cloud task', recent_messages: [],
        } })
      }
      if (path.endsWith('/turns')) {
        return Response.json({ data: { turn_id: turnId, accepted: true, status: 'starting' } }, { status: 202 })
      }
      if (path.endsWith('/interrupt')) {
        interrupts.push([path, init?.signal?.aborted, scope])
        return new Response(null, { status: 202 })
      }
      assert.equal(init?.signal, controller.signal)
      controller.abort(timeout)
      throw timeout
    },
  } as unknown as LinkSenseAuthClient
  await assert.rejects(new LinkSenseCloudClient(auth).askSideChat({
    location: 'cloud', taskId: conversationId, requestId: fileId, accountScope: 'active',
    source: { messageId, text: 'Excerpt' }, question: 'Explain this',
  }, controller.signal, () => {}), error => error === timeout)
  assert.deepEqual(interrupts, [[`/api/v1/conversations/${child}/turns/${turnId}/interrupt`, false, 'active']])
})

test('a cloud side chat aborted before its send receipt only interrupts a matching active child turn', async t => {
  const parentPath = `/api/v1/conversations/${conversationId}`
  const child = '00000000-0000-4000-8000-000000000506'
  const childPath = `/api/v1/conversations/${child}`
  const interruptPath = `${childPath}/turns/${turnId}/interrupt`
  const running = {
    ...detail().turns[0], conversation_id: child, idempotency_key: fileId, status: 'running', completed_at: null,
  }
  const starting = {
    turn_id: turnId, task_kind: 'turn', idempotency_key: fileId,
    input_text: 'Explain this', created_at: running.created_at, message_display: null, attachments: [],
  }
  const childDetail = { ...detail(), conversation: { ...conversation(), id: child }, turns: [], messages: [] }
  const scenarios = [
    { name: 'deadline after a running turn is accepted', data: { turns: [running] }, interrupts: true },
    { name: 'manual stop while reading a starting turn receipt', data: { starting_turn: starting }, interrupts: true, duringReceipt: true },
    { name: 'only completed or unrelated turns', data: {
      starting_turn: { ...starting, turn_id: messageId, idempotency_key: 'another-request' },
      turns: [
        { ...running, status: 'completed', completed_at: running.updated_at },
        { ...running, id: ownerId, idempotency_key: 'another-running-request', sequence_no: 2 },
        { ...running, id: messageId, conversation_id: conversationId, sequence_no: 3 },
      ],
    }, interrupts: false },
    { name: 'no accepted submission', data: {}, interrupts: false },
    { name: 'a different conversation is returned', data: { conversation: conversation(), turns: [running] }, interrupts: false },
    { name: 'the caller is no longer signed into the account', data: null, interrupts: false },
  ]

  for (const { name, data, interrupts, duringReceipt } of scenarios) {
    await t.test(name, async () => {
      const controller = new AbortController()
      const reason = duringReceipt ? new DOMException('Stopped', 'AbortError') : new DOMException('Deadline reached', 'TimeoutError')
      const requests: { path: string; scope?: string; signal?: AbortSignal | null; aborted?: boolean }[] = []
      const auth = {
        authorizedRequest: async (path: string, init?: RequestInit, scope?: string) => {
          requests.push({ path, scope, signal: init?.signal, aborted: init?.signal?.aborted })
          if (path === `${parentPath}/side-chat`) {
            return envelope({ conversation_id: child, parent_conversation_id: conversationId, reference: {
              id: fileId, source_conversation_id: conversationId, source_message_id: messageId,
              selection_text: 'Excerpt', include_recent_messages: true, source_title: 'Cloud task', recent_messages: [],
            } })
          }
          if (path === `${childPath}/turns`) {
            assert.equal(JSON.parse(String(init?.body)).idempotency_key, fileId)
            if (duringReceipt) return new Response(new ReadableStream({
              pull(stream) {
                controller.abort(reason)
                stream.error(reason)
              },
            }), { status: 202 })
            controller.abort(reason)
            throw reason
          }
          if (path === childPath) {
            if (!data) throw new LinkSenseSessionExpiredError()
            return envelope({ ...childDetail, ...data })
          }
          if (path === interruptPath) return new Response(null, { status: 202 })
          assert.fail(`Unexpected request ${path}`)
        },
      } as unknown as LinkSenseAuthClient

      await assert.rejects(new LinkSenseCloudClient(auth).askSideChat({
        location: 'cloud', taskId: conversationId, requestId: fileId, accountScope: 'active',
        source: { messageId, text: 'Excerpt' }, question: 'Explain this',
      }, controller.signal, () => {}), error => error === reason)
      assert.deepEqual(requests.map(({ path }) => path),
        [`${parentPath}/side-chat`, `${childPath}/turns`, childPath, ...(interrupts ? [interruptPath] : [])])
      assert.ok(requests.every(({ scope }) => scope === 'active'))
      assert.ok(requests[2].signal instanceof AbortSignal)
      assert.notEqual(requests[2].signal, controller.signal)
      assert.equal(requests[2].aborted, false)
      if (interrupts) assert.equal(requests[3].signal, requests[2].signal)
    })
  }
})

test('cloud side chat submits a reference to the child thread and reads only its own reply', async () => {
  const signal = AbortSignal.timeout(1_000)
  const child = '00000000-0000-4000-8000-000000000506'
  const reference = '00000000-0000-4000-8000-000000000507'
  const calls: string[] = []
  const updates: string[] = []
  let snapshots = 0
  const auth = {
    authorizedRequest: async (path: string, init?: RequestInit, scope?: string) => {
      assert.equal(scope, 'active')
      calls.push(path)
      if (path.endsWith('/side-chat')) {
        assert.deepEqual(JSON.parse(String(init?.body)), {
          source_message_id: messageId, selection_text: 'The source excerpt', include_recent_messages: true,
        })
        return envelope({ conversation_id: child, parent_conversation_id: conversationId, reference: {
          id: reference, source_conversation_id: conversationId, source_message_id: messageId,
          selection_text: 'The source excerpt', include_recent_messages: true, source_title: 'Cloud task', recent_messages: [],
        } })
      }
      assert.ok(path.startsWith(`/api/v1/conversations/${child}`))
      if (path.endsWith('/attachments')) {
        assert.equal(init?.signal, signal)
        assert.equal(init?.method, 'POST')
        assert.ok(init?.body instanceof FormData)
        const file = init.body.get('file')
        assert.ok(file instanceof File)
        assert.match(file.name, /^image-[a-f0-9]{8}\.png$/u)
        return Response.json({
          data: {
            ...conversationFile(), id: fileId, conversation_id: child,
            status: 'staged', turn_id: null,
          },
        }, { status: 201 })
      }
      if (path.endsWith('/turns')) {
        assert.deepEqual(JSON.parse(String(init?.body)), {
          idempotency_key: fileId, message_display: { kind: 'conversation_reference', reference_id: reference, request: 'Explain this' },
        })
        return Response.json({ data: { turn_id: turnId, accepted: true, status: 'starting' } }, { status: 202 })
      }
      if (path.includes('/events?')) {
        const parentEvent = {
          id: messageId, conversation_id: child, turn_id: turnId, visibility: 'user_visible',
          created_at: '2026-12-10T12:00:00.000Z',
        }
        return new Response([
          { ...parentEvent, sequence_no: 9, sse_event_id: `${child}:9`, event_type: 'conversation.message.delta',
            payload: { schema_version: 1, role: 'assistant', message_id: messageId, delta: 'Finished.' } },
          { ...parentEvent, sequence_no: 10, sse_event_id: `${child}:10`, event_type: 'conversation.completed',
            payload: { schema_version: 1, turn_id: turnId, codex_turn_id: 'turn-1', status: 'completed' } },
        ].map(event => `id: ${event.sse_event_id}\nevent: message\ndata: ${JSON.stringify(event)}\n\n`).join(''),
        { headers: { 'content-type': 'text/event-stream' } })
      }
      const snapshot = detail()
      if (++snapshots === 1) return envelope({
        ...snapshot, conversation: { ...snapshot.conversation, id: child }, turns: [], messages: [], last_event_id: `${child}:8`,
      })
      return envelope({
        ...snapshot, conversation: { ...snapshot.conversation, id: child },
        turns: snapshot.turns.map(turn => ({ ...turn, conversation_id: child,
          ...(snapshots > 2 ? { status: 'failed', error_message: 'Budget exhausted on workspace 7' } : {}),
        })),
        messages: snapshot.messages.map(message => ({ ...message, conversation_id: child })),
      })
    },
  } as unknown as LinkSenseAuthClient
  const result = await new LinkSenseCloudClient(auth).askSideChat({
    location: 'cloud', taskId: conversationId, requestId: fileId, accountScope: 'active',
    source: { messageId, text: 'The source excerpt' }, question: 'Explain this',
    attachments: [{ type: 'image', name: 'screen.png', mime_type: 'image/png', data: 'QUJD' }],
  }, signal, text => updates.push(text))
  assert.equal(result, 'Finished.')
  assert.deepEqual(updates, ['Finished.'])
  assert.deepEqual(calls, [
    `/api/v1/conversations/${conversationId}/side-chat`,
    `/api/v1/conversations/${child}/attachments`,
    `/api/v1/conversations/${child}/turns`,
    `/api/v1/conversations/${child}`,
    `/api/v1/conversations/${child}/events?last_event_id=${encodeURIComponent(child + ':8')}`,
    `/api/v1/conversations/${child}`,
  ])
  await assert.rejects(new LinkSenseCloudClient(auth).askSideChat({
    location: 'cloud', taskId: conversationId, requestId: fileId, accountScope: 'active',
    source: { messageId, text: 'The source excerpt' }, question: 'Explain this',
  }, signal, () => {}), /Budget exhausted on workspace 7/)
})

test('opening a completed cloud task acknowledges only its read flag on the active account', async () => {
  let writes = 0
  const auth = {
    authorizedRequest: async (path: string, init: RequestInit, scope: string) => {
      assert.equal(path, '/api/v1/conversations/' + conversationId)
      assert.equal(scope, 'active')
      assert.equal(init.method, 'PATCH')
      assert.deepEqual(JSON.parse(String(init.body)), { completion_read: true })
      writes++
      return envelope(conversation())
    },
  } as unknown as LinkSenseAuthClient
  const client = new LinkSenseCloudClient(auth)
  await assert.rejects(client.markRead('../unrelated', 'active'))
  await assert.rejects(client.markRead(conversationId, ''))
  assert.equal(await client.markRead(conversationId, 'active'), false)
  assert.equal(writes, 1)
})

test('renaming a cloud chat patches only its title within the current account scope', async () => {
  const calls: string[] = []
  const auth = {
    authorizedRequest: async (path: string, init: RequestInit, scope: string) => {
      assert.equal(path, '/api/v1/conversations/' + conversationId)
      assert.equal(init.method, 'PATCH')
      assert.ok(init.signal)
      assert.deepEqual(JSON.parse(String(init.body)), { title: 'Project review' })
      calls.push(scope)
      return envelope({ ...conversation(), id: scope === 'different-response' ? ownerId : conversationId,
        title: 'Project review', title_source: 'manual' })
    },
  } as unknown as LinkSenseAuthClient
  const client = new LinkSenseCloudClient(auth)
  assert.equal((await client.rename(conversationId, ' Project review ', 'active')).title, 'Project review')
  await assert.rejects(client.rename('../another', 'Project review', 'active'))
  await assert.rejects(client.rename(conversationId, '  ', 'active'))
  await assert.rejects(client.rename(conversationId, 'x'.repeat(241), 'active'))
  await assert.rejects(client.rename(conversationId, 'Project review', ''))
  await assert.rejects(client.rename(conversationId, 'Project review', 'different-response'))
  assert.deepEqual(calls, ['active', 'different-response'])
})

test('the cloud client keeps nested provider reasons while excluding headers and secrets', async () => {
  const client = new LinkSenseCloudClient({
    authorizedRequest: async () => Response.json({ error: { message: 'Project disabled. Bearer example-value', debug: 'not public' } },
      { status: 403 }),
  } as unknown as LinkSenseAuthClient)
  await assert.rejects(client.send(conversationId, 'Follow up'), { message: 'Project disabled. Bearer [redacted]' })
})

test('cloud requests and stopped event streams keep safe error text even without a JSON envelope', async () => {
  const client = new LinkSenseCloudClient({
    authorizedRequest: async () => new Response('Workspace disabled', { status: 403 }),
  } as unknown as LinkSenseAuthClient)
  await assert.rejects(client.send(conversationId, 'Follow up'), { message: 'Workspace disabled' })
  const states: unknown[] = []
  await client.stream(conversationId, null, new AbortController().signal, () => assert.fail(),
    (state, error) => states.push({ state, error }))
  assert.deepEqual(states, [{ state: 'stopped', error: 'Workspace disabled' }])
})
