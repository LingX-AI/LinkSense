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
    key: 'transcript.failed',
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
    'translated:transcript.failed')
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

test('structured failures keep their concrete upstream detail as the visible reason', () => {
  const message = failureWithDetail(
    'HARNESS_TURN_FAILED',
    'API Error: Request rejected (400) · image exceeds the maximum allowed size',
  )
  assert.equal(message,
    'HARNESS_TURN_FAILED\nAPI Error: Request rejected (400) · image exceeds the maximum allowed size')
  const diagnosis = diagnoseFailure(message)
  assert.equal(diagnosis.key, null)
  assert.equal(diagnosis.code, 'HARNESS_TURN_FAILED')
  assert.equal(diagnosis.detail, 'API Error: Request rejected (400) · image exceeds the maximum allowed size')
  assert.equal(failureReason(diagnosis, key => key), diagnosis.detail)
})

test('current and legacy errors expose the code separately and keep the full redacted message for copying', () => {
  const code = 'MODEL_PROVIDER_AUTHENTICATION_FAILED'
  for (const separator of ['\n', ': ']) {
    const diagnosis = diagnoseFailure(code + separator + 'Sign-in refused (401). Bearer fixture-value')
    const reason = failureReason(diagnosis, key => key)
    assert.equal(reason, 'Sign-in refused (401). Bearer [redacted]')
    assert.equal(diagnosis.code, code)
    assert.equal(diagnosis.message, code + separator + reason)
  }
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

test('a supplied reason wins for current, legacy and unknown errors, independently of recovery hints', () => {
  for (const [message, expected, recovery] of [
    ['HARNESS_TURN_FAILED\n401 Unauthorized: credential expired', '401 Unauthorized: credential expired', 'models'],
    ['HARNESS_TURN_FAILED: The model provider denied access.', 'The model provider denied access.', 'models'],
    ['MODEL_PROVIDER_RATE_LIMITED\nUsage cap ends at 12:30', 'Usage cap ends at 12:30', 'models'],
    ['MODEL_PROVIDER_KEY_UNAVAILABLE: Credentials file malformed', 'Credentials file malformed', 'models'],
    ['HARNESS_TURN_INCOMPLETE\nfinish_reason: safety', 'finish_reason: safety', 'retry'],
    ['NEVER_SEEN_BEFORE\n远端未能创建索引\n分区 7', '远端未能创建索引\n分区 7', 'retry'],
    ['response said MODEL_PROVIDER_REQUIRED while loading', 'response said MODEL_PROVIDER_REQUIRED while loading', 'models'],
    ['socket hang up', 'socket hang up', 'retry'],
  ] as const) {
    const diagnosis = diagnoseFailure(message)
    assert.equal(failureReason(diagnosis, key => key), expected)
    assert.equal(diagnosis.recovery, recovery)
  }
  assert.equal(failureReason(diagnoseFailure('native runtime exited'), key => key), 'settings.localProviders.connectionInterrupted')
})

test('displayed and copied history remove secrets without losing the original diagnostic', () => {
  const failure = diagnoseFailure('HARNESS_TURN_FAILED\nRejected. Authorization: Bearer fixture-value\nx-api-key: sample-value\n    at run (/fixture/hidden.js:1:2)')
  assert.match(failureReason(failure, k => k), /Rejected/)
  assert.doesNotMatch(JSON.stringify(failure), /fixture-value|sample-value|hidden\.js/)
})

test('non-Error exceptions include the message, never the request object, headers or response body', () => {
  const cause = { response: { error: { message: 'Custom failure from a future model', inputs: ['private input'] } },
    headers: { Authorization: 'Bearer sample' } }
  assert.equal(describeFailureCause(cause), 'Custom failure from a future model')
  assert.equal(describeFailureCause(new Error('stream failed', { cause })),
    'stream failed\nCaused by: Custom failure from a future model')
})

test('a structured diagnostics envelope never displays raw request data or hides the message behind a short error tag', () => {
  const body = JSON.stringify({ error: 'access_denied', message: 'The project has expired', request: { input: 'private question' } })
  const result = diagnoseFailure('HARNESS_TURN_FAILED\n' + body)
  assert.equal(failureReason(result, key => key), 'The project has expired')
  assert.doesNotMatch(JSON.stringify(result), /private question/)
  assert.equal(describeFailureCause(new Error(body)), 'The project has expired')
  assert.equal(describeFailureCause(new Error(body, { cause: new Error('nested reason') })),
    'The project has expired\nCaused by: nested reason')
  assert.equal(failureReason(diagnoseFailure('{"request":{"input":"private"}}'), key => key), 'transcript.failed')
  assert.equal(describeFailureCause({ error: 'access_denied', message: 'The project has expired' }), 'The project has expired')
  assert.doesNotMatch(describeFailureCause(new Error('Bad credentials at https://user:pw@example.test?key=secret123')), /user:pw|secret123/)
})

test('an embedded or truncated JSON error never publishes its request, including in older messages', () => {
  const body = JSON.stringify({ error: { message: 'Bad parameter' }, request: { input: 'private question' } })
  const wrapped = 'API Error: ' + body + ' (attempt 1)'
  assert.equal(describeFailureCause(new Error(wrapped)), 'API Error: Bad parameter (attempt 1)')
  assert.equal(describeFailureCause(new Error(body + '\n    at report (fixture.js:1:1)')), 'Bad parameter')
  assert.equal(describeFailureCause(new Error(JSON.stringify({ error: { message: wrapped } }))),
    'API Error: Bad parameter (attempt 1)')
  let nested = wrapped
  for (let i = 0; i < 5; i++) nested = JSON.stringify({ message: nested })
  assert.doesNotMatch(describeFailureCause(new Error(nested)), /private question/)
  for (const template of ['Invalid field {column}', 'Invalid template placeholder {} in title'])
    assert.equal(describeFailureCause(new Error(template)), template)
  for (const message of [wrapped, body.slice(0, -1)]) {
    const diagnosis = diagnoseFailure('HARNESS_TURN_FAILED\n' + message)
    assert.doesNotMatch(JSON.stringify(diagnosis), /private question/)
  }
})

test('unrelated numbers and field names do not trigger model recovery, while HTTP rejections do', () => {
  for (const detail of ['Unexpected token on line 401', 'Record 429 contains invalid UTF-8', 'Unknown field: quota',
    '401 rows did not validate', 'Forbidden character in file name', 'The overloaded function has no matching signature']) {
    const diagnosis = diagnoseFailure('HARNESS_TURN_FAILED\n' + detail)
    assert.equal(diagnosis.recovery, 'retry', detail)
    assert.equal(failureReason(diagnosis, key => key), detail)
  }
  for (const detail of ['HTTP 403', 'HTTP/1.1 429', 'Request rejected (402)', '401 Unauthorized',
    '403 Forbidden: project not enabled', 'API Error: 401 Incorrect API key provided', 'insufficient_quota', '429']) {
    assert.equal(diagnoseFailure(detail).recovery, 'models', detail)
  }
})

test('partial checkpoints and missing runtimes never report a process crash', () => {
  for (const code of ['PI_UNAVAILABLE', 'RUNTIME_CHECKPOINT_SAVE_FAILED', 'RUNTIME_CHECKPOINT_INVALID']) {
    assert.notEqual(diagnoseFailure(code).key, 'settings.localProviders.connectionInterrupted')
  }
})
