import assert from 'node:assert/strict'
import test from 'node:test'
import { parseComputerStatus } from '../src/main/computer-status.ts'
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
