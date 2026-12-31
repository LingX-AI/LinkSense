import { DESKTOP_HANDOFF_PAGE_SIZE, isDesktopHandoffInProgress, type DesktopHandoffSnapshot } from "@linksense/shared";

import type { DesktopHandoffDevice, Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";

export class DesktopHandoffRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async register(ownerId: string, keyHash: string, name: string): Promise<DesktopHandoffDevice> {
    const device = await this.prisma.desktopHandoffDevice.upsert({
      where: { ownerId_keyHash: { ownerId, keyHash } },
      create: { ownerId, keyHash, name },
      update: {},
    });
    if (device.revokedAt) throw new AppError("FORBIDDEN");
    return device;
  }

  async device(ownerId: string, id: string, keyHash: string): Promise<DesktopHandoffDevice> {
    const device = await this.prisma.desktopHandoffDevice.findFirst({
      where: { id, ownerId, keyHash, revokedAt: null },
    });
    if (!device) throw new AppError("NOT_FOUND");
    return device;
  }

  async revoke(ownerId: string, id: string, keyHash: string): Promise<void> {
    await this.prisma.$transaction(async (db) => {
      const { count } = await db.desktopHandoffDevice.updateMany({
        where: { ownerId, id, keyHash, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (!count) {
        const device = await db.desktopHandoffDevice.findFirst({ where: { ownerId, id, keyHash } });
        if (!device) throw new AppError("NOT_FOUND");
        return;
      }
      await db.desktopHandoffCommand.deleteMany({ where: { ownerId, deviceId: id } });
      await db.desktopHandoffTask.deleteMany({ where: { ownerId, deviceId: id } });
    });
  }

  async saveSnapshot(device: DesktopHandoffDevice, localTaskId: string, snapshot: DesktopHandoffSnapshot): Promise<string> {
    const fields = {
      title: snapshot.title,
      status: snapshot.status,
      messagesJson: snapshot.messages,
      historyTruncated: snapshot.history_truncated,
    };
    return this.withActiveDevice(device, async (db) => {
      const task = await db.desktopHandoffTask.upsert({
        where: { deviceId_localTaskId: { deviceId: device.id, localTaskId } },
        create: { ...fields, deviceId: device.id, ownerId: device.ownerId, localTaskId },
        update: fields,
        select: { id: true },
      });
      return task.id;
    });
  }

  async removeTask(device: DesktopHandoffDevice, localTaskId: string): Promise<string | null> {
    return this.withActiveDevice(device, async (db) => {
      const task = await db.desktopHandoffTask.findFirst({
        where: { ownerId: device.ownerId, deviceId: device.id, localTaskId },
        select: { id: true },
      });
      if (!task) return null;
      await db.desktopHandoffCommand.deleteMany({
        where: { ownerId: device.ownerId, deviceId: device.id, taskId: task.id },
      });
      await db.desktopHandoffTask.delete({ where: { id: task.id } });
      return task.id;
    });
  }

  async list(ownerId: string, cursor?: string) {
    const devices = await this.prisma.desktopHandoffDevice.findMany({
      where: { ownerId, revokedAt: null },
      select: { id: true, name: true },
    });
    if (!devices.length) return { devices, tasks: [] };
    const where = { ownerId, deviceId: { in: devices.map((device) => device.id) } };
    if (cursor) {
      const visible = await this.prisma.desktopHandoffTask.findFirst({ where: { ...where, id: cursor }, select: { id: true } });
      if (!visible) throw new AppError("NOT_FOUND");
    }
    const tasks = await this.prisma.desktopHandoffTask.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: DESKTOP_HANDOFF_PAGE_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, deviceId: true, title: true, status: true, updatedAt: true },
    });
    return { devices, tasks };
  }

  async task(ownerId: string, id: string) {
    const task = await this.prisma.desktopHandoffTask.findFirst({
      where: { id, ownerId },
      select: { id: true, deviceId: true, title: true, status: true, updatedAt: true },
    });
    if (!task) throw new AppError("NOT_FOUND");
    const device = await this.prisma.desktopHandoffDevice.findFirst({
      where: { id: task.deviceId, ownerId, revokedAt: null },
    });
    if (!device) throw new AppError("NOT_FOUND");
    return { task, device };
  }

  async history(ownerId: string, deviceId: string, id: string) {
    const history = await this.prisma.desktopHandoffTask.findFirst({
      where: { id, ownerId, deviceId },
      select: { messagesJson: true, historyTruncated: true },
    });
    if (!history) throw new AppError("NOT_FOUND");
    return history;
  }

  command(ownerId: string, requestId: string) {
    return this.prisma.desktopHandoffCommand.findUnique({ where: { ownerId_requestId: { ownerId, requestId } } });
  }

  async enqueue(
    device: DesktopHandoffDevice,
    taskId: string,
    input: { requestId: string; text: string; textHash: string; leaseId: string; expiresAt: Date },
  ) {
    return this.withActiveDevice(device, async (db) => {
      const task = await db.desktopHandoffTask.findFirst({
        where: { id: taskId, ownerId: device.ownerId, deviceId: device.id },
        select: { status: true },
      });
      if (!task) throw new AppError("NOT_FOUND");
      if (isDesktopHandoffInProgress(task.status)) throw new AppError("CONFLICT");
      const where = { ownerId: device.ownerId, requestId: input.requestId };
      await db.desktopHandoffCommand.createMany({
        data: { ...input, ownerId: device.ownerId, deviceId: device.id, taskId, status: "pending" },
        skipDuplicates: true,
      });
      return db.desktopHandoffCommand.findUniqueOrThrow({ where: { ownerId_requestId: where } });
    });
  }

  async pending(device: DesktopHandoffDevice, leaseId: string, now: Date) {
    return this.prisma.desktopHandoffCommand.findMany({
      where: { ownerId: device.ownerId, deviceId: device.id, leaseId, status: "pending", claimedAt: null, expiresAt: { gt: now } },
      orderBy: [{ createdAt: "asc" }, { requestId: "asc" }],
      take: 16,
    });
  }

  async claim(device: DesktopHandoffDevice, requestId: string, leaseId: string, now: Date): Promise<string | null> {
    return this.withActiveDevice(device, async (db) => {
      const where = { ownerId: device.ownerId, deviceId: device.id, requestId, leaseId, status: "pending", claimedAt: null, expiresAt: { gt: now } };
      const command = await db.desktopHandoffCommand.findFirst({ where, select: { taskId: true } });
      if (!command) return null;
      const task = await db.desktopHandoffTask.findFirst({
        where: { id: command.taskId, ownerId: device.ownerId, deviceId: device.id },
        select: { localTaskId: true, status: true },
      });
      if (!task || isDesktopHandoffInProgress(task.status)) {
        await db.desktopHandoffCommand.updateMany({ where, data: { status: "rejected", text: null } });
        return null;
      }
      const claimed = await db.desktopHandoffCommand.updateMany({ where, data: { claimedAt: now } });
      return claimed.count ? task.localTaskId : null;
    });
  }

  async acknowledge(
    device: DesktopHandoffDevice,
    requestId: string,
    outcome: "accepted" | "rejected" | "unconfirmed",
  ): Promise<void> {
    await this.withActiveDevice(device, async (db) => {
      const command = await db.desktopHandoffCommand.findFirst({
        where: { ownerId: device.ownerId, deviceId: device.id, requestId, claimedAt: { not: null } },
      });
      if (!command) throw new AppError("NOT_FOUND");
      if (command.status === outcome) return;
      if (command.status !== "pending" && command.status !== "unconfirmed") throw new AppError("CONFLICT");
      await db.desktopHandoffCommand.updateMany({
        where: { ownerId: device.ownerId, deviceId: device.id, requestId, status: { in: ["pending", "unconfirmed"] } },
        data: { status: outcome, text: null },
      });
    });
  }

  async expire(ownerId: string, deviceId: string, filter: { leaseId?: string; expiresAt?: { lte: Date }; requestId?: string }): Promise<void> {
    const where = { ownerId, deviceId, status: "pending", ...filter };
    await this.prisma.$transaction([
      this.prisma.desktopHandoffCommand.updateMany({
        where: { ...where, claimedAt: null },
        data: { status: "rejected", text: null },
      }),
      this.prisma.desktopHandoffCommand.updateMany({
        where: { ...where, claimedAt: { not: null } },
        data: { status: "unconfirmed", text: null },
      }),
    ]);
  }

  private async withActiveDevice<T>(device: DesktopHandoffDevice, work: (db: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (db) => {
      const active = await db.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "desktop_handoff_devices"
        WHERE "id" = ${device.id}::uuid AND "owner_id" = ${device.ownerId}::uuid AND "revoked_at" IS NULL
        FOR UPDATE
      `;
      if (!active.length) throw new AppError("NOT_FOUND");
      return work(db);
    });
  }
}
