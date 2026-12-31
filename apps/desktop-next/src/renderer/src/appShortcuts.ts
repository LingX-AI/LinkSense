/**
 * App-level chords (Codex-style) kept separate from `workspaceShortcuts.ts` so
 * panel-local chords (`Cmd+Shift+I` etc.) never change behavior.
 */
export type AppShortcutAction = 'command-palette' | 'quick-open' | 'settings' | 'toggle-sidebar'

type ShortcutEventLike = Pick<
  KeyboardEvent,
  'key' | 'keyCode' | 'isComposing' | 'repeat' | 'defaultPrevented' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'
>

export function appShortcut(event: ShortcutEventLike): AppShortcutAction | null {
  if (event.isComposing || event.keyCode === 229 || event.repeat || event.altKey || event.defaultPrevented) return null
  if (event.metaKey === event.ctrlKey) return null
  const key = event.key.toLowerCase()
  if (event.shiftKey) {
    return key === 'p' ? 'command-palette' : null
  }
  switch (key) {
    case 'k': return 'command-palette'
    case 'p': return 'quick-open'
    case ',': return 'settings'
    case 'b': return 'toggle-sidebar'
    default: return null
  }
}

export type ShortcutBadgeKey = AppShortcutAction | 'view-cycle' | 'rewind'

export function formatShortcutBadge(shortcut: ShortcutBadgeKey, platform = 'MacIntel'): string {
  const isMac = platform.startsWith('Mac')
  const mod = isMac ? '⌘' : 'Ctrl+'
  switch (shortcut) {
    case 'command-palette': return `${mod}K`
    case 'quick-open': return `${mod}P`
    case 'settings': return `${mod},`
    case 'toggle-sidebar': return `${mod}B`
    case 'view-cycle': return platform.startsWith('Mac') ? '⌃O' : 'Ctrl+O'
    case 'rewind': return 'Esc Esc'
    default: return `${mod}K`
  }
}
