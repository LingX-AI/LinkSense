import assert from 'node:assert/strict'
import test from 'node:test'
import { tsImport } from 'tsx/esm/api'

const { menuEntryKey }: typeof import('../src/renderer/src/Menu.tsx') =
  await tsImport('../src/renderer/src/Menu.tsx', import.meta.url)

test('menu keys keep items, separators and sections in separate namespaces', () => {
  const keys = [
    menuEntryKey({ separator: 'manage' }),
    menuEntryKey({ id: 'manage', label: 'Manage' }),
    menuEntryKey({ section: 'manage' }),
  ]
  assert.equal(new Set(keys).size, keys.length)
})
