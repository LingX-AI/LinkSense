import { z } from "zod"

import {
  setArtifactEditorState,
  type LocalArtifactEditorState,
} from "@/adapters/desktop/desktop-adapter"
import { Desktop, events } from "@/adapters/desktop/mygo"

export type { LocalArtifactEditorState }

const id = z.string().min(1)
export const localCodexThreadId = z.uuid()
export const localCodexApprovalPolicySchema = z.enum(["on-request", "never"])

export const localCodexStatusSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ready"),
    runtimeId: id,
    minimumVersion: id,
    version: id,
    path: id.optional(),
  }),
  z.object({
    state: z.enum(["missing", "outdated", "unavailable", "sandboxUnavailable"]),
    minimumVersion: id,
    version: id.optional(),
    path: id.optional(),
  }),
])
const localHistoryGrant = z
  .strictObject({
    ownerId: z.uuid(),
    expiresAt: z.iso.datetime({ offset: true }),
  })
  .nullable()
const workspaceSchema = z.object({ id, name: id }).nullish()
const localFilePathSchema = z.string().min(1).max(4096).refine((path) =>
  !/[\\\p{Cc}]/u.test(path) &&
  path.split("/").every((part) => part && part !== "." && part !== "..")
)
const localFilesSchema = z.strictObject({
  entries: z.array(z.strictObject({
    path: localFilePathSchema,
    kind: z.enum(["directory", "file"]),
  })).max(256),
  truncated: z.boolean(),
})
const localFileMatchesSchema = z.strictObject({
  matches: z.array(z.strictObject({
    path: localFilePathSchema,
    line: z.int().positive().max(256 * 1024 + 1),
    text: z.string().max(512),
  })).max(100),
  truncated: z.boolean(),
})
const threadSchema = z.object({
  id: localCodexThreadId,
  title: z.string(),
  cwd: id,
  updatedAt: z.number().int().nonnegative(),
  status: z.enum(["notLoaded", "idle", "active", "systemError"]),
  model: id.optional(),
  gitRepository: z.boolean().optional(),
  gitBranch: id.optional(),
  gitDirty: z.boolean().optional(),
})
const fileChangeSchema = z.object({
  path: id,
  kind: z.enum(["add", "delete", "update"]),
  diff: z.string().optional(),
  movePath: id.optional(),
  truncated: z.boolean().optional(),
})
const commandActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("read"), name: id, path: id }),
  z.object({ type: z.literal("listFiles"), path: id.optional() }),
  z.object({
    type: z.literal("search"),
    path: id.optional(),
    query: id.optional(),
  }),
  z.object({ type: z.literal("unknown") }),
])
const itemSchema = z.object({
  id,
  kind: z.enum(["user", "assistant", "command", "fileChange", "review"]),
  clientUserMessageId: z.uuid().optional(),
  text: z.string().optional(),
  output: z.string().optional(),
  status: z.enum(["inProgress", "completed", "failed", "declined"]).optional(),
  cwd: z.string().optional(),
  paths: z.array(id).optional(),
  changes: z.array(fileChangeSchema).optional(),
  commandActions: z.array(commandActionSchema).optional(),
  imageCount: z.number().int().nonnegative().optional(),
  truncated: z.boolean().optional(),
})
const turnSchema = z.object({
  id,
  status: z.enum(["inProgress", "completed", "interrupted", "failed"]),
  errorCode: z
    .enum([
      "contextWindow",
      "usageLimit",
      "rateLimit",
      "serverOverloaded",
      "modelNotFound",
      "unauthorized",
      "sandbox",
      "transport",
      "requestTooLarge",
      "activeTurnNotSteerable",
    ])
    .optional(),
  diff: z.string().optional(),
  truncated: z.boolean().optional(),
  items: z.array(itemSchema),
})
const planSchema = z.object({
  explanation: z.string().nullable(),
  steps: z.array(
    z.object({
      step: id,
      status: z.enum(["pending", "inProgress", "completed"]),
    })
  ),
})
const approvalIdentity = {
  id,
  threadId: localCodexThreadId,
  turnId: id,
  itemId: id,
}
const approvalSchema = z.discriminatedUnion("kind", [
  z.object({
    ...approvalIdentity,
    kind: z.literal("command"),
    cwd: z.string().optional(),
    command: id,
    reason: id.optional(),
    commandActions: z.array(commandActionSchema).optional(),
    truncated: z.boolean().optional(),
  }),
  z.object({
    ...approvalIdentity,
    kind: z.literal("fileChange"),
    paths: z.array(id).nonempty(),
    changes: z.array(fileChangeSchema).optional(),
    truncated: z.boolean().optional(),
  }),
  z.object({
    ...approvalIdentity,
    kind: z.literal("computerObserve"),
    target: id.optional(),
  }),
  z.object({
    ...approvalIdentity,
    kind: z.literal("computerClick"),
    target: id,
    ref: id,
    risk: z.literal("high").optional(),
  }),
  z.object({
    ...approvalIdentity,
    kind: z.literal("computerType"),
    target: id,
    ref: id,
    text: id,
    risk: z.literal("high").optional(),
  }),
])
const questionOptionSchema = z.strictObject({
  label: id,
  description: z.string().optional(),
})
const questionSchema = z.strictObject({
  id,
  header: id,
  question: id,
  options: z.array(questionOptionSchema).max(32).optional(),
  isOther: z.boolean(),
  isSecret: z.boolean(),
})
const questionRequestSchema = z.strictObject({
  id: z.uuid(),
  threadId: localCodexThreadId,
  turnId: id,
  itemId: id,
  isBlocking: z.boolean(),
  questions: z.array(questionSchema).min(1).max(16),
})
const questionAnswerSchema = z.strictObject({
  questionId: id,
  value: id,
  custom: z.boolean().optional(),
})
const questionAnswersSchema = z.array(questionAnswerSchema).max(16)
const computerStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("idle") }),
  z.object({ state: z.enum(["selecting", "stopped"]), turnId: id }),
  z.object({
    state: z.literal("active"),
    turnId: id,
    target: id,
    expiresAt: z.iso.datetime({ offset: true }),
  }),
  z.object({ state: z.literal("error"), turnId: id.optional(), error: id }),
])
const threadEvent = { threadId: localCodexThreadId, turnId: id }
const tokenUsageSchema = z.object({
  usedTokens: z.number().int().nonnegative(),
  contextWindow: z.number().int().positive(),
})
const notificationSchema = z.object({
  ownerId: id,
  runtimeId: id,
  event: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("runtimeClosed") }),
    z.object({
      kind: z.enum(["turnStarted", "turnCompleted"]),
      ...threadEvent,
      turn: turnSchema,
    }),
    z.object({
      kind: z.enum(["itemStarted", "itemCompleted"]),
      ...threadEvent,
      item: itemSchema,
    }),
    z.object({
      kind: z.enum(["assistantDelta", "commandOutputDelta"]),
      ...threadEvent,
      itemId: id,
      delta: z.string(),
      truncated: z.boolean().optional(),
    }),
    z.object({
      kind: z.literal("fileChangeUpdated"),
      ...threadEvent,
      itemId: id,
      changes: z.array(fileChangeSchema),
      truncated: z.boolean().optional(),
    }),
    z.object({
      kind: z.literal("turnDiffUpdated"),
      ...threadEvent,
      diff: z.string(),
      truncated: z.boolean().optional(),
    }),
    z.object({
      kind: z.literal("planUpdated"),
      ...threadEvent,
      plan: planSchema,
    }),
    z.object({
      kind: z.literal("tokenUsageUpdated"),
      ...threadEvent,
      tokenUsage: tokenUsageSchema,
    }),
    z.object({
      kind: z.literal("approvalRequested"),
      ...threadEvent,
      approval: approvalSchema,
    }),
    z.object({
      kind: z.literal("approvalResolved"),
      ...threadEvent,
      approvalId: id,
    }),
    z.object({
      kind: z.literal("questionRequested"),
      ...threadEvent,
      question: questionRequestSchema,
    }),
    z.object({
      kind: z.literal("questionResolved"),
      ...threadEvent,
      questionId: z.uuid(),
    }),
    z.object({
      kind: z.literal("computerStatus"),
      ...threadEvent,
      computer: computerStatusSchema,
    }),
  ]),
})
const statusNotificationSchema = z.object({
  ownerId: id,
  status: localCodexStatusSchema,
})
const threadPageSchema = z.object({
  threads: z.array(threadSchema),
  nextCursor: id.optional(),
})
const turnPageSchema = z.object({
  turns: z.array(turnSchema),
  nextCursor: id.optional(),
})
const submissionSchema = z.strictObject({
  state: z.enum(["accepted", "uncertain"]),
  threadId: localCodexThreadId,
  clientUserMessageId: z.uuid(),
  thread: threadSchema.optional(),
  turn: turnSchema.optional(),
})
const submissionResolutionSchema = z.strictObject({
  state: z.enum(["accepted", "pending", "notFound"]),
  threadId: localCodexThreadId,
  turnId: id.optional(),
  clientUserMessageId: z.uuid(),
})
const artifactSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("text"),
    name: id,
    text: z.string(),
    editable: z.boolean().optional(),
    relativePath: id.max(4096).refine((path) =>
      !/^[a-z]:\//iu.test(path) && !/[\\\p{Cc}]/u.test(path) &&
      path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
    ).optional(),
    revision: id.optional(),
  }),
  z.object({ state: z.literal("unsupported"), name: id }),
])
const artifactSaveSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("saved"), revision: id }),
  z.object({ state: z.enum(["conflict", "busy", "unavailable"]) }),
])
export const maxLocalImageBytes = 5 * 1024 * 1024
export const maxLocalImagesTotalBytes = 8 * 1024 * 1024
const storedLocalImageMimeTypes = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const
export const localImageMimeTypes = [
  "image/gif",
  ...storedLocalImageMimeTypes,
] as const
const imageSchema = z.strictObject({
  id: z.uuid(),
  name: id,
  mimeType: z.enum(storedLocalImageMimeTypes),
  size: z.number().int().positive().max(maxLocalImageBytes),
  width: z.number().int().positive().max(2048),
  height: z.number().int().positive().max(2048),
})

export type LocalCodexStatus = z.infer<typeof localCodexStatusSchema>
export type LocalCodexApprovalPolicy = z.infer<
  typeof localCodexApprovalPolicySchema
>
export type LocalCodexThread = z.infer<typeof threadSchema>
export type LocalCodexTurn = z.infer<typeof turnSchema>
export type LocalCodexItem = z.infer<typeof itemSchema>
export type LocalCodexImage = z.infer<typeof imageSchema>
export type LocalCodexPlan = z.infer<typeof planSchema>
export type LocalCodexFileChange = z.infer<typeof fileChangeSchema>
export type LocalCodexCommandAction = z.infer<typeof commandActionSchema>
export type LocalCodexTokenUsage = z.infer<typeof tokenUsageSchema>
export type LocalCodexEvent = z.infer<typeof notificationSchema>["event"]
export type LocalCodexApproval = z.infer<typeof approvalSchema>
export type LocalCodexQuestionRequest = z.infer<typeof questionRequestSchema>
export type LocalCodexQuestionAnswer = z.infer<typeof questionAnswerSchema>
export type LocalCodexSubmission = z.infer<typeof submissionSchema>
export type LocalCodexSubmissionResolution = z.infer<
  typeof submissionResolutionSchema
>
export type LocalCodexPendingSubmission = Pick<
  LocalCodexSubmission,
  "threadId" | "clientUserMessageId"
>
export type LocalWorkspace = NonNullable<z.infer<typeof workspaceSchema>>

export const localCodex = {
  restoreLocalHistory: async () =>
    localHistoryGrant.parse(await Desktop.restoreLocalCodexAccount()),
  status: async () =>
    localCodexStatusSchema.parse(await Desktop.localCodexStatus()),
  recheck: async () =>
    localCodexStatusSchema.parse(await Desktop.checkLocalCodex()),
  choose: async () =>
    localCodexStatusSchema.parse(await Desktop.chooseLocalCodex()),
  workspace: async () =>
    workspaceSchema.parse(await Desktop.pickLocalWorkspace()),
  threads: async (cursor: string, searchTerm: string) =>
    threadPageSchema.parse(
      await Desktop.listLocalCodexThreads(cursor, searchTerm)
    ),
  thread: async (threadId: string) => {
    const thread = threadSchema.parse(
      await Desktop.readLocalCodexThread(threadId)
    )
    if (thread.id !== threadId) throw new Error("LOCAL_CODEX_THREAD_MISMATCH")
    return thread
  },
  history: async (threadId: string, cursor: string) =>
    turnPageSchema.parse(await Desktop.readLocalCodexHistory(threadId, cursor)),
  approvals: async (threadId: string, signal: AbortSignal) =>
    z
      .array(approvalSchema)
      .parse(await Desktop.listLocalCodexApprovals.with({ signal })(threadId))
      .filter((approval) => approval.threadId === threadId),
  questions: async (threadId: string, signal: AbortSignal) =>
    z
      .array(questionRequestSchema)
      .parse(await Desktop.listLocalCodexQuestions.with({ signal })(threadId))
      .filter((request) => request.threadId === threadId),
  start: async (
    workspaceId: string,
    model: string,
    effort: string,
    prompt: string,
    clientUserMessageId: string,
    imageIds: string[],
    approvalPolicy: LocalCodexApprovalPolicy
  ) => {
    const submission = submissionSchema.parse(
      await Desktop.startLocalCodexTask(
        workspaceId,
        model,
        effort,
        prompt,
        clientUserMessageId,
        imageIds,
        approvalPolicy
      )
    )
    if (
      submission.clientUserMessageId !== clientUserMessageId ||
      (submission.state === "accepted" &&
        (!submission.thread || !submission.turn)) ||
      (submission.thread && submission.thread.id !== submission.threadId)
    )
      throw new Error("LOCAL_CODEX_THREAD_MISMATCH")
    return submission
  },
  continue: async (
    threadId: string,
    model: string,
    effort: string,
    prompt: string,
    clientUserMessageId: string,
    imageIds: string[],
    approvalPolicy: LocalCodexApprovalPolicy
  ) => {
    const submission = submissionSchema.parse(
      await Desktop.continueLocalCodexTask(
        threadId,
        model,
        effort,
        prompt,
        clientUserMessageId,
        imageIds,
        approvalPolicy
      )
    )
    if (
      submission.threadId !== threadId ||
      submission.clientUserMessageId !== clientUserMessageId
    )
      throw new Error("LOCAL_CODEX_THREAD_MISMATCH")
    return submission
  },
  steer: async (
    threadId: string,
    turnId: string,
    prompt: string,
    clientUserMessageId: string,
    imageIds: string[]
  ) => {
    const submission = submissionSchema.parse(
      await Desktop.steerLocalCodexTurn(
        threadId,
        turnId,
        prompt,
        clientUserMessageId,
        imageIds
      )
    )
    if (
      submission.threadId !== threadId ||
      submission.clientUserMessageId !== clientUserMessageId
    )
      throw new Error("LOCAL_CODEX_THREAD_MISMATCH")
    return submission
  },
  reconcileSubmission: async (
    threadId: string,
    clientUserMessageId: string
  ) => {
    const resolution = submissionResolutionSchema.parse(
      await Desktop.reconcileLocalCodexSubmission(threadId, clientUserMessageId)
    )
    if (
      resolution.threadId !== threadId ||
      resolution.clientUserMessageId !== clientUserMessageId
    )
      throw new Error("LOCAL_CODEX_THREAD_MISMATCH")
    return resolution
  },
  interrupt: (threadId: string, turnId: string) =>
    Desktop.interruptLocalCodexTurn(threadId, turnId),
  rename: (threadId: string, name: string) =>
    Desktop.renameLocalCodexThread(threadId, name),
  delete: (threadId: string) => Desktop.deleteLocalCodexThread(threadId),
  importImage: async (name: string, mimeType: string, data: string) =>
    imageSchema.parse(
      await Desktop.importLocalCodexImage(name, mimeType, data)
    ),
  removeImage: (imageId: string) => Desktop.removeLocalCodexImage(imageId),
  review: async (threadId: string, model: string) => {
    const turn = turnSchema.parse(
      await Desktop.reviewLocalCodexChanges(threadId, model)
    )
    return turn
  },
  computerStatus: async (threadId: string, signal: AbortSignal) =>
    computerStatusSchema.parse(
      await Desktop.localCodexComputerStatus.with({ signal })(threadId)
    ),
  stopComputerUse: (threadId: string, turnId: string) =>
    Desktop.stopLocalCodexComputerUse(threadId, turnId),
  respond: (threadId: string, approvalId: string, accept: boolean) =>
    Desktop.respondLocalCodexApproval(threadId, approvalId, accept),
  answerQuestions: (
    threadId: string,
    turnId: string,
    requestId: string,
    answers: LocalCodexQuestionAnswer[]
  ) =>
    Desktop.respondLocalCodexQuestions(
      threadId,
      turnId,
      requestId,
      questionAnswersSchema.parse(answers)
    ),
  readArtifact: async (threadId: string, path: string, signal: AbortSignal) =>
    artifactSchema.parse(
      await Desktop.readLocalCodexArtifact.with({ signal })(threadId, path)
    ),
  pickArtifact: async (threadId: string) =>
    z.string().max(4096).parse(await Desktop.pickLocalCodexArtifact(threadId)),
  browseFiles: async (
    threadId: string,
    directory: string,
    search: string,
    signal: AbortSignal
  ) =>
    localFilesSchema.parse(
      await Desktop.browseLocalCodexFiles.with({ signal })(threadId, directory, search)
    ),
  searchFileContents: async (threadId: string, search: string, signal: AbortSignal) =>
    localFileMatchesSchema.parse(
      await Desktop.searchLocalCodexFileContents.with({ signal })(threadId, search)
    ),
  setArtifactEditorState,
  saveArtifact: async (
    threadId: string,
    path: string,
    revision: string,
    text: string
  ) =>
    artifactSaveSchema.parse(
      await Desktop.saveLocalCodexArtifact(threadId, path, revision, text)
    ),
  revealArtifact: (threadId: string, path: string) =>
    Desktop.revealLocalCodexArtifact(threadId, path),
  subscribe: (
    receive: (notification: z.infer<typeof notificationSchema>) => void
  ) =>
    events.desktopLocalCodex.on((raw) => {
      const notification = notificationSchema.safeParse(raw)
      if (notification.success) receive(notification.data)
    }),
  subscribeStatus: (
    receive: (notification: z.infer<typeof statusNotificationSchema>) => void
  ) =>
    events.desktopLocalCodexStatus.on((raw) => {
      const notification = statusNotificationSchema.safeParse(raw)
      if (notification.success) receive(notification.data)
    }),
}
