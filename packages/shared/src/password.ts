import { z } from "zod";

export const PASSWORD_MIN_CODE_POINTS = 8;
export const PASSWORD_MAX_CODE_POINTS = 128;
export const PASSWORD_POLICY_MESSAGE_KEY =
  "errors.auth.passwordPolicyViolation";

const passwordCategories = [/\p{Lu}/u, /\p{Ll}/u, /\p{Nd}/u, /[\p{P}\p{S}]/u];

export const passwordSchema = z.string().superRefine((password, context) => {
  const codePointLength = Array.from(password).length;
  const isValid =
    codePointLength >= PASSWORD_MIN_CODE_POINTS &&
    codePointLength <= PASSWORD_MAX_CODE_POINTS &&
    passwordCategories.filter((pattern) => pattern.test(password)).length >= 2;

  if (!isValid) {
    context.addIssue({
      code: "custom",
      message: PASSWORD_POLICY_MESSAGE_KEY,
    });
  }
});

export type Password = z.infer<typeof passwordSchema>;
