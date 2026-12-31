import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { appShortcut, formatShortcutBadge } from '../src/renderer/src/appShortcuts.ts'

const base = { key: 'k', keyCode: 75, isComposing: false, repeat: false, defaultPrevented: false, altKey: false, ctrlKey: false, metaKey: true, shiftKey: false }

test('appShortcut maps Codex-style desktop chords', () => {
  assert.equal(appShortcut(base), 'command-palette')
  assert.equal(appShortcut({ ...base, metaKey: false, ctrlKey: true }), 'command-palette')
  assert.equal(appShortcut({ ...base, key: 'p', shiftKey: true }), 'command-palette')
  assert.equal(appShortcut({ ...base, key: 'P', shiftKey: true }), 'command-palette')
  assert.equal(appShortcut({ ...base, key: 'p' }), 'quick-open')
  assert.equal(appShortcut({ ...base, key: ',' }), 'settings')
  assert.equal(appShortcut({ ...base, key: 'b' }), 'toggle-sidebar')
  assert.equal(appShortcut({ ...base, key: 'B', shiftKey: true }), null)
  assert.equal(appShortcut({ ...base, key: 's' }), null)
  assert.equal(appShortcut({ ...base, key: 'o', metaKey: false, ctrlKey: true }), null)
})

test('appShortcut ignores IME, repeats, Alt chords, prevented events, and Ctrl+Cmd conflicts', () => {
  assert.equal(appShortcut({ ...base, isComposing: true }), null)
  assert.equal(appShortcut({ ...base, keyCode: 229 }), null)
  assert.equal(appShortcut({ ...base, repeat: true }), null)
  assert.equal(appShortcut({ ...base, altKey: true }), null)
  assert.equal(appShortcut({ ...base, defaultPrevented: true }), null)
  assert.equal(appShortcut({ ...base, ctrlKey: true }), null)
  assert.equal(appShortcut({ ...base, metaKey: false }), null)
})

test('formatShortcutBadge formats macOS and non-macOS glyphs', () => {
  assert.equal(formatShortcutBadge('command-palette', 'MacIntel'), '⌘K')
  assert.equal(formatShortcutBadge('quick-open', 'MacIntel'), '⌘P')
  assert.equal(formatShortcutBadge('settings', 'MacIntel'), '⌘,')
  assert.equal(formatShortcutBadge('toggle-sidebar', 'MacIntel'), '⌘B')
  assert.equal(formatShortcutBadge('view-cycle', 'MacIntel'), '⌃O')
  assert.equal(formatShortcutBadge('command-palette', 'Win32'), 'Ctrl+K')
  assert.equal(formatShortcutBadge('view-cycle', 'Win32'), 'Ctrl+O')
  assert.equal(formatShortcutBadge('rewind', 'MacIntel'), 'Esc Esc')
})

test('global chords survive native menu and editor keymaps (capture listeners + main Cmd+B bridge)', () => {
  const appSource = readFileSync(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8')
  const viewContextSource = readFileSync(new URL('../src/renderer/src/TranscriptViewContext.tsx', import.meta.url), 'utf8')
  const mainSource = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
  assert.match(appSource, /window\.addEventListener\('keydown', onKey, true\)/)
  assert.match(appSource, /onToggleSidebarShortcut\(/)
  assert.match(viewContextSource, /window\.addEventListener\('keydown', onKeyDown, true\)/)
  assert.match(mainSource, /'app:toggle-sidebar-shortcut'/)
  assert.match(mainSource, /input\.key\.toLowerCase\(\) === 'b'/)
})
