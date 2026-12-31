import { existsSync } from 'node:fs'
import path from 'node:path'

export interface ClaudeBinaryLookup {
  home: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  pathValue?: string
  exists?: (candidate: string) => boolean
}

/**
 * Locate a user-installed Claude Code executable. The desktop app no longer bundles the
 * ~191 MB native binary, so the Claude runtime resolves it from `LINKSENSE_CLAUDE_BIN`,
 * the login-shell `PATH`, or the installer's well-known locations.
 */
export function resolveClaudeBinary(lookup: ClaudeBinaryLookup): string | null {
  const env = lookup.env ?? process.env
  const platform = lookup.platform ?? process.platform
  const exists = lookup.exists ?? existsSync
  const names = platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude']

  const explicit = env.LINKSENSE_CLAUDE_BIN
  if (explicit && exists(explicit)) return explicit

  const directories = [
    path.join(lookup.home, '.local', 'bin'),
    path.join(lookup.home, '.claude', 'local'),
    path.join(lookup.home, '.bun', 'bin'),
    path.join(lookup.home, '.npm-global', 'bin'),
    path.join('/opt', 'homebrew', 'bin'),
    path.join('/usr', 'local', 'bin'),
  ]
  const pathValue = lookup.pathValue ?? env.PATH ?? ''
  const separator = platform === 'win32' ? ';' : ':'
  for (const directory of pathValue.split(separator))
    if (directory) directories.push(directory)

  for (const directory of directories)
    for (const name of names) {
      const candidate = path.join(directory, name)
      if (exists(candidate)) return candidate
    }
  return null
}
