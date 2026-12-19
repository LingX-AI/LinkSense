export const composerSendShortcuts = {
  enter: "Enter",
  "modifier-enter": "Meta+Enter Control+Enter",
} as const

export type ComposerSendShortcut = keyof typeof composerSendShortcuts

export function matchesComposerSendShortcut(
  event: KeyboardEvent,
  shortcut: ComposerSendShortcut
): boolean {
  if (
    event.defaultPrevented ||
    event.key !== "Enter" ||
    event.shiftKey ||
    event.altKey ||
    event.isComposing ||
    // WebKit can dispatch the candidate selection after compositionend.
    event.keyCode === 229
  ) {
    return false
  }
  const hasModifier = event.metaKey || event.ctrlKey
  return shortcut === "modifier-enter" ? hasModifier : !hasModifier
}
