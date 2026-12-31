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

test('unreadable library is distinct from an empty one', () => {
  assert.deepEqual(readPromptLibrary(memoryStorage('not json')), null)
  assert.deepEqual(readPromptLibrary(memoryStorage(JSON.stringify([{ id: 'a', title: '', content: 'x' }]))), null)
  assert.deepEqual(readPromptLibrary(memoryStorage(JSON.stringify([{ id: 'a', title: 'ok', content: '  ' }]))), null)
  assert.deepEqual(readPromptLibrary({
    getItem: () => { throw new Error('storage disabled') },
    setItem: () => undefined,
  }), null)
})

test('createPromptTemplate trims input and rejects empty fields', () => {
  assert.deepEqual(createPromptTemplate({ title: '  Review  ', content: '  Check edge cases.  ' }, 'id-1'), {
    id: 'id-1', title: 'Review', content: 'Check edge cases.',
  })
  assert.equal(createPromptTemplate({ title: '  ', content: 'x' }, 'id-1'), null)
  assert.equal(createPromptTemplate({ title: 'x', content: '\n' }, 'id-1'), null)
  assert.equal(createPromptTemplate({ title: 'x'.repeat(121), content: 'y' }, 'id-1'), null)
  assert.equal(createPromptTemplate({ title: 'ok', content: 'x'.repeat(65537) }, 'id-1'), null)
  assert.equal(createPromptTemplate({ title: 'ok', content: 'x'.repeat(65536) }, 'id-1')?.content.length, 65536)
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

test('a full library rejects new prompts without overwriting saved ones, including existing oversize libraries', () => {
  const prompts = Array.from({ length: 201 }, (_, index) => ({ id: String(index), title: 'T', content: 'C' }))
  const storage = memoryStorage()
  assert.equal(writePromptLibrary(storage, prompts.slice(0, 200)), true)
  assert.equal(writePromptLibrary(storage, prompts), false)
  assert.deepEqual(readPromptLibrary(storage), prompts.slice(0, 200))
  const old = memoryStorage(JSON.stringify(prompts))
  assert.deepEqual(readPromptLibrary(old), prompts)
  const updated = savePromptTemplate(prompts, { ...prompts[0], title: 'Updated' })
  assert.equal(writePromptLibrary(old, updated), true)
  assert.equal(writePromptLibrary(old, removePromptTemplate(updated, '1')), true)
  assert.deepEqual(readPromptLibrary(old), updated.filter(t => t.id !== '1'))
})

test('invalid records, unavailable storage and quota failures leave the saved library intact', () => {
  const storage = memoryStorage('invalid')
  assert.equal(writePromptLibrary(storage, []), false)
  assert.equal(storage.getItem(promptLibraryStorageKey), 'invalid')
  assert.equal(writePromptLibrary({ ...memoryStorage(), setItem: () => { throw new Error('quota') } }, []), false)
  assert.equal(writePromptLibrary(memoryStorage(), [{ id: 'a', content: '', title: 'a' }]), false)
})

test('saving an old prompt editor cannot overwrite another window’s changes', () => {
  const current = [{ id: 'a', title: 'Review', content: 'Updated' }]
  const storage = memoryStorage(JSON.stringify(current))
  assert.equal(writePromptLibrary(storage, [], [{ ...current[0], content: 'Older' }]), false)
  assert.deepEqual(readPromptLibrary(storage), current)
})

test('the previous 120-code-point title limit still allows names containing emoji', () => {
  const item = { id: 'legacy', title: '🧪'.repeat(120), content: 'Check' }
  const old = memoryStorage(JSON.stringify([item]))
  assert.deepEqual(readPromptLibrary(old), [item])
  assert.deepEqual(createPromptTemplate(item, item.id), item)
  assert.equal(createPromptTemplate({ ...item, title: item.title + 'a' }, item.id), null)
})
