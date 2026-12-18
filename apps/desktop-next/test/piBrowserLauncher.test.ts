import assert from 'node:assert/strict'
import { mkdtemp, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ensurePiBrowserLauncher, piBrowserExtensionPath } from '../src/main/pi-browser-launcher.ts'

test('Pi browser launcher keeps Pi configuration and injects the task-scoped browser extension', async () => {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'linksense-pi-launcher-'))
  const command = ensurePiBrowserLauncher(userData, '/electron')
  const extension = await readFile(piBrowserExtensionPath(userData), 'utf8')
  const launcher = await readFile(path.join(userData, 'runtime/pi-browser/launcher.cjs'), 'utf8')

  assert.match(extension, /registerMcpServer\('linksense-browser'/)
  assert.match(launcher, /\/session/)
  assert.match(launcher, /body: JSON\.stringify\(\{ taskId \}\)/)
  assert.match(launcher, /--extension/)
  if (process.platform !== 'win32') {
    assert.ok((await stat(command)).mode & 0o111, 'the Unix launcher must be executable')
  }
})
