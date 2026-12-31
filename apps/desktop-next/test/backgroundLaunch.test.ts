import assert from 'node:assert/strict'
import test from 'node:test'
import { BACKGROUND_LAUNCH_ENV, isBackgroundLaunch, windowShowMode } from '../src/main/backgroundLaunch.ts'

test('background launch is opt-in through the environment', () => {
  assert.equal(isBackgroundLaunch({}), false)
  assert.equal(isBackgroundLaunch({ [BACKGROUND_LAUNCH_ENV]: '0' }), false)
  assert.equal(isBackgroundLaunch({ [BACKGROUND_LAUNCH_ENV]: '1' }), true)
  assert.equal(isBackgroundLaunch({ [BACKGROUND_LAUNCH_ENV]: 'true' }), true)
})

test('background launches show the window without taking focus', () => {
  assert.equal(windowShowMode(false), 'focus')
  assert.equal(windowShowMode(true), 'inactive')
})