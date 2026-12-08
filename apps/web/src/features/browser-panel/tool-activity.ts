import {
  managedBrowserCommandToolName,
  managedBrowserMcpServerKey,
} from "@linksense/shared"

import type { NativeCodexItem } from "@/api/contracts"

const managedBrowserInvocation = /(^|[\s;&|])linksense-browser\s+(?!-)\S/u

export function isManagedBrowserCommandItem(item: NativeCodexItem): boolean {
  if (item.type === "mcpToolCall") {
    return (
      item.server === managedBrowserMcpServerKey &&
      item.tool === managedBrowserCommandToolName
    )
  }
  if (item.type !== "commandExecution") return false
  const commands = [
    item.command ?? "",
    ...(item.commandActions ?? []).map((action) => action.command ?? ""),
  ]
  return commands.some((command) => managedBrowserInvocation.test(command))
}
