import assert from 'node:assert/strict'
import test from 'node:test'

import i18next from 'i18next'

import { enUS } from '../src/renderer/src/i18n/en-US.ts'
import { formatAutomationSchedule } from '../src/renderer/src/formatAutomationSchedule.ts'
import type { LinkSenseAuthClient } from '../src/main/linksense-auth.ts'
import { LinkSenseAutomationsClient } from '../src/main/linksense-automations.ts'

const testI18n = i18next.createInstance()
await testI18n.init({
  resources: { 'en-US': { translation: enUS } },
  lng: 'en-US',
  fallbackLng: 'en-US',
  initImmediate: false,
})

const automation = {
  id: '00000000-0000-4000-8000-000000000001',
  title: 'Morning triage',
  instruction: 'Review the open issues and post a summary.',
  status: 'active',
  conversation: {
    id: '00000000-0000-4000-8000-000000000002',
    title: 'Operations',
    pinned_at: '2026-01-01T00:00:00Z',
  },
  schedule: {
    frequency: 'daily',
    interval: 1,
    time_zone: 'Asia/Shanghai',
    time: '09:00',
  },
  next_run_at: '2026-01-03T01:00:00Z',
  expires_on: null,
  last_run_at: null,
  last_run_status: null,
  last_error_code: null,
  model_preference: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: status < 400, data }), {
    status,
    headers: { 'content-type': 'application/json' },
  })

function clientWith(
  handler: (path: string, init?: RequestInit) => Promise<Response> | Response,
) {
  const auth = {
    authorizedRequest: async (path: string, init?: RequestInit) => handler(path, init),
  } as unknown as LinkSenseAuthClient
  return new LinkSenseAutomationsClient(auth)
}

test('lists scheduled automations without transport-only fields', async () => {
  let requested = ''
  const client = clientWith((path) => {
    requested = path
    return response({ items: [automation] })
  })

  const result = await client.list()

  assert.equal(requested, '/api/v1/automations')
  assert.deepEqual(result.items, [
    {
      id: automation.id,
      title: automation.title,
      status: 'active',
      conversation: {
        id: automation.conversation.id,
        title: automation.conversation.title,
      },
      schedule: automation.schedule,
      next_run_at: automation.next_run_at,
      expires_on: null,
      last_run_at: null,
      last_run_status: null,
      last_error_code: null,
      created_at: automation.created_at,
      updated_at: automation.updated_at,
    },
  ])
})

test('pauses an automation through the update endpoint', async () => {
  const calls: { path: string; method: string; body: unknown }[] = []
  const client = clientWith((path, init) => {
    calls.push({
      path,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    })
    return response(automation)
  })

  await client.setStatus(automation.id, 'paused')

  assert.deepEqual(calls, [
    {
      path: `/api/v1/automations/${automation.id}`,
      method: 'PATCH',
      body: { status: 'paused' },
    },
  ])
})

test('runs an automation now with a fresh idempotency request id', async () => {
  let path = ''
  let method = ''
  let body: { request_id?: string } = {}
  const client = clientWith((requestPath, init) => {
    path = requestPath
    method = init?.method ?? 'GET'
    body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
    return response({ status: 'queued', pending_request_id: body.request_id }, 202)
  })

  await client.runNow(automation.id)

  assert.equal(path, `/api/v1/automations/${automation.id}/run`)
  assert.equal(method, 'POST')
  assert.match(
    body.request_id ?? '',
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  )
})

test('removes an automation and accepts an empty 204 response', async () => {
  let requested = ''
  let method = ''
  const client = clientWith((path, init) => {
    requested = path
    method = init?.method ?? 'GET'
    return new Response(null, { status: 204 })
  })

  await client.remove(automation.id)

  assert.equal(requested, `/api/v1/automations/${automation.id}`)
  assert.equal(method, 'DELETE')
})

test('surfaces server error messages', async () => {
  const client = clientWith(
    () =>
      new Response(
        JSON.stringify({ success: false, message: 'Automation not found' }),
        { status: 404, headers: { 'content-type': 'application/json' } },
      ),
  )
  await assert.rejects(() => client.remove(automation.id), /Automation not found/)
})

test('summarizes daily, weekly and yearly schedules', () => {
  assert.equal(
    formatAutomationSchedule(
      {
        frequency: 'daily',
        interval: 1,
        time_zone: 'Asia/Shanghai',
        time: '09:00',
      },
      testI18n.t,
    ),
    'Every day at 09:00',
  )
  assert.equal(
    formatAutomationSchedule(
      {
        frequency: 'weekly',
        interval: 2,
        time_zone: 'Asia/Shanghai',
        weekdays: [1, 3],
        time: '18:30',
      },
      testI18n.t,
    ),
    'Every 2 weeks on Mon, Wed at 18:30',
  )
  assert.equal(
    formatAutomationSchedule(
      {
        frequency: 'yearly',
        interval: 1,
        time_zone: 'Asia/Shanghai',
        month_of_year: 12,
        day_of_month: 11,
        time: '08:15',
      },
      testI18n.t,
    ),
    'Every year on Dec 11 at 08:15',
  )
})
