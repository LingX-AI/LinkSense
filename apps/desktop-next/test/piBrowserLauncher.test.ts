import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { ensurePiBrowserLauncher, piBrowserExtensionPath } from '../src/main/pi-browser-launcher.ts'

test('Pi browser launcher keeps Pi configuration and injects the task-scoped browser extension', async t => {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'linksense-pi-launcher-'))
  t.after(() => rm(userData, { recursive: true, force: true }))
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

test('Pi requires a shared gateway and explicitly selects its model for the CLI', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'linksense-pi-launcher-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  ensurePiBrowserLauncher(dir, process.execPath)
  const extension = piBrowserExtensionPath(dir)
  const fakePi = `
    const args = process.argv.slice(1)
    import(require('node:url').pathToFileURL(args[1])).then(({ default: load }) => load({
      registerProvider(id, config) {
        console.log(JSON.stringify({
          args, id, api: config.api, tokenApplied: config.apiKey === 'test-only',
          inherited: Object.keys(process.env).filter(key => key.startsWith('LINKSENSE_SHARED_')),
        }))
      },
    }))
  `
  const launch = (config?: object | string) => promisify(execFile)(process.execPath, [
    path.join(dir, 'runtime/pi-browser/launcher.cjs'), '-e', fakePi, '--',
  ], {
    env: {
      LINKSENSE_PI_REAL_COMMAND: process.execPath, LINKSENSE_PI_BROWSER_EXTENSION: extension,
      ...(config && { LINKSENSE_SHARED_MODEL_CONFIG: typeof config === 'string' ? config : JSON.stringify(config) }),
    },
    timeout: 5000,
  })
  const provider = {
    providerId: 'team', protocol: 'responses', baseUrl: 'http://127.0.0.1:4321/v1', apiKey: 'test-only',
    defaultModel: 'chosen', models: [{ id: 'chosen', name: 'Chosen' }],
  }
  await assert.rejects(launch(), /MODEL_PROVIDER_INCOMPATIBLE/)
  await assert.rejects(launch('{"apiKey":"test-only",x}'), { stderr: 'Error: MODEL_PROVIDER_INCOMPATIBLE\n' })
  await assert.rejects(launch({ ...provider, apiKey: '' }), /MODEL_PROVIDER_INCOMPATIBLE/)
  await assert.rejects(launch({ ...provider, apiKey: '$UNRELATED_KEY' }), /MODEL_PROVIDER_INCOMPATIBLE/)
  await assert.rejects(launch({ ...provider, defaultModel: 'missing' }), /MODEL_PROVIDER_INCOMPATIBLE/)
  const { stdout } = await launch(provider)
  assert.deepEqual(JSON.parse(stdout), {
    args: ['--extension', extension, '--provider', 'linksense-team', '--model', 'chosen'],
    id: 'linksense-team', api: 'openai-responses', tokenApplied: true, inherited: [],
  })
})
