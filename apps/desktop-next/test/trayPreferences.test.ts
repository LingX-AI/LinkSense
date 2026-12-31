import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTrayEnabled, saveTrayEnabled, trayPreferenceUpdate } from '../src/main/tray-preferences.ts'

test('tray preference defaults to enabled, persists toggles, and recovers from invalid files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'linksense-tray-pref-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  assert.equal(loadTrayEnabled(dir), true)
  saveTrayEnabled(dir, false)
  assert.equal(loadTrayEnabled(dir), false)
  saveTrayEnabled(dir, true)
  assert.equal(loadTrayEnabled(dir), true)

  writeFileSync(join(dir, 'tray-preferences.json'), '{"enabled":"yes"}')
  assert.equal(loadTrayEnabled(dir), true)
  writeFileSync(join(dir, 'tray-preferences.json'), 'not json')
  assert.equal(loadTrayEnabled(dir), true)

  assert.deepEqual(trayPreferenceUpdate.parse({ enabled: false }), { enabled: false })
  assert.equal(trayPreferenceUpdate.safeParse({ enabled: 'false' }).success, false)
  assert.equal(trayPreferenceUpdate.safeParse({ enabled: true, extra: 1 }).success, false)
})
