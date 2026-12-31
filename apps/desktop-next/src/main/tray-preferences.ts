import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

const trayPreferenceSchema = z.object({ enabled: z.boolean() })
export const trayPreferenceUpdate = z.strictObject({ enabled: z.boolean() })

function preferencePath(dataDir: string): string {
  return join(dataDir, 'tray-preferences.json')
}

export function loadTrayEnabled(dataDir: string): boolean {
  try {
    return trayPreferenceSchema.parse(JSON.parse(readFileSync(preferencePath(dataDir), 'utf8'))).enabled
  } catch {
    return true
  }
}

export function saveTrayEnabled(dataDir: string, enabled: boolean): void {
  const destination = preferencePath(dataDir)
  const temporary = destination + '.tmp'
  try {
    writeFileSync(temporary, JSON.stringify({ enabled }) + '\n', { mode: 0o600 })
    renameSync(temporary, destination)
  } finally {
    rmSync(temporary, { force: true })
  }
}
