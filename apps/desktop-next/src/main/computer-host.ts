import { execFile, spawn } from 'node:child_process'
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
    if (process.platform !== 'darwin') return null
    if (process.env.LINKSENSE_COMPUTER_BIN) {
      return existsSync(process.env.LINKSENSE_COMPUTER_BIN)
        ? process.env.LINKSENSE_COMPUTER_BIN
        : null
    }
    const candidates = [
      app.isPackaged
        ? path.join(process.resourcesPath, 'computer', 'bin', 'agent-desktop')
        : path.join(app.getAppPath(), 'resources', 'computer', 'bin', 'agent-desktop'),
      path.resolve(
        app.getAppPath(),
        '../../.data/desktop-accept/computer-runtime/extracted/agent-desktop',
      ),
    ]
    return candidates.find((candidate) => existsSync(candidate)) ?? null
  }

  private environment(): NodeJS.ProcessEnv {
    const home = path.join(app.getPath('userData'), 'computer')
    mkdirSync(home, { recursive: true, mode: 0o700 })
    return { ...process.env, AGENT_DESKTOP_HOME: home }
  }

  runtimeEnvironment(): Record<string, string> {
    const binary = this.binary()
    if (!binary) return {}
    return {
      LINKSENSE_COMPUTER_BIN: binary,
      LINKSENSE_COMPUTER_HOME: this.environment().AGENT_DESKTOP_HOME!,
    }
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

  private async run(args: string[]): Promise<ComputerStatus> {
    const binary = this.binary()
    if (!binary) {
      return this.unavailable(
        process.platform === 'darwin'
          ? 'Computer runtime is not installed'
          : 'Computer Use is available on macOS only',
      )
    }
    try {
      const { stdout } = await execFileAsync(binary, args, {
        env: this.environment(),
        timeout: 12_000,
        maxBuffer: maxOutputBytes,
        encoding: 'utf8',
      })
      return {
        ...parseComputerStatus(JSON.parse(stdout)),
        platform: process.platform,
        bundleIdentifier: computerBundleIdentifier,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return this.unavailable(message)
    }
  }

  status(): Promise<ComputerStatus> {
    return this.run(['status'])
  }

  private launch(args: string[]): Promise<ComputerStatus> {
    const binary = this.binary()
    if (!binary) return Promise.resolve(this.unavailable('Computer runtime is not installed'))
    const child = spawn(binary, args, {
      env: this.environment(),
      detached: true,
      stdio: 'ignore',
    })
    child.unref()
    return new Promise((resolve) => {
      setTimeout(() => void this.status().then(resolve), 350)
    })
  }

  requestPermissions(): Promise<ComputerStatus> {
    return this.launch(['permissions', '--request'])
  }

  openPermissionGuide(): Promise<ComputerStatus> {
    return this.launch(['permissions', '--guide'])
  }
}
