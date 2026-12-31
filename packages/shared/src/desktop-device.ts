import { z } from "zod"

import { applicationReleaseVersionSchema } from "./application-version.js"
import { modelIdentifierSchema } from "./model-provider.js"

export const DESKTOP_INSTANCE_DESCRIPTOR_PATH =
  "/api/v1/system/desktop-instance"
export const DESKTOP_MINIMUM_VERSION = "0.1.0"
export const DESKTOP_LOCAL_MODEL_PATH = "/api/v1/desktop/local-model"

export const desktopInstanceDescriptorSchema = z.strictObject({
  instance_id: z.string().regex(/^[a-f0-9]{64}$/u),
  display_name: z.string().trim().min(1).max(120),
  desktop_login_path: z
    .string()
    .regex(/^\/(?!\/)(?:[^?#\u0000-\u001f\u007f]*)$/u),
  minimum_desktop_version: applicationReleaseVersionSchema,
})

export const desktopLocalModelGrantTokenSchema = z
  .string()
  .regex(/^lsdl_[A-Za-z0-9_-]{43}$/u)
export const desktopLocalModelGrantInputSchema = z.strictObject({
  model: modelIdentifierSchema,
})
export const desktopLocalModelGrantResultSchema = z.strictObject({
  token: desktopLocalModelGrantTokenSchema,
})

export const desktopModelPurposeSchema = z.enum([
  "primary",
  "memory_extraction",
])

export type DesktopInstanceDescriptor = z.infer<
  typeof desktopInstanceDescriptorSchema
>
export type DesktopModelPurpose = z.infer<typeof desktopModelPurposeSchema>
