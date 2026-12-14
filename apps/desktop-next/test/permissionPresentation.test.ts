import test from 'node:test'
import assert from 'node:assert/strict'
import i18next from 'i18next'
import { codexApproval } from '../src/main/runtime/approval.ts'
import { approvalDiffRuns, permissionPresentation } from '../src/renderer/src/permissionPresentation.ts'
import { enUS } from '../src/renderer/src/i18n/en-US.ts'
import { zhCN } from '../src/renderer/src/i18n/zh-CN.ts'
import type { PermissionRequest } from '../src/shared/protocol.ts'

const english = i18next.createInstance()
await english.init({
  resources: { 'en-US': { translation: enUS } },
  lng: 'en-US',
  fallbackLng: 'en-US',
  initImmediate: false,
})
const chinese = i18next.createInstance()
await chinese.init({
  resources: { 'zh-CN': { translation: zhCN } },
  lng: 'zh-CN',
  fallbackLng: 'zh-CN',
  initImmediate: false,
})

const request = (value: object): PermissionRequest => ({ request_id: 'r', task_id: 't', agent: 'codex', title: '', tool_call: {}, options: [], ...value })

test('Codex approval labels describe scope without exposing protocol enums', () => {
  const approval = codexApproval('item/fileChange/requestApproval', {}, undefined)
  assert.deepEqual(approval.options.map(o => o.label), ['Allow once', 'Allow for this session', 'Reject this operation', 'Cancel this turn'])
  assert.equal(approval.options[1].kind, 'allow_session')
  assert.equal(approval.options[3].kind, 'cancel')
})

test('file approval joins item changes without inventing a diff when unavailable', () => {
  const approval = codexApproval('item/fileChange/requestApproval', { itemId: 'f', reason: 'Save the report' }, {
    type: 'tool_call', id: 'f', title: 'fileChange', raw_input: { changes: [{ path: '/project/report.md', kind: { type: 'add' }, diff: '+# Report' }] },
  })
  assert.equal(approval.title, 'Allow changes to report.md?')
  assert.equal(approval.presentation, 'linksense')
  assert.equal(approval.details.reason, 'Save the report')
  assert.deepEqual(approval.details.files, [{ path: '/project/report.md', diff: '+# Report' }])
  assert.deepEqual(codexApproval('item/fileChange/requestApproval', {}, undefined).details.files, [])
})

test('command and policy amendments retain their exact scope', () => {
  const approval = codexApproval('item/commandExecution/requestApproval', { command: 'pnpm test', cwd: '/project', availableDecisions: ['accept', { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['pnpm', 'test'] } }, 'cancel'] }, undefined)
  assert.equal(approval.details.command, 'pnpm test')
  assert.equal(approval.details.cwd, '/project')
  assert.match(approval.options[1].label, /pnpm test/)
  assert.equal(approval.options[1].kind, 'allow_always')
})

test('unsupported native decisions cannot become approval choices', () => {
  const approval = codexApproval('item/commandExecution/requestApproval', { availableDecisions: [{ futureGrant: {} }] }, undefined)
  assert.equal(approval.options[0].kind, 'unsupported')
  assert.equal(permissionPresentation(request(approval), english.t).initialOptionId, null)
})
test('network policy and additional permissions remain visible and scoped', () => {
  const approval = codexApproval('item/commandExecution/requestApproval', {
    networkApprovalContext: { host: 'example.com', protocol: 'https' },
    additionalPermissions: { network: { enabled: true } },
    availableDecisions: [{ applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'example.com', action: 'deny' } } }],
  }, undefined)
  assert.equal(approval.title, 'Allow network access to example.com?')
  assert.equal(approval.options[0].kind, 'reject_always')
  assert.equal(approval.options[0].label, 'Deny future access to example.com')
  assert.ok(approval.details.input)
  assert.equal(permissionPresentation(request(approval), english.t).initialOptionId, null)
})

test('generic ACP options retain provider labels and rejection semantics', () => {
  const model = permissionPresentation(request({ title: 'Apply patch?', options: [
    { id: 'y', kind: 'allow_once', label: 'Apply patch' },
    { id: 'n', kind: 'reject_once', label: 'Skip patch' },
  ], tool_call: { content: [{ type: 'diff', path: '/project/a.ts', oldText: 'old', newText: 'new' }] } }), english.t)
  assert.equal(model.title, 'Apply patch?')
  assert.equal(model.options[1].label, 'Skip patch')
  assert.equal(model.cancelOptionId, null)
  assert.equal(model.initialOptionId, 'y')
  assert.deepEqual(model.details.files, [{ path: '/project/a.ts', before: 'old', after: 'new' }])
})

test('no persistent grant is preselected; explicit cancel stays separate', () => {
  const model = permissionPresentation(request({ options: [
    { id: 'session', kind: 'allow_session', label: 'Allow for this session' },
    { id: 'cancel', kind: 'cancel', label: 'Cancel this turn' },
  ] }), english.t)
  assert.equal(model.initialOptionId, null)
  assert.equal(model.cancelOptionId, 'cancel')
  assert.equal(model.options.length, 1)
})

test('LinkSense-owned command approvals render in the active language', () => {
  const approval = codexApproval('item/commandExecution/requestApproval', {
    command: 'pnpm test',
    cwd: '/project',
    availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'],
  }, undefined)
  const model = permissionPresentation(request(approval), chinese.t)
  assert.equal(model.title, '允许运行此命令？')
  assert.equal(model.category, '命令')
  assert.deepEqual(model.options.map(option => option.label), [
    '允许一次',
    '本次会话允许',
    '拒绝此操作',
  ])
  assert.equal(model.cancelLabel, '取消本轮')
})

test('command-prefix and network amendments keep their exact scope in Chinese', () => {
  const approval = codexApproval('item/commandExecution/requestApproval', {
    command: 'pnpm test',
    availableDecisions: [
      { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['pnpm', 'test'] } },
      { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'example.com', action: 'deny' } } },
    ],
  }, undefined)
  const model = permissionPresentation(request(approval), chinese.t)
  assert.equal(model.options[0].label, '允许以 pnpm test 开头的命令')
  assert.equal(model.options[0].description, '为后续请求保存命令前缀规则。')
  assert.equal(model.options[1].label, '拒绝以后访问 example.com')
})

test('only local tool requests that need a specific macOS permission show its guide', () => {
  const gate = (name: string, server?: string, input = {}) =>
    permissionPresentation(request({
      agent: server ? 'codex' : 'claude',
      presentation: 'linksense',
      details: { kind: 'tool', files: [], tool: { server, name }, input },
    }), chinese.t)
  const computer = 'linksense_computer'
  for (const name of ['desktop_snapshot', 'desktop_click', 'desktop_type', 'desktop_get', 'desktop_press']) {
    const codex = gate(name, computer)
    const claude = gate('mcp__linksense_computer__' + name)
    assert.equal(codex.computerPermission, 'accessibility')
    assert.equal(claude.computerPermission, 'accessibility')
    assert.equal(claude.title, codex.title)
    assert.equal(claude.reason, codex.reason)
  }
  assert.equal(gate('desktop_screenshot', computer).computerPermission, 'screenRecording')
  assert.equal(gate('mcp__linksense_computer__desktop_screenshot').computerPermission, 'screenRecording')
  for (const condition of [{ element: 'ref' }, { text: 'Save' }, { notification: true },
    { menu_closed: true }, { event: 'surface-appeared', surface: 'menu' }])
    assert.equal(gate('desktop_wait', computer, condition).computerPermission, 'accessibility')
  assert.equal(gate('desktop_wait', computer, { event: 'app-launched' }).computerPermission, null)
  assert.equal(gate('desktop_wait', computer, { ms: 300 }).computerPermission, null)
  for (const name of ['desktop_list_apps', 'desktop_list_displays', 'desktop_status', 'desktop_skills_get'])
    assert.equal(gate(name, computer).computerPermission, null)
  assert.equal(gate('desktop_click', 'linksense_browser').computerPermission, null)
  assert.equal(gate('desktop_screenshot').computerPermission, null)
  assert.equal(gate('mcp__linksense_computer__desktop_click', 'other').computerPermission, null)
  assert.equal(permissionPresentation(request({ title: 'desktop_click' }), chinese.t).computerPermission, null)
})

test('Computer Use gates use friendly categories instead of tool names', () => {
  const model = permissionPresentation(request({
    presentation: 'linksense',
    details: { kind: 'tool', files: [], tool: { server: 'linksense_computer', name: 'desktop_screenshot' } },
    options: [
      { id: 'allow', kind: 'allow_once', label: 'Allow once' },
      { id: 'deny', kind: 'cancel', label: 'Decline' },
    ],
  }), chinese.t)
  assert.equal(model.title, '允许 LinkSense 截取应用窗口？')
  assert.equal(model.reason, '任务将接收其他应用的截图。')
  assert.equal(model.cancelLabel, '拒绝')
})

test('permission grants use message scope instead of one-time command wording', () => {
  const model = permissionPresentation(request({
    presentation: 'linksense',
    details: { kind: 'permissions', files: [], input: { network: true } },
    options: [
      { id: 'allow', kind: 'allow_once', label: 'Allow for this message' },
      { id: 'deny', kind: 'reject_once', label: 'Decline' },
    ],
  }), chinese.t)
  assert.equal(model.title, '授予请求的权限')
  assert.equal(model.options[0].label, '仅允许此消息')
  assert.equal(model.options[1].label, '拒绝')
})

test('grouping approval diffs preserves original text and keeps consecutive additions together', () => {
  const patch = '@@ -1 +1 @@\r\n-old\r\n' + '+new\n'.repeat(20_000) + '\n end'
  const runs = approvalDiffRuns(patch)
  assert.deepEqual(runs.map(run => run.kind), ['context', 'deletion', 'addition', 'context'])
  assert.equal(runs.map(run => run.text).join(''), patch)
  assert.deepEqual(approvalDiffRuns(''), [])
})
