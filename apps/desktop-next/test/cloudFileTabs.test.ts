import assert from 'node:assert/strict'
import test from 'node:test'
import type { LinkSenseCloudFile } from '../src/shared/linksense.ts'
import { cloudFileTab, cloudPreviewTabs, openCloudFileTab, restoreCloudFileTabs, type CloudPreviewTab } from '../src/renderer/src/cloudFileTabs.ts'
import {
  activeTabForTask,
  changeWorkbenchTab,
  emptyWorkbenchState,
  openWorkbenchTab,
  setWorkbenchVisibility,
} from '../src/renderer/src/workbenchTabs.ts'

function file(id: string, conversationId = 'task'): LinkSenseCloudFile {
  return {
    id,
    conversation_id: conversationId,
    turn_id: null,
    kind: 'artifact',
    source: 'agent_generated',
    status: 'registered',
    filename: `${id}.md`,
    mime_type: 'text/markdown',
    size_bytes: 1024,
    downloadable: true,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  }
}

test('reopening the same file selects its existing tab, and hiding preserves that choice', () => {
  const report = file('report')
  const notes = file('notes')
  let state = openCloudFileTab(emptyWorkbenchState(), report, null)
  const original = state.tabs[0]
  state = openCloudFileTab(state, notes, null)
  state = openCloudFileTab(state, report, null)

  assert.deepEqual(state.tabs.map(tab => tab.key), ['report', 'notes'])
  assert.equal(state.tabs[0], original)
  state = setWorkbenchVisibility(state, 'task', false)
  assert.equal(activeTabForTask(state, 'task'), null)
  state = setWorkbenchVisibility(state, 'task', true)
  assert.equal(activeTabForTask(state, 'task')?.key, 'report')
})

test('same-name deliverables remain separately selectable by their server file IDs', () => {
  const older = cloudFileTab(file('budget'))
  const newer = cloudFileTab({ ...file('revision'), filename: 'budget.md', created_at: '2026-02-10T00:00:00.000Z' })
  const tabs = cloudPreviewTabs([newer, older, cloudFileTab(file('notes'))])
  assert.deepEqual(tabs.map(tab => tab.key), ['revision', 'budget', 'notes'])
  assert.notEqual(tabs[0].label, tabs[1].label)
  assert.equal(tabs[2].label, 'notes.md')
  assert.equal(older.label, 'budget.md')
})

test('retrying a failed inspection replaces its file snapshot without opening another tab', () => {
  const report = file('report')
  const first = openCloudFileTab(emptyWorkbenchState(), report, null)
  const tab = first.tabs[0]
  assert.ok('file' in tab)
  const failed = tab.file
  const retry = openCloudFileTab(first, report, failed)

  assert.equal(retry.tabs.length, 1)
  const retried = retry.tabs[0]
  assert.ok('file' in retried)
  assert.notEqual(retried.file, failed)
  assert.deepEqual(retried.file, failed)
  assert.equal(activeTabForTask(retry, 'task')?.key, 'report')
})

test('restoring a cloud task removes missing or out-of-scope tabs and keeps the nearest valid tab', () => {
  let state = openWorkbenchTab(emptyWorkbenchState<CloudPreviewTab>(), cloudFileTab(file('report')))
  state = openWorkbenchTab(state, cloudFileTab(file('notes')))
  state = openWorkbenchTab(state, cloudFileTab(file('draft')))
  const changes = changeWorkbenchTab({ taskId: 'task', label: 'File changes', revision: 1 })
  state = openWorkbenchTab(state, changes, false)
  state = openWorkbenchTab(state, changeWorkbenchTab({ ...changes, taskId: 'other-task' }))

  const renamed = { ...file('report'), filename: 'final-report.md' }
  state = restoreCloudFileTabs(state, 'task', [renamed, file('notes', 'other-task')])

  assert.deepEqual(state.tabs.map(tab => tab.label), ['final-report.md', 'File changes'])
  assert.equal(activeTabForTask(state, 'task'), changes)
})

test('restoring a hidden cloud panel drops inline image entries but preserves its closed state', () => {
  const artifact = file('report')
  const inlineImage: LinkSenseCloudFile = { ...file('preview'), kind: 'image_preview' }
  let state = openWorkbenchTab(emptyWorkbenchState<CloudPreviewTab>(), cloudFileTab(artifact))
  state = openWorkbenchTab(state, cloudFileTab(inlineImage))
  state = setWorkbenchVisibility(state, 'task', false)
  state = restoreCloudFileTabs(state, 'task', [artifact, inlineImage])

  assert.deepEqual(state.tabs.map(tab => tab.key), ['report'])
  assert.equal(activeTabForTask(state, 'task'), null)
})
