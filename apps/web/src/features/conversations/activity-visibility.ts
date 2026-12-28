import type { ActivityDisplayItem } from "@/features/conversations/native-activity-view-model"

const hiddenConversationActivityTypes = new Set([
  "conversation.capability.attached",
  "capability_attached",
])

export function shouldDisplayConversationActivity(type: string): boolean {
  return !hiddenConversationActivityTypes.has(type)
}

export function shouldDisplayNativeActivity(item: ActivityDisplayItem): boolean {
  return item.type !== "reasoning"
}
