import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { notificationKinds, type NotificationPreferences } from '../shared/notification-preferences.ts'

const preferencesSchema = z.object({
  approval: z.boolean().default(true),
  completed: z.boolean().default(true),
})

export const notificationPreferenceUpdate = z.object({
  kind: z.enum(notificationKinds),
  enabled: z.boolean(),
})

function preferencePath(dataDir: string): string {
  return join(dataDir, 'notification-preferences.json')
}

export function loadNotificationPreferences(dataDir: string): NotificationPreferences {
  try {
    return preferencesSchema.parse(JSON.parse(readFileSync(preferencePath(dataDir), 'utf8')))
  } catch {
    return preferencesSchema.parse({})
  }
}

export function saveNotificationPreferences(dataDir: string, preferences: NotificationPreferences): void {
  const destination = preferencePath(dataDir)
  const temporary = destination + '.tmp'
  try {
    writeFileSync(temporary, JSON.stringify(preferencesSchema.parse(preferences)) + '\n', { mode: 0o600 })
    renameSync(temporary, destination)
  } finally {
    rmSync(temporary, { force: true })
  }
}
