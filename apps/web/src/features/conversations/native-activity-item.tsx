import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { FilePenLineIcon, SearchIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import type { ConversationFile } from "@/api/contracts"
import {
  ImagePreviewDialog,
  type ImagePreviewItem,
} from "@/components/media/image-preview"
import { Button } from "@/components/ui/button"
import { Marker, MarkerContent } from "@/components/ui/marker"
import {
  buildNativeActivityViewModel,
  buildNativeToolGroupDetails,
  translateNativeActivitySummary,
  getNativeActivityPreview,
  buildNativeToolGroupViewModel,
  type NativeCommandActivity,
  type NativeActivityViewModel,
  type ActivityDisplayItem,
  translateToolResult,
  type NativeLifecycleMethod,
  type NativeToolActivity,
} from "@/features/conversations/native-activity-view-model"
import { shouldDisplayNativeActivity } from "@/features/conversations/activity-visibility"
import { NativeActivityIcon } from "@/features/conversations/native-activity-icon"
import {
  AssistantMarkdownImage,
  type LoadArtifactPreview,
} from "@/features/conversations/assistant-markdown-image"
import type {
  NativeSubAgentActivityViewModel,
  NativeSubAgentDisplayStatus,
  NativeSubAgentViewModel,
} from "@/features/conversations/native-subagent-activity"
import { nativeSubAgentGroupStatus } from "@/features/conversations/native-subagent-activity"
import { SubAgentIcon } from "@/features/conversations/subagent-icon"
import { ConversationActivityItem } from "@/features/conversations/conversation-activity-item"

function formatDuration(durationMs: number, locale: string) {
  if (durationMs < 1_000) return `${Math.round(durationMs)} ms`
  return (
    new Intl.NumberFormat(locale, {
      maximumFractionDigits: 1,
    }).format(durationMs / 1_000) + " s"
  )
}

function translatedValue(
  translate: (key: string) => string,
  key: string,
  fallback: string
) {
  const translated = translate(key)
  return translated === key ? fallback : translated
}

type NativeActivityDetailsProps = {
  model: NativeActivityViewModel
  artifactFilesById?: ReadonlyMap<string, ConversationFile>
  turnId?: string
  onDownload?: (file: ConversationFile) => void
  downloadingFileId?: string
  loadArtifactPreview?: LoadArtifactPreview
  onPreviewImage?: (item: ImagePreviewItem) => void
}

function GroupedCommandLine({
  command,
  method,
  result,
}: {
  command: string
  method: NativeLifecycleMethod
  result: NativeToolActivity["result"]
}) {
  const { t } = useTranslation()
  const lineRef = useRef<HTMLSpanElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const multiline = command.includes("\n")
  const status = result
    ? translateToolResult(result, t)
    : t(
        method === "item/started"
          ? "conversation.nativeActivityDetails.commandRunning"
          : "conversation.nativeActivityDetails.commandRan"
      )

  useLayoutEffect(() => {
    const line = lineRef.current
    if (!line || expanded || multiline) return
    const measure = () => setOverflowing(line.scrollHeight > line.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(line)
    return () => observer.disconnect()
  }, [command, expanded, multiline, status])
  const expandable = expanded || multiline || overflowing
  return (
    <Button
      type="button"
      variant="plain"
      className="block h-auto w-full min-w-0 rounded-sm border-0 p-0 text-left text-[length:var(--app-font-13)] leading-[inherit] whitespace-normal text-inherit select-text enabled:hover:text-foreground disabled:opacity-100"
      disabled={!expandable}
      role={expandable ? undefined : "presentation"}
      aria-expanded={expandable ? expanded : undefined}
      onClick={() => setExpanded((value) => !value)}
    >
      <span ref={lineRef} className={expanded ? "block" : "line-clamp-1"}>
        {result && result.state !== "ended" ? (
          <span className="text-destructive">{status}</span>
        ) : (
          status
        )}{" "}
        <code>{command}</code>
      </span>
    </Button>
  )
}

function GroupedToolRow({
  activity,
  model,
  ...props
}: NativeActivityDetailsProps & { activity: NativeToolActivity }) {
  const { t } = useTranslation()
  const { item, method } = activity

  const renderRow = (content: ReactNode, key = item.id) => (
    <li key={key} className="flex min-w-0 items-start gap-2">
      {!model.fileChanges.length && !model.searchQueries.length && (
        <span className="mt-1 shrink-0">
          <NativeActivityIcon item={item} method={method} />
        </span>
      )}
      <div className="min-w-0 flex-1">{content}</div>
    </li>
  )

  if (model.commands.length) {
    const renderCommand = (command: string, key?: string) =>
      renderRow(
        <GroupedCommandLine
          command={command}
          method={method}
          result={model.result}
        />,
        key
      )
    // The outcome belongs to the execution, not each parsed shell action.
    if (model.commands.length === 1 || model.result) {
      return renderCommand(model.commands.join("\n"))
    }
    const occurrences = new Map<string, number>()
    return model.commands.map((command) => {
      const occurrence = (occurrences.get(command) ?? 0) + 1
      occurrences.set(command, occurrence)
      return renderCommand(command, `${command}:${occurrence}`)
    })
  }

  return renderRow(
    model.expandable ? (
      <NativeActivityDetails {...props} model={model} />
    ) : (
      translateNativeActivitySummary(model, t)
    )
  )
}

export function NativeActivityDetails(props: NativeActivityDetailsProps) {
  const {
    model,
    artifactFilesById,
    turnId,
    onDownload,
    downloadingFileId,
    loadArtifactPreview,
    onPreviewImage,
  } = props
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? "zh-CN"
  const [activeImagePreview, setActiveImagePreview] =
    useState<ImagePreviewItem | null>(null)

  if (model.group || model.commandActivity) {
    const rows = buildNativeToolGroupDetails(model)
    if (model.group?.every(({ item }) => item.type === "imageView")) {
      return (
        <ol
          role="list"
          className="flex min-w-0 max-w-full flex-nowrap items-start gap-2 overflow-x-auto overscroll-x-contain p-1"
        >
          {rows.map(({ activity, model }) =>
            model.expandable ? (
              <li key={activity.item.id} className="shrink-0">
                <NativeActivityDetails {...props} model={model} />
              </li>
            ) : null
          )}
        </ol>
      )
    }
    return (
      <ol
        className="grid min-w-0 gap-1.5 border-l border-border pl-4"
        role="list"
        aria-label={
          rows.every(({ model }) => model.commands.length > 0)
            ? t("conversation.nativeActivityDetails.commands")
            : undefined
        }
      >
        {rows.map(({ activity, model }) => (
          <GroupedToolRow
            key={activity.item.id}
            {...props}
            activity={activity}
            model={model}
          />
        ))}
      </ol>
    )
  }

  const imageFileId = model.viewedImage?.fileId
  const imageFile = imageFileId
    ? artifactFilesById?.get(imageFileId.toLowerCase())
    : undefined
  const imagePreviewUnavailable =
    model.viewedImage && !model.result && (!imageFile || !loadArtifactPreview)

  function renderPath({ path, artifactId }: NativeActivityViewModel["fileChanges"][number]) {
    const file = artifactId ? artifactFilesById?.get(artifactId.toLowerCase()) : undefined
    if (!turnId || file?.kind !== "artifact" || file.turn_id !== turnId ||
        !file.download_available || !onDownload) {
      return path ? <code>{path}</code> : null
    }
    const downloading = downloadingFileId === file.id
    return (
      <Button
        type="button"
        variant="link"
        size="xs"
        className="h-auto min-h-6 max-w-full min-w-6 px-0 py-1"
        aria-label={t("conversation.downloadArtifact", { name: file.name })}
        aria-busy={downloading || undefined}
        disabled={downloading}
        onClick={() => onDownload(file)}
      >
        <span className="truncate">{file.name}</span>
      </Button>
    )
  }

  return (
    <>
      {model.fileChanges.length > 0 && (
        <ol
          className="native-activity-detail-lines"
          aria-label={t("conversation.nativeActivityDetails.fileChanges")}
          role="list"
        >
          {model.fileChanges.map((change) => {
            const changeKey = `conversation.nativeActivityDetails.fileKinds.${change.kind}`
            return (
              <li key={change.artifactId ?? `${change.kind}-${change.path ?? "no-path"}`}>
                <FilePenLineIcon className="size-3.5" aria-hidden="true" />
                <span className="min-w-0">
                  {translatedValue(t, changeKey, change.kind)}
                  {change.path && (
                    <>
                      {" "}
                      {renderPath(change)}
                    </>
                  )}
                </span>
              </li>
            )
          })}
        </ol>
      )}
      {model.searchQueries.length > 0 && (
        <ol
          className="native-activity-detail-lines"
          aria-label={t("conversation.nativeActivityDetails.queries")}
        >
          {model.searchQueries.map((query) => (
            <li key={query}>
              <SearchIcon className="size-3.5" aria-hidden="true" />
              <code>{query}</code>
            </li>
          ))}
        </ol>
      )}
      {model.detailRows.length > 0 && (
        <dl className="native-activity-detail-grid">
          {model.detailRows.map((row, index) => (
            <div className="contents" key={`${row.labelKey}-${index}`}>
              <dt>{t(row.labelKey)}</dt>
              <dd>
                {row.kind === "toolResult" ? (
                  <span className={["failed", "denied", "stopped"].includes(row.result.state) ? "text-destructive" : undefined}>
                    {translateToolResult(row.result, t, row.target)}
                  </span>
                ) : row.kind === "duration" ? (
                  formatDuration(row.value, locale)
                ) : row.kind === "translation" ? (
                  translatedValue(t, row.valueKey, row.fallback)
                ) : row.code ? (
                  <code>{row.value}</code>
                ) : (
                  row.value
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {imagePreviewUnavailable && (
        <p role="status" className="text-muted-foreground text-sm">
          {t("conversation.inlineImageUnavailable")}
        </p>
      )}
      {imageFileId && imageFile && loadArtifactPreview && (
        <>
          <div className="native-activity-image-preview w-fit max-w-full">
            <AssistantMarkdownImage
              source={`linksense-artifact:${imageFileId}`}
              alt={imageFile.name}
              file={imageFile}
              loadPreview={loadArtifactPreview}
              className="native-activity-image-preview-image block h-[88px] w-auto max-w-full object-contain"
              previewTriggerClassName="native-activity-image-preview-trigger h-auto w-fit"
              placeholderClassName="assistant-inline-image-thumbnail-placeholder"
              onPreview={(source) => {
                const previewItem = {
                  id: imageFile.id,
                  name: imageFile.name,
                  src: source.url,
                  alt: imageFile.name,
                  downloadable: imageFile.download_available,
                  ...(source.retain ? { retainSource: source.retain } : {}),
                }
                if (onPreviewImage) {
                  onPreviewImage(previewItem)
                  return
                }
                setActiveImagePreview(previewItem)
              }}
            />
          </div>
          {!onPreviewImage && (
            <ImagePreviewDialog
              items={activeImagePreview ? [activeImagePreview] : []}
              activeId={activeImagePreview?.id ?? null}
              onActiveIdChange={(id) => {
                if (id === null) setActiveImagePreview(null)
              }}
            />
          )}
        </>
      )}
    </>
  )
}

function nativeSubAgentStatusKey(status: NativeSubAgentDisplayStatus) {
  return `conversation.subAgentActivities.status.${status}`
}

export function NativeSubAgentActivityGroup({
  activities,
  selectedAgentId,
  onAgentSelect,
}: {
  activities: readonly NativeSubAgentActivityViewModel[]
  selectedAgentId?: string
  onAgentSelect?: (agent: NativeSubAgentViewModel) => void
}) {
  const { t } = useTranslation()
  const agentsById = new Map<string, NativeSubAgentViewModel>()
  for (const activity of activities) {
    for (const agent of activity.agents) agentsById.set(agent.id, agent)
  }
  const agents = [...agentsById.values()]
  const agentCount = agents.length
  const status = nativeSubAgentGroupStatus(agents.map((agent) => agent.status))
  const running = activities.some((activity) => activity.running)
  const statusLabel = t(nativeSubAgentStatusKey(status))

  if (agentCount === 0) return null

  return (
    <Marker
      className="activity-item native-activity-item native-subagent-activity native-subagent-activity-group conversation-marker"
      data-running={running || undefined}
      data-subagent-count={agentCount}
      data-subagent-status={status}
      aria-busy={running || undefined}
    >
      <MarkerContent className="conversation-marker-content native-subagent-activity-content">
        <span
          className="native-subagent-activity-list inline-flex min-w-0 flex-wrap items-center"
          role="group"
          aria-live="polite"
          aria-label={t("conversation.subAgentActivities.agentList", {
            count: agentCount,
          })}
        >
          {agents.map((agent) => {
            const agentName =
              agent.label ??
              t("conversation.subAgentActivities.agentFallback", {
                number: agent.ordinal,
              })
            const selected = selectedAgentId === agent.id
            return (
              <span className="native-subagent-activity-segment" key={agent.id}>
                <span
                  className="native-subagent-agent-entry"
                  data-subagent-status={agent.status}
                >
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    onClick={() => onAgentSelect?.(agent)}
                    className="native-subagent-agent h-7 max-w-full shrink gap-1.5 rounded-full bg-transparent px-2.5 shadow-none hover:bg-transparent"
                    data-selected={selected || undefined}
                    title={agentName}
                    aria-pressed={selected}
                    aria-label={t("conversation.subAgentActivities.openAgent", {
                      name: agentName,
                    })}
                  >
                    <SubAgentIcon ordinal={agent.ordinal} />
                    <span
                      data-slot="subagent-agent-name"
                      className="truncate font-medium"
                    >
                      {agentName}
                    </span>
                  </Button>
                </span>
              </span>
            )
          })}
          <span
            data-slot="subagent-group-status"
            className="native-subagent-status"
          >
            {statusLabel}
          </span>
        </span>
      </MarkerContent>
    </Marker>
  )
}

export function NativeSubAgentActivityItem({
  activity,
  selectedAgentId,
  onAgentSelect,
}: {
  activity: NativeSubAgentActivityViewModel
  selectedAgentId?: string
  onAgentSelect?: (agent: NativeSubAgentViewModel) => void
}) {
  return (
    <NativeSubAgentActivityGroup
      activities={[activity]}
      selectedAgentId={selectedAgentId}
      onAgentSelect={onAgentSelect}
    />
  )
}

export function NativeActivityItem({
  item,
  result,
  method,
  capabilityName,
  activityGroup,
  commandActivities,
  artifactFilesById,
  artifactIdsByChange,
  turnId,
  onDownload,
  downloadingFileId,
  loadArtifactPreview,
  open,
  onOpenChange,
  stopped = false,
  onPreviewImage,
}: {
  item: ActivityDisplayItem
  result?: NativeToolActivity["result"]
  method: NativeLifecycleMethod
  capabilityName?: string
  activityGroup?: NativeToolActivity[]
  commandActivities?: NativeCommandActivity[]
  artifactFilesById?: ReadonlyMap<string, ConversationFile>
  artifactIdsByChange?: Readonly<Record<string, string>>
  turnId?: string
  onDownload?: (file: ConversationFile) => void
  downloadingFileId?: string
  loadArtifactPreview?: LoadArtifactPreview
  open?: boolean
  onOpenChange?: (open: boolean) => void
  stopped?: boolean
  onPreviewImage?: (item: ImagePreviewItem) => void
}) {
  const { t } = useTranslation()
  if (!shouldDisplayNativeActivity(item)) return null

  const resolvedActivityGroup = activityGroup?.length
    ? activityGroup
    : item.type === "commandExecution" && commandActivities?.length
      ? commandActivities
      : null
  const effectiveActivityGroup =
    stopped && resolvedActivityGroup
      ? resolvedActivityGroup.map((activity) => ({
          ...activity,
          method: "item/completed" as const,
        }))
      : resolvedActivityGroup
  const model = effectiveActivityGroup
    ? buildNativeToolGroupViewModel(effectiveActivityGroup)
    : buildNativeActivityViewModel(
        item,
        stopped && item.type !== "contextCompaction"
          ? "item/completed"
          : method,
        { stopped, artifactIdsByChange, result }
      )
  const summary = translateNativeActivitySummary(model, t)
  const running =
    !stopped &&
    (effectiveActivityGroup
      ? effectiveActivityGroup.some(
          (activity) => activity.method === "item/started"
        )
      : method === "item/started")
  const previewModel = effectiveActivityGroup
    ? buildNativeToolGroupViewModel(
        effectiveActivityGroup.filter(
          (activity) => activity.method === "item/started"
        )
      )
    : model

  if (!summary || summary === model.summaryKey) return null

  return (
    <ConversationActivityItem
      className="native-activity-item"
      summary={{
        key: method,
        label: summary,
        detail: running
          ? getNativeActivityPreview(previewModel, summary)
          : null,
        icon: (
          <NativeActivityIcon
            item={item}
            method={method}
            activityItems={effectiveActivityGroup?.map(
              (activity) => activity.item
            )}
          />
        ),
        running,
      }}
      expandable={model.expandable}
      open={open}
      onOpenChange={onOpenChange}
      capabilityName={capabilityName}
    >
      <NativeActivityDetails
        model={model}
        artifactFilesById={artifactFilesById}
        turnId={turnId}
        onDownload={onDownload}
        downloadingFileId={downloadingFileId}
        loadArtifactPreview={loadArtifactPreview}
        onPreviewImage={onPreviewImage}
      />
    </ConversationActivityItem>
  )
}
