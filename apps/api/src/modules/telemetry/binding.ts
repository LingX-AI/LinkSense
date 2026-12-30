import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { lstat, open, rename, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"

const name = "community-consent"

async function checkDirectory(directory: string): Promise<void> {
  const info = await lstat(directory)
  if (!info.isDirectory() || (info.mode & 0o022)) throw new Error("Unsafe consent directory")
}

export async function unbind(directory: string): Promise<void> {
  await checkDirectory(directory)
  // Withdrawal must not need space to write a replacement file.
  await unlink(join(directory, name))
}

// Only this API-owned volume is independent of a database restore. No bearer is written here.
export async function bind(directory: string, grant: string): Promise<void> {
  await checkDirectory(directory)
  const temporary = join(directory, randomUUID())
  await writeFile(temporary, grant, { mode: 0o600, flag: "wx", flush: true })
  try {
    await rename(temporary, join(directory, name))
  } catch (error) {
    await unlink(temporary)
    throw error
  }
}

export async function bound(directory: string | undefined, grant: string | null): Promise<boolean> {
  if (!directory || !grant) return false
  try {
    const info = await lstat(directory)
    if (!info.isDirectory() || (info.mode & 0o722) !== 0o700) return false
    const file = await open(join(directory, name), constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      return stat.isFile() && (stat.mode & 0o777) === 0o600 && stat.size === grant.length &&
        await file.readFile("utf8") === grant
    } finally {
      await file.close()
    }
  } catch {
    return false
  }
}
