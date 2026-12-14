import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentConfigOption } from '../src/shared/protocol.ts'
import {
  blocksImageInput,
  displayedCurrentModel,
  displayedModelChoices,
  filterModels,
  visibleModelChoices,
  selectableEfforts,
} from '../src/renderer/src/modelPresentation.ts'

type SelectOption = Extract<AgentConfigOption, { type: 'select' }>

const claudeModels: SelectOption = {
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  current_value: 'default',
  options: [
    { value: 'default', name: 'Default (recommended)', description: 'Opus (1M context)' },
    { value: 'opus[1m]', name: 'Opus (1M context)' },
    { value: 'sonnet', name: 'Sonnet' },
  ],
}

test('Claude model choices omit the redundant provider-default alias', () => {
  assert.deepEqual(
    displayedModelChoices('claude', claudeModels).map((choice) => choice.value),
    ['opus[1m]', 'sonnet'],
  )
  assert.equal(displayedCurrentModel('claude', claudeModels)?.value, 'opus[1m]')
})

test('other providers retain their advertised default choice', () => {
  assert.deepEqual(
    displayedModelChoices('codex', claudeModels).map((choice) => choice.value),
    ['default', 'opus[1m]', 'sonnet'],
  )
  assert.equal(displayedCurrentModel('codex', claudeModels)?.value, 'default')
})

test('model search matches vendor identifiers and labels without reordering choices', () => {
  const models = displayedModelChoices('claude', claudeModels)
  assert.deepEqual(filterModels(models, ' OPUS[1M] '), [models[0]])
  assert.deepEqual(filterModels(models, 'context'), [models[0]])
  assert.deepEqual(filterModels(models, '   '), models)
  assert.deepEqual(filterModels(models, 'other'), [])
})

test('a model without reasoning options never gets an invented effort or slider stop', () => {
  assert.deepEqual(selectableEfforts({ ...claudeModels, current_value: '', options: [] }), [])
  const enabled = { value: 'light', name: 'Light' }
  const disabled = { value: 'max', name: 'Max', disabled: true }
  const options = [enabled, disabled]
  assert.deepEqual(selectableEfforts({ ...claudeModels, options, current_value: 'light' }), [enabled])
  assert.deepEqual(selectableEfforts({ ...claudeModels, options, current_value: 'missing' }), [])
})

test('only an explicit no-image capability on the selected local Codex model blocks an image draft', () => {
  const selections: SelectOption = {
    ...claudeModels, current_value: 'text',
    options: [
      { value: 'text', name: 'Text', supportsImageInput: false },
      { value: 'image', name: 'Image', supportsImageInput: true },
      { value: 'unknown', name: 'Unknown' },
    ],
  }
  assert.equal(blocksImageInput('codex', selections, [{ type: 'file' }, { type: 'image' }]), true)
  assert.equal(blocksImageInput('codex', selections, [{ type: 'file' }]), false)
  assert.equal(blocksImageInput('codex', undefined, [{ type: 'image' }]), false)
  assert.equal(blocksImageInput('claude', selections, [{ type: 'image' }]), false)
  for (const current_value of ['image', 'unknown', 'missing']) {
    assert.equal(blocksImageInput('codex', { ...selections, current_value }, [{ type: 'image' }]), false)
  }
})

test('a large picker keeps the active model reachable and searches outside its first page', () => {
  const models = Array.from({ length: 1000 }, (_, i) => ({ value: String(i), name: 'Model ' + i }))
  assert.equal(visibleModelChoices(models, '2', 40).length, 40)
  assert.equal(visibleModelChoices(models, '950', 40)[0].value, '950')
  const secondPage = visibleModelChoices(models, '950', 80)
  assert.equal(secondPage.filter(model => model.value === '950').length, 1)
  assert.equal(new Set(secondPage.map(model => model.value)).size, 80)
  assert.deepEqual(visibleModelChoices(filterModels(models, 'Model 901'), '950', 40), [models[901]])
})
