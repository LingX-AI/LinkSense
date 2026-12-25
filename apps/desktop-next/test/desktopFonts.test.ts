import assert from 'node:assert/strict'
import test from 'node:test'
import { inEditorOrigin } from '../src/shared/inline-editor.ts'
import { desktopFontPlatform } from '../src/shared/desktop-fonts.ts'

test('desktop typography keeps Apple and Windows families off other platforms', () => {
  assert.equal(desktopFontPlatform('MacIntel'), 'mac')
  assert.equal(desktopFontPlatform('Win32'), 'windows')
  assert.equal(desktopFontPlatform('Linux x86_64'), undefined)
})

test('the editor font is restricted to the exact LinkSense origin', () => {
  const origin = 'https://team.example.org'
  assert.equal(inEditorOrigin(origin + '/settings/security', origin), true)
  for (const url of ['about:blank', 'invalid', origin + '.example.com/', origin + ':4000/', 'http://team.example.org/']) {
    assert.equal(inEditorOrigin(url, origin), false)
  }
})
