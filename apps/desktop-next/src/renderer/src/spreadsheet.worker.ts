import { readSpreadsheet, type SpreadsheetInput } from './spreadsheetData'

// One owned worker per active preview. No file paths or network access are needed.
self.onmessage = async (event: MessageEvent<SpreadsheetInput>) => {
  try {
    self.postMessage(await readSpreadsheet(event.data))
  } catch {
    // Keep all parser diagnostics, filenames and cell contents out of error messages.
    self.postMessage(null)
  }
}
