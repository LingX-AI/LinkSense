import { describe, expect, it } from "vitest";

import { auditFlatTranslations, auditTranslationKey } from "../src/audit-i18n.js";
import { supportedLocales } from "../src/common.js";

describe("maintenance expiry audit translations", () => {
  it.each([
    ["zh-CN", "维护已结束并自动清空设置"],
    ["en-US", "Maintenance ended and settings cleared automatically"],
  ] as const)("describes automatic expiry in %s", (locale, expected) => {
    const key = auditTranslationKey("actions", "maintenance_settings_expired");
    expect(auditFlatTranslations(locale)[key]).toBe(expected);
  });
});

describe("organization memory audit translations", () => {
  it.each(supportedLocales)("labels organization memory activity in %s", (locale) => {
    const translations = auditFlatTranslations(locale);
    for (const action of [
      "organization_memory_settings_updated",
      "organization_memory_proposal_submitted",
      "organization_memory_proposal_reviewed",
      "organization_memory_withdrawal_requested",
      "organization_memory_withdrawal_reviewed",
      "organization_memory_update_withdrawn",
      "organization_memory_proposal_deleted",
      "organization_memory_entry_published",
      "organization_memory_entry_deleted",
    ]) {
      expect(translations[auditTranslationKey("actions", action)]).toBeTruthy();
    }
    expect(translations[auditTranslationKey("targetTypes", "organization_memory")]).toBeTruthy();
  });
});
