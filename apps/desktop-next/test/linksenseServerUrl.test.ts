import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeLinkSenseServerUrl } from '../src/shared/linksense-server-url.ts'

test('friendly server addresses normalize to a canonical origin', () => {
  const cases = [
    ['linksense.org', 'https://linksense.org'],
    ['linksense.org/docs/getting-started', 'https://linksense.org'],
    ['linksense.org:443/settings', 'https://linksense.org'],
    ['linksense.org:8443/path', 'http://linksense.org:8443'],
    ['10.168.1.172', 'http://10.168.1.172'],
    ['10.168.1.172:3425', 'http://10.168.1.172:3425'],
    ['10.168.1.172:3425/xxx/xxx', 'http://10.168.1.172:3425'],
    ['localhost:3425/foo', 'http://localhost:3425'],
    ['[::1]:3425/foo', 'http://[::1]:3425'],
    ['//linksense.org/path', 'https://linksense.org'],
    ['//10.168.1.172/path', 'http://10.168.1.172'],
    ['https://linksense.org/path?x=1#hash', 'https://linksense.org'],
    ['https://linksense.org:443/path', 'https://linksense.org'],
    ['http://linksense.org:443/path', 'http://linksense.org:443'],
    ['http://127.0.0.1:3100/', 'http://127.0.0.1:3100'],
  ] as const
  for (const [input, expected] of cases) {
    assert.equal(normalizeLinkSenseServerUrl(input), expected, input)
  }
})

test('server parsing rejects unsupported schemes, credentials, and missing hosts', () => {
  for (const input of [
    '', '   ', 'ftp://linksense.org', 'https://user:pass@linksense.org', 'linksense.org@evil.test',
    '//user:pass@linksense.org', 'javascript:alert(1)', '/relative/path', 'http://',
  ]) {
    assert.equal(normalizeLinkSenseServerUrl(input), null, input)
  }
})
