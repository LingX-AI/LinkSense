import assert from 'node:assert/strict'
import test from 'node:test'
import {
  diagnoseFailure,
  failureReason,
  failureSuggestionKey,
} from '../src/renderer/src/failureDiagnosis.ts'

test('known provider failures map to their reason key and the models recovery', () => {
  assert.deepEqual(diagnoseFailure('  MODEL_PROVIDER_SELECTION_REQUIRED  '), {
    key: 'models.selectForHistory',
    message: 'MODEL_PROVIDER_SELECTION_REQUIRED',
    recovery: 'models',
  })
  assert.equal(diagnoseFailure('request failed: MODEL_PROVIDER_KEY_UNAVAILABLE').recovery, 'models')
})

test('retryable agent failures and environment setup failures get distinct recovery categories', () => {
  assert.deepEqual(diagnoseFailure('HARNESS_TURN_FAILED'), {
    key: 'settings.localProviders.connectionInterrupted',
    message: 'HARNESS_TURN_FAILED',
    recovery: 'retry',
  })
  assert.deepEqual(diagnoseFailure('HARNESS_WINDOWS_BASH_REQUIRED'), {
    key: 'runtimeSetup.gitBash',
    message: 'HARNESS_WINDOWS_BASH_REQUIRED',
    recovery: 'setup',
  })
})

test('known model and compaction codes keep their existing reasons', () => {
  assert.equal(diagnoseFailure('CLAUDE_EFFORT_NOT_APPLIED').key, 'chat.model.save')
  assert.equal(diagnoseFailure('CLAUDE_EFFORT_NOT_APPLIED').recovery, 'retry')
  assert.equal(diagnoseFailure('CONTEXT_COMPACTION_UNAVAILABLE').key, 'contextUsage.updateFailed')
  assert.equal(diagnoseFailure('CONTEXT_COMPACTION_UNAVAILABLE').recovery, 'retry')
})

test('rate limited model failures point at switching models', () => {
  assert.deepEqual(diagnoseFailure('MODEL_PROVIDER_RATE_LIMITED'), {
    key: 'models.rateLimited',
    message: 'MODEL_PROVIDER_RATE_LIMITED',
    recovery: 'models',
  })
})

test('unknown failures keep the raw message and offer a retry hint', () => {
  assert.deepEqual(diagnoseFailure('  Something unexpected broke  '), {
    key: null,
    message: 'Something unexpected broke',
    recovery: 'retry',
  })
  const diagnosis = diagnoseFailure('Something unexpected broke')
  assert.equal(failureReason(diagnosis, key => `translated:${key}`), 'Something unexpected broke')
  assert.equal(failureReason(diagnoseFailure('HARNESS_TURN_FAILED'), key => `translated:${key}`),
    'translated:settings.localProviders.connectionInterrupted')
})

test('recovery categories map to suggestion keys', () => {
  assert.equal(failureSuggestionKey('models'), 'chat.failure.suggestionModels')
  assert.equal(failureSuggestionKey('retry'), 'chat.failure.suggestionRetry')
  assert.equal(failureSuggestionKey('setup'), 'chat.failure.suggestionSetup')
})
