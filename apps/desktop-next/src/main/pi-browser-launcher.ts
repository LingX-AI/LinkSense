import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const extensionSource = `export default function (pi) {
  const config = JSON.parse(process.env.LINKSENSE_SHARED_MODEL_CONFIG)
  delete process.env.LINKSENSE_SHARED_MODEL_CONFIG
  pi.registerProvider('linksense-' + config.providerId, {
    name: config.name,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    api: 'openai-responses',
    models: config.models.map(model => ({
      id: model.id, name: model.name, reasoning: !!model.reasoning,
      input: model.supportsImageInput ? ['text', 'image'] : ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: model.contextWindow ?? 128000,
      maxTokens: model.maxOutputTokens ?? 16384,
    })),
  })
  const url = process.env.LINKSENSE_BROWSER_MCP_URL
  const secret = process.env.LINKSENSE_BROWSER_SECRET
  if (!url || !secret) return
  pi.registerMcpServer('linksense-browser', {
    url,
    headers: { Authorization: 'Bearer ' + secret },
    exposure: 'direct',
  })
}
`

const launcherSource = `#!/usr/bin/env node
const { spawn } = require('node:child_process')

async function main() {
  const env = { ...process.env }
  const host = env.LINKSENSE_BROWSER_HOST
  const secret = env.LINKSENSE_BROWSER_SECRET
  const taskId = env.LINKSENSE_BROWSER_TASK_ID
  const cwd = env.LINKSENSE_BROWSER_CWD || process.cwd()
  const extension = env.LINKSENSE_PI_BROWSER_EXTENSION
  const command = env.LINKSENSE_PI_REAL_COMMAND
  let config
  try {
    config = JSON.parse(env.LINKSENSE_SHARED_MODEL_CONFIG)
  } catch {
    throw new Error('MODEL_PROVIDER_INCOMPATIBLE')
  }
  // Gateway tokens are base64url. Pi treats other key forms as commands or environment references.
  if (!command || !extension || !config?.providerId || config.protocol !== 'responses' ||
      typeof config.apiKey !== 'string' || !/^[A-Za-z0-9_-]+$/.test(config.apiKey) ||
      !config.baseUrl || !config.defaultModel || !Array.isArray(config.models) ||
      !config.models.some(model => model?.id === config.defaultModel)) {
    throw new Error('MODEL_PROVIDER_INCOMPATIBLE')
  }
  let browserReady = false

  if (host && secret && taskId) {
    try {
      const response = await fetch(host + '/session', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + secret,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ taskId }),
      })
      if (!response.ok) throw new Error('BrowserHost returned HTTP ' + response.status)
      const session = await response.json()
      if (typeof session.url !== 'string' || !session.url) throw new Error('BrowserHost returned no MCP URL')
      env.LINKSENSE_BROWSER_MCP_URL = session.url
      browserReady = true
    } catch (error) {
      process.stderr.write('[linksense] in-app browser unavailable: ' + String(error) + '\\n')
    }
  }

  const args = process.argv.slice(2)
  args.push('--extension', extension, '--provider', 'linksense-' + config.providerId, '--model', config.defaultModel)
  if (browserReady) {
    args.push('--append-system-prompt', 'When browser interaction is requested, use the LinkSense in-app browser MCP tools. Do not install or run agent-browser, Playwright, Chrome, or another host browser.')
  }
  const child = spawn(command, args, { cwd, env, stdio: 'inherit' })
  child.on('error', error => {
    process.stderr.write(String(error) + '\\n')
    process.exitCode = 1
  })
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal)
    else process.exitCode = code ?? 1
  })
}

main().catch(error => {
  process.stderr.write(String(error) + '\\n')
  process.exitCode = 1
})
`

export function ensurePiBrowserLauncher(userData: string, electronPath: string): string {
  const directory = path.join(userData, 'runtime', 'pi-browser')
  mkdirSync(directory, { recursive: true })
  const script = path.join(directory, 'launcher.cjs')
  const extension = path.join(directory, 'extension.mjs')
  writeFileSync(script, launcherSource, 'utf8')
  writeFileSync(extension, extensionSource, 'utf8')

  if (process.platform === 'win32') {
    const command = path.join(directory, 'launcher.cmd')
    writeFileSync(command, `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${electronPath}" "%~dp0launcher.cjs" %*\r\n`, 'utf8')
    return command
  }

  const command = path.join(directory, 'launcher.sh')
  writeFileSync(command, `#!/bin/sh\nexec env ELECTRON_RUN_AS_NODE=1 "${electronPath}" "${script}" "$@"\n`, 'utf8')
  chmodSync(command, 0o755)
  return command
}

export function piBrowserExtensionPath(userData: string): string {
  return path.join(userData, 'runtime', 'pi-browser', 'extension.mjs')
}
