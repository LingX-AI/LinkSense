import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  readFile,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  copyResponseToFile,
  pruneCloudPreviewCache,
} from '../src/main/cloud-file-transfer.ts'

test('response bodies stream to disk without buffering into a Buffer', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'linksense-file-transfer-'))
  const destination = join(directory, 'preview.txt')
  await copyResponseToFile(new Response('hello'), destination, 5)
  assert.equal(await readFile(destination, 'utf8'), 'hello')
})

test('oversized declared responses fail before creating a file', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'linksense-file-transfer-'))
  const destination = join(directory, 'preview.txt')
  await assert.rejects(
    copyResponseToFile(
      new Response('hello', { headers: { 'content-length': '6' } }),
      destination,
      5,
    ),
    /too large/u,
  )
  await assert.rejects(stat(destination), { code: 'ENOENT' })
})

test('oversized streamed responses remove the partial file', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'linksense-file-transfer-'))
  const destination = join(directory, 'preview.txt')
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('1234'))
      controller.enqueue(new TextEncoder().encode('5678'))
      controller.close()
    },
  })
  await assert.rejects(
    copyResponseToFile(new Response(body), destination, 5),
    /too large/u,
  )
  await assert.rejects(stat(destination), { code: 'ENOENT' })
})

test('preview cleanup keeps the newest entries and ignores unrelated files', async () => {
  const cache = await mkdtemp(join(tmpdir(), 'linksense-preview-cache-'))
  const old = join(cache, 'preview-old')
  const current = join(cache, 'preview-current')
  const unrelated = join(cache, 'keep-me')
  await Promise.all([
    mkdir(old),
    mkdir(current),
    mkdir(unrelated),
  ])
  await Promise.all([
    writeFile(join(old, 'file.txt'), 'old'),
    writeFile(join(current, 'file.txt'), 'current'),
  ])
  await utimes(old, new Date(1_000), new Date(1_000))
  await utimes(current, new Date(2_000), new Date(2_000))

  await pruneCloudPreviewCache(cache, {
    maxEntries: 1,
    maxAgeMs: 10_000,
    now: 3_000,
  })

  await assert.rejects(stat(old), { code: 'ENOENT' })
  assert.equal((await stat(current)).isDirectory(), true)
  assert.equal((await stat(unrelated)).isDirectory(), true)
})
