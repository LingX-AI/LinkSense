import assert from 'node:assert/strict'
import test from 'node:test'

import { devServerStatusKey, devServerToolData, parseDevServerPart } from '../src/shared/dev-server.ts'

test('recognizes a local development server and keeps its browser URL', () => {
  const part = devServerToolData(
    { command: 'pnpm dev', description: 'Start the preview' },
    'ready - Local: http://localhost:5180/',
    'tool-1',
    'running',
  )
  assert.deepEqual(part, {
    schema_version: 1,
    id: 'tool-1',
    title: 'Start the preview',
    command: 'pnpm dev',
    status: 'running',
    url: 'http://localhost:5180/',
    logs: 'ready - Local: http://localhost:5180/',
  })
})

test('normalizes a bare localhost address printed by a development server', () => {
  const part = devServerToolData({ command: 'pnpm dev' }, 'Local: localhost:5180', 'tool-bare-url', 'running')
  assert.equal(part?.url, 'http://localhost:5180')
})

test('strips terminal color codes before extracting a development server URL', () => {
  const part = devServerToolData(
    { command: 'pnpm dev' },
    '\u001b[32mLocal: http://localhost:5173/\u001b[39m',
    'tool-ansi-url',
    'running',
  )
  assert.equal(part?.url, 'http://localhost:5173/')
  assert.equal(part?.logs, 'Local: http://localhost:5173/')
})

test('prefers localhost and normalizes IPv6 loopback URLs for the server card', () => {
  const preferred = devServerToolData(
    { command: 'pnpm dev' },
    'Listening on http://[::1]:5173/ and http://localhost:5173/',
    'tool-ipv6-pair',
    'running',
  )
  assert.equal(preferred?.url, 'http://localhost:5173/')
  const normalized = devServerToolData(
    { command: 'pnpm dev' },
    'Local: http://[::1]:5173/',
    'tool-ipv6',
    'running',
  )
  assert.equal(normalized?.url, 'http://localhost:5173/')
  const bare = devServerToolData(
    { command: 'pnpm dev' },
    'Local: [::1]:5173',
    'tool-ipv6-bare',
    'running',
  )
  assert.equal(bare?.url, 'http://localhost:5173')
  assert.equal(parseDevServerPart({
    schema_version: 1, id: 'stored-ipv6', title: 'Stored', command: 'pnpm dev', status: 'stopped',
    url: 'http://[::1]:5173',
  })?.url, 'http://localhost:5173')
})

test('keeps a server card for a headless development command without inventing a URL', () => {
  const part = devServerToolData({ command: 'python -m http.server 9000' }, 'Serving files', 'tool-2', 'completed')
  assert.equal(part?.url, undefined)
  assert.equal(part?.status, 'completed')
  assert.equal(part?.logs, 'Serving files')
})

test('distinguishes server launchers from file names, quoted arguments and build commands', () => {
  for (const command of [
    'find / -iname "*NEXT-business-os*"',
    'cat ./vite.config.ts',
    'printf "%s" "cd demo && npm run dev"',
    'cd "path && vite" && cat README.md',
    'npx next build',
    'npm run dev:docs',
  ]) {
    assert.equal(devServerToolData({ command }, '', 'ordinary-tool', 'running'), null, command)
  }

  for (const command of [
    'cd "sample project" && pnpm run dev',
    'PORT=3000 npx next dev',
    './node_modules/.bin/vite --host 127.0.0.1',
    'python3 -m http.server 9000',
  ]) {
    assert.ok(devServerToolData({ command }, '', 'server-tool', 'running'), command)
  }
})

test('rejects arbitrary localhost output and malformed persisted parts', () => {
  assert.equal(devServerToolData({ command: 'curl http://example.test' }, 'http://localhost:5180', 'tool-3', 'completed'), null)
  assert.equal(parseDevServerPart({ schema_version: 1, id: 'x', title: 'x', command: 'x', status: 'unknown' }), null)
  assert.equal(parseDevServerPart({ schema_version: 1, id: 'x', title: 'x', command: 'npm run dev', status: 'stopped' })?.status, 'stopped')
  assert.equal(devServerStatusKey('completed'), 'stopped')
})
