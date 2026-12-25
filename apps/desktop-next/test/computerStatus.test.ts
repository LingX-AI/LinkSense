import assert from 'node:assert/strict'
import test from 'node:test'
import { parseComputerStatus } from '../src/main/computer-status.ts'
import { computerPermissionReady, requiredComputerPermission } from '../src/shared/computer-permissions.ts'
import { questionForm } from '../src/main/runtime/protocol.ts'

test('computer status maps macOS permission names to the product contract', () => {
  assert.deepEqual(
    parseComputerStatus({
      ok: true,
      data: {
        version: '1.4.0',
        permissions: {
          accessibility: { state: 'granted' },
          screen_recording: { state: 'denied' },
          automation: { state: 'not_determined' },
        },
      },
    }),
    {
      available: true,
      version: '1.4.0',
      permissions: {
        accessibility: 'granted',
        screenRecording: 'missing',
        automation: 'unknown',
      },
    },
  )
})

test('computer status reports only the installed version, including after a local refresh', () => {
  const current = parseComputerStatus({ ok: true, data: { version: '1.4.0', latestVersion: '2.0.0' } })
  assert.equal(current.version, '1.4.0')
  assert.ok(!('latestVersion' in current))
  assert.equal(parseComputerStatus({ ok: true, data: { version: '1.4.2' } }).version, '1.4.2')
  assert.equal(parseComputerStatus({ ok: true, data: { latestVersion: '2.0.0' } }).version, null)
})

test('Windows reports capture without a permission prompt separately from UI Automation', () => {
  const status = parseComputerStatus({ ok: true, data: {
    permissions: {
      accessibility: { state: 'denied' },
      screen_recording: { state: 'not_required' },
      automation: { state: 'not_required' },
    },
  } })
  assert.deepEqual(status.permissions, {
    accessibility: 'missing', screenRecording: 'notRequired', automation: 'notRequired',
  })
})

test('only Windows capture may proceed to a user decision without an OS grant', () => {
  const status = {
    available: true, platform: 'win32', version: '1.4.0', bundleIdentifier: 'org.linksense.desktop',
    permissions: { accessibility: 'notRequired', screenRecording: 'notRequired', automation: 'unknown' },
  } as const
  assert.equal(computerPermissionReady(status, 'screenRecording'), true)
  assert.equal(computerPermissionReady(status, 'accessibility'), false)
  assert.equal(computerPermissionReady({ ...status, platform: 'darwin' }, 'screenRecording'), false)
  assert.equal(computerPermissionReady({ ...status, available: false }, 'screenRecording'), false)
  assert.equal(computerPermissionReady(null, 'screenRecording'), false)
})

test('Computer Use tools require the matching OS permission before Full access can grant them', () => {
  assert.equal(requiredComputerPermission('desktop_screenshot'), 'screenRecording')
  assert.equal(requiredComputerPermission('desktop_snapshot'), 'accessibility')
  assert.equal(requiredComputerPermission('desktop_click'), 'accessibility')
  assert.equal(requiredComputerPermission('desktop_wait', { element: 'ref' }), 'accessibility')
  assert.equal(requiredComputerPermission('desktop_wait', { ms: 250 }), null)
  assert.equal(requiredComputerPermission('desktop_list_windows'), null)
  assert.equal(requiredComputerPermission('desktop_status'), null)
})

test('computer status fails closed on an unavailable runtime envelope', () => {
  const status = parseComputerStatus({ ok: false, error: 'permission helper failed' })
  assert.equal(status.available, false)
  assert.equal(status.error, 'permission helper failed')
  assert.deepEqual(status.permissions, {
    accessibility: 'unknown',
    screenRecording: 'unknown',
    automation: 'unknown',
  })
})

test('provider question choices stay selectable instead of becoming free text', () => {
  const form = questionForm([
    {
      id: 'mcp_tool_call_approval_call_1',
      question: 'Allow this tool?',
      options: [{ label: 'Allow' }, { label: 'Cancel' }],
    },
  ])
  const field = form.requestedSchema.properties.mcp_tool_call_approval_call_1
  assert.deepEqual(field.oneOf, [
    { const: 'Allow', title: 'Allow' },
    { const: 'Cancel', title: 'Cancel' },
  ])
})
