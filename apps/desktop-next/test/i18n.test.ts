import assert from 'node:assert/strict'
import test from 'node:test'
import { createInstance } from 'i18next'

import { enUS } from '../src/renderer/src/i18n/en-US.ts'
import {
  normalizeLanguage,
  resolveBrowserLanguage,
  resolveInitialLanguage,
} from '../src/renderer/src/i18n/language.ts'
import { zhCN } from '../src/renderer/src/i18n/zh-CN.ts'

const messagesByLocale = {
  'zh-CN': zhCN,
  'en-US': enUS,
} as const

function flattenMessages(value: unknown, prefix = ''): Map<string, string> {
  const messages = new Map<string, string>()
  if (typeof value === 'string') {
    messages.set(prefix, value)
    return messages
  }
  if (!value || typeof value !== 'object') return messages
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key
    for (const [childPath, childValue] of flattenMessages(child, path)) {
      messages.set(childPath, childValue)
    }
  }
  return messages
}

function placeholders(value: string): string[] {
  return [...value.matchAll(/{{\s*([a-zA-Z0-9_]+)\s*}}/g)]
    .map((match) => match[1])
    .sort()
}

test('local setup names the CLI without requiring a LinkSense sign-in', () => {
  for (const messages of Object.values(messagesByLocale)) {
    assert.doesNotMatch(messages.settings.localProviders.install, /LinkSense/u)
    assert.match(messages.settings.localProviders.install, /{{name}}/)
  }
})

test('every locale distinguishes local Magpie, DeepSeek account access and API billing', () => {
  for (const messages of Object.values(messagesByLocale)) {
    assert.match(messages.models.magpieLocal, /Magpie/u)
    assert.match(messages.models.deepSeekApi, /API/u)
    assert.ok(messages.models.required && messages.models.selectForHistory)
    assert.match(messages.models.managed, /LinkSense/u)
    assert.match(messages.runtimeSetup.builtin, /{{version}}/)
    assert.ok(!('nativeSource' in messages.models || 'useServerModel' in messages.models))
    assert.ok(!('dsh' in messages.runtimeSetup))
  }
})

test('all locales expose the same non-empty translation keys', () => {
  const reference = flattenMessages(enUS)
  const referenceKeys = [...reference.keys()].sort()

  for (const [locale, messages] of Object.entries(messagesByLocale)) {
    const translated = flattenMessages(messages)
    assert.deepEqual(
      [...translated.keys()].sort(),
      referenceKeys,
      `${locale} key set diverges from en-US`,
    )
    for (const key of referenceKeys) {
      assert.notEqual(translated.get(key)?.trim(), '', `${locale}.${key} is empty`)
      assert.deepEqual(
        placeholders(translated.get(key) ?? ''),
        placeholders(reference.get(key) ?? ''),
        `${locale}.${key} changes interpolation parameters`,
      )
    }
  }
})

test('the provider name placeholder uses DeepSeek in every locale', () => {
  for (const [locale, messages] of Object.entries(messagesByLocale)) {
    assert.equal(messages.models.namePlaceholder, 'DeepSeek', locale)
  }
})

test('folder browsing labels name the target in every language and fall back to Chinese', async () => {
  const i18n = createInstance()
  await i18n.init({
    lng: 'zh-CN', fallbackLng: 'zh-CN',
    resources: Object.fromEntries(Object.entries(messagesByLocale).map(([locale, translation]) => [locale, { translation }])),
  })
  const label = (lng: string) => i18n.t('chat.composer.browseFolder', { lng, name: 'assets' })
  for (const locale of Object.keys(messagesByLocale)) assert.match(label(locale), /assets/u, locale)
  assert.equal(label('unknown'), '浏览文件夹 assets')
})

test('file review counts resolve in all desktop languages and the default fallback', async () => {
  const i18n = createInstance()
  await i18n.init({
    lng: 'zh-CN', fallbackLng: 'zh-CN',
    resources: Object.fromEntries(Object.entries(messagesByLocale).map(([locale, translation]) => [locale, { translation }])),
  })
  for (const locale of Object.keys(messagesByLocale)) {
    const t = i18n.getFixedT(locale, 'translation', 'changeReview')
    assert.match(t('files', { count: 1 }), /1/u, locale)
    assert.match(t('files', { count: 5 }), /5/u, locale)
    assert.match(t('knownLineCounts', { added: '7', removed: '2' }), /7.*2/u, locale)
  }
  assert.equal(i18n.getFixedT('unknown')('changeReview.files', { count: 5 }), '5 个文件有改动')
})

test('context usage labels distinguish estimates from provider counts in every locale and the fallback', async () => {
  const i18n = createInstance()
  await i18n.init({
    lng: 'zh-CN', fallbackLng: 'zh-CN',
    resources: Object.fromEntries(Object.entries(messagesByLocale).map(([locale, translation]) => [locale, { translation }])),
  })
  for (const [locale, messages] of Object.entries(messagesByLocale)) {
    const t = i18n.getFixedT(locale, 'translation', 'contextUsage')
    assert.equal(t('lastRequest'), messages.contextUsage.lastRequest)
    assert.match(t('tokenCount', { used: '52k' }), /52k/u)
    assert.notEqual(t('measurement.estimated'), t('measurement.provider'))
  }
  assert.equal(i18n.t('contextUsage.measurement.estimated', { lng: 'unknown' }), '估算')
})

test('cloud exports and turn timings resolve in all desktop languages with a Chinese fallback', async () => {
  const i18n = createInstance()
  await i18n.init({
    lng: 'zh-CN', fallbackLng: 'zh-CN',
    resources: Object.fromEntries(Object.entries(messagesByLocale).map(([locale, translation]) => [locale, { translation }])),
  })
  for (const [locale, messages] of Object.entries(messagesByLocale)) {
    const t = i18n.getFixedT(locale)
    assert.equal(t('sessionExport.generatedFile'), messages.sessionExport.generatedFile, locale)
    assert.match(t('sessionDetails.timedTurns', { count: 1 }), /1/u, locale)
    assert.match(t('sessionDetails.timedTurns', { count: 5 }), /5/u, locale)
  }
  assert.equal(i18n.getFixedT('unknown')('sessionDetails.timedTurns', { count: 5 }), '5 轮已计时')
})

test('the API key control has distinct reveal and conceal labels in every locale', () => {
  for (const [locale, { models }] of Object.entries(messagesByLocale)) {
    assert.match(models.showApiKey, /API/, locale)
    assert.match(models.hideApiKey, /API/, locale)
    assert.notEqual(models.showApiKey, models.hideApiKey, locale)
  }
})

test('local capabilities distinguish linking, revocation and review in all locales and fallback', async () => {
  const i18n = createInstance()
  await i18n.init({
    lng: 'zh-CN', fallbackLng: 'zh-CN',
    resources: Object.fromEntries(Object.entries(messagesByLocale).map(([locale, translation]) => [locale, { translation }])),
  })
  for (const [locale, messages] of Object.entries(messagesByLocale)) {
    const t = i18n.getFixedT(locale, 'translation', 'settings.codexCapabilities')
    assert.equal(t('global'), messages.settings.codexCapabilities.global)
    assert.match(t('description'), /MCP/)
    assert.doesNotMatch(t('description'), /Codex/)
    assert.equal(t('codexRequired'), messages.settings.codexCapabilities.codexRequired)
    assert.match(t('codexRequired'), /Codex/)
    assert.match(t('trustTitle', { name: 'Sample' }), /Sample/)
    assert.notEqual(t('importName', { name: 'Sample' }), t('unlink', { name: 'Sample' }))
    assert.notEqual(t('changed'), t('linked'))
  }
  assert.equal(i18n.t('settings.codexCapabilities.global', { lng: 'it-IT' }), messagesByLocale['zh-CN'].settings.codexCapabilities.global)
  assert.equal(i18n.t('settings.codexCapabilities.codexRequired', { lng: 'it-IT' }),
    messagesByLocale['zh-CN'].settings.codexCapabilities.codexRequired)
})

test('computer permissions distinguish macOS access from task approval in every locale', async () => {
  const i18n = createInstance()
  await i18n.init({
    lng: 'zh-CN',
    fallbackLng: 'zh-CN',
    resources: Object.fromEntries(
      Object.entries(messagesByLocale).map(([locale, translation]) => [
        locale,
        { translation },
      ]),
    ),
  })

  for (const [locale, messages] of Object.entries(messagesByLocale)) {
    const computer = messages.settings.computer
    const t = i18n.getFixedT(locale, 'translation', 'settings.computer')
    assert.equal(t('grant'), computer.grant, `${locale} grant label`)
    assert.equal(t('review'), computer.review, `${locale} task review prompt`)
    assert.notEqual(computer.grant, computer.granted)
    assert.notEqual(computer.review, computer.granted)
    assert.match(computer.guidance, /LinkSense/)
    assert.match(computer.automationDescription, /System Events/)
    for (const permission of [computer.accessibility, computer.screenRecording]) {
      const needs = t('taskNeeds', { permission })
      const granted = t('taskGranted', { permission })
      assert.match(needs, /macOS/)
      assert.ok(needs.includes(permission), `${locale} missing permission name`)
      assert.ok(granted.includes(permission), `${locale} missing accessible label`)
      assert.notEqual(granted, permission)
      assert.notEqual(needs, granted)
    }
  }
  assert.equal(
    i18n.t('settings.computer.review', { lng: 'de-DE' }),
    zhCN.settings.computer.review,
  )
})

test('language resolution supports Chinese and English with stored choice, system language, then zh-CN', () => {
  assert.equal(normalizeLanguage('fr-CA'), null)
  assert.equal(normalizeLanguage('ja-JP'), null)
  assert.equal(normalizeLanguage('zh-Hans'), 'zh-CN')
  assert.equal(normalizeLanguage('en-GB'), 'en-US')
  assert.equal(
    resolveInitialLanguage({
      stored: 'ja-JP',
      languages: ['en-US'],
      language: 'en-US',
    }),
    'en-US',
  )
  assert.equal(
    resolveInitialLanguage({
      stored: 'en-US',
      languages: ['zh-CN'],
      language: 'zh-CN',
    }),
    'en-US',
  )
  assert.equal(
    resolveInitialLanguage({
      languages: ['pt-BR', 'en-US'],
      language: 'en-US',
    }),
    'en-US',
  )
  assert.equal(resolveBrowserLanguage(undefined, undefined), 'zh-CN')
  assert.equal(resolveBrowserLanguage(['fr-FR'], 'fr-FR'), 'zh-CN')
  assert.equal(resolveBrowserLanguage(['unknown'], 'unknown'), 'zh-CN')
})
