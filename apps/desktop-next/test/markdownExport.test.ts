import assert from 'node:assert/strict'
import test from 'node:test'
import { markdownFileName, saveMarkdownFile } from '../src/main/save-markdown.ts'

test('Markdown export writes the document selected by the native save dialog', async () => {
  const writes: Array<{ path: string; data: string }> = []
  const saved = await saveMarkdownFile(
    '# Chat\n\nHello',
    'sprint-plan.md',
    async (suggestedName) => {
      assert.equal(suggestedName, 'sprint-plan.md')
      return { canceled: false, filePath: '/tmp/sprint-plan.md' }
    },
    async (path, data) => {
      writes.push({ path, data })
    },
  )

  assert.equal(saved, true)
  assert.deepEqual(writes, [{ path: '/tmp/sprint-plan.md', data: '# Chat\n\nHello' }])
})

test('Markdown export does not write when the save dialog is cancelled', async () => {
  let writes = 0
  const saved = await saveMarkdownFile(
    '# Chat',
    'chat.md',
    async () => ({ canceled: true }),
    async () => {
      writes += 1
    },
  )

  assert.equal(saved, false)
  assert.equal(writes, 0)
})

test('Markdown export rejects invalid payloads before opening the save dialog', async () => {
  let dialogs = 0
  const choose = async () => {
    dialogs += 1
    return { canceled: true }
  }
  await assert.rejects(saveMarkdownFile('', 'chat.md', choose, async () => undefined), /Markdown content/)
  await assert.rejects(saveMarkdownFile(42, 'chat.md', choose, async () => undefined), /Markdown content/)
  await assert.rejects(
    saveMarkdownFile('x'.repeat(64 * 1024 * 1024 + 1), 'chat.md', choose, async () => undefined),
    /Markdown content/,
  )
  assert.equal(dialogs, 0)
})

test('Markdown suggested names drop paths and always end in .md', () => {
  assert.equal(markdownFileName('../../etc/passwd'), 'passwd.md')
  assert.equal(markdownFileName('session'), 'session.md')
  assert.equal(markdownFileName('session.MD'), 'session.MD')
  assert.equal(markdownFileName(''), 'chat.md')
  assert.equal(markdownFileName('..'), 'chat.md')
  assert.equal(markdownFileName(null), 'chat.md')
})
