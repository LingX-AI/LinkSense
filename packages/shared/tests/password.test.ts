import { describe, expect, it } from "vitest";

import { passwordSchema } from "../src/password.js";
import {
  changePasswordInputSchema,
  completeRegistrationInputSchema,
  initializeSystemInputSchema,
  localLoginInputSchema,
  resetPasswordInputSchema,
} from "../src/auth.js";
import { errorCatalog } from "../src/errors.js";

describe("passwordSchema", () => {
  it("accepts a password satisfying the documented Unicode policy", () => {
    expect(passwordSchema.safeParse("Password1!").success).toBe(true);
    expect(passwordSchema.safeParse("Abcdef中1！").success).toBe(true);
    expect(passwordSchema.safeParse("Aa1!xxxxxxxxxxxx").success).toBe(true);
  });

  it("counts Unicode code points instead of UTF-16 code units", () => {
    expect(passwordSchema.safeParse("Aa1!😀😀😀😀").success).toBe(true);
  });

  it.each([
    "Abcdefgh",
    "ABCDEFG1",
    "ABCDEFG!",
    "abcdefg1",
    "abcdefg!",
    "1234567!",
    "password1!",
    "PASSWORD1!",
    "Password!!",
    "Password11",
    "ééééééé１",
    "1234567😀",
    "a".repeat(15) + "😀",
  ])("accepts any two or more categories for a new password (%#)", (value) => {
    expect(passwordSchema.parse(value)).toBe(value);
  });

  it.each([
    "ABCDEFGH",
    "abcdefgh",
    "12345678",
    "!!!???😀😀",
    "abcdefg ",
    "中文中文中文中文",
    "abcdef1",
    "123456😀",
    "a".repeat(128) + "😀",
  ])("rejects a single category or invalid length (%#)", (value) => {
    expect(passwordSchema.safeParse(value).success).toBe(false);
  });

  it.each([
    ["abcdefg1", true],
    ["12345678", false],
    ["a" + "😀".repeat(127), true],
    ["a" + "😀".repeat(128), false],
  ] as const)(
    "uses the same policy for every new password entry point (%#)",
    (password, accepted) => {
      const data = { token: "t".repeat(48), new_password: password };
      const admin = { name: "Admin", email: "admin@example.org", password };
      const change = { current_password: "legacy", new_password: password };
      expect(initializeSystemInputSchema.safeParse(admin).success).toBe(accepted);
      expect(completeRegistrationInputSchema.safeParse(data).success).toBe(
        accepted,
      );
      expect(resetPasswordInputSchema.safeParse(data).success).toBe(accepted);
      expect(changePasswordInputSchema.safeParse(change).success).toBe(accepted);
    },
  );

  it("allows long generated passwords up to 128 characters", () => {
    const password = "Aa1!".repeat(32);
    expect(passwordSchema.parse(password)).toBe(password);
    expect(passwordSchema.safeParse(password + "x").success).toBe(false);
  });

  it("uses plain-language password policy errors in both locales", () => {
    expect(errorCatalog.PASSWORD_POLICY_VIOLATION.messages).toEqual({
      "zh-CN": "密码需为 8～128 个字符，至少包含两类字符（大写字母、小写字母、数字、标点或符号）。",
      "en-US":
        "Use 8–128 characters from at least two groups (uppercase letters, lowercase letters, digits, and punctuation or symbols).",
    });
  });

  it("does not trim or normalize the password", () => {
    const value = " Password1! ";
    const parsed = passwordSchema.parse(value);
    expect(parsed).toBe(value);
  });

  it("applies the policy to new passwords but not to login verification input", () => {
    expect(
      localLoginInputSchema.safeParse({
        email: "user@example.com",
        password: "a".repeat(129),
      }).success,
    ).toBe(true);
    expect(
      changePasswordInputSchema.safeParse({
        current_password: "a".repeat(129),
        new_password: "NextPass2!",
      }).success,
    ).toBe(true);
    expect(
      changePasswordInputSchema.safeParse({
        current_password: "legacy",
        new_password: "legacy",
      }).success,
    ).toBe(false);
  });
});
