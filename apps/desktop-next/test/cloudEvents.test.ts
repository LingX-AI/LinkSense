import assert from 'node:assert/strict'
import test from 'node:test'

import type { ConversationEvent } from '@linksense/shared'
import type { LinkSenseCloudDetail } from '../src/shared/linksense'

import {
  type CloudTranscript,
  applyCloudEvent,
  cloudSteerTarget,
  isCloudTerminalEvent,
  transcriptFromCloud,
} from '../src/renderer/src/cloudEvents.ts'
import { cloudFilesFromParts } from '../src/renderer/src/cloudFilePresentation.ts'

const conversationId = '00000000-0000-4000-8000-000000000010'
const turnId = '00000000-0000-4000-8000-000000000011'
const messageId = '00000000-0000-4000-8000-000000000012'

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

test('transcriptFromCloud preserves persisted messages and running turn state', () => {
  const transcript = transcriptFromCloud(runningDetail())
  assert.equal(transcript.messages[0]?.parts[0]?.type, 'text')
  assert.equal(transcript.busy, true)
  assert.equal(transcript.activeTurnId, turnId)
  assert.equal(transcript.title, 'Review desktop architecture')
})

test('alternative agents own restored messages and live replies independently of the server default', () => {
  for (const agent of ['pi', 'dsh'] as const) {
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
    assert.equal(cloudSteerTarget(streamed, 'codex'), agent === 'pi' ? turnId : null)
  }
  assert.equal(cloudSteerTarget(transcriptFromCloud(runningDetail()), 'dsh'), turnId)
})

test('Pi steering requires the same ordinary turn and stops for Plan, Goal or interruption', () => {
  const detail = runningDetail()
  detail.conversation.ai_harness = 'pi'
  for (const changes of [
    { collaboration_mode: 'plan' }, { task_kind: 'goal' }, { task_kind: 'compact' },
    { interruptRequested: true },
  ] as const) {
    const turns = detail.turns.map(turn => ({ ...turn, ...changes }))
    assert.equal(cloudSteerTarget(transcriptFromCloud({ ...detail, turns }), 'pi'), null)
  }
  assert.equal(cloudSteerTarget(transcriptFromCloud({ ...detail, hasActiveGoal: true }), 'pi'), null)
  const snapshot = transcriptFromCloud(detail)
  assert.equal(cloudSteerTarget({ ...snapshot, activeTurnId: 'next' }, 'pi'), null)
})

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
