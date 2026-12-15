import { useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { Project } from '../../shared/protocol'
import { Popover } from '@base-ui/react/popover'
import { useWorkspaceMode } from './WorkspaceMode'
import { Check, ChevronDown, Folder, FolderCode, FolderPlus, Search, X } from 'lucide-react'

interface Props {
  projects: Project[]
  selectedId: string | null
  onChoose: (id: string | null) => void
  onAdd: () => void
}

export function ProjectPicker({ projects, selectedId, onChoose, onAdd }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const selected = projects.find((project) => project.id === selectedId) ?? null
  const code = useWorkspaceMode() === 'code'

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

  if (code && !projects.length) return (
    <div className="menu project-picker">
      <button type="button" className="pill project-picker-trigger" onClick={onAdd}>
        <FolderPlus size={21} aria-hidden="true" />{t('workspace.chooseFolder')}
      </button>
    </div>
  )

  return (
    <div className="menu project-picker">
      <Popover.Root open={open} onOpenChange={next => next ? setOpen(true) : close()}>
        <Popover.Trigger
          type="button"
          data-tooltip={t('chat.project.choose')}
          className="pill project-picker-trigger"
          title={selected?.path ?? t('chat.project.chooseHint')}
          aria-label={t('chat.project.triggerAria', {
            name: selected?.name ?? t('chat.project.none'),
          })}
        >
          {code ? <FolderCode size={21} /> : <Folder size={15} />}
          <span className="pill-label">
            {selected?.name ?? t(code ? 'workspace.chooseFolder' : 'chat.project.choose')}
          </span>
          <ChevronDown size={14} className="pill-chevron" />
        </Popover.Trigger>

        <Popover.Portal>
          <Popover.Positioner side={code ? 'bottom' : 'top'} align="start" sideOffset={6} collisionPadding={10} className="menu-position">
            <Popover.Popup className="popover project-popover" initialFocus={projects.length ? searchRef : true}
              aria-label={t('chat.project.dialogAria')}>
              {projects.length > 0 && (
                <label className="project-search">
                  <Search size={16} />
                  <input
                    ref={searchRef}
                    type="search"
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
                className="project-list"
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
                    <button
                      key={project.id}
                      type="button"
                      role="option"
                      aria-selected={checked}
                      className={`project-option${checked ? ' checked' : ''}`}
                      title={project.path}
                      onClick={() => choose(project.id)}
                    >
                      <Folder size={17} />
                      <span>{project.name}{code && <small className="project-option-path" dir="auto">{project.path}</small>}</span>
                      {checked && <Check size={15} className="project-check" />}
                    </button>
                  )
                })}
                {matches.length === 0 && (
                  <div className="project-empty" role="status">
                    {projects.length === 0
                      ? t('chat.project.noneYet')
                      : t('chat.project.noMatches')}
                  </div>
                )}
              </div>

              <div className="popover-separator project-separator" />
              <button
                type="button"
                aria-pressed={selectedId === null}
                className={`project-action${selectedId === null ? ' checked' : ''}`}
                onClick={() => choose(null)}
              >
                <X size={16} />
                <span>{t('chat.project.noProject')}</span>
                {selectedId === null && <Check size={15} className="project-check" />}
              </button>
              <button
                type="button"
                className="project-action"
                onClick={() => {
                  close()
                  onAdd()
                }}
              >
                <FolderPlus size={16} />
                <span>{t('chat.project.newProject')}</span>
              </button>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}
