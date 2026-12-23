import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildDiagnosticReport,
  diagnosticsMenuLabel,
  type DiagnosticsSnapshot,
} from '../src/main/diagnostics-core.ts'

const snapshot: DiagnosticsSnapshot = {
  appVersion: '0.1.0',
  platform: 'darwin',
  arch: 'arm64',
  codexVersion: '0.172.0',
  linkSenseConfigured: true,
  linkSenseSignedIn: true,
  cloudTasks: true,
  relayActive: true,
  serverModelConfigured: true,
  localProviderConfigured: false,
  notificationSupported: true,
  computer: {
    available: true,
    version: '1.4.0',
    permissions: {
      accessibility: 'granted',
      screenRecording: 'missing',
      automation: 'unknown',
    },
  },
}

test('the diagnostic report has a fixed content-free shape', () => {
  const report = buildDiagnosticReport(snapshot)
  assert.deepEqual(report, {
    appVersion: '0.1.0',
    platform: 'darwin',
    arch: 'arm64',
    codex: { version: '0.172.0', runtime: 'native', isolatedHome: true },
    linkSense: { configured: true, signedIn: true, cloudTasks: true },
    models: {
      relayActive: true,
      serverModelConfigured: true,
      localProviderConfigured: false,
    },
    computer: {
      available: true,
      version: '1.4.0',
      permissions: {
        accessibility: 'granted',
        screenRecording: 'missing',
        automation: 'unknown',
      },
    },
    notifications: { supported: true },
    update: { source: 'github-desktop' },
  })
  const serialized = JSON.stringify(report)
  for (const forbidden of [
    'https://',
    'Bearer ',
    'sk-',
    '/Users/',
    'token',
    'email',
    'conversation',
    'task_id',
  ]) {
    assert.equal(serialized.includes(forbidden), false)
  }
})

test('diagnostics menu labels support Chinese and English and fall back to English', () => {
  assert.equal(diagnosticsMenuLabel('zh-CN', 'help'), '帮助')
  assert.equal(diagnosticsMenuLabel('en-GB', 'exportDiagnostics'), 'Export Diagnostics…')
  assert.equal(diagnosticsMenuLabel('es-MX', 'exportFailed'), 'Diagnostics export failed')
  assert.equal(diagnosticsMenuLabel('pt-PT', 'help'), 'Help')
  assert.equal(diagnosticsMenuLabel('fr-CA', 'exportDiagnostics'), 'Export Diagnostics…')
  assert.equal(diagnosticsMenuLabel('ja-JP', 'exportFailed'), 'Diagnostics export failed')
})
