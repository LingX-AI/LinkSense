import { app, dialog, type BrowserWindow } from 'electron'
import { rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  buildDiagnosticReport,
  diagnosticsMenuLabel,
  type DiagnosticsSnapshot,
} from './diagnostics-core'

export async function exportDiagnostics(
  parent: BrowserWindow | null,
  snapshot: DiagnosticsSnapshot,
): Promise<boolean> {
  const options: Electron.SaveDialogOptions = {
    title: diagnosticsMenuLabel(app.getLocale(), 'exportDiagnostics'),
    defaultPath: path.join(app.getPath('documents'), 'linksense-diagnostics.json'),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  }
  const result = parent
    ? await dialog.showSaveDialog(parent, options)
    : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return false

  const report = `${JSON.stringify(buildDiagnosticReport(snapshot), null, 2)}\n`
  const file = result.filePath
  const temp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.tmp`,
  )
  try {
    await writeFile(temp, report, { mode: 0o600 })
    await rename(temp, file)
    return true
  } catch {
    await rm(temp, { force: true })
    dialog.showErrorBox(
      'LinkSense',
      diagnosticsMenuLabel(app.getLocale(), 'exportFailed'),
    )
    return false
  }
}
