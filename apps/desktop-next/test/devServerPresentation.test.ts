import assert from 'node:assert/strict'
import test from 'node:test'
import { devServerText } from '../src/renderer/src/devServerPresentation.ts'

test('uses canonical dev server translations and falls back to the legacy card keys', () => {
  const canonical = (key: string, options?: { defaultValue?: string }) => ({
    'chat.devServer.running': '运行中',
  }[key] ?? options?.defaultValue ?? key)
  assert.equal(devServerText(canonical, 'running', 'Running'), '运行中')

  const legacy = (key: string, options?: { defaultValue?: string }) => ({
    'chat.composer.devServer.stop': '停止服务',
  }[key] ?? options?.defaultValue ?? key)
  assert.equal(devServerText(legacy, 'stop', 'Stop server'), '停止服务')

  const missing = (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key
  assert.equal(devServerText(missing, 'noUrl', 'No browser URL was reported.'), 'No browser URL was reported.')
})
