import {
  browserUseToolName,
  coreMcpServerKey,
  legacyLocalBrowserToolName,
  type ArtifactFailureReason,
  type HarnessToolActivity,
} from "@linksense/shared"
import type { TFunction } from "i18next"

import type { NativeCodexItem } from "@/api/contracts"
import { isSkillDefinitionReadAction } from "@/features/conversations/native-activity-icon-kind"
import { isAutomationToolItem } from "@/features/conversations/automation-tool-activity"

export type NativeLifecycleMethod = "item/started" | "item/completed"

// These display-only items must never be emitted as native events.
export type ActivityDisplayItem =
  | NativeCodexItem
  | { type: "toolCall"; id: string }
  | { type: "capabilityUse"; id: string; name: string }

type ToolResultNotice = {
  category: HarnessToolActivity | "workspace"
  state: "stopped" | "failed" | "denied" | "ended" | "registered" | "recovered"
  failure?: ArtifactFailureReason
  displayName?: string
}

export type NativeActivityDetailRow =
  | {
      labelKey: string
      kind: "toolResult"
      result: ToolResultNotice
      target?: string
    }
  | {
      labelKey: string
      kind: "text"
      value: string
      code?: boolean
    }
  | {
      labelKey: string
      kind: "translation"
      valueKey: string
      fallback: string
    }
  | {
      labelKey: string
      kind: "duration"
      value: number
    }

export type NativeActivitySummaryPart = {
  key: string
  values: Record<string, string | number>
}

type NativeFileChange = {
  kind: string
  path?: string
  artifactId?: string
}

export type NativeActivityViewModel = {
  result?: ToolResultNotice
  group?: readonly NativeToolActivity[]
  commandActivity?: NativeToolActivity
  viewedImage?: { fileId?: string }
  summary: string | null
  summaryKey: string | null
  summaryValues: Record<string, string | number>
  summaryParts: NativeActivitySummaryPart[]
  status: string | null
  commands: string[]
  fileChanges: NativeFileChange[]
  searchQueries: string[]
  detailRows: NativeActivityDetailRow[]
  expandable: boolean
}

export function translateNativeActivitySummary(
  model: NativeActivityViewModel,
  t: TFunction
): string | null {
  if (model.result && model.result.state !== "ended") {
    return translateToolResult(model.result, t)
  }
  if (model.summaryParts.length > 0) {
    return model.summaryParts
      .map((part) => t(part.key, part.values))
      .join(t("conversation.nativeActivities.summary.separator"))
  }
  return model.summaryKey
    ? t(model.summaryKey, model.summaryValues)
    : model.summary
}

export function translateToolResult(result: ToolResultNotice, t: TFunction, target?: string): string {
  const delivery = result.failure ??
    (result.state === "registered" || result.state === "recovered"
      ? result.state
      : result.category === "artifact" && result.state === "failed" ? "registration" : undefined)
  if (delivery) {
    const status = t(`conversation.harnessTools.delivery.${delivery}`)
    return result.displayName ? t("conversation.harnessTools.single", { tool: result.displayName, status }) : status
  }
  return t("conversation.harnessTools.single", {
    tool: target ?? t(`conversation.harnessTools.${result.category}`),
    status: t(`conversation.harnessTools.${result.state}`),
  })
}

/** Reuse the already-redacted detail model for a compact tool preview. */
export function getNativeActivityPreview(
  model: NativeActivityViewModel,
  label: string
): string | null {
  if (model.group) {
    return joinedNativeValues(
      model.group.map((activity) =>
        getNativeActivityPreview(
          buildNativeActivityViewModel(activity.item, activity.method, activity),
          label
        )
      )
    )
  }
  return joinedNativeValues(
    [
      ...model.commands,
      ...model.fileChanges.map((change) => change.path),
      ...model.searchQueries,
      ...model.detailRows.flatMap((row) =>
        row.kind === "text" &&
        row.labelKey !== "conversation.nativeActivityDetails.fields.plugin"
          ? [row.value]
          : []
      ),
    ]
      .map((value) => value?.replace(/\s+/gu, " ").trim())
      .filter((value) => value && !label.includes(value))
  )
}

export type NativeCommandActivity = {
  item: ActivityDisplayItem
  stopped?: boolean
  result?: ToolResultNotice
  method: NativeLifecycleMethod
  artifactIdsByChange?: Readonly<Record<string, string>>
}

export type NativeToolActivity = NativeCommandActivity

export function isKnowledgeSearchNativeItem(item: ActivityDisplayItem): boolean {
  return (
    item.type === "mcpToolCall" &&
    item.server === coreMcpServerKey &&
    item.tool === "search_knowledge_base"
  )
}

export function isImageGenerationNativeItem(item: ActivityDisplayItem): boolean {
  return (
    item.type === "mcpToolCall" &&
    item.server === coreMcpServerKey &&
    item.tool === "generate_image"
  )
}

// A stable order keeps the header from jumping as calls finish.
const summaryCategories = [
  "loadedTools",
  "calledTools",
  "editedFiles",
  "readFiles",
  "searchFiles",
  "listFiles",
  "commands",
  "webSearch",
  "imageViews",
] as const

type SummaryCategory = (typeof summaryCategories)[number]

function nonempty(values: Array<string | null | undefined>) {
  return values
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value))
}

function uniqueNonempty(values: Array<string | null | undefined>) {
  return [...new Set(nonempty(values))]
}

function joinedNativeValues(values: Array<string | null | undefined>) {
  const normalized = uniqueNonempty(values)
  return normalized.length > 0 ? normalized.join(" · ") : null
}

function firstNativeValue(values: Array<string | null | undefined>) {
  return uniqueNonempty(values)[0] ?? null
}

function durationRow(durationMs: number | null | undefined) {
  return durationMs === null || durationMs === undefined
    ? []
    : ([
        {
          labelKey: "conversation.nativeActivityDetails.fields.duration",
          kind: "duration",
          value: durationMs,
        },
      ] satisfies NativeActivityDetailRow[])
}

function normalizeNativeFileChanges(
  item: Extract<NativeCodexItem, { type: "fileChange" }>,
  artifactIdsByChange?: Readonly<Record<string, string>>
) {
  return [
    ...new Map(
      (item.changes ?? []).map((change, index) => {
        const path = change.path?.trim()
        const artifactId = change.kind.type === "add" && item.status === "completed"
          ? artifactIdsByChange?.[index]
          : undefined
        const normalized = {
          kind: change.kind.type,
          ...(path ? { path } : {}),
          ...(artifactId ? { artifactId } : {}),
        }
        const key = path
          ? path.replaceAll("\\", "/")
          : `${item.id}\u0000${index}`
        return [key, normalized] as const
      })
    ).values(),
  ]
}

function buildNativeToolSummaryParts(
  activities: readonly NativeToolActivity[]
) {
  const counts = new Map<SummaryCategory, { completed: number; running: number }>()
  const editedFiles = new Map<string, boolean>()
  const capabilities = new Set<string>()
  const dynamicTools = new Set<string>()
  function count(category: SummaryCategory, running: boolean) {
    const totals = counts.get(category) ?? { completed: 0, running: 0 }
    totals[running ? "running" : "completed"] += 1
    counts.set(category, totals)
  }

  for (const { item, method } of activities) {
    const running = method === "item/started"
    switch (item.type) {
      case "capabilityUse":
        capabilities.add(item.name)
        break
      case "commandExecution":
        if (!item.commandActions.length) count("commands", running)
        for (const action of item.commandActions) {
          if (isSkillDefinitionReadAction(action)) count("loadedTools", running)
          else if (action.type === "read") count("readFiles", running)
          else if (action.type === "search") count("searchFiles", running)
          else if (action.type === "listFiles") count("listFiles", running)
          else count("commands", running)
        }
        break
      case "mcpToolCall":
        count(item.server === "node_repl" ? "commands" : "calledTools", running)
        break
      case "toolCall":
        count("calledTools", running)
        break
      case "fileChange":
        for (const [index, change] of normalizeNativeFileChanges(item).entries()) {
          const key =
            change.path?.replaceAll("\\", "/") ?? `${item.id}\u0000${index}`
          editedFiles.set(key, running || !!editedFiles.get(key))
        }
        break
      case "webSearch":
        count("webSearch", running)
        break
      case "imageView":
        count("imageViews", running)
        break
      case "dynamicToolCall": {
        const name = joinedNativeValues([item.namespace, item.tool])
        if (name) dynamicTools.add(name)
        break
      }
    }
  }
  for (const running of editedFiles.values()) count("editedFiles", running)

  const parts: NativeActivitySummaryPart[] = Array.from(capabilities, (name) => ({
    key: "conversation.nativeActivities.summary.usedCapability",
    values: { name },
  }))
  for (const category of summaryCategories) {
    const totals = counts.get(category)
    if (!totals) continue
    for (const state of ["completed", "running"] as const) {
      const count = totals[state]
      if (!count) continue
      const placement =
        state === "running" ? "running" : parts.length ? "following" : "leading"
      const key = `conversation.nativeActivities.summary.${category}.${placement}_${count === 1 ? "one" : "other"}`
      parts.push({ key, values: { count } })
    }
  }
  for (const tool of dynamicTools) {
    parts.push({
      key: "conversation.nativeActivities.summary.dynamicTool",
      values: { tool },
    })
  }
  return parts
}

export function buildNativeActivityViewModel(
  item: ActivityDisplayItem,
  method: NativeLifecycleMethod,
  options: { result?: ToolResultNotice; stopped?: boolean; artifactIdsByChange?: Readonly<Record<string, string>> } = {}
): NativeActivityViewModel {
  let summary: string | null = null
  let summaryKey: string | null = null
  let summaryValues: Record<string, string | number> = {}
  let summaryParts: NativeActivitySummaryPart[] = []
  let commands: string[] = []
  let fileChanges: NativeFileChange[] = []
  let searchQueries: string[] = []
  const detailRows: NativeActivityDetailRow[] = []

  if (item.type === "commandExecution") {
    const actionCommands = nonempty(
      item.commandActions?.map((action) => action.command) ?? []
    )
    commands = actionCommands.length
      ? actionCommands
      : uniqueNonempty([item.command])
    // File tools may supply a path or a search expression without having
    // executed a shell command. Use the native detail rows for those values.
    if (!commands.length) {
      for (const action of item.commandActions) {
        if ("path" in action && action.path) {
          detailRows.push({ kind: "text", labelKey: "conversation.nativeActivityDetails.fields.path", value: action.path, code: true })
        }
        if (action.type === "search" && action.query) {
          detailRows.push({ kind: "text", labelKey: "conversation.nativeActivityDetails.fields.pattern", value: action.query, code: true })
        }
      }
    }
  }

  if (
    item.type === "commandExecution" ||
    item.type === "toolCall" ||
    item.type === "capabilityUse" ||
    item.type === "imageView"
  ) {
    summaryParts = buildNativeToolSummaryParts([{ item, method }])
  }

  if (item.type === "fileChange") {
    fileChanges = normalizeNativeFileChanges(
      item,
      method === "item/completed" ? options.artifactIdsByChange : undefined
    )
    if (fileChanges.length > 0) {
      summaryKey =
        method === "item/started"
          ? "conversation.nativeActivities.fileChangeRunning"
          : "conversation.nativeActivities.fileChangeCompleted"
      summaryValues = { count: fileChanges.length }
    } else {
      summaryKey =
        method === "item/started"
          ? "conversation.nativeActivities.fileChangeRunningGeneric"
          : "conversation.nativeActivities.fileChangeCompletedGeneric"
    }
  }

  if (item.type === "mcpToolCall") {
    if (
      item.server === coreMcpServerKey &&
      (item.tool === browserUseToolName ||
        item.tool === legacyLocalBrowserToolName)
    ) {
      summaryKey =
        method === "item/started"
          ? "browserUse.activityRunning"
          : "browserUse.activityFinished"
      detailRows.push(...durationRow(item.durationMs))
    } else if (isAutomationToolItem(item)) {
      summaryKey =
        item.status === "failed"
          ? "conversation.nativeActivities.automationFailed"
          : method === "item/started"
            ? "conversation.nativeActivities.automationRunning"
            : "conversation.nativeActivities.automationFinished"
      detailRows.push(...durationRow(item.durationMs))
    } else if (isKnowledgeSearchNativeItem(item)) {
      summaryKey =
        method === "item/started"
          ? "conversation.nativeActivities.knowledgeSearchRunning"
          : item.failureCode === "KNOWLEDGE_NO_AVAILABLE_BASES"
            ? "conversation.nativeActivities.knowledgeSearchNoAvailableBases"
            : item.status === "failed"
              ? "conversation.nativeActivities.knowledgeSearchFailed"
              : "conversation.nativeActivities.knowledgeSearchCompleted"
    } else if (isImageGenerationNativeItem(item)) {
      summaryKey =
        item.status === "failed" || item.imageGenerationFailureCode
          ? "conversation.imageGeneration.failed"
          : item.status === "inProgress" && options.stopped
            ? "conversation.imageGeneration.stopped"
            : method === "item/started"
              ? "conversation.nativeActivities.imageGenerationRunning"
              : item.generatedImageFileIds?.length
                ? "conversation.nativeActivities.imageGenerationCompleted"
                : "conversation.nativeActivities.imageGenerationFinished"
      detailRows.push(...durationRow(item.durationMs))
    } else {
      summary = joinedNativeValues([item.server, item.tool])
      if (item.server) {
        detailRows.push({
          labelKey: "conversation.nativeActivityDetails.fields.server",
          kind: "text",
          value: item.server,
          code: true,
        })
      }
      if (item.tool) {
        detailRows.push({
          labelKey: "conversation.nativeActivityDetails.fields.tool",
          kind: "text",
          value: item.tool,
          code: true,
        })
      }
      if (item.pluginId) {
        detailRows.push({
          labelKey: "conversation.nativeActivityDetails.fields.plugin",
          kind: "text",
          value: item.pluginId,
          code: true,
        })
      }
      detailRows.push(...durationRow(item.durationMs))
    }
  }

  if (item.type === "dynamicToolCall") {
    summary = joinedNativeValues([item.namespace, item.tool])
    if (item.namespace) {
      detailRows.push({
        labelKey: "conversation.nativeActivityDetails.fields.namespace",
        kind: "text",
        value: item.namespace,
        code: true,
      })
    }
    if (item.tool) {
      detailRows.push({
        labelKey: "conversation.nativeActivityDetails.fields.tool",
        kind: "text",
        value: item.tool,
        code: true,
      })
    }
    if (item.success !== null && item.success !== undefined) {
      detailRows.push({
        labelKey: "conversation.nativeActivityDetails.fields.result",
        kind: "translation",
        valueKey: item.success
          ? "conversation.nativeActivityDetails.values.succeeded"
          : "conversation.nativeActivityDetails.values.failed",
        fallback: String(item.success),
      })
    }
    detailRows.push(...durationRow(item.durationMs))
  }

  if (item.type === "webSearch") {
    const searchAction = item.action?.type === "search" ? item.action : null
    searchQueries = uniqueNonempty([
      item.query,
      searchAction?.query,
      ...(searchAction?.queries ?? []),
    ])
    summary = firstNativeValue([
      searchQueries[0],
      item.action && "url" in item.action ? item.action.url : undefined,
      item.action?.type === "findInPage" ? item.action.pattern : undefined,
      item.action?.type,
    ])
    if (!summary || summary === "other") {
      summary = null
      summaryKey =
        method === "item/started"
          ? "conversation.nativeActivities.webSearchRunning"
          : "conversation.nativeActivities.webSearchCompleted"
    }
    if (item.action?.type) {
      detailRows.push({
        labelKey: "conversation.nativeActivityDetails.fields.action",
        kind: "translation",
        valueKey: `conversation.nativeActivityDetails.actions.${item.action.type}`,
        fallback: item.action.type,
      })
    }
    if (item.action && "url" in item.action && item.action.url) {
      detailRows.push({
        labelKey: "conversation.nativeActivityDetails.fields.url",
        kind: "text",
        value: item.action.url,
        code: true,
      })
    }
    if (item.action?.type === "findInPage" && item.action.pattern) {
      detailRows.push({
        labelKey: "conversation.nativeActivityDetails.fields.pattern",
        kind: "text",
        value: item.action.pattern,
        code: true,
      })
    }
  }

  // A viewed image is previewed by file ID only. Its workspace path must
  // not appear in the live summary, result label or expanded details.
  const viewedImage =
    item.type === "imageView" && (item.fileId || method === "item/completed")
      ? { fileId: item.fileId }
      : undefined

  if (item.type === "reasoning") {
    summary = joinedNativeValues(item.summary ?? [])
  }

  if (item.type === "plan") {
    summary = joinedNativeValues([item.text])
  }

  if (item.type === "collabAgentToolCall") {
    summaryKey =
      method === "item/started"
        ? "conversation.nativeActivities.collabAgentRunning"
        : "conversation.nativeActivities.collabAgentCompleted"
  }

  if (item.type === "subAgentActivity") {
    summaryKey =
      item.kind === "started"
        ? "conversation.nativeActivities.subAgentStarted"
        : item.kind === "interacted"
          ? "conversation.nativeActivities.subAgentUpdated"
          : item.kind === "completed"
            ? "conversation.nativeActivities.subAgentCompleted"
            : "conversation.nativeActivities.subAgentInterrupted"
  }

  if (item.type === "sleep") {
    summary = `${item.durationMs} ms`
  }

  if (item.type === "imageGeneration") {
    summaryKey =
      method === "item/started"
        ? "conversation.nativeActivities.imageGenerationRunning"
        : "conversation.nativeActivities.imageGenerationCompleted"
    if (item.revisedPrompt) {
      detailRows.push({
        labelKey: "conversation.nativeActivityDetails.fields.prompt",
        kind: "text",
        value: item.revisedPrompt,
      })
    }
    if (item.savedPath) {
      detailRows.push({
        labelKey: "conversation.nativeActivityDetails.fields.path",
        kind: "text",
        value: item.savedPath,
        code: true,
      })
    }
  }

  if (item.type === "enteredReviewMode" || item.type === "exitedReviewMode") {
    summaryKey =
      item.type === "enteredReviewMode"
        ? "conversation.nativeActivities.enteredReviewMode"
        : "conversation.nativeActivities.exitedReviewMode"
    if (item.review) {
      detailRows.push({
        labelKey: "conversation.nativeActivityDetails.fields.review",
        kind: "text",
        value: item.review,
      })
    }
  }

  if (item.type === "contextCompaction") {
    summaryKey =
      method === "item/completed"
        ? "conversation.nativeActivities.contextCompactionCompleted"
        : options.stopped
          ? "conversation.nativeActivities.contextCompactionIncomplete"
          : "conversation.nativeActivities.contextCompactionRunning"
  }

  if (options.result) {
    const target = commands[0] ?? fileChanges[0]?.path ?? searchQueries[0] ??
      detailRows.find((row) => row.kind === "text")?.value
    detailRows.push({ kind: "toolResult", labelKey: "conversation.nativeActivityDetails.fields.result", result: options.result, target })
  }
  return {
    ...(options.result ? { result: options.result } : {}),
    commandActivity: commands.length
      ? { item, method, result: options.result }
      : undefined,
    viewedImage,
    summary,
    summaryKey,
    summaryValues,
    summaryParts,
    status:
      "status" in item && typeof item.status === "string" ? item.status : null,
    commands,
    fileChanges,
    searchQueries,
    detailRows,
    expandable: Boolean(
      commands.length ||
      fileChanges.length ||
      searchQueries.length ||
      detailRows.length ||
      viewedImage
    ),
  }
}

export function buildNativeCommandGroupViewModel(
  activities: NativeCommandActivity[]
): NativeActivityViewModel {
  return buildNativeToolGroupViewModel(activities)
}

export function buildNativeToolGroupViewModel(
  activities: NativeToolActivity[]
): NativeActivityViewModel {
  const first = activities[0]
  if (activities.length === 1 && first) {
    const model = buildNativeActivityViewModel(first.item, first.method, first)
    if (!model.summaryParts.length) {
      model.summaryParts = buildNativeToolSummaryParts(activities)
    }
    return model
  }

  // Keep the calls intact. The disclosure builds the redacted rows lazily,
  // so a status or preview cannot become detached from its own call.
  const running = activities.some(
    (activity) => activity.method === "item/started"
  )

  return {
    group: activities,
    summary: null,
    summaryKey: null,
    summaryValues: {},
    summaryParts: buildNativeToolSummaryParts(activities),
    status: running ? "running" : "completed",
    commands: [],
    fileChanges: [],
    searchQueries: [],
    detailRows: [],
    expandable: activities.some(
      ({ item, method }) =>
        item.type !== "imageView" || item.fileId || method === "item/completed"
    ),
  }
}

function groupResult(activity: NativeToolActivity): ToolResultNotice | undefined {
  if (activity.result) return activity.result
  const { item, method } = activity
  if (method !== "item/completed" || !("status" in item)) return
  const category =
    item.type === "commandExecution"
      ? "command"
      : item.type === "fileChange"
        ? "write"
        : "other"
  if (item.status === "declined") return { category, state: "denied" }
  if (item.status === "inProgress") return { category, state: "stopped" }
  if (
    item.status === "failed" ||
    (item.type === "commandExecution" &&
      item.exitCode != null &&
      item.exitCode !== 0)
  ) {
    return { category, state: "failed" }
  }
}

export function buildNativeToolGroupDetails(
  source: NativeActivityViewModel
): Array<{ activity: NativeToolActivity; model: NativeActivityViewModel }> {
  if (source.commandActivity) {
    const activity = source.commandActivity
    return [{ activity, model: { ...source, result: groupResult(activity) } }]
  }
  if (!source.group) return []

  // Keep the latest edit to each path at its original position, retaining
  // distinct registered artifacts even when their display paths match.
  const lastChange = new Map<string, NativeFileChange>()
  const rows = source.group.map((activity) => {
    const { item, method } = activity
    const model = buildNativeActivityViewModel(item, method, {
      ...activity,
      result: groupResult(activity),
    })
    for (const change of model.fileChanges) {
      const key = change.artifactId
        ? `\0${change.artifactId}`
        : change.path?.replaceAll("\\", "/")
      if (key) lastChange.set(key, change)
    }
    return { activity, model }
  })
  const kept = new Set(lastChange.values())
  return rows.flatMap(({ activity, model }) => {
    if (!model.fileChanges.length) return [{ activity, model }]
    const fileChanges = model.fileChanges.filter(
      (change) => !change.path || kept.has(change)
    )
    if (!fileChanges.length && !model.result) return []
    return [{ activity, model: { ...model, fileChanges } }]
  })
}
