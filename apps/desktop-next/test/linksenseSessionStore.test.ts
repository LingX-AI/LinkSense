import assert from 'node:assert/strict'
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { LinkSenseSessionStore } from '../src/main/linksense-session-store.ts'

const session = {
  version: 1 as const,
  origin: 'https://linksense.example.com',
  instanceId: 'a'.repeat(64),
  displayName: 'Example LinkSense',
  loginPath: '/desktop/authorize',
  minimumDesktopVersion: '0.1.0',
  refreshToken: 'r'.repeat(43),
}

test('LinkSenseSessionStore encrypts and restores the refresh session', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'linksense-session-'))
  const store = new LinkSenseSessionStore(dataDir)

  await store.save(session)
  assert.deepEqual(await store.load(), session)

  const keyMode = (await stat(path.join(dataDir, 'linksense', 'session.key'))).mode & 0o777
  const sessionMode = (await stat(path.join(dataDir, 'linksense', 'session.json'))).mode & 0o777
  assert.equal(keyMode, 0o600)
  assert.equal(sessionMode, 0o600)

  await store.clear()
  assert.equal(await store.load(), null)
})

test('LinkSenseSessionStore rejects a corrupt envelope', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'linksense-session-'))
  const store = new LinkSenseSessionStore(dataDir)
  await store.save(session)
  const sessionPath = path.join(dataDir, 'linksense', 'session.json')
  const envelope = JSON.parse(await readFile(sessionPath, 'utf8'))
  envelope.ciphertext = 'not-valid-ciphertext'
  await writeFile(sessionPath, JSON.stringify(envelope))

  assert.equal(await store.load(), null)
})
