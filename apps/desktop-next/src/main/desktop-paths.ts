import path from 'node:path'

export function codexHomePath(dataDir: string): string {
  return path.join(dataDir, 'codex')
}

export function runtimeHomePath(dataDir: string): string {
  return path.join(dataDir, 'home')
}
