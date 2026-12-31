import assert from 'node:assert/strict'
import test from 'node:test'
import { expandSkillPrompt } from '../src/main/skill-prompt.ts'
import { modelEfforts } from '../src/main/runtime/harness-driver.ts'

const skills = [
  { name: 'android-cli', content: 'Use the android CLI to run commands.' },
  { name: 'pdf', content: 'Extract PDF text first.' },
]

test('expands slash-invoked skills with trailing arguments and inline $skill references', () => {
  assert.equal(
    expandSkillPrompt('/android-cli list devices', skills),
    '<skill name="android-cli">\nUse the android CLI to run commands.\n</skill>\n\nlist devices',
  )
  assert.equal(
    expandSkillPrompt('/pdf', skills),
    '<skill name="pdf">\nExtract PDF text first.\n</skill>',
  )
  assert.equal(
    expandSkillPrompt('Please use $android-cli on this project', skills),
    'Please use <skill name="android-cli">\nUse the android CLI to run commands.\n</skill> on this project',
  )
  // Unknown skills and native slash commands without a matching skill stay untouched.
  assert.equal(expandSkillPrompt('/compact now', skills), '/compact now')
  assert.equal(expandSkillPrompt('cost is $100', skills), 'cost is $100')
  assert.equal(expandSkillPrompt('price $unknown', skills), 'price $unknown')
  // A native slash command later in text is never treated as a skill invocation.
  assert.equal(expandSkillPrompt('run /pdf please', skills), 'run /pdf please')
})

test('modelEfforts keeps the model\'s real levels including none and filters per harness', () => {
  const deepseek = { id: 'ds', name: 'DS', reasoning: { levels: ['none', 'low', 'high', 'max'], defaultLevel: 'high' } }
  assert.deepEqual(modelEfforts('pi', deepseek), {
    supported_reasoning_efforts: ['none', 'low', 'high', 'max'],
    default_reasoning_effort: 'high',
  })
  assert.deepEqual(modelEfforts('codex', deepseek)?.supported_reasoning_efforts, ['none', 'low', 'high', 'max'])
  assert.deepEqual(modelEfforts('claude', deepseek)?.supported_reasoning_efforts, ['none', 'low', 'high', 'max'])

  const custom = { id: 'c', name: 'C', reasoning: { levels: ['off', 'minimal', 'medium', 'ultra'] } }
  assert.deepEqual(modelEfforts('codex', custom), {
    supported_reasoning_efforts: ['minimal', 'medium'],
    default_reasoning_effort: 'medium',
  })
  assert.deepEqual(modelEfforts('claude', custom), {
    supported_reasoning_efforts: ['medium'],
    default_reasoning_effort: 'medium',
  })

  // A model without reasoning metadata keeps the generic fallback levels and medium default.
  assert.deepEqual(modelEfforts('pi', { id: 'p', name: 'P' }), {
    supported_reasoning_efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    default_reasoning_effort: 'medium',
  })
})
