import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createPromptTemplate,
  insertPromptTemplate,
  promptLibraryStorageKey,
  readPromptLibrary,
  removePromptTemplate,
  savePromptTemplate,
  writePromptLibrary,
  type PromptTemplate,
} from '../src/renderer/src/promptLibrary.ts'

function memoryStorage(initial?: string) {
  const values = new Map<string, string>()
  if (initial !== undefined) values.set(promptLibraryStorageKey, initial)
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
  }
}

test('prompt library round-trips templates through storage per key', () => {
  const storage = memoryStorage()
  const templates: PromptTemplate[] = [{ id: 'a', title: 'Review', content: 'Review this diff.' }]
  writePromptLibrary(storage, templates)
  assert.deepEqual(readPromptLibrary(storage), templates)
})

test('prompt library ignores corrupt or invalid stored entries', () => {
  assert.deepEqual(readPromptLibrary(memoryStorage('not json')), [])
  assert.deepEqual(readPromptLibrary(memoryStorage(JSON.stringify([{ id: 'a', title: '', content: 'x' }]))), [])
  assert.deepEqual(readPromptLibrary(memoryStorage(JSON.stringify([{ id: 'a', title: 'ok', content: '  ' }]))), [])
  assert.deepEqual(readPromptLibrary({
    getItem: () => { throw new Error('storage disabled') },
    setItem: () => undefined,
  }), [])
})

test('createPromptTemplate trims input and rejects empty fields', () => {
  assert.deepEqual(createPromptTemplate({ title: '  Review  ', content: '  Check edge cases.  ' }, 'id-1'), {
    id: 'id-1', title: 'Review', content: 'Check edge cases.',
  })
  assert.equal(createPromptTemplate({ title: '  ', content: 'x' }, 'id-1'), null)
  assert.equal(createPromptTemplate({ title: 'x', content: '\n' }, 'id-1'), null)
  assert.equal(createPromptTemplate({ title: 'x'.repeat(200), content: 'y' }, 'id-1')?.title.length, 120)
})

test('savePromptTemplate adds new prompts first and updates existing ones in place', () => {
  const first: PromptTemplate = { id: 'a', title: 'A', content: 'first' }
  const second: PromptTemplate = { id: 'b', title: 'B', content: 'second' }
  let templates = savePromptTemplate([], first)
  templates = savePromptTemplate(templates, second)
  assert.deepEqual(templates.map(item => item.id), ['b', 'a'])
  templates = savePromptTemplate(templates, { id: 'a', title: 'A2', content: 'updated' })
  assert.deepEqual(templates.map(item => item.id), ['b', 'a'])
  assert.equal(templates.find(item => item.id === 'a')?.content, 'updated')
})

test('removePromptTemplate removes only the matching prompt', () => {
  const templates: PromptTemplate[] = [
    { id: 'a', title: 'A', content: 'first' },
    { id: 'b', title: 'B', content: 'second' },
  ]
  assert.deepEqual(removePromptTemplate(templates, 'a').map(item => item.id), ['b'])
  assert.deepEqual(removePromptTemplate(templates, 'missing').map(item => item.id), ['a', 'b'])
})

test('insertPromptTemplate replaces an empty draft and appends after existing text', () => {
  assert.equal(insertPromptTemplate('', '  Review this.  '), 'Review this.')
  assert.equal(insertPromptTemplate('   ', 'Review this.'), 'Review this.')
  assert.equal(insertPromptTemplate('Existing text', 'Review this.'), 'Existing text\n\nReview this.')
  assert.equal(insertPromptTemplate('Existing text\n\n', 'Review this.'), 'Existing text\n\nReview this.')
  assert.equal(insertPromptTemplate('Existing text', '   '), 'Existing text')
})
