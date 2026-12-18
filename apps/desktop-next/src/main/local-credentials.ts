import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'

const algorithm = 'aes-256-gcm'
const authTagLength = 16
const nonceLength = 12
const envelopeSchema = z.strictObject({
  version: z.literal(1),
  iv: z.base64(),
  tag: z.base64(),
  ciphertext: z.base64(),
})

export function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** The caller supplies a path inside the application's data directory. */
export async function writePrivateFile(
  file: string, contents: string | Buffer, { createParent = true }: { createParent?: boolean } = {},
): Promise<void> {
  if (createParent) await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, contents, { flag: 'wx', mode: 0o600 })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}

/** Local encryption for LinkSense-owned credentials, using the existing installation key. */
export class DesktopCredentialStore {
  private readonly keyPath: string

  constructor(dataDir: string) {
    this.keyPath = path.join(dataDir, 'linksense', 'session.key')
  }

  async seal(plaintext: string, context: string): Promise<string> {
    const key = await this.readKey().catch(error => {
      if (!isMissingFile(error)) throw error
      return this.createKey()
    })
    const iv = randomBytes(nonceLength)
    const cipher = createCipheriv(algorithm, key, iv, { authTagLength })
    cipher.setAAD(Buffer.from(context))
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    return JSON.stringify({
      version: 1,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    })
  }

  async open(serialized: string, context: string): Promise<string> {
    const envelope = envelopeSchema.parse(JSON.parse(serialized))
    const iv = Buffer.from(envelope.iv, 'base64')
    if (iv.length !== nonceLength) throw new Error('Invalid credential nonce')
    const decipher = createDecipheriv(algorithm, await this.readKey(), iv, { authTagLength })
    decipher.setAAD(Buffer.from(context))
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'))
    return Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8')
  }

  private async readKey(): Promise<Buffer> {
    const key = await readFile(this.keyPath)
    if (key.length !== 32) throw new Error('Invalid LinkSense credential key')
    return key
  }

  private async createKey(): Promise<Buffer> {
    await mkdir(path.dirname(this.keyPath), { recursive: true, mode: 0o700 })
    const key = randomBytes(32)
    const temporary = `${this.keyPath}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, key, { flag: 'wx', mode: 0o600 })
      // Publish only a complete key, and never replace one created by another writer.
      await link(temporary, this.keyPath)
      return key
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return this.readKey()
      throw error
    } finally {
      await rm(temporary, { force: true })
    }
  }
}
