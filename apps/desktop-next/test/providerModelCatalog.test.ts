import assert from 'node:assert/strict'
import test from 'node:test'

import {
  catalogRows, filterCatalog, manualModels, parseTokenLimit, updateSelection, withMetadata,
} from '../src/renderer/src/providerCatalogSelection.ts'

const alpha = { id: 'a/alpha-2', name: 'Alpha', contextWindow: 128000, supportsImageInput: false }
const beta = { id: 'b/sonnet', name: 'Beta' }
const gamma = { id: 'c/test', name: 'Gamma' }
const local = { id: 'private/model', name: 'Custom' }

test('catalog retains a non-discovered selection and stable provider order through search and toggles', () => {
  const rows = catalogRows([alpha, beta, gamma], [gamma, local])
  assert.deepEqual(rows.map(row => row.model.id), [local.id, alpha.id, beta.id, gamma.id])
  assert.deepEqual(rows.map(row => row.enabled), [true, false, false, true])
  assert.equal(rows[0]?.source, undefined)
  assert.deepEqual(filterCatalog(rows, '  SoNnEt ').map(row => row.model), [beta])
  assert.deepEqual(filterCatalog(rows, 'ALPHA').map(row => row.model), [alpha])
  const all = catalogRows([alpha, beta, gamma], [gamma, local, beta, alpha])
  assert.deepEqual(all.map(row => row.model.id), rows.map(row => row.model.id))
})

test('selecting or clearing filtered rows preserves other selections, metadata and a valid default', () => {
  const original = { ...beta, maxOutputTokens: 34000 }
  const added = updateSelection([local, original], beta.id, [alpha, beta], true)
  assert.deepEqual(added.models, [local, original, alpha])
  assert.equal(added.defaultModel, beta.id)
  const remaining = updateSelection(added.models, beta.id, [alpha, beta], false)
  assert.deepEqual(remaining, { models: [local], defaultModel: local.id })
  assert.deepEqual(updateSelection(remaining.models, local.id, [local], false), { models: [], defaultModel: '' })
  assert.deepEqual(updateSelection([], '', [gamma, alpha], true), { models: [gamma, alpha], defaultModel: gamma.id })
})

test('manual IDs allow mixed separators, preserve known provider data and reject the whole batch on invalid IDs', () => {
  const source = [alpha, beta]
  assert.deepEqual(manualModels('a/alpha-2, ext/v2.5\n Ext，ext/v2.5', source),
    [alpha, { id: 'ext/v2.5', name: 'ext/v2.5' }, { id: 'Ext', name: 'Ext' }])
  assert.equal(manualModels('valid, invalid?', source), null)
  assert.equal(manualModels('x'.repeat(241), source), null)
  assert.deepEqual(manualModels('  ', source), [])
})

test('discovery controls each reported field including explicit false, leaving only missing fields editable', () => {
  const manual = { ...alpha, contextWindow: 1, supportsImageInput: true, maxOutputTokens: 700 }
  const [row] = catalogRows([alpha], [manual])
  assert.deepEqual(row?.model, { ...alpha, maxOutputTokens: 700 })
  assert.deepEqual(withMetadata(row, 'contextWindow', 2), row.model)
  assert.deepEqual(withMetadata(row, 'supportsImageInput', true), row.model)
  assert.deepEqual(withMetadata(row, 'maxOutputTokens', undefined), alpha)
  const [custom] = catalogRows([], [local])
  assert.deepEqual(withMetadata(custom, 'supportsImageInput', false), { ...local, supportsImageInput: false })
  assert.deepEqual(withMetadata(custom, 'supportsImageInput', undefined), local)
})

test('optional token fields distinguish clearing a value from invalid, fractional or unsafe integers', () => {
  assert.equal(parseTokenLimit('  '), undefined)
  assert.equal(parseTokenLimit(' 128000 '), 128000)
  assert.equal(parseTokenLimit(String(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER)
  for (const value of ['0', '-1', '1.2', '1e4', '2,000', '01', '9007199254740992']) {
    assert.equal(parseTokenLimit(value), null)
  }
})

test('searching for an exact ID finds it on the first page even with hundreds of prefix matches', () => {
  const source = Array.from({ length: 400 }, (_, i) => ({ id: 'prefix-' + i, name: 'LLM' }))
  const exact = { id: 'prefix', name: 'LLM' }
  const rows = catalogRows([...source, exact], [])
  assert.equal(filterCatalog(rows, exact.id)[0]?.model.id, exact.id)
  assert.equal(filterCatalog(rows, 'LLM')[0]?.model.id, source[0].id)
  assert.equal(rows[0]?.model.id, source[0].id)
})
