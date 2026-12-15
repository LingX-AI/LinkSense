import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  desktopHandoffDeviceKeySchema,
  desktopHandoffDeviceSchema,
  desktopHandoffTaskKeySchema,
} from '@linksense/shared'
import { z } from 'zod'
import { localAgentIdSchema } from '../shared/local-agents.ts'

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

interface Encryption {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

export class HandoffAuthorizationStore {
  private readonly directory: string
  private readonly encryption: Encryption

  constructor(directory: string, encryption: Encryption) {
    this.directory = directory
    this.encryption = encryption
  }

  async load(scope: string): Promise<HandoffAuthorization | null> {
    try {
      const encrypted = await readFile(this.file(scope))
      return grantSchema.parse(JSON.parse(this.encryption.decryptString(encrypted)))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  async save(scope: string, value: HandoffAuthorization): Promise<void> {
    if (!this.encryption.isEncryptionAvailable()) throw new Error('Handoff storage unavailable')
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const destination = this.file(scope)
    const transfer = destination + '.' + randomUUID()
    const encrypted = this.encryption.encryptString(JSON.stringify(grantSchema.parse(value)))
    try {
      await writeFile(transfer, encrypted, { flag: 'wx', mode: 0o600 })
      await rename(transfer, destination)
    } finally {
      await rm(transfer, { force: true })
    }
  }

  remove(scope: string): Promise<void> {
    return rm(this.file(scope), { force: true })
  }

  private file(scope: string): string {
    return path.join(this.directory, createHash('sha256').update(scope).digest('hex'))
  }
}
