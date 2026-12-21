import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createInstance } from 'i18next'
import { GlobeIcon } from 'lucide-react'
import { tsImport } from 'tsx/esm/api'
import { enUS } from '../src/renderer/src/i18n/en-US.ts'
import type { LinkSenseConnectionState } from '../src/shared/linksense.ts'
import type { LinkSenseCapability, LinkSenseMarketplaceItem } from '../src/shared/capabilities.ts'

const { LinkSenseManagementPage, ResourceSearch, ResourceState, ResourceSummary }:
  typeof import('../src/renderer/src/LinkSenseManagementPage.tsx') =
    await tsImport('../src/renderer/src/LinkSenseManagementPage.tsx', import.meta.url)
const { SettingsSelect }: typeof import('../src/renderer/src/SettingsSection.tsx') =
  await tsImport('../src/renderer/src/SettingsSection.tsx', import.meta.url)
const { AccountSettings }: typeof import('../src/renderer/src/AccountSettings.tsx') =
  await tsImport('../src/renderer/src/AccountSettings.tsx', import.meta.url)
const { CapabilitySummary }: typeof import('../src/renderer/src/CapabilitiesPage.tsx') =
  await tsImport('../src/renderer/src/CapabilitiesPage.tsx', import.meta.url)

// tsx resolves the renderer as CommonJS in this package. Use its provider instance.
const { I18nextProvider }: typeof import('react-i18next') = createRequire(import.meta.url)('react-i18next')
const i18n = createInstance()
await i18n.init({ lng: 'en-US', resources: { 'en-US': { translation: enUS } } })

function render(content: ReactElement): string {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, content))
}

const signedOut: LinkSenseConnectionState = {
  signedIn: false, origin: null, user: null, instance: null, bootstrap: null,
}
const signedIn: LinkSenseConnectionState = {
  ...signedOut,
  signedIn: true, origin: 'https://server.example',
  instance: { id: 'test', displayName: 'Test', minimumDesktopVersion: '0.1.0' },
  user: { id: '1', role: 'user', name: 'Test user', email: 'test@example.org' },
}

test('resource gates show one description and only the action available to this account', () => {
  const page = (status: LinkSenseConnectionState | null) => render(createElement(LinkSenseManagementPage, {
    description: enUS.sites.signInDescription, icon: GlobeIcon, editor: 'sites',
    status, filters: 'Resource filters', children: 'Website list',
    onConnect: () => {}, onReload: async () => {},
  }))
  const pending = page(null)
  assert.ok(pending.includes(enUS.common.loadingLinkSense))
  assert.doesNotMatch(pending, /<button/)
  const gate = page(signedOut)
  assert.equal(gate.split(enUS.sites.signInDescription).length, 2)
  assert.ok(gate.includes(enUS.cloud.gate.connect))
  assert.doesNotMatch(gate, /Resource filters|Website list/)
  const ready = page({ ...signedIn, origin: 'https://workspace.example.org' })
  assert.ok(ready.includes(enUS.common.openLinkSenseEditor))
  assert.doesNotMatch(ready, /<h1>/)
  assert.ok(!ready.includes(enUS.cloud.gate.connect))
  assert.match(ready, /Resource filters.*Website list/)
  assert.ok(!page({ ...signedIn, origin: null }).includes(enUS.common.openLinkSenseEditor))
})

test('account settings show the active form inline on selection with no second launch action', () => {
  for (const target of ['security', 'privacyMasking', 'profile', 'quota', 'mcp'] as const) {
    const page = (connection: LinkSenseConnectionState) => render(createElement(AccountSettings, {
      connection, target, onConnect: () => {},
    }))
    assert.ok(page(signedOut).includes(enUS.settings.editor.signIn))
    assert.doesNotMatch(page(signedOut), /data-editor-target/)
    const ready = page(signedIn)
    assert.ok(ready.includes(`data-editor-target="${target}"`))
    assert.ok(ready.includes(enUS.common.loadingLinkSense))
    assert.doesNotMatch(ready, /<button/)
    assert.ok(!ready.includes(enUS.settings.editor.signIn))
  }
})

test('search and native pickers retain their accessible names and selected values', () => {
  const search = render(createElement(ResourceSearch, {
    label: enUS.sites.searchAria, placeholder: enUS.sites.searchPlaceholder, value: 'report', onChange: () => {},
  }))
  assert.ok(search.includes(`aria-label="${enUS.sites.searchAria}"`))
  assert.match(search, /type="search".*value="report"/)
  const select = render(createElement(SettingsSelect, {
    id: 'provider', 'aria-label': enUS.models.sharedDefault, value: 'two', onChange: () => {},
  }, createElement('option', { value: 'one' }, 'One'), createElement('option', { value: 'two' }, 'Two')))
  assert.match(select, /<select/)
  assert.ok(select.includes(`aria-label="${enUS.models.sharedDefault}"`))
  assert.match(select, /value="two" selected=""/)
})

test('filtered resource states announce no matches and summaries preserve complete title and metadata', () => {
  const empty = render(createElement(ResourceState, { filtered: true, children: enUS.sites.noMatches }))
  assert.match(empty, /role="status"/)
  assert.ok(empty.includes(enUS.sites.noMatches))
  assert.doesNotMatch(empty, /<button/)
  const title = 'long-resource-name'.repeat(6)
  const summary = render(createElement(ResourceSummary, {
    title, icon: GlobeIcon, badges: enUS.common.published, children: 'Last run and next run',
  }))
  assert.ok(summary.includes(`<h2>${title}</h2>`))
  assert.match(summary, /Last run and next run/)
})

test('installed skills omit repeated title rows but keep distinct descriptions and slugs', () => {
  const skill: LinkSenseCapability = {
    id: 'local', type: 'skill', name: 'linksense-local-browser', display_name: null,
    slug: 'linksense-local-browser', description: null, is_builtin: true, status: 'active',
    logo_url: null, preference_status: 'enabled', can_delete: false, created_at: null, updated_at: null,
  }
  const summary = (overrides: Partial<LinkSenseCapability>) =>
    render(createElement(CapabilitySummary, { item: { ...skill, ...overrides }, badges: 'Built in' }))
  assert.equal(summary({}).split(skill.name).length, 2)
  assert.doesNotMatch(summary({ display_name: skill.slug, description: '  ' }), /<span>/)
  assert.match(summary({ display_name: 'Browser' }), /<span>linksense-local-browser<\/span>/)
  assert.match(summary({ description: 'Read web pages' }), /<span>Read web pages<\/span>/)
  assert.match(summary({ description: skill.name, slug: 'web' }), /<span>web<\/span>/)
})

test('marketplace publisher is shown once with install count when the description is missing or redundant', () => {
  const summary = (description: string | null) => {
    const item: LinkSenseMarketplaceItem = {
      listing_id: 'listing', type: 'plugin', publisher_name: 'Acme', install_count: 2,
      installed_capability_id: null, update_available: false,
      release: { id: 'release', name: 'Calendar', display_name: null, description,
        logo_url: null, release_notes: null, published_at: null },
    }
    return render(createElement(CapabilitySummary, { item, badges: 'Plugin' }))
  }
  for (const description of [null, '', ' Acme ', 'Calendar']) {
    const html = summary(description)
    assert.equal(html.split('Acme').length, 2)
    assert.match(html, /Acme · 2 installs/)
    assert.doesNotMatch(html, /<span>/)
  }
  assert.match(summary('Schedule meetings'), /<span>Schedule meetings<\/span>/)
})
