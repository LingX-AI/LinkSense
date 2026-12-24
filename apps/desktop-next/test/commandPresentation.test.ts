import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildDesktopCommands,
  commandsFromEventData,
  commandInputSegments,
  commandName,
  commandPriority,
  completeCommand,
  filterCommands,
  findSubmittedCommand,
  findCommandTrigger,
  openCommandDraft,
  parseCommandSubmission,
  removeCommand,
} from '../src/renderer/src/commandPresentation.ts'

const commands = [
  { name: 'status', description: 'Show session status' },
  { name: '$documents', description: 'Create and edit Word documents', input: { hint: 'request' } },
]

test('reads ACP available command events without provider assumptions', () => {
  assert.deepEqual(commandsFromEventData({ availableCommands: commands }), commands)
  assert.deepEqual(commandsFromEventData({ availableCommands: [{ name: 1 }] }), [])
  assert.deepEqual(commandsFromEventData({
    availableCommands: [commands[0], { name: '/status', description: 'Second description' }],
  }), [commands[0]])
})

test('keeps Claude aliases and argument hints alongside ACP command input hints', () => {
  assert.deepEqual(commandsFromEventData({ availableCommands: [
    { name: 'docs:format', description: 'Format a document', argumentHint: '<file>', aliases: ['format'] },
    { name: 'status', description: '', argumentHint: '', aliases: [null, ''] },
  ] }), [
    { name: 'docs:format', description: 'Format a document', input: { hint: '<file>' }, aliases: ['format'] },
    { name: 'status', description: '' },
  ])
})

test('ranks exact names and aliases ahead of prefix and description matches', () => {
  const available = [
    { name: 'notes', description: 'Run a review' },
    { name: 'review-draft', description: 'Review drafts' },
    { name: 'docs:format', description: 'Format documents', aliases: ['review'] },
    { name: 'review', description: 'Review now' },
  ]
  const result = filterCommands(available, '/', 'review')
  assert.deepEqual(result.commands.map(command => command.name), ['review', 'docs:format', 'review-draft', 'notes'])
  assert.equal(result.highlightFirst, true)
  assert.equal(filterCommands(available, '/', 'drafts').highlightFirst, false)
  assert.equal(filterCommands(commands, '$', 'doc').commands[0]?.name, '$documents')
  assert.equal(filterCommands(commands, '/', 'doc').commands[0]?.name, '$documents')
  assert.equal(filterCommands(available, '/', 'docsf').commands[0]?.name, 'docs:format')
  assert.equal(filterCommands(
    Array.from({ length: 20 }, (_, i) => ({ name: 'fixture-' + i, description: '' })), '/', '',
  ).commands.length, 20)
})

test('completes the command under the caret and leaves the surrounding draft intact', () => {
  const text = 'Review /sta   in this branch'
  const trigger = findCommandTrigger(text, 10, 10)!
  assert.deepEqual(trigger, { start: 7, end: 11, prefix: '/', query: 'st' })
  assert.deepEqual(completeCommand(text, trigger, commands[0]), {
    text: 'Review /status   in this branch', caret: 15,
  })
  assert.deepEqual(completeCommand('/doc', findCommandTrigger('/doc', 4, 4)!, commands[1]), {
    text: '/documents ', caret: 11,
  })
  assert.deepEqual(completeCommand('$doc', findCommandTrigger('$doc', 4, 4)!, commands[1]), {
    text: '$documents ', caret: 11,
  })
  assert.equal(commandName(commands[0]), '/status')
  assert.equal(findCommandTrigger('https://example.com/status', 26, 26), null)
  assert.equal(findCommandTrigger('/usr/local', 4, 4), null)
  assert.equal(findCommandTrigger('/status', 3, 7), null)
  assert.equal(findCommandTrigger('/status ', 8, 8), null)
  assert.equal(findCommandTrigger('first line\n/文档', 14, 14)?.query, '文档')
})

test('opening commands from the plus menu leaves existing text and positions the caret after slash', () => {
  assert.deepEqual(openCommandDraft('Review this'), { text: '/ Review this', caret: 1 })
  assert.deepEqual(openCommandDraft('/sta Review this'), { text: '/sta Review this', caret: 4 })
  assert.deepEqual(openCommandDraft(''), { text: '/', caret: 1 })
})

test('only exact command tokens receive inline highlighting', () => {
  assert.deepEqual(commandInputSegments('A /status and $documents; /status/path', commands), [
    { text: 'A ', command: false, start: 0 },
    { text: '/status', command: true, start: 2 },
    { text: ' and $documents; /status/path', command: false, start: 9 },
  ])
  assert.deepEqual(commandInputSegments('/documents now', commands), [
    { text: '/documents', command: true, start: 0 },
    { text: ' now', command: false, start: 10 },
  ])
})

test('desktop commands merge native metadata with working client actions', () => {
  const native = [
    { name: 'compact', description: 'Free up context', input: { hint: '<instructions>' }, aliases: ['compress'] },
    { name: 'usage', description: 'Show usage', aliases: ['cost', 'stats'] },
    { name: 'clear', description: 'Start a new session', aliases: ['reset', 'new'] },
    { name: '__remote-workflow', description: 'Server workflow' },
    { name: '$documents', description: 'Create documents' },
  ]
  const context = {
    agent: 'claude' as const,
    hasChat: true,
    draft: false,
    streaming: false,
    hasModel: true,
    hasEffort: true,
    hasPermissions: true,
    hasContext: true,
  }
  const commands = buildDesktopCommands(native, context, key => key)
  assert.equal(commands.some(command => command.name === 'compact'), false)
  assert.equal(commands.find(command => command.name === 'permissions')?.action, 'permissions')
  assert.equal(commands.find(command => command.name === 'config')?.action, 'settings')
  assert.deepEqual(commands.find(command => command.name === 'config')?.aliases, ['settings'])
  assert.equal(commands.find(command => command.name === 'clear')?.action, 'new-chat')
  assert.equal(commands.find(command => command.name === 'usage')?.action, undefined)
  assert.equal(commands.some(command => command.name === '__remote-workflow'), false)
  assert.equal(commands.some(command => command.name === '$documents'), true)
  assert.ok(commandPriority({ name: 'compact', description: '' }) <
    commandPriority({ name: 'usage', description: '' }))
})

test('keeps slash commands and skills with the same bare name separate', () => {
  const commands = buildDesktopCommands([
    { name: '$same', description: 'Skill with this name' },
    { name: '/same', description: 'Command with this name' },
  ], {
    agent: 'codex', hasChat: false, draft: true, streaming: false,
    hasModel: false, hasEffort: false, hasPermissions: false, hasContext: false,
  }, key => key)
  assert.deepEqual(commands.filter(command => command.name.endsWith('same')).map(command => command.name), ['$same', '/same'])
})

test('client commands only advertise actions that can run in the current session', () => {
  const native = [
    { name: 'compact', description: 'Free up context' },
    { name: 'rename', description: 'Rename the conversation' },
    { name: 'clear', description: 'Start a new session' },
  ]
  const base = {
    agent: 'codex' as const,
    hasChat: true,
    draft: false,
    streaming: false,
    hasModel: true,
    hasEffort: true,
    hasPermissions: true,
    hasContext: true,
  }
  for (const agent of ['codex', 'claude', 'pi', 'ai-sdk', 'dsh'] as const)
    assert.equal(buildDesktopCommands(native, { ...base, agent }, key => key)
      .some(command => command.name === 'compact'), false)
  assert.equal(buildDesktopCommands(native, { ...base, draft: true }, key => key)
    .some(command => command.name === 'compact'), false)
  assert.equal(buildDesktopCommands(native, { ...base, streaming: true }, key => key)
    .some(command => command.name === 'compact'), false)
  assert.equal(buildDesktopCommands(native, { ...base, draft: true }, key => key)
    .some(command => command.name === 'rename'), false)
  assert.equal(buildDesktopCommands(native, { ...base, draft: true }, key => key)
    .some(command => command.name === 'clear'), false)
  assert.equal(buildDesktopCommands([], { ...base, agent: 'pi' }, key => key)
    .some(command => command.name === 'compact'), false)
  assert.equal(buildDesktopCommands([{ name: 'context', description: 'Show context' }], { ...base, hasContext: false }, key => key)
    .some(command => command.name === 'context'), false)
})

test('command submission helpers remove the token and resolve aliases', () => {
  assert.deepEqual(removeCommand('/model', {
    start: 0, end: 6, prefix: '/', query: 'model',
  }), { text: '', caret: 0 })
  assert.deepEqual(removeCommand('Review /model now', {
    start: 7, end: 13, prefix: '/', query: 'model',
  }), { text: 'Review now', caret: 7 })
  assert.deepEqual(parseCommandSubmission('  /compact keep decisions'), {
    name: 'compact', argument: 'keep decisions',
  })
  assert.equal(parseCommandSubmission('hello /model'), null)
  assert.equal(parseCommandSubmission('$documents'), null)
  const commands = buildDesktopCommands([], {
    agent: 'claude', hasChat: true, draft: false, streaming: false,
    hasModel: true, hasEffort: true, hasPermissions: true, hasContext: true,
  }, key => key)
  assert.equal(findSubmittedCommand(commands, 'settings')?.name, 'config')
  assert.equal(findSubmittedCommand(commands, 'compact'), undefined)
  assert.equal(findSubmittedCommand(commands, 'documents'), undefined)
})

test('offers /export and /rewind as desktop client commands with aliases and context guards', () => {
  const base = {
    agent: 'ai-sdk' as const,
    hasChat: true,
    draft: false,
    streaming: false,
    hasModel: true,
    hasEffort: true,
    hasPermissions: true,
    hasContext: true,
  }
  const idle = buildDesktopCommands([], base, key => key)
  assert.equal(idle.find(c => c.name === 'export')?.action, 'export')
  assert.equal(idle.find(c => c.name === 'rewind')?.action, 'rewind')
  assert.equal(idle.find(c => c.name === 'fork')?.action, 'fork')
  assert.ok(idle.find(c => c.name === 'rewind')?.aliases?.includes('branch'))
  assert.ok(idle.find(c => c.name === 'export')?.aliases?.includes('export-md'))
  assert.ok(commandPriority({ name: 'export', description: '' }) < commandPriority({ name: 'unknown', description: '' }))

  const streaming = buildDesktopCommands([], { ...base, streaming: true }, key => key)
  assert.equal(streaming.some(c => c.action === 'rewind'), false)
  assert.equal(streaming.some(c => c.action === 'fork'), false)
  assert.equal(streaming.some(c => c.action === 'export'), true)

  const draft = buildDesktopCommands([], { ...base, draft: true, hasChat: false }, key => key)
  assert.equal(draft.some(c => c.action === 'export' || c.action === 'rewind' || c.action === 'fork'), false)
})
