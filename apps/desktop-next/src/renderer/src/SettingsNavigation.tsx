import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { desktopSettings, personalSettings, settingsIcons, type SettingsCategory } from './settingsCatalog'
import { settingsSearchText } from './settingsSearch'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectGroupLabel, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { IconButton } from '@/components/ui/button'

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
    return window.linksense.onSettingsSearch(focus)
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
      <Select
        value={category}
        onValueChange={value => {
          const item = [...desktopSettings, ...personalSettings].find(entry => entry === value)
          if (item) onChange(item)
        }}
      >
        <SelectTrigger className="settings-select w-auto" aria-label={t('nav.settings')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {groups.map(group => (
            <SelectGroup key={group.name}>
              <SelectGroupLabel>{t(`settings.navigation.${group.name}`)}</SelectGroupLabel>
              {group.items.map(id => (
                <SelectItem key={id} value={id}>{t(`settings.categories.${id}`)}</SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    )
  }

  const visible = groups.map(group => ({
    ...group,
    items: group.items.filter(id => settingsSearchText(id, t).toLocaleLowerCase().includes(normalized)),
  }))

  return (
    <div className="settings-navigation min-h-0 flex flex-1 flex-col">
      <label className="settings-search">
        <span className="nav-glyph nav-search inline-block flex-none w-4 h-4 bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />
        <Input
          type="search"
          ref={searchInput}
          value={search}
          className="h-auto min-h-0 rounded-none border-0 bg-transparent px-0 py-0 focus:border-0"
          aria-label={t('settings.navigation.search')}
          placeholder={t('settings.navigation.search')}
          onChange={event => setSearch(event.currentTarget.value)}
        />
      </label>
      <div className="settings-navigation-scroll min-h-0 flex-1 flex flex-col gap-3 overflow-y-auto overscroll-contain -mx-[var(--nav-inset)] px-[var(--nav-inset)] pt-0.5 pb-2.5 [scroll-padding-block:4px]">
        {visible.every(group => group.items.length === 0) && (
          <p role="status" className="settings-navigation-empty m-0 px-[9px] py-1 text-[var(--ls-muted)]">{t('settings.navigation.noResults')}</p>
        )}
        {visible.filter(group => group.items.length > 0).map(group => (
          <section key={group.name} className="settings-navigation-group grid grid-cols-[minmax(0,1fr)] gap-0.5 flex-none">
            <h2 className="settings-navigation-heading m-0 px-[9px] text-muted text-xs font-medium leading-[18px]">{t(`settings.navigation.${group.name}`)}</h2>
            <nav className="settings-category-list grid grid-cols-[minmax(0,1fr)] gap-px" aria-label={t(`settings.navigation.${group.name}`)}>
              {group.items.map(id => {
                const Icon = settingsIcons[id]
                const title = t(`settings.categories.${id}`)
                return (
                  <IconButton bare
                    key={id}
                    type="button"
                    className="nav-item w-full min-h-8 flex items-center gap-[9px] px-[9px] py-[5px] rounded-lg text-left text-ink text-ui transition-[background-color,color] duration-[120ms] ease-[ease] hover:bg-[color-mix(in_srgb,var(--ls-text)_5%,transparent)] focus-visible:outline-2 focus-visible:outline-[var(--ls-muted)] focus-visible:outline-offset-[-2px]"
                    aria-current={category === id ? 'page' : undefined}
                    ref={category === id ? currentRef : undefined}
                    aria-controls={category === id ? `settings-panel-${id}` : undefined}
                    onClick={() => onChange(id)}
                  >
                    <Icon size={16} strokeWidth={2} aria-hidden="true" />
                    <span className="nav-label flex-1 min-w-0 px-[5px] py-[2px] -mx-[5px] -my-[2px] rounded-[5px] truncate">{title}</span>
                  </IconButton>
                )
              })}
            </nav>
          </section>
        ))}
      </div>
    </div>
  )
}
