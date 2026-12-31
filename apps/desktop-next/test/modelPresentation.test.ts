import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentConfigOption } from '../src/shared/protocol.ts'
import {
  blocksImageInput,
  canSelectModelSource,
  displayedCurrentModel,
  filterModels,
  visibleModelChoices,
  selectableEfforts,
  localRuntimeError,
} from '../src/renderer/src/modelPresentation.ts'

type SelectOption = Extract<AgentConfigOption, { type: 'select' }>

test('local runtime failures use translated hints', () => {
  const t = (key: string) => 'translated/' + key
  assert.equal(localRuntimeError('MODEL_PROVIDER_REQUIRED', t), 'translated/models.required')
  assert.equal(localRuntimeError('MODEL_PROVIDER_SELECTION_REQUIRED', t), 'translated/models.selectForHistory')
  assert.equal(localRuntimeError('DSH_UNAVAILABLE', t), 'translated/models.dshFailed')
  assert.equal(localRuntimeError('MAGPIE_UNAVAILABLE', t), 'translated/models.magpieOffline')
  assert.equal(localRuntimeError('MAGPIE_MODEL_MISSING', t), 'translated/models.magpieMissing')
  assert.equal(localRuntimeError('MODEL_PROVIDER_SAVE_FAILED', t), 'translated/providerForm.saveFailed')
  assert.equal(localRuntimeError('CLAUDE_EFFORT_NOT_APPLIED', t), 'translated/chat.model.save')
  assert.equal(localRuntimeError('CONTEXT_COMPACTION_UNAVAILABLE', t), 'translated/contextUsage.updateFailed')
  assert.equal(localRuntimeError('An unrelated error', t), 'An unrelated error')
  assert.equal(localRuntimeError('MODEL_PROVIDER_RATE_LIMITED\nThe daily balance is empty', t), 'The daily balance is empty')
  assert.equal(localRuntimeError('HARNESS_TURN_FAILED: Missing permission', t), 'Missing permission')
})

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

test('an explicit provider model named default is never replaced by a matching description', () => {
  const [fallback, opus, sonnet] = claudeModels.options
  assert.equal(displayedCurrentModel(claudeModels), fallback)
  assert.equal(displayedCurrentModel({ ...claudeModels, options: [fallback, sonnet, opus] }), fallback)
  assert.equal(displayedCurrentModel({ ...claudeModels, options: [sonnet, opus] }), undefined)
})

test('a missing model source can be replaced on an existing idle chat', () => {
  assert.equal(canSelectModelSource(true, undefined), true)
  for (const detail of [
    'MODEL_PROVIDER_SELECTION_REQUIRED',
    'MODEL_PROVIDER_MODEL_MISSING',
    'MODEL_PROVIDER_INCOMPATIBLE',
    'MODEL_PROVIDER_REQUIRED',
    'MODEL_PROVIDER_KEY_UNAVAILABLE',
    'MAGPIE_MODEL_MISSING',
  ]) {
    assert.equal(canSelectModelSource(false, detail), true, detail)
  }
  assert.equal(canSelectModelSource(false, 'MODEL_PROVIDER_MODEL_MISSING: old model removed'), true)
  assert.equal(canSelectModelSource(false, undefined), false)
  assert.equal(canSelectModelSource(false, 'HARNESS_TURN_FAILED'), false)
})

test('model search matches vendor identifiers and labels without reordering choices', () => {
  const models = claudeModels.options.slice(1)
  assert.deepEqual(filterModels(models, ' OPUS[1M] '), [models[0]])
  assert.deepEqual(filterModels(models, 'context'), [models[0]])
  assert.deepEqual(filterModels(models, '   '), models)
  assert.deepEqual(filterModels(models, 'other'), [])
})

test('a model without reasoning options never gets an invented effort or slider stop', () => {
  assert.deepEqual(selectableEfforts(undefined), [])
  assert.deepEqual(selectableEfforts({ ...claudeModels, current_value: '', options: [] }), [])
  const enabled = { value: 'light', name: 'Light' }
  const disabled = { value: 'max', name: 'Max', disabled: true }
  const options = [enabled, disabled]
  assert.deepEqual(selectableEfforts({ ...claudeModels, options, current_value: 'light' }), [enabled])
  assert.deepEqual(selectableEfforts({ ...claudeModels, options: [disabled], current_value: 'max' }), [])
  assert.deepEqual(selectableEfforts({ ...claudeModels, options, current_value: '' }), [enabled],
    'a gateway may advertise levels without declaring a default')
})

test('an unknown or no longer permitted effort keeps the enabled alternatives selectable without picking one', () => {
  const light = { value: 'low', name: 'Light' }
  const high = { value: 'high', name: 'High' }
  const options = [light, { value: 'max', name: 'Max', disabled: true }, high]
  for (const current_value of ['missing', 'max']) {
    const option = { ...claudeModels, options, current_value }
    assert.deepEqual(selectableEfforts(option), [light, high])
    assert.equal(option.current_value, current_value)
  }
  assert.deepEqual(selectableEfforts({ ...claudeModels, options: [light], current_value: 'missing' }), [light])
})

test('only an explicit no-image capability on the selected local model blocks an image draft', () => {
  const selections: SelectOption = {
    ...claudeModels, current_value: 'text',
    options: [
      { value: 'text', name: 'Text', supportsImageInput: false },
      { value: 'image', name: 'Image', supportsImageInput: true },
      { value: 'unknown', name: 'Unknown' },
    ],
  }
  assert.equal(blocksImageInput(selections, [{ type: 'file' }, { type: 'image' }]), true)
  assert.equal(blocksImageInput(selections, [{ type: 'file' }]), false)
  assert.equal(blocksImageInput(undefined, [{ type: 'image' }]), false)
  for (const current_value of ['image', 'unknown', 'missing']) {
    assert.equal(blocksImageInput({ ...selections, current_value }, [{ type: 'image' }]), false)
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
