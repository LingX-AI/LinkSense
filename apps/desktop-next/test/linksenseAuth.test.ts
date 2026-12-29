import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'

import { desktopLoginRedirectUri } from '@linksense/shared/desktop-login'

import { createPkcePair, linkSenseAccountScope, LinkSenseAuthClient } from '../src/main/linksense-auth.ts'
import { LinkSenseSessionStore } from '../src/main/linksense-session-store.ts'

const userId = '00000000-0000-4000-8000-000000000001'
const descriptor = {
  instance_id: 'c'.repeat(64),
  display_name: 'Fixture LinkSense',
  desktop_login_path: '/desktop/authorize',
  minimum_desktop_version: '0.1.0',
}
const refreshToken = 'r'.repeat(43)
const editorToken = 'e'.repeat(43)
const editorCode = 'w'.repeat(43)
const rotatedRefreshToken = 's'.repeat(43)
const accessToken = 'a'.repeat(43)
const now = Date.parse('2026-12-10T12:00:00.000Z')
const user = {
  id: userId,
  email: 'user@example.com',
  name: 'Fixture User',
  avatar_object_key: null,
  role: 'user',
  status: 'active',
  preferred_locale: 'en-US',
  running_message_action: 'queue',
  last_login_at: null,
  last_login_method: 'password',
  password_updated_at: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
}

function json(data: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: {
      'content-type': 'application/json',
      'x-linksense-desktop-protocol': '1',
      ...headers,
    },
  })
}

test('createPkcePair produces a valid S256 verifier and challenge', () => {
  const pair = createPkcePair()
  assert.equal(pair.verifier.length, 43)
  assert.equal(pair.challenge.length, 43)
})

test('only a matching cancellation at the fixed callback can end the pending login', async () => {
  const store = new LinkSenseSessionStore(await mkdtemp(path.join(os.tmpdir(), 'linksense-auth-')))
  const calls: string[] = []
  const client = new LinkSenseAuthClient(store, {
    fetcher: async input => {
      calls.push(new URL(String(input)).pathname)
      return json(descriptor)
    },
    openExternal: async url => {
      const state = new URL(url).searchParams.get('state')
      assert.ok(state)
      const cancel = desktopLoginRedirectUri + '?error=access_denied&state=' + state
      for (const other of [
        cancel.replace(state, 'z'.repeat(43)),
        cancel.replace('access_denied', 'other'),
        cancel.replace('//auth/', '//user@auth/'),
        cancel.replace('/callback', '/other/../callback'),
        cancel + '#unexpected',
        cancel + '&state=' + state,
        cancel + '&code=' + 'd'.repeat(43),
      ]) assert.equal(await client.handleCallback(other), false)
      assert.equal(await client.handleCallback(cancel), true)
      assert.equal(await client.handleCallback(cancel), false)
    },
  })
  await assert.rejects(client.login('https://linksense.example.com'), /DESKTOP_LOGIN_CANCELLED/)
  assert.deepEqual(calls, ['/api/v1/system/desktop-instance'])
  assert.equal(client.status().signedIn, false)
  assert.equal(await store.load(), null)
})

for (const cause of ['expiring token', '401 response']) {
  test(`side chat can time out during refresh after ${cause} without losing the rotated session`, async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'linksense-refresh-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const store = new LinkSenseSessionStore(dir)
    await store.save({
      version: 1, origin: 'https://linksense.example.com', instanceId: descriptor.instance_id,
      displayName: descriptor.display_name, loginPath: descriptor.desktop_login_path, refreshToken,
      minimumDesktopVersion: descriptor.minimum_desktop_version,
    })
    let time = now
    let rotations = 0
    let sends = 0
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const client = new LinkSenseAuthClient(store, {
      now: () => time,
      openExternal: async () => {},
      fetcher: async (url, init) => {
        const route = new URL(String(url)).pathname
        if (route === '/api/v1/system/bootstrap') return json({ data: { initialized: true } })
        if (route === '/side-chat') {
          sends++
          return new Response(null, { status: 401 })
        }
        if (route === '/other') return json({ ok: true })
        assert.equal(route, '/api/v1/auth/refresh')
        if (rotations++ > 0) {
          started.resolve()
          await release.promise
          assert.equal(init?.signal?.aborted, false)
        }
        return json({ data: {
          access_token: accessToken, access_token_expires_at: new Date(time + 120_000).toISOString(),
          refresh_session_expires_at: '2027-01-10T12:00:00.000Z', user,
        } }, rotations === 1 ? {} : { 'set-cookie': `linksense_refresh=${rotatedRefreshToken}; HttpOnly` })
      },
    })
    const scope = linkSenseAccountScope(await client.restore())
    assert.ok(scope)
    const saving = Promise.withResolvers<void>()
    const finishSave = Promise.withResolvers<void>()
    const save = store.save.bind(store)
    store.save = async session => {
      saving.resolve()
      await finishSave.promise
      await save(session)
    }
    if (cause === 'expiring token') time += 90_000
    const controller = new AbortController()
    const timeout = new DOMException('Deadline reached', 'TimeoutError')
    const waiting = client.authorizedRequest('/side-chat', { signal: controller.signal }, scope)
      .catch(error => error)
    await started.promise
    controller.abort(timeout)
    const outcome = await Promise.race([waiting, setImmediate('still waiting')])
    time = now + 90_000
    const other = client.authorizedRequest('/other', {}, scope)
    release.resolve()
    await saving.promise
    const duringSave = client.authorizedRequest('/other', {}, scope)
    finishSave.resolve()
    assert.deepEqual((await Promise.all([other, duringSave])).map(response => response.ok), [true, true])
    assert.equal(outcome, timeout)
    assert.equal(rotations, 2)
    assert.equal(sends, cause === 'expiring token' ? 0 : 1)
    assert.equal((await store.load())?.refreshToken, rotatedRefreshToken)
  })
}

test('PKCE login and a separate editor session leave the desktop credential isolated', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'linksense-auth-'))
  const store = new LinkSenseSessionStore(dataDir)
  const calls: string[] = []
  let editorChallenge = ''
  let refreshedBootstrap: Promise<Response> | undefined

  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    calls.push(`${init?.method ?? 'GET'} ${url.pathname}`)
    if (url.pathname === '/api/v1/system/desktop-instance') {
      return json(descriptor)
    }
    if (url.pathname === '/api/v1/auth/desktop/authorize') {
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + accessToken)
      editorChallenge = JSON.parse(String(init?.body)).code_challenge
      return json({ data: { code: editorCode } })
    }
    if (url.pathname === '/api/v1/auth/desktop/exchange') {
      const body = JSON.parse(String(init?.body)) as Record<string, string>
      assert.equal(body.redirect_uri, desktopLoginRedirectUri)
      assert.equal(body.code_verifier.length, 43)
      if (body.code === editorCode) {
        assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'), editorChallenge)
      }
      return new Response(null, {
        status: 204,
        headers: {
          'x-linksense-desktop-protocol': '1',
          'set-cookie': `linksense_refresh=${body.code === editorCode ? editorToken : refreshToken}; Path=/api/v1/auth; HttpOnly`,
        },
      })
    }
    if (url.pathname === '/api/v1/auth/refresh') {
      assert.equal(init?.headers && (init.headers as Record<string, string>).cookie, `linksense_refresh=${refreshToken}`)
      return json(
        {
          data: {
            access_token: accessToken,
            access_token_expires_at: '2026-12-10T13:00:00.000Z',
            refresh_session_expires_at: '2027-01-10T12:00:00.000Z',
            user,
          },
        },
        {
          'set-cookie': `linksense_refresh=${rotatedRefreshToken}; Path=/api/v1/auth; HttpOnly`,
        },
      )
    }
    if (url.pathname === '/api/v1/system/bootstrap') {
      assert.match(String((init?.headers as Record<string, string>).authorization), /^Bearer /u)
      assert.ok(init?.signal)
      if (refreshedBootstrap) return refreshedBootstrap
      return json({
        data: {
          initialized: true,
          system_name: 'Fixture LinkSense',
          desktop_cloud_tasks: true,
          ai_harness: 'codex',
          available_ai_harnesses: ['codex', 'pi'],
          default_ai_harness_selection_required: true,
        },
      })
    }
    if (url.pathname === '/api/v1/me') {
      assert.equal(init?.method, 'PATCH')
      assert.deepEqual(JSON.parse(String(init.body)), { running_message_action: 'steer' })
      return json({ data: {
        id: user.id, running_message_action: 'steer', avatar_url: null,
        registration_source: 'organization_invitation', weekly_credit_limit: null,
      } })
    }
    if (url.pathname === '/api/v1/desktop/local-model/responses') {
      assert.equal(
        (init?.headers as Record<string, string>).authorization,
        'Bearer grant-token',
      )
      return json({ ok: true })
    }
    if (url.pathname === '/api/v1/auth/logout') {
      assert.equal(init?.method, 'POST')
      return new Response(null, { status: 204 })
    }
    throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url.pathname}`)
  }

  const client = new LinkSenseAuthClient(store, {
    fetcher,
    now: () => now,
    openExternal: async (url) => {
      const authorization = new URL(url)
      const state = authorization.searchParams.get('state')
      assert.ok(state)
      await client.handleCallback(
        `linksense-desktop://auth/callback?state=${encodeURIComponent(state)}&code=${'d'.repeat(43)}`,
      )
    },
  })

  const status = await client.login('https://linksense.example.com')
  assert.equal(status.signedIn, true)
  assert.equal(status.user?.email, 'user@example.com')
  assert.equal(status.bootstrap?.systemName, 'Fixture LinkSense')
  assert.equal(status.bootstrap?.aiHarness, 'codex')
  assert.equal(status.bootstrap?.selectionRequired, true)
  refreshedBootstrap = Promise.resolve(json({ data: {
    initialized: true, desktop_cloud_tasks: true, ai_harness: 'pi',
    default_ai_harness_selection_required: false,
  } }))
  assert.equal((await client.bootstrap()).aiHarness, 'pi')
  assert.equal(client.status().bootstrap?.selectionRequired, false)
  assert.equal(JSON.stringify(status).includes(accessToken), false)
  assert.equal(JSON.stringify(status).includes(refreshToken), false)
  assert.equal((await store.load())?.refreshToken, rotatedRefreshToken)
  assert.ok(calls.includes('POST /api/v1/auth/desktop/exchange'))
  assert.ok(calls.includes('POST /api/v1/auth/refresh'))
  const relayed = await client.requestWithBearer(
    '/api/v1/desktop/local-model/responses',
    'grant-token',
    { method: 'POST', body: '{}' },
  )
  assert.deepEqual(await relayed.json(), { ok: true })

  const scope = linkSenseAccountScope(status)
  assert.ok(status.origin && scope)
  assert.equal(status.user?.runningMessageAction, 'queue')
  await assert.rejects(client.setRunningMessageAction('steer', 'other account'), { name: 'LinkSenseSessionExpiredError' })
  await assert.rejects(client.setRunningMessageAction('unknown', scope))
  assert.equal(calls.filter(call => call === 'PATCH /api/v1/me').length, 0)
  await client.setRunningMessageAction('steer', scope)
  assert.equal(client.status().user?.runningMessageAction, 'steer')
  assert.equal(client.status().user?.email, 'user@example.com')
  const editor = await client.createEditorSession(status.origin, scope, AbortSignal.timeout(1_000))
  assert.equal(editor, editorToken)
  assert.equal((await store.load())?.refreshToken, rotatedRefreshToken)
  await client.revokeRefreshSession(status.origin, editor)
  assert.equal(client.status().signedIn, true)
  assert.equal((await store.load())?.refreshToken, rotatedRefreshToken)
  await assert.rejects(
    client.createEditorSession(status.origin, 'other account', AbortSignal.timeout(1_000)),
    { name: 'LinkSenseSessionExpiredError' },
  )
  const late = Promise.withResolvers<Response>()
  refreshedBootstrap = late.promise
  const refresh = client.bootstrap()
  await client.logout()
  late.resolve(json({ data: { desktop_cloud_tasks: true, ai_harness: 'dsh' } }))
  await assert.rejects(refresh, { name: 'LinkSenseSessionExpiredError' })
  assert.equal(client.status().bootstrap, null)
  assert.equal(client.status().signedIn, false)
  assert.equal(await store.load(), null)
})
