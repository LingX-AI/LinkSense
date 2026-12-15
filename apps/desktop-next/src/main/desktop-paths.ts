import path from 'node:path'

export interface CapabilityPaths {
  dataDir: string
  home: string
  codex: string
  claude: string
}

/** Capture before LinkSense assigns its private CODEX_HOME. */
export function capabilityPaths(dataDir: string, home: string): CapabilityPaths {
  const codex = process.env.CODEX_HOME
  const claude = process.env.CLAUDE_CONFIG_DIR
  return {
    dataDir, home,
    codex: codex && path.isAbsolute(codex) ? codex : path.join(home, '.codex'),
    claude: claude && path.isAbsolute(claude) ? claude : path.join(home, '.claude'),
  }
}

export function codexHomePath(dataDir: string): string {
  return path.join(dataDir, 'codex')
}

export function runtimeHomePath(dataDir: string): string {
  return path.join(dataDir, 'home')
}
