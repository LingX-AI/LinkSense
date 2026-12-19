import assert from 'node:assert/strict'
import test from 'node:test'

import { formatBytes, titleFrom } from '../src/renderer/src/format.ts'

test('titleFrom keeps the first line and truncates long titles', () => {
  assert.equal(titleFrom('  Fix the login flow\nSecond line'), 'Fix the login flow')
  assert.equal(titleFrom('   \n  '), 'New chat')
  assert.equal(
    titleFrom('a'.repeat(60)),
    `${'a'.repeat(47)}…`,
  )
})

test('formatBytes keeps compact units', () => {
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(2048), '2.0 KB')
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB')
})
