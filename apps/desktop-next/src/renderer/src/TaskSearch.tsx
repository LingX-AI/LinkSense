import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Combobox } from '@base-ui/react/combobox'
import { Folder, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Project, Task } from '../../shared/protocol'
import { LocationIcon } from './ExecutionModeSwitch'
import { mergeRecentTasks } from './taskStart'
import { useCloudHistory, type CloudHistory } from './useCloudHistory'

interface SearchProps {
  account: string | null
  history: CloudHistory
  tasks: Record<string, Task[]>
  projects: Project[]
  navigation: { label: string; icon: ReactNode; action: () => void; hint?: string; shortcut?: string; keywords?: string; whenSearching?: boolean }[]
  onTask: (item: ReturnType<typeof mergeRecentTasks>[number]) => void
  onProject: (id: string) => void
  onClose: () => void
}

export function TaskSearch({ account, history, tasks, projects, navigation, onTask, onProject, onClose }: SearchProps) {
  const { t } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const [input, setInput] = useState('')
  const [limit, setLimit] = useState(12)
  const query = input.trim()
  // A search has its own cursor. Closing it never clears the user's loaded pages or scroll position.
  const results = useCloudHistory(query ? account : null, query)
  const cloud = query ? results : history
  const matches = useMemo(() => mergeRecentTasks(tasks, cloud.items, query, 'recent'), [tasks, cloud.items, query])
  const folders = useMemo(() => new Map(projects.map(project => [project.id, project.name])), [projects])
  const normalized = query.toLocaleLowerCase()
  const includes = (label: string) => label.toLocaleLowerCase().includes(normalized)
  const matchingProjects = projects.filter(project => includes(project.name) || includes(project.path))
  const options = [
    ...matches.slice(0, limit).map(item => ({
      value: item.key,
      shortcut: undefined as string | undefined,
      label: item.task.title,
      icon: <LocationIcon location={item.location} />,
      hint: item.location === 'local' && item.task.project_id
        ? folders.get(item.task.project_id) ?? t('mode.local') : t(`mode.${item.location}`),
      action: () => onTask(item),
    })),
    ...matchingProjects.slice(0, limit).map(project => ({
      value: 'project:' + project.id, shortcut: undefined as string | undefined, label: t('nav.startProjectChat', { name: project.name }),
      icon: <Folder size={15} />,
      hint: project.path, action: () => onProject(project.id),
    })),
    ...navigation
      .filter(item => !item.whenSearching || query.length > 0)
      .filter(item => includes(item.label) || (item.keywords ? item.keywords.toLocaleLowerCase().includes(normalized) : false))
      .map(item => ({ ...item, shortcut: item.shortcut as string | undefined, value: 'nav:' + item.label, hint: item.shortcut ? '' : item.hint ?? '' })),
  ]
  useLayoutEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  const label = t('workspace.find')
  const more = matches.length > limit || cloud.hasMore || matchingProjects.length > limit
  return createPortal(
    <dialog className="task-finder" aria-label={label} ref={dialog} onCancel={onClose}
      onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      <Combobox.Root<string> inline open autoHighlight filter={null}
        items={options.map(item => item.value)} inputValue={input}
        onInputValueChange={value => { setInput(value); setLimit(12) }}
        onValueChange={value => {
          const choice = options.find(item => item.value === value)
          if (!choice) return
          onClose()
          choice.action()
        }}>
        <header className="task-search">
          <span className="nav-glyph nav-search inline-block flex-none w-4 h-4 bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />
          <Combobox.Input maxLength={240} placeholder={label} aria-label={label}
            onKeyDownCapture={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) event.stopPropagation()
              else if (event.key === 'Escape') { event.preventDefault(); onClose() }
            }} />
          <button type="button" className="icon-btn small" aria-label={t('chat.dismiss')} onClick={onClose}><X size={15} /></button>
        </header>
        <Combobox.List aria-label={label}>
          {options.map(item => (
            <Combobox.Item key={item.value} value={item.value}>
              {item.icon}<bdi>{item.label}</bdi>
              {item.hint && <small dir="auto">{item.hint}</small>}
              {item.shortcut && <kbd className="ml-auto flex-none rounded border border-edge px-1.5 py-0.5 text-[10.5px] font-normal leading-4 text-subtle">{item.shortcut}</kbd>}
            </Combobox.Item>
          ))}
        </Combobox.List>
        {cloud.failed && <p role="alert">{t('start.loadFailed')}
          <button type="button" onClick={() => void cloud.refresh()}>{t('cloud.list.retry')}</button>
        </p>}
        {cloud.loading ? <p role="status">{t('cloud.list.loading')}</p> :
          !options.length && !cloud.failed ? <p role="status">{t('cloud.list.emptySearch')}</p> :
          more && <button type="button" className="session-more" onClick={() => {
            setLimit(current => current + 20)
            if (cloud.hasMore && matches.length <= limit) void cloud.refresh(true)
          }}>{t('workspace.more')}</button>}
      </Combobox.Root>
    </dialog>, document.body,
  )
}
