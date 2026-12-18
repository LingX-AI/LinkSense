import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

export function harnessCheckpointDirectory(dataDir: string, taskId: string): string {
  const owner = createHash('sha256').update(taskId).digest('hex')
  return join(dataDir, 'harness-v2', 'tasks', owner)
}

export function forgetHarnessCheckpoints(dataDir: string, taskId: string): Promise<void> {
  return rm(harnessCheckpointDirectory(dataDir, taskId), { recursive: true, force: true })
}
