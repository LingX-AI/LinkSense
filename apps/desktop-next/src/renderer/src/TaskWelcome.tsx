import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, BookOpen, Bug, ChartColumn, Cloud, FileText, GitPullRequest, ListChecks, Route, SquarePen } from 'lucide-react'
import { useWorkspaceMode } from './WorkspaceMode'

export function TaskWelcome({ folder, path }: { folder?: ReactNode; path?: string | null }) {
  const { t, i18n } = useTranslation()
  const code = useWorkspaceMode() === 'code'
  if (code) return (
    <div className="task-welcome code-welcome">
      {folder ?? <h1><Cloud size={21} aria-hidden="true" />{t('workspace.cloudTitle')}</h1>}
      {path ? <bdi title={path}>{path}</bdi>
        : <p>{t(folder ? 'workspace.localScope' : 'workspace.cloudScope')}</p>}
    </div>
  )
  return (
    <div className="task-welcome">
      <h1>{t('start.title')}{/^(zh|ja)/.test(i18n.language) ? '' : ' '}<span>{t('start.accent')}</span></h1>
    </div>
  )
}

const suggestions = [
  { id: 'analyzeFile', Icon: FileText },
  { id: 'analyzeData', Icon: ChartColumn },
  { id: 'searchKnowledge', Icon: BookOpen },
  { id: 'createDeliverable', Icon: SquarePen },
] as const

const codeSuggestions = [
  { id: 'explore', Icon: Route },
  { id: 'debug', Icon: Bug },
  { id: 'review', Icon: GitPullRequest },
  { id: 'tests', Icon: ListChecks },
] as const

interface Props {
  onPrompt: (text: string, needsFile: boolean) => void
  onBrowseKnowledge: () => void
}

export function TaskSuggestions({ onPrompt, onBrowseKnowledge }: Props) {
  const { t } = useTranslation()
  const code = useWorkspaceMode() === 'code'
  return (
    <div className="task-welcome-actions" role="group" aria-label={t('chat.welcome.suggestions')}>
      {code ? codeSuggestions.map(({ id, Icon }) => (
        <button type="button" key={id} aria-label={t(`workspace.${id}`)}
          onClick={() => onPrompt(t(`workspace.${id}Prompt`), false)}>
          <Icon size={16} aria-hidden="true" />
          <span><span>{t(`workspace.${id}`)}</span><small>{t(`workspace.${id}Hint`)}</small></span>
          <ArrowUpRight size={14} aria-hidden="true" />
        </button>
      )) : suggestions.map(({ id, Icon }) => (
        <button
          key={id}
          type="button"
          onClick={id === 'searchKnowledge' ? onBrowseKnowledge
            : () => onPrompt(t(`chat.welcome.${id}.prompt`), id !== 'createDeliverable')}
        >
          <Icon size={16} aria-hidden="true" />
          {t(`chat.welcome.${id}.title`)}
        </button>
      ))}
    </div>
  )
}
