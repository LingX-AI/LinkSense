import { useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { Project } from '../../shared/protocol'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { Input } from '@/components/ui/input'
import { Check, ChevronDown, Folder, FolderPlus, Search, X } from 'lucide-react'
import { COMPOSER_PILL_COLLAPSE_CLASS, COMPOSER_PILL_HIDE_CLASS, PILL_CHEVRON_CLASS, PILL_CLASS, PILL_LABEL_CLASS } from './Menu'
import { cn } from '@/lib/utils'
import { Button, IconButton } from '@/components/ui/button'

interface Props {
  projects: Project[]
  selectedId: string | null
  onChoose: (id: string | null) => void
  onAdd: () => void
}


const PROJECT_POPOVER_CLASS = 'project-popover flex flex-col w-[min(296px,var(--available-width))] [&>:not(.project-list)]:shrink-0'
const PROJECT_SEARCH_CLASS = 'project-search h-[38px] flex items-center gap-[9px] px-[9px] text-subtle [&_svg]:flex-none'
const PROJECT_SEARCH_INPUT_CLASS = 'w-full min-w-0 border-0 outline-0 bg-transparent text-ink font-[inherit] text-[length:var(--desktop-ui-size)] placeholder:text-subtle [&::-webkit-search-cancel-button]:opacity-55'
const PROJECT_LIST_CLASS = 'project-list min-h-0 max-h-56 overflow-y-auto overscroll-contain pr-0.5 [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-thumb]:border-2'
const PROJECT_OPTION_CLASS = 'project-option w-full min-h-[34px] flex items-center gap-[9px] px-2.5 py-[7px] rounded-[11px] text-left text-[length:var(--desktop-ui-size)] [&>span]:min-w-0 [&>span]:overflow-hidden [&>span]:text-ellipsis [&>span]:whitespace-nowrap [&>span:first-child]:flex-1'
const PROJECT_ACTION_CLASS = 'project-action w-full min-h-[34px] flex items-center gap-[9px] px-2.5 py-[7px] rounded-[11px] text-left text-[length:var(--desktop-ui-size)] [&>span]:min-w-0 [&>span]:overflow-hidden [&>span]:text-ellipsis [&>span]:whitespace-nowrap [&>span]:flex-1'
const PROJECT_EMPTY_CLASS = 'project-empty min-h-[42px] flex items-center justify-center p-4 text-subtle text-[13px]'
const PROJECT_SEPARATOR_CLASS = 'popover-separator project-separator h-px mx-1 my-1 bg-divider'
const PROJECT_CHECK_CLASS = 'project-check flex-none text-current'

export function ProjectPicker({ projects, selectedId, onChoose, onAdd }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const selected = projects.find((project) => project.id === selectedId) ?? null

  const close = () => {
    setOpen(false)
    setQuery('')
  }

  const normalizedQuery = query.trim().toLocaleLowerCase()
  const matches = normalizedQuery
    ? projects.filter((project) =>
        `${project.name}\n${project.path}`.toLocaleLowerCase().includes(normalizedQuery),
      )
    : projects

  const choose = (id: string | null) => {
    close()
    if (id !== selectedId) onChoose(id)
  }

  const moveFocus = (event: KeyboardEvent<HTMLElement>, direction: 1 | -1) => {
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
    if (buttons.length === 0) return
    event.preventDefault()
    const current = buttons.findIndex(button => button === document.activeElement)
    const next = current < 0 ? (direction === 1 ? 0 : buttons.length - 1) : current + direction
    buttons[(next + buttons.length) % buttons.length]?.focus()
  }

  return (
    <div className="project-picker relative flex-none min-w-0">
      <Popover open={open} onOpenChange={next => next ? setOpen(true) : close()}>
        <PopoverTrigger
          type="button"
          className={cn('group project-picker-trigger', PILL_CLASS, COMPOSER_PILL_COLLAPSE_CLASS)}
          aria-label={t('chat.project.triggerAria', {
            name: selected?.name ?? t('chat.project.none'),
          })}
        >
          <Folder size={15} aria-hidden="true" />
          <span className={cn(PILL_LABEL_CLASS, COMPOSER_PILL_HIDE_CLASS)}>
            {selected?.name ?? t('chat.project.choose')}
          </span>
          <ChevronDown size={14} className={cn(PILL_CHEVRON_CLASS, COMPOSER_PILL_HIDE_CLASS)} />
        </PopoverTrigger>

        <PopoverContent side="top" align="start" sideOffset={6} collisionPadding={10}
          className={PROJECT_POPOVER_CLASS}
          initialFocus={projects.length ? searchRef : true}
          aria-label={t('chat.project.dialogAria')}>
              {projects.length > 0 && (
                <label className={PROJECT_SEARCH_CLASS}>
                  <Search size={16} />
                  <Input
                    bare
                    ref={searchRef}
                    type="search"
                    className={PROJECT_SEARCH_INPUT_CLASS}
                    value={query}
                    placeholder={t('chat.project.search')}
                    aria-label={t('chat.project.searchAria')}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return
                      if (event.key === 'ArrowDown') {
                        event.preventDefault()
                        listRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
                      }
                      if (event.key === 'Enter' && matches[0]) {
                        event.preventDefault()
                        choose(matches[0].id)
                      }
                    }}
                  />
                </label>
              )}

              <div
                ref={listRef}
                className={PROJECT_LIST_CLASS}
                role="listbox"
                aria-label={t('chat.project.listAria')}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') moveFocus(event, 1)
                  if (event.key === 'ArrowUp') moveFocus(event, -1)
                }}
              >
                {matches.map((project) => {
                  const checked = project.id === selectedId
                  return (
                    <Button bare
                      key={project.id}
                      type="button"
                      role="option"
                      aria-selected={checked}
                      className={`${PROJECT_OPTION_CLASS} ${checked ? 'checked bg-selected text-brand' : 'text-muted hover:bg-hover hover:text-ink focus-visible:bg-hover focus-visible:text-ink focus-visible:outline-0'}`}
                      onClick={() => choose(project.id)}
                    >
                      <Folder size={17} />
                      <span>{project.name}<small className="project-option-path block overflow-hidden text-ellipsis whitespace-nowrap text-[12px] font-normal text-muted" dir="auto">{project.path}</small></span>
                      {checked && <Check size={15} className={PROJECT_CHECK_CLASS} />}
                    </Button>
                  )
                })}
                {matches.length === 0 && (
                  <div className={PROJECT_EMPTY_CLASS} role="status">
                    {projects.length === 0
                      ? t('chat.project.noneYet')
                      : t('chat.project.noMatches')}
                  </div>
                )}
              </div>

              <Separator className={PROJECT_SEPARATOR_CLASS} />
              <Button bare
                type="button"
                aria-pressed={selectedId === null}
                className={`${PROJECT_ACTION_CLASS} ${selectedId === null ? 'checked bg-selected text-brand' : 'text-muted hover:bg-hover hover:text-ink focus-visible:bg-hover focus-visible:text-ink focus-visible:outline-0'}`}
                onClick={() => choose(null)}
              >
                <X size={16} />
                <span>{t('chat.project.noProject')}</span>
                {selectedId === null && <Check size={15} className={PROJECT_CHECK_CLASS} />}
              </Button>
              <IconButton bare
                type="button"
                className={`${PROJECT_ACTION_CLASS} text-muted hover:bg-hover hover:text-ink focus-visible:bg-hover focus-visible:text-ink focus-visible:outline-0`}
                onClick={() => {
                  close()
                  onAdd()
                }}
              >
                <FolderPlus size={16} />
                <span>{t('chat.project.newProject')}</span>
              </IconButton>
        </PopoverContent>
      </Popover>
    </div>
  )
}
