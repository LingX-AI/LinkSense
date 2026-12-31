import assert from 'node:assert/strict'
import test from 'node:test'

import {
  inspectLinkSenseInstance,
  normalizeLinkSenseOrigin,
} from '../src/main/linksense-instance.ts'
import { instanceFailure } from '../src/renderer/src/providerForm.ts'

test('distinguishes a missing desktop endpoint from an offline or failing server', async () => {
  for (const status of [404, 405, 501, 500, 403]) {
    await assert.rejects(inspectLinkSenseInstance('https://linksense.example.com',
      async () => new Response(null, { status })), error => {
      assert.equal(instanceFailure(error).key,
        [404, 405, 501].includes(status) ? 'providerForm.desktopUnavailable' : 'providerForm.checkFailed')
      return true
    })
  }
})

const descriptor = {
  instance_id: 'a'.repeat(64),
  display_name: 'Example LinkSense',
  desktop_login_path: '/desktop/authorize',
  minimum_desktop_version: '0.1.0',
}

test('normalizeLinkSenseOrigin normalizes friendly HTTP(S) server addresses', () => {
  assert.equal(normalizeLinkSenseOrigin('https://linksense.example.com/').origin, 'https://linksense.example.com')
  assert.equal(normalizeLinkSenseOrigin('linksense.example.com/app/settings').origin, 'https://linksense.example.com')
  assert.equal(normalizeLinkSenseOrigin('https://linksense.example.com/app?x=1#top').origin, 'https://linksense.example.com')
  assert.equal(normalizeLinkSenseOrigin('10.0.0.5:3100/app/settings').origin, 'http://10.0.0.5:3100')
  assert.throws(() => normalizeLinkSenseOrigin('ftp://linksense.example.com'))
  assert.throws(() => normalizeLinkSenseOrigin('https://user:pass@linksense.example.com'))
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
