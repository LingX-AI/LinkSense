import assert from 'node:assert/strict'
import test from 'node:test'

import { nativeConversationEventSchema, type ConversationEvent } from '@linksense/shared'
import type { LinkSenseCloudDetail, LinkSenseCloudSendInput } from '../src/shared/linksense'
import { submitCloudDraft, type CloudSubmission } from '../src/renderer/src/cloudSubmission.ts'
import type { Message } from '../src/shared/protocol'

import {
  type CloudTranscript,
  applyCloudEvent,
  cloudContextCompacting,
  cloudEventNeedsAuthoritativeRefresh,
  cloudOutputByMessage,
  cloudOutputByTurn,
  cloudSteerTarget,
  isCloudTerminalEvent,
  transcriptFromCloud,
} from '../src/renderer/src/cloudEvents.ts'
import {
  cloudFilePart, cloudFilesFromParts, cloudMentionIndex, cloudMentionResults, cloudMentionResultsFromIndex,
} from '../src/renderer/src/cloudFilePresentation.ts'
import { latestPlan } from '../src/renderer/src/runtimePresentation.ts'

test('a manual cloud title survives a delayed naming event and a pre-rename snapshot', () => {
  const stale = runningDetail()
  const manual = transcriptFromCloud({ ...stale, conversation: { ...stale.conversation,
    title: 'My cloud review', title_source: 'manual' } })
  const replay = applyCloudEvent(manual, { event_type: 'conversation.title.updated',
    payload: { title: 'Late suggested name' } })
  assert.equal(replay.title, 'My cloud review')
  assert.equal(transcriptFromCloud(stale, replay).title, 'My cloud review')
})

const conversationId = '00000000-0000-4000-8000-000000000010'
const turnId = '00000000-0000-4000-8000-000000000011'
const messageId = '00000000-0000-4000-8000-000000000012'

test('cloud usage follows the turn and appears once on its latest assistant message', () => {
  const transcript = transcriptFromCloud(runningDetail())
  const live = transcript.messages.find(message => message.role === 'assistant')
  assert.ok(live)
  const earlier = { ...live, id: 'earlier-assistant', status: 'done' as const }
  const other = { ...live, id: 'other-assistant', cloudTurnId: 'other-turn' }
  const exact = '9007199254740993'
  const outputs = cloudOutputByTurn([{ turn_id: turnId, output_tokens: '1' }, { turn_id: turnId, output_tokens: (BigInt(exact) - 1n).toString() }])
  assert.deepEqual(cloudOutputByMessage([earlier, live, other], outputs),
    new Map([[live.id, BigInt(exact)]]))
  assert.equal(cloudOutputByMessage(transcript.messages, cloudOutputByTurn(undefined)), undefined)
})

function runningDetail(): LinkSenseCloudDetail {
  return {
    conversation: {
      id: conversationId,
      title: 'Review desktop architecture',
      project_id: null,
      execution_status: 'running',
      last_turn_status: 'running',
      has_unread_completion: false,
      last_run_at: '2026-12-10T12:00:00.000Z',
      created_at: '2026-12-10T11:00:00.000Z',
      updated_at: '2026-12-10T12:00:00.000Z',
    },
    messages: [
      {
        id: messageId,
        conversation_id: conversationId,
        turn_id: turnId,
        sequence_no: 1,
        role: 'user',
        content_text: 'Review it',
        created_at: '2026-12-10T11:59:00.000Z',
        updated_at: '2026-12-10T11:59:00.000Z',
      },
    ],
    turns: [
      {
        id: turnId,
        conversation_id: conversationId,
        sequence_no: 1,
        status: 'running',
        task_kind: 'turn',
        error_code: null,
        error_message: null,
        started_at: '2026-12-10T11:59:00.000Z',
        completed_at: null,
      },
    ],
    startingTurn: null,
    userInputRequests: [],
    planReviews: [],
    events: [],
    files: [],
    lastEventId: `${conversationId}:3`,
  }
}

test('opening a paged cloud task keeps older artifact-only rows out of the current timeline', () => {
  const detail = runningDetail()
  const turns = Array.from({ length: 21 }, (_, i) => ({
    ...detail.turns[0], id: 'turn-' + String(i + 1), sequence_no: i + 1, status: 'completed' as const,
  }))
  const attachment = {
    id: 'attachment', conversation_id: conversationId, turn_id: turns[20].id,
    kind: 'attachment' as const, source: 'user_upload' as const, status: 'bound' as const,
    filename: 'prompt.pdf', mime_type: null, size_bytes: 10, downloadable: true, created_at: '', updated_at: '',
  }
  const artifact = {
    ...attachment, id: 'latest-file', kind: 'artifact' as const, source: 'agent_generated' as const,
    status: 'registered' as const, filename: 'latest.md',
  }
  const files = [attachment, artifact, { ...artifact, id: 'old-file', turn_id: turns[0].id, filename: 'old.md' }]
  const current = {
    ...detail,
    conversation: { ...detail.conversation, execution_status: 'completed' as const },
    turns,
    files,
    messages: turns.slice(1).map(turn => ({
      ...detail.messages[0], id: 'message-' + turn.id, turn_id: turn.id, sequence_no: turn.sequence_no, content_text: '',
    })),
  }
  const renderedFiles = (snapshot: LinkSenseCloudDetail) => transcriptFromCloud(snapshot).messages.flatMap(message =>
    cloudFilesFromParts(message.parts, 'cloud.artifact').map(file => file.filename))
  assert.deepEqual(renderedFiles(current), ['latest.md'])
  assert.deepEqual(cloudFilesFromParts(transcriptFromCloud(current).messages.at(-2)!.parts, 'cloud.attachment')
    .map(file => file.filename), ['prompt.pdf'])
  const history = {
    scope_id: turns[0].id, turn_ids: turns.map(turn => turn.id),
    index: turns.map(turn => ({
      turn_id: turn.id, sequence_no: turn.sequence_no, message_id: null, created_at: turn.started_at, has_content: false,
    })),
  }
  assert.deepEqual(renderedFiles({ ...current, history }), ['old.md', 'latest.md'])
})

test('transcriptFromCloud preserves persisted messages and running turn state', () => {
  const transcript = transcriptFromCloud(runningDetail())
  assert.equal(transcript.messages[0]?.parts[0]?.type, 'text')
  assert.equal(transcript.busy, true)
  assert.equal(transcript.activeTurnId, turnId)
  assert.equal(transcript.title, 'Review desktop architecture')
})

test('alternative agents own restored messages and live replies independently of the server default', () => {
  for (const agent of ['pi', 'claude', 'ai-sdk', 'dsh'] as const) {
    const detail = runningDetail()
    detail.conversation.ai_harness = agent
    detail.turns[0]!.collaboration_mode = 'default'
    const snapshot = transcriptFromCloud(detail)
    assert.deepEqual(snapshot.messages.map(message => message.agent), [agent, agent])
    const streamed = applyCloudEvent({ ...snapshot, messages: [] }, {
      event_type: 'conversation.message.delta', conversation_id: conversationId,
      turn_id: turnId, sse_event_id: conversationId + ':4',
      payload: { schema_version: 1, role: 'assistant', message_id: messageId, delta: 'OK' },
    } as ConversationEvent)
    assert.equal(streamed.messages[0]?.agent, agent)
    assert.equal(cloudSteerTarget(streamed, 'codex'), agent === 'dsh' ? null : turnId)
  }
  assert.equal(cloudSteerTarget(transcriptFromCloud(runningDetail()), 'dsh'), turnId)
})

for (const agent of ['pi', 'claude', 'ai-sdk'] as const) {
  test(agent + ' steering requires the same ordinary turn and stops for Plan, Goal or interruption', () => {
    const detail = runningDetail()
    detail.conversation.ai_harness = agent
    for (const changes of [
      { collaboration_mode: 'plan' }, { task_kind: 'goal' }, { task_kind: 'compact' },
      { interruptRequested: true },
    ] as const) {
      const turns = detail.turns.map(turn => ({ ...turn, ...changes }))
      assert.equal(cloudSteerTarget(transcriptFromCloud({ ...detail, turns }), agent), null)
    }
    assert.equal(cloudSteerTarget(transcriptFromCloud({ ...detail, hasActiveGoal: true }), agent), null)
    const snapshot = transcriptFromCloud(detail)
    assert.equal(cloudSteerTarget({ ...snapshot, activeTurnId: 'next' }, agent), null)
  })
}

test('cloud delta events append to the active assistant without a render per token', () => {
  const first = applyCloudEvent(
    {
      messages: [
        {
          id: 'optimistic-assistant',
          task_id: conversationId,
          role: 'assistant',
          agent: 'codex',
          parts: [],
          created_at: '2026-12-10T12:00:00.000Z',
          status: 'streaming',
        },
      ],
      busy: true,
      title: null,
      status: 'running',
      activeTurnId: turnId,
      error: null,
      userInputRequests: [],
      planReviews: [],
    },
    {
      event_type: 'conversation.message.delta',
      sse_event_id: `${conversationId}:4`,
      conversation_id: conversationId,
      turn_id: turnId,
      payload: {
        schema_version: 1,
        message_id: messageId,
        role: 'assistant',
        delta: 'The ',
      },
    } as ConversationEvent,
  )
  const second = applyCloudEvent(first, {
    event_type: 'conversation.message.delta',
    sse_event_id: `${conversationId}:5`,
    conversation_id: conversationId,
    turn_id: turnId,
    payload: {
      schema_version: 1,
      message_id: messageId,
      role: 'assistant',
      delta: 'desktop is native.',
    },
  } as ConversationEvent)
  const part = second.messages[0]?.parts[0]
  assert.equal(part?.type, 'text')
  assert.equal(part?.type === 'text' ? part.text : '', 'The desktop is native.')
})

test('native turn start keeps the LinkSense turn id used by interrupt', () => {
  const codexTurnId = '01a25fd0-6026-7852-8239-f45192e59357'
  const next = applyCloudEvent(
    {
      messages: [],
      busy: false,
      title: null,
      status: null,
      activeTurnId: null,
      error: null,
      userInputRequests: [],
      planReviews: [],
    },
    {
      event_type: 'turn/started',
      sse_event_id: `${conversationId}:2`,
      conversation_id: conversationId,
      turn_id: turnId,
      payload: {
        schema_version: 2,
        source: 'codex_app_server',
        method: 'turn/started',
        params: {
          threadId: 'thread-1',
          turn: {
            id: codexTurnId,
            status: 'inProgress',
          },
        },
      },
    } as ConversationEvent,
  )
  assert.equal(next.status, 'running')
  assert.equal(next.activeTurnId, turnId)
  assert.notEqual(next.activeTurnId, codexTurnId)
})

test('native completion settles the stream and is terminal', () => {
  const event = {
    event_type: 'turn/completed',
    sse_event_id: `${conversationId}:6`,
    conversation_id: conversationId,
    turn_id: turnId,
    payload: {
      schema_version: 2,
      source: 'codex_app_server',
      method: 'turn/completed',
      params: {
        threadId: 'thread-1',
        turn: {
          id: turnId,
          status: 'completed',
          items: [],
        },
      },
    },
  } as ConversationEvent
  const next = applyCloudEvent(
    {
      messages: [
        {
          id: 'assistant',
          task_id: conversationId,
          role: 'assistant',
          agent: 'codex',
          parts: [{ type: 'text', text: 'Done' }],
          created_at: '2026-12-10T12:00:00.000Z',
          status: 'streaming',
        },
      ],
      busy: true,
      title: 'Task',
      status: 'running',
      activeTurnId: turnId,
      error: null,
      userInputRequests: [],
      planReviews: [],
    },
    event,
  )
  assert.equal(next.busy, false)
  assert.equal(next.messages[0]?.status, 'done')
  assert.equal(next.status, 'completed')
  assert.equal(isCloudTerminalEvent(event), true)
})

test('cloud transcript attaches persisted files to the correct messages', () => {
  const attachment = {
    id: '00000000-0000-4000-8000-000000000021',
    conversation_id: conversationId,
    turn_id: turnId,
    kind: 'attachment' as const,
    source: 'user_upload' as const,
    status: 'bound' as const,
    filename: 'brief.md',
    workspacePath: 'input/brief.md',
    mime_type: 'text/markdown',
    size_bytes: 12,
    downloadable: false,
    created_at: '2026-12-10T11:58:00.000Z',
    updated_at: '2026-12-10T11:58:00.000Z',
  }
  const artifact = {
    ...attachment,
    id: '00000000-0000-4000-8000-000000000022',
    kind: 'artifact' as const,
    source: 'agent_generated' as const,
    status: 'registered' as const,
    filename: 'report.md',
    workspacePath: 'output/report.md',
    size_bytes: 24,
    downloadable: true,
  }
  const transcript = transcriptFromCloud({
    conversation: {
      id: conversationId,
      title: 'Files',
      project_id: null,
      execution_status: 'completed',
      last_turn_status: 'completed',
      has_unread_completion: false,
      last_run_at: '2026-12-10T12:00:00.000Z',
      created_at: '2026-12-10T11:00:00.000Z',
      updated_at: '2026-12-10T12:00:00.000Z',
    },
    messages: [
      {
        id: messageId,
        conversation_id: conversationId,
        turn_id: turnId,
        sequence_no: 1,
        role: 'user',
        content_text: 'Read this',
        created_at: '2026-12-10T11:59:00.000Z',
        updated_at: '2026-12-10T11:59:00.000Z',
      },
      {
        id: '00000000-0000-4000-8000-000000000023',
        conversation_id: conversationId,
        turn_id: turnId,
        sequence_no: 2,
        role: 'assistant',
        content_text: 'Done',
        created_at: '2026-12-10T11:59:30.000Z',
        updated_at: '2026-12-10T11:59:30.000Z',
      },
      {
        id: '00000000-0000-4000-8000-000000000024',
        conversation_id: conversationId,
        turn_id: turnId,
        sequence_no: 3,
        role: 'user',
        usage_type: 'steer_current_turn',
        content_text: 'Also include totals',
        created_at: '2026-12-10T11:59:32.000Z',
        updated_at: '2026-12-10T11:59:32.000Z',
      },
    ],
    turns: [],
    startingTurn: null,
    userInputRequests: [],
    planReviews: [],
    files: [attachment, artifact],
    events: [],
    lastEventId: null,
  })
  assert.deepEqual(
    cloudFilesFromParts(transcript.messages[0]?.parts ?? [], 'cloud.attachment'),
    [attachment],
  )
  assert.deepEqual(
    cloudFilesFromParts(transcript.messages[1]?.parts ?? [], 'cloud.artifact'),
    [artifact],
  )
  assert.deepEqual(cloudMentionResults(conversationId, transcript.messages, '').map(item => item.path),
    ['input', 'output'])
  assert.deepEqual(cloudMentionResults(conversationId, transcript.messages, 'input/').map(item => item.path), ['input/brief.md'])
  assert.deepEqual(cloudMentionResults(conversationId, transcript.messages, 'output/rep').map(item => item.path), ['output/report.md'])
  assert.deepEqual(cloudMentionResults(conversationId, transcript.messages, 'input/report'), [])
  assert.deepEqual(cloudMentionResults(conversationId, transcript.messages, 'bri').map(item => item.path), ['input/brief.md'])
  const index = cloudMentionIndex(conversationId, transcript.messages)
  assert.deepEqual(cloudMentionResultsFromIndex(index, 'output/rep').map(item => item.path), ['output/report.md'])
  const mixed = { ...transcript.messages[0], parts: [
    cloudFilePart('cloud.attachment', { ...attachment, conversation_id: 'another' }),
    ...['../secret', '/root/test', '.private/file', 'a\\b', undefined].map(workspacePath =>
      cloudFilePart('cloud.attachment', { ...attachment, workspacePath })),
  ] }
  assert.deepEqual(cloudMentionResults(conversationId, [mixed], ''), [])
  assert.deepEqual(transcript.messages[2]?.parts, [{ type: 'text', text: 'Also include totals' }])
  assert.equal(
    cloudFilesFromParts(transcript.messages[0]?.parts ?? [], 'cloud.artifact').length,
    0,
  )
})

const eventBase = {
  id: '00000000-0000-4000-8000-000000000015',
  conversation_id: conversationId, turn_id: turnId,
  sequence_no: 4, sse_event_id: conversationId + ':4',
  visibility: 'user_visible', created_at: '2026-12-10T11:59:01.000Z',
} as const

const answerId = '00000000-0000-4000-8000-000000000016'
function progress(event_type: 'conversation.tool.started' | 'conversation.tool.completed'): ConversationEvent {
  return {
    ...eventBase, event_type,
    payload: { schema_version: 1, item_id: 'a', action: 'read', safe_summary: 'checked the table' },
  }
}
function deltaEvent(delta: string): ConversationEvent {
  return {
    ...eventBase, event_type: 'conversation.message.delta',
    payload: { schema_version: 1, message_id: answerId, role: 'assistant', delta },
  }
}
const emptyLive: CloudTranscript = {
  messages: [], busy: true, title: null, status: 'running', activeTurnId: turnId, error: null,
  userInputRequests: [], planReviews: [],
}

test('a completing cloud turn stays busy while its queue head is waiting to start', () => {
  const queued = { id: 'next', text: 'Continue', status: 'waiting_previous_turn' as const, attachmentCount: 0, canRecall: true }
  const event: ConversationEvent = {
    ...eventBase, event_type: 'conversation.status.changed',
    payload: { schema_version: 1, conversation_execution_status: 'completed', turn_id: turnId, turn_status: 'completed' },
  }
  const advancing = applyCloudEvent({ ...emptyLive, queuedMessages: [queued] }, event)
  assert.equal(advancing.status, 'pending')
  assert.equal(advancing.busy, true)
  assert.equal(advancing.activeTurnId, null)
  const blocked = { ...queued, id: 'first', status: 'blocked_preflight' as const }
  const stopped = applyCloudEvent({ ...emptyLive, queuedMessages: [blocked, queued] }, event)
  assert.equal(stopped.status, 'completed')
  assert.equal(stopped.busy, false)

  const detail = runningDetail()
  detail.conversation.execution_status = 'pending'
  detail.turns[0].status = 'completed'
  assert.equal(transcriptFromCloud({ ...detail, queuedMessages: [queued] }, advancing).busy, true)
  assert.equal(transcriptFromCloud({ ...detail, queuedMessages: [blocked, queued] }, advancing).busy, false)
  assert.equal(transcriptFromCloud({ ...detail, queuedMessages: [] }, advancing).busy, false)

  const secondTurnId = '00000000-0000-4000-8000-000000000019'
  const started: ConversationEvent = {
    ...eventBase, turn_id: secondTurnId, event_type: 'conversation.status.changed',
    payload: { schema_version: 1, turn_id: secondTurnId, turn_status: 'running', conversation_execution_status: 'running' },
  }
  assert.equal(cloudEventNeedsAuthoritativeRefresh(advancing, started), true)
  const next = applyCloudEvent(advancing, started)
  assert.equal(next.activeTurnId, secondTurnId)
  assert.equal(applyCloudEvent(next, event), next)
})

test('failed and denied cloud tools keep their outcomes in the live transcript and on reopen', () => {
  for (const outcome of ['failed', 'denied'] as const) {
    const started = progress('conversation.tool.started')
    const ended: ConversationEvent = {
      ...eventBase, event_type: 'conversation.tool.completed',
      payload: { schema_version: 1, item_id: 'a', action: 'read', safe_summary: 'checked the table',
        tool_activity: 'read', tool_outcome: outcome },
    }
    const view = applyCloudEvent(applyCloudEvent(applyCloudEvent(emptyLive, started), ended), started)
    const part = view.messages.flatMap(message => message.parts).find(part => part.type === 'tool_call')
    assert.equal(part?.status, outcome)
    const detail = runningDetail()
    detail.events.push(started, ended)
    const reopened = transcriptFromCloud(detail).messages.flatMap(message => message.parts)
      .find(part => part.type === 'tool_call')
    assert.equal(reopened?.status, outcome)
  }
})

test('cloud retries change delivery only after a proven rejection and reuse the original key', async () => {
  for (const [firstDelivery, selectedDelivery, message, retryWith] of [
    ['send', 'queue', 'CONVERSATION_TURN_ACTIVE: CONFLICT: A turn is active', 'queue'],
    ['send', 'queue', 'CONFLICT: A different conflict', 'send'],
    ['send', 'queue', 'Connection lost after submit', 'send'],
    ['queue', 'send', 'PENDING_REQUEST_LIMIT_REACHED: Queue is full', 'send'],
  ] as const) {
    const attempted: Array<{ delivery: 'send' | 'queue'; key?: string }> = []
    const saved: CloudSubmission[] = []
    let accepted: string | undefined
    const unexpectedAttachment = async () => assert.fail('No attachments in this draft')
    const detail = runningDetail()
    const activeTurnRejection = firstDelivery === 'send' && retryWith === 'queue'
    if (activeTurnRejection) {
      detail.conversation.execution_status = 'completed'
      detail.turns[0].status = 'completed'
    }
    if (firstDelivery === 'queue') {
      detail.conversation.execution_status = 'pending'
      detail.turns[0].status = 'completed'
      detail.queuedMessages = [{
        id: 'blocked', text: 'Retry later', status: 'blocked_preflight', attachmentCount: 0, canRecall: true,
      }]
    }
    const api = {
      linksenseCloudGet: async () => ({ ...detail, acceptedSubmissionKeys: accepted ? [accepted] : [] }),
      linksenseCloudSend: async (input: LinkSenseCloudSendInput) => {
        attempted.push({ delivery: 'send', key: input.idempotencyKey })
        if (attempted.length === 1) throw new Error(message)
        return { turnId, status: 'running' as const }
      },
      linksenseCloudQueue: async (input: LinkSenseCloudSendInput) => {
        attempted.push({ delivery: 'queue', key: input.idempotencyKey })
        if (attempted.length === 1) throw new Error(message)
      },
      linksenseCloudRemoveAttachment: unexpectedAttachment,
      linksenseCloudUploadAttachment: unexpectedAttachment,
      linksenseCloudUploadPastedImage: unexpectedAttachment,
    }
    const options = {
      input: { conversationId, text: 'One follow-up' },
      draft: { text: 'One follow-up', fileNames: [] },
      files: [],
      annotationUploads: [],
      hasCurrentAccount: () => true,
      onUpload: unexpectedAttachment,
      saveAnnotationUploads: unexpectedAttachment,
      saveSubmission: (submission: CloudSubmission) => { saved.push(submission) },
    }
    await assert.rejects(submitCloudDraft(api, { ...options, delivery: firstDelivery, previous: null }))
    const previous = saved.at(-1)
    assert.ok(previous)
    accepted = previous.id
    const reconciled = await submitCloudDraft(api, { ...options, delivery: selectedDelivery, previous })
    assert.ok(reconciled.confirmed)
    assert.equal(attempted.length, 1)

    accepted = undefined
    if (activeTurnRejection) {
      detail.conversation.execution_status = 'running'
      detail.turns[0].status = 'running'
    }
    await submitCloudDraft(api, { ...options, delivery: selectedDelivery, previous })
    assert.deepEqual(attempted, [
      { delivery: firstDelivery, key: previous.id },
      { delivery: retryWith, key: previous.id },
    ])
  }
})

function contextUsageEvent(
  sequence: number,
  usedTokens: number,
  changes: Partial<Pick<ConversationEvent, 'conversation_id' | 'turn_id' | 'created_at' | 'visibility'>> = {},
  modelContextWindow: number | null = 200_000,
): ConversationEvent {
  return nativeConversationEventSchema.parse({
    ...eventBase,
    ...changes,
    sequence_no: sequence,
    sse_event_id: conversationId + ':' + sequence,
    event_type: 'thread/tokenUsage/updated',
    payload: {
      schema_version: 2,
      source: 'codex_app_server',
      method: 'thread/tokenUsage/updated',
      params: { threadId: 'thread-codex', turnId: 'turn-codex', tokenUsage: {
        total: { totalTokens: 50_000, inputTokens: 45_000, cachedInputTokens: 2000, outputTokens: 5000, reasoningOutputTokens: 500 },
        last: { totalTokens: usedTokens, inputTokens: usedTokens, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
        modelContextWindow,
      } },
    },
  })
}

test('cloud context snapshot restores scope and confirmed usage even when details omit events', () => {
  const detail = runningDetail()
  detail.modelContextUsage = { usedTokens: 0, modelContextWindow: 200_000, updatedAt: '2026-12-10T11:59:02.000Z' }
  assert.deepEqual(transcriptFromCloud(detail).contextUsage, { usedTokens: 0, modelContextWindow: 200_000, breakdown: null })
  detail.events = [contextUsageEvent(8, 20_000)]
  assert.equal(transcriptFromCloud(detail).contextUsage?.usedTokens, 0)
  const fromEvent = transcriptFromCloud({ ...detail, modelContextUsage: null, events: [contextUsageEvent(8, 20_000), contextUsageEvent(5, 12_000)] })
  assert.deepEqual(fromEvent.contextUsage, { usedTokens: 20_000, modelContextWindow: 200_000,
    breakdown: { inputTokens: 20_000, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 } })
  assert.equal(transcriptFromCloud(runningDetail()).contextUsage, null)
})

test('all cloud agents restore request usage and ignore stale detail responses', () => {
  for (const harness of ['codex', 'pi', 'claude', 'ai-sdk', 'dsh'] as const) {
    const existing = runningDetail()
    const detail = { ...existing, conversation: { ...existing.conversation, ai_harness: harness } }
    const breakdown = { inputTokens: 40_000, cachedInputTokens: 10_000, outputTokens: 12_000, reasoningOutputTokens: 2000 }
    const reading = { model: 'model-a', measurementMethod: 'provider' as const, usedTokens: 52_000,
      modelContextWindow: null, breakdown }
    const reopened = transcriptFromCloud({
      ...detail, modelContextUsage: { ...reading, updatedAt: '2026-12-10T12:00:00.000Z' },
    })
    assert.deepEqual(reopened.contextUsage, { ...reading, request: true })
    assert.deepEqual(transcriptFromCloud({
      ...detail, modelContextUsage: { usedTokens: 123, modelContextWindow: null, updatedAt: '2026-12-10T11:59:00.000Z' },
    }, reopened).contextUsage, reopened.contextUsage)
    assert.equal(transcriptFromCloud({ ...detail, conversation: { ...detail.conversation, id: messageId } }, reopened).contextUsage, null)
    assert.equal(transcriptFromCloud(detail).contextUsage, null)
  }
})

test('an earlier Codex usage event gains model identity from its own settled turn on refresh', () => {
  const detail = runningDetail()
  const reading = contextUsageEvent(8, 20_000, {}, null)
  const live = applyCloudEvent(transcriptFromCloud(detail), reading)
  assert.equal(live.contextUsage?.model, undefined)
  const refreshed = transcriptFromCloud({
    ...detail,
    turns: detail.turns.map(turn => ({ ...turn, model: 'model-a' })),
    events: [reading],
  }, live)
  assert.equal(refreshed.contextUsage?.model, 'model-a')
  assert.equal(refreshed.contextUsage?.modelContextWindow, null)
})

test('cloud meter ignores replays, other conversations, redacted events and superseded snapshots', () => {
  const detail = runningDetail()
  const loaded = transcriptFromCloud(detail)
  const first = applyCloudEvent(loaded, contextUsageEvent(7, 10_000))
  assert.equal(first.contextUsage?.usedTokens, 10_000)
  assert.equal(applyCloudEvent(first, contextUsageEvent(7, 20_000)), first)
  assert.equal(applyCloudEvent(first, contextUsageEvent(6, 20_000)), first)
  assert.equal(applyCloudEvent(first, contextUsageEvent(8, 20_000, { conversation_id: messageId })), first)
  assert.equal(applyCloudEvent(first, contextUsageEvent(8, 20_000, { visibility: 'internal_sanitized' })), first)
  const alternative = transcriptFromCloud({ ...detail, conversation: { ...detail.conversation, ai_harness: 'claude' } })
  assert.equal(applyCloudEvent(alternative, contextUsageEvent(8, 20_000)), alternative)
  // Native updates can report less after compaction. A fetch started earlier must not undo it.
  const latest = applyCloudEvent(first, contextUsageEvent(9, 4000))
  assert.equal(latest.contextUsage?.usedTokens, 4000)
  const refreshed = transcriptFromCloud({ ...detail, events: [contextUsageEvent(7, 10_000)] }, latest)
  assert.deepEqual(refreshed.contextUsage, latest.contextUsage)
  const missing = transcriptFromCloud({ ...detail, conversation: { ...detail.conversation, id: messageId } }, latest)
  assert.equal(missing.contextUsage, null)
})

test('the cloud context panel keeps the latest public native compaction after refresh', () => {
  const at = '2026-12-10T12:03:00.000Z'
  const finished = nativeConversationEventSchema.parse({
    ...eventBase,
    created_at: at,
    event_type: 'item/completed',
    payload: {
      schema_version: 2, source: 'codex_app_server', method: 'item/completed',
      params: { threadId: 'thread-codex', turnId: 'turn-codex', item: { type: 'contextCompaction', id: 'compacted' } },
    },
  })
  const detail = runningDetail()
  const loaded = transcriptFromCloud(detail)
  assert.equal(applyCloudEvent(loaded, { ...finished, visibility: 'internal_sanitized' }), loaded)
  assert.equal(applyCloudEvent(loaded, { ...finished, conversation_id: messageId }), loaded)
  const live = applyCloudEvent(loaded, finished)
  assert.equal(live.contextCompactedAt, at)
  assert.equal(cloudContextCompacting(live), false)
  assert.equal(transcriptFromCloud(detail, live).contextCompactedAt, at)
  assert.equal(transcriptFromCloud({ ...detail, events: [finished] }).contextCompactedAt, at)
})

test('cloud native compaction exposes a live status until the public completion event', () => {
  const started = nativeConversationEventSchema.parse({
    ...eventBase,
    event_type: 'item/started',
    payload: {
      schema_version: 2, source: 'codex_app_server', method: 'item/started',
      params: { threadId: 'thread-codex', turnId: 'turn-codex', item: { type: 'contextCompaction', id: 'compacting' } },
    },
  })
  const loaded = transcriptFromCloud(runningDetail())
  const active = applyCloudEvent(loaded, started)
  assert.equal(cloudContextCompacting(active), true)
  assert.equal(cloudContextCompacting(transcriptFromCloud({ ...runningDetail(), events: [started] })), true)
  const finished = nativeConversationEventSchema.parse({
    ...started,
    created_at: '2026-12-10T12:03:00.000Z',
    event_type: 'item/completed',
    payload: {
      schema_version: 2, source: 'codex_app_server', method: 'item/completed',
      params: { threadId: 'thread-codex', turnId: 'turn-codex', item: { type: 'contextCompaction', id: 'compacting' } },
    },
  })
  assert.equal(cloudContextCompacting(applyCloudEvent(active, finished)), false)
})

test('an interrupted previous turn cannot make the active turn appear to compact, or clear its compaction', () => {
  const oldTurnId = '00000000-0000-4000-8000-000000000018'
  const detail = runningDetail()
  detail.turns.unshift({ ...detail.turns[0], id: oldTurnId, status: 'interrupted' })
  detail.messages.unshift({ ...detail.messages[0], id: 'earlier-prompt', turn_id: oldTurnId })
  detail.messages.splice(1, 0, { ...detail.messages[0], id: 'earlier-reply', role: 'assistant' })
  const started = nativeConversationEventSchema.parse({
    ...eventBase,
    event_type: 'item/started',
    payload: {
      schema_version: 2, source: 'codex_app_server', method: 'item/started',
      params: { threadId: 'thread-codex', turnId: 'native-turn', item: { type: 'contextCompaction', id: 'compacting' } },
    },
  })
  const oldStart = { ...started, turn_id: oldTurnId }
  const oldFinished = nativeConversationEventSchema.parse({
    ...oldStart,
    event_type: 'item/completed',
    payload: { ...started.payload, method: 'item/completed' },
  })
  const reopened = transcriptFromCloud({ ...detail, events: [oldStart] })
  assert.equal(cloudContextCompacting(reopened), false)
  assert.equal(reopened.messages.find(message => message.id === 'earlier-reply')?.parts.some(part =>
    part.type === 'tool_call' && part.status === 'in_progress'), false)
  assert.equal(cloudContextCompacting(applyCloudEvent(reopened, oldStart)), false)
  const active = applyCloudEvent(reopened, started)
  assert.equal(cloudContextCompacting(applyCloudEvent(active, oldFinished)), true)
  const previous = { ...active, activeTurnId: oldTurnId, contextCompactingTurnId: oldTurnId }
  assert.equal(cloudContextCompacting(transcriptFromCloud(detail, previous)), false)
  const next = applyCloudEvent(active, {
    ...eventBase, turn_id: oldTurnId, event_type: 'conversation.status.changed',
    payload: { schema_version: 1, turn_id: oldTurnId, turn_status: 'running', conversation_execution_status: 'running' },
  })
  assert.equal(cloudContextCompacting(next), false)
})

test('a terminal status change refreshes turn metrics and releases changes while queued work remains', () => {
  const detail = runningDetail()
  const view = transcriptFromCloud(detail)
  const terminal: ConversationEvent = {
    ...eventBase, event_type: 'conversation.status.changed',
    payload: { schema_version: 1, turn_id: turnId, turn_status: 'failed', conversation_execution_status: 'pending' },
  }
  assert.equal(isCloudTerminalEvent(terminal), true)
  const next = applyCloudEvent(view, terminal)
  assert.equal(next.activeTurnId, null)
  assert.equal(next.messages.at(-1)?.status, 'error')
})

function fileChange(
  itemId = 'patch-1',
  status: 'completed' | 'failed' | 'declined' = 'completed',
  eventType: 'item/started' | 'item/completed' = 'item/completed',
): ConversationEvent {
  return nativeConversationEventSchema.parse({
    ...eventBase, event_type: eventType,
    payload: {
      schema_version: 2, source: 'codex_app_server', method: eventType,
      params: { threadId: 'thread-native', turnId: 'turn-native', item: {
        type: 'fileChange', id: itemId, status, changes: [
          { path: '$WORKSPACE/src/app.ts', kind: { type: 'update' } },
          { path: 'old.ts', kind: { type: 'delete' } },
          { path: 'new.ts', kind: { type: 'add' } },
          { kind: { type: 'add' } },
        ],
      } },
    },
  })
}

function nativeItem(item: Record<string, unknown>, method: 'item/started' | 'item/completed'): ConversationEvent {
  return nativeConversationEventSchema.parse({
    ...eventBase,
    event_type: method,
    payload: {
      schema_version: 2,
      source: 'codex_app_server',
      method,
      params: { threadId: 'thread-native', turnId: 'turn-native', item },
    },
  })
}

test('cloud native activities restore safe command and reasoning parts', () => {
  const detail = runningDetail()
  detail.messages.push({ ...detail.messages[0], id: answerId, sequence_no: 2, role: 'assistant', content_text: 'Done' })
  detail.events.push(
    nativeItem({ type: 'commandExecution', id: 'command-1', status: 'completed', commandActions: [], command: 'bash -c "pnpm test"' }, 'item/completed'),
    nativeItem({ type: 'reasoning', id: 'reasoning-1', summary: ['Checked the workspace'] }, 'item/completed'),
  )
  const assistant = transcriptFromCloud(detail).messages.at(-1)
  assert.ok(assistant)
  const command = assistant.parts.find(part => part.type === 'tool_call' && part.kind === 'execute')
  assert.equal(command?.title, 'bash -c "pnpm test"')
  assert.deepEqual(command?.raw_input, { command: 'bash -c "pnpm test"' })
  assert.ok(assistant.parts.some(part => part.type === 'thought' && part.text === 'Checked the workspace'))
})

function changedFiles(message: Message | undefined): unknown[] {
  return (message?.parts ?? []).flatMap(
    part => part.type === 'event' && part.kind === 'file.change' ? [part.data] : [],
  )
}

test('cloud detail restores a completed edit once on the final assistant with sanitized path metadata', () => {
  const detail = runningDetail()
  detail.messages.push(
    { ...detail.messages[0], id: answerId, sequence_no: 2, role: 'assistant', content_text: 'Started' },
    { ...detail.messages[0], id: 'final', sequence_no: 3, role: 'assistant', content_text: 'Finished' },
  )
  detail.events.push(fileChange(), { ...fileChange(), sequence_no: 5 })
  const view = transcriptFromCloud(detail)
  assert.deepEqual(cloudMentionResults('other', view.messages, ''), [])
  assert.deepEqual(cloudMentionResults(conversationId, view.messages, ''), [
    { name: 'src', path: 'src', directory: true },
    { name: 'new.ts', path: 'new.ts', directory: false },
  ])
  assert.deepEqual(cloudMentionResults(conversationId, view.messages, 'src/'), [
    { name: 'app.ts', path: 'src/app.ts', directory: false },
  ])
  assert.deepEqual(changedFiles(view.messages[1]), [])
  assert.deepEqual(changedFiles(view.messages[2]), [{
    schema_version: 1, tool_call_id: 'patch-1', files: [
      { path: '$WORKSPACE/src/app.ts', operation: 'update' },
      { path: 'old.ts', operation: 'delete' },
      { path: 'new.ts', operation: 'add' },
    ],
  }])
})

test('live files attach to the current response without splitting text or repeating replays', () => {
  const detail = runningDetail()
  let view = transcriptFromCloud(detail)
  view = applyCloudEvent(view, deltaEvent('Edited '))
  view = applyCloudEvent(view, fileChange())
  assert.equal(applyCloudEvent(view, fileChange()), view)
  view = applyCloudEvent(view, deltaEvent('the files.'))
  assert.equal(view.messages.length, 2)
  assert.equal(view.messages[1].task_id, conversationId)
  assert.equal(changedFiles(view.messages[1]).length, 1)
  assert.deepEqual(view.messages[1].parts.filter(part => part.type === 'text'), [
    { type: 'text', text: 'Edited the files.' },
  ])
})

test('an interrupted cloud turn with no answer keeps its completed edits after refresh', () => {
  const detail = runningDetail()
  const previousTurn = '00000000-0000-4000-8000-000000000019'
  detail.turns.unshift({ ...detail.turns[0], id: previousTurn, status: 'interrupted' })
  detail.messages.unshift({ ...detail.messages[0], id: 'earlier-prompt', turn_id: previousTurn })
  detail.events.push({ ...fileChange(), turn_id: previousTurn })
  const previous = transcriptFromCloud(detail)
  assert.equal(previous.messages[1]?.status, 'cancelled')
  assert.equal(previous.messages[1]?.task_id, conversationId)
  assert.equal(changedFiles(previous.messages[1]).length, 1)
  assert.equal(previous.messages[2]?.id, messageId)
  assert.equal(previous.messages[3]?.status, 'streaming')
  assert.deepEqual(changedFiles(previous.messages[3]), [])
})

test('durable completion with a new authoritative message id replaces a retracted live draft on refresh', () => {
  const detail = runningDetail()
  let view = transcriptFromCloud(detail)
  view = applyCloudEvent(view, deltaEvent('draft text that will be retracted'))
  const draft = view.messages.find(message => message.role === 'assistant')
  assert.equal(draft?.status, 'streaming')
  const authoritativeId = '00000000-0000-4000-8000-000000000017'
  const completed: ConversationEvent = {
    ...eventBase,
    event_type: 'conversation.message.completed',
    sequence_no: 5,
    sse_event_id: conversationId + ':5',
    payload: { schema_version: 1, message_id: authoritativeId, role: 'assistant', item_id: turnId },
  }
  assert.equal(cloudEventNeedsAuthoritativeRefresh(view, completed), true)
  // The completed event deliberately carries no text: it requests an
  // authoritative reload instead of guessing from the draft.
  assert.equal(applyCloudEvent(view, completed), view)
  const withFinal: LinkSenseCloudDetail = {
    ...detail,
    conversation: { ...detail.conversation, execution_status: 'completed', last_turn_status: 'completed' },
    turns: [{ ...detail.turns[0], status: 'completed', completed_at: '2026-12-10T12:00:00.000Z' }],
    messages: [
      ...detail.messages,
      {
        ...detail.messages[0],
        id: authoritativeId,
        sequence_no: 2,
        role: 'assistant',
        content_text: 'final authoritative answer',
      },
    ],
  }
  const refreshed = transcriptFromCloud(withFinal, view)
  assert.deepEqual(
    refreshed.messages.filter(message => message.role === 'assistant').map(message => ({
      id: message.id,
      status: message.status,
      text: message.parts.filter(part => part.type === 'text').map(part => part.text).join(''),
    })),
    [{ id: authoritativeId, status: 'done', text: 'final authoritative answer' }],
  )
  const existingCompletion: ConversationEvent = {
    ...completed,
    payload: { schema_version: 1, message_id: answerId, role: 'assistant', item_id: turnId },
  }
  const withExisting: LinkSenseCloudDetail = {
    ...detail,
    messages: [
      ...detail.messages,
      { ...detail.messages[0], id: answerId, sequence_no: 2, role: 'assistant', content_text: 'Persisted' },
    ],
  }
  const existingView = transcriptFromCloud(withExisting)
  assert.equal(cloudEventNeedsAuthoritativeRefresh(existingView, existingCompletion), false)
  const completedView = applyCloudEvent(existingView, existingCompletion)
  assert.equal(completedView.messages.find(message => message.id === answerId)?.status, 'done')
  assert.equal(cloudEventNeedsAuthoritativeRefresh(completedView, existingCompletion), false)
  assert.equal(cloudEventNeedsAuthoritativeRefresh(view, {
    ...completed,
    payload: { schema_version: 1, message_id: 'steer-user-message', role: 'user', usage_type: 'steer_current_turn' },
  }), false)
})

test('a live edit after an answer item finishes remains in the same active turn', () => {
  const detail = runningDetail()
  detail.messages.push(
    { ...detail.messages[0], id: answerId, sequence_no: 2, role: 'assistant', content_text: 'Answered' },
  )
  let view = transcriptFromCloud(detail)
  view = applyCloudEvent(view, {
    ...eventBase, event_type: 'conversation.message.completed',
    payload: { schema_version: 1, message_id: answerId, role: 'assistant' },
  })
  assert.equal(view.messages[1]?.status, 'done')
  view = applyCloudEvent(view, fileChange())
  assert.equal(view.messages.length, 2)
  assert.equal(view.messages[1]?.id, answerId)
  assert.equal(changedFiles(view.messages[1]).length, 1)
})

test('an edit before the first live message opens a task-scoped row that later text extends', () => {
  let view = applyCloudEvent({ ...emptyLive }, fileChange())
  assert.equal(view.messages[0]?.task_id, conversationId)
  assert.equal(changedFiles(view.messages[0]).length, 1)
  view = applyCloudEvent(view, deltaEvent('Done'))
  assert.equal(view.messages.length, 1)
  assert.deepEqual(view.messages[0].parts.at(-1), { type: 'text', text: 'Done' })
})

test('cloud edits exclude failed, incomplete, redacted or unrelated events in detail and the live stream', () => {
  const rejected: ConversationEvent[] = [
    fileChange('failed', 'failed'),
    fileChange('declined', 'declined'),
    fileChange('started', 'completed', 'item/started'),
    { ...fileChange('internal'), visibility: 'internal_sanitized' },
    { ...fileChange('cross-task'), conversation_id: '00000000-0000-4000-8000-000000000028' },
    { ...fileChange('cross-turn'), turn_id: '00000000-0000-4000-8000-000000000029' },
  ]
  const detail = runningDetail()
  detail.events.push(...rejected)
  const view = transcriptFromCloud(detail)
  assert.deepEqual(view.messages.flatMap(changedFiles), [])
  for (const event of rejected) assert.equal(applyCloudEvent(view, event), view)
})

test('an answer after a cloud tool stays visible and in order instead of joining the introductory text', () => {
  let view = applyCloudEvent({ ...emptyLive }, deltaEvent('intro'))
  view = applyCloudEvent(view, progress('conversation.tool.started'))
  const tool = view.messages[0].parts[1]
  assert.ok(tool.type === 'tool_call')
  assert.equal(tool.status, 'in_progress')
  view = applyCloudEvent(view, progress('conversation.tool.completed'))
  view = applyCloudEvent(view, deltaEvent('answer'))
  assert.deepEqual(view.messages[0].parts.map(part => part.type === 'text' ? part.text : part.type === 'tool_call' && part.status),
    ['intro', 'completed', 'answer'])
})

test('live cloud progress before text opens one row, preserving the tool when the answer arrives', () => {
  let view = applyCloudEvent({ ...emptyLive }, progress('conversation.tool.started'))
  view = applyCloudEvent(view, progress('conversation.tool.completed'))
  view = applyCloudEvent(view, deltaEvent('result'))
  assert.equal(view.messages.length, 1)
  assert.deepEqual(view.messages[0].parts.map(part => part.type), ['tool_call', 'text'])
})

test('a refreshed transcript retains safe tool summaries on the last answer and ignores old failures', () => {
  const detail = runningDetail()
  const [turn] = detail.turns
  const previous = '00000000-0000-4000-8000-000000000019'
  const view = transcriptFromCloud({
    ...detail,
    conversation: { ...detail.conversation, execution_status: 'completed', last_turn_status: 'completed' },
    turns: [
      { ...turn, id: previous, status: 'failed', error_message: 'Old' },
      { ...turn, sequence_no: 2, status: 'completed', completed_at: '2026-12-10T11:59:09.000Z' },
    ],
    messages: [
      ...detail.messages,
      { ...detail.messages[0], id: answerId, sequence_no: 2, role: 'assistant', content_text: 'Report' },
    ],
    events: [progress('conversation.tool.started'), progress('conversation.tool.completed')],
  })
  assert.deepEqual(view.messages[1].parts.map(part =>
    part.type === 'tool_call' ? part.output : part.type === 'text' && part.text),
    ['checked the table', 'Report'])
  assert.equal(view.error, null)
  assert.equal(view.messages[1].duration_ms, 9000)
})

test('reopening an active cloud turn before its first text restores progress once and continues the same row', () => {
  const detail = runningDetail()
  detail.events.push(progress('conversation.tool.started'))
  let view = transcriptFromCloud(detail)
  assert.equal(view.messages[1]?.status, 'streaming')
  assert.equal(view.messages[1]?.created_at, detail.turns[0].started_at)
  assert.equal(view.messages[1].parts[0]?.type, 'tool_call')
  view = applyCloudEvent(view, progress('conversation.tool.completed'))
  view = applyCloudEvent(view, deltaEvent('Done'))
  assert.equal(view.messages.length, 2)
  assert.deepEqual(view.messages[1].parts.map(part => part.type), ['tool_call', 'text'])
})

test('reopening a partial cloud answer continues without a duplicate row or internal events', () => {
  const detail = runningDetail()
  detail.messages.push({ ...detail.messages[0], id: answerId, sequence_no: 2, role: 'assistant', content_text: 'Part' })
  const event = progress('conversation.tool.started')
  event.visibility = 'internal_sanitized'
  detail.events.push(event)
  const restored = transcriptFromCloud(detail)
  assert.equal(restored.messages.length, 2)
  assert.equal(restored.messages[1].status, 'streaming')
  const view = applyCloudEvent(applyCloudEvent(restored, event), deltaEvent(' two'))
  assert.deepEqual(view.messages[1].parts, [{ type: 'text', text: 'Part two' }])
})

test('a stopped cloud turn stays stopped after a later turn starts', () => {
  const detail = runningDetail()
  const previous = '00000000-0000-4000-8000-000000000019'
  detail.turns.unshift({ ...detail.turns[0], id: previous, status: 'interrupted' })
  detail.messages.unshift({ ...detail.messages[0], id: answerId, turn_id: previous, role: 'assistant', content_text: 'Partial' })
  const view = transcriptFromCloud(detail)
  assert.equal(view.messages[0].status, 'cancelled')
  assert.equal(view.messages[1].status, 'done')
})


function goalUpdatedEvent(overrides: { status?: string; objective?: string; updatedAt?: number } = {}): ConversationEvent {
  return nativeConversationEventSchema.parse({
    ...eventBase,
    event_type: 'thread/goal/updated',
    turn_id: null,
    payload: {
      schema_version: 2,
      source: 'codex_app_server',
      method: 'thread/goal/updated',
      params: {
        threadId: 'thread-native',
        turnId: null,
        goal: {
          threadId: 'thread-native',
          objective: overrides.objective ?? 'Ship the unified composer',
          status: overrides.status ?? 'active',
          tokenBudget: 120_000,
          tokensUsed: 18_400,
          timeUsedSeconds: 125,
          createdAt: 1_785_996_000,
          updatedAt: overrides.updatedAt ?? 1_785_996_038,
        },
      },
    },
  })
}

function goalClearedEvent(): ConversationEvent {
  return nativeConversationEventSchema.parse({
    ...eventBase,
    event_type: 'thread/goal/cleared',
    turn_id: null,
    payload: {
      schema_version: 2,
      source: 'codex_app_server',
      method: 'thread/goal/cleared',
      params: { threadId: 'thread-native' },
    },
  })
}

test('cloud detail and live events surface the thread goal snapshot', () => {
  const detail = runningDetail()
  detail.goal = {
    thread_id: conversationId,
    objective: 'Ship the unified composer',
    status: 'active',
    token_budget: 120_000,
    tokens_used: 18_400,
    time_used_seconds: 125,
    created_at: '2026-12-10T11:00:00.000Z',
    updated_at: '2026-12-10T12:00:00.000Z',
  }
  let view = transcriptFromCloud(detail)
  assert.deepEqual(view.goal, {
    objective: 'Ship the unified composer',
    status: 'active',
    tokenBudget: 120_000,
    tokensUsed: 18_400,
    timeUsedSeconds: 125,
    updatedAt: '2026-12-10T12:00:00.000Z',
  })
  view = applyCloudEvent(view, goalUpdatedEvent({ status: 'paused', updatedAt: 1_785_996_100 }))
  assert.equal(view.goal?.status, 'paused')
  assert.equal(view.goal?.objective, 'Ship the unified composer')
  assert.equal(view.goal?.tokensUsed, 18_400)
  view = applyCloudEvent(view, goalClearedEvent())
  assert.equal(view.goal, null)
  const replayed = transcriptFromCloud({ ...detail, goal: null, events: [goalUpdatedEvent(), goalClearedEvent()] })
  assert.equal(replayed.goal, null)
  const restored = transcriptFromCloud({ ...detail, goal: null, events: [goalUpdatedEvent({ status: 'blocked' })] })
  assert.equal(restored.goal?.status, 'blocked')
})

function planUpdatedEvent(plan: { step: string; status: 'pending' | 'inProgress' | 'completed' }[]): ConversationEvent {
  return nativeConversationEventSchema.parse({
    ...eventBase,
    event_type: 'turn/plan/updated',
    payload: {
      schema_version: 2,
      source: 'codex_app_server',
      method: 'turn/plan/updated',
      params: { threadId: 'thread-native', turnId: 'turn-native', plan },
    },
  })
}

test('cloud native plan snapshots stay one latest checklist across live updates and replay', () => {
  let view = transcriptFromCloud(runningDetail())
  view = applyCloudEvent(view, planUpdatedEvent([
    { step: 'Inspect the composer', status: 'completed' },
    { step: 'Align cloud controls', status: 'inProgress' },
  ]))
  const current = latestPlan(view.messages.flatMap(message => message.parts))
  assert.deepEqual(current, {
    entries: [
      { text: 'Inspect the composer', status: 'completed' },
      { text: 'Align cloud controls', status: 'inProgress' },
    ],
    completed: 1,
    total: 2,
  })
  view = applyCloudEvent(view, planUpdatedEvent([
    { step: 'Inspect the composer', status: 'completed' },
    { step: 'Align cloud controls', status: 'completed' },
    { step: 'Run smoke test', status: 'pending' },
  ]))
  const planParts = view.messages.flatMap(message => message.parts).filter(part => part.type === 'event' && part.kind === 'plan')
  assert.equal(planParts.length, 1)
  assert.deepEqual(latestPlan(view.messages.flatMap(message => message.parts)), {
    entries: [
      { text: 'Inspect the composer', status: 'completed' },
      { text: 'Align cloud controls', status: 'completed' },
      { text: 'Run smoke test', status: 'pending' },
    ],
    completed: 2,
    total: 3,
  })
  const detail = runningDetail()
  detail.events.push(planUpdatedEvent([{ step: 'Replay the plan', status: 'completed' }]))
  const replayed = transcriptFromCloud(detail)
  assert.deepEqual(latestPlan(replayed.messages.flatMap(message => message.parts)), {
    entries: [{ text: 'Replay the plan', status: 'completed' }],
    completed: 1,
    total: 1,
  })
})

test('a failed cloud reply keeps its own reason with or without partial text, even after a refresh', () => {
  const detail = runningDetail()
  const reason = 'No remaining credits for this workspace'
  const turns = [{ ...detail.turns[0], status: 'failed' as const, error_message: reason }]
  const partial = { ...detail.messages[0], id: answerId, sequence_no: 2, role: 'assistant' as const, content_text: 'Partial' }
  for (const messages of [detail.messages, [...detail.messages, partial]]) {
    const view = transcriptFromCloud({ ...detail, turns, messages })
    const reply = view.messages.at(-1)!
    assert.equal(reply.status, 'error')
    assert.equal(reply.role, 'assistant')
    assert.deepEqual(reply.parts.at(-1), { type: 'error', message: reason })
    assert.equal(reply.parts.filter(part => part.type === 'error').length, 1)
  }
})

test('only public terminal cloud errors are shown, and a pending retry is not terminal', () => {
  const view = transcriptFromCloud(runningDetail())
  const error = { message: 'Model project is suspended', codexErrorInfo: null }
  const event = nativeConversationEventSchema.parse({
    ...eventBase, event_type: 'error',
    payload: { schema_version: 2, source: 'codex_app_server', method: 'error',
      params: { turnId: 'turn-1', threadId: 'thread-1', willRetry: false, error } },
  })
  const failed = applyCloudEvent(view, event)
  assert.equal(failed.error, error.message)
  const terminal: ConversationEvent = {
    ...eventBase, event_type: 'conversation.error',
    payload: { schema_version: 1, error_code: 'TURN_FAILED', message_key: 'errors.turn' },
  }
  assert.equal(applyCloudEvent(failed, terminal).error, error.message)
  const nextTurnId = '00000000-0000-4000-8000-000000000019'
  const next = applyCloudEvent(failed, {
    ...eventBase, event_type: 'conversation.status.changed', turn_id: nextTurnId,
    payload: { schema_version: 1, turn_id: nextTurnId, turn_status: 'running', conversation_execution_status: 'running' },
  })
  assert.equal(next.error, null)
  assert.equal(applyCloudEvent(next, event), next)
  assert.equal(applyCloudEvent(view, { ...event, visibility: 'internal_sanitized' }).error, null)
  const retry = nativeConversationEventSchema.parse({ ...event, payload: { ...event.payload,
    params: { ...event.payload.params, willRetry: true } } })
  assert.equal(applyCloudEvent(view, retry).busy, true)
  const end = nativeConversationEventSchema.parse({
    ...eventBase, event_type: 'turn/completed',
    payload: { schema_version: 2, source: 'codex_app_server', method: 'turn/completed',
      params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'failed', error } } },
  })
  assert.deepEqual(applyCloudEvent(view, end).messages.at(-1)?.parts.at(-1), { type: 'error', message: error.message })
})
