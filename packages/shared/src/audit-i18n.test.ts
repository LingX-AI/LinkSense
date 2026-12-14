import { describe, expect, it } from "vitest"

import {
  auditActionCodes,
  auditFlatTranslations,
  auditResultCodes,
  auditTargetTypeCodes,
  auditTranslationKey,
  auditTranslationResource,
} from "./audit-i18n.js"
import { supportedLocales } from "./common.js"

describe("audit i18n catalog", () => {
  it.each(supportedLocales)("localizes initial setup completion in %s", (locale) => {
    expect(auditActionCodes).toContain("initial_setup_completed")
    expect(auditFlatTranslations(locale)[auditTranslationKey("actions", "initial_setup_completed")]).toBeTruthy()
  })

  it.each(supportedLocales)("localizes the default agent audit entry in %s", (locale) => {
    const key = auditTranslationKey("actions", "default_ai_harness_selected")
    expect(auditActionCodes).toContain("default_ai_harness_selected")
    expect(auditFlatTranslations(locale)[key]).toBeTruthy()
  })

  it.each(["zh-CN", "en-US"] as const)("localizes all application distribution actions and their target in %s", (locale) => {
    const translations = auditFlatTranslations(locale)
    const actions = ["application_installed", "application_installation_updated", "application_share_modes_updated",
      "application_center_submitted", "application_center_approved", "application_center_rejected",
      "application_center_withdrawn", "application_center_published", "application_center_unlisted", "application_center_suspended"]
    for (const action of actions) expect(translations[auditTranslationKey("actions", action)]).toBeTruthy()
    expect(translations[auditTranslationKey("targetTypes", "application_distribution")]).toBe(
      locale === "zh-CN" ? "应用分享与上架" : "Application sharing and listing"
    )
  })

  it("uses quota wording in Chinese credit audit actions and retains the English label", () => {
    const key = auditTranslationKey("actions", "users_credit_limits_updated")
    expect(auditFlatTranslations("zh-CN")[key]).toBe("已更新用户额度")
    expect(auditFlatTranslations("en-US")[key]).toBe("User credit quotas updated")
  })

  it.each(["zh-CN", "en-US"] as const)(
    "provides complete %s resources for every registered code",
    (locale) => {
      const resource = auditTranslationResource(locale)

      expect(Object.keys(resource.actions)).toHaveLength(auditActionCodes.length)
      expect(Object.keys(resource.targetTypes)).toHaveLength(
        auditTargetTypeCodes.length
      )
      expect(Object.keys(resource.results)).toHaveLength(auditResultCodes.length)
      expect(Object.values(resource.actions).every(Boolean)).toBe(true)
      expect(Object.values(resource.targetTypes).every(Boolean)).toBe(true)
      expect(Object.values(resource.results).every(Boolean)).toBe(true)
    }
  )

  it("keeps dotted action codes addressable in frontend and backend resources", () => {
    const key = auditTranslationKey(
      "actions",
      "knowledge_base.maintenance_rebuild_completed"
    )

    expect(key).toBe(
      "auditValues.actions.knowledge_base__dot__maintenance_rebuild_completed"
    )
    expect(auditFlatTranslations("zh-CN")[key]).toBe("知识库维护重建已完成")
    expect(auditFlatTranslations("en-US")[key]).toBe(
      "Knowledge base maintenance rebuild completed"
    )
  })
})
