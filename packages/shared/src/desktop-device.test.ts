import { describe, expect, it } from "vitest"

import {
  DESKTOP_INSTANCE_DESCRIPTOR_PATH,
  DESKTOP_LOCAL_MODEL_PATH,
  DESKTOP_MINIMUM_VERSION,
  desktopInstanceDescriptorSchema,
  desktopLocalModelGrantInputSchema,
  desktopLocalModelGrantResultSchema,
  desktopModelPurposeSchema,
} from "./desktop-device.js"

describe("desktop local contracts", () => {
  it("accepts a bounded public instance descriptor", () => {
    const descriptor = {
      instance_id: "a".repeat(64),
      display_name: "LinkSense",
      desktop_login_path: "/desktop/authorize",
      minimum_desktop_version: DESKTOP_MINIMUM_VERSION,
    }
    expect(DESKTOP_INSTANCE_DESCRIPTOR_PATH).toBe(
      "/api/v1/system/desktop-instance",
    )
    expect(desktopInstanceDescriptorSchema.parse(descriptor)).toEqual(
      descriptor,
    )
    for (const desktop_login_path of [
      "https://evil.example/authorize",
      "//evil.example/authorize",
      "/desktop/authorize?token=secret",
      "/desktop/authorize#fragment",
    ]) {
      expect(
        desktopInstanceDescriptorSchema.safeParse({
          ...descriptor,
          desktop_login_path,
        }).success,
      ).toBe(false)
    }
  })

  it("keeps the local model grant contract narrow", () => {
    expect(DESKTOP_LOCAL_MODEL_PATH).toBe("/api/v1/desktop/local-model")
    expect(
      desktopLocalModelGrantInputSchema.parse({ model: "provider/model" }),
    ).toEqual({ model: "provider/model" })
    expect(
      desktopLocalModelGrantResultSchema.safeParse({
        token: `lsdl_${"a".repeat(43)}`,
      }).success,
    ).toBe(true)
    expect(desktopModelPurposeSchema.options).toEqual([
      "primary",
      "memory_extraction",
    ])
  })
})
