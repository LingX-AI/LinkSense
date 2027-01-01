import { describe, expect, it, vi } from "vitest"
import {
  applicationIconPresets,
  taskArtifactFileTypeSchema,
  modelGatewayErrorMessages,
  localizedErrorMessage,
} from "@linksense/shared"

import {
  auditActionOptions,
  translateAuditValue,
} from "@/features/admin/audit-i18n"
import i18n, {
  getStoredLanguagePreference,
  resolveBrowserLanguage,
  resolveInitialLanguage,
  setAppLanguage,
  supportedLanguages,
} from "@/i18n"
import { enUS } from "@/i18n/en-US"
import { esES } from "@/i18n/es-ES"
import { frFR } from "@/i18n/fr-FR"
import { jaJP } from "@/i18n/ja-JP"
import { ptBR } from "@/i18n/pt-BR"
import { zhCN } from "@/i18n/zh-CN"
import { getPublicRuntimeMessage } from "@/lib/public-copy"

function leafKeys(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null) return [prefix]
  return Object.entries(value).flatMap(([key, child]) =>
    leafKeys(child, prefix ? `${prefix}.${key}` : key)
  )
}

function leafStrings(value: unknown): string[] {
  if (typeof value === "string") return [value]
  if (typeof value !== "object" || value === null) return []
  return Object.values(value).flatMap(leafStrings)
}

function leafEntries(
  value: unknown,
  prefix = ""
): Array<readonly [string, string]> {
  if (typeof value === "string") return [[prefix, value]]
  if (typeof value !== "object" || value === null) return []
  return Object.entries(value).flatMap(([key, child]) =>
    leafEntries(child, prefix ? `${prefix}.${key}` : key)
  )
}

function stringAt(value: unknown, path: string): string | undefined {
  let current = value
  for (const segment of path.split(".")) {
    if (typeof current !== "object" || current === null) return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return typeof current === "string" ? current : undefined
}

function interpolationTokens(value: string): string[] {
  return [...value.matchAll(/\{\{[^{}]+\}\}/gu)].map(([token]) => token).sort()
}

describe("i18n resources", () => {
  it.each(supportedLanguages)(
    "provides complete system update settings and status messages in %s",
    (locale) => {
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      if (locale !== "zh-CN")
        fallback.removeResourceBundle(locale, "translation")
      const chinese = zhCN.systemUpdate
      expect(leafKeys(i18n.getResource(locale, "translation", "systemUpdate")).sort()).toEqual(
        leafKeys(chinese).sort()
      )
      for (const [key, source] of leafEntries(chinese, "systemUpdate")) {
        const translation = i18n.getResource(locale, "translation", key)
        expect(translation, key).toBeTypeOf("string")
        expect(interpolationTokens(translation), key).toEqual(
          interpolationTokens(source)
        )
        if (locale !== "zh-CN" && key !== "systemUpdate.tutorial.linux")
          expect(translation, key).not.toBe(source)
        expect(fallback.t(key, { lng: locale })).toBe(source)
      }
    }
  )

  it.each(supportedLanguages)(
    "localizes counted tool summaries and falls back to Chinese in %s",
    (locale) => {
      const prefix = "conversation.nativeActivities.summary"
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      if (locale !== "zh-CN")
        fallback.removeResourceBundle(locale, "translation")
      const options = { lng: locale, count: 12, tool: "Example", name: "Editor" }
      for (const [key, source] of leafEntries(
        zhCN.conversation.nativeActivities.summary,
        prefix
      )) {
        const translated = i18n.getResource(locale, "translation", key)
        expect(translated, key).toBeTypeOf("string")
        expect(interpolationTokens(translated), key).toEqual(
          interpolationTokens(source)
        )
        expect(i18n.t(key, options), key).not.toContain("{{")
        if (key.endsWith("_other")) {
          expect(i18n.t(key, options), key).toContain("12")
        }
        expect(fallback.t(key, options), key).toBe(
          i18n.t(key, { ...options, lng: "zh-CN" })
        )
      }
    }
  )

  it.each(supportedLanguages)(
    "translates initial setup and keeps step interpolation and Chinese fallback in %s",
    (locale) => {
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      if (locale !== "zh-CN")
        fallback.removeResourceBundle(locale, "translation")
      for (const [key, source] of leafEntries(zhCN.initialize, "initialize")) {
        const translation = i18n.getResource(locale, "translation", key)
        expect(translation, key).toBeTypeOf("string")
        expect(interpolationTokens(translation), key).toEqual(
          interpolationTokens(source)
        )
        if (locale !== "zh-CN") expect(translation, key).not.toBe(source)
        expect(fallback.t(key, { lng: locale })).toBe(source)
      }
    }
  )

  it.each(supportedLanguages)(
    "localizes runtime updates and falls back to Chinese in %s",
    (locale) => {
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      if (locale !== "zh-CN") fallback.removeResourceBundle(locale, "translation")
      for (const [key, source] of leafEntries(zhCN.admin.agentRuntime, "admin.agentRuntime")) {
        const translation = i18n.getResource(locale, "translation", key)
        expect(translation, key).toBeTypeOf("string")
        expect(interpolationTokens(translation), key).toEqual(interpolationTokens(source))
        if (locale !== "zh-CN") expect(translation, key).not.toBe(source)
        expect(fallback.t(key, { lng: locale })).toBe(source)
      }
    }
  )

  it.each(supportedLanguages)(
    "localizes goal budget actions in %s and falls back to Chinese",
    (locale) => {
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      if (locale !== "zh-CN") fallback.removeResourceBundle(locale, "translation")
      for (const key of [
        "editAndPauseDescription",
        "budgetExhausted",
        "resumeAfterTurn",
        "resuming",
        "clearManagedDescription",
        "budgetHint",
        "invalidBudget",
      ]) {
        const path = `conversation.goal.${key}`
        const values = { used: "800", max: "900" }
        const chinese = i18n.t(path, { lng: "zh-CN", ...values })
        const translated = i18n.t(path, { lng: locale, ...values })
        expect(translated, path).not.toBe(path)
        if (locale !== "zh-CN") expect(translated, path).not.toBe(chinese)
        expect(fallback.t(path, { lng: locale, ...values })).toBe(chinese)
      }
    }
  )

  it.each(supportedLanguages)(
    "names the conversation Agent in %s with Chinese fallback",
    (locale) => {
      const key = "conversation.agentLabel"
      const options = { lng: locale, agent: "DeepSeek Harness" }
      expect(i18n.getResource(locale, "translation", key)).toContain("{{agent}}")
      expect(i18n.t(key, options)).toContain(options.agent)
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      if (locale !== "zh-CN") fallback.removeResourceBundle(locale, "translation")
      expect(fallback.t(key, options)).toBe("会话 Agent · DeepSeek Harness")
    }
  )

  it.each(supportedLanguages)(
    "translates the default Agent settings in %s with Chinese fallback",
    (locale) => {
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      if (locale !== "zh-CN") fallback.removeResourceBundle(locale, "translation")
      for (const [key, chinese] of Object.entries(zhCN.admin.aiHarness)) {
        const path = `admin.aiHarness.${key}`
        const translated = i18n.getResource(locale, "translation", path)
        expect(translated, path).toBeTypeOf("string")
        expect(interpolationTokens(translated), path).toEqual(
          interpolationTokens(chinese)
        )
        if (locale !== "zh-CN") expect(translated, path).not.toBe(chinese)
        expect(fallback.t(path, { lng: locale })).toBe(chinese)
      }
    }
  )

  it.each(supportedLanguages)(
    "provides the Docker CPU usage labels in %s with matching interpolation and Chinese fallback",
    (locale) => {
      const labels = {
        cpuCores: "0.55 核",
        cpuQuotaUsage: "0.55 / 4 核 · 13.8%",
        cpuUnlimited: "0.55 核 · 未设上限",
        cpuLimitUnavailable: "0.55 核 · 上限未知",
        cpuSampleCoverage: "0.55 核 · 已采样 3/5",
      }
      const values = {
        cores: "0.55",
        used: "0.55",
        limit: "4",
        percent: "13.8%",
        usage: "0.55 核",
        sampled: "3",
        running: "5",
      }
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      if (locale !== "zh-CN") fallback.removeResourceBundle(locale, "translation")
      for (const [name, chinese] of Object.entries(labels)) {
        const key = `health.resources.${name}`
        const localized = i18n.getResource(locale, "translation", key)
        const source = i18n.getResource("zh-CN", "translation", key)
        expect(localized).toBeTypeOf("string")
        expect(interpolationTokens(localized)).toEqual(interpolationTokens(source))
        expect(
          interpolationTokens(i18n.t(key, { lng: locale, ...values }))
        ).toEqual([])
        expect(fallback.t(key, { lng: locale, ...values })).toBe(chinese)
      }
    }
  )

  it.each([
    ["zh-CN", "包括大小写"],
    ["en-US", "case-sensitive"],
    ["es-ES", "mayúsculas y minúsculas"],
    ["pt-BR", "maiúsculas de minúsculas"],
    ["fr-FR", "respecte la casse"],
    ["ja-JP", "大文字と小文字"],
  ])("explains case-sensitive allowlist matching in %s", (locale, phrase) => {
    const key = "settings.privacyMaskingAllowDescription"
    expect(i18n.getResource(locale, "translation", key)).toContain(phrase)
    if (locale !== "zh-CN") {
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      fallback.removeResourceBundle(locale, "translation")
      expect(fallback.t(key, { lng: locale })).toBe(i18n.t(key, { lng: "zh-CN" }))
    }
  })

  it.each(supportedLanguages)(
    "localizes dropped-folder failure messages in %s with Chinese fallback",
    (locale) => {
      for (const key of [
        "errors.composer.dropReadFailed",
        "errors.composer.dropEmpty",
        "errors.composer.dropBusy",
      ]) {
        const translated = i18n.getResource(locale, "translation", key)
        expect(translated).toBeTypeOf("string")
        expect(translated).not.toBe(key)
        if (locale !== "zh-CN") {
          expect(translated).not.toBe(i18n.t(key, { lng: "zh-CN" }))
          const fallback = i18n.cloneInstance({ forkResourceStore: true })
          fallback.removeResourceBundle(locale, "translation")
          expect(fallback.t(key, { lng: locale })).toBe(
            i18n.t(key, { lng: "zh-CN" })
          )
        }
      }
    }
  )

  it.each([
    ["zh-CN", "1 条新回复", "2 条新回复"],
    ["en-US", "1 new reply", "2 new replies"],
    ["es-ES", "1 respuesta nueva", "2 respuestas nuevas"],
    ["pt-BR", "1 nova resposta", "2 novas respostas"],
    ["fr-FR", "1 nouvelle réponse", "2 nouvelles réponses"],
    ["ja-JP", "1 件の新しい返信", "2 件の新しい返信"],
  ])("pluralizes new replies in %s", (lng, one, other) => {
    expect(i18n.t("conversation.newReplies", { lng, count: 1 })).toBe(one)
    expect(i18n.t("conversation.newReplies", { lng, count: 2 })).toBe(other)
    expect(i18n.t("conversation.newReplies", { lng: "de-DE", count: 1 })).toBe(
      "1 条新回复"
    )
  })

  it.each(supportedLanguages)(
    "localizes form cancellation and waiting hints in %s with Chinese fallback",
    (locale) => {
      for (const key of [
        "conversation.userInput.cancel",
        "conversation.userInput.requiredWaiting",
        "conversation.userInput.recommendationCountdown",
      ]) {
        const translated = i18n.getResource(locale, "translation", key)
        const chinese = i18n.t(key, { lng: "zh-CN", seconds: 30 })
        expect(translated).toBeTypeOf("string")
        expect(translated).not.toBe(key)
        if (locale !== "zh-CN") {
          expect(translated).not.toBe(
            i18n.getResource("zh-CN", "translation", key)
          )
          const fallback = i18n.cloneInstance({ forkResourceStore: true })
          fallback.removeResourceBundle(locale, "translation")
          expect(fallback.t(key, { lng: locale, seconds: 30 })).toBe(chinese)
        }
      }
    }
  )

  it.each(supportedLanguages)(
    "translates sign-in field descriptions and callback copy messages in %s with Chinese fallback",
    (locale) => {
      for (const key of [
        "admin.authSettings.modeHint",
        "admin.authSettings.oidcIssuerHint",
        "admin.authSettings.oidcClientIdHint",
        "admin.authSettings.oidcClientSecretHint",
        "admin.authSettings.copyCallback",
        "admin.authSettings.callbackCopied",
        "admin.authSettings.copyFailed",
        "saml.enabledHelp",
        "saml.idpEntityIdHelp",
        "saml.idpSsoUrlHelp",
        "saml.idpCertificateHelp",
        "saml.signRequestsHelp",
        "saml.signingCertificateHelp",
        "saml.spEntityIdHelp",
      ]) {
        const translated = i18n.getResource(locale, "translation", key)
        const chinese = i18n.t(key, { lng: "zh-CN" })
        expect(translated).toBeTypeOf("string")
        expect(translated).not.toBe(key)
        if (locale !== "zh-CN") {
          expect(translated).not.toBe(chinese)
          const fallback = i18n.cloneInstance({ forkResourceStore: true })
          fallback.removeResourceBundle(locale, "translation")
          expect(fallback.t(key, { lng: locale })).toBe(chinese)
        }
      }
    }
  )

  it.each(supportedLanguages)(
    "localizes recoverable preview loading in %s with Chinese fallback",
    (locale) => {
      for (const key of [
        "htmlPreview.resourcesSlow",
        "htmlPreview.resourcesSlowHelp",
      ]) {
        const translated = i18n.t(key, { lng: locale })
        const chinese = i18n.t(key, { lng: "zh-CN" })
        expect(translated).not.toBe(key)
        if (locale !== "zh-CN") {
          expect(translated).not.toBe(chinese)
          const fallback = i18n.cloneInstance({ forkResourceStore: true })
          fallback.removeResourceBundle(locale, "translation")
          expect(fallback.t(key, { lng: locale })).toBe(chinese)
        }
      }
    }
  )

  it.each(supportedLanguages)(
    "localizes Skill uninstall protection in %s with Chinese fallback",
    (locale) => {
      const key = "errors.skillManagement.uninstallNotAllowed"
      expect(i18n.t(key, { lng: locale })).toBe(
        localizedErrorMessage("SKILL_UNINSTALL_NOT_ALLOWED", locale)
      )
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      fallback.removeResourceBundle(locale, "translation")
      if (locale !== "zh-CN")
        expect(fallback.t(key, { lng: locale })).toBe(
          localizedErrorMessage("SKILL_UNINSTALL_NOT_ALLOWED", "zh-CN")
        )
    }
  )
  it.each(supportedLanguages)(
    "localizes gateway failures and historical JSON in %s",
    (locale) => {
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      if (locale !== "zh-CN") fallback.removeResourceBundle(locale, "translation")
      for (const [code, message] of Object.entries(modelGatewayErrorMessages)) {
        const key = `errors.modelGateway.${code}`
        const translated = i18n.t(key, { lng: locale })
        expect(translated).not.toBe(key)
        expect(fallback.t(key, { lng: locale })).toBe(
          i18n.t(key, { lng: "zh-CN" })
        )
        expect(
          getPublicRuntimeMessage(message, "fallback", (candidate) =>
            i18n.t(candidate, { lng: locale })
          )
        ).toBe(translated)
        if (locale !== "zh-CN")
          expect(translated).not.toBe(i18n.t(key, { lng: "zh-CN" }))
        expect(
          getPublicRuntimeMessage(
            JSON.stringify({ error: { code, message: "private-diagnostic" } }),
            "fallback",
            (candidate) => i18n.t(candidate, { lng: locale })
          )
        ).toBe(translated)
      }
    }
  )
  it.each(supportedLanguages)(
    "localizes editable image service addresses and the compatible provider in %s with Chinese fallback",
    (locale) => {
      const keys = [
        "admin.imageGeneration.baseUrlHint",
        "admin.imageGeneration.providers.openai_compatible",
      ]
      for (const key of keys) {
        const translation = i18n.t(key, { lng: locale })
        const chinese = i18n.t(key, { lng: "zh-CN" })
        expect(translation).not.toBe(key)
        if (locale !== "zh-CN") expect(translation).not.toBe(chinese)
        const fallback = i18n.cloneInstance({ forkResourceStore: true })
        if (locale !== "zh-CN")
          fallback.removeResourceBundle(locale, "translation")
        expect(fallback.t(key, { lng: locale })).toBe(chinese)
      }
    }
  )

  it.each([
    ["zh-CN", "使用帮助", "反馈"],
    ["en-US", "User guide", "Feedback"],
    ["es-ES", "Guía de uso", "Comentarios"],
    ["pt-BR", "Guia de uso", "Feedback"],
    ["fr-FR", "Guide d’utilisation", "Donner un avis"],
    ["ja-JP", "使い方ガイド", "フィードバック"],
  ])(
    "localizes account help and feedback in %s with Chinese fallback",
    (locale, help, feedback) => {
      expect(i18n.t("support.help", { lng: locale })).toBe(help)
      expect(i18n.t("support.feedback", { lng: locale })).toBe(feedback)

      if (locale !== "zh-CN") {
        const fallback = i18n.cloneInstance({ forkResourceStore: true })
        fallback.removeResourceBundle(locale, "translation")
        expect(fallback.t("support.help", { lng: locale })).toBe("使用帮助")
        expect(fallback.t("support.feedback", { lng: locale })).toBe("反馈")
      }
    }
  )

  it.each([
    ["zh-CN", "没有账号？<register>立即注册</register>"],
    ["en-US", "Don't have an account? <register>Sign up now</register>"],
    ["es-ES", "¿No tienes una cuenta? <register>Regístrate ahora</register>"],
    ["pt-BR", "Não tem uma conta? <register>Cadastre-se agora</register>"],
    [
      "fr-FR",
      "Vous n’avez pas de compte ? <register>Inscrivez-vous maintenant</register>",
    ],
    ["ja-JP", "アカウントをお持ちでない方は<register>今すぐ登録</register>"],
  ])("localizes the sign-up prompt and link in %s", (locale, expected) => {
    expect(i18n.t("auth.registration.signUpPrompt", { lng: locale })).toBe(
      expected
    )
  })

  it("falls back to Chinese for a missing sign-up prompt translation", () => {
    const fallback = i18n.cloneInstance({ forkResourceStore: true })
    fallback.removeResourceBundle("en-US", "translation")

    expect(fallback.t("auth.registration.signUpPrompt", { lng: "en-US" })).toBe(
      "没有账号？<register>立即注册</register>"
    )
  })

  it.each(supportedLanguages)(
    "localizes publisher-unlisted relisting guidance in %s with Chinese fallback",
    (locale) => {
      const key = "marketplace.relistUnlistedDescription"
      const translated = i18n.t(key, { lng: locale })
      const chinese = i18n.t(key, { lng: "zh-CN" })
      expect(translated).not.toBe(key)
      if (locale !== "zh-CN") expect(translated).not.toBe(chinese)
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      if (locale !== "zh-CN")
        fallback.removeResourceBundle(locale, "translation")
      expect(fallback.t(key, { lng: locale })).toBe(chinese)
    }
  )
  it.each(supportedLanguages)(
    "localizes the fixed development project name hint in %s",
    (locale) => {
      const key = "errors.applicationDevelopment.projectNameFixed"
      const translated = i18n.t(key, { lng: locale })
      const chinese = i18n.t(key, { lng: "zh-CN" })
      expect(translated).not.toBe(key)
      if (locale !== "zh-CN") expect(translated).not.toBe(chinese)
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      if (locale !== "zh-CN")
        fallback.removeResourceBundle(locale, "translation")
      expect(fallback.t(key, { lng: locale })).toBe(chinese)
    }
  )
  it("localizes date range selection and falls back to Chinese", () => {
    const fallback = i18n.cloneInstance({ forkResourceStore: true })
    fallback.removeResourceBundle("en-US", "translation")
    const values = {
      from: "2026-07-01",
      to: "2026-07-31",
      date: "2026-07-01",
      label: "日期范围",
    }
    for (const [key, chinese, english] of [
      ["label", "日期范围", "Date range"],
      ["createdLabel", "创建日期范围", "Created date range"],
      ["lastRunLabel", "最后运行日期范围", "Last run date range"],
      ["value", "2026-07-01 至 2026-07-31", "2026-07-01 – 2026-07-31"],
      ["clear", "清除日期范围", "Clear 日期范围"],
      [
        "selectStart",
        "请选择开始日期，再选择结束日期。",
        "Select a start date, then an end date.",
      ],
      [
        "selectEnd",
        "已选 2026-07-01，请选择结束日期。",
        "Start: 2026-07-01. Select an end date.",
      ],
    ]) {
      const path = `common.dateRange.${key}`
      expect(i18n.t(path, { lng: "zh-CN", ...values })).toBe(chinese)
      expect(i18n.t(path, { lng: "en-US", ...values })).toBe(english)
      expect(fallback.t(path, { lng: "en-US", ...values })).toBe(chinese)
    }
  })
  it("names each administrator filter in Chinese and English with Chinese fallback", () => {
    const fallback = i18n.cloneInstance({ forkResourceStore: true })
    fallback.removeResourceBundle("en-US", "translation")
    for (const [key, chinese, english] of [
      ["allRoles", "全部角色", "All roles"],
      ["allStatuses", "全部状态", "All statuses"],
      ["allSources", "全部用户来源", "All user sources"],
      ["allQuotas", "全部额度", "All quotas"],
      ["allActions", "全部操作", "All actions"],
      ["allResults", "全部结果", "All results"],
      ["allRunnerStatuses", "全部执行器状态", "All runner statuses"],
      ["allArchiveStatuses", "全部归档状态", "All archive statuses"],
    ]) {
      const path = `admin.filters.${key}`
      expect(i18n.t(path, { lng: "zh-CN" })).toBe(chinese)
      expect(i18n.t(path, { lng: "en-US" })).toBe(english)
      expect(fallback.t(path, { lng: "en-US" })).toBe(chinese)
    }
  })
  it("distinguishes enterprise and third-party sign-in with Chinese missing-key fallback", () => {
    const fallback = i18n.cloneInstance({ forkResourceStore: true })
    fallback.removeResourceBundle("en-US", "translation")
    for (const [key, chinese, english] of [
      ["admin.settingsTabs.login", "登录方式", "Sign-in methods"],
      [
        "admin.authSettings.enterpriseTitle",
        "企业账号登录",
        "Enterprise accounts",
      ],
      [
        "admin.authSettings.oidcTitle",
        "企业统一登录（OIDC）",
        "Enterprise SSO (OIDC)",
      ],
      ["admin.authSettings.teamsTitle", "Teams 内登录", "Sign in within Teams"],
      ["social.title", "第三方账号登录", "Third-party accounts"],
      ["social.providers.github", "GitHub", "GitHub"],
      ["loginMethods.github", "GitHub", "GitHub"],
      [
        "social.providers.microsoft",
        "Microsoft 个人账号",
        "Microsoft personal account",
      ],
    ]) {
      expect(i18n.t(key, { lng: "zh-CN" })).toBe(chinese)
      expect(i18n.t(key, { lng: "en-US" })).toBe(english)
      expect(fallback.t(key, { lng: "en-US" })).toBe(chinese)
    }
  })
  it("uses unlisting terminology for Plugin Center governance with Chinese fallback", () => {
    const fallback = i18n.cloneInstance({ forkResourceStore: true })
    fallback.removeResourceBundle("en-US", "translation")
    for (const [key, chinese, english] of [
      ["suspendListing", "下架", "Unlist"],
      ["resumeListing", "重新上架", "Relist"],
      ["suspensionReason", "下架原因", "Unlisting reason"],
      ["status.suspended", "已下架", "Unlisted"],
      ["suspendListingTitle", "下架“Example”？", "Unlist “Example”?"],
      ["resumeListingTitle", "重新上架“Example”？", "Relist “Example”?"],
    ]) {
      const path = `marketplace.${key}`
      expect(i18n.t(path, { lng: "zh-CN", name: "Example" })).toBe(chinese)
      expect(i18n.t(path, { lng: "en-US", name: "Example" })).toBe(english)
      expect(fallback.t(path, { lng: "en-US", name: "Example" })).toBe(chinese)
    }
  })
  it("localizes application metadata editing and falls back when English resources are missing", () => {
    const fallback = i18n.cloneInstance({ forkResourceStore: true })
    fallback.removeResourceBundle("en-US", "translation")
    for (const key of [
      "editMetadata",
      "editMetadataDescription",
      "editDraftMetadataDescription",
    ] as const) {
      const path = `applications.${key}`
      expect(i18n.t(path, { lng: "zh-CN" })).toBe(zhCN.applications[key])
      expect(i18n.t(path, { lng: "en-US" })).toBe(enUS.applications[key])
      expect(fallback.t(path, { lng: "en-US" })).toBe(zhCN.applications[key])
    }
  })
  it("localizes catalog type filters and empty results with Chinese fallback", () => {
    const fallback = i18n.cloneInstance({ forkResourceStore: true })
    fallback.removeResourceBundle("en-US", "translation")
    for (const [key, chinese, english] of [
      ["standard", "普通应用", "Standard applications"],
      ["interactive", "交互式应用", "Interactive applications"],
      ["empty", "没有符合条件的应用", "No matching applications"],
      ["filter", "筛选应用", "Filter applications"],
    ]) {
      const path = `applicationDevelopment.catalog.${key}`
      expect(i18n.t(path, { lng: "zh-CN" })).toBe(chinese)
      expect(i18n.t(path, { lng: "en-US" })).toBe(english)
      expect(fallback.t(path, { lng: "en-US" })).toBe(chinese)
    }
  })
  it("localizes draft status, actions and detail copy with Chinese fallback", () => {
    const fallback = i18n.cloneInstance({ forkResourceStore: true })
    fallback.removeResourceBundle("en-US", "translation")
    for (const key of [
      "newDevelopment",
      "continueDevelopment",
      "developNewVersion",
      "deleteDraft",
      "deleteDraftDescription",
      "draftDetails",
      "savedAt",
      "unpublishedHint",
    ] as const) {
      const path = `applicationDevelopment.catalog.${key}`
      expect(i18n.t(path, { lng: "zh-CN" })).toBe(
        zhCN.applicationDevelopment.catalog[key]
      )
      expect(i18n.t(path, { lng: "en-US" })).toBe(
        enUS.applicationDevelopment.catalog[key]
      )
      expect(fallback.t(path, { lng: "en-US" })).toBe(
        zhCN.applicationDevelopment.catalog[key]
      )
    }
  })
  it("uses a concise develop action in both languages and Chinese fallback", () => {
    const key = "applicationDevelopment.continue"
    expect(i18n.t(key, { lng: "zh-CN" })).toBe("开发")
    expect(i18n.t(key, { lng: "en-US" })).toBe("Develop")
    const fallback = i18n.cloneInstance({ forkResourceStore: true })
    fallback.removeResourceBundle("en-US", "translation")
    expect(fallback.t(key, { lng: "en-US" })).toBe("开发")
  })
  it("localizes application details and resource states with a Chinese fallback", () => {
    const fallback = i18n.cloneInstance({ forkResourceStore: true })
    fallback.removeResourceBundle("en-US", "translation")
    expect(leafKeys(zhCN.applications.details)).toEqual(
      leafKeys(enUS.applications.details)
    )
    for (const key of leafKeys(
      zhCN.applications.details,
      "applications.details"
    )) {
      expect(i18n.t(key, { lng: "zh-CN" })).not.toBe(key)
      expect(i18n.t(key, { lng: "en-US" })).not.toBe(key)
      expect(fallback.t(key, { lng: "en-US" })).toBe(
        i18n.t(key, { lng: "zh-CN" })
      )
    }
  })
  it("localizes the unified publications page in both languages with a Chinese fallback", () => {
    const fallback = i18n.cloneInstance({ forkResourceStore: true })
    fallback.removeResourceBundle("en-US", "translation")
    for (const key of [
      "publicationsDescription",
      "publicationsEmpty",
      "backToCenter",
      "manageApplicationListing",
      "selectApplication",
      "selectApplicationDescription",
      "noPublishableApplication",
    ] as const) {
      expect(i18n.t(`marketplace.${key}`, { lng: "zh-CN" })).toBe(
        zhCN.marketplace[key]
      )
      expect(i18n.t(`marketplace.${key}`, { lng: "en-US" })).toBe(
        enUS.marketplace[key]
      )
      expect(fallback.t(`marketplace.${key}`, { lng: "en-US" })).toBe(
        zhCN.marketplace[key]
      )
    }
  })
  it("localizes category descriptions in both languages with a Chinese fallback", () => {
    const fallback = i18n.cloneInstance({ forkResourceStore: true })
    fallback.removeResourceBundle("en-US", "translation")
    for (const section of [
      "application",
      "plugin",
      "skill",
      "connector",
      "mcp",
    ] as const) {
      const key = `marketplace.catalogDescriptions.${section}`
      expect(i18n.t(key, { lng: "zh-CN" })).toBe(
        zhCN.marketplace.catalogDescriptions[section]
      )
      expect(i18n.t(key, { lng: "en-US" })).toBe(
        enUS.marketplace.catalogDescriptions[section]
      )
      expect(fallback.t(key, { lng: "en-US" })).toBe(
        zhCN.marketplace.catalogDescriptions[section]
      )
    }
  })

  it("localizes marketplace rejection status with a Chinese fallback", () => {
    const key = "marketplace.status.rejected"
    expect(i18n.t(key, { lng: "zh-CN" })).toBe("未通过")
    expect(i18n.t(key, { lng: "en-US" })).toBe("Not approved")
    const instance = i18n.cloneInstance({ forkResourceStore: true })
    instance.removeResourceBundle("en-US", "translation")
    expect(instance.t(key, { lng: "en-US" })).toBe("未通过")
  })

  it("provides matching skill update translations in both languages and Chinese fallback", () => {
    expect(leafKeys(zhCN.skillUpdate)).toEqual(leafKeys(enUS.skillUpdate))
    for (const key of leafKeys(zhCN.skillUpdate)) {
      expect(i18n.t(`skillUpdate.${key}`, { lng: "zh-CN" })).not.toBe(
        `skillUpdate.${key}`
      )
      expect(i18n.t(`skillUpdate.${key}`, { lng: "en-US" })).not.toBe(
        `skillUpdate.${key}`
      )
    }
    const instance = i18n.cloneInstance({ forkResourceStore: true })
    instance.removeResourceBundle("en-US", "translation")
    expect(instance.t("skillUpdate.preserveNotice", { lng: "en-US" })).toBe(
      zhCN.skillUpdate.preserveNotice
    )
    expect(
      instance.t("errors.capabilityUpdateConflict", { lng: "en-US" })
    ).toBe(zhCN.errors.capabilityUpdateConflict)
  })
  it("keeps Chinese quota navigation while using credits as the personal quota unit in both languages", () => {
    const values = { weekly: "0" }
    const key = "nav.creditQuotaRemaining"
    expect(i18n.t(key, { lng: "zh-CN", ...values })).toBe("0")
    expect(i18n.t(key, { lng: "en-US", ...values })).toBe("0")
    const { quotaManagement, personalQuota, ...chineseInterface } = zhCN
    expect(
      leafStrings(chineseInterface).filter((value) =>
        /\bcredits?\b/iu.test(value)
      )
    ).toEqual([])
    expect(personalQuota.unit).toBe("credits")
    expect(enUS.personalQuota.unit).toBe("credits")
    expect(i18n.t("personalQuota.title", { lng: "zh-CN" })).toBe("额度使用")
    expect(i18n.t("personalQuota.title", { lng: "en-US" })).toBe("Credit usage")
    expect(i18n.t("personalQuota.unit", { lng: "de-DE" })).toBe("credits")
    expect(quotaManagement.conversionTitle).toBe("Credits 换算")
    expect(quotaManagement.weekly_credit_limit).toBe("周额度（credits）")
    const instance = i18n.cloneInstance({ forkResourceStore: true })
    instance.removeResourceBundle("en-US", "translation")
    expect(instance.t(key, { lng: "en-US", ...values })).toBe("0")
    expect(instance.t("personalQuota.title", { lng: "en-US" })).toBe("额度使用")
    expect(i18n.t("nav.creditQuotaRemainingTitle", { lng: "zh-CN" })).toBe(
      "额度"
    )
    expect(i18n.t("nav.creditQuotaRemainingTitle", { lng: "en-US" })).toBe(
      "Credits"
    )
    expect(i18n.t("nav.creditQuotaUnlimited", { lng: "zh-CN" })).toBe("不限")
    expect(i18n.t("nav.creditQuotaUnlimited", { lng: "en-US" })).toBe(
      "Unlimited"
    )
    expect(instance.t("nav.creditQuotaRemainingTitle", { lng: "en-US" })).toBe(
      "额度"
    )
    expect(instance.t("nav.creditQuotaUnlimited", { lng: "en-US" })).toBe(
      "不限"
    )
  })

  it("provides matching feedback reply translations and falls back for missing English keys", () => {
    expect(leafKeys(zhCN.myFeedback)).toEqual(leafKeys(enUS.myFeedback))
    for (const key of leafKeys(zhCN.myFeedback)) {
      expect(i18n.t(`myFeedback.${key}`, { lng: "zh-CN" })).not.toBe(
        `myFeedback.${key}`
      )
      expect(i18n.t(`myFeedback.${key}`, { lng: "en-US" })).not.toBe(
        `myFeedback.${key}`
      )
    }
    const instance = i18n.cloneInstance({ forkResourceStore: true })
    instance.removeResourceBundle("en-US", "translation")
    expect(instance.t("myFeedback.replied", { lng: "en-US" })).toBe("已回复")
  })

  it("localizes unavailable application task guidance with a Chinese fallback", () => {
    const key = "applications.taskUnavailable"
    expect(i18n.t(key, { lng: "zh-CN" })).toBe("应用不可用，暂时无法发送消息")
    expect(i18n.t(key, { lng: "en-US" })).toBe(
      "This app is unavailable. You cannot send messages right now."
    )
    const instance = i18n.cloneInstance({ forkResourceStore: true })
    instance.removeResourceBundle("en-US", "translation")
    expect(instance.t(key, { lng: "en-US" })).toBe(
      "应用不可用，暂时无法发送消息"
    )
  })

  it("localizes embedded system status and falls back to Chinese when an English key is missing", () => {
    const key = "embed.errors.systemUnavailable"
    expect(i18n.t(key, { lng: "zh-CN" })).toBe(
      zhCN.embed.errors.systemUnavailable
    )
    expect(i18n.t(key, { lng: "en-US" })).toBe(
      enUS.embed.errors.systemUnavailable
    )
    const instance = i18n.cloneInstance({ forkResourceStore: true })
    instance.removeResourceBundle("en-US", "translation")
    expect(instance.t(key, { lng: "en-US" })).toBe(
      zhCN.embed.errors.systemUnavailable
    )
    expect(i18n.t("maintenance.title", { lng: "en-US" })).toBe(
      "System maintenance"
    )
  })

  it("localizes every maintenance dialog message with a Chinese fallback", () => {
    const instance = i18n.cloneInstance({ forkResourceStore: true })
    instance.removeResourceBundle("en-US", "translation")
    for (const key of [
      "indicatorLabel",
      "dialogTitle",
      "dialogDescription",
      "reasonLabel",
      "doNotShowAgain",
      "rememberFailed",
      "openSettings",
    ] as const) {
      expect(i18n.t(`maintenance.${key}`, { lng: "zh-CN" })).toBe(
        zhCN.maintenance[key]
      )
      expect(i18n.t(`maintenance.${key}`, { lng: "en-US" })).toBe(
        enUS.maintenance[key]
      )
      expect(instance.t(`maintenance.${key}`, { lng: "en-US" })).toBe(
        zhCN.maintenance[key]
      )
    }
    expect(zhCN.maintenance.dialogTitle).toBe("已开启系统维护")
    expect(enUS.maintenance.dialogTitle).toBe("System maintenance enabled")
  })

  it("detects supported languages across browser language APIs", () => {
    expect(resolveBrowserLanguage(["en-GB", "zh-CN"], "zh-CN")).toBe("en-US")
    expect(resolveBrowserLanguage(["de-DE", "zh-HK"], "en-US")).toBe("zh-CN")
    expect(resolveBrowserLanguage(undefined, "en-AU")).toBe("en-US")
    expect(resolveBrowserLanguage([], "zh-TW")).toBe("zh-CN")
    expect(resolveBrowserLanguage(["es-MX"], "en-US")).toBe("es-ES")
    expect(resolveBrowserLanguage(["pt-PT"], "en-US")).toBe("pt-BR")
    expect(resolveBrowserLanguage(["fr-CA"], "en-US")).toBe("fr-FR")
    expect(resolveBrowserLanguage(["ja"], "en-US")).toBe("ja-JP")
    expect(resolveBrowserLanguage(["de-DE"], "de-DE")).toBe("en-US")
    expect(resolveBrowserLanguage(undefined, undefined)).toBe("en-US")
  })

  it("does not broadcast a language change when the language is unchanged", async () => {
    await i18n.changeLanguage("zh-CN")
    window.localStorage.removeItem("linksense.language")
    const onLanguageChanged = vi.fn()
    i18n.on("languageChanged", onLanguageChanged)

    try {
      await setAppLanguage("zh-CN")

      expect(onLanguageChanged).not.toHaveBeenCalled()
      expect(document.documentElement.lang).toBe("zh-CN")
      expect(window.localStorage.getItem("linksense.language")).toBe("zh-CN")
    } finally {
      i18n.off("languageChanged", onLanguageChanged)
      window.localStorage.removeItem("linksense.language")
    }
  })

  it("broadcasts one event when the application language changes", async () => {
    await i18n.changeLanguage("zh-CN")
    window.localStorage.removeItem("linksense.language")
    const onLanguageChanged = vi.fn()
    i18n.on("languageChanged", onLanguageChanged)

    try {
      await setAppLanguage("en-US", { persist: false })

      expect(onLanguageChanged).toHaveBeenCalledTimes(1)
      expect(onLanguageChanged).toHaveBeenCalledWith("en-US")
      expect(document.documentElement.lang).toBe("en-US")
      expect(window.localStorage.getItem("linksense.language")).toBeNull()
    } finally {
      i18n.off("languageChanged", onLanguageChanged)
      await i18n.changeLanguage("zh-CN")
      window.localStorage.removeItem("linksense.language")
    }
  })

  it("replaces an unsupported runtime language with the requested language", async () => {
    await i18n.changeLanguage("zh-CN")
    i18n.language = "de-DE"
    const onLanguageChanged = vi.fn()
    i18n.on("languageChanged", onLanguageChanged)

    try {
      await setAppLanguage("zh-CN", { persist: false })

      expect(i18n.language).toBe("zh-CN")
      expect(onLanguageChanged).toHaveBeenCalledTimes(1)
      expect(onLanguageChanged).toHaveBeenCalledWith("zh-CN")
    } finally {
      i18n.off("languageChanged", onLanguageChanged)
      await i18n.changeLanguage("zh-CN")
    }
  })

  it("prefers a validated saved preference over native and browser languages", () => {
    expect(
      resolveInitialLanguage({
        stored: "fr-CA",
        languages: ["pt-BR"],
        language: "pt-BR",
      })
    ).toBe("fr-FR")
  })

  it("falls back to the browser when no valid preference is stored", () => {
    expect(
      resolveInitialLanguage({
        languages: ["pt-BR"],
        language: "en-US",
      })
    ).toBe("pt-BR")
    expect(
      resolveInitialLanguage({
        stored: "not-a-language",
        languages: ["ja-JP"],
        language: "en-US",
      })
    ).toBe("ja-JP")
    expect(
      resolveInitialLanguage({
        languages: undefined,
        language: undefined,
      })
    ).toBe("en-US")
  })

  it("reads only a validated saved preference", () => {
    window.localStorage.removeItem("linksense.language")
    expect(getStoredLanguagePreference()).toBeNull()
    window.localStorage.setItem("linksense.language", "de-DE")
    expect(getStoredLanguagePreference()).toBeNull()
    window.localStorage.setItem("linksense.language", "pt-PT")
    expect(getStoredLanguagePreference()).toBe("pt-BR")
    window.localStorage.removeItem("linksense.language")
  })

  it("keeps the latest overlapping persisted choice", async () => {
    await i18n.changeLanguage("zh-CN")
    window.localStorage.removeItem("linksense.language")

    try {
      await Promise.all([setAppLanguage("fr-FR"), setAppLanguage("ja-JP")])

      expect(i18n.language).toBe("ja-JP")
      expect(document.documentElement.lang).toBe("ja-JP")
      expect(window.localStorage.getItem("linksense.language")).toBe("ja-JP")
    } finally {
      await i18n.changeLanguage("zh-CN")
      window.localStorage.removeItem("linksense.language")
    }
  })

  it("keeps zh-CN and en-US key sets aligned", () => {
    expect(leafKeys(enUS).sort()).toEqual(leafKeys(zhCN).sort())
  })

  it("provides authored translations for every supported locale", () => {
    expect(supportedLanguages).toEqual([
      "zh-CN",
      "en-US",
      "es-ES",
      "pt-BR",
      "fr-FR",
      "ja-JP",
    ])
    expect(i18n.t("common.save", { lng: "es-ES" })).toBe("Guardar")
    expect(i18n.t("common.save", { lng: "pt-BR" })).toBe("Salvar")
    expect(i18n.t("common.save", { lng: "fr-FR" })).toBe("Enregistrer")
    expect(i18n.t("common.save", { lng: "ja-JP" })).toBe("保存")
    expect(i18n.t("auth.sessionExpired", { lng: "es-ES" })).toBe(
      "Tu sesión ha caducado. Vuelve a iniciar sesión."
    )
    expect(i18n.t("auth.sessionExpired", { lng: "pt-BR" })).toBe(
      "Sua sessão expirou. Entre novamente."
    )
    expect(i18n.t("auth.sessionExpired", { lng: "fr-FR" })).toBe(
      "Votre session a expiré. Reconnectez-vous."
    )
    expect(i18n.t("auth.sessionExpired", { lng: "ja-JP" })).toBe(
      "セッションの有効期限が切れました。もう一度ログインしてください。"
    )
    expect(i18n.t("clientUpdate.title", { lng: "es-ES" })).toBe(
      "Sistema actualizado"
    )
  })

  it.each([
    ["es-ES", esES],
    ["pt-BR", ptBR],
    ["fr-FR", frFR],
    ["ja-JP", jaJP],
  ] as const)(
    "preserves interpolation variables in reviewed %s copy",
    (_, resource) => {
      const sourceKeys = new Set(leafKeys(enUS))
      const translatedKeys = new Set(leafKeys(resource))
      const missing = [...sourceKeys].filter((key) => !translatedKeys.has(key))
      const unexpected = [...translatedKeys].filter(
        (key) => !sourceKeys.has(key)
      )
      expect(
        { count: missing.length, sample: missing.slice(0, 20) },
        "Untranslated messages"
      ).toEqual({ count: 0, sample: [] })
      expect(unexpected, "Messages absent from the source catalog").toEqual([])
      for (const [key, translated] of leafEntries(resource)) {
        expect(translated.trim(), key).not.toBe("")
        const source = stringAt(enUS, key)
        expect(source, key).toBeDefined()
        expect(interpolationTokens(translated), key).toEqual(
          interpolationTokens(source ?? "")
        )
        // Product names, URLs and interpolation-only values can legitimately
        // be identical; full English sentences must not masquerade as copies.
        const prose = (source ?? "").replace(
          /\{\{[^{}]+\}\}|https?:\/\/\S+/gu,
          ""
        )
        if ((prose.match(/[A-Za-z]{2,}/gu)?.length ?? 0) >= 5) {
          expect(translated, `Untranslated English sentence: ${key}`).not.toBe(
            source
          )
        }
      }
    }
  )

  it.each(["es-ES", "pt-BR", "fr-FR", "ja-JP"])(
    "uses Chinese only when %s resources are unavailable",
    (locale) => {
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      fallback.removeResourceBundle(locale, "translation")
      expect(fallback.t("settings.general", { lng: locale })).toBe(
        zhCN.settings.general
      )
      expect(
        fallback.t("browserNotifications.settingsTitle", { lng: locale })
      ).toBe(zhCN.browserNotifications.settingsTitle)
    }
  )

  it("localizes every artifact filter and falls back to Chinese for an unsupported language", () => {
    const fileTypes = ["all", ...taskArtifactFileTypeSchema.options]
    expect(Object.keys(zhCN.library.artifacts.fileTypes)).toEqual(fileTypes)
    expect(Object.keys(enUS.library.artifacts.fileTypes)).toEqual(fileTypes)
    for (const key of [
      "library.artifacts.fileTypeLabel",
      ...fileTypes.map((value) => `library.artifacts.fileTypes.${value}`),
    ]) {
      for (const lng of ["zh-CN", "en-US"]) {
        expect(i18n.t(key, { lng })).not.toBe(key)
        expect(i18n.t(key, { lng })).not.toBe("")
      }
      expect(i18n.t(key, { lng: "de-DE" })).toBe(i18n.t(key, { lng: "zh-CN" }))
    }
    expect(i18n.t("library.artifacts.fileTypeLabel", { lng: "en-US" })).toBe(
      "Filter by file type"
    )
    expect(
      i18n.t("library.artifacts.fileTypes.archive", { lng: "zh-CN" })
    ).toBe("压缩包")
  })

  it("labels the reranking switch by when it takes effect", async () => {
    expect(i18n.t("admin.knowledgeModels.enabled", { lng: "zh-CN" })).toBe(
      "检索时启用"
    )
    expect(i18n.t("admin.knowledgeModels.enabled", { lng: "en-US" })).toBe(
      "Enable during search"
    )

    await i18n.changeLanguage("de-DE")
    expect(i18n.t("admin.knowledgeModels.enabled")).toBe("检索时启用")
    await i18n.changeLanguage("zh-CN")
  })

  it("localizes the independent quota management menu", () => {
    expect(i18n.t("quotaManagement.title", { lng: "zh-CN" })).toBe("额度管理")
    expect(i18n.t("quotaManagement.title", { lng: "en-US" })).toBe(
      "Quota management"
    )
  })

  it("localizes administrator update guidance and keeps zh-CN fallback", async () => {
    expect(
      i18n.t("systemUpdate.notice.title", {
        lng: "zh-CN",
        version: "v0.2.0",
      })
    ).toBe("LinkSense v0.2.0 已发布")
    expect(
      i18n.t("systemUpdate.notice.title", {
        lng: "en-US",
        version: "v0.2.0",
      })
    ).toBe("LinkSense v0.2.0 is available")

    await i18n.changeLanguage("de-DE")
    expect(i18n.t("systemUpdate.checkNow")).toBe("立即检查")
    await i18n.changeLanguage("zh-CN")
  })

  it("localizes every built-in application icon scene", () => {
    expect(Object.keys(zhCN.applications.iconPresets)).toEqual([
      ...applicationIconPresets,
    ])
    expect(Object.keys(enUS.applications.iconPresets)).toEqual([
      ...applicationIconPresets,
    ])
  })

  it("keeps browser notification status copy concise in both languages", () => {
    expect(zhCN.browserNotifications.settingsDescription).toContain(
      "未在使用 LinkSense"
    )
    expect(
      i18n.t("browserNotifications.statusCompletedBody", {
        lng: "zh-CN",
      })
    ).toBe("处理成功")
    expect(
      i18n.t("browserNotifications.statusFailedBody", {
        lng: "en-US",
      })
    ).toBe("Processing failed")
    expect(enUS.browserNotifications.settingsDescription).toContain(
      "not actively using LinkSense"
    )
  })

  it("localizes model changes with both model names", () => {
    const params = {
      previousModel: "GPT-5.6 Sol",
      currentModel: "GPT-5.6 Terra",
    }

    expect(
      i18n.t("conversation.modelChanged", { lng: "zh-CN", ...params })
    ).toBe("模型已从 GPT-5.6 Sol 更改为 GPT-5.6 Terra。")
    expect(
      i18n.t("conversation.modelChanged", { lng: "en-US", ...params })
    ).toBe("Model changed from GPT-5.6 Sol to GPT-5.6 Terra.")
  })

  it.each(supportedLanguages)(
    "uses the same two-category password policy for hints and errors in %s",
    (locale) => {
      const message = localizedErrorMessage("PASSWORD_POLICY_VIOLATION", locale)
      const minimum = {
        "zh-CN": /至少包含两类/u,
        "en-US": /at least two/u,
        "es-ES": /al menos dos/u,
        "pt-BR": /pelo menos dois/u,
        "fr-FR": /au moins deux/u,
        "ja-JP": /2種類以上/u,
      }
      expect(message).toMatch(minimum[locale])
      expect(message).toContain("128")
      expect(message).not.toMatch(/Unicode|code points?/iu)
      const fallback = i18n.cloneInstance({ forkResourceStore: true })
      fallback.removeResourceBundle(locale, "translation")
      for (const key of ["auth.passwordPolicy", "errors.passwordPolicy"]) {
        expect(i18n.getResource(locale, "translation", key)).toBe(message)
        if (locale !== "zh-CN") {
          expect(fallback.t(key, { lng: locale })).toBe(
            localizedErrorMessage("PASSWORD_POLICY_VIOLATION", "zh-CN")
          )
        }
      }
    }
  )

  it("uses general-purpose examples for custom instructions", () => {
    expect(zhCN.settings.customInstructionsPlaceholder).toBe(
      "例如：回答时优先使用中文；先给出结论，再补充必要说明。"
    )
    expect(enUS.settings.customInstructionsPlaceholder).toBe(
      "For example: Keep answers concise; lead with the conclusion, then add any necessary details."
    )
    expect(
      [
        zhCN.settings.customInstructionsPlaceholder,
        enUS.settings.customInstructionsPlaceholder,
      ].join(" ")
    ).not.toMatch(/代码|单元测试|\bcode\b|unit tests?/iu)
  })

  it("warns in both locales that switching embedding models requires a full rebuild", () => {
    expect(zhCN.admin.knowledgeModels.embeddingChangeConfirmTitle).toContain(
      "危险操作"
    )
    expect(
      zhCN.admin.knowledgeModels.embeddingChangeConfirmDescription
    ).toContain("必须前往“系统健康”全量重建所有知识库索引")
    expect(zhCN.admin.knowledgeModels.embeddingChangeDangerNotice).toContain(
      "不能只重建部分知识库"
    )
    expect(
      zhCN.admin.knowledgeModels.savedAfterEmbeddingChangeDescription
    ).toContain("系统健康")
    expect(
      enUS.admin.knowledgeModels.embeddingChangeConfirmDescription
    ).toContain("fully rebuild every knowledge-base index")
    expect(enUS.admin.knowledgeModels.embeddingChangeDangerNotice).toContain(
      "dangerous"
    )
    expect(
      enUS.admin.knowledgeModels.savedAfterEmbeddingChangeDescription
    ).toContain("System health")
  })

  it("uses conversation terminology only for models, naming frequency, chat-based app creation, debug and public knowledge conversations", () => {
    const allowedChineseConversationTerms = new Set([
      zhCN.publicKnowledge.conversations,
      zhCN.publicKnowledge.defaultInstructions,
      zhCN.publicKnowledge.retention,
      zhCN.publicKnowledge.privacy,
      zhCN.publicKnowledge.newConversation,
      zhCN.publicKnowledge.empty,
      zhCN.publicKnowledge.selectConversation,
      "首次对话时",
      "每次对话时",
      "用对话创建应用",
      "开始对话",
      "创建公开网站或动态应用。可在对话里补充账号、数据和业务需求。",
      "显示对话",
      "安装后使用创建者提供的应用资源。以后有新版本时，需要你手动安装更新；对话和工作文件会保留。",
      "更新会覆盖你对应用内容的修改，保留对话、工作文件和个人凭据。请先结束该应用的所有正式任务。",
      "首次对话时命名，或随每次新消息更新。手动修改的名称不会被覆盖。",
      "对话模型",
      "对话可选",
      "对话默认模型",
      "对话与系统模型选择",
      "对话可选：{{name}}",
      "拖动左侧手柄或在操作菜单中上下移动。输入框按渠道顺序、渠道内模型顺序展示已开启“对话可选”的模型。",
      "对话默认模型用于用户尚未选择模型时；任务自动命名模型用于生成任务名称。",
      "集中管理对话、知识检索等模型及其服务渠道。用户选择模型后，系统会自动使用对应服务；管理员可为每个对话模型设置可选的推理强度。",
      "适合原生支持 Responses 的服务，可使用完整的对话和工具能力。",
      "这里的模型共用当前渠道的连接地址和密钥。对话模型可设置是否出现在用户的模型选项中；知识检索等模型会由系统按需使用。",
      "启用后，系统会理解文档中的图片，帮助用户搜到图片里的信息。请从支持图片理解的对话模型中选择一个。",
      "至少需要保留一个\u201c对话可选\u201d的对话模型。",
      "模型设置当前为只读。你可以查看现有内容，但不能新增、编辑、删除模型或调整\u201c对话可选\u201d状态。",
    ])
    expect(
      leafStrings(zhCN).filter(
        (value) =>
          value.replaceAll("调试对话", "").includes("对话") &&
          !allowedChineseConversationTerms.has(value)
      )
    ).toEqual([])
    expect(
      leafStrings(enUS).filter((value) => /\bthreads?\b/iu.test(value))
    ).toEqual([])
  })

  it("keeps model-setting descriptions focused on user outcomes", () => {
    const chineseDescriptions = leafStrings({
      modelProvider: zhCN.admin.modelProvider,
      knowledgeModels: zhCN.admin.knowledgeModels,
      imageUnderstanding: zhCN.admin.imageUnderstanding,
      imageGeneration: zhCN.admin.imageGeneration,
    })
    const englishDescriptions = leafStrings({
      modelProvider: enUS.admin.modelProvider,
      knowledgeModels: enUS.admin.knowledgeModels,
      imageUnderstanding: enUS.admin.imageUnderstanding,
      imageGeneration: enUS.admin.imageGeneration,
    })

    expect(chineseDescriptions.join(" ")).not.toMatch(
      /上游|执行引擎|RRF|MCP|Skill|适配|结构化输出|真实探测|部署约束/iu
    )
    expect(englishDescriptions.join(" ")).not.toMatch(
      /upstream|execution engine|RRF|MCP|Skill|adapter|structured output|live probe|deployment constraints/iu
    )
  })

  it("does not expose the internal execution platform in user-visible translations", () => {
    expect(leafStrings(zhCN).filter((value) => /codex/iu.test(value))).toEqual(
      []
    )
    expect(leafStrings(enUS).filter((value) => /codex/iu.test(value))).toEqual(
      []
    )
  })

  it("explains that task deletion does not reduce usage history in both languages", () => {
    expect(zhCN.usage.tasksHint).toContain("后续删除不影响历史统计")
    expect(zhCN.usage.turnsHint).toContain("后续删除不影响历史统计")
    expect(zhCN.usage.tokenCompositionNote).toContain("后续删除任务不会回减")
    expect(enUS.usage.tasksHint).toContain(
      "later deletion does not change history"
    )
    expect(enUS.usage.turnsHint).toContain(
      "later deletion does not change history"
    )
    expect(enUS.usage.tokenCompositionNote).toContain(
      "later task deletion does not reduce history"
    )
  })

  it("keeps publication governance and catalog categories distinct from the workspace name", () => {
    expect(
      leafStrings(zhCN).filter((value) => /(商店|商城)/u.test(value))
    ).toEqual([])
    expect(
      leafStrings(enUS).filter((value) =>
        /\b(?:marketplace|store)\b/iu.test(value)
      )
    ).toEqual([])
    expect(zhCN.nav.adminCapabilities).toBe("插件中心")
    expect(zhCN.marketplace.adminTitle).toBe("插件中心")
    expect(zhCN.marketplace.catalogTabs).toEqual({
      plugin: "插件",
      skill: "技能",
      connector: "连接器",
      mcp: "MCP",
      application: "应用",
    })
    expect(enUS.nav.adminCapabilities).toBe("Plugin Center")
    expect(enUS.marketplace.adminTitle).toBe("Plugin Center")
    expect(enUS.marketplace.catalogTabs).toEqual({
      plugin: "Plugins",
      skill: "Skills",
      connector: "Connectors",
      mcp: "MCP",
      application: "Applications",
    })
    expect(
      leafStrings(zhCN).filter((value) => value.includes("技能中心"))
    ).toEqual([])
    expect(
      leafStrings(enUS).filter((value) => /Skill Center/iu.test(value))
    ).toEqual([])
  })

  it.each([
    ["zh-CN", "应用与工具"],
    ["en-US", "Apps & Tools"],
    ["es-ES", "Apps y herramientas"],
    ["pt-BR", "Apps e ferramentas"],
    ["fr-FR", "Applications et outils"],
    ["ja-JP", "アプリとツール"],
  ])("uses the localized workspace name in %s", (locale, label) => {
    const keys = [
      "nav.capabilities",
      "marketplace.title",
      "marketplace.backToCenter",
      "marketplace.catalogTabsLabel",
      "marketplace.noPublishableSource",
    ]
    const fallback = i18n.cloneInstance({ forkResourceStore: true })
    if (locale !== "zh-CN") fallback.removeResourceBundle(locale, "translation")
    for (const key of keys) {
      expect(i18n.getResource(locale, "translation", key)).toContain(label)
      expect(fallback.t(key, { lng: locale })).toContain("应用与工具")
    }
  })

  it.each(supportedLanguages)(
    "keeps retired update actions readable only in historical rows in %s",
    (locale) => {
      const t = i18n.getFixedT(locale)
      const codes = auditActionOptions(t).map(({ code }) => code)
      const retired = "community_statistics_updated"
      expect(codes).not.toContain(retired)
      expect(codes).toContain("system_update_settings_updated")
      expect(translateAuditValue(t, "actions", retired)).toBe(
        i18n.getResource(locale, "translation", "auditValues.actions." + retired)
      )
    }
  )

  it("uses audit log terminology in navigation and page titles", () => {
    expect(zhCN.nav.audit).toBe("审计日志")
    expect(zhCN.settings.auditDescription).toBe("查询跨用户审计日志")
    expect(zhCN.admin.auditTitle).toBe("审计日志")
    expect(enUS.nav.audit).toBe("Audit logs")
    expect(enUS.settings.auditDescription).toBe("Query cross-user audit logs")
    expect(enUS.admin.auditTitle).toBe("Audit logs")
    expect(zhCN.admin.auditDetailsTitle).toBe("审计日志详情")
    expect(enUS.admin.auditDetailsTitle).toBe("Audit log details")
    expect(zhCN.admin.auditConversationDetailsTitle).toBe("任务执行详情")
    expect(enUS.admin.auditConversationDetailsTitle).toBe(
      "Task execution details"
    )
    expect(zhCN.admin.retainedArtifactDetailsTitle).toBe("已删除任务产物详情")
    expect(enUS.admin.retainedArtifactDetailsTitle).toBe(
      "Deleted-task artifact details"
    )
  })

  it("keeps the publication review notice neutral in both languages", () => {
    expect(zhCN.marketplace.reviewPolicyNotice).toBe(
      "每一个新发布都必须重新审核；审核通过后不会自动更新已有安装。"
    )
    expect(enUS.marketplace.reviewPolicyNotice).toBe(
      "Every new release is reviewed again. Approved releases never auto-update existing installations."
    )
  })

  it("uses model channels as the managed concept while keeping Base URL as a channel field", () => {
    expect(zhCN.admin.modelProvider.providers).toBe("模型渠道列表")
    expect(zhCN.admin.modelTabs.imageGeneration).toBe("图片生成模型")
    expect(zhCN.admin.modelProvider.addProvider).toBe("添加模型渠道")
    expect(zhCN.admin.modelProvider.providerTitle).toBe("模型渠道 {{index}}")
    expect(zhCN.admin.modelProvider.providerName).toBe("渠道名称")
    expect(zhCN.admin.modelProvider.renameProviderTitle).toBe("重命名模型渠道")
    expect(zhCN.admin.modelProvider.showInComposer).toBe("对话可选")
    expect(zhCN.admin.modelProvider.selectedEfforts).toBe("已选择 {{count}} 项")
    expect(zhCN.admin.modelProvider.baseUrl).toBe("Base URL")
    expect(zhCN.admin.modelProvider.apiKey).toBe("API_KEY")
    expect(zhCN.admin.modelProvider.apiKeyConfiguredHint).toBe(
      "密钥已安全保存。只有需要更换时才输入新密钥。"
    )
    expect(zhCN.admin.modelProvider.titleModel).toBe("任务自动命名模型")
    expect(zhCN.admin.imageGeneration.title).toBe("图片生成模型")
    expect(zhCN.admin.imageGeneration.providers.alibaba_bailian).toBe(
      "阿里云百炼"
    )
    expect(zhCN.usage.workloads.task_title_generation).toBe("任务自动命名")
    expect(zhCN.usage.workloads.image_generation).toBe("图片生成")
    expect(zhCN.usage.modelKinds.image).toBe("图片模型")
    expect(zhCN.errors.lastModelRequired).toBe(
      "至少需要保留一个“对话可选”的对话模型。"
    )
    expect(enUS.admin.modelProvider.providers).toBe("Model channels")
    expect(enUS.admin.modelTabs.imageGeneration).toBe("Image generation model")
    expect(enUS.admin.modelProvider.addProvider).toBe("Add model channel")
    expect(enUS.admin.modelProvider.providerTitle).toBe(
      "Model channel {{index}}"
    )
    expect(enUS.admin.modelProvider.providerName).toBe("Channel name")
    expect(enUS.admin.modelProvider.renameProviderTitle).toBe(
      "Rename model channel"
    )
    expect(enUS.admin.modelProvider.showInComposer).toBe(
      "Available in conversations"
    )
    expect(enUS.admin.modelProvider.selectedEfforts).toBe("{{count}} selected")
    expect(enUS.admin.modelProvider.baseUrl).toBe("Base URL")
    expect(enUS.admin.modelProvider.apiKey).toBe("API_KEY")
    expect(enUS.admin.modelProvider.apiKeyConfiguredHint).toBe(
      "The key is stored securely. Enter a new key only when replacing it."
    )
    expect(enUS.admin.modelProvider.titleModel).toBe("Task auto-naming model")
    expect(enUS.admin.imageGeneration.title).toBe("Image generation model")
    expect(enUS.admin.imageGeneration.providers.alibaba_bailian).toBe(
      "Alibaba Cloud Bailian"
    )
    expect(zhCN.admin.modelProvider.supportsImageInput).toBe("支持图片理解")
    expect(enUS.admin.modelProvider.supportsImageInput).toBe(
      "Supports image understanding"
    )
    expect(enUS.usage.workloads.task_title_generation).toBe("Task auto naming")
    expect(enUS.usage.workloads.image_generation).toBe("Image generation")
    expect(enUS.usage.modelKinds.image).toBe("Image model")
    expect(enUS.errors.lastModelRequired).toBe(
      "At least one chat model must remain available in conversations."
    )
  })

  it("uses an ellipsis for page-loading labels", () => {
    expect(zhCN.common.pageLoading).toBe("正在加载…")
    expect(enUS.common.pageLoading).toBe("Loading…")
  })

  it("localizes session restoration failures", () => {
    expect(zhCN.auth.sessionRestoreFailed).toBe(
      "登录状态恢复失败，请检查网络后重试。"
    )
    expect(enUS.auth.sessionRestoreFailed).toBe(
      "Your sign-in session could not be restored. Check your connection and try again."
    )
  })

  it("uses title case for shared English action labels", () => {
    expect(enUS.common.gotIt).toBe("Got It")
    expect(enUS.common.signOut).toBe("Sign Out")
    expect(enUS.common.more).toBe("More Actions")
    expect(enUS.conversation.goal.details).toBe("View Goal Details")
  })

  it("localizes the user group multi-select in both languages", () => {
    expect(zhCN.admin.members).toBe("成员数")
    expect(zhCN.admin.groupMembersEmpty).toBe("该用户组暂无成员。")
    expect(zhCN.admin.selectGroups).toBe("选择用户组")
    expect(zhCN.admin.searchGroups).toBe("搜索用户组")
    expect(zhCN.admin.groupSearchEmpty).toBe("未找到匹配的用户组。")
    expect(enUS.admin.selectGroups).toBe("Select user groups")
    expect(enUS.admin.searchGroups).toBe("Search user groups")
    expect(enUS.admin.groupSearchEmpty).toBe("No matching user groups found.")
    expect(enUS.admin.members).toBe("Members")
    expect(enUS.admin.groupMembersEmpty).toBe("This user group has no members.")
  })

  it("localizes the combined groups and users management surface", () => {
    expect(zhCN.nav.usersAndGroups).toBe("用户与用户组")
    expect(zhCN.settings.usersAndGroupsDescription).toBe(
      "管理用户账号、角色、状态和用户组成员"
    )
    expect(zhCN.admin.usersAndGroupsTitle).toBe("用户与用户组")
    expect(zhCN.admin.usersAndGroupsTabsLabel).toBe("用户与用户组管理")
    expect(enUS.nav.usersAndGroups).toBe("Users & groups")
    expect(enUS.settings.usersAndGroupsDescription).toBe(
      "Manage user accounts, roles, status, and group membership"
    )
    expect(enUS.admin.usersAndGroupsTitle).toBe("Users & groups")
    expect(enUS.admin.usersAndGroupsTabsLabel).toBe(
      "Users and groups management"
    )
  })

  it("uses explicit navigation names for plugin credentials and archived tasks", () => {
    expect(zhCN.settings.credentials).toBe("插件凭据")
    expect(zhCN.credential.title).toBe("插件凭据")
    expect(zhCN.nav.archived).toBe("已归档任务")
    expect(zhCN.conversation.clearArchived).toBe("清除全部")
    expect(zhCN.conversation.archivedTaskCount_one).toBe("{{count}} 个任务")
    expect(zhCN.conversation.archivedTaskCount_other).toBe("{{count}} 个任务")
    expect(zhCN.conversation.unarchiveNamed).toContain("{{title}}")
    expect(zhCN.conversation.searchTitle).toBe("搜索")
    expect(zhCN.conversation.archivedSearchPlaceholder).toContain("已归档任务")
    expect(zhCN.conversation.archivedSortNewest).toBe("最近更新")
    expect(zhCN.conversation.archivedAllProjects).toBe("所有项目")
    expect(zhCN.conversation.archivedSearchEmpty).toContain("符合条件")
    expect(zhCN.conversation.searchEmpty).toBe("没有找到结果")
    expect(zhCN.conversation.clearArchivedDescription).toContain(
      "其他未归档任务不受影响"
    )
    expect(zhCN.conversation.clearArchivedDescription).toContain(
      "应用、开发草稿及其调试对话记录会保留"
    )
    expect(zhCN.conversation.clearingArchived).toBe("正在清除已归档任务…")
    expect(enUS.settings.credentials).toBe("Plugin credentials")
    expect(enUS.credential.title).toBe("Plugin credentials")
    expect(enUS.nav.archived).toBe("Archived tasks")
    expect(enUS.conversation.clearArchived).toBe("Clear all")
    expect(enUS.conversation.archivedTaskCount_one).toBe("{{count}} task")
    expect(enUS.conversation.archivedTaskCount_other).toBe("{{count}} tasks")
    expect(enUS.conversation.unarchiveNamed).toContain("{{title}}")
    expect(enUS.conversation.searchTitle).toBe("Search")
    expect(enUS.conversation.archivedSearchPlaceholder).toContain(
      "archived task"
    )
    expect(enUS.conversation.archivedSortNewest).toBe("Recently updated")
    expect(enUS.conversation.archivedAllProjects).toBe("All projects")
    expect(enUS.conversation.archivedSearchEmpty).toContain("filters")
    expect(enUS.conversation.searchEmpty).toBe("No results found")
    expect(enUS.conversation.clearArchivedDescription).toContain(
      "Other active tasks are not affected"
    )
    expect(enUS.conversation.clearArchivedDescription).toContain(
      "Applications, development drafts and debug conversation history remain available in My applications"
    )
    expect(enUS.conversation.clearingArchived).toBe("Clearing archived tasks…")
  })

  it("localizes partial archived cleanup and falls back to Chinese", () => {
    const values = { deleted: 1, remaining: 2 }
    expect(
      i18n.getFixedT("zh-CN")("conversation.clearArchivedPartial", values)
    ).toContain("已清除 1 个任务，2 个任务暂未清除")
    expect(
      i18n.getFixedT("en-US")("conversation.clearArchivedPartial", values)
    ).toContain("Cleared 1 tasks; 2 tasks could not be cleared yet")
    expect(
      i18n.getFixedT("de-DE")("conversation.clearArchivedPartial", values)
    ).toBe(i18n.getFixedT("zh-CN")("conversation.clearArchivedPartial", values))
    expect(i18n.getFixedT("de-DE")("conversation.clearArchivedBusy")).toBe(
      zhCN.conversation.clearArchivedBusy
    )
    expect(enUS.conversation.clearArchivedBusy).toContain(
      "being processed or stopped"
    )
  })

  it("localizes desktop sidebar and automation notification controls", () => {
    expect(zhCN.nav.automations).toBe("自动化")
    expect(enUS.nav.automations).toBe("Automations")
    expect(zhCN.nav.knowledgeBases).toBe("资料库")
    expect(enUS.nav.knowledgeBases).toBe("Resource library")
    expect(zhCN.library.title).toBe("资料库")
    expect(enUS.library.title).toBe("Resource library")
    expect(zhCN.library.tabsLabel).toBe("资料库内容")
    expect(enUS.library.tabsLabel).toBe("Resource library content")
    expect(i18n.getFixedT("de-DE")("nav.knowledgeBases")).toBe("资料库")
    expect(i18n.getFixedT("de-DE")("library.title")).toBe("资料库")
    expect(i18n.getFixedT("de-DE")("library.tabsLabel")).toBe("资料库内容")
    expect(zhCN.library.tabs.artifacts).toBe("任务产物")
    expect(enUS.library.tabs.artifacts).toBe("Task artifacts")
    expect(zhCN.library.artifacts.loadingMore).toBe("正在加载更多…")
    expect(enUS.library.artifacts.loadingMore).toBe("Loading more…")
    expect(zhCN.nav.helpCenter).toBe("帮助中心")
    expect(zhCN.nav.helpCenterNewTab).toBe("在新标签页打开帮助中心")
    expect(enUS.nav.helpCenter).toBe("Help Center")
    expect(enUS.nav.helpCenterNewTab).toBe("Open Help Center in a new tab")
    expect(zhCN.support.help).toBe("使用帮助")
    expect(zhCN.support.feedbackTitle).toBe("提交反馈")
    expect(zhCN.support.feedbackPlaceholder).toBe(
      "描述你的反馈，或直接粘贴文本及图片…"
    )
    expect(enUS.support.help).toBe("User guide")
    expect(enUS.support.feedbackTitle).toBe("Submit feedback")
    expect(enUS.support.feedbackPlaceholder).toBe(
      "Describe your feedback or paste text and images…"
    )
    expect(zhCN.nav.feedback).toBe("用户反馈")
    expect(enUS.nav.feedback).toBe("User feedback")
    expect(zhCN.support.feedbackImagesHint).toContain("{{count}}")
    expect(enUS.support.feedbackImagesHint).toContain("PNG")
    expect(zhCN.adminFeedback.deleteLabel).toContain("{{name}}")
    expect(zhCN.adminFeedback.deleteDescription).toContain("无法撤销")
    expect(enUS.adminFeedback.deleteLabel).toContain("{{name}}")
    expect(enUS.adminFeedback.deleteDescription).toContain("cannot be undone")
    expect(zhCN.automation.newTaskHint).toContain("只创建一次")
    expect(enUS.automation.newTaskHint).toContain("created and pinned once")
    expect(zhCN.automation.runNowLoading).toBe("正在执行自动化…")
    expect(enUS.automation.runNowLoading).toBe("Running automation…")
    expect(zhCN.nav.collapseSidebar).toBe("折叠侧边栏")
    expect(zhCN.nav.expandSidebar).toBe("展开侧边栏")
    expect(enUS.nav.collapseSidebar).toBe("Collapse sidebar")
    expect(enUS.nav.expandSidebar).toBe("Expand sidebar")
    expect(zhCN.nav.automationNotifications).toBe("自动化通知")
    expect(zhCN.nav.automationNotificationsUnread).toContain("未读任务")
    expect(enUS.nav.automationNotifications).toBe("Automation notifications")
    expect(enUS.nav.automationNotificationsUnread).toContain("unread")
    expect(zhCN.nav.unreadCompletion).toBe("任务已完成，尚未查看")
    expect(enUS.nav.unreadCompletion).toBe("Task completed and not yet viewed")
    expect(zhCN.nav.unreadFailure).toBe("任务执行失败，尚未查看")
    expect(enUS.nav.unreadFailure).toBe("Task failed and has not been viewed")
  })

  it("localizes the sign-out confirmation", () => {
    expect(zhCN.auth.signOutTitle).toBe("退出登录？")
    expect(zhCN.auth.signOutDescription).toContain("{{productName}}")
    expect(enUS.auth.signOutTitle).toBe("Sign out?")
    expect(enUS.auth.signOutDescription).toContain("{{productName}}")
  })

  it("localizes the searchable knowledge sharing multi-select", () => {
    expect(zhCN.knowledge.share.searchUserPlaceholder).toBe(
      "搜索用户名称或邮箱…"
    )
    expect(zhCN.knowledge.share.searchGroupPlaceholder).toBe("搜索用户组名称…")
    expect(zhCN.knowledge.share.removeTarget).toBe("移除共享对象 {{name}}")
    expect(enUS.knowledge.share.searchUserPlaceholder).toBe(
      "Search users by name or email…"
    )
    expect(enUS.knowledge.share.searchGroupPlaceholder).toBe(
      "Search user groups by name…"
    )
    expect(enUS.knowledge.share.removeTarget).toBe("Remove recipient {{name}}")
  })

  it("localizes knowledge folder expansion controls", () => {
    expect(zhCN.knowledge.directory.expandFolder).toBe("展开目录 {{name}}")
    expect(zhCN.knowledge.directory.collapseFolder).toBe("收起目录 {{name}}")
    expect(enUS.knowledge.directory.expandFolder).toBe("Expand folder {{name}}")
    expect(enUS.knowledge.directory.collapseFolder).toBe(
      "Collapse folder {{name}}"
    )
    expect(zhCN.knowledge.directory.showFolders).toBe("显示目录")
    expect(enUS.knowledge.directory.showFolders).toBe("Show folders")
  })

  it("localizes knowledge-base source labels", () => {
    expect(zhCN.knowledge.sourceType.label).toBe("来源：{{source}}")
    expect(zhCN.knowledge.sourceType.local).toBe("本地")
    expect(zhCN.knowledge.sourceType.sharepoint).toBe("SharePoint")
    expect(enUS.knowledge.sourceType.label).toBe("Source: {{source}}")
    expect(enUS.knowledge.sourceType.local).toBe("Local")
    expect(enUS.knowledge.sourceType.sharepoint).toBe("SharePoint")
    expect(zhCN.knowledge.create.syncFrequency).toEqual({
      daily: "每天",
      weekly: "每周",
      monthly: "每月",
    })
    expect(enUS.knowledge.create.syncFrequency).toEqual({
      daily: "Daily",
      weekly: "Weekly",
      monthly: "Monthly",
    })
    expect(zhCN.knowledge.create.syncWeekdayLabel).toBe("星期")
    expect(enUS.knowledge.create.syncWeekdayLabel).toBe("Weekday")
    expect(zhCN.knowledge.create.syncTimeZone).toContain("{{timeZone}}")
    expect(enUS.knowledge.create.syncTimeZone).toContain("{{timeZone}}")
  })

  it("uses task-oriented composer placeholder copy in both languages", () => {
    expect(zhCN.conversation.placeholder).toBe(
      "描述你希望 {{productName}} 完成的任务…"
    )
    expect(enUS.conversation.placeholder).toBe(
      "Describe what you want {{productName}} to do…"
    )
    expect(
      i18n.t("conversation.placeholder", {
        lng: "zh-CN",
        productName: "MOSS",
      })
    ).toBe("描述你希望 MOSS 完成的任务…")
    expect(
      i18n.t("conversation.placeholder", {
        lng: "en-US",
        productName: "MOSS",
      })
    ).toBe("Describe what you want MOSS to do…")
  })

  it("localizes Markdown table controls in both languages", () => {
    expect(zhCN.conversation.copyCode).toBe("复制代码")
    expect(zhCN.conversation.copyTable).toBe("复制表格")
    expect(zhCN.conversation.tableScrollHint).toBe("左右滑动查看完整内容")
    expect(zhCN.conversation.expandTable).toBe("放大查看表格")
    expect(zhCN.conversation.tableDialogTitle).toBe("完整表格")
    expect(enUS.conversation.copyCode).toBe("Copy code")
    expect(enUS.conversation.copyTable).toBe("Copy table")
    expect(enUS.conversation.tableScrollHint).toBe(
      "Scroll sideways to see the full table"
    )
    expect(enUS.conversation.expandTable).toBe("Open table in a larger view")
    expect(enUS.conversation.tableDialogTitle).toBe("Full table")
  })

  it("localizes the inline HTML generation hint", () => {
    expect(zhCN.conversation.inlineHtmlPreview.generatingHint).toBe(
      "正在生成中，可能需要一些时间"
    )
    expect(enUS.conversation.inlineHtmlPreview.generatingHint).toBe(
      "Generating now, this may take a little while"
    )
  })

  it.each([
    ["zh-CN", "正在重试", "正在重试（2/5）"],
    ["en-US", "Retrying", "Retrying (2/5)"],
    ["es-ES", "Reintentando", "Reintentando (2/5)"],
    ["pt-BR", "Tentando novamente", "Tentando novamente (2/5)"],
    ["fr-FR", "Nouvelle tentative", "Nouvelle tentative (2/5)"],
    ["ja-JP", "再試行中", "再試行中（2/5）"],
  ])("localizes the native retry notice in %s", (lng, retrying, count) => {
    expect(i18n.t("conversation.activities.retrying", { lng })).toBe(retrying)
    expect(
      i18n.t("conversation.activities.retryingAttempt", {
        lng,
        attempt: 2,
        total: 5,
      })
    ).toBe(count)
    expect(
      i18n.t("conversation.activities.retryingAttempt", {
        lng: "de-DE",
        attempt: 2,
        total: 5,
      })
    ).toBe("正在重试（2/5）")
  })

  it("uses generic public terminology instead of school-limited wording", () => {
    // Microsoft's work or school account is an identity type, not a product audience restriction.
    expect(
      leafStrings(zhCN).filter((value) =>
        /(学校|全校|校园|校级|校方|校内|校外|院校)/u.test(
          value.replaceAll("工作或学校账号", "")
        )
      )
    ).toEqual([])
    expect(
      leafStrings(enUS).filter((value) =>
        /\b(?:school|school-wide|campus|campuses)\b/iu.test(
          value.replaceAll("work or school accounts", "")
        )
      )
    ).toEqual([])
  })

  it("localizes the supported reasoning levels and falls back to zh-CN", async () => {
    expect(zhCN.reasoningEffort.low).toBe("轻量")
    expect(zhCN.reasoningEffort.max).toBe("最高")
    expect(zhCN.reasoningEffort.ultra).toBe("极致")
    expect(enUS.reasoningEffort.low).toBe("Light")
    expect(enUS.reasoningEffort.max).toBe("Max")
    expect(enUS.reasoningEffort.ultra).toBe("Ultra")

    await i18n.changeLanguage("de-DE")
    expect(i18n.t("reasoningEffort.ultra")).toBe("极致")
    await i18n.changeLanguage("zh-CN")
  })

  it("falls back to zh-CN for a missing English key", async () => {
    await i18n.changeLanguage("en-US")
    i18n.addResource("zh-CN", "translation", "test.fallbackOnly", "中文兜底")
    expect(i18n.t("test.fallbackOnly")).toBe("中文兜底")
  })
})
