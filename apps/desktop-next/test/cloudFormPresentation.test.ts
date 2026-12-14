import assert from 'node:assert/strict'
import test from 'node:test'
import i18next from 'i18next'
import { enUS } from '../src/renderer/src/i18n/en-US.ts'
import { buildFormContent, validateValue } from '../src/renderer/src/cloudFormPresentation.ts'

const english = i18next.createInstance()
await english.init({ resources: { en: { translation: enUS } }, lng: 'en' })

test('structured input explains rejected formats and clears errors after correction', () => {
  for (const [format, invalid, valid] of [
    ['email', 'bad-email', 'user@example.org'],
    ['uri', 'example.org', 'https://example.org'],
    ['date', '2026-02-29', '2028-02-29'],
    ['date-time', '2026-01-01', '2026-01-01T13:04:00Z'],
  ] as const) {
    const field = { type: 'string', format } as const
    assert.ok(validateValue(field, invalid, false, english.t))
    assert.equal(validateValue(field, valid, false, english.t), null)
    assert.equal(validateValue(field, '', false, english.t), null)
    assert.ok(validateValue(field, '', true, english.t))
  }
})

test('structured input validates the same number and option constraints as submission', () => {
  assert.ok(validateValue({ type: 'integer' }, '1.2', true, english.t))
  assert.ok(validateValue({ type: 'string', enum: ['a'] }, 'b', true, english.t))
  assert.ok(validateValue({ type: 'array', items: { type: 'string', enum: ['a'] } }, ['b'], true, english.t))
  assert.ok(validateValue({ type: 'string' }, 'a'.repeat(4001), false, english.t))
  assert.equal(validateValue({ type: 'integer' }, '0', true, english.t), null)
  assert.equal(validateValue({ type: 'boolean' }, false, true, english.t), null)
})

test('a negative decision, zero, and false are preserved while empty optional answers are omitted', () => {
  assert.deepEqual(buildFormContent([
    ['vote', { type: 'string', enum: ['accept', 'reject'] }],
    ['amount', { type: 'integer' }],
    ['followUp', { type: 'boolean' }],
    ['note', { type: 'string' }],
  ], { vote: 'reject', amount: '0', followUp: false, note: '' }), {
    vote: 'reject', amount: 0, followUp: false,
  })
})
