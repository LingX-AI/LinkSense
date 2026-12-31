import assert from 'node:assert/strict'
import test from 'node:test'

import type { LinkSenseAuthClient } from '../src/main/linksense-auth.ts'
import { LinkSenseKnowledgeClient } from '../src/main/linksense-knowledge.ts'

const knowledgeBase = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Product documentation',
  description: 'Specs, decisions and release notes',
  source_type: 'local',
  source_sync: null,
  lifecycle_status: 'active',
  availability_status: 'enabled',
  owner: {
    id: '00000000-0000-4000-8000-000000000002',
    name: 'Bryce',
  },
  is_owner: true,
  access_sources: [{ type: 'owner', name: 'Bryce' }],
  document_count: 12,
  ready_document_count: 11,
  storage_used_bytes: 4_194_304,
  storage_reserved_bytes: 0,
  storage_quota_bytes: 104_857_600,
  permissions: {
    view_content: true,
    update: true,
    manage_documents: true,
    manage_grants: true,
    create_grants: true,
    revoke_grants: true,
    archive: true,
    restore: true,
    delete: true,
    remove_direct_share: false,
  },
  archived_at: null,
  disabled_reason: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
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
  return new LinkSenseKnowledgeClient(auth)
}

test('lists knowledge bases with scope, lifecycle, search and limit filters', async () => {
  let requested = ''
  const client = clientWith((path) => {
    requested = path
    return response({
      items: [knowledgeBase],
      next_cursor: '00000000-0000-4000-8000-000000000009',
    })
  })

  const result = await client.list({
    scope: 'owned',
    lifecycleStatus: 'archived',
    search: 'docs',
    limit: 20,
  })

  assert.equal(
    requested,
    '/api/v1/knowledge-bases?scope=owned&lifecycle_status=archived&search=docs&limit=20',
  )
  assert.equal(
    result.nextCursor,
    '00000000-0000-4000-8000-000000000009',
  )
  assert.equal(result.available, true)
  assert.deepEqual(result.items[0], {
    id: knowledgeBase.id,
    name: knowledgeBase.name,
    description: knowledgeBase.description,
    source_type: 'local',
    lifecycle_status: 'active',
    availability_status: 'enabled',
    owner: knowledgeBase.owner,
    is_owner: true,
    access_sources: [{ type: 'owner', name: 'Bryce' }],
    document_count: 12,
    ready_document_count: 11,
    storage_used_bytes: 4_194_304,
    storage_quota_bytes: 104_857_600,
    permissions: {
      view_content: true,
      archive: true,
      restore: true,
      delete: true,
    },
    archived_at: null,
    updated_at: knowledgeBase.updated_at,
  })
})

test('paginates the task picker and projects access and availability for selected knowledge bases', async () => {
  const hidden = { ...knowledgeBase, permissions: { ...knowledgeBase.permissions, view_content: false } }
  const paths: string[] = []
  const client = clientWith(path => {
    paths.push(path)
    if (path.endsWith('/search-capability')) {
      return response({ status: 'not_installed', reason_code: 'KNOWLEDGE_NOT_INSTALLED', checked_at: knowledgeBase.updated_at })
    }
    if (path.endsWith('/' + knowledgeBase.id)) return response(hidden)
    return response({ items: [hidden], next_cursor: null })
  })
  assert.equal((await client.list({ cursor: knowledgeBase.id })).items[0].permissions.view_content, false)
  assert.equal((await client.get(knowledgeBase.id)).permissions.view_content, false)
  assert.equal(await client.searchAvailable(), false)
  await assert.rejects(client.get('invalid path'))
  assert.deepEqual(paths, [
    `/api/v1/knowledge-bases?cursor=${knowledgeBase.id}`,
    `/api/v1/knowledge-bases/${knowledgeBase.id}`,
    '/api/v1/knowledge-bases/search-capability',
  ])
})

test('omits an all-lifecycle filter', async () => {
  let requested = ''
  const client = clientWith((path) => {
    requested = path
    return response({ items: [], next_cursor: null })
  })

  await client.list({ scope: 'all', lifecycleStatus: 'all', search: '  ' })

  assert.equal(requested, '/api/v1/knowledge-bases?scope=all')
})

test('archives, restores and removes through their endpoints', async () => {
  const calls: { path: string; method: string; body: unknown }[] = []
  const client = clientWith((path, init) => {
    calls.push({
      path,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    })
    return new Response(null, { status: 204 })
  })

  await client.archive(knowledgeBase.id)
  await client.restore(knowledgeBase.id)
  await client.remove(knowledgeBase.id)

  assert.deepEqual(calls, [
    {
      path: `/api/v1/knowledge-bases/${knowledgeBase.id}/archive`,
      method: 'POST',
      body: null,
    },
    {
      path: `/api/v1/knowledge-bases/${knowledgeBase.id}/restore`,
      method: 'POST',
      body: null,
    },
    {
      path: `/api/v1/knowledge-bases/${knowledgeBase.id}`,
      method: 'DELETE',
      body: {},
    },
  ])
})

test('surfaces server error messages', async () => {
  const client = clientWith(
    () =>
      new Response(
        JSON.stringify({ success: false, message: 'Knowledge base not found' }),
        { status: 404, headers: { 'content-type': 'application/json' } },
      ),
  )
  await assert.rejects(() => client.remove(knowledgeBase.id), /Knowledge base not found/)
})

test('reports an instance without the knowledge service as unavailable', async () => {
  const client = clientWith(
    () =>
      new Response(
        JSON.stringify({
          success: false,
          message: 'Route GET:/api/v1/knowledge-bases not found',
        }),
        { status: 404, headers: { 'content-type': 'application/json' } },
      ),
  )

  const result = await client.list()

  assert.deepEqual(result, {
    items: [],
    nextCursor: null,
    available: false,
  })
})
