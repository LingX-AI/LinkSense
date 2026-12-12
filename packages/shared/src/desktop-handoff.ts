import { z } from "zod";

export const DESKTOP_HANDOFF_PATH = "/api/v1/desktop/handoff";
export const DESKTOP_HANDOFF_PAGE_SIZE = 100;
export const DESKTOP_HANDOFF_KEY_HEADER = "x-linksense-device-key";

export const desktopHandoffDeviceKeySchema = z.string().regex(/^[a-f0-9]{64}$/u);
export const desktopHandoffTaskKeySchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u);
export const desktopHandoffRegisterSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
});
export const desktopHandoffDeviceSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().max(120),
});

export const desktopHandoffStatusSchema = z.enum([
  "idle", "running", "waiting_for_approval", "completed", "interrupted", "failed",
]);
export const desktopHandoffMessageSchema = z.strictObject({
  id: desktopHandoffTaskKeySchema,
  role: z.enum(["user", "assistant"]),
  text: z.string().min(1).max(64_000),
});
export const desktopHandoffSnapshotSchema = z.strictObject({
  title: z.string().trim().min(1).max(240),
  status: desktopHandoffStatusSchema,
  messages: z.array(desktopHandoffMessageSchema).max(60),
  history_truncated: z.boolean(),
}).superRefine(({ messages }, context) => {
  if (messages.reduce((length, message) => length + message.text.length, 0) > 160_000) {
    context.addIssue({ code: "custom", path: ["messages"], message: "Desktop handoff snapshot is too large" });
  }
});

export const desktopHandoffTaskSchema = z.strictObject({
  id: z.uuid(),
  title: z.string().max(240),
  status: desktopHandoffStatusSchema,
  device_name: z.string().max(120),
  online: z.boolean(),
  updated_at: z.iso.datetime(),
});
export const desktopHandoffTaskDetailSchema = desktopHandoffTaskSchema.extend({
  messages: z.array(desktopHandoffMessageSchema),
  history_truncated: z.boolean(),
});
export const desktopHandoffTasksSchema = z.strictObject({
  items: z.array(desktopHandoffTaskSchema),
});

export const desktopHandoffFollowupSchema = z.strictObject({
  request_id: z.uuid(),
  text: z.string().trim().min(1).max(32_000),
});
export const desktopHandoffCommandSchema = desktopHandoffFollowupSchema.extend({
  task_id: desktopHandoffTaskKeySchema,
});
export const desktopHandoffReceiptInputSchema = z.strictObject({
  outcome: z.enum(["accepted", "rejected", "unconfirmed"]),
});
export const desktopHandoffReceiptSchema = z.strictObject({
  request_id: z.uuid(),
  status: z.enum(["pending", "accepted", "rejected", "unconfirmed"]),
});

export type DesktopHandoffDevice = z.infer<typeof desktopHandoffDeviceSchema>;
export type DesktopHandoffStatus = z.infer<typeof desktopHandoffStatusSchema>;
export type DesktopHandoffMessage = z.infer<typeof desktopHandoffMessageSchema>;
export type DesktopHandoffSnapshot = z.infer<typeof desktopHandoffSnapshotSchema>;
export type DesktopHandoffTask = z.infer<typeof desktopHandoffTaskSchema>;
export type DesktopHandoffTaskDetail = z.infer<typeof desktopHandoffTaskDetailSchema>;
export type DesktopHandoffCommand = z.infer<typeof desktopHandoffCommandSchema>;
export type DesktopHandoffReceipt = z.infer<typeof desktopHandoffReceiptSchema>;

export function isDesktopHandoffInProgress(status: string): boolean {
  return status === "running" || status === "waiting_for_approval";
}
