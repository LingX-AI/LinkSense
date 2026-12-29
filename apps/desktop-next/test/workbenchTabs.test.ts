import assert from 'node:assert/strict'
import test from 'node:test'
import type { ArtifactPreview, ProjectFilePreview } from '../src/shared/protocol.ts'
import {
  activateWorkbenchTab,
  activeTabForTask,
  artifactTab,
  browserWorkbenchTab,
  browserWorkbenchTabKey,
  closeWorkbenchTab,
  emptyWorkbenchState,
  openWorkbenchTab,
  projectFileTab,
  refreshOpenWorkbenchTab,
  tabsForTask,
  setWorkbenchVisibility,
} from '../src/renderer/src/workbenchTabs.ts'

test('the browser workbench tab keeps one stable global key', () => {
  const first = browserWorkbenchTab('In-app Browser', 'task-a')
  const second = browserWorkbenchTab('In-app Browser', 'task-b')
  assert.equal(first.kind, 'browser')
  assert.equal(first.key, browserWorkbenchTabKey)
  assert.equal(second.key, first.key)
  assert.equal(browserWorkbenchTabKey, 'browser')
})

test('closing the final preview removes the toggle without losing another task’s hidden files', () => {
  const report = projectFileTab('a', file('report.md'))
  const summary = artifactTab('b', artifact('summary.md'))
  let state = openWorkbenchTab(emptyWorkbenchState(), report)
  state = openWorkbenchTab(state, summary)
  state = setWorkbenchVisibility(state, 'b', false)
  assert.equal(activeTabForTask(state, 'b'), null)
  state = closeWorkbenchTab(state, report.key)
  assert.deepEqual(tabsForTask(state, 'a'), [])
  assert.equal(activeTabForTask(state, 'a'), null)
  assert.equal(activeTabForTask(state, 'b'), null)
  assert.equal(tabsForTask(state, 'b').length, 1)
  state = setWorkbenchVisibility(state, 'b', true)
  assert.equal(activeTabForTask(state, 'b')?.key, summary.key)
})

function file(path: string): ProjectFilePreview {
  const name = path.split('/').at(-1) ?? path
  return {
    path: `/project/${path}`,
    relativePath: path,
    name,
    extension: name.split('.').at(-1) ?? '',
    size: 10,
    previewUrl: `linksense-project-file://preview/${path}`,
    content: 'const value = true',
    truncated: false,
  }
}

function artifact(path: string): ArtifactPreview {
  return {
    path: `/project/${path}`,
    name: path.split('/').at(-1) ?? path,
    extension: path.split('.').at(-1) ?? '',
    size: 12,
    previewUrl: `linksense-artifact://preview/${path}`,
    content: null,
    truncated: false,
  }
}

test('a changed preview preserves the previous text without a mutable file URL or a growing history chain', () => {
  const report = file('budget.md')
  let state = openWorkbenchTab(emptyWorkbenchState(), projectFileTab('a', report))
  state = openWorkbenchTab(state, projectFileTab('a', { ...report, content: 'revised' }))
  state = openWorkbenchTab(state, projectFileTab('b', { ...report, content: 'other' }))
  assert.deepEqual(activeTabForTask(state, 'a')?.previous, { text: report.content, truncated: false })
  assert.equal(activeTabForTask(state, 'b')?.previous, undefined)
  state = openWorkbenchTab(state, projectFileTab('a', { ...report, content: 'revised', line: 2 }))
  assert.equal(activeTabForTask(state, 'a')?.previous?.text, report.content)
  state = openWorkbenchTab(state, projectFileTab('a', { ...report, content: 'next revision' }))
  assert.deepEqual(activeTabForTask(state, 'a')?.previous, { text: 'revised', truncated: false })
})

test('an older inspection cannot replace a newer preview, including its previous revision', () => {
  const initial = { ...artifact('brief.docx'), renderedHtml: '<p>Original</p>' }
  const latest = { ...initial, renderedHtml: '<p>Changed</p>' }
  let state = openWorkbenchTab(emptyWorkbenchState(), artifactTab('a', initial))
  state = openWorkbenchTab(state, artifactTab('a', latest))
  state = openWorkbenchTab(state, artifactTab('a', initial), false)
  const tab = activeTabForTask(state, 'a')
  assert.equal(tab?.preview.renderedHtml, latest.renderedHtml)
  assert.deepEqual(tab?.previous, { renderedHtml: initial.renderedHtml })
})

test('a delayed retry refreshes its open tab without selecting or reopening it', () => {
  const preview = file('report.html')
  const report = projectFileTab('a', preview)
  const summary = projectFileTab('a', file('summary.md'))
  const state = openWorkbenchTab(openWorkbenchTab(emptyWorkbenchState(), report), summary)
  const retried = projectFileTab('a', { ...preview, previewUrl: 'linksense-project-file://fresh/report.html' })

  const refreshed = refreshOpenWorkbenchTab(state, report, retried)
  assert.equal(activeTabForTask(refreshed, 'a'), summary)
  assert.equal(refreshed.tabs[0].preview.previewUrl, retried.preview.previewUrl)

  const hidden = setWorkbenchVisibility(state, 'a', false)
  assert.equal(activeTabForTask(refreshOpenWorkbenchTab(hidden, report, retried), 'a'), null)

  const closed = closeWorkbenchTab(state, report.key)
  assert.equal(refreshOpenWorkbenchTab(closed, report, retried), closed)
  const reopened = openWorkbenchTab(closed, projectFileTab('a', preview))
  assert.equal(refreshOpenWorkbenchTab(reopened, report, retried), reopened)
})

test('a binary preview cannot be mistaken for a historic version of the live file', () => {
  const report = artifact('report.pdf')
  const state = openWorkbenchTab(emptyWorkbenchState(), artifactTab('a', report))
  const updated = openWorkbenchTab(state, artifactTab('a', { ...report, version: 'v2' }))
  assert.equal(activeTabForTask(updated, 'a')?.previous, undefined)
})

test('opening files creates real switchable tabs instead of replacing one slot', () => {
  const first = projectFileTab('task-1', file('SUMMARY.md'))
  const second = projectFileTab('task-1', file('src/server.js'))
  let state = openWorkbenchTab(emptyWorkbenchState(), first)
  state = openWorkbenchTab(state, second)

  assert.deepEqual(tabsForTask(state, 'task-1').map((tab) => tab.label), [
    'SUMMARY.md',
    'server.js',
  ])
  assert.equal(state.activeByTask['task-1'], second.key)

  state = activateWorkbenchTab(state, first.key)
  assert.equal(state.activeByTask['task-1'], first.key)

  state = closeWorkbenchTab(state, first.key)
  assert.deepEqual(tabsForTask(state, 'task-1').map((tab) => tab.label), ['server.js'])
  assert.equal(state.activeByTask['task-1'], second.key)
})

test('a slower earlier open may add its tab without stealing focus from the latest click', () => {
  const first = projectFileTab('task-1', file('README.md'))
  const second = projectFileTab('task-1', file('src/auth.js'))
  let state = openWorkbenchTab(emptyWorkbenchState(), second)
  state = openWorkbenchTab(state, first, false)

  assert.equal(state.activeByTask['task-1'], second.key)
  assert.equal(tabsForTask(state, 'task-1').length, 2)
})

test('artifact and project files share tabs while each task keeps its own selection', () => {
  const project = projectFileTab('task-1', file('README.md'))
  const generated = artifactTab('task-1', artifact('report.pdf'))
  const anotherTask = projectFileTab('task-2', file('src/index.ts'))
  let state = openWorkbenchTab(emptyWorkbenchState(), project)
  state = openWorkbenchTab(state, generated)
  state = openWorkbenchTab(state, anotherTask)

  assert.deepEqual(tabsForTask(state, 'task-1').map((tab) => tab.kind), [
    'project-file',
    'artifact',
  ])
  assert.equal(activeTabForTask(state, 'task-1')?.key, generated.key)
  assert.equal(activeTabForTask(state, 'task-2')?.key, anotherTask.key)

  state = openWorkbenchTab(state, artifactTab('task-1', { ...generated.preview, size: 24 }))
  assert.equal(tabsForTask(state, 'task-1').length, 2)
  assert.equal(activeTabForTask(state, 'task-1')?.preview.size, 24)
})
