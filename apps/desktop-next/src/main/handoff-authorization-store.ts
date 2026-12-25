import { createHash } from 'node:crypto'
import { lstat, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import {
  desktopHandoffDeviceKeySchema,
  desktopHandoffDeviceSchema,
  desktopHandoffTaskKeySchema,
} from '@linksense/shared'
import { z } from 'zod'
import { localAgentIdSchema } from '../shared/local-agents.ts'
import { DesktopCredentialStore, isMissingFile, writePrivateFile } from './local-credentials.ts'

const grantSchema = z.strictObject({
  device: desktopHandoffDeviceSchema.nullable(),
  proof: desktopHandoffDeviceKeySchema,
  tasks: z.record(desktopHandoffTaskKeySchema, z.strictObject({
    agent: localAgentIdSchema,
    title: z.string().max(240),
    messages: z.array(desktopHandoffTaskKeySchema).max(120),
  })),
  deleted: z.array(desktopHandoffTaskKeySchema).default([]),
})

export type HandoffAuthorization = z.infer<typeof grantSchema>

function scopeContext(scope: string): string {
  return JSON.stringify(['linksense-desktop-handoff-v1', scope])
}

export class HandoffAuthorizationStore {
  private readonly directory: string
  private readonly credentials: DesktopCredentialStore

  constructor(dataDir: string) {
    this.directory = path.join(dataDir, 'desktop-handoff')
    this.credentials = new DesktopCredentialStore(dataDir)
  }

  async load(scope: string): Promise<HandoffAuthorization | 'reauthorize' | null> {
    try {
      const legacy = this.legacyFile(scope)
      const serialized = await readFile(`${legacy}.json`, 'utf8').catch(error => {
        if (isMissingFile(error)) return null
        throw error
      })
      if (serialized !== null) {
        const plaintext = await this.credentials.open(serialized, scopeContext(scope))
        return grantSchema.parse(JSON.parse(plaintext))
      }
      // A pre-upgrade grant is OS-encrypted. Leave it untouched and require the user to opt in again.
      const previous = await lstat(legacy).catch(error => {
        if (isMissingFile(error)) return null
        throw error
      })
      if (previous?.isFile()) return 'reauthorize'
      if (previous) throw new Error('Invalid legacy grant path')
      return null
    } catch {
      throw new Error('HANDOFF_STORAGE_UNAVAILABLE')
    }
  }

  async save(scope: string, value: HandoffAuthorization): Promise<void> {
    try {
      const encrypted = await this.credentials.seal(JSON.stringify(grantSchema.parse(value)), scopeContext(scope))
      await writePrivateFile(`${this.legacyFile(scope)}.json`, encrypted)
    } catch {
      throw new Error('HANDOFF_STORAGE_UNAVAILABLE')
    }
  }

  async remove(scope: string): Promise<void> {
    const legacy = this.legacyFile(scope)
    // Removing the superseded grant on explicit revocation prevents it appearing on the next launch.
    await rm(legacy, { force: true })
    await rm(`${legacy}.json`, { force: true })
  }

  private legacyFile(scope: string): string {
    return path.join(this.directory, createHash('sha256').update(scope).digest('hex'))
  }
}
