import { randomUUID } from "node:crypto";
import {
  desktopHandoffMessageSchema,
  desktopHandoffReceiptSchema,
  desktopHandoffStatusSchema,
  isDesktopHandoffInProgress,
  type DesktopHandoffCommand,
  type DesktopHandoffDevice,
  type DesktopHandoffReceipt,
  type DesktopHandoffSnapshot,
  type DesktopHandoffTask,
  type DesktopHandoffTaskDetail,
} from "@linksense/shared";
import { z } from "zod";

import type { LinkSenseRedis } from "../../adapters/redis.js";
import type {
  DesktopHandoffCommand as StoredCommand,
  DesktopHandoffDevice as StoredDevice,
} from "../../generated/prisma/client.js";
import { sha256 } from "../../lib/crypto.js";
import { AppError } from "../../lib/errors.js";
import type { DesktopHandoffRepository } from "./repository.js";

const leaseTtlSeconds = 35;
const commandTtlMs = 30_000;
const presenceSignal = "presence";
const commandSignal = "command";
const taskSignal = (id: string): string => `task:${id}`;

type Device = { ownerId: string; id: string };

export function handoffChannel(device: Device): string {
  return `linksense:desktop-handoff:events:${device.ownerId}:${device.id}`;
}

export function handoffStreamSignal(signal: string, taskId?: string): boolean {
  return signal === presenceSignal || signal === (taskId ? taskSignal(taskId) : commandSignal);
}

function presenceKey(device: Device): string {
  return `linksense:desktop-handoff:presence:${device.ownerId}:${device.id}`;
}

export class DesktopHandoffService {
  constructor(
    private readonly repository: DesktopHandoffRepository,
    private readonly redis: Pick<LinkSenseRedis, "client">,
    private readonly onSignalFailure: () => void,
  ) {}

  async register(ownerId: string, key: string, name: string): Promise<DesktopHandoffDevice> {
    const device = await this.repository.register(ownerId, sha256(key), name);
    return { id: device.id, name: device.name };
  }

  device(ownerId: string, id: string, key: string): Promise<StoredDevice> {
    return this.repository.device(ownerId, id, sha256(key));
  }

  async revoke(ownerId: string, id: string, key: string): Promise<void> {
    await this.repository.revoke(ownerId, id, sha256(key));
    const device = { id, ownerId };
    await this.redis.client.del(presenceKey(device)).catch(this.onSignalFailure);
    await this.signal(device, presenceSignal);
  }

  async saveSnapshot(device: StoredDevice, taskId: string, snapshot: DesktopHandoffSnapshot): Promise<{ id: string }> {
    const id = await this.repository.saveSnapshot(device, taskId, snapshot);
    await this.signal(device, taskSignal(id));
    return { id };
  }

  async removeTask(device: StoredDevice, taskId: string): Promise<void> {
    const deletedId = await this.repository.removeTask(device, taskId);
    if (deletedId) await this.signal(device, taskSignal(deletedId));
  }

  async list(ownerId: string, cursor?: string): Promise<DesktopHandoffTask[]> {
    const { devices, tasks } = await this.repository.list(ownerId, cursor);
    const usedIds = [...new Set(tasks.map((task) => task.deviceId))];
    const leases = usedIds.length
      ? await this.redis.client.mget(...usedIds.map((id) => presenceKey({ ownerId, id }))).catch(() => {
        this.onSignalFailure();
        return [];
      })
      : [];
    const online = new Set(usedIds.filter((_, index) => leases[index] != null));
    const names = new Map(devices.map((device) => [device.id, device.name]));
    return tasks.map((task) => formatTask(task, names.get(task.deviceId) ?? "", online.has(task.deviceId)));
  }

  async detail(ownerId: string, id: string): Promise<DesktopHandoffTaskDetail> {
    const { task, device } = await this.repository.task(ownerId, id);
    const [history, online] = await Promise.all([
      this.repository.history(ownerId, device.id, id),
      this.isOnline(device),
    ]);
    return {
      ...formatTask(task, device.name, online),
      messages: z.array(desktopHandoffMessageSchema).parse(history.messagesJson),
      history_truncated: history.historyTruncated,
    };
  }

  async webSource(ownerId: string, id: string): Promise<Device & { updated: number; online: boolean }> {
    const { task, device } = await this.repository.task(ownerId, id);
    return { ownerId, id: device.id, updated: task.updatedAt.getTime(), online: await this.isOnline(device) };
  }

  async enqueue(
    ownerId: string,
    taskId: string,
    requestId: string,
    text: string,
  ): Promise<DesktopHandoffReceipt> {
    const { task, device } = await this.repository.task(ownerId, taskId);
    const hash = sha256(text);
    let command = await this.repository.command(ownerId, requestId);
    if (!command) {
      const leaseId = await this.lease(device);
      if (!leaseId || isDesktopHandoffInProgress(task.status)) throw new AppError("CONFLICT");
      command = await this.repository.enqueue(device, taskId, {
        requestId,
        text,
        textHash: hash,
        leaseId,
        expiresAt: new Date(Date.now() + commandTtlMs),
      });
    }
    if (command.taskId !== taskId || command.textHash !== hash) throw new AppError("CONFLICT");
    const receipt = await this.resolveReceipt(command);
    if (receipt.status === "pending") await this.signal(device, commandSignal);
    return receipt;
  }

  async receipt(ownerId: string, taskId: string, requestId: string): Promise<DesktopHandoffReceipt> {
    await this.repository.task(ownerId, taskId);
    const command = await this.repository.command(ownerId, requestId);
    if (!command || command.taskId !== taskId) throw new AppError("NOT_FOUND");
    return this.resolveReceipt(command);
  }

  async acknowledge(device: StoredDevice, id: string, outcome: "accepted" | "rejected" | "unconfirmed"): Promise<void> {
    await this.repository.acknowledge(device, id, outcome);
  }

  async connect(device: Device): Promise<string> {
    const leaseId = randomUUID();
    const previous = await this.redis.client.eval(`
      local previous = redis.call('GET', KEYS[1])
      redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
      return previous
    `, 1, presenceKey(device), leaseId, leaseTtlSeconds);
    await this.signal(device, presenceSignal);
    if (typeof previous === "string") {
      await this.repository.expire(device.ownerId, device.id, { leaseId: previous }).catch(this.onSignalFailure);
    }
    return leaseId;
  }

  async renew(device: Device, leaseId: string): Promise<boolean> {
    const result = await this.redis.client.eval(`
      if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
      return redis.call('EXPIRE', KEYS[1], ARGV[2])
    `, 1, presenceKey(device), leaseId, leaseTtlSeconds);
    if (result !== 1) return false;
    await this.repository.expire(device.ownerId, device.id, { expiresAt: { lte: new Date() } });
    return true;
  }

  async disconnect(device: Device, leaseId: string): Promise<void> {
    const result = await this.redis.client.eval(`
      if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
      return redis.call('DEL', KEYS[1])
    `, 1, presenceKey(device), leaseId);
    if (result === 1) await this.signal(device, presenceSignal);
    await this.repository.expire(device.ownerId, device.id, { leaseId });
  }

  async *commands(device: StoredDevice, leaseId: string): AsyncGenerator<DesktopHandoffCommand> {
    for (const row of await this.repository.pending(device, leaseId, new Date())) {
      if (row.text == null || !await this.isLeaseActive(device, leaseId)) break;
      const localTaskId = await this.repository.claim(device, row.requestId, leaseId, new Date());
      if (localTaskId && await this.isLeaseActive(device, leaseId)) {
        yield { request_id: row.requestId, task_id: localTaskId, text: row.text };
      }
    }
  }

  async isLeaseActive(device: Device, leaseId: string): Promise<boolean> {
    return await this.lease(device) === leaseId;
  }

  private async isOnline(device: Device): Promise<boolean> {
    return !!await this.lease(device).catch(() => {
      this.onSignalFailure();
      return null;
    });
  }

  private lease(device: Device): Promise<string | null> {
    return this.redis.client.get(presenceKey(device));
  }

  private async signal(device: Device, signal: string): Promise<void> {
    // Heartbeats read the durable state when a Redis notification is missed.
    await this.redis.client.publish(handoffChannel(device), signal).catch(this.onSignalFailure);
  }

  private async resolveReceipt(command: StoredCommand): Promise<DesktopHandoffReceipt> {
    let current = command;
    if (current.status === "pending") {
      const device = { id: current.deviceId, ownerId: current.ownerId };
      if (current.expiresAt.getTime() <= Date.now() || !await this.isLeaseActive(device, current.leaseId)) {
        await this.repository.expire(device.ownerId, device.id, { requestId: current.requestId });
        const updated = await this.repository.command(device.ownerId, current.requestId);
        if (!updated) throw new AppError("NOT_FOUND");
        current = updated;
      }
    }
    return desktopHandoffReceiptSchema.parse({ request_id: current.requestId, status: current.status });
  }
}

function formatTask(
  task: { id: string; title: string; status: string; updatedAt: Date },
  deviceName: string,
  online: boolean,
): DesktopHandoffTask {
  return {
    id: task.id,
    title: task.title,
    status: desktopHandoffStatusSchema.parse(task.status),
    device_name: deviceName,
    online,
    updated_at: task.updatedAt.toISOString(),
  };
}
