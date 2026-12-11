import assert from 'node:assert/strict'
import test from 'node:test'

import { enUS } from '../src/renderer/src/i18n/en-US.ts'
import { esES } from '../src/renderer/src/i18n/es-ES.ts'
import { frFR } from '../src/renderer/src/i18n/fr-FR.ts'
import {
  normalizeLanguage,
  resolveBrowserLanguage,
  resolveInitialLanguage,
} from '../src/renderer/src/i18n/language.ts'
import { jaJP } from '../src/renderer/src/i18n/ja-JP.ts'
import { ptBR } from '../src/renderer/src/i18n/pt-BR.ts'
import { zhCN } from '../src/renderer/src/i18n/zh-CN.ts'

const messagesByLocale = {
  'zh-CN': zhCN,
  'en-US': enUS,
  'es-ES': esES,
  'pt-BR': ptBR,
  'fr-FR': frFR,
  'ja-JP': jaJP,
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

test('language resolution uses stored choice, system language, then zh-CN', () => {
  assert.equal(normalizeLanguage('fr-CA'), 'fr-FR')
  assert.equal(
    resolveInitialLanguage({
      stored: 'ja-JP',
      languages: ['en-US'],
      language: 'en-US',
    }),
    'ja-JP',
  )
  assert.equal(
    resolveInitialLanguage({
      languages: ['pt-BR', 'en-US'],
      language: 'en-US',
    }),
    'pt-BR',
  )
  assert.equal(resolveBrowserLanguage(undefined, undefined), 'zh-CN')
  assert.equal(resolveBrowserLanguage(['unknown'], 'unknown'), 'zh-CN')
})
