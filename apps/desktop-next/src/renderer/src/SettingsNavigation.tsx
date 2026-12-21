import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { desktopSettings, personalSettings, settingsIcons, type SettingsCategory } from './settingsCatalog'

export type { SettingsCategory } from './settingsCatalog'

const groups = [
  { name: 'desktop', items: desktopSettings },
  { name: 'personal', items: personalSettings },
] as const

interface Props {
  category: SettingsCategory
  compact?: boolean
  searchInput?: RefObject<HTMLInputElement | null>
  onChange(category: SettingsCategory): void
}

export function useSettingsSearch(active: boolean, sidebarOpen: boolean, setOpen: (open: boolean) => void) {
  const search = useRef<HTMLInputElement>(null)
  const requested = useRef(false)

  useLayoutEffect(() => {
    if (!active) requested.current = false
    if (sidebarOpen && requested.current) {
      requested.current = false
      search.current?.focus()
    }
  }, [active, sidebarOpen])

  useEffect(() => {
    if (!active) return
    const focus = () => {
      if (search.current) search.current.focus()
      else {
        requested.current = true
        setOpen(true)
      }
    }
    const focusSearch = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat ||
          !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey ||
          event.key.toLowerCase() !== 'k') return
      event.preventDefault()
      focus()
    }
    const unsubscribe = window.linksense.onSettingsSearch(focus)
    window.addEventListener('keydown', focusSearch)
    return () => {
      unsubscribe()
      window.removeEventListener('keydown', focusSearch)
    }
  }, [active, setOpen])

  return search
}

export function SettingsNavigation({ category, compact = false, onChange, searchInput }: Props) {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const currentRef = useRef<HTMLButtonElement>(null)
  const normalized = search.trim().toLocaleLowerCase()

  useLayoutEffect(() => {
    if (!compact) currentRef.current?.scrollIntoView({ block: 'nearest' })
  }, [category, compact])

  if (compact) {
    return (
      <select
        className="settings-text-input"
        aria-label={t('nav.settings')}
        value={category}
        onChange={event => {
          const id = event.currentTarget.value
          const item = [...desktopSettings, ...personalSettings].find(entry => entry === id)
          if (item) onChange(item)
        }}
      >
        {groups.map(group => (
          <optgroup key={group.name} label={t(`settings.navigation.${group.name}`)}>
            {group.items.map(id => (
              <option key={id} value={id}>{t(`settings.categories.${id}`)}</option>
            ))}
          </optgroup>
        ))}
      </select>
    )
  }

  const details: Partial<Record<SettingsCategory, string[]>> = {
    general: [t('appearance.language'), t('settings.notifications.title'), t('settings.webGeneral')],
    connection: [t('settings.linksense.serverUrlAria'), t('settings.linksense.desktopSignIn')],
    device: [
      t('settings.computer.heading'), t('settings.computer.accessibility'),
      t('settings.computer.screenRecording'), t('settings.computer.automation'),
      t('settings.localProviders.heading'), t('settings.codexCapabilities.heading'),
      'Codex', 'Claude Code', 'MCP', 'Skills',
    ],
  }
  const visible = groups.map(group => ({
    ...group,
    items: group.items.filter(id =>
      `${t(`settings.categories.${id}`)} ${t(`settings.categoryDescription.${id}`)}`
        .toLocaleLowerCase().includes(normalized) ||
      details[id]?.some(value => value.toLocaleLowerCase().includes(normalized))),
  }))

  return (
    <div className="settings-navigation">
      <label className="settings-search">
        <span className="nav-glyph nav-search" aria-hidden="true" />
        <input
          type="search"
          ref={searchInput}
          value={search}
          aria-label={t('settings.navigation.search')}
          aria-keyshortcuts="Meta+K Control+K"
          placeholder={t('settings.navigation.search')}
          onChange={event => setSearch(event.currentTarget.value)}
        />
        {!search && <kbd aria-hidden="true">{navigator.platform.startsWith('Mac') ? '⌘K' : 'Ctrl K'}</kbd>}
      </label>
      <div className="settings-navigation-scroll">
        {visible.every(group => group.items.length === 0) && (
          <p role="status" className="settings-navigation-empty">{t('settings.navigation.noResults')}</p>
        )}
        {visible.filter(group => group.items.length > 0).map(group => (
          <section key={group.name} className="settings-navigation-group">
            <h2 className="settings-navigation-heading">{t(`settings.navigation.${group.name}`)}</h2>
            <nav className="settings-category-list" aria-label={t(`settings.navigation.${group.name}`)}>
              {group.items.map(id => {
                const Icon = settingsIcons[id]
                const title = t(`settings.categories.${id}`)
                return (
                  <button
                    key={id}
                    type="button"
                    className="nav-item"
                    data-tooltip-ignore="true"
                    aria-current={category === id ? 'page' : undefined}
                    ref={category === id ? currentRef : undefined}
                    aria-controls={category === id ? `settings-panel-${id}` : undefined}
                    onClick={() => onChange(id)}
                  >
                    <Icon size={16} strokeWidth={2} aria-hidden="true" />
                    <span className="nav-label">{title}</span>
                  </button>
                )
              })}
            </nav>
          </section>
        ))}
      </div>
    </div>
  )
}
