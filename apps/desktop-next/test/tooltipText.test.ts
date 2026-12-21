import assert from 'node:assert/strict'
import test from 'node:test'
import { readableTextTooltip, tooltipTitle } from '../src/renderer/src/tooltipText.ts'

test('readable button text gets no tooltip when the title is the same text', () => {
  assert.equal(readableTextTooltip('Connect LinkSense', 'Connect LinkSense'), null)
  assert.equal(readableTextTooltip('Environment', null), null)
  assert.equal(readableTextTooltip('Save', '  save  '), 'save')
  assert.equal(readableTextTooltip('Save', 'Save'), null)
})

test('title that adds information still explains a readable button', () => {
  assert.equal(readableTextTooltip('Project', 'Project: /Users/me/wab-site'), 'Project: /Users/me/wab-site')
  assert.equal(readableTextTooltip('Connect LinkSense', 'Connect LinkSense account'), 'Connect LinkSense account')
})

test('code-like or empty titles are ignored', () => {
  assert.equal(readableTextTooltip('Run', 'run_task'), null)
  assert.equal(tooltipTitle('stop_server'), null)
  assert.equal(tooltipTitle('Stop server'), 'Stop server')
})
