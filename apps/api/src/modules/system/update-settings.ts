import { randomUUID } from "node:crypto"
import type {
  SystemUpdateSettings,
  UpdateSystemUpdateSettings,
} from "@linksense/shared"
import { z } from "zod"

import type { PrismaClient } from "../../generated/prisma/client.js"
import type { AuditContext } from "../audit/service.js"

const SYSTEM_SETTINGS_ID = "00000000-0000-4000-8000-000000000001"
const AUTO_CHECK_SETTING_KEY = "system_update_auto_check"
const INSTANCE_ID_SETTING_KEY = "system_update_instance_id"

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export class SystemUpdateSettingsService {
  constructor(private readonly prisma: PrismaClient) {}

  async read(): Promise<SystemUpdateSettings> {
    const row = await this.prisma.systemSetting.findUnique({
      where: { id: SYSTEM_SETTINGS_ID },
      select: { settingsJson: true },
    })
    return { auto_check: asObject(row?.settingsJson)[AUTO_CHECK_SETTING_KEY] !== false }
  }

  async update(
    actorId: string,
    input: UpdateSystemUpdateSettings,
    context: AuditContext,
  ): Promise<SystemUpdateSettings> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended('linksense-system-settings', 0))
      `
      const row = await tx.systemSetting.findUnique({
        where: { id: SYSTEM_SETTINGS_ID },
      })
      const merged = {
        ...asObject(row?.settingsJson),
        [AUTO_CHECK_SETTING_KEY]: input.auto_check,
      }
      await tx.systemSetting.upsert({
        where: { id: SYSTEM_SETTINGS_ID },
        create: {
          id: SYSTEM_SETTINGS_ID,
          settingsJson: merged,
          updatedBy: actorId,
        },
        update: { settingsJson: merged, updatedBy: actorId },
      })
      await tx.auditLog.create({
        data: {
          actorId,
          action: "system_update_settings_updated",
          targetType: "system_settings",
          targetId: SYSTEM_SETTINGS_ID,
          result: "success",
          metadataJson: { auto_check: input.auto_check },
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
        },
      })
      return input
    })
  }

  async instanceId(manual = false): Promise<string | null> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended('linksense-system-settings', 0))
      `
      const row = await tx.systemSetting.findUnique({
        where: { id: SYSTEM_SETTINGS_ID },
      })
      const settings = asObject(row?.settingsJson)
      // A settings change may have committed while the checker waited for Redis.
      if (!manual && settings[AUTO_CHECK_SETTING_KEY] === false) return null
      const current = z.uuidv4().safeParse(settings[INSTANCE_ID_SETTING_KEY])
      if (current.success) return current.data
      const id = randomUUID()
      await tx.systemSetting.upsert({
        where: { id: SYSTEM_SETTINGS_ID },
        create: {
          id: SYSTEM_SETTINGS_ID,
          settingsJson: { ...settings, [INSTANCE_ID_SETTING_KEY]: id },
        },
        update: {
          settingsJson: { ...settings, [INSTANCE_ID_SETTING_KEY]: id },
        },
      })
      return id
    })
  }
}
