import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

export interface ServerModelCache {
  model: string
  updatedAt: string
}

const serverModelFile = 'server-model.json'

export function serverModelPath(dataDir: string): string {
  return path.join(dataDir, serverModelFile)
}

export function readServerModel(dataDir: string): ServerModelCache | null {
  try {
    const raw = JSON.parse(readFileSync(serverModelPath(dataDir), 'utf8')) as unknown
    if (!raw || typeof raw !== 'object') return null
    const record = raw as Record<string, unknown>
    if (typeof record.model !== 'string' || !record.model.trim()) return null
    return {
      model: record.model.trim(),
      updatedAt:
        typeof record.updatedAt === 'string'
          ? record.updatedAt
          : new Date(0).toISOString(),
    }
  } catch {
    return null
  }
}

export function saveServerModel(dataDir: string, model: string): void {
  const value = model.trim()
  if (!value) throw new Error('Server model is empty')
  mkdirSync(dataDir, { recursive: true })
  const file = serverModelPath(dataDir)
  const temp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(
      temp,
      `${JSON.stringify({ model: value, updatedAt: new Date().toISOString() }, null, 2)}\n`,
      { mode: 0o600 },
    )
    renameSync(temp, file)
    chmodSync(file, 0o600)
  } finally {
    rmSync(temp, { force: true })
  }
}

export function clearServerModel(dataDir: string): void {
  rmSync(serverModelPath(dataDir), { force: true })
}

/**
 * A local turn can use the relay only while a server model is cached. A
 * transition into or out of relay usage must restart the core so an older
 * account's turn cannot keep using the newly signed-in account.
 */
export function relayTransitionRequiresCoreRestart(
  hadServerModel: boolean,
  hasServerModel: boolean,
): boolean {
  return hadServerModel || hasServerModel
}
