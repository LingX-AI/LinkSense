import assert from 'node:assert/strict'
import test from 'node:test'

import type { LinkSenseAuthClient } from '../src/main/linksense-auth.ts'
import { LinkSenseCapabilitiesClient } from '../src/main/linksense-capabilities.ts'

const capabilityView = {
  id: 'builtin:capability:linksense-docs',
  type: 'skill',
  name: 'linksense-docs',
  display_name: 'LinkSense Docs',
  slug: 'linksense-docs',
  description: 'Read the bundled LinkSense documentation',
  is_builtin: true,
  status: 'active',
  logo_url: null,
  preference_status: 'enabled',
  can_delete: false,
  created_at: null,
  updated_at: null,
}

const listing = {
  id: '00000000-0000-4000-8000-000000000001',
  publisher_id: '00000000-0000-4000-8000-000000000005',
  publisher_name: 'LinkSense',
  type: 'skill',
  slug: 'demo-skill',
  status: 'published',
  current_release_id: '00000000-0000-4000-8000-000000000002',
  suspended_by: null,
  suspended_at: null,
  suspension_reason: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const release = {
  id: '00000000-0000-4000-8000-000000000002',
  listing_id: listing.id,
  source_capability_id: '00000000-0000-4000-8000-000000000003',
  release_number: 1,
  status: 'approved',
  name: 'demo-skill',
  display_name: 'Demo Skill',
  description: 'A demo skill',
  release_notes: null,
  logo_url: null,
  content_sha256: 'a'.repeat(64),
  manifest: {},
  risk_summary: {
    contains_mcp_server: false,
    contains_scripts: false,
    contains_external_connections: false,
    requires_environment_variables: false,
    requires_credentials: false,
    contains_dependency_download_commands: false,
    declared_environment_keys: [],
    mcp_environment_references: [],
    dependency_commands: [],
  },
  submitted_by: '00000000-0000-4000-8000-000000000004',
  reviewer_id: null,
  review_comment: null,
  submitted_at: '2026-01-01T00:00:00Z',
  reviewed_at: null,
  published_at: '2026-01-01T00:00:00Z',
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
  return new LinkSenseCapabilitiesClient(auth)
}

test('lists managed capabilities with type and search filters', async () => {
  let requested = ''
  const client = clientWith((path) => {
    requested = path
    return response({ items: [capabilityView], next_cursor: null })
  })
  const result = await client.listCapabilities({
    view: 'managed',
    type: 'skill',
    search: 'docs',
  })
  assert.equal(
    requested,
    '/api/v1/capabilities?view=managed&type=skill&search=docs',
  )
  assert.deepEqual(result.items[0], {
    id: capabilityView.id,
    type: 'skill',
    name: 'linksense-docs',
    display_name: 'LinkSense Docs',
    slug: 'linksense-docs',
    description: capabilityView.description,
    is_builtin: true,
    status: 'active',
    logo_url: null,
    preference_status: 'enabled',
    can_delete: false,
    created_at: null,
    updated_at: null,
  })
})

test('projects marketplace catalog items', async () => {
  const client = clientWith(() =>
    response({
      items: [
        {
          listing,
          release,
          installed_capability_id: null,
          installed_release_id: null,
          update_available: false,
          install_count: 3,
        },
      ],
    }),
  )
  const result = await client.listMarketplace({ type: 'skill' })
  assert.equal(result.items[0]?.listing_id, listing.id)
  assert.equal(result.items[0]?.release.display_name, 'Demo Skill')
  assert.equal(result.items[0]?.installed_capability_id, null)
  assert.equal(result.items[0]?.install_count, 3)
})

test('install posts to the listing and returns the capability view', async () => {
  let method = ''
  let requested = ''
  const client = clientWith((path, init) => {
    requested = path
    method = init?.method ?? 'GET'
    return response(capabilityView, 201)
  })
  const capability = await client.install(listing.id)
  assert.equal(requested, `/api/v1/marketplace/${listing.id}/install`)
  assert.equal(method, 'POST')
  assert.equal(capability.name, 'linksense-docs')
})

test('preference and remove use the capability endpoints', async () => {
  const calls: { path: string; method: string; body: unknown }[] = []
  const client = clientWith(async (path, init) => {
    calls.push({
      path,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    })
    return response({ capability_id: 'cap-1', status: 'disabled' })
  })
  await client.setPreference('cap-1', false)
  await client.remove('cap-1')
  assert.deepEqual(calls[0], {
    path: '/api/v1/capabilities/cap-1/preference',
    method: 'PATCH',
    body: { status: 'disabled' },
  })
  assert.deepEqual(calls[1], {
    path: '/api/v1/capabilities/cap-1',
    method: 'DELETE',
    body: null,
  })
})

test('surfaces server error messages', async () => {
  const client = clientWith(
    () =>
      new Response(
        JSON.stringify({ success: false, message: 'Marketplace access is disabled' }),
        { status: 403, headers: { 'content-type': 'application/json' } },
      ),
  )
  await assert.rejects(
    () => client.listMarketplace(),
    /Marketplace access is disabled/,
  )
})
