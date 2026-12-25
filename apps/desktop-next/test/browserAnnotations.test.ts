import assert from 'node:assert/strict'
import test from 'node:test'
import {
  browserAnnotationBounds, browserAnnotationSchema, desktopBrowserAnnotationCommandSchema,
  desktopBrowserAnnotationPageEventSchema, type BrowserAnnotationDraft,
} from '../src/shared/in-app-browser.ts'
import {
  browserAnnotationAttachments, browserAnnotationFiles, browserAnnotationHasImages,
  browserAnnotationPrompt,
} from '../src/renderer/src/browserAnnotationBridge.ts'
import {
  removeSentBrowserAnnotations,
  restoreBrowserAnnotationDrafts,
  serializeBrowserAnnotationDrafts,
} from '../src/renderer/src/browserAnnotationPersistence.ts'

const annotation: BrowserAnnotationDraft = {
  id: '00000000-0000-4000-8000-000000000001',
  number: 1,
  kind: 'element',
  label: 'Today heading',
  note: 'Align this heading',
  url: 'https://example.com/care',
  pageTitle: 'Care',
  selector: 'main > h1.title',
  element: '<h1 class="title">',
  rect: { x: 10, y: 20, width: 100, height: 40 },
  viewport: { width: 800, height: 600 },
  screenshot: { mimeType: 'image/png', data: Buffer.from('fixture-image').toString('base64') },
  included: true,
}

test('browser annotations validate page data and reject unsafe URLs and tools', () => {
  const { included: _included, ...pageAnnotation } = annotation
  assert.equal(browserAnnotationSchema.safeParse(pageAnnotation).success, true)
  assert.equal(browserAnnotationSchema.safeParse({ ...pageAnnotation, url: 'javascript:alert(1)' }).success, false)
  assert.equal(browserAnnotationSchema.safeParse({ ...pageAnnotation, note: 'x'.repeat(1_201) }).success, false)
  assert.equal(desktopBrowserAnnotationCommandSchema.safeParse({ type: 'set-tool', tool: 'pen' }).success, true)
  assert.equal(desktopBrowserAnnotationCommandSchema.safeParse({ type: 'set-tool', tool: 'eraser' }).success, false)
  assert.equal(desktopBrowserAnnotationPageEventSchema.safeParse({
    type: 'capture-ready', requestId: '00000000-0000-4000-8000-000000000002',
  }).success, true)
})

test('drawing bounds cover pen paths and vector endpoints', () => {
  assert.deepEqual(browserAnnotationBounds({
    kind: 'drawing', rect: { x: 0, y: 0, width: 1, height: 1 },
    points: [{ x: 20, y: 30 }, { x: 80, y: 10 }, { x: 50, y: 90 }],
  }), { x: 20, y: 10, width: 60, height: 80 })
  assert.deepEqual(browserAnnotationBounds({
    kind: 'drawing', rect: { x: 0, y: 0, width: 1, height: 1 },
    start: { x: 12, y: 14 }, end: { x: 4, y: 30 },
  }), { x: 4, y: 14, width: 8, height: 16 })
  assert.deepEqual(browserAnnotationBounds(annotation), annotation.rect)
})

test('annotation prompts and attachments include only selected drafts', () => {
  const excluded = { ...annotation, id: '00000000-0000-4000-8000-000000000003', number: 2, included: false }
  const prompt = browserAnnotationPrompt([annotation, excluded], 'Please fix the layout')
  assert.match(prompt, /Browser annotation 1: Today heading/)
  assert.match(prompt, /Note: Align this heading/)
  assert.match(prompt, /Element: <h1 class="title">/)
  assert.match(prompt, /Please fix the layout$/)
  assert.doesNotMatch(prompt, /annotation 2/)

  const attachments = browserAnnotationAttachments([annotation, excluded])
  assert.equal(attachments.length, 1)
  assert.equal(attachments[0]?.type, 'image')
  assert.equal(attachments[0]?.name, 'browser-annotation-1.png')
  assert.equal(attachments[0]?.data, annotation.screenshot?.data)
  assert.equal(browserAnnotationHasImages([excluded]), false)
  assert.equal(browserAnnotationHasImages([annotation]), true)
})

test('cloud annotation files keep image bytes and MIME type', async () => {
  const files = browserAnnotationFiles([annotation])
  assert.equal(files.length, 1)
  assert.equal(files[0]?.name, 'browser-annotation-1.png')
  assert.equal(files[0]?.type, 'image/png')
  assert.equal(Buffer.from(await files[0]!.arrayBuffer()).toString(), 'fixture-image')
})

test('element context is validated and included in the prompt with opt-in page info', () => {
  const withContext: BrowserAnnotationDraft = {
    ...annotation,
    context: {
      styles: { display: 'flex', 'font-size': '18px', color: 'rgb(15, 23, 42)' },
      ancestors: ['<main class="page">', '<div id="app">'],
      siblings: ['<p class="subtitle">', '<button>'],
    },
  }
  const { included: _included, ...pageAnnotation } = withContext
  assert.equal(browserAnnotationSchema.safeParse(pageAnnotation).success, true)
  assert.equal(browserAnnotationSchema.safeParse({
    ...pageAnnotation,
    context: { styles: { display: 'x'.repeat(161) } },
  }).success, false)

  const basePrompt = browserAnnotationPrompt([withContext], 'Fix spacing')
  assert.match(basePrompt, /Computed styles: display: flex; font-size: 18px/)
  assert.match(basePrompt, /Ancestors: <main class="page"> ← <div id="app">/)
  assert.match(basePrompt, /Siblings: <p class="subtitle"> \| <button>/)
  assert.doesNotMatch(basePrompt, /Page title:/)
  assert.doesNotMatch(basePrompt, /Viewport:/)

  const richPrompt = browserAnnotationPrompt([withContext], 'Fix spacing', { includePageInfo: true })
  assert.match(richPrompt, /Page title: Care/)
  assert.match(richPrompt, /Viewport: 800 × 600/)
})

test('unsent annotations persist without blowing the storage budget and validate on restore', () => {
  const big: BrowserAnnotationDraft = {
    ...annotation,
    id: '00000000-0000-4000-8000-000000000004', number: 2,
    screenshot: { mimeType: 'image/png', data: 'A'.repeat(50_000) },
  }
  const full = serializeBrowserAnnotationDrafts([annotation, big], 100_000)
  assert.equal(JSON.parse(full).length, 2)
  assert.equal(JSON.parse(full)[1].screenshot.data.length, 50_000)

  const trimmed = serializeBrowserAnnotationDrafts([annotation, big], 1_000)
  assert.equal(trimmed.length <= 1_000, true)
  const parsed = JSON.parse(trimmed) as BrowserAnnotationDraft[]
  assert.equal(parsed.length, 2)
  assert.equal(parsed[1].screenshot, undefined)
  assert.equal(parsed[0].note, 'Align this heading')

  const restored = restoreBrowserAnnotationDrafts(JSON.stringify([
    annotation, { ...annotation, id: 'not-a-uuid' }, { ...annotation, url: 'javascript:alert(1)' }, annotation,
  ]))
  assert.equal(restored.length, 1)
  assert.equal(restored[0].included, true)
  assert.deepEqual(restoreBrowserAnnotationDrafts('{broken'), [])
})

test('sending removes delivered annotation versions but keeps edits made during the send', () => {
  const createdDuringSend = { ...annotation, id: '00000000-0000-4000-8000-000000000005', number: 2 }
  const editedDuringSend = { ...annotation, id: '00000000-0000-4000-8000-000000000006', number: 3, note: 'old' }
  const previous = [annotation, createdDuringSend, editedDuringSend, { ...editedDuringSend, note: 'edited in flight' }]
  const sent = [annotation, editedDuringSend, { ...annotation, id: '00000000-0000-4000-8000-000000000007', number: 4 }]
  const remaining = removeSentBrowserAnnotations(previous, sent)
  assert.deepEqual(remaining.map(entry => entry.id), [
    createdDuringSend.id,
    '00000000-0000-4000-8000-000000000006',
  ])
  assert.equal(remaining[1].note, 'edited in flight')
})
