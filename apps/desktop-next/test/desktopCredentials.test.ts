import assert from 'node:assert/strict'
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { DesktopHandoff } from '../src/main/desktop-handoff.ts'
import { HandoffAuthorizationStore } from '../src/main/handoff-authorization-store.ts'
import { linkSenseAccountScope } from '../src/main/linksense-auth.ts'
import { LinkSenseSessionStore } from '../src/main/linksense-session-store.ts'
import {
  applyModelProviderInput, discoverModelProviderModels, loadModelProviderSettings, modelProvidersPath,
  resolveModelProviderForGateway, saveModelProviderSettings, summarizeModelProviders,
} from '../src/main/model-providers.ts'

const session = {
  version: 1 as const,
  origin: 'https://desktop.example.test',
  instanceId: 'a'.repeat(64),
  displayName: 'Example',
  loginPath: '/desktop/authorize',
  minimumDesktopVersion: '0.1.0',
  refreshToken: 'r'.repeat(43),
}

const account = {
  signedIn: true,
  origin: session.origin,
  bootstrap: null,
  user: { id: 'owner', name: 'Owner', email: 'owner@example.test', role: 'user' as const },
  instance: { id: session.instanceId, displayName: session.displayName, minimumDesktopVersion: session.minimumDesktopVersion },
}
const scope = linkSenseAccountScope(account)!
const provider = {
  id: 'example',
  name: 'Example Provider',
  baseUrl: 'https://provider.example.test/v1',
  apiKey: 'synthetic-provider-key',
  defaultModel: 'example/chat',
  models: [{ id: 'example/chat', name: 'Example model' }],
}

async function profile(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'linksense-credentials-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

async function previousLogin(dataDir: string) {
  const directory = join(dataDir, 'linksense')
  const key = randomBytes(32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from('linksense-desktop-session-v1'))
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(session), 'utf8'), cipher.final()])
  const envelope = JSON.stringify({
    version: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  })
  await mkdir(directory, { mode: 0o700 })
  await writeFile(join(directory, 'session.key'), key, { mode: 0o600 })
  await writeFile(join(directory, 'session.json'), envelope, { mode: 0o600 })
  return { key, envelope }
}

test('provider keys survive reload using private app storage and leave the existing login intact', async t => {
  const dataDir = await profile(t)
  const { key, envelope } = await previousLogin(dataDir)
  const input = { activeId: provider.id, providers: [provider] }
  await saveModelProviderSettings(dataDir, input)
  const raw = await readFile(modelProvidersPath(dataDir), 'utf8')
  await saveModelProviderSettings(dataDir, input)
  const next = await readFile(modelProvidersPath(dataDir), 'utf8')
  assert.notEqual(raw, next, 'a fresh nonce is required for each save')
  assert.ok(!next.includes(provider.apiKey))
  assert.equal((await resolveModelProviderForGateway(dataDir, provider.id))?.apiKey, provider.apiKey)
  assert.deepEqual(await new LinkSenseSessionStore(dataDir).load(), session)
  assert.deepEqual(await readFile(join(dataDir, 'linksense', 'session.key')), key)
  assert.equal(await readFile(join(dataDir, 'linksense', 'session.json'), 'utf8'), envelope)
  if (process.platform !== 'win32') {
    assert.equal((await stat(modelProvidersPath(dataDir))).mode & 0o777, 0o600)
  }
})

test('simultaneous first-time credential saves use one complete installation key', async t => {
  const dataDir = await profile(t)
  const providers = Array.from({ length: 12 }, (_, i) => ({
    ...provider, id: 'example-' + i, apiKey: provider.apiKey + '-' + i,
  }))
  const grant = { device: null, proof: randomBytes(32).toString('hex'), tasks: {}, deleted: [] }
  await Promise.all([
    new LinkSenseSessionStore(dataDir).save(session),
    new HandoffAuthorizationStore(dataDir).save(scope, grant),
    saveModelProviderSettings(dataDir, { activeId: providers[0].id, providers }),
  ])
  assert.deepEqual(await new LinkSenseSessionStore(dataDir).load(), session)
  assert.deepEqual(await new HandoffAuthorizationStore(dataDir).load(scope), grant)
  const keys = await Promise.all(providers.map(provider => discoverModelProviderModels(dataDir, {
    baseUrl: provider.baseUrl, providerId: provider.id,
  }, async (_url, init) => {
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + provider.apiKey)
    return Response.json({ data: [{ id: provider.defaultModel }] })
  })))
  assert.equal(keys.length, providers.length)
})

test('legacy OS-encrypted provider keys require re-entry without losing model settings or making requests', async t => {
  const dataDir = await profile(t)
  const legacy = { ...provider, apiKey: undefined, encryptedApiKey: Buffer.from('v10fixture').toString('base64') }
  const file = modelProvidersPath(dataDir)
  await writeFile(file, JSON.stringify({ activeId: provider.id, followServerModel: false, providers: [legacy] }))
  const before = loadModelProviderSettings(dataDir)
  const summary = summarizeModelProviders(before)
  assert.equal(summary.providers[0]?.apiKeyNeedsReentry, true)
  assert.deepEqual(summary.providers[0]?.models, provider.models)
  assert.equal('encryptedApiKey' in summary.providers[0], false)
  await assert.rejects(resolveModelProviderForGateway(dataDir, provider.id), { message: 'MODEL_PROVIDER_KEY_UNAVAILABLE' })
  let requested = false
  await assert.rejects(discoverModelProviderModels(dataDir, { baseUrl: provider.baseUrl, providerId: provider.id }, async () => {
    requested = true
    return Response.json({ data: [{ id: 'unexpected' }] })
  }), { message: 'MODEL_PROVIDER_KEY_UNAVAILABLE' })
  assert.equal(requested, false)

  const renamed = applyModelProviderInput(before, { ...summary, providers: [{ ...summary.providers[0], name: 'Renamed' }] })
  await saveModelProviderSettings(dataDir, renamed)
  const kept = loadModelProviderSettings(dataDir)
  assert.equal(kept.providers[0]?.encryptedApiKey, legacy.encryptedApiKey)
  const repaired = applyModelProviderInput(kept, { ...summary, providers: [provider] })
  await saveModelProviderSettings(dataDir, repaired)
  assert.equal((await resolveModelProviderForGateway(dataDir, provider.id))?.apiKey, provider.apiKey)
  assert.notEqual(summarizeModelProviders(loadModelProviderSettings(dataDir)).providers[0]?.apiKeyNeedsReentry, true)
})

test('a legacy handoff grant stays untouched until explicit device reauthorization', async t => {
  const dataDir = await profile(t)
  const directory = join(dataDir, 'desktop-handoff')
  const device = { id: randomUUID(), name: 'Example' }
  const legacyPath = join(directory, createHash('sha256').update(scope).digest('hex'))
  const legacyCiphertext = Buffer.from('v10fixture')
  await mkdir(directory)
  await writeFile(legacyPath, legacyCiphertext)
  const store = new HandoffAuthorizationStore(dataDir)
  assert.equal(await store.load(scope), 'reauthorize')
  const requests: string[] = []
  const handoff = new DesktopHandoff({
    store, getCore: () => null, onAccepted() {}, waitingForApproval: () => false, onState() {},
    auth: {
      status: () => account,
      authorizedRequest: async (_path, options) => {
        requests.push(options?.method ?? '')
        return Response.json({ data: device })
      },
    },
  })
  await handoff.setAccount(scope)
  assert.deepEqual(requests, [])
  assert.equal(handoff.state().reauthorizationRequired, true)
  assert.deepEqual(await readFile(legacyPath), legacyCiphertext)
  assert.equal((await handoff.setEnabled(true, device.name)).enabled, true)
  assert.deepEqual(requests, ['POST'])
  assert.notEqual(handoff.state().reauthorizationRequired, true)
  assert.equal(handoff.state().deviceName, device.name)
  const saved = await new HandoffAuthorizationStore(dataDir).load(scope)
  assert.ok(saved && saved !== 'reauthorize')
  assert.deepEqual(saved.device, device)
  const localPath = legacyPath + '.json'
  assert.ok(!(await readFile(localPath, 'utf8')).includes(saved.proof))
  const otherScope = scope + 'other'
  const otherPath = join(directory, createHash('sha256').update(otherScope).digest('hex') + '.json')
  await copyFile(localPath, otherPath)
  await assert.rejects(store.load(otherScope), { message: 'HANDOFF_STORAGE_UNAVAILABLE' })
  await writeFile(localPath, '{}')
  await assert.rejects(store.load(scope), { message: 'HANDOFF_STORAGE_UNAVAILABLE' })
})
