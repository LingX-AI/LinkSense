import assert from 'node:assert/strict'
import test from 'node:test'

import type { ConversationEvent } from '@linksense/shared'

import {
  applyCloudEvent,
  isCloudTerminalEvent,
  transcriptFromCloud,
} from '../src/renderer/src/cloudEvents.ts'
import { cloudFilesFromParts } from '../src/renderer/src/cloudFilePresentation.ts'

const conversationId = '00000000-0000-4000-8000-000000000010'
const turnId = '00000000-0000-4000-8000-000000000011'
const messageId = '00000000-0000-4000-8000-000000000012'

test('transcriptFromCloud preserves persisted messages and running turn state', () => {
  const transcript = transcriptFromCloud({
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
    lastEventId: `${conversationId}:3`,
  })
  assert.equal(transcript.messages[0]?.parts[0]?.type, 'text')
  assert.equal(transcript.busy, true)
  assert.equal(transcript.activeTurnId, turnId)
  assert.equal(transcript.title, 'Review desktop architecture')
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
  assert.equal(
    cloudFilesFromParts(transcript.messages[0]?.parts ?? [], 'cloud.artifact').length,
    0,
  )
})
