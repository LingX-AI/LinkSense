// @vitest-environment node

import { describe, expect, it } from "vitest"

import { passwordSchema } from "@/lib/password"

describe("password schema", () => {
  it("counts Unicode code points and accepts all four categories", () => {
    expect(passwordSchema.safeParse("Abcdef1!").success).toBe(true)
    expect(passwordSchema.safeParse("Abc😀def1!").success).toBe(true)
    expect(passwordSchema.safeParse("Aa1!xxxxxxxxxxxx").success).toBe(true)
    expect(passwordSchema.safeParse("a".repeat(127) + "😀").success).toBe(true)
  })

  it("accepts two or more categories, including digits with symbols", () => {
    for (const value of [
      "abcdefg1",
      "Abcdefgh",
      "1234567!",
      "abcdef1!",
      "ABCDEF1!",
      "Abcdefg!",
      "Abcdef12",
    ]) {
      expect(passwordSchema.safeParse(value).success).toBe(true)
    }
  })

  it("rejects one category and out-of-range values", () => {
    expect(passwordSchema.safeParse("abcdefgh").success).toBe(false)
    expect(passwordSchema.safeParse("12345678").success).toBe(false)
    expect(passwordSchema.safeParse("abcdef1").success).toBe(false)
    expect(passwordSchema.safeParse("a".repeat(128) + "😀").success).toBe(false)
  })
})
