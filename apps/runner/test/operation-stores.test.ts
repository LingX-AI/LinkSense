import { lstat, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it } from "vitest"

import { StartOperationStore } from "../src/start-operation.js"
import { SteerOperationStore } from "../src/steer-operation.js"
import { WorkspaceManager } from "../src/workspace/workspace-manager.js"

it("rejects invalid operation IDs before creating journal directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "linksense-operation-id-"))
  try {
    const manager = new WorkspaceManager(root)
    const ownerId = "01900000-0000-7000-8000-000000000001"
    const conversationId = "01900000-0000-7000-8000-000000000002"
    manager.bindOwner(conversationId, ownerId)
    const { taskControl } = manager.pathsFor(conversationId)
    const start = new StartOperationStore(manager)
    const steer = new SteerOperationStore(manager)

    await expect(start.createStarting(conversationId, "invalid-id")).rejects.toMatchObject({
      name: "ZodError",
    })
    await expect(start.requestInterrupt(conversationId, "invalid-id")).rejects.toMatchObject({
      name: "ZodError",
    })
    await expect(steer.createStarting({
      operationId: "invalid-id",
      conversationId,
      projectionTurnId: "01900000-0000-7000-8000-000000000003",
      ownerId,
      codexThreadId: "fixture-thread",
      expectedCodexTurnId: "fixture-turn",
      inputFingerprint: "a".repeat(64),
      baselineItemIds: [],
      preparedAt: new Date().toISOString(),
    })).rejects.toMatchObject({ name: "ZodError" })
    await expect(lstat(taskControl)).rejects.toMatchObject({ code: "ENOENT" })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
