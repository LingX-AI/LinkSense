import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { gzipSync } from 'node:zlib'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js/lib/zip-core-native.js'
import { Header } from 'tar'
import { AI_HARNESS_VERSIONS } from '@linksense/ai-adapter/versions'
import { localRuntimeVersions } from '../src/shared/local-agents.ts'
import { runtimeAsset, type RuntimeAsset } from '../src/main/runtime-catalog.ts'
import { installRuntime, installRuntimeAsset, managedRuntimePaths, runtimeDownloadSize } from '../src/main/runtime-download.ts'

const signal = new AbortController().signal
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const github = 'https://github.com/example/releases/download/v1/fixture'
const registry = 'https://registry.npmjs.org/fixture'
const bytes = Buffer.from('fixture')
const asset: RuntimeAsset = {
  directory: 'agent-v1', executable: 'tool', format: 'binary',
  urls: [github], bytes: bytes.length, sha256: digest(bytes),
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'linksense-runtime-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cache = join(root, 'agent-runtimes')
  const install = (item = asset, payload: Uint8Array = bytes) =>
    installRuntimeAsset(root, item, signal, () => {}, async () => new Response(Uint8Array.from(payload)))
  return { root, cache, install }
}

function tarFile(path: string, symlink = false): Buffer {
  const buffer = Buffer.alloc(2048)
  new Header({
    type: symlink ? 'SymbolicLink' : 'File', path, size: symlink ? 0 : bytes.length,
    mode: 0o755, linkpath: symlink ? '../../outside' : '',
  }).encode(buffer)
  if (!symlink) bytes.copy(buffer, 512)
  return gzipSync(buffer)
}

async function zipFile(path: string): Promise<Buffer> {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  await writer.add(path, new Uint8ArrayReader(bytes), { level: 0 })
  return Buffer.from(await writer.close())
}

function archive(format: 'tar' | 'zip', payload: Buffer): RuntimeAsset {
  return {
    ...asset, format, bytes: payload.length, sha256: digest(payload),
    tree: digest(Buffer.concat([Buffer.from('tool\0' + bytes.length + '\0'), bytes])),
  }
}

test('desktop target versions follow the Agent Adapter runtime versions', () => {
  assert.deepEqual(localRuntimeVersions, AI_HARNESS_VERSIONS.runtimes)
})

test('catalog pins native packages by OS and architecture without a cross-platform fallback', async () => {
  for (const agent of ['codex', 'claude'] as const) {
    for (const [platform, arch] of [['darwin', 'arm64'], ['win32', 'x64']] as const) {
      const item = runtimeAsset(agent, platform, arch)
      assert.ok(item)
      assert.match(item.sha256, /^[a-f0-9]{64}$/u)
      assert.equal(item.executable.endsWith('.exe'), platform === 'win32')
      assert.ok(item.urls.every(url => url.includes(localRuntimeVersions[agent])))
      assert.equal(item.directory, [agent, localRuntimeVersions[agent], platform, arch].join('-'))
      assert.ok(item.bytes > 0)
      if (item.format !== 'binary') assert.ok(item.tree?.match(/^[a-f0-9]{64}$/u))
    }
    assert.equal(runtimeAsset(agent, 'darwin', 'x64'), null)
    assert.equal(runtimeAsset(agent, 'linux', 'arm64'), null)
  }
  assert.deepEqual(managedRuntimePaths('.', 'dsh'), [])
  assert.equal(runtimeDownloadSize('dsh'), null)
  await assert.rejects(installRuntime('.', 'dsh', signal, () => {}), /RUNTIME_UNSUPPORTED/)
})

for (const [agent, previous] of [['codex', '0.177.4'], ['claude', '2.1.352']] as const) {
  test(`${agent} prefers the current runtime and keeps the previous release discoverable`, () => {
    const asset = runtimeAsset(agent)
    const paths = managedRuntimePaths('.', agent)
    if (asset) {
      assert.equal(paths[0], join(process.cwd(), 'agent-runtimes', asset.directory, asset.executable))
      assert.ok(paths.includes(join(process.cwd(), 'agent-runtimes',
        `${agent}-${previous}-${process.platform}-${process.arch}`, asset.executable)))
      assert.equal(new Set(paths).size, paths.length)
    } else assert.deepEqual(paths, [])
  })
}

test('only follows GitHub release redirects, reports progress and validates the cache before reuse', async t => {
  const { root, cache } = await fixture(t)
  const updates: number[] = []
  const target = 'https://release-assets.githubusercontent.com/asset'
  const path = await installRuntimeAsset(root, asset, signal, n => updates.push(n), async (url, options) => {
    if (url.href === github) {
      assert.equal(options.redirect, 'manual')
      return Response.redirect(target, 302)
    }
    assert.equal(url.href, target)
    assert.equal(options.redirect, 'error')
    return new Response(bytes)
  })
  assert.equal(updates[0], 0)
  assert.equal(updates.at(-1), bytes.length)
  assert.equal(path, join(cache, asset.directory, 'tool'))
  assert.deepEqual(await readdir(cache), [asset.directory])
  const cached = () => installRuntimeAsset(root, asset, signal, () => {}, async () => assert.fail('network on cache hit'))
  assert.equal(await cached(), path)
  await writeFile(path, 'changed')
  await assert.rejects(cached(), /RUNTIME_INTEGRITY/)
  assert.equal(await readFile(path, 'utf8'), 'changed')
})

test('desktop mirrors separate platforms and versions and fall back to the same pinned official bytes', async t => {
  const domain = 'assets.example.org'
  const mac = runtimeAsset('claude', 'darwin', 'arm64', domain)
  const win = runtimeAsset('claude', 'win32', 'x64', domain)
  const cdn = 'https://' + domain + '/linksense/agent-packages/desktop/'
  assert.equal(mac?.mirror, cdn + 'darwin-arm64/claude/v' + localRuntimeVersions.claude + '/claude')
  assert.equal(win?.mirror, cdn + 'win32-x64/claude/v' + localRuntimeVersions.claude + '/claude.exe')
  assert.equal(runtimeAsset('claude', 'win32', 'x64', '')?.mirror, undefined)
  for (const bad of ['https://assets.example.org', 'localhost', '127.0.0.1', 'user@assets.example.org', 'assets.example.org/go']) {
    assert.throws(() => runtimeAsset('claude', 'darwin', 'arm64', bad))
  }
  const { root } = await fixture(t)
  const seen: string[] = []
  await installRuntimeAsset(root, { ...asset, mirror: mac?.mirror }, signal, () => {}, async (url, init) => {
    seen.push(url.href)
    if (url.href === mac?.mirror) {
      assert.equal(init.redirect, 'error')
      return new Response(null, { status: 404 })
    }
    return new Response(bytes)
  })
  assert.deepEqual(seen, [mac?.mirror, github])
})

test('a populated desktop mirror needs no GitHub request and never weakens the digest check', async t => {
  const { root } = await fixture(t)
  const selected = { ...asset, mirror: runtimeAsset('claude', 'darwin', 'arm64', 'assets.example.org')?.mirror }
  const load = (data: Buffer) => installRuntimeAsset(root, selected, signal, () => {}, async url => {
    assert.equal(url.href, selected.mirror)
    return new Response(Uint8Array.from(data))
  })
  await assert.rejects(load(Buffer.alloc(bytes.length)), /RUNTIME_INTEGRITY/)
  assert.deepEqual(await readFile(await load(bytes)), bytes)
})

test('allows only network failures to fall back to the byte-identical Codex registry artifact', async t => {
  const { root } = await fixture(t)
  const visited: string[] = []
  await installRuntimeAsset(root, { ...asset, urls: [github, registry] }, signal, () => {}, async url => {
    visited.push(url.href)
    return url.href === github ? new Response(null, { status: 503 }) : new Response(bytes)
  })
  assert.deepEqual(visited, [github, registry])
})

function interrupted(prefix = bytes.subarray(0, 3), abort?: AbortController) {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(prefix) },
    pull(controller) {
      abort?.abort()
      controller.error(new TypeError('net::ERR_CONNECTION_CLOSED'))
    },
  }, { highWaterMark: 0 }), { headers: { 'accept-ranges': 'bytes' } })
}

const rangeHeaders = { 'content-range': 'bytes 3-6/7', 'content-length': '4' }

test('resumes a broken transfer once from the last byte written under the same deadline and digest', async t => {
  const { root } = await fixture(t)
  const updates: number[] = []
  const ranges: (string | null)[] = []
  const deadlines = new Set<AbortSignal | null | undefined>()
  const path = await installRuntimeAsset(root, asset, signal, n => updates.push(n), async (_, init) => {
    deadlines.add(init.signal)
    ranges.push(new Headers(init.headers).get('range'))
    return ranges.length === 1 ? interrupted() : new Response(bytes.subarray(3), { status: 206, headers: rangeHeaders })
  })
  assert.deepEqual(ranges, [null, 'bytes=3-'])
  assert.equal(deadlines.size, 1)
  assert.equal(updates.lastIndexOf(0), 0)
  assert.equal(updates.at(-1), bytes.length)
  assert.deepEqual(await readFile(path), bytes)
})

test('rejects ignored or malformed ranges, corrupt suffixes and repeated interruptions without publishing', async t => {
  const { root, cache } = await fixture(t)
  const suffix = bytes.subarray(3)
  for (const [response, error] of [
    [new Response(bytes), /RUNTIME_NETWORK/],
    [new Response(suffix, { status: 206, headers: { 'content-range': 'bytes 3-6/7' } }), /RUNTIME_INTEGRITY/],
    [new Response(suffix, { status: 206, headers: { ...rangeHeaders, 'content-length': '7' } }), /RUNTIME_INTEGRITY/],
    [new Response(suffix, { status: 206, headers: { ...rangeHeaders, 'content-range': 'bytes 2-5/7' } }), /RUNTIME_INTEGRITY/],
    [new Response(Buffer.alloc(4), { status: 206, headers: rangeHeaders }), /RUNTIME_INTEGRITY/],
    [new Response(interrupted().body, { status: 206, headers: rangeHeaders }), /RUNTIME_NETWORK/],
  ] as const) {
    let calls = 0
    await assert.rejects(installRuntimeAsset(root, asset, signal, () => {}, async () =>
      ++calls === 1 ? interrupted() : response), error)
    assert.equal(calls, 2)
    assert.deepEqual(await readdir(cache), [])
  }
})

test('does not reconnect after cancellation or without a partial prefix', async t => {
  const { root, cache } = await fixture(t)
  for (const prefix of [Buffer.alloc(0), bytes, bytes.subarray(0, 3)]) {
    const controller = new AbortController()
    const cancel = prefix.length === 3
    let calls = 0
    await assert.rejects(installRuntimeAsset(root, asset, controller.signal, () => {}, async () => {
      calls++
      return interrupted(prefix, cancel ? controller : undefined)
    }), cancel ? { name: 'AbortError' } : /RUNTIME_NETWORK/)
    assert.equal(calls, 1)
    assert.deepEqual(await readdir(cache), [])
  }
})

test('rejects unsafe redirects, lengths and digests without attempting a mirror or publishing data', async t => {
  const { root, cache } = await fixture(t)
  for (const response of [
    Response.redirect('https://invalid.example/payload', 302),
    Response.redirect('http://release-assets.githubusercontent.com/payload', 302),
    new Response(bytes, { headers: { 'content-length': '99' } }),
    new Response(bytes.subarray(1)),
    new Response(Buffer.alloc(bytes.length + 1)),
    new Response(Buffer.alloc(bytes.length)),
  ]) {
    await assert.rejects(installRuntimeAsset(root, { ...asset, urls: [github, registry] }, signal, () => {}, async url => {
      assert.equal(url.href, github)
      return response
    }), /RUNTIME_INTEGRITY/)
  }
  assert.deepEqual(await readdir(cache), [])
})

test('rejects archive traversal, symlinks and Windows aliases even after matching the package digest', async t => {
  const { install, cache } = await fixture(t)
  for (const payload of [tarFile('../tool'), tarFile('tool', true), tarFile('/tool'), tarFile('CON')]) {
    await assert.rejects(install(archive('tar', payload), payload), /RUNTIME_INTEGRITY/)
  }
  for (const payload of [await zipFile('../tool'), await zipFile('c:/tool')]) {
    await assert.rejects(install(archive('zip', payload), payload), /RUNTIME_INTEGRITY/)
  }
  assert.deepEqual(await readdir(cache), [])
})

for (const format of ['tar', 'zip'] as const) {
  test('concurrent ' + format + ' publications converge on one complete directory', async t => {
    const { cache, install } = await fixture(t)
    const payload = format === 'tar' ? tarFile('tool') : await zipFile('tool')
    const item = archive(format, payload)
    const [a, b] = await Promise.all([install(item, payload), install(item, payload)])
    assert.equal(a, b)
    assert.deepEqual(await readFile(a), bytes)
    assert.deepEqual(await readdir(cache), [asset.directory])
    await writeFile(join(cache, asset.directory, 'helper'), 'unexpected')
    await assert.rejects(install(item, payload), /RUNTIME_INTEGRITY/)
  })
}

test('cancellation after progress discards the private staging directory', async t => {
  const { root, cache } = await fixture(t)
  const controller = new AbortController()
  await assert.rejects(installRuntimeAsset(root, asset, controller.signal, count => {
    if (count) controller.abort()
  }, async () => new Response(bytes)), { name: 'AbortError' })
  assert.deepEqual(await readdir(cache), [])
})

test('rejects a linked runtime cache and leaves the target untouched', async t => {
  const { root, cache, install } = await fixture(t)
  const target = join(root, 'another')
  await mkdir(target)
  await symlink(target, cache, 'junction')
  await assert.rejects(install(), /RUNTIME_INTEGRITY/)
  assert.deepEqual(await readdir(target), [])
})

test('a linked subdirectory inside an installed runtime is never followed during validation', async t => {
  const { root, cache, install } = await fixture(t)
  await install()
  const target = join(root, 'outside')
  await mkdir(target)
  await symlink(target, join(cache, asset.directory, 'nested'), 'junction')
  await assert.rejects(install(), /RUNTIME_INTEGRITY/)
})

test('archive paths and runtime launch paths may never leave their own package', async t => {
  const { root, install } = await fixture(t)
  await assert.rejects(install({ ...asset, executable: '../escaped' }), /RUNTIME_INTEGRITY/)
  await assert.rejects(install({ ...asset, directory: '../escaped' }), /RUNTIME_INTEGRITY/)
  assert.deepEqual(await readdir(root), [])
})
