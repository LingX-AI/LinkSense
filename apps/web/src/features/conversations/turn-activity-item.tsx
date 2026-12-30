import { useEffect, useState } from "react"
import type { TFunction } from "i18next"
import { WrenchIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import type { ConversationFile } from "@/api/contracts"
import type { ImagePreviewItem } from "@/components/media/image-preview"
import type { LoadArtifactPreview } from "@/features/conversations/assistant-markdown-image"
import { ConversationActivityItem } from "@/features/conversations/conversation-activity-item"
import type { ActivitySummary } from "@/features/conversations/use-activity-summary"
import { NativeActivityDetails } from "@/features/conversations/native-activity-item"
import { NativeActivityIcon } from "@/features/conversations/native-activity-icon"
import {
  buildNativeActivityViewModel,
  buildNativeToolGroupViewModel,
  translateNativeActivitySummary,
  getNativeActivityPreview,
  type NativeToolActivity,
} from "@/features/conversations/native-activity-view-model"

export type TurnActivitySource =
  | { kind: "native"; activities: NativeToolActivity[]; grouped: boolean }
  | {
      kind: "legacy"
      id: string
      label: string
      running: boolean
      capabilityName?: string
    }
  | { kind: "thinking" }

const streamPauseMs = 1_000
const toolPreviewDelayMs = 500

function useStableFor(key: string | null, delayMs: number): boolean {
  const [stableKey, setStableKey] = useState<string | null>(null)
  if (stableKey !== null && stableKey !== key) setStableKey(null)
  useEffect(() => {
    if (key === null) return
    const timer = window.setTimeout(() => setStableKey(key), delayMs)
    return () => window.clearTimeout(timer)
  }, [key, delayMs])
  return key !== null && key === stableKey
}

/** A draft can stay open while the model prepares its next tool call. */
export function StreamingThinkingActivity({ content }: { content: string }) {
  // A new delta hides the indicator in the same render. Replaying the same
  // text or updating the elapsed-time heading must not restart the delay.
  if (!useStableFor(content, streamPauseMs)) return null
  return (
    <div className="text-muted-foreground">
      <TurnActivityItem source={{ kind: "thinking" }} />
    </div>
  )
}

function ToolGroupProgress({
  active,
  reasoningSummary,
}: {
  active?: ActivitySummary
  reasoningSummary?: string
}) {
  const { t } = useTranslation()
  // The disclosure updates immediately. Only switch the status line after
  // sustained work, without resetting it as parallel calls join or finish.
  const showPreview = useStableFor(
    active ? "running" : null,
    toolPreviewDelayMs
  )
  return (
    <ConversationActivityItem
      className="native-activity-item"
      summary={
        active && showPreview
          ? active
          : {
              key: "thinking",
              label: reasoningSummary?.trim() || t("conversation.thinking"),
              running: true,
              thinking: true,
            }
      }
    />
  )
}

function completedGroupSummary(
  activities: NativeToolActivity[],
  t: TFunction
): ActivitySummary | undefined {
  const completed = activities.filter(
    (activity) => activity.method === "item/completed"
  )
  const first = completed[0]
  if (!first) return
  const label = translateNativeActivitySummary(
    buildNativeToolGroupViewModel(completed),
    t
  )
  if (!label) return
  return {
    key: "settled",
    label,
    running: false,
    icon: (
      <NativeActivityIcon
        item={first.item}
        method={first.method}
        activityItems={completed.map((activity) => activity.item)}
      />
    ),
  }
}

export function TurnActivityItem({
  source,
  showActive = false,
  waitingAfterGroup = false,
  reasoningSummary,
  stopped = false,
  open,
  onOpenChange,
  artifactFilesById,
  turnId,
  onDownload,
  downloadingFileId,
  loadArtifactPreview,
  onPreviewImage,
}: {
  source: TurnActivitySource
  showActive?: boolean
  waitingAfterGroup?: boolean
  reasoningSummary?: string
  stopped?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  artifactFilesById?: ReadonlyMap<string, ConversationFile>
  turnId?: string
  onDownload?: (file: ConversationFile) => void
  downloadingFileId?: string
  loadArtifactPreview?: LoadArtifactPreview
  onPreviewImage?: (item: ImagePreviewItem) => void
}) {
  const { t } = useTranslation()
  const activities = source.kind === "native" ? source.activities : []
  const first = activities[0]
  const isContextCompaction = first?.item.type === "contextCompaction"
  const effectiveActivities = stopped
    ? activities.map((activity): NativeToolActivity => ({
        ...activity,
        method: "item/completed",
      }))
    : activities
  const model =
    first && source.kind === "native"
      ? source.grouped
        ? buildNativeToolGroupViewModel(effectiveActivities)
        : buildNativeActivityViewModel(
            first.item,
            stopped && first.item.type !== "contextCompaction"
              ? "item/completed"
              : first.method,
            {
              stopped,
              artifactIdsByChange: first.artifactIdsByChange,
              result: first.result,
            }
          )
      : null
  const activeActivities = effectiveActivities.filter(
    (activity) => activity.method === "item/started"
  )
  const active = activeActivities.at(-1)
  // Once the group has shown a completed count, subsequent starts must
  // neither replace that count nor remove the progress line below it.
  const [hasShownCount, setHasShownCount] = useState(waitingAfterGroup)
  if (waitingAfterGroup && !hasShownCount) setHasShownCount(true)
  const completedHeader =
    hasShownCount &&
    showActive &&
    active &&
    source.kind === "native" &&
    source.grouped
      ? completedGroupSummary(effectiveActivities, t)
      : undefined
  const activeModel = active
    ? source.kind === "native" && source.grouped
      ? buildNativeToolGroupViewModel(activeActivities)
      : buildNativeActivityViewModel(active.item, active.method)
    : null
  const summaryModel = showActive ? (activeModel ?? model) : model
  const thinking = source.kind === "thinking"
  const nativeRunning = activeActivities.length > 0
  const label = thinking
    ? reasoningSummary?.trim() || t("conversation.thinking")
    : source.kind === "legacy"
      ? source.label
      : summaryModel
        ? translateNativeActivitySummary(summaryModel, t)
        : null
  const summary: ActivitySummary = {
    key: thinking
      ? "thinking"
      : showActive
        ? `active:${source.kind === "legacy" ? source.id : activeActivities.map((activity) => activity.item.id).join(":")}`
        : "settled",
    label: label ?? "",
    detail:
      !thinking && !stopped && activeModel && label
        ? getNativeActivityPreview(activeModel, label)
        : null,
    running:
      thinking ||
      (!stopped && (source.kind === "legacy" ? source.running : nativeRunning)),
    thinking,
    icon: thinking ? undefined : first ? (
      <NativeActivityIcon
        item={active?.item ?? first.item}
        method={
          isContextCompaction ? first.method : (active?.method ?? first.method)
        }
        activityItems={(showActive
          ? activeActivities
          : effectiveActivities
        ).map((activity) => activity.item)}
      />
    ) : (
      <WrenchIcon className="size-3.5" aria-hidden="true" />
    ),
  }
  if (!label) return null
  const disclosure = (
    <ConversationActivityItem
      summary={completedHeader ?? summary}
      deferred={showActive && !completedHeader && !isContextCompaction}
      className={
        source.kind === "legacy"
          ? "legacy-activity-item"
          : "native-activity-item"
      }
      expandable={model?.expandable}
      open={open}
      onOpenChange={onOpenChange}
      capabilityName={
        source.kind === "legacy" ? source.capabilityName : undefined
      }
    >
      {model && (
        <NativeActivityDetails
          model={model}
          artifactFilesById={artifactFilesById}
          turnId={turnId}
          onDownload={onDownload}
          downloadingFileId={downloadingFileId}
          loadArtifactPreview={loadArtifactPreview}
          onPreviewImage={onPreviewImage}
        />
      )}
    </ConversationActivityItem>
  )
  return (
    <>
      {disclosure}
      {(waitingAfterGroup || completedHeader) && (
        <ToolGroupProgress
          active={completedHeader ? summary : undefined}
          reasoningSummary={reasoningSummary}
        />
      )}
    </>
  )
}
