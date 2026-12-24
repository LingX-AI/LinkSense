import assert from 'node:assert/strict'
import test from 'node:test'
import {
  browserAddress, browserShortcut, browserUrl, cloudDesktopBrowserScope, desktopBrowserCommandSchema,
  desktopBrowserRequestSchema, globalDesktopBrowserScope, isDesktopRendererUrl, localDesktopBrowserScope,
} from '../src/shared/in-app-browser.ts'
import { inAppBrowserPartition } from '../src/main/browser-partition.ts'

test('the desktop renderer origin and its loopback aliases are not browser pages', () => {
  const renderer = 'http://localhost:5173'
  assert.equal(isDesktopRendererUrl('http://localhost:5173/', renderer), true)
  assert.equal(isDesktopRendererUrl('http://127.0.0.1:5173/missing', renderer), true)
  assert.equal(isDesktopRendererUrl('http://[::1]:5173/', renderer), true)
  assert.equal(isDesktopRendererUrl('http://localhost:5174/', renderer), false)
  assert.equal(isDesktopRendererUrl('https://example.com/', renderer), false)
  assert.equal(isDesktopRendererUrl('http://localhost:5173/', undefined), false)
})

test('web links admit HTTP(S) with a real host and exclude credentials and local or external schemes', () => {
  assert.equal(browserUrl('https://example.com/path?q=2#top'), 'https://example.com/path?q=2#top')
  assert.equal(browserUrl('http://127.0.0.1:4010/preview'), 'http://127.0.0.1:4010/preview')
  for (const url of ['file:///example.html', 'javascript:void(0)', 'data:text/plain,hi', 'mailto:hi@example.com',
    'linksense-desktop://login', 'https://name:pass@example.com', 'https:example.com', 'https:///example.com',
    'blob:https://example.com/fake', 'http://', 'https://example.com\\another', 'https://example.com/\npath']) {
    assert.equal(browserUrl(url), null, url)
  }
})

test('typed addresses accept website shorthand and localhost while leaving search text unsent', () => {
  assert.equal(browserAddress(' example.com/about '), 'https://example.com/about')
  assert.equal(browserAddress('localhost:8000/path'), 'http://localhost:8000/path')
  assert.equal(browserAddress('[::1]:8000/path'), 'http://[::1]:8000/path')
  assert.equal(browserAddress('127.0.0.1:8000/path'), 'http://127.0.0.1:8000/path')
  for (const input of ['search for examples', 'my folder', 'https://', '/local/path', 'http://user@example.com',
    'example.com@127.0.0.1', '//example.com', 'file:hello.txt']) {
    assert.equal(browserAddress(input), null, input)
  }
})

test('browser commands reject unrecognized fields and bounds and require a stable target for navigation', () => {
  const id = '00000000-0000-4000-8000-000000000001'
  assert.ok(desktopBrowserCommandSchema.safeParse({ type: 'navigate', id, url: 'example.com' }).success)
  assert.ok(desktopBrowserCommandSchema.safeParse({ type: 'bounds', bounds: { x: 0, y: 85, width: 760, height: 435 } }).success)
  assert.ok(desktopBrowserCommandSchema.safeParse({ type: 'show' }).success)
  assert.ok(desktopBrowserCommandSchema.safeParse({ type: 'occlude', occluded: true }).success)
  assert.equal(desktopBrowserCommandSchema.safeParse({ type: 'show', url: 'https://example.com' }).success, false)
  assert.equal(desktopBrowserCommandSchema.safeParse({ type: 'navigate', url: 'https://example.com' }).success, false)
  assert.equal(desktopBrowserCommandSchema.safeParse({ type: 'hide', url: 'https://example.com' }).success, false)
  assert.equal(desktopBrowserCommandSchema.safeParse({ type: 'bounds', bounds: { x: -1, y: 8, width: 760, height: 435 } }).success, false)
  assert.equal(desktopBrowserCommandSchema.safeParse({ type: 'occlude' }).success, false)
})

test('browser requests carry a stable session scope and isolate their persistent partitions', () => {
  const first = localDesktopBrowserScope('task-a')
  const second = localDesktopBrowserScope('task-b')
  assert.notEqual(first, second)
  assert.equal(cloudDesktopBrowserScope('account-a', 'conversation-a'), 'cloud:account-a:conversation-a')
  assert.notEqual(globalDesktopBrowserScope, first)
  assert.ok(desktopBrowserRequestSchema.safeParse({
    scopeId: first,
    command: { type: 'show' },
  }).success)
  assert.equal(desktopBrowserRequestSchema.safeParse({
    command: { type: 'show' },
  }).success, false)
  assert.notEqual(inAppBrowserPartition(first), inAppBrowserPartition(second))
  assert.equal(inAppBrowserPartition(first), inAppBrowserPartition(first))
  assert.match(inAppBrowserPartition(first), /^persist:linksense-in-app-browser-[0-9a-f]{32}$/u)
  assert.doesNotMatch(inAppBrowserPartition(first), /task-a/u)
})

test('native browsing shortcuts ignore modified key combinations, IME and held keys', () => {
  const key = { type: 'keyDown' as const, key: 'l', meta: true, control: false, shift: false, alt: false,
    isComposing: false, isAutoRepeat: false }
  assert.equal(browserShortcut(key), 'address')
  assert.equal(browserShortcut({ ...key, key: 'w', meta: false, control: true }), 'close')
  assert.equal(browserShortcut({ ...key, key: 't' }), 'new-tab')
  assert.equal(browserShortcut({ ...key, key: 'r' }), 'reload')
  for (const rejected of [{ shift: true }, { alt: true }, { control: true }, { meta: false },
    { isComposing: true }, { isAutoRepeat: true }, { type: 'keyUp' as const }, { key: 'n' }]) {
    assert.equal(browserShortcut({ ...key, ...rejected }), null)
  }
})
