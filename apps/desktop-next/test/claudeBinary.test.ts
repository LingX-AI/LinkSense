import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import { resolveClaudeBinary } from '../src/main/claude-binary.ts'

const existsAmong = (...present: string[]) => (candidate: string) =>
  present.includes(candidate)

test('resolveClaudeBinary prefers an explicit LINKSENSE_CLAUDE_BIN that exists', () => {
  const explicit = '/opt/custom/claude'
  assert.equal(
    resolveClaudeBinary({
      home: '/Users/example',
      env: { LINKSENSE_CLAUDE_BIN: explicit },
      platform: 'darwin',
      exists: existsAmong(explicit, '/Users/example/.local/bin/claude'),
    }),
    explicit,
  )
})

test('resolveClaudeBinary falls back to the installer location when the explicit path is absent', () => {
  const installed = path.join('/Users/example', '.local', 'bin', 'claude')
  assert.equal(
    resolveClaudeBinary({
      home: '/Users/example',
      env: { LINKSENSE_CLAUDE_BIN: '/opt/stale/claude' },
      platform: 'darwin',
      exists: existsAmong(installed),
    }),
    installed,
  )
})

test('resolveClaudeBinary walks the login-shell PATH', () => {
  const onPath = path.join('/custom/bin', 'claude')
  assert.equal(
    resolveClaudeBinary({
      home: '/Users/example',
      env: {},
      platform: 'darwin',
      pathValue: '/custom/bin:/usr/bin',
      exists: existsAmong(onPath),
    }),
    onPath,
  )
})

test('resolveClaudeBinary returns null when Claude Code is not installed', () => {
  assert.equal(
    resolveClaudeBinary({
      home: '/Users/example',
      env: {},
      platform: 'darwin',
      pathValue: '/usr/bin:/bin',
      exists: () => false,
    }),
    null,
  )
})

test('resolveClaudeBinary looks for Windows executable names', () => {
  const installed = path.join('C:\\Users\\example', '.local', 'bin', 'claude.exe')
  assert.equal(
    resolveClaudeBinary({
      home: 'C:\\Users\\example',
      env: {},
      platform: 'win32',
      pathValue: 'C:\\Windows\\System32',
      exists: existsAmong(installed),
    }),
    installed,
  )
})
