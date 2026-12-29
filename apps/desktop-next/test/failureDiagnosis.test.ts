import assert from 'node:assert/strict'
import test from 'node:test'
import {
  diagnoseFailure,
  failureReason,
  failureSuggestionKey,
} from '../src/renderer/src/failureDiagnosis.ts'
import { describeFailureCause, failureWithDetail, splitFailureMessage } from '../src/shared/failure-message.ts'

test('known provider failures map to their reason key and the models recovery', () => {
  assert.deepEqual(diagnoseFailure('  MODEL_PROVIDER_SELECTION_REQUIRED  '), {
    key: 'models.selectForHistory',
    code: 'MODEL_PROVIDER_SELECTION_REQUIRED',
    detail: 'MODEL_PROVIDER_SELECTION_REQUIRED',
    message: 'MODEL_PROVIDER_SELECTION_REQUIRED',
    recovery: 'models',
  })
  assert.equal(diagnoseFailure('request failed: MODEL_PROVIDER_KEY_UNAVAILABLE').recovery, 'models')
})

test('retryable agent failures and environment setup failures get distinct recovery categories', () => {
  assert.deepEqual(diagnoseFailure('HARNESS_TURN_FAILED'), {
    key: 'settings.localProviders.connectionInterrupted',
    code: 'HARNESS_TURN_FAILED',
    detail: 'HARNESS_TURN_FAILED',
    message: 'HARNESS_TURN_FAILED',
    recovery: 'retry',
  })
  assert.deepEqual(diagnoseFailure('HARNESS_WINDOWS_BASH_REQUIRED'), {
    key: 'runtimeSetup.gitBash',
    code: 'HARNESS_WINDOWS_BASH_REQUIRED',
    detail: 'HARNESS_WINDOWS_BASH_REQUIRED',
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
    code: 'MODEL_PROVIDER_RATE_LIMITED',
    detail: 'MODEL_PROVIDER_RATE_LIMITED',
    message: 'MODEL_PROVIDER_RATE_LIMITED',
    recovery: 'models',
  })
})

test('unknown failures keep the raw message and offer a retry hint', () => {
  assert.deepEqual(diagnoseFailure('  Something unexpected broke  '), {
    key: null,
    code: null,
    detail: 'Something unexpected broke',
    message: 'Something unexpected broke',
    recovery: 'retry',
  })
  const diagnosis = diagnoseFailure('Something unexpected broke')
  assert.equal(failureReason(diagnosis, key => `translated:${key}`), 'Something unexpected broke')
  assert.equal(failureReason(diagnoseFailure('HARNESS_TURN_FAILED'), key => `translated:${key}`),
    'translated:settings.localProviders.connectionInterrupted')
})

test('a side-chat timeout has a specific localized reason and can be retried', () => {
  const timeout = diagnoseFailure('SIDE_CHAT_TIMEOUT')
  assert.equal(timeout.key, 'conversationActions.timeout')
  assert.equal(timeout.recovery, 'retry')
})

test('recovery categories map to suggestion keys', () => {
  assert.equal(failureSuggestionKey('models'), 'chat.failure.suggestionModels')
  assert.equal(failureSuggestionKey('retry'), 'chat.failure.suggestionRetry')
  assert.equal(failureSuggestionKey('setup'), 'chat.failure.suggestionSetup')
})

test('structured failures keep their concrete upstream detail for inspection', () => {
  const message = failureWithDetail(
    'HARNESS_TURN_FAILED',
    'API Error: Request rejected (400) · image exceeds the maximum allowed size',
  )
  assert.equal(message,
    'HARNESS_TURN_FAILED\nAPI Error: Request rejected (400) · image exceeds the maximum allowed size')
  const diagnosis = diagnoseFailure(message)
  assert.equal(diagnosis.key, 'settings.localProviders.connectionInterrupted')
  assert.equal(diagnosis.code, 'HARNESS_TURN_FAILED')
  assert.equal(diagnosis.detail, 'API Error: Request rejected (400) · image exceeds the maximum allowed size')
  assert.equal(failureReason(diagnosis, key => `translated:${key}`),
    'translated:settings.localProviders.connectionInterrupted')
})

test('failure detail helpers keep causes, redact nothing accidentally, and stay bounded', () => {
  const error = new Error('socket hang up', { cause: new Error('ECONNRESET') })
  assert.equal(describeFailureCause(error), 'socket hang up\nCaused by: ECONNRESET')
  assert.equal(failureWithDetail('HARNESS_TURN_FAILED', 'already\nHARNESS_TURN_FAILED'), 'HARNESS_TURN_FAILED\nalready\nHARNESS_TURN_FAILED')
  assert.equal(failureWithDetail('HARNESS_TURN_FAILED', ''), 'HARNESS_TURN_FAILED')
  assert.equal(failureWithDetail('HARNESS_TURN_FAILED', 'x'.repeat(5000)).length, 'HARNESS_TURN_FAILED\n'.length + 4000)
  assert.deepEqual(splitFailureMessage('HARNESS_TURN_FAILED: legacy detail'), {
    code: 'HARNESS_TURN_FAILED', detail: 'legacy detail',
  })
})
