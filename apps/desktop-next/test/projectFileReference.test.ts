import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { markdownUrlTransform } from '../src/renderer/src/markdownUrlTransform.ts'
import {
  inlineFileReference,
  markdownFileReference,
  messageFileMentions,
  rehypeMessageMentions,
} from '../src/renderer/src/fileReferencePresentation.ts'
import {
  inspectProjectFile,
  readFilePreview,
  resolveAttachmentPath,
  resolvePreviewRequest,
  resolveProjectFile,
} from '../src/main/project-file-host.ts'

test('parses Markdown file destinations without hard-coding repository names', () => {
  assert.deepEqual(markdownFileReference('answer.ts:2'), { path: 'answer.ts', line: 2 })
  assert.equal(markdownUrlTransform('answer.ts:2', 'href'), 'answer.ts:2')
  assert.equal(markdownUrlTransform('file:///tmp/report.md', 'href'), 'file:///tmp/report.md')
  assert.equal(markdownUrlTransform('file:///tmp/private.png', 'src'), '')
  assert.equal(markdownUrlTransform('javascript:alert(1)', 'href'), '')
  assert.deepEqual(markdownFileReference('/Users/example/project/app/src/View.tsx:389'), {
    path: '/Users/example/project/app/src/View.tsx',
    line: 389,
  })
  assert.deepEqual(markdownFileReference('src/auth.js:17:4'), {
    path: 'src/auth.js',
    line: 17,
    column: 4,
  })
  assert.deepEqual(markdownFileReference('README.md#L8C2'), {
    path: 'README.md',
    line: 8,
    column: 2,
  })
  assert.deepEqual(markdownFileReference('file:///Users/example/My%20Project/main.rs#L12'), {
    path: '/Users/example/My Project/main.rs',
    line: 12,
  })
  assert.equal(markdownFileReference('https://example.com/file.ts'), null)
  assert.equal(markdownFileReference('#overview'), null)
})

test('Windows file links retain drive letters, Unicode, spaces and source locations', () => {
  assert.deepEqual(markdownFileReference('file:///C:/My%20Project/文件.txt#L12C4'), {
    path: 'C:/My Project/文件.txt', line: 12, column: 4,
  })
  assert.deepEqual(markdownFileReference('D:\\My Project\\文件.txt:7'), {
    path: 'D:\\My Project\\文件.txt', line: 7,
  })
  assert.equal(markdownFileReference('file://remote/share/file.txt'), null)
})

test('inline code only offers path-shaped tokens to the authoritative project resolver', () => {
  assert.deepEqual(inlineFileReference('SUMMARY.md'), { path: 'SUMMARY.md' })
  assert.deepEqual(inlineFileReference('src/auth.js:42'), { path: 'src/auth.js', line: 42 })
  assert.deepEqual(inlineFileReference('.env'), { path: '.env' })
  assert.equal(inlineFileReference('npm run build'), null)
  // File names are not guessed from an extension allow-list. Existence is checked by the host.
  assert.deepEqual(inlineFileReference('Array.map'), { path: 'Array.map' })
  assert.equal(inlineFileReference('https://example.com'), null)
})

test('sent file mentions preserve exact paths, surrounding text, and ordinary at signs', () => {
  const text = '📝 Read @docs/版本 notes.md next, then (@src/config#live.ts). email@example.com https://example.test/@skip.ts'
  const mentions = messageFileMentions(text)
  const at = text.indexOf('@docs/')
  const path = 'src/config#live.ts'
  assert.deepEqual(mentions, [
    { from: at, candidates: [
      { path: 'docs/版本 notes.md', to: at + '@docs/版本 notes.md'.length },
      { path: 'docs/版本', to: at + '@docs/版本'.length },
    ] },
    { from: text.indexOf('@' + path), candidates: [{ path, to: text.indexOf('@' + path) + path.length + 1 }] },
  ])
})

test('returned Markdown shares the 20-mention budget across paragraphs and ignores links and code', () => {
  const transform = rehypeMessageMentions()
  const paragraph = (tagName: string, value: string) => ({
    type: 'element' as const, tagName, properties: {}, children: [{ type: 'text' as const, value }],
  })
  const untouched = ['a', 'code', 'pre'].map(tag => paragraph(tag, '@doc.md'))
  const tree = { children: [
    ...untouched, paragraph('strong', '@doc.md '.repeat(19)), paragraph('li', '@next.md @extra.md'), paragraph('p', '@last.md'),
  ] }
  transform(tree)
  assert.deepEqual(tree.children.map(node => node.children[0].type), ['text', 'text', 'text', 'element', 'element', 'text'])
  assert.equal(messageFileMentions('@next.md @extra.md', 1).length, 1)
})

test('sent file mentions do not offer traversal, URLs, absolute paths or folder references', () => {
  const text = 'email@example.com @../x.md @/etc/passwd @https://example.test @src/ @missing.md'
  assert.deepEqual(messageFileMentions(text), [
    { from: text.indexOf('@missing.md'), candidates: [{ path: 'missing.md', to: text.length }] },
  ])
})

test('resolves only real files inside the active project, including symlink boundaries', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'linksense-file-reference-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const root = path.join(directory, 'project')
  const outside = path.join(directory, 'outside.txt')
  await mkdir(path.join(root, 'src'), { recursive: true })
  await writeFile(path.join(root, 'src', 'answer.ts'), 'first\nsecond\nthird\n')
  await writeFile(outside, 'private')
  await symlink(outside, path.join(root, 'src', 'escape.txt'))
  const workbookLink = path.join(root, 'src', 'escape.xlsx')
  await symlink(outside, workbookLink)
  await assert.rejects(readFilePreview(root, workbookLink, 7), /outside the preview root/)

  const resolved = await resolveProjectFile(root, { path: 'src/answer.ts', line: 2 })
  assert.equal(resolved?.path, await realpath(path.join(root, 'src', 'answer.ts')))
  assert.equal(resolved?.relativePath, path.join('src', 'answer.ts'))
  assert.equal(resolved?.line, 2)
  assert.equal(await resolveProjectFile(root, { path: '../outside.txt' }), null)
  assert.equal(await resolveProjectFile(root, { path: 'src/escape.txt' }), null)
  assert.equal(await resolveProjectFile(root, { path: 'src/missing.ts' }), null)
})

test('builds a bounded text preview and preserves the requested location', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'linksense-file-preview-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(path.join(root, 'SUMMARY.md'), '# Summary\nDetails\n')

  const preview = await inspectProjectFile(root, { path: 'SUMMARY.md', line: 2, column: 3 })
  assert.equal(preview.name, 'SUMMARY.md')
  assert.equal(preview.content, '# Summary\nDetails\n')
  assert.equal(preview.line, 2)
  assert.equal(preview.column, 3)
  assert.equal(preview.truncated, false)
})

test('a preview for a selected external attachment serves only that file', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'linksense-attachment-preview-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const root = await realpath(directory)
  const selected = path.join(root, '需求 文档.md')
  const sibling = path.join(root, 'other.md')
  await writeFile(selected, '# Attachment')
  await writeFile(sibling, '# Separate file')

  assert.equal(await resolveAttachmentPath(selected), selected)
  assert.equal(await resolveAttachmentPath(root), null)
  assert.equal(await resolveAttachmentPath('需求 文档.md'), null)
  assert.equal(await resolvePreviewRequest(root, '需求 文档.md', selected), selected)
  assert.equal(await resolvePreviewRequest(root, 'other.md', selected), null)
  assert.equal(await resolvePreviewRequest(root, 'other.md'), sibling)
})

test('only a bounded workbook under the selected project reaches the sheet viewer', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'linksense-sheet-preview-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const bytes = new Uint8Array([80, 75, 3, 4, 0, 0, 0, 0])
  await writeFile(path.join(root, 'book.XLSX'), bytes)
  const preview = await inspectProjectFile(root, { path: 'book.XLSX' })
  assert.deepEqual(preview.workbook, bytes)
  assert.equal(preview.content, null)
  await writeFile(path.join(root, 'large.xlsx'), new Uint8Array(8 * 1024 * 1024 + 1))
  const oversized = await inspectProjectFile(root, { path: 'large.xlsx' })
  assert.equal(oversized.workbook, undefined)
  assert.equal(oversized.truncated, true)
})
