export type ApprovalKeyEvent = {
  key: string
  keyCode?: number
  isComposing?: boolean
  defaultPrevented?: boolean
  repeat?: boolean
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
}

export function approvalSubmitShortcut(event: ApprovalKeyEvent): boolean {
  if (
    event.key !== 'Enter' ||
    event.keyCode === 229 ||
    event.isComposing ||
    event.defaultPrevented ||
    event.repeat ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) return false
  return true
}
