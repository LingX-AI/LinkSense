import { browserUseToolName, coreMcpServerKey } from "@linksense/shared"

import type { ConversationActivity } from "@/api/contracts"
import {
  isImageGenerationNativeItem,
  type ActivityDisplayItem,
  type NativeToolActivity,
} from "@/features/conversations/native-activity-view-model"

// Normalize for display only. A tool notification never becomes a Codex
// protocol event or participates in native turn/recovery decisions.
function displayItem(activity: ConversationActivity): ActivityDisplayItem {
  const id = activity.item_id ?? activity.id
  const preview = activity.tool_preview
  const status =
    activity.type !== "tool_completed"
      ? "inProgress"
      : activity.tool_outcome === "failed" || activity.tool_outcome === "denied"
        ? "failed"
        : "completed"
  switch (preview?.type) {
    case "commandExecution":
    case "fileChange":
    case "mcpToolCall":
      return { ...preview, id, status }
    case "webSearch":
      return { ...preview, id, action: null }
    case "imageView":
      return {
        ...preview,
        id,
        ...(activity.image_file_id ? { fileId: activity.image_file_id } : {}),
      }
  }

  // Earlier snapshots contain a category only. Do not invent commands,
  // filenames, result contents, or a server identity for an unnamed tool.
  switch (activity.tool_activity) {
    case "command":
      return { type: "commandExecution", id, status, commandActions: [] }
    case "read":
    case "search":
      return {
        type: "commandExecution",
        id,
        status,
        commandActions: [{ type: activity.tool_activity }],
      }
    case "write":
      return { type: "fileChange", id, status, changes: [] }
    case "image":
    case "browser":
    case "artifact":
      return {
        type: "mcpToolCall",
        id,
        status,
        server: coreMcpServerKey,
        tool: {
          image: "generate_image",
          browser: browserUseToolName,
          artifact: "register_artifact",
        }[activity.tool_activity],
      }
    default:
      return { type: "toolCall", id }
  }
}

export function isHarnessImageGeneration(activity: ConversationActivity): boolean {
  return isImageGenerationNativeItem(displayItem(activity))
}

/** A successful registration of another file must never clear this attempt. */
export function recoveredArtifactCalls(
  activities: ConversationActivity[]
): Set<string> {
  const recovered = new Set<string>()
  const failed = new Map<string, boolean>()
  const registrations = activities
    .filter(
      (activity) => activity.artifact_ref && activity.type === "tool_completed"
    )
    .sort((a, b) => (a.sequence_no ?? 0) - (b.sequence_no ?? 0))
  for (const activity of registrations) {
    const ref = activity.artifact_ref
    if (!ref) continue
    const key = JSON.stringify([activity.turn_id, ref.key])
    if (
      activity.tool_outcome === "failed" ||
      activity.tool_outcome === "denied"
    ) {
      failed.set(key, !!ref.web_bundle || !!failed.get(key))
    } else if (
      activity.tool_outcome === "completed" &&
      (!failed.get(key) || ref.web_bundle) &&
      failed.delete(key)
    ) {
      recovered.add(activity.id)
    }
  }
  return recovered
}

export function harnessToolActivity(
  activity: ConversationActivity,
  running: boolean,
  recovered = false
): NativeToolActivity {
  const ended = activity.type === "tool_completed"
  const state = ended
    ? (activity.tool_outcome ?? "ended")
    : running
      ? "running"
      : "stopped"
  const category =
    activity.tool_activity ??
    (activity.action === "working_in_workspace"
      ? "workspace"
      : activity.action === "updating_file"
        ? "write"
        : "other")
  const displayName = activity.artifact_ref?.display_name
  return {
    item: displayItem(activity),
    method: ended ? "item/completed" : "item/started",
    stopped: state === "stopped",
    ...(state === "completed" && category === "artifact"
      ? {
          result: {
            category,
            displayName,
            state: recovered ? ("recovered" as const) : ("registered" as const),
          },
        }
      : state !== "completed" && state !== "running"
        ? {
            result: {
              category,
              state,
              displayName,
              ...(activity.artifact_failure
                ? { failure: activity.artifact_failure }
                : {}),
            },
          }
        : {}),
  }
}
