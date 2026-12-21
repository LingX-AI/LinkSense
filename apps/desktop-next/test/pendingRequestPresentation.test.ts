import assert from 'node:assert/strict'
import test from 'node:test'
import i18next from 'i18next'
import type { ElicitationRequest, PermissionRequest } from '../src/shared/protocol.ts'
import { enUS } from '../src/renderer/src/i18n/en-US.ts'
import { esES } from '../src/renderer/src/i18n/es-ES.ts'
import { frFR } from '../src/renderer/src/i18n/fr-FR.ts'
import { jaJP } from '../src/renderer/src/i18n/ja-JP.ts'
import { ptBR } from '../src/renderer/src/i18n/pt-BR.ts'
import { zhCN } from '../src/renderer/src/i18n/zh-CN.ts'
import {
  pendingRequestKind,
  pendingRequestPresentation,
} from '../src/renderer/src/pendingRequestPresentation.ts'

const resources = {
  'zh-CN': { translation: zhCN },
  'en-US': { translation: enUS },
  'es-ES': { translation: esES },
  'pt-BR': { translation: ptBR },
  'fr-FR': { translation: frFR },
  'ja-JP': { translation: jaJP },
}
const i18n = i18next.createInstance()
await i18n.init({
  resources,
  lng: 'en-US',
  fallbackLng: 'zh-CN',
  initImmediate: false,
})

const permission: PermissionRequest = {
  request_id: 'permission-1',
  task_id: 'task-1',
  agent: 'codex',
  title: 'Allow changes to report.md?',
  tool_call: {},
  options: [
    { id: 'allow', label: 'Allow once', kind: 'allow_once' },
    { id: 'deny', label: 'Decline', kind: 'reject_once' },
  ],
  presentation: 'linksense',
  details: { kind: 'files', files: [{ path: '/workspace/report.md', diff: '+# Report' }] },
}

const formElicitation: ElicitationRequest = {
  request_id: 'question-1',
  task_id: 'task-1',
  agent: 'claude',
  mode: 'form',
  message: 'Which direction?',
  requestedSchema: {
    type: 'object',
    properties: { direction: { type: 'string', title: 'Direction' } },
  },
}

const urlElicitation: ElicitationRequest = {
  request_id: 'url-1',
  task_id: 'task-1',
  agent: 'claude',
  mode: 'url',
  message: 'Sign in to continue',
  url: 'https://example.test/login',
  elicitationId: 'login-1',
}

test('permission, form elicitation and URL elicitation keep distinct kinds, categories and live status', () => {
  const filePermission = pendingRequestPresentation({ kind: 'permission', request: permission }, i18n.t)
  assert.deepEqual(filePermission, {
    kind: 'permission',
    category: 'File changes',
    status: 'Waiting for your input',
    liveStatus: 'Waiting for your input: File changes',
  })

  const form = pendingRequestPresentation({ kind: 'elicitation', request: formElicitation }, i18n.t)
  assert.deepEqual(form, {
    kind: 'elicitation-form',
    category: 'Question',
    status: 'Waiting for your input',
    liveStatus: 'Waiting for your input: Question',
  })

  const url = pendingRequestPresentation({ kind: 'elicitation', request: urlElicitation }, i18n.t)
  assert.deepEqual(url, {
    kind: 'elicitation-url',
    category: 'Secure page',
    status: 'Waiting for your input',
    liveStatus: 'Waiting for your input: Secure page',
  })

  assert.equal(pendingRequestKind({ kind: 'permission', request: permission }), 'permission')
  assert.equal(pendingRequestKind({ kind: 'elicitation', request: formElicitation }), 'elicitation-form')
  assert.equal(pendingRequestKind({ kind: 'elicitation', request: urlElicitation }), 'elicitation-url')
})

test('permission and elicitation responses stay separate while sharing status presentation', () => {
  const permissionView = pendingRequestPresentation({ kind: 'permission', request: permission }, i18n.t)
  const formView = pendingRequestPresentation({ kind: 'elicitation', request: formElicitation }, i18n.t)
  const urlView = pendingRequestPresentation({ kind: 'elicitation', request: urlElicitation }, i18n.t)
  assert.equal('options' in permissionView, false)
  assert.equal('action' in formView, false)
  assert.equal('action' in urlView, false)
  assert.notEqual(permissionView.kind, formView.kind)
  assert.notEqual(formView.kind, urlView.kind)
})
