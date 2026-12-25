import { readFile, stat } from 'node:fs/promises'

/** User CLI configuration is optional. Treat an unreadable source differently from an absent one. */
export async function readLocalConfig(file: string): Promise<string | null> {
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size > 4 * 1024 * 1024) throw new Error('Invalid CLI configuration')
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}
