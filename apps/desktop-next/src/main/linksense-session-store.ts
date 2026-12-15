import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { DesktopCredentialStore, writePrivateFile } from './local-credentials.ts'

const SESSION_AAD = 'linksense-desktop-session-v1'
const SESSION_VERSION = 1

const storedSessionSchema = z.strictObject({
  version: z.literal(SESSION_VERSION),
  origin: z.string().url(),
  instanceId: z.string().regex(/^[a-f0-9]{64}$/u),
  displayName: z.string().trim().min(1).max(120),
  loginPath: z.string().regex(/^\/(?!\/)(?:[^?#\u0000-\u001f\u007f]*)$/u),
  minimumDesktopVersion: z.string().trim().min(1),
  refreshToken: z.string().min(32).max(16_384),
})

export type StoredLinkSenseSession = z.infer<typeof storedSessionSchema>

export class LinkSenseSessionStore {
  private readonly sessionPath: string
  private readonly credentials: DesktopCredentialStore

  constructor(dataDir: string) {
    this.sessionPath = path.join(dataDir, 'linksense', 'session.json')
    this.credentials = new DesktopCredentialStore(dataDir)
  }

  async load(): Promise<StoredLinkSenseSession | null> {
    try {
      const envelope = await readFile(this.sessionPath, 'utf8')
      const plaintext = await this.credentials.open(envelope, SESSION_AAD)
      return storedSessionSchema.parse(JSON.parse(plaintext))
    } catch {
      return null
    }
  }

  async save(session: StoredLinkSenseSession): Promise<void> {
    const envelope = await this.credentials.seal(JSON.stringify(storedSessionSchema.parse(session)), SESSION_AAD)
    await writePrivateFile(this.sessionPath, envelope)
  }

  clear(): Promise<void> {
    return rm(this.sessionPath, { force: true })
  }
}
