import assert from 'node:assert/strict'
import test from 'node:test'

import type { LinkSenseAuthClient } from '../src/main/linksense-auth.ts'
import { LinkSenseSitesClient } from '../src/main/linksense-sites.ts'

const site = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Launch site',
  description: 'Product launch',
  slug: 'launch-site',
  status: 'published',
  passcode_protected: false,
  analytics_enabled: false,
  url_path: '/app/s/00000000-0000-4000-8000-000000000001',
  conversation_id: '00000000-0000-4000-8000-000000000002',
  source_task_title: 'Build the launch page',
  source_file_id: '00000000-0000-4000-8000-000000000003',
  release_id: '00000000-0000-4000-8000-000000000004',
  file_count: 12,
  size_bytes: 345_678,
  published_at: '2026-01-01T00:00:00Z',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  url: 'https://sites.example.com/launch-site',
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
  return new LinkSenseSitesClient(auth)
}

test('lists websites with search, status and limit filters', async () => {
  let requested = ''
  const client = clientWith((path) => {
    requested = path
    return response({ items: [site], next_cursor: null })
  })

  const result = await client.list({
    search: 'launch',
    status: 'published',
    limit: 20,
  })

  assert.equal(
    requested,
    '/api/v1/web-sites?search=launch&status=published&limit=20',
  )
  assert.deepEqual(result, {
    items: [
      {
        id: site.id,
        name: site.name,
        description: site.description,
        slug: site.slug,
        status: 'published',
        url: site.url,
        url_path: site.url_path,
        conversation_id: site.conversation_id,
        source_task_title: site.source_task_title,
        file_count: site.file_count,
        size_bytes: site.size_bytes,
        published_at: site.published_at,
        updated_at: site.updated_at,
      },
    ],
    nextCursor: null,
  })
})

test('omits empty filters and projects a missing public URL as null', async () => {
  let requested = ''
  const client = clientWith((path) => {
    requested = path
    const { url: _url, ...withoutUrl } = site
    return response({ items: [{ ...withoutUrl, conversation_id: null }], next_cursor: null })
  })

  const result = await client.list({ search: '   ' })

  assert.equal(requested, '/api/v1/web-sites')
  assert.equal(result.items[0]?.url, null)
  assert.equal(result.items[0]?.conversation_id, null)
})

test('publishes or disables a website through the site endpoint', async () => {
  const calls: { path: string; method: string; body: unknown }[] = []
  const client = clientWith((path, init) => {
    calls.push({
      path,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    })
    return response(null)
  })

  await client.setStatus(site.id, 'disabled')

  assert.deepEqual(calls, [
    {
      path: `/api/v1/web-sites/${site.id}`,
      method: 'PATCH',
      body: { status: 'disabled' },
    },
  ])
})

test('removes a website and accepts an empty 204 response', async () => {
  let requested = ''
  let method = ''
  const client = clientWith((path, init) => {
    requested = path
    method = init?.method ?? 'GET'
    return new Response(null, { status: 204 })
  })

  await client.remove(site.id)

  assert.equal(requested, `/api/v1/web-sites/${site.id}`)
  assert.equal(method, 'DELETE')
})

test('surfaces server error messages', async () => {
  const client = clientWith(
    () =>
      new Response(JSON.stringify({ success: false, message: 'Site not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      }),
  )
  await assert.rejects(() => client.remove(site.id), /Site not found/)
})
