import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clampWorkbenchWidth,
  WORKBENCH_CHAT_MIN_WIDTH,
  WORKBENCH_MIN_WIDTH,
  WORKBENCH_SPLITTER_WIDTH,
  workbenchWidthLimits,
} from '../src/renderer/src/workspaceSplit.ts'

test('workbench split clamps width while preserving chat space', () => {
  const limits = workbenchWidthLimits(1400)
  assert.equal(limits.min, WORKBENCH_MIN_WIDTH)
  assert.equal(limits.max, 1400 - WORKBENCH_SPLITTER_WIDTH - WORKBENCH_CHAT_MIN_WIDTH)
  assert.equal(clampWorkbenchWidth(100, 1400), WORKBENCH_MIN_WIDTH)
  assert.equal(clampWorkbenchWidth(600, 1400), 600)
  assert.equal(clampWorkbenchWidth(2000, 1400), limits.max)
})

test('docked review width reduces the available workbench range', () => {
  const width = 1000
  const review = 286
  const limits = workbenchWidthLimits(width, review)
  assert.equal(
    limits.max,
    width - review - WORKBENCH_SPLITTER_WIDTH - WORKBENCH_CHAT_MIN_WIDTH,
  )
  assert.equal(clampWorkbenchWidth(5000, width, review), limits.max)
  assert.equal(clampWorkbenchWidth(50, width, review), WORKBENCH_MIN_WIDTH)
})

test('narrow containers collapse the minimum to the available width', () => {
  const limits = workbenchWidthLimits(700, 286)
  assert.equal(
    limits.max,
    700 - 286 - WORKBENCH_SPLITTER_WIDTH - WORKBENCH_CHAT_MIN_WIDTH,
  )
  assert.equal(limits.min, limits.max)
  assert.equal(clampWorkbenchWidth(500, 700, 286), limits.max)
})
