const localUrlPattern = /(?:(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\]):\d{2,5}(?:\/[^\s"'<>`]*)?)/iu
const developmentCommandPattern = /(?:\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|preview|serve)\b|\b(?:vite|next|astro|webpack(?:-dev-server)?|parcel|uvicorn|flask|http\.server|php\s+-S|go\s+run|cargo\s+run|dotnet\s+run|rails\s+server|docker\s+compose\s+up)\b)/iu
const ansiCsiPattern = /\u001B\[[0-?]*[ -\/]*[@-~]/gu

export type DevServerStatus = 'running' | 'completed' | 'failed' | 'stopped'

export interface DevServerPartData {
  schema_version: 1
  id: string
  title: string
  command: string
  status: DevServerStatus
  url?: string
  logs?: string
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function commandInput(input: unknown): { command: string; title: string } | null {
  if (!input || typeof input !== 'object') return null
  const record = input as Record<string, unknown>
  const command = stringValue(record.command || record.cmd)
  if (!command) return null
  const title = stringValue(record.description || record.title)
  return { command, title }
}

function normalizeLocalUrl(url: string): string {
  return url.replace(/^(https?:\/\/)\[::1\](?=[:/]|$)/iu, '$1localhost')
}

function localUrl(value: string): string | undefined {
  const matches = [...value.replace(ansiCsiPattern, '').matchAll(new RegExp(localUrlPattern.source, 'giu'))]
    .map(match => match[0].replace(/[.,;:)\]}]+$/u, ''))
  const match = matches.find(candidate => !/\[::1\]/iu.test(candidate)) ?? matches[0]
  if (!match) return undefined
  return normalizeLocalUrl(/^https?:\/\//iu.test(match) ? match : `http://${match}`)
}

export function devServerStatusKey(status: DevServerStatus): 'running' | 'stopped' | 'failed' {
  return status === 'running' ? 'running' : status === 'failed' ? 'failed' : 'stopped'
}

function hasServerSignal(value: string): boolean {
  return /(?:ready|listening|started|running|local:|serving|available)/iu.test(value)
}

export function devServerToolData(input: unknown, output: unknown, id: string, status: DevServerStatus): DevServerPartData | null {
  const commandInputValue = commandInput(input)
  const serializedOutput = output === undefined
    ? ''
    : typeof output === 'string'
      ? output
      : JSON.stringify(output) ?? ''
  const outputText = serializedOutput.replace(ansiCsiPattern, '').slice(-24_000)
  const url = localUrl(outputText) ?? localUrl(commandInputValue?.command ?? '')
  if (!commandInputValue || (!developmentCommandPattern.test(commandInputValue.command) && !(url && hasServerSignal(outputText)))) return null
  return {
    schema_version: 1,
    id,
    title: commandInputValue.title || 'Development server',
    command: commandInputValue.command,
    status,
    ...(url ? { url } : {}),
    ...(outputText ? { logs: outputText } : {}),
  }
}

export function parseDevServerPart(value: unknown): DevServerPartData | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (record.schema_version !== 1 || typeof record.id !== 'string' || typeof record.title !== 'string' ||
      typeof record.command !== 'string' || !['running', 'completed', 'failed', 'stopped'].includes(String(record.status))) return null
  return {
    schema_version: 1,
    id: record.id,
    title: record.title,
    command: record.command,
    status: record.status as DevServerStatus,
    ...(typeof record.url === 'string' ? { url: normalizeLocalUrl(record.url) } : {}),
    ...(typeof record.logs === 'string' ? { logs: record.logs } : {}),
  }
}
