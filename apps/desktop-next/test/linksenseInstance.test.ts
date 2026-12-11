import assert from 'node:assert/strict'
import test from 'node:test'

import {
  inspectLinkSenseInstance,
  normalizeLinkSenseOrigin,
} from '../src/main/linksense-instance.ts'

const descriptor = {
  instance_id: 'a'.repeat(64),
  display_name: 'Example LinkSense',
  desktop_login_path: '/desktop/authorize',
  minimum_desktop_version: '0.1.0',
}

test('normalizeLinkSenseOrigin accepts only a clean HTTP(S) origin', () => {
  assert.equal(normalizeLinkSenseOrigin('https://linksense.example.com/').origin, 'https://linksense.example.com')
  assert.throws(() => normalizeLinkSenseOrigin('ftp://linksense.example.com'))
  assert.throws(() => normalizeLinkSenseOrigin('https://linksense.example.com/app'))
  assert.throws(() => normalizeLinkSenseOrigin('https://user:pass@linksense.example.com'))
  assert.throws(() => normalizeLinkSenseOrigin('https://linksense.example.com?tenant=1'))
})

test('inspectLinkSenseInstance reads and validates the public descriptor', async () => {
  const result = await inspectLinkSenseInstance('http://127.0.0.1:3100', async () =>
    new Response(JSON.stringify(descriptor), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  )

  assert.equal(result.origin, 'http://127.0.0.1:3100')
  assert.equal(result.insecure, true)
  assert.deepEqual(result.descriptor, descriptor)
})

test('inspectLinkSenseInstance rejects a desktop below the advertised minimum', async () => {
  const fetcher: typeof fetch = async () =>
    new Response(JSON.stringify({ ...descriptor, minimum_desktop_version: '0.2.0' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  await assert.rejects(
    inspectLinkSenseInstance('https://linksense.example.com', fetcher, '0.1.9'),
    /requires desktop 0\.2\.0 or newer/u,
  )
  const accepted = await inspectLinkSenseInstance(
    'https://linksense.example.com',
    fetcher,
    '0.2.0',
  )
  assert.equal(accepted.descriptor.minimum_desktop_version, '0.2.0')
})
