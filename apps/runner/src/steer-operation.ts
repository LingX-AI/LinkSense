import { randomUUID } from "node:crypto"
import { mkdir, open, readFile, readdir, rename, rm } from "node:fs/promises"
import { dirname, join } from "node:path"

import { z } from "zod"
import { aiHarnessKindSchema } from "@linksense/shared"

import { resolveChildPath } from "./workspace/filesystem.js"
import type { WorkspaceManager } from "./workspace/workspace-manager.js"

const uuid = z.uuid()
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/u)

const persistedSteerOperationSchema = z.strictObject({
  operation_id: uuid,
  conversation_id: uuid,
  projection_turn_id: uuid,
  owner_id: uuid,
  codex_thread_id: z.string().min(1),
  expected_codex_turn_id: z.string().min(1),
  input_fingerprint: fingerprint,
  baseline_item_ids: z.array(z.string().min(1)),
  prepared_at: z.iso.datetime(),
  status: z.enum(["starting", "succeeded", "failed", "uncertain"]),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  result: z
    .strictObject({ codex_turn_id: z.string().min(1) })
    .optional(),
  error_code: z
    .enum([
      "RUNNER_TURN_STEER_FAILED",
      "RUNNER_TURN_STEER_RESULT_UNCERTAIN",
    ])
    .optional(),
})

// Native alternative harness steering returns an acknowledgement for this
// projection turn, never a Codex ID.
// Keep one operation-ID namespace and leave pre-existing Codex receipts intact.
const persistedAlternativeSteerSchema = persistedSteerOperationSchema.omit({
  codex_thread_id: true, expected_codex_turn_id: true, baseline_item_ids: true,
  prepared_at: true, result: true, error_code: true,
}).extend({ harness: aiHarnessKindSchema, runtime_generation: uuid })
const persistedReceiptSchema = z.union([
  persistedSteerOperationSchema,
  persistedAlternativeSteerSchema,
])
type PersistedSteerOperation = z.infer<typeof persistedReceiptSchema>

export type SteerOperationState = {
  operationId: string
  conversationId: string
  projectionTurnId: string
  ownerId: string
  codexThreadId: string
  expectedCodexTurnId: string
  inputFingerprint: string
  baselineItemIds: string[]
  preparedAt: string
  status: "starting" | "succeeded" | "failed" | "uncertain"
  createdAt: string
  updatedAt: string
  result?: { codexTurnId: string }
  errorCode?:
    | "RUNNER_TURN_STEER_FAILED"
    | "RUNNER_TURN_STEER_RESULT_UNCERTAIN"
}

export type AlternativeSteerOperationState = Omit<SteerOperationState,
  "codexThreadId" | "expectedCodexTurnId" | "baselineItemIds" | "preparedAt" | "result"
> & {
  harness: z.infer<typeof aiHarnessKindSchema>
  runtimeGeneration: string
  result?: { turnId: string }
}
type Receipt = SteerOperationState | AlternativeSteerOperationState
type Starting<T> = Omit<T, "status" | "createdAt" | "updatedAt" | "result" | "errorCode">

export class CorruptSteerOperationError extends Error {
  constructor() {
    super("steer operation state is corrupt")
    this.name = "CorruptSteerOperationError"
  }
}

export class SteerOperationStore {
  constructor(private readonly workspaceManager: WorkspaceManager) {}

  async read(
    conversationId: string,
    operationId: string,
  ): Promise<SteerOperationState | null> {
    const state = await this.readReceipt(conversationId, operationId)
    return state && !("harness" in state) ? state : null
  }

  async readAlternative(
    conversationId: string,
    operationId: string,
  ): Promise<AlternativeSteerOperationState | null> {
    const state = await this.readReceipt(conversationId, operationId)
    return state && "harness" in state ? state : null
  }

  /**
   * Lists steer operations whose provider acknowledgement was never recorded.
   * Recovery settles these as uncertain instead of blindly replaying a steer
   * that may already have reached the model.
   */
  async listAlternativeStarting(
    conversationId: string,
  ): Promise<AlternativeSteerOperationState[]> {
    let entries: string[]
    try {
      entries = await readdir(this.operationDirectory(conversationId))
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return []
      throw error
    }
    const states: AlternativeSteerOperationState[] = []
    for (const entry of entries) {
      if (!entry.endsWith(".json") || entry.startsWith(".")) continue
      const operationId = entry.slice(0, -5)
      if (!uuid.safeParse(operationId).success) continue
      let state: AlternativeSteerOperationState | null
      try {
        state = await this.readAlternative(conversationId, operationId)
      } catch (error) {
        if (error instanceof CorruptSteerOperationError) continue
        throw error
      }
      if (state?.status === "starting") states.push(state)
    }
    return states
  }

  private async readReceipt(conversationId: string, operationId: string): Promise<Receipt | null> {
    let raw: string
    try {
      raw = await readFile(this.operationPath(conversationId, operationId), "utf8")
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return null
      throw error
    }
    try {
      const parsed = persistedReceiptSchema.parse(JSON.parse(raw))
      if (
        parsed.conversation_id !== conversationId ||
        parsed.operation_id !== operationId
      ) {
        throw new CorruptSteerOperationError()
      }
      return projectState(parsed)
    } catch (error) {
      if (error instanceof CorruptSteerOperationError) throw error
      throw new CorruptSteerOperationError()
    }
  }

  async createStarting(input: Starting<SteerOperationState>): Promise<SteerOperationState | null>
  async createStarting(input: Starting<AlternativeSteerOperationState>): Promise<AlternativeSteerOperationState | null>
  async createStarting(input: Starting<SteerOperationState> | Starting<AlternativeSteerOperationState>): Promise<Receipt | null> {
    const destination = this.operationPath(input.conversationId, input.operationId)
    const directory = dirname(destination)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const now = new Date().toISOString()
    const state: Receipt = {
      ...input,
      status: "starting",
      createdAt: now,
      updatedAt: now,
    }
    try {
      await writeExclusiveDurable(destination, serializeState(state))
      await syncDirectory(directory)
      return state
    } catch (error) {
      if (isNodeError(error) && error.code === "EEXIST") return null
      throw error
    }
  }

  async settleAlternative(
    current: AlternativeSteerOperationState,
    status: Exclude<AlternativeSteerOperationState["status"], "starting">,
  ): Promise<AlternativeSteerOperationState> {
    const next = alternativeReceipt({ ...current, status, updatedAt: new Date().toISOString() })
    await this.replace(next)
    return next
  }

  async update(
    current: SteerOperationState,
    update:
      | { status: "succeeded"; result: { codexTurnId: string } }
      | { status: "failed"; errorCode: "RUNNER_TURN_STEER_FAILED" }
      | {
          status: "uncertain"
          errorCode: "RUNNER_TURN_STEER_RESULT_UNCERTAIN"
        },
  ): Promise<SteerOperationState> {
    const next: SteerOperationState = {
      operationId: current.operationId,
      conversationId: current.conversationId,
      projectionTurnId: current.projectionTurnId,
      ownerId: current.ownerId,
      codexThreadId: current.codexThreadId,
      expectedCodexTurnId: current.expectedCodexTurnId,
      inputFingerprint: current.inputFingerprint,
      baselineItemIds: current.baselineItemIds,
      preparedAt: current.preparedAt,
      status: update.status,
      createdAt: current.createdAt,
      updatedAt: new Date().toISOString(),
      ...(update.status === "succeeded" ? { result: update.result } : {}),
      ...(update.status === "failed" || update.status === "uncertain"
        ? { errorCode: update.errorCode }
        : {}),
    }
    await this.replace(next)
    return next
  }

  private operationDirectory(conversationId: string): string {
    return join(
      this.workspaceManager.pathsFor(conversationId).taskControl,
      "steer-operations",
    )
  }

  private operationPath(conversationId: string, operationId: string): string {
    const id = uuid.parse(operationId)
    return resolveChildPath(this.operationDirectory(conversationId), `${id}.json`)
  }

  private async replace(state: Receipt): Promise<void> {
    const destination = this.operationPath(
      state.conversationId,
      state.operationId,
    )
    const directory = dirname(destination)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const temporary = join(directory, `.${randomUUID()}.tmp`)
    try {
      await writeExclusiveDurable(temporary, serializeState(state))
      await rename(temporary, destination)
      await syncDirectory(directory)
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined)
    }
  }
}

function alternativeReceipt(
  state: AlternativeSteerOperationState,
): AlternativeSteerOperationState {
  switch (state.status) {
    case "starting": return state
    case "succeeded": return { ...state, result: { turnId: state.projectionTurnId } }
    case "failed": return { ...state, errorCode: "RUNNER_TURN_STEER_FAILED" }
    case "uncertain": return { ...state, errorCode: "RUNNER_TURN_STEER_RESULT_UNCERTAIN" }
  }
}

function projectState(persisted: PersistedSteerOperation): Receipt {
  const common = {
    operationId: persisted.operation_id,
    conversationId: persisted.conversation_id,
    projectionTurnId: persisted.projection_turn_id,
    ownerId: persisted.owner_id,
    inputFingerprint: persisted.input_fingerprint,
    status: persisted.status,
    createdAt: persisted.created_at,
    updatedAt: persisted.updated_at,
  }
  if ("harness" in persisted) {
    return alternativeReceipt({
      ...common,
      harness: persisted.harness,
      runtimeGeneration: persisted.runtime_generation,
    })
  }
  return {
    ...common,
    codexThreadId: persisted.codex_thread_id,
    expectedCodexTurnId: persisted.expected_codex_turn_id,
    baselineItemIds: persisted.baseline_item_ids,
    preparedAt: persisted.prepared_at,
    ...(persisted.result
      ? { result: { codexTurnId: persisted.result.codex_turn_id } }
      : {}),
    ...(persisted.error_code ? { errorCode: persisted.error_code } : {}),
  }
}

function serializeState(state: Receipt): string {
  const common = {
    operation_id: state.operationId,
    conversation_id: state.conversationId,
    projection_turn_id: state.projectionTurnId,
    owner_id: state.ownerId,
    input_fingerprint: state.inputFingerprint,
    status: state.status,
    created_at: state.createdAt,
    updated_at: state.updatedAt,
  }
  const persisted: PersistedSteerOperation = "harness" in state ? {
    ...common, harness: state.harness, runtime_generation: state.runtimeGeneration,
  } : {
    ...common,
    codex_thread_id: state.codexThreadId,
    expected_codex_turn_id: state.expectedCodexTurnId,
    baseline_item_ids: state.baselineItemIds,
    prepared_at: state.preparedAt,
    ...(state.result
      ? { result: { codex_turn_id: state.result.codexTurnId } }
      : {}),
    ...(state.errorCode ? { error_code: state.errorCode } : {}),
  }
  return `${JSON.stringify(persisted)}\n`
}

async function writeExclusiveDurable(path: string, contents: string): Promise<void> {
  const handle = await open(path, "wx", 0o600)
  try {
    await handle.writeFile(contents, "utf8")
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, "r")
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error
}
