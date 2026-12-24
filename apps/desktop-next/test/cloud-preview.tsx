import React from 'react'
import { MotionConfig } from 'motion/react'
import { aiHarnessKindSchema, nativeConversationEventSchema, type ConversationEvent } from '@linksense/shared'
import '../src/renderer/src/i18n'
import { createRoot } from 'react-dom/client'

import type {
  LinkSenseCloudConversation,
  LinkSenseCloudDetail,
  LinkSenseCloudFile,
  LinkSenseConnectionState,
} from '../src/shared/linksense'
import { KeyboardShortcuts } from '../src/renderer/src/KeyboardShortcuts'
import { emitBrowserAnnotationEvent } from '../src/renderer/src/browserAnnotationBridge'
import '../src/renderer/src/tailwind.css'
import '../src/renderer/src/styles.css'

const conversationId = '00000000-0000-4000-8000-000000000101'
const secondId = '00000000-0000-4000-8000-000000000102'
const turnId = '00000000-0000-4000-8000-000000000201'
const query = new URLSearchParams(window.location.search)
const server = aiHarnessKindSchema.parse(query.get('server') ?? 'codex')
const assigned = aiHarnessKindSchema.parse(query.get('assigned') ?? server)

const connection: LinkSenseConnectionState = {
  origin: 'https://linksense.example.com',
  instance: {
    id: 'a'.repeat(64),
    displayName: 'Northstar LinkSense',
    minimumDesktopVersion: '0.1.0',
  },
  user: {
    id: query.has('other-account') ? '00000000-0000-4000-8000-000000000302' : '00000000-0000-4000-8000-000000000301',
    name: 'Bryce',
    email: 'bryce@example.com',
    role: 'admin',
  },
  signedIn: true,
  bootstrap: {
    initialized: true,
    systemName: 'Northstar LinkSense',
    desktopCloudTasks: true,
    aiHarness: server,
    availableAiHarnesses: ['codex', 'pi', 'dsh'],
    selectionRequired: query.has('setup'),
  },
}

const conversations: LinkSenseCloudConversation[] = [
  {
    id: conversationId,
    title: 'Desktop architecture review',
    project_id: null,
    execution_status: 'completed',
    last_turn_status: 'completed',
    has_unread_completion: false,
    last_run_at: '2026-12-10T11:56:00.000Z',
    created_at: '2026-12-10T10:10:00.000Z',
    updated_at: '2026-12-10T11:56:00.000Z',
  },
  {
    id: secondId,
    ai_harness: assigned,
    title: 'Release notes for the desktop build',
    project_id: null,
    execution_status: 'running',
    last_turn_status: 'running',
    has_unread_completion: false,
    last_run_at: '2026-12-10T11:49:00.000Z',
    created_at: '2026-12-10T09:00:00.000Z',
    updated_at: '2026-12-10T11:49:00.000Z',
  },
]

const report: LinkSenseCloudFile = {
  id: '00000000-0000-4000-8000-000000000501',
  conversation_id: conversationId,
  turn_id: turnId,
  kind: 'artifact',
  source: 'agent_generated',
  status: 'registered',
  filename: 'review.md',
  mime_type: 'text/markdown',
  size_bytes: 50,
  downloadable: true,
  created_at: '2026-12-10T11:56:00.000Z',
  updated_at: '2026-12-10T11:56:00.000Z',
}

const detail: LinkSenseCloudDetail = {
  conversation: conversations[0],
  files: [report],
  messages: [
    {
      id: '00000000-0000-4000-8000-000000000401',
      conversation_id: conversationId,
      turn_id: turnId,
      sequence_no: 1,
      role: 'user',
      content_text: 'What should this desktop app own, and what stays on the server?',
      created_at: '2026-12-10T11:54:00.000Z',
      updated_at: '2026-12-10T11:54:00.000Z',
    },
    {
      id: '00000000-0000-4000-8000-000000000402',
      conversation_id: conversationId,
      turn_id: turnId,
      sequence_no: 2,
      role: 'assistant',
      content_text:
        'The desktop app should own **native navigation, local Codex sessions, and the interaction shell**. The server keeps identity, resource authorization, model credentials, audit, and cloud execution.\n\n' +
        'That boundary lets the app feel like a real desktop product without duplicating the runner or wrapping the Web app.\n\n' +
        Array.from({ length: 44 }, (_, index) => 'Review item ' + (index + 1)).join('\n\n'),
      created_at: '2026-12-10T11:56:00.000Z',
      updated_at: '2026-12-10T11:56:00.000Z',
    },
  ],
  turns: [
    {
      id: turnId,
      conversation_id: conversationId,
      sequence_no: 1,
      status: 'completed',
      model: 'preview',
      task_kind: 'turn',
      error_code: null,
      error_message: null,
      started_at: '2026-12-10T11:54:00.000Z',
      completed_at: '2026-12-10T11:56:00.000Z',
    },
  ],
  startingTurn: null,
  userInputRequests: [
    {
      id: '00000000-0000-4000-8000-000000000601',
      conversation_id: conversationId,
      turn_id: turnId,
      item_id: 'approval-1',
      status: 'pending',
      auto_resolve_at: null,
      resolved_at: null,
      resolved_action: null,
      created_at: '2026-12-10T11:58:30.000Z',
      updated_at: '2026-12-10T11:58:30.000Z',
      kind: 'form',
      server_name: 'workspace',
      message: 'Allow the cloud agent to publish the reviewed desktop build?',
      requested_schema: {
        type: 'object',
        properties: {
          decision: {
            type: 'string',
            title: 'Decision',
            enum: ['allow', 'deny'],
          },
          note: {
            type: 'string',
            title: 'Note',
            description: 'Optional context for the audit trail.',
            maxLength: 500,
          },
        },
        required: ['decision'],
      },
      ui_hints: {
        decision: { control: 'radio' },
        note: { control: 'text', placeholder: 'Optional note' },
      },
      response_semantics: {
        kind: 'approval',
        decision_field_id: 'decision',
        approve_value: 'allow',
        reject_value: 'deny',
      },
      waiting_policy: null,
      response_source: null,
      response_content: null,
    },
  ],
  planReviews: [],
  events: [nativeConversationEventSchema.parse({
    id: '00000000-0000-4000-8000-000000000601',
    conversation_id: conversationId, turn_id: turnId, sequence_no: 6,
    sse_event_id: `${conversationId}:6`,
    event_type: 'item/completed', visibility: 'user_visible',
    created_at: '2026-12-10T11:55:00.000Z',
    payload: {
      schema_version: 2, source: 'codex_app_server', method: 'item/completed',
      params: {
        threadId: 'thread-review', turnId: 'codex-turn-review',
        item: { type: 'fileChange', id: 'edit-layout', status: 'completed',
          changes: [{ path: '$WORKSPACE/src/layout.ts', kind: { type: 'update' } }] },
      },
    },
  })],
  lastEventId: `${conversationId}:8`,
  modelContextUsage: { usedTokens: 56_000, modelContextWindow: 200_000, updatedAt: '2026-12-10T11:56:00.000Z' },
}

const statusListeners = new Set<(state: LinkSenseConnectionState) => void>()
const eventListeners = new Set<(event: { conversationId: string; event: ConversationEvent }) => void>()
const streamListeners = new Set<
  (state: { conversationId: string; state: 'connected'; error: null }) => void
>()

const liveTurnId = '00000000-0000-4000-8000-000000000202'
const liveReplyId = '00000000-0000-4000-8000-000000000403'
const liveTurn: LinkSenseCloudDetail['turns'][number] = {
  ...detail.turns[0], id: liveTurnId, sequence_no: 2, status: 'running', completed_at: null,
  started_at: '2026-12-10T12:00:00.000Z',
}
const liveReply: LinkSenseCloudDetail['messages'][number] = {
  ...detail.messages[1], id: liveReplyId, turn_id: liveTurnId, sequence_no: 3, content_text: 'Live review answer',
}
const liveEvent = {
  ...detail.events[0], id: liveReplyId, turn_id: liveTurnId, sequence_no: 9, sse_event_id: `${conversationId}:9`,
}
function liveEdit(sequence: number, name: string): ConversationEvent {
  return nativeConversationEventSchema.parse({
    ...liveEvent, sequence_no: sequence, sse_event_id: `${conversationId}:${sequence}`,
    event_type: 'item/completed',
    payload: {
      schema_version: 2, source: 'codex_app_server', method: 'item/completed',
      params: { threadId: 'thread-review', turnId: 'latest-turn',
        item: { id: name, type: 'fileChange', status: 'completed',
          changes: [{ path: `$WORKSPACE/src/${name}.ts`, kind: { type: 'update' } }] },
      },
    },
  })
}
const reviewDetail: LinkSenseCloudDetail = {
  ...detail, conversation: { ...detail.conversation, execution_status: 'running' },
  turns: [...detail.turns, liveTurn], messages: [...detail.messages, liveReply],
  events: [...detail.events, liveEdit(9, 'first-live')], userInputRequests: [],
}
let statsRequests = 0

const api = {
  linksenseStatus: async () => connection,
  linksenseBootstrap: async () => connection.bootstrap,
  linksenseKnowledgeSearchAvailable: async () => true,
  linksenseKnowledge: async () => ({ items: [], nextCursor: null }),
  linksenseCapabilities: async () => ({ items: [] }),
  onLinkSenseStatus: (listener: (state: LinkSenseConnectionState) => void) => {
    statusListeners.add(listener)
    return () => statusListeners.delete(listener)
  },
  linksenseCloudModelPreference: async () => ({
    ok: true, preference: {
      configured: true, selected_model: 'preview', default_model: 'preview', selected_reasoning_effort: 'medium',
      models: [{ id: 'preview', display_name: 'Preview', enabled: true, context_window: 128000,
        supported_reasoning_efforts: [query.has('minimal') ? 'minimal' : 'medium'],
        default_reasoning_effort: query.has('minimal') ? 'minimal' : 'medium' },
      ...(query.has('request-usage') ? [{ id: 'historical', display_name: 'Historical model', enabled: true,
        context_window: 200_000, supported_reasoning_efforts: ['medium'], default_reasoning_effort: 'medium' }] : [])],
    },
  }),
  linksenseCloudList: async () => ({
    items: conversations,
    nextCursor: null,
    totalCount: conversations.length,
  }),
  linksenseCloudCreate: async () => ({
    ...conversations[0],
    ai_harness: assigned,
    id: '00000000-0000-4000-8000-000000000103',
    title: 'New cloud task',
    execution_status: 'idle' as const,
  }),
  linksenseCloudMarkRead: async () => false,
  linksenseCloudSessionStats: async (id: string) => {
    ++statsRequests
    return id === conversationId ? { project_name: 'Cloud fixture project', tokens: { input_tokens: '15326', output_tokens: '801' },
        turn_outputs: [{ turn_id: turnId, output_tokens: '42' }] }
      : null
  },
  linksenseCloudGet: async (id: string) => {
    if (id !== conversationId) return {
      ...detail, conversation: {
        ...conversations[1], ...(query.has('settled') ? { execution_status: 'completed' as const } : {}),
      }, messages: [], files: [], userInputRequests: [], modelContextUsage: null,
      acceptedSubmissionKeys: query.has('accepted') ? [query.get('accepted')!] : [],
      turns: detail.turns.map(turn => ({
        ...turn, conversation_id: secondId, ...(query.has('settled') ? {} : { status: 'running' as const, completed_at: null }),
        collaboration_mode: query.has('plan') ? 'plan' : 'default',
      })),
    }
    if (!query.has('request-usage')) return query.has('review-history') ? reviewDetail : detail
    const missingModel = query.has('missing-context-window')
    return {
      ...detail, conversation: { ...detail.conversation, ai_harness: assigned, modelLocked: true },
      modelContextUsage: {
        model: missingModel ? 'retired-model' : 'historical',
        measurementMethod: missingModel ? 'estimated' : 'provider',
        modelContextWindow: null, usedTokens: 52_000, updatedAt: '2026-12-10T11:56:00.000Z',
        breakdown: { inputTokens: 40_000, cachedInputTokens: 10_000, outputTokens: 12_000, reasoningOutputTokens: 2_000 },
      },
    }
  },
  linksenseCloudInspectFile: async () => ({
    name: report.filename, extension: 'md', content: '# Reviewed desktop design',
    truncated: false, previewUrl: null,
  }),
  linksenseCloudSend: async () => ({ turnId, status: 'running' as const }),
  linksenseCloudInterrupt: async () => undefined,
  linksenseCloudRespondToInput: async () => undefined,
  linksenseCloudReviewPlan: async () => undefined,
  linksenseCloudStartEvents: async (id: string) => {
    setTimeout(() => {
      for (const listener of streamListeners) {
        listener({ conversationId: id, state: 'connected', error: null })
      }
    }, 20)
  },
  linksenseCloudStopEvents: async () => undefined,
  onLinkSenseCloudEvent: (
    listener: (event: { conversationId: string; event: ConversationEvent }) => void,
  ) => {
    eventListeners.add(listener)
    return () => eventListeners.delete(listener)
  },
  onLinkSenseCloudStreamState: (listener: (state: {
    conversationId: string
    state: 'connected'
    error: null
  }) => void) => {
    streamListeners.add(listener)
    return () => streamListeners.delete(listener)
  },
  inAppBrowserState: async () => null,
  inAppBrowserSelect: async () => null,
  onInAppBrowserState: () => () => undefined,
  inAppBrowser: async () => undefined,
  inAppBrowserAnnotation: async () => undefined,
  onInAppBrowserAnnotation: () => () => undefined,
  openExternal: async () => undefined,
}

Object.assign(window, { linksense: api })
if (query.has('annotation-retry')) Object.assign(window, { previewBrowserAnnotation: emitBrowserAnnotationEvent })
if (query.has('review-history')) {
  Object.assign(window, {
    previewStatsRequests: () => statsRequests,
    previewReviewEvent: (stage: 'reply' | 'change' | 'retry' | 'end') => {
      let event: ConversationEvent
      if (stage === 'reply') {
        event = { ...liveEvent, sequence_no: 10, sse_event_id: `${conversationId}:10`, event_type: 'conversation.message.completed',
          payload: { schema_version: 1, message_id: liveReplyId, role: 'assistant' } }
      } else if (stage === 'change') {
        event = liveEdit(11, 'later-live')
        reviewDetail.events.push(event)
      } else if (stage === 'retry') {
        event = nativeConversationEventSchema.parse({
          ...liveEvent, sequence_no: 12, sse_event_id: `${conversationId}:12`, event_type: 'error',
          payload: {
            schema_version: 2, source: 'codex_app_server', method: 'error',
            params: { threadId: 'thread-review', turnId: 'latest-turn', willRetry: true,
              error: { codexErrorInfo: null } },
          },
        })
      } else {
        liveTurn.status = 'failed'
        liveTurn.completed_at = '2026-12-10T12:00:01.000Z'
        reviewDetail.conversation.execution_status = 'failed'
        event = { ...liveEvent, sequence_no: 13, sse_event_id: `${conversationId}:13`, event_type: 'conversation.status.changed',
          payload: { schema_version: 1, turn_id: liveTurnId, turn_status: 'failed', conversation_execution_status: 'failed' } }
      }
      for (const listener of eventListeners) listener({ conversationId, event })
    },
  })
}

void import('../src/renderer/src/CloudWorkspace').then(async ({ CloudWorkspace }) => {
  const { BrowserWorkspaceProvider } = await import('../src/renderer/src/BrowserWorkspace')
  function Preview() {
    const [id, setId] = React.useState<string | null>(
      query.has('legacy') ? conversationId : query.has('running') ? secondId : null,
    )
    const [items, setItems] = React.useState(conversations)
    const failRename = React.useRef(true)
    return (
      <MotionConfig reducedMotion="user">
        <div className="flex h-full min-h-0 flex-col">
        <div hidden><KeyboardShortcuts onCycle={() => undefined} /></div>
        <CloudWorkspace
          initialConversationId={id}
          incomingDraft={null}
          history={{ items, refresh: async () => {}, updateSummary: () => {}, updatePinned: () => {}, add: () => {}, loading: false, failed: false, hasMore: false }}
          connection={connection}
          onCreated={setId}
          onBrowseKnowledge={() => undefined}
          sidebarOpen={false}
          onSidebarOpenChange={() => undefined}
          onChooseLocal={() => undefined}
          onOpenSettings={() => undefined}
          onRenameChat={async (id, title) => {
            if (failRename.current) {
              failRename.current = false
              throw new Error('Fixture failed to save')
            }
            setItems(current => current.map(item => item.id === id ? { ...item, title, title_source: 'manual' } : item))
          }}
        />
        </div>
      </MotionConfig>
    )
  }
  createRoot(document.getElementById('root')!).render(
    <BrowserWorkspaceProvider><Preview /></BrowserWorkspaceProvider>,
  )
})
