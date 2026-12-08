import {
  desktopRemoteCommandSchema,
  desktopRemoteStatusSchema,
  type DesktopRemoteCommand,
  type DesktopRemoteStatus,
  type desktopRemoteCommandInputSchema,
  type desktopRemoteHostConnectInputSchema,
  type desktopRemoteHostConnectionInputSchema,
  type desktopRemoteHostSyncInputSchema,
} from "@linksense/shared"
import type { Redis } from "ioredis"
import type { z } from "zod"

import { decryptJson, encryptJson, hmacSha256, sha256 } from "../../lib/crypto.js"
import { AppError } from "../../lib/errors.js"

const leaseMs = 50_000
const pendingMs = 20_000
const processingMs = 45_000
// Match the host's per-connection replay guard.
const dedupLimit = 1024

// The two keys share a hash slot. Prompts expire independently and leave Redis at claim.
const transition = `
local leaseKey, pendingKey = KEYS[1], KEYS[2]
local operation, input = ARGV[1], cjson.decode(ARGV[2])
local raw = redis.call("HGET", leaseKey, "state")
local lease = raw and cjson.decode(raw)

local function saveLease()
  redis.call("HSET", leaseKey, "state", cjson.encode(lease))
  redis.call("PEXPIRE", leaseKey, ${leaseMs})
end

if operation == "connect" then
  if lease then
    if lease.connection.id ~= input.connection_id or lease.secret_hash ~= input.secret_hash then
      return "CONFLICT"
    end
    redis.call("PEXPIRE", leaseKey, ${leaseMs})
  else
    redis.call("DEL", pendingKey)
    lease = {
      connection = { id = input.connection_id, platform = input.platform, folder_name = input.folder_name },
      secret_hash = input.secret_hash,
      task = cjson.null,
    }
    saveLease()
  end
  return "OK"
end

if operation == "sync" or operation == "disconnect" then
  if not lease or lease.connection.id ~= input.connection_id or lease.secret_hash ~= input.secret_hash then
    return "FORBIDDEN"
  end
  if operation == "disconnect" then
    redis.call("DEL", leaseKey, pendingKey)
    return "OK"
  end
  if tonumber(input.sequence) <= tonumber(lease.sync_sequence or "0") then
    return ""
  end
  lease.sync_sequence = input.sequence
end

if not lease then
  if operation ~= "status" then return "CONFLICT" end
  return '{"connection":null,"task":null,"request":null}'
end

local now = redis.call("TIME")
local nowMs = tonumber(now[1]) * 1000 + math.floor(tonumber(now[2]) / 1000)
local request = lease.request
local function finish(status)
  request.status = status
  request.target = nil
  request.deadline = nil
end

if request then
  if request.status == "pending" and redis.call("EXISTS", pendingKey) == 0 then
    finish("failed")
  elseif request.status == "processing" and request.deadline <= nowMs then
    finish("unknown")
  end
end

local function publicStatus()
  return cjson.encode({
    connection = lease.connection,
    task = lease.task,
    request = request and { id = request.id, status = request.status } or cjson.null,
  })
end

local function allowed(command)
  local task = lease.task
  local active = task ~= cjson.null and (task.status == "running" or task.status == "waiting")
  if command.kind == "start" then return not active end
  if task == cjson.null or command.thread_id ~= task.thread_id then return false end
  if command.kind == "continue" then return not active end
  return command.kind == "stop" and active and command.turn_id == task.turn_id
end

if operation == "status" then return publicStatus() end

if operation == "enqueue" then
  if lease.connection.id ~= input.connection_id then return "CONFLICT" end
  if request and request.id == input.id then
    if request.fingerprint ~= input.fingerprint then return "CONFLICT" end
    return publicStatus()
  end
  if (request and (request.status == "pending" or request.status == "processing")) or not allowed(input.target) then
    return "CONFLICT"
  end
  if redis.call("HEXISTS", leaseKey, input.id) == 1 or redis.call("HLEN", leaseKey) - 1 >= ${dedupLimit} then
    return "CONFLICT"
  end
  redis.call("HSET", leaseKey, input.id, "1")
  request = { id = input.id, status = "pending", fingerprint = input.fingerprint, target = input.target }
  lease.request = request
  redis.call("SET", pendingKey, input.encrypted, "PX", ${pendingMs})
  redis.call("HSET", leaseKey, "state", cjson.encode(lease))
  return publicStatus()
end

lease.task = input.task
if input.result and request and request.id == input.result.id then
  if request.status == "processing" or (request.status == "unknown" and input.result.status ~= "unknown") then
    finish(input.result.status)
  end
end
local command = ""
if request and request.status == "pending" then
  local encrypted = redis.call("GETDEL", pendingKey)
  if encrypted and allowed(request.target) then
    request.status = "processing"
    request.target = nil
    request.deadline = nowMs + ${processingMs}
    command = encrypted
  else
    finish("failed")
  end
end
saveLease()
return command
`

type HostConnection = z.infer<typeof desktopRemoteHostConnectionInputSchema>
type HostConnect = z.infer<typeof desktopRemoteHostConnectInputSchema>
type HostSync = z.infer<typeof desktopRemoteHostSyncInputSchema>

export class RedisDesktopRemoteStore {
  constructor(
    private readonly redis: Redis,
    private readonly masterKey: string,
    private readonly keyId: string,
  ) {}

  async status(scope: string): Promise<DesktopRemoteStatus> {
    return this.parseStatus(await this.run(scope, "status", {}))
  }

  async connect(scope: string, { secret, ...connection }: HostConnect): Promise<void> {
    await this.run(scope, "connect", { ...connection, secret_hash: sha256(secret) })
  }

  async enqueue(scope: string, { connection_id, command }: z.infer<typeof desktopRemoteCommandInputSchema>): Promise<DesktopRemoteStatus> {
    const target = command.kind === "start" ? { kind: command.kind } : {
      kind: command.kind,
      thread_id: command.thread_id,
      ...(command.kind === "stop" ? { turn_id: command.turn_id } : {}),
    }
    const response = await this.run(scope, "enqueue", {
      connection_id,
      id: command.id,
      target,
      fingerprint: hmacSha256(this.masterKey, `desktop-remote:${scope}:${connection_id}:`, JSON.stringify(command)),
      encrypted: encryptJson(command, this.masterKey, this.keyId, `${scope}:${connection_id}`),
    })
    return this.parseStatus(response)
  }

  async sync(scope: string, { secret, sequence, ...input }: HostSync): Promise<DesktopRemoteCommand | null> {
    const encrypted = await this.run(scope, "sync", {
      ...input,
      // Preserve the full safe-integer range across Lua cjson writes.
      sequence: String(sequence),
      secret_hash: sha256(secret),
    })
    if (!encrypted) return null
    try {
      return desktopRemoteCommandSchema.parse(
        decryptJson(encrypted, this.masterKey, this.keyId, `${scope}:${input.connection_id}`),
      )
    } catch {
      throw new AppError("RUNNER_UNAVAILABLE")
    }
  }

  async disconnect(scope: string, { secret, ...connection }: HostConnection): Promise<void> {
    await this.run(scope, "disconnect", { ...connection, secret_hash: sha256(secret) })
  }

  private parseStatus(raw: string): DesktopRemoteStatus {
    try {
      return desktopRemoteStatusSchema.parse(JSON.parse(raw))
    } catch {
      throw new AppError("RUNNER_UNAVAILABLE")
    }
  }

  private async run(
    scope: string,
    operation: "status" | "connect" | "enqueue" | "sync" | "disconnect",
    input: object,
  ): Promise<string> {
    const key = `linksense:desktop-remote:{${scope}}`
    let result: unknown
    try {
      result = await this.redis.eval(transition, 2, `${key}:lease`, `${key}:pending`, operation, JSON.stringify(input))
    } catch {
      throw new AppError("RUNNER_UNAVAILABLE")
    }
    if (result === "FORBIDDEN" || result === "CONFLICT") throw new AppError(result)
    if (typeof result !== "string") throw new AppError("RUNNER_UNAVAILABLE")
    return result
  }
}
