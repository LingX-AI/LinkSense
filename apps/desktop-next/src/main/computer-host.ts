import { execFile } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { app } from 'electron'
import type { ComputerStatus } from '../shared/protocol'
import {
  computerBundleIdentifier,
  emptyComputerPermissions,
  parseComputerStatus,
} from './computer-status'

const execFileAsync = promisify(execFile)
const maxOutputBytes = 2 * 1024 * 1024

/**
 * Owns the fixed agent-desktop runtime. It never reads executable paths or
 * permission targets from the renderer.
 */
export class ComputerHost {
  private binary(): string | null {
    if (process.platform !== 'darwin' && !(process.platform === 'win32' && process.arch === 'x64')) return null
    if (process.env.LINKSENSE_COMPUTER_BIN) {
      return existsSync(process.env.LINKSENSE_COMPUTER_BIN)
        ? process.env.LINKSENSE_COMPUTER_BIN
        : null
    }
    const resources = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
    const name = process.platform === 'win32' ? 'agent-desktop.exe' : 'agent-desktop'
    const file = path.join(resources, 'computer', 'bin', name)
    if (existsSync(file)) return file
    if (app.isPackaged || process.platform !== 'darwin') return null
    const fixture = path.resolve(app.getAppPath(), '../../.data/desktop-accept/computer-runtime/extracted/agent-desktop')
    return existsSync(fixture) ? fixture : null
  }

  private environment(): NodeJS.ProcessEnv {
    const home = path.join(app.getPath('userData'), 'computer')
    mkdirSync(home, { recursive: true, mode: 0o700 })
    return { ...process.env, AGENT_DESKTOP_HOME: home }
  }

  mcpLaunch(taskId: string): { command: string; args: string[]; env: Record<string, string> } | null {
    const binary = this.binary()
    if (!binary) return null
    const session = taskId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)
    return {
      command: binary,
      args: ['mcp', '--session', session, '--agent-id', 'linksense'],
      env: {
        AGENT_DESKTOP_HOME: this.environment().AGENT_DESKTOP_HOME!,
      },
    }
  }

  private unavailable(error?: string): ComputerStatus {
    return {
      available: false,
      platform: process.platform,
      version: null,
      bundleIdentifier: computerBundleIdentifier,
      permissions: emptyComputerPermissions(),
      ...(error ? { error } : {}),
    }
  }

  private async readStatus(): Promise<ComputerStatus> {
    const binary = this.binary()
    if (!binary) {
      return this.unavailable('Computer runtime is not installed')
    }
    try {
      const { stdout } = await execFileAsync(binary, ['status'], {
        windowsHide: true,
        env: this.environment(),
        timeout: 12_000,
        maxBuffer: maxOutputBytes,
        encoding: 'utf8',
      })
      const status = parseComputerStatus(JSON.parse(stdout))
      if (!status.available) return this.unavailable('Computer runtime status is unavailable')
      return {
        ...status,
        platform: process.platform,
        bundleIdentifier: computerBundleIdentifier,
      }
    } catch {
      // Native stderr and exec errors can contain local paths. Keep them out of IPC.
      return this.unavailable('Computer runtime status is unavailable')
    }
  }

  private pendingStatus?: Promise<ComputerStatus>

  // Coalesce overlapping focus, settings and approval reads. Never cache a completed check.
  status(): Promise<ComputerStatus> {
    this.pendingStatus ??= this.readStatus().finally(() => { this.pendingStatus = undefined })
    return this.pendingStatus
  }
}
