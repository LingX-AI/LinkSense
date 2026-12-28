import assert from 'node:assert/strict'
import test from 'node:test'
import { buildCloudResourceCommands } from '../src/renderer/src/cloudCommands.ts'
import { commandName, filterCommands } from '../src/renderer/src/commandPresentation.ts'
import type { CloudResource } from '../src/renderer/src/cloudResources.ts'

const skill: CloudResource = {
  kind: 'skill', id: 'skill-1', name: 'Report helper', slug: 'report-helper',
  description: 'Build reports',
}
const duplicateSkill: CloudResource = {
  kind: 'skill', id: 'skill-2', name: 'Another report helper', slug: 'report-helper',
}
const knowledge: CloudResource = {
  kind: 'knowledge', id: 'knowledge-1', name: 'Policies',
}

test('builds cloud resource commands with human labels and stable resource lookup', () => {
  const catalog = buildCloudResourceCommands([
    skill, duplicateSkill, knowledge,
    { kind: 'skill', id: 'skill-3', name: 'Missing', unavailable: true },
    { kind: 'knowledge', id: 'knowledge-2', name: 'Loading', checking: true },
  ], { skill: 'Cloud skill', knowledge: 'Cloud knowledge base' })

  assert.deepEqual(catalog.commands.map(command => command.name), [
    '$report-helper', '$report-helper-1', 'knowledge:knowledge-1',
  ])
  assert.equal(catalog.commands[0]?.label, 'Report helper')
  assert.equal(catalog.commands[0]?.description, 'Build reports')
  assert.equal(catalog.commands[2]?.label, 'Policies')
  assert.equal(catalog.commands[2]?.description, 'Cloud knowledge base')
  assert.equal(catalog.commands.every(command => command.action === 'cloud-resource'), true)
  assert.equal(catalog.byName.get(commandName(catalog.commands[0]!))?.id, 'skill-1')
  assert.equal(catalog.byName.get(commandName(catalog.commands[1]!))?.id, 'skill-2')
  assert.equal(catalog.byName.get(commandName(catalog.commands[2]!))?.id, 'knowledge-1')
})

test('cloud resource command labels participate in slash filtering', () => {
  const catalog = buildCloudResourceCommands([skill, knowledge], {
    skill: 'Cloud skill', knowledge: 'Cloud knowledge base',
  })
  assert.equal(filterCommands(catalog.commands, '/', 'report').commands[0]?.label, 'Report helper')
  assert.equal(filterCommands(catalog.commands, '/', 'policies').commands[0]?.name, 'knowledge:knowledge-1')
  assert.equal(filterCommands(catalog.commands, '$', '').commands.length, 1)
})