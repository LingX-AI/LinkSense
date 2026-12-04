import { z } from "zod"

import { Desktop, events } from "@/adapters/desktop/mygo"

const id = z.string().min(1)
export const localCodexThreadId = z.uuid()

export const localCodexStatusSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ready"),
    runtimeId: id,
    minimumVersion: id,
    version: id,
    path: id.optional(),
  }),
  z.object({
    state: z.enum(["missing", "outdated", "unavailable"]),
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
const threadSchema = z.object({
  id: localCodexThreadId,
  title: z.string(),
  cwd: id,
  updatedAt: z.number().int().nonnegative(),
  status: z.enum(["notLoaded", "idle", "active", "systemError"]),
  model: id.optional(),
})
const itemSchema = z.object({
  id,
  kind: z.enum(["user", "assistant", "command", "fileChange"]),
  text: z.string().optional(),
  output: z.string().optional(),
  status: z.enum(["inProgress", "completed", "failed", "declined"]).optional(),
  cwd: z.string().optional(),
  paths: z.array(id).optional(),
})
const turnSchema = z.object({
  id,
  status: z.enum(["inProgress", "completed", "interrupted", "failed"]),
  items: z.array(itemSchema),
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
  }),
  z.object({
    ...approvalIdentity,
    kind: z.literal("fileChange"),
    paths: z.array(id).nonempty(),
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
  }),
  z.object({
    ...approvalIdentity,
    kind: z.literal("computerType"),
    target: id,
    ref: id,
    text: id,
  }),
])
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
      kind: z.literal("assistantDelta"),
      ...threadEvent,
      itemId: id,
      delta: z.string(),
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
      kind: z.literal("computerStatus"),
      ...threadEvent,
      computer: computerStatusSchema,
    }),
  ]),
})
const threadPageSchema = z.object({
  threads: z.array(threadSchema),
  nextCursor: id.optional(),
})
const turnPageSchema = z.object({
  turns: z.array(turnSchema),
  nextCursor: id.optional(),
})
const startedSchema = z.object({ thread: threadSchema, turn: turnSchema })
const artifactSchema = z.object({ name: id, text: z.string() })

export type LocalCodexStatus = z.infer<typeof localCodexStatusSchema>
export type LocalCodexThread = z.infer<typeof threadSchema>
export type LocalCodexTurn = z.infer<typeof turnSchema>
export type LocalCodexItem = z.infer<typeof itemSchema>
export type LocalCodexEvent = z.infer<typeof notificationSchema>["event"]
export type LocalCodexApproval = z.infer<typeof approvalSchema>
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
  threads: async (cursor: string) =>
    threadPageSchema.parse(await Desktop.listLocalCodexThreads(cursor)),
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
  start: async (
    workspaceId: string,
    model: string,
    effort: string,
    prompt: string
  ) =>
    startedSchema.parse(
      await Desktop.startLocalCodexTask(workspaceId, model, effort, prompt)
    ),
  continue: async (
    threadId: string,
    model: string,
    effort: string,
    prompt: string
  ) =>
    turnSchema.parse(
      await Desktop.continueLocalCodexTask(threadId, model, effort, prompt)
    ),
  interrupt: (threadId: string, turnId: string) =>
    Desktop.interruptLocalCodexTurn(threadId, turnId),
  computerStatus: async (threadId: string, signal: AbortSignal) =>
    computerStatusSchema.parse(
      await Desktop.localCodexComputerStatus.with({ signal })(threadId)
    ),
  stopComputerUse: (threadId: string, turnId: string) =>
    Desktop.stopLocalCodexComputerUse(threadId, turnId),
  respond: (threadId: string, approvalId: string, accept: boolean) =>
    Desktop.respondLocalCodexApproval(threadId, approvalId, accept),
  readArtifact: async (threadId: string, path: string, signal: AbortSignal) =>
    artifactSchema.parse(
      await Desktop.readLocalCodexArtifact.with({ signal })(threadId, path)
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
}
