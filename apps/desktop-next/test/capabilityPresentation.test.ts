import assert from 'node:assert/strict'
import test from 'node:test'
import type { CodexHostCapabilities } from '../src/shared/protocol.ts'
import {
  capabilityHealthSummary,
  capabilityStateTone,
  isCapabilityIssue,
  mcpStatusTone,
} from '../src/renderer/src/capabilityPresentation.ts'

function skill(id: string, state: CodexHostCapabilities['skills'][number]['state']) {
  return { id, name: id, sources: ['global' as const], state, description: '', enabled: true }
}

function server(name: string, status: string | undefined, state: CodexHostCapabilities['mcpServers'][number]['state'] = 'installed') {
  return { id: 'native:' + name, name, sources: ['local' as const], state, detail: '', toolCount: 1, status }
}

test('MCP runtime status maps to health tones', () => {
  assert.equal(mcpStatusTone('connected'), 'ok')
  assert.equal(mcpStatusTone('authenticationRequired'), 'warning')
  assert.equal(mcpStatusTone('failed'), 'danger')
  assert.equal(mcpStatusTone('notStarted'), 'muted')
  assert.equal(mcpStatusTone(undefined), 'muted')
  assert.equal(mcpStatusTone('unknown'), 'muted')
})

test('capability states distinguish healthy, warning, and broken entries', () => {
  assert.equal(capabilityStateTone('installed'), 'ok')
  assert.equal(capabilityStateTone('linked'), 'ok')
  assert.equal(capabilityStateTone('conflict'), 'warning')
  assert.equal(capabilityStateTone('changed'), 'warning')
  assert.equal(capabilityStateTone('missing'), 'danger')
  assert.equal(capabilityStateTone('unsupported'), 'danger')
  assert.equal(isCapabilityIssue('installed'), false)
  assert.equal(isCapabilityIssue('changed'), true)
})

test('capability health summary counts connected servers, attention, and link issues', () => {
  const data: Pick<CodexHostCapabilities, 'skills' | 'mcpServers'> = {
    skills: [skill('ok', 'linked'), skill('gone', 'missing'), skill('race', 'conflict')],
    mcpServers: [
      server('live', 'connected'),
      server('auth', 'authenticationRequired'),
      server('down', 'failed', 'changed'),
      server('idle', 'notStarted'),
    ],
  }
  assert.deepEqual(capabilityHealthSummary(data), { mcpConnected: 1, mcpAttention: 2, issues: 3 })
  assert.deepEqual(capabilityHealthSummary({ skills: [], mcpServers: [] }), { mcpConnected: 0, mcpAttention: 0, issues: 0 })
})
