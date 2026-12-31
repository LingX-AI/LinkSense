import assert from 'node:assert/strict'
import test from 'node:test'

import { settingsSearchShortcut, editorCommandSchema, editorDestination, editorBounds } from '../src/shared/inline-editor.ts'
import { isLinkSenseAccountSettings, linkSenseEditorPath } from '../src/shared/linksense.ts'

test('opens account forms in focused mode and leaves resource editor routes intact', () => {
  assert.equal(linkSenseEditorPath('profile'), '/settings/profile?desktop_settings=1')
  assert.equal(linkSenseEditorPath('mcp'), '/settings/mcp?desktop_settings=1')
  assert.equal(linkSenseEditorPath('archived'), '/archived?desktop_settings=1')
  assert.equal(linkSenseEditorPath('sites'), '/capabilities?section=application&app_scope=sites')
})

test('rejects arbitrary URLs, administration paths, and inherited keys', () => {
  for (const input of ['/admin/models', 'https://example.com', 'constructor', '__proto__', null]) {
    assert.equal(isLinkSenseAccountSettings(input), false)
    assert.throws(() => linkSenseEditorPath(input), /Unknown LinkSense editor/)
  }
})

test('application editors bind validated IDs to the active account and reject external paths', () => {
  const applicationId = '10000000-0000-4000-8000-000000000001'
  const conversationId = '20000000-0000-4000-8000-000000000001'
  const run = { type: 'applicationRun', applicationId, conversationId, accountScope: 'first' }
  assert.equal(linkSenseEditorPath(run, 'first'), `/applications/${applicationId}/run/${conversationId}`)
  assert.equal(linkSenseEditorPath({ type: 'publicKnowledge', applicationId, accountScope: 'first' }, 'first'),
    `/capabilities/applications/${applicationId}/public-knowledge`)
  assert.equal(linkSenseEditorPath({ type: 'applicationCatalog', scope: 'owned', accountScope: 'first' }, 'first'),
    '/capabilities?section=application&app_scope=owned')
  assert.throws(() => linkSenseEditorPath(run, 'second'))
  assert.throws(() => linkSenseEditorPath(run))
  for (const target of [
    { ...run, applicationId: '../admin' },
    { ...run, conversationId: 'https://example.test' },
    { ...run, url: '/admin' },
    { type: 'applicationCatalog', accountScope: 'first', scope: 'admin' },
  ]) assert.throws(() => linkSenseEditorPath(target, 'first'))
})

test('desktop exposes the Web personal settings in the same order and keeps admin pages out', async () => {
  const { personalSettings, desktopSettings, settingsIcons } = await import('../src/renderer/src/settingsCatalog.ts')
  const { readFile } = await import('node:fs/promises')
  // Windows desktop CI installs only Desktop dependencies, so read the Web catalog without importing React.
  const catalog = await readFile(new URL('../../web/src/components/shell/settings-navigation-items.ts', import.meta.url), 'utf8')
  const personal = catalog.match(/const personalSettingsItems\b[^=]*=\s*\[([\s\S]*?)^\]/m)?.[1]
  assert.ok(personal, 'Web personal settings catalog')
  const routes = [...personal.matchAll(/to: "([^"]+)"/g)].map(match => match[1])
  assert.deepEqual(personalSettings.map(key => key === 'appearance' ? '/settings/appearance'
    : linkSenseEditorPath(key).split('?')[0]), routes)
  const lucide = await import('lucide-react')
  const glyphs = [...personal.matchAll(/icon: (\w+Icon),/g)].map(match => match[1])
  assert.equal(glyphs.length, personalSettings.length)
  for (const [index, key] of personalSettings.entries()) {
    assert.equal(settingsIcons[key], Reflect.get(lucide, glyphs[index]), key + ' uses the Web glyph')
  }
  const icons = [...personalSettings, ...desktopSettings].map(key => settingsIcons[key])
  assert.equal(new Set(icons).size, icons.length)
  assert.deepEqual(desktopSettings, ['connection', 'models', 'device', 'updates'])
  assert.throws(() => linkSenseEditorPath('/admin/users'))
})

test('the inline editor accepts a scoped account form and refuses untrusted inputs', () => {
  const input = {
    id: '10000000-0000-4000-8000-000000000001', type: 'show', target: 'security',
    accountScope: 'signed-in', theme: 'dark', locale: 'zh-CN',
    bounds: { x: 248, y: 46, width: 952, height: 754 },
  }
  const request = editorCommandSchema.parse(input)
  assert.ok(request.type === 'show')
  const origin = 'https://app.example'
  assert.equal(editorDestination(request, origin, 'signed-in'), origin + '/settings/security?desktop_settings=1')
  assert.equal(editorDestination({ ...request, target: 'sensitiveData' }, origin, 'signed-in'),
    origin + '/settings/sensitive-data?desktop_settings=1')
  assert.throws(() => editorDestination(request, origin, 'other-account'))
  assert.throws(() => editorDestination(request, 'http://app.example', 'signed-in'))
  assert.throws(() => editorDestination({ ...request, target: 'https://outside.example' }, origin, 'signed-in'))
  for (const invalid of [{ id: '' }, { theme: 'unknown' }, { locale: 'unknown' },
    { bounds: { ...request.bounds, x: -1 } }, { auth: 'unexpected' }]) {
    assert.equal(editorCommandSchema.safeParse({ ...input, ...invalid }).success, false)
  }
})

test('settings search handles only an unmodified non-repeating Cmd/Ctrl K in the child view', () => {
  const input = {
    type: 'keyDown', key: 'k', meta: true, control: false,
    alt: false, shift: false, isAutoRepeat: false, isComposing: false,
  }
  assert.equal(settingsSearchShortcut(input), true)
  assert.equal(settingsSearchShortcut({ ...input, meta: false, control: true, key: 'K' }), true)
  for (const change of [
    { meta: false }, { key: 'a' }, { alt: true }, { shift: true }, { isComposing: true },
    { isAutoRepeat: true }, { type: 'keyUp' },
  ]) assert.equal(settingsSearchShortcut({ ...input, ...change }), false)
})

test('the inline panel stays inside the window as it shrinks and allows room for navigation', () => {
  const panel = { x: 240, y: 46, width: 960, height: 754 }
  assert.deepEqual(editorBounds(panel, 900, 700, 1), { x: 240, y: 46, width: 660, height: 654 })
  assert.deepEqual(editorBounds(panel, 1200, 800, 1.5), { x: 360, y: 69, width: 840, height: 731 })
  assert.deepEqual(editorBounds(panel, 230, 40, 1), { x: 230, y: 40, width: 0, height: 0 })
})
