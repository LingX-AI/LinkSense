import { describe, expect, it } from "vitest"

import {
  DESKTOP_REMOTE_PROMPT_MAX_BYTES,
  desktopRemoteCommandSchema,
  desktopRemoteHostConnectInputSchema,
  desktopRemoteHostSyncInputSchema,
} from "../src/desktop-remote.js"

const id = "b1b5bf0e-1128-4e55-86d7-207ee85d1234"
const host = { connection_id: id, secret: "a".repeat(43) }
const start = { id, kind: "start", model: "remote-model" }

describe("desktop remote work contract", () => {
  it("bounds prompts by UTF-8 bytes and rejects malformed or empty text", () => {
    const prompt = "🙂".repeat(DESKTOP_REMOTE_PROMPT_MAX_BYTES / 4)
    expect(desktopRemoteCommandSchema.parse({ ...start, prompt })).toMatchObject({ prompt })
    for (const invalid of [`${prompt}a`, "\ud800", "\u0000value", " \n\t "]) {
      expect(desktopRemoteCommandSchema.safeParse({ ...start, prompt: invalid }).success).toBe(false)
    }
  })

  it("accepts a bounded folder name and excludes paths and malformed grants", () => {
    const input = { ...host, platform: "windows", folder_name: "任务" }
    const longName = "🙂".repeat(120)
    expect(desktopRemoteHostConnectInputSchema.parse({ ...input, folder_name: longName }).folder_name).toBe(longName)
    for (const folder_name of [`${longName}x`, "/project", "C:\\project", "project\nother", "..", "\ud800"]) {
      expect(desktopRemoteHostConnectInputSchema.safeParse({ ...input, folder_name }).success).toBe(false)
    }
    expect(desktopRemoteHostConnectInputSchema.safeParse({ ...input, secret: "a".repeat(42) }).success).toBe(false)
  })

  it("admits only start, continue and stop and only status in the host projection", () => {
    const stop = { id, kind: "stop", thread_id: id, turn_id: "turn/1" }
    expect(desktopRemoteCommandSchema.safeParse(stop).success).toBe(true)
    expect(desktopRemoteCommandSchema.safeParse({ ...stop, turn_id: "测".repeat(86) }).success).toBe(false)
    expect(desktopRemoteCommandSchema.safeParse({ ...stop, kind: "approve" }).success).toBe(false)
    expect(desktopRemoteCommandSchema.safeParse({ ...start, prompt: "Run", cwd: "local" }).success).toBe(false)
    const task = { thread_id: id, turn_id: "turn/1", status: "running" }
    expect(desktopRemoteHostSyncInputSchema.safeParse({ ...host, task, sequence: 1 }).success).toBe(true)
    for (const field of ["output", "prompt", "path", "files", "screen"]) {
      expect(desktopRemoteHostSyncInputSchema.safeParse({
        ...host, sequence: 1, task: { ...task, [field]: "private" },
      }).success).toBe(false)
    }
  })

  it("requires a positive safe-integer host sync sequence", () => {
    const input = { ...host, task: null }
    for (const sequence of [1, Number.MAX_SAFE_INTEGER]) {
      expect(desktopRemoteHostSyncInputSchema.parse({ ...input, sequence })).toMatchObject({ sequence })
    }
    for (const sequence of [undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1"]) {
      expect(desktopRemoteHostSyncInputSchema.safeParse({ ...input, sequence }).success).toBe(false)
    }
  })
})
