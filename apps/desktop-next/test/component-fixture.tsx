/* global document, window */
import React, { type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { i18n } from '../src/renderer/src/i18n'
import '../src/renderer/src/styles.css'
import '../src/renderer/src/tailwind.css'

interface FixtureModule {
  name: string
  widths: number[]
  render: () => ReactNode
}

type FixtureEntry = FixtureModule & { id: string }

const modules = import.meta.glob<{ default: FixtureModule }>('./component-fixtures/*.fixture.tsx', { eager: true })
const fixtures: FixtureEntry[] = Object.entries(modules)
  .map(([filePath, module]) => ({
    id: filePath.replace('./component-fixtures/', '').replace('.fixture.tsx', ''),
    ...module.default,
  }))
  .sort((a, b) => a.id.localeCompare(b.id))

const rootElement = document.getElementById('root')!
const root = createRoot(rootElement)

function stage(fixture: FixtureEntry, width: number, theme: 'light' | 'dark'): ReactNode {
  document.documentElement.dataset.theme = theme
  return (
    <I18nextProvider i18n={i18n}>
      <div
        data-fixture-root
        className="fixture-stage"
        style={{ width, background: 'var(--workspace-bg)', boxSizing: 'border-box' }}
      >
        {fixture.render()}
      </div>
    </I18nextProvider>
  )
}

function renderFixture(id: string, width: number, theme: 'light' | 'dark') {
  const fixture = fixtures.find(entry => entry.id === id)
  if (!fixture) throw new Error(`Unknown fixture: ${id}`)
  root.render(stage(fixture, width, theme))
}

async function boot() {
  await i18n.changeLanguage('en-US')
  if (document.fonts?.ready) await document.fonts.ready
  renderFixture(fixtures[0]?.id ?? '', fixtures[0]?.widths?.[0] ?? 720, 'light')
  Object.assign(window, {
    __fixture: {
      ready: true,
      list: () => fixtures.map(entry => ({ id: entry.id, name: entry.name, widths: entry.widths })),
      async set(input: { id: string; width: number; theme: 'light' | 'dark' }) {
        renderFixture(input.id, input.width, input.theme)
        await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())))
      },
      snapshot() {
        return {
          fixture: document.querySelector('[data-fixture-root]')?.getAttribute('data-fixture-root') ?? null,
          theme: document.documentElement.dataset.theme ?? null,
          text: document.querySelector('[data-fixture-root]')?.textContent ?? '',
        }
      },
    },
  })
}

void boot()