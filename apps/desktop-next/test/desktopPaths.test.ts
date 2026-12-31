import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import { codexHomePath, runtimeHomePath } from '../src/main/desktop-paths.ts'

test('codexHomePath keeps Codex state inside the desktop data directory', () => {
  assert.equal(
    codexHomePath('/Users/example/Library/Application Support/LinkSense Desktop'),
    path.join('/Users/example/Library/Application Support/LinkSense Desktop', 'codex'),
  )
})

test('runtimeHomePath isolates user-level agent configuration from the desktop data', () => {
  assert.equal(
    runtimeHomePath('/Users/example/Library/Application Support/LinkSense Desktop'),
    path.join('/Users/example/Library/Application Support/LinkSense Desktop', 'home'),
  )
})
