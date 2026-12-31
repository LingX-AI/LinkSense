import assert from 'node:assert/strict'
import test from 'node:test'
import { saveTableFile, tableFileName } from '../src/main/save-table.ts'

test('table export writes CSV content selected by the native save dialog', async () => {
  const writes: Array<{ path: string; data: string }> = []
  const saved = await saveTableFile(
    '\ufeffName,Amount\r\nAlice,12',
    'table.csv',
    async (suggestedName) => {
      assert.equal(suggestedName, 'table.csv')
      return { canceled: false, filePath: '/tmp/table.csv' }
    },
    async (path, data) => {
      writes.push({ path, data })
    },
  )

  assert.equal(saved, true)
  assert.deepEqual(writes, [{ path: '/tmp/table.csv', data: '\ufeffName,Amount\r\nAlice,12' }])
})

test('table export does not write when the save dialog is cancelled', async () => {
  let writes = 0
  const saved = await saveTableFile(
    'Name\r\nAlice',
    'table.csv',
    async () => ({ canceled: true }),
    async () => { writes += 1 },
  )
  assert.equal(saved, false)
  assert.equal(writes, 0)
})

test('table export rejects invalid payloads before opening the save dialog', async () => {
  let dialogs = 0
  const choose = async () => {
    dialogs += 1
    return { canceled: true }
  }
  await assert.rejects(saveTableFile('', 'table.csv', choose, async () => undefined), /table content/)
  await assert.rejects(saveTableFile(42, 'table.csv', choose, async () => undefined), /table content/)
  await assert.rejects(
    saveTableFile('x'.repeat(64 * 1024 * 1024 + 1), 'table.csv', choose, async () => undefined),
    /table content/,
  )
  assert.equal(dialogs, 0)
})

test('table suggested names drop paths and always end in .csv', () => {
  assert.equal(tableFileName('../../etc/passwd'), 'passwd.csv')
  assert.equal(tableFileName('report'), 'report.csv')
  assert.equal(tableFileName('report.CSV'), 'report.CSV')
  assert.equal(tableFileName(''), 'table.csv')
  assert.equal(tableFileName('..'), 'table.csv')
  assert.equal(tableFileName(null), 'table.csv')
})
