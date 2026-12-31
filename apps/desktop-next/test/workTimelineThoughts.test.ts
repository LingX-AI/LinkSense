import assert from 'node:assert/strict'
import test from 'node:test'
import i18next from 'i18next'
import type { Part } from '../src/shared/protocol.ts'
import { enUS } from '../src/renderer/src/i18n/en-US.ts'
import { buildWorkTimeline } from '../src/renderer/src/messagePresentation.ts'

const i18n = i18next.createInstance()
await i18n.init({ lng: 'en-US', fallbackLng: 'en-US', initImmediate: false, interpolation: { escapeValue: false }, resources: { 'en-US': { translation: enUS } } })
const t = i18n.t.bind(i18n)

const thoughtPart = (text: string): Part => ({ type: 'thought', text })
const toolPart = (id: string): Part => ({
  type: 'tool_call',
  id,
  title: 'Read file',
  kind: 'read',
  status: 'completed',
})

test('buildWorkTimeline keeps thoughts hidden by default and includes non-empty thoughts when opted in', () => {
  const parts: Part[] = [thoughtPart('First inspect the repo'), toolPart('t1'), thoughtPart('   '), toolPart('t2')]
  const normal = buildWorkTimeline(parts, t)
  assert.equal(normal.some(entry => entry.type === 'thought'), false)

  const thinking = buildWorkTimeline(parts, t, { includeThoughts: true })
  const thoughts = thinking.filter(entry => entry.type === 'thought')
  assert.equal(thoughts.length, 1)
  assert.equal(thoughts[0].part.text, 'First inspect the repo')
  // Chronological order: thought -> tool t1 -> tool t2 (empty thought skipped, non-adjacent tools separated by thought)
  assert.deepEqual(thinking.map(entry => entry.type), ['thought', 'activity', 'activity'])
  if (thinking[1].type === 'activity') assert.equal(thinking[1].activity.tools[0].id, 't1')
  if (thinking[2].type === 'activity') assert.equal(thinking[2].activity.tools[0].id, 't2')
})

test('partitioned workParts from completed turns carry thought parts into Thinking view', async () => {
  const { partitionAssistantParts } = await import('../src/renderer/src/messagePresentation.ts')
  const answer: Part = { type: 'text', text: 'Final answer here' }
  const parts: Part[] = [thoughtPart('Plan step 1'), toolPart('t1'), answer]
  const { workParts, visibleParts } = partitionAssistantParts(parts, false)
  assert.equal(visibleParts.some(p => p.type === 'thought'), false)
  assert.equal(workParts.some(p => p.type === 'thought'), true)
  const timeline = buildWorkTimeline(workParts, t, { includeThoughts: true })
  assert.equal(timeline[0].type, 'thought')
})
