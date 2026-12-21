import { useCallback, useEffect, useId, useState, type Ref } from "react"
import type { VirtualElement } from "@floating-ui/react-dom"
import { ChevronRightIcon, LoaderCircleIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { modelAutoCompactTokenLimitFor, type AiHarnessKind } from "@linksense/shared"

import type {
  ConversationEvent,
  ConversationFile,
  NativeSubAgentSummary,
} from "@/api/contracts"
import { Button } from "@/components/ui/button"
import { DesignIcon } from "@/components/ui/design-icon"
import { HeaderIcon } from "@/components/ui/header-icon-button"
import { ConversationAgentIcon } from "@/components/shell/conversation-agent-icon"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { buildConversationTaskOverview } from "@/features/conversations/conversation-task-overview"
import {
  buildConversationContextRows,
  selectLatestConversationContextBreakdown,
  type ConversationContextBreakdown,
  type ConversationContextRow,
  type ConversationModelContextUsage,
} from "@/features/conversations/conversation-context-usage"
import {
  ConversationContextBreakdownRows,
  ConversationContextUsageBar,
} from "@/features/conversations/conversation-context-usage-blocks"
import { formatCompactTokenCount } from "@/lib/usage-number"
import { ConversationHeaderButton } from "@/features/conversations/conversation-header-button"
import {
  readTaskOverviewOpenPreference,
  writeTaskOverviewOpenPreference,
} from "@/features/conversations/conversation-task-overview-preference"
import { SubAgentIcon } from "@/features/conversations/subagent-icon"
import {
  ConversationSourcesList,
  type ConversationSourcesListProps,
} from "@/features/conversations/conversation-sources-list"
import { normalizeLanguage } from "@/i18n"
import { formatFileSize } from "@/i18n/date"
import { cn } from "@/lib/utils"
import { TaskOverviewFileIcon } from "@/features/conversations/task-overview-file-icon"
import { getTaskOverviewFileFormat } from "@/features/conversations/task-overview-file-format"

const maxVisibleSubAgentIcons = 10

type ConversationTaskOverviewPanelProps = {
  events: readonly ConversationEvent[]
  files: readonly ConversationFile[]
  defaultOpen?: boolean
  open?: boolean
  panelRef?: Ref<HTMLDivElement>
  subAgentSummariesByTurnId?: ReadonlyMap<
    string,
    readonly NativeSubAgentSummary[]
  >
  downloadingFileId?: string
  contextUsage?: ConversationModelContextUsage | null
  contextBreakdown?: ConversationContextBreakdown | null
  changedFileCount?: number
  compactAvailable?: boolean
  harness?: AiHarnessKind
  compacting?: boolean
  onCompact?: () => void
  onDownload: (file: ConversationFile) => void
  onOpenChange?: (open: boolean) => void
  sourcesState?: ConversationSourcesListProps
}

export function ConversationTaskOverviewPanel({
  events,
  files,
  defaultOpen,
  open: controlledOpen,
  panelRef,
  subAgentSummariesByTurnId,
  downloadingFileId,
  contextUsage,
  contextBreakdown: providedContextBreakdown,
  changedFileCount,
  compactAvailable = false,
  harness = "codex",
  compacting = false,
  onCompact,
  onDownload,
  onOpenChange: onPanelOpenChange,
  sourcesState,
}: ConversationTaskOverviewPanelProps) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
  const triggerId = useId()
  const [anchor, setAnchor] = useState<VirtualElement | null>(null)
  const setTriggerAnchor = useCallback((trigger: HTMLButtonElement | null) => {
    setAnchor(
      trigger
        ? {
            getBoundingClientRect: () => {
              const header = trigger.closest(".conversation-top-bar")
              if (!header) return trigger.getBoundingClientRect()
              const bounds = header.getBoundingClientRect()
              return new DOMRect(
                bounds.left,
                bounds.bottom,
                Math.max(0, bounds.width - 28),
                0
              )
            },
            // Track the header during preview transitions, not the fixed-size button.
            contextElement: trigger.closest(".conversation-top-bar") ?? trigger,
          }
        : null
    )
  }, [])
  const [internalOpen, setOpen] = useState(
    () => defaultOpen ?? readTaskOverviewOpenPreference()
  )
  const [contextCollapsed, setContextCollapsed] = useState(false)
  const [panelMaxWidth, setPanelMaxWidth] = useState<number | null>(null)
  const open = controlledOpen ?? internalOpen
  const overview = buildConversationTaskOverview({
    events,
    files,
    summaries: [...(subAgentSummariesByTurnId?.values() ?? [])].flat(),
  })
  const hasSubAgents = overview.subAgentCount > 0
  const contextBreakdown =
    providedContextBreakdown !== undefined
      ? providedContextBreakdown
      : selectLatestConversationContextBreakdown(events)
  const totalTokens =
    contextUsage?.modelContextWindow ??
    contextBreakdown?.modelContextWindow ??
    null
  const usedTokens =
    contextUsage?.usedTokens ?? contextBreakdown?.usedTokens ?? null
  const contextPercent =
    usedTokens !== null && totalTokens !== null && totalTokens > 0
      ? Math.round((usedTokens / totalTokens) * 100)
      : null
  const autoCompactLimit =
    harness !== "codex" || totalTokens === null
      ? null
      : modelAutoCompactTokenLimitFor(totalTokens)
  const untilAutoCompact =
    autoCompactLimit === null || usedTokens === null
      ? null
      : Math.max(0, autoCompactLimit - usedTokens)
  const formatContextTokens = (value: number) =>
    formatCompactTokenCount(value, language)
  const compactButton = onCompact ? (
    <Button
      type="button"
      size="xs"
      variant="secondary"
      disabled={!compactAvailable || compacting}
      aria-busy={compacting || undefined}
      onClick={onCompact}
    >
      {t(
        compacting
          ? "conversation.taskOverview.compacting"
          : "conversation.taskOverview.compactSession"
      )}
    </Button>
  ) : null
  const contextRowLabels: Record<ConversationContextRow["key"], string> = {
    input: t("conversation.taskOverview.tokenInput"),
    cached: t("conversation.taskOverview.tokenCachedInput"),
    output: t("conversation.taskOverview.tokenOutput"),
    reasoning: t("conversation.taskOverview.tokenReasoning"),
    free: t("conversation.taskOverview.freeSpace"),
  }
  const contextRows = buildConversationContextRows(
    contextBreakdown,
    usedTokens,
    totalTokens
  ).map((row) => ({ ...row, label: contextRowLabels[row.key] }))

  useEffect(() => {
    const virtualAnchor = anchor
    const header = virtualAnchor?.contextElement
    if (!open || !virtualAnchor || !(header instanceof HTMLElement)) {
      return
    }
    const column = header
      .closest(".conversation-workspace")
      ?.querySelector(".conversation-column")
    if (!(column instanceof HTMLElement)) {
      return
    }

    const updateMaxWidth = () => {
      const availableWidth =
        virtualAnchor.getBoundingClientRect().right -
        column.getBoundingClientRect().right
      const rootFontSize = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize
      )
      // Narrow layouts keep the floating panel instead of collapsing it.
      setPanelMaxWidth(
        availableWidth >= rootFontSize * 8 ? Math.floor(availableWidth) : null
      )
    }
    const initialFrame = requestAnimationFrame(updateMaxWidth)

    const resizeObserver = new ResizeObserver(updateMaxWidth)
    resizeObserver.observe(header)
    resizeObserver.observe(column)
    window.addEventListener("resize", updateMaxWidth)
    return () => {
      cancelAnimationFrame(initialFrame)
      resizeObserver.disconnect()
      window.removeEventListener("resize", updateMaxWidth)
    }
  }, [anchor, open])

  return (
    <Popover
      open={open}
      modal={false}
      triggerId={triggerId}
      onOpenChange={(nextOpen, eventDetails) => {
        if (eventDetails.reason === "trigger-press") {
          setOpen(nextOpen)
          writeTaskOverviewOpenPreference(nextOpen)
          onPanelOpenChange?.(nextOpen)
          return
        }
        eventDetails.cancel()
      }}
    >
      <PopoverTrigger
        id={triggerId}
        ref={setTriggerAnchor}
        render={
          <ConversationHeaderButton
            label={t(
              open
                ? "conversation.taskOverview.close"
                : "conversation.taskOverview.open"
            )}
          />
        }
      >
        <HeaderIcon name="overview" className="size-4" />
      </PopoverTrigger>
      <PopoverContent
        ref={panelRef}
        anchor={anchor}
        role="region"
        aria-label={t("conversation.taskOverview.title")}
        positionerClassName="z-40"
        initialFocus={false}
        align="end"
        side="bottom"
        sideOffset={8}
        style={
          !open || panelMaxWidth === null
            ? undefined
            : { maxWidth: `${panelMaxWidth}px` }
        }
        className="task-overview-card-border task-overview-card-shadow max-h-[calc(100dvh-6rem)] w-72 max-w-[calc(100vw-1rem)] gap-3 overflow-y-auto overscroll-contain rounded-card p-3 shadow-none ring-0"
      >
        <div className="flex shrink-0 flex-col gap-3 [&>section+section]:border-t [&>section+section]:border-border/70 [&>section+section]:pt-3">
          {contextPercent !== null &&
          totalTokens !== null &&
          usedTokens !== null ? (
            <section
              aria-label={t("conversation.taskOverview.context")}
              className="flex flex-col gap-2"
            >
              <Button
                type="button"
                variant="ghost"
                aria-expanded={!contextCollapsed}
                aria-label={t("conversation.taskOverview.context")}
                className="h-auto w-full min-w-0 justify-between gap-2 rounded-none px-0 py-0 text-left font-normal hover:bg-transparent aria-expanded:bg-transparent"
                onClick={() => setContextCollapsed((value) => !value)}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <ConversationAgentIcon harness={harness} />
                  <span className="text-sm leading-[var(--app-line-20)] font-medium text-foreground">
                    {t("conversation.taskOverview.context")}
                  </span>
                </span>
                <span className="flex min-w-0 items-center gap-1 text-xs text-(--app-task-overview-muted) tabular-nums">
                  {contextCollapsed ? (
                    <span className="truncate">
                      {t("conversation.taskOverview.contextCollapsedSummary", {
                        used: formatContextTokens(usedTokens),
                        total: formatContextTokens(totalTokens),
                        percent: contextPercent,
                      })}
                    </span>
                  ) : null}
                  <ChevronRightIcon
                    aria-hidden="true"
                    className={cn(
                      "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                      !contextCollapsed && "rotate-90"
                    )}
                  />
                </span>
              </Button>
              {contextCollapsed ? (
                <ConversationContextUsageBar
                  rows={contextRows}
                  usedTokens={usedTokens}
                  totalTokens={totalTokens}
                  label={t("conversation.modelContextUsagePercent", {
                    percent: contextPercent,
                  })}
                />
              ) : (
                <>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm leading-[var(--app-line-20)] font-semibold text-foreground tabular-nums">
                      {t("conversation.modelContextUsagePercent", {
                        percent: contextPercent,
                      })}
                    </span>
                    <span className="text-xs text-(--app-task-overview-muted) tabular-nums">
                      {t("conversation.taskOverview.contextUsedDetail", {
                        used: formatContextTokens(usedTokens),
                        total: formatContextTokens(totalTokens),
                      })}
                    </span>
                  </div>
                  <ConversationContextUsageBar
                    rows={contextRows}
                    usedTokens={usedTokens}
                    totalTokens={totalTokens}
                    label={t("conversation.modelContextUsagePercent", {
                      percent: contextPercent,
                    })}
                  />
                  {contextRows.length > 0 ? (
                    <ConversationContextBreakdownRows
                      rows={contextRows}
                      totalTokens={totalTokens}
                      formatTokens={formatContextTokens}
                    />
                  ) : null}
                  {untilAutoCompact !== null ? (
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-xs text-(--app-task-overview-muted)">
                        {untilAutoCompact > 0
                          ? t("conversation.taskOverview.untilAutoCompact", {
                              tokens: formatContextTokens(untilAutoCompact),
                            })
                          : t("conversation.taskOverview.readyToCompact")}
                      </span>
                      {compactButton}
                    </div>
                  ) : (
                    compactButton
                  )}
                </>
              )}
            </section>
          ) : compactButton ? (
            <section
              aria-label={t("conversation.taskOverview.context")}
              className="flex flex-col gap-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <ConversationAgentIcon harness={harness} />
                  <h3 className="text-[length:var(--app-font-13)] leading-[var(--app-line-18)] font-medium text-foreground">
                    {t("conversation.taskOverview.context")}
                  </h3>
                </span>
                {compactButton}
              </div>
            </section>
          ) : null}

          {changedFileCount !== undefined ? (
            <section
              aria-label={t("conversation.taskOverview.changes")}
              className="flex flex-col gap-1"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[length:var(--app-font-13)] leading-[var(--app-line-18)] font-medium text-foreground">
                  {t("conversation.taskOverview.changes")}
                </h3>
                <span className="inline-flex min-w-5 items-center justify-center rounded-md bg-muted px-1.5 text-xs leading-[var(--app-line-18)] font-normal text-(--app-task-overview-muted) tabular-nums">
                  {changedFileCount.toLocaleString(language)}
                </span>
              </div>
              <p className="text-xs leading-[var(--app-line-18)] text-(--app-task-overview-muted)">
                {changedFileCount > 0
                  ? t("conversation.taskOverview.changedFiles", {
                      count: changedFileCount,
                    })
                  : t("conversation.taskOverview.noChanges")}
              </p>
            </section>
          ) : null}

          {hasSubAgents ? (
            <section
              aria-label={t("conversation.taskOverview.backgroundTasks")}
              className="flex flex-col gap-1"
            >
              <h3 className="text-[length:var(--app-font-13)] leading-[var(--app-line-18)] font-medium text-foreground">
                {t("conversation.taskOverview.backgroundTasks")}
              </h3>
              <div className="flex items-center gap-2 text-[length:var(--app-font-13)] font-medium text-(--app-task-overview-muted)">
                <span className="flex min-w-0 items-center gap-1">
                  {overview.subAgents
                    .slice(0, maxVisibleSubAgentIcons)
                    .map((agent) => (
                      <SubAgentIcon
                        key={agent.id}
                        ordinal={agent.ordinal}
                        className="size-4"
                      />
                    ))}
                  {overview.subAgentCount > maxVisibleSubAgentIcons ? (
                    <span className="text-[length:var(--app-font-13)] text-(--app-task-overview-muted) tabular-nums">
                      +{overview.subAgentCount - maxVisibleSubAgentIcons}
                    </span>
                  ) : null}
                </span>
                <span className="tabular-nums">
                  {t("conversation.taskOverview.subagentsProgress", {
                    completed: overview.subAgentCompletedCount,
                    count: overview.subAgentCount,
                  })}
                </span>
              </div>
            </section>
          ) : null}

          <section
            aria-label={t("conversation.taskOverview.outputFiles")}
            className="flex flex-col gap-1"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[length:var(--app-font-13)] leading-[var(--app-line-18)] font-medium text-foreground">
                {t("conversation.taskOverview.outputFiles")}
              </h3>
              <span className="inline-flex min-w-5 items-center justify-center rounded-md bg-muted px-1.5 text-xs leading-[var(--app-line-18)] font-normal text-(--app-task-overview-muted) tabular-nums">
                {overview.outputFiles.length.toLocaleString(language)}
              </span>
            </div>
            {overview.outputFiles.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                {overview.outputFiles.map((file) => {
                  const downloading = downloadingFileId === file.id
                  const fileType = getTaskOverviewFileFormat(
                    file.name,
                    file.mime_type
                  )
                  return (
                    <Button
                      key={file.id}
                      type="button"
                      variant="ghost"
                      className="h-auto min-h-12 w-full justify-start gap-2 rounded-lg border border-border bg-(--app-activity-surface) px-2 py-1 text-left text-[length:var(--app-font-13)] hover:bg-hover"
                      aria-label={t("conversation.downloadArtifact", {
                        name: file.name,
                      })}
                      disabled={
                        !file.download_available || Boolean(downloadingFileId)
                      }
                      onClick={() => onDownload(file)}
                    >
                      <span className="flex size-6 shrink-0 items-center justify-center">
                        <TaskOverviewFileIcon
                          filename={file.name}
                          mimeType={file.mime_type}
                        />
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate leading-[var(--app-line-18)] font-medium text-foreground">
                          {file.name}
                        </span>
                        <span className="truncate text-xs leading-[var(--app-line-18)] font-normal text-(--app-task-overview-muted)">
                          {fileType && <>{fileType} · </>}
                          {formatFileSize(file.size, language)}
                        </span>
                      </span>
                      <span className="flex size-6 shrink-0 items-center justify-center rounded-md text-(--app-task-overview-icon)">
                        {downloading ? (
                          <LoaderCircleIcon
                            className="size-4 animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <DesignIcon name="download" className="size-4" />
                        )}
                      </span>
                    </Button>
                  )
                })}
              </div>
            ) : (
              <p className="text-xs leading-[var(--app-line-18)] text-(--app-task-overview-muted)">
                {t("conversation.taskOverview.noOutputFiles")}
              </p>
            )}
          </section>
          <ConversationSourcesList
            sources={sourcesState?.sources ?? []}
            loading={sourcesState?.loading}
            failed={sourcesState?.failed}
            onRetry={sourcesState?.onRetry}
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}
