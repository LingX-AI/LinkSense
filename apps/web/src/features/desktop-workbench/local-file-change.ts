import type { LocalCodexFileChange } from "./local-codex-bridge"

export function hasLocalFileDiff(change?: LocalCodexFileChange) {
  if (!change) return false
  return (
    Boolean(change.diff || change.truncated || change.movePath) ||
    change.kind !== "update"
  )
}

export function localFileChangeKind(change: LocalCodexFileChange) {
  return change.movePath ? "move" : change.kind
}
