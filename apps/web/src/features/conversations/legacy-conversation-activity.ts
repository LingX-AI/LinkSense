import {
  harnessToolFieldsSchema,
  harnessToolItemPrefix,
  maxHarnessToolEvents,
} from "@linksense/shared"

import {
  getConversationActivityType,
  type ConversationActivity,
  type ConversationEvent,
} from "@/api/contracts"

const activityTypeByAction: Record<string, string> = {
  analyzing: "analysis",
  working_in_workspace: "working_in_workspace",
  updating_file: "file_write",
  using_external_service: "external_access",
  registering_artifact: "registering_artifact",
  using_platform_tool: "using_platform_tool",
  working: "working",
}

export function mapLegacyConversationActivity(
  event: ConversationEvent,
  fallbackId: string
): ConversationActivity {
  const payload = event.payload as Record<string, unknown>
  const action = getConversationActivityType(
    event.type,
    typeof payload.action === "string" ? payload.action : undefined
  )

  return {
    id: event.id ?? fallbackId,
    turn_id: event.turn_id,
    sequence_no: event.sequence_no,
    ...(event.type === "conversation.tool.started" ||
    event.type === "conversation.tool.completed"
      ? {
          ...harnessToolFieldsSchema.parse(payload),
          action:
            typeof payload.action === "string" ? payload.action : undefined,
        }
      : {}),
    item_id: typeof payload.item_id === "string" ? payload.item_id : undefined,
    type:
      action === "capability_use"
        ? payload.capability_type === "skill" || payload.type === "skill"
          ? "skill_use"
          : "plugin_use"
        : (activityTypeByAction[action] ?? action),
    capability_name:
      typeof payload.capability_name === "string"
        ? payload.capability_name
        : typeof payload.name === "string"
          ? payload.name
          : undefined,
    status:
      event.type === "conversation.capability.used" ||
      event.type === "conversation.system_capability.used" ||
      event.type.endsWith("completed")
        ? "completed"
        : "running",
    created_at: event.created_at,
  }
}

export function isHarnessTool(activity: ConversationActivity): boolean {
  return (
    activity.tool_activity !== undefined ||
    activity.item_id?.startsWith(harnessToolItemPrefix) === true
  )
}

function mergeToolLifecycle(
  previous: ConversationActivity,
  next: ConversationActivity
): ConversationActivity {
  const previousEnded = previous.type === "tool_completed"
  const nextEnded = next.type === "tool_completed"
  if (previousEnded === nextEnded) {
    const settled =
      previous.completed_at || (!next.completed_at && previous.tool_outcome)
        ? previous
        : next
    return {
      ...settled,
      artifact_ref:
        settled.artifact_ref ?? previous.artifact_ref ?? next.artifact_ref,
      artifact_failure:
        settled.artifact_failure ??
        previous.artifact_failure ??
        next.artifact_failure,
      image_file_id:
        settled.image_file_id ?? previous.image_file_id ?? next.image_file_id,
      tool_step: settled.tool_step ?? previous.tool_step ?? next.tool_step,
      tool_preview:
        settled.tool_preview ?? previous.tool_preview ?? next.tool_preview,
      tool_outcome:
        settled.tool_outcome ?? next.tool_outcome ?? previous.tool_outcome,
    }
  }
  const start = previousEnded ? next : previous
  const end = previousEnded ? previous : next
  return {
    ...end,
    artifact_ref: start.artifact_ref ?? end.artifact_ref,
    action: end.action ?? start.action,
    tool_activity: end.tool_activity ?? start.tool_activity,
    tool_step: start.tool_step ?? end.tool_step,
    tool_preview: start.tool_preview ?? end.tool_preview,
    sequence_no: end.completed_at
      ? end.sequence_no
      : (start.sequence_no ?? end.sequence_no),
    created_at: end.completed_at
      ? end.created_at
      : (start.created_at ?? end.created_at),
    completed_at: end.completed_at ?? end.created_at,
  }
}

/** Replayed starts can arrive after the snapshot already contains the final result. */
export function collapseActivityLifecycle(
  activities: ConversationActivity[]
): ConversationActivity[] {
  const unique = new Map<string, ConversationActivity>()
  for (const activity of activities) {
    const key = activity.item_id
      ? JSON.stringify([activity.turn_id, activity.item_id])
      : activity.id
    const previous = unique.get(key)
    if (previous && isHarnessTool(activity)) {
      unique.set(key, mergeToolLifecycle(previous, activity))
    } else {
      if (previous) unique.delete(key)
      unique.set(key, activity)
    }
  }
  return [...unique.values()]
}

export function appendLiveActivity(
  current: ConversationActivity[],
  event: ConversationEvent
): ConversationActivity[] {
  const activity = mapLegacyConversationActivity(
    event,
    event.turn_id + "-" + event.sequence_no
  )
  if (isHarnessTool(activity)) {
    const index = current.findIndex(
      (item) =>
        item.turn_id === activity.turn_id && item.item_id === activity.item_id
    )
    const previous = current[index]
    if (previous) {
      const updated = [...current]
      updated[index] = mergeToolLifecycle(previous, activity)
      return updated
    }
  }
  return [...current.slice(1 - maxHarnessToolEvents), activity]
}
