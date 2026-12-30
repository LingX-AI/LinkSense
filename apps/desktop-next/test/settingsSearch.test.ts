import assert from 'node:assert/strict'
import test from 'node:test'
import i18next from 'i18next'
import { enUS } from '../src/renderer/src/i18n/en-US.ts'
import { zhCN } from '../src/renderer/src/i18n/zh-CN.ts'
import { settingsSearchText } from '../src/renderer/src/settingsSearch.ts'

const i18n = i18next.createInstance()
await i18n.init({
  resources: { 'en-US': { translation: enUS }, 'zh-CN': { translation: zhCN } },
  lng: 'en-US',
  fallbackLng: 'zh-CN',
  initImmediate: false,
})

test('settings search text includes the category title and description', () => {
  const text = settingsSearchText('models', i18n.t).toLowerCase()
  assert.match(text, /models/)
  assert.match(text, /provider/)
  assert.match(settingsSearchText('general', i18n.t).toLowerCase(), /notifications/)
})

test('the unified data security page is searchable by both previous labels', () => {
  const english = settingsSearchText('sensitiveData', i18n.getFixedT('en-US'))
  const chinese = settingsSearchText('sensitiveData', i18n.getFixedT('zh-CN'))
  assert.match(english, /privacy masking/i)
  assert.match(english, /sensitive data handling/i)
  assert.match(chinese, /隐私脱敏/)
  assert.match(chinese, /敏感数据处理/)
})

test('settings search text carries known keywords for device settings', () => {
  const text = settingsSearchText('device', i18n.t).toLowerCase()
  for (const term of ['accessibility', 'codex', 'claude code', 'claude agent', 'pi', 'dsh', 'deepseek harness', 'ai sdk', 'ai-sdk', 'mcp', 'skills', 'computer']) {
    assert.ok(text.includes(term), term)
  }
})
