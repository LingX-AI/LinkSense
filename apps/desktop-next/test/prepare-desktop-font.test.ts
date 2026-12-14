import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { prepareDesktopFont } from '../scripts/prepare-desktop-font.mjs'

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'linksense-font-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return { root, target: join(root, 'fonts'), archivePath: join(root, 'font.zip') }
}

test('non-Windows builds skip fonts without fetching, reading an archive or creating output', async t => {
  const { root, target, archivePath } = await fixture(t)
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network request'))
  for (const platform of ['darwin', 'linux']) {
    await prepareDesktopFont({ platform, target, archivePath })
  }
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(await readdir(root), [])
})

test('Windows rejects a corrupt offline archive without falling back to the network or replacing files', async t => {
  const { target, archivePath } = await fixture(t)
  t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network request'))
  await mkdir(target)
  const font = join(target, 'OPPO Sans 4.0.ttf')
  const license = join(target, 'OPPO Sans 4.0 License Notice.txt')
  await writeFile(font, 'old font')
  await writeFile(license, 'old license')
  await writeFile(archivePath, 'not the pinned zip')
  await assert.rejects(prepareDesktopFont({ platform: 'win32', target, archivePath }), /archive checksum mismatch/)
  assert.equal(await readFile(font, 'utf8'), 'old font')
  assert.equal(await readFile(license, 'utf8'), 'old license')
})

test('Windows rejects failed or altered downloads before extracting anything', async t => {
  const { root, target } = await fixture(t)
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('wrong bytes'))
  fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 403 }))
  const prepare = () => prepareDesktopFont({ platform: 'win32', target, archivePath: '' })
  await assert.rejects(prepare(), /HTTP 403/)
  await assert.rejects(prepare(), /archive checksum mismatch/)
  assert.deepEqual(await readdir(root), [])
})
