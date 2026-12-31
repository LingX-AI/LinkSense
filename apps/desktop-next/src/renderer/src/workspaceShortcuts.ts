type KeyInput = Pick<KeyboardEvent, 'key' | 'keyCode' | 'isComposing' | 'repeat' | 'defaultPrevented'
  | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>

export function workspaceShortcut(event: KeyInput) {
  if (event.isComposing || event.keyCode === 229 || event.defaultPrevented || event.repeat || event.altKey) return null
  const key = event.key.toLowerCase()
  if (key === 'escape') return !event.metaKey && !event.ctrlKey && !event.shiftKey ? 'stop' : null
  if (event.metaKey === event.ctrlKey) return null
  if (key === 'tab' && event.ctrlKey) return event.shiftKey ? 'previous' : 'next'
  if (!event.shiftKey) return key === '/' ? 'help' : null
  if (key === '[' || key === '{') return 'previous'
  if (key === ']' || key === '}') return 'next'
  switch (key) {
    case 'i': return 'model'
    case 'e': return 'effort'
    case 'd': return 'review'
    case 'm': return 'permission'
    default: return null
  }
}

export function nextRecentTask<T extends { key: string }>(items: readonly T[], selected: string | null, direction: 1 | -1): T | undefined {
  if (!items.length) return
  const index = items.findIndex(item => item.key === selected)
  if (index === -1) return direction === 1 ? items[0] : items.at(-1)
  if (items.length === 1) return
  return items[(index + direction + items.length) % items.length]
}
