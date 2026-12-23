import assert from 'node:assert/strict'
import test from 'node:test'

import { isTrustedRendererUrl, shouldAllowMainFrameNavigation } from '../src/main/renderer-navigation.ts'

test('only file renderer and dev server origin count as trusted IPC callers', () => {
  assert.equal(isTrustedRendererUrl('file:///Applications/LinkSense.app/Contents/Resources/app.asar/out/renderer/index.html'), true)
  assert.equal(isTrustedRendererUrl('https://evil.example/index.html'), false)
  assert.equal(isTrustedRendererUrl('http://localhost:5173/index.html', 'http://localhost:5173'), true)
  assert.equal(isTrustedRendererUrl('http://localhost:5173.evil.example/', 'http://localhost:5173'), false)
  assert.equal(isTrustedRendererUrl('http://127.0.0.1:5173/', 'http://localhost:5173'), false)
  assert.equal(isTrustedRendererUrl('not a url'), false)
})

test('main frame may change hash but never navigate to another document', () => {
  const current = 'file:///app/out/renderer/index.html'
  assert.equal(shouldAllowMainFrameNavigation(current, `${current}#thread-1`), true)
  assert.equal(shouldAllowMainFrameNavigation(current, current), true)
  assert.equal(shouldAllowMainFrameNavigation(current, 'file:///app/other.html'), false)
  assert.equal(shouldAllowMainFrameNavigation(current, 'https://evil.example/'), false)
  assert.equal(shouldAllowMainFrameNavigation('', 'https://evil.example/'), false)
})
