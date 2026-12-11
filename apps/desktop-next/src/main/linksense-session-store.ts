import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'

const SESSION_AAD = Buffer.from('linksense-desktop-session-v1')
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

const encryptedEnvelopeSchema = z.strictObject({
  version: z.literal(SESSION_VERSION),
  iv: z.string().min(16),
  tag: z.string().min(16),
  ciphertext: z.string().min(1),
})

export type StoredLinkSenseSession = z.infer<typeof storedSessionSchema>

export class LinkSenseSessionStore {
  private readonly directory: string

  constructor(dataDir: string) {
    this.directory = path.join(dataDir, 'linksense')
  }

  private get sessionPath(): string {
    return path.join(this.directory, 'session.json')
  }

  private get keyPath(): string {
    return path.join(this.directory, 'session.key')
  }

  async load(): Promise<StoredLinkSenseSession | null> {
    let envelope: z.infer<typeof encryptedEnvelopeSchema>
    try {
      envelope = encryptedEnvelopeSchema.parse(
        JSON.parse(await readFile(this.sessionPath, 'utf8')),
      )
    } catch {
      return null
    }

    try {
      const key = await this.readKey()
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(envelope.iv, 'base64'),
      )
      decipher.setAAD(SESSION_AAD)
      decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'))
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
        decipher.final(),
      ])
      return storedSessionSchema.parse(JSON.parse(plaintext.toString('utf8')))
    } catch {
      return null
    }
  }

  async save(session: StoredLinkSenseSession): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const key = await this.readKey()
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(SESSION_AAD)
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(storedSessionSchema.parse(session)), 'utf8'),
      cipher.final(),
    ])
    const envelope = encryptedEnvelopeSchema.parse({
      version: SESSION_VERSION,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    })
    await writeFile(this.sessionPath, JSON.stringify(envelope), { mode: 0o600 })
    await chmod(this.sessionPath, 0o600).catch(() => {})
  }

  async clear(): Promise<void> {
    await unlink(this.sessionPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
  }

  private async readKey(): Promise<Buffer> {
    try {
      const key = await readFile(this.keyPath)
      if (key.length !== 32) throw new Error('Invalid LinkSense session key')
      return key
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }

    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const key = randomBytes(32)
    try {
      await writeFile(this.keyPath, key, { flag: 'wx', mode: 0o600 })
      await chmod(this.keyPath, 0o600).catch(() => {})
      return key
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const existing = await readFile(this.keyPath)
      if (existing.length !== 32) throw new Error('Invalid LinkSense session key')
      return existing
    }
  }
}
