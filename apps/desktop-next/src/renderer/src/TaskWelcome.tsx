import { useTranslation } from 'react-i18next'
import { BookOpen, Bug, ChartColumn, FileText, GitPullRequest, ListChecks, Route, SquarePen } from 'lucide-react'
import { useWorkspaceMode } from './WorkspaceMode'

export function TaskWelcome() {
  const { t, i18n } = useTranslation()
  const code = useWorkspaceMode() === 'code'
  return (
    <div className="task-welcome">
      {code ? <h1>{t('workspace.title')}</h1> :
        <h1>{t('start.title')}{/^(zh|ja)/.test(i18n.language) ? '' : ' '}<span>{t('start.accent')}</span></h1>}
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
        <button type="button" key={id} onClick={() => onPrompt(t(`workspace.${id}Prompt`), false)}>
          <Icon size={16} aria-hidden="true" />
          {t(`workspace.${id}`)}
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
