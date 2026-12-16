import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, Bug, ChartColumn, FileText, GitPullRequest, ListChecks, Route, SquarePen } from 'lucide-react'
import brandIcon from '../../main/assets/linksense.png?url'
import { greetingPeriod } from './taskStart'

export function TaskWelcome() {
  const { t } = useTranslation()
  const [period, setPeriod] = useState(() => greetingPeriod(new Date().getHours()))
  useEffect(() => {
    const update = () => setPeriod(greetingPeriod(new Date().getHours()))
    update()
    const timer = window.setInterval(update, 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const greeting = t(`start.greetings.${period}`)
  return (
    <div className="task-welcome">
      <div className="task-welcome-heading">
        <img className="task-welcome-logo" src={brandIcon} alt="" width={30} height={30} />
        <h1>{greeting}</h1>
      </div>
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
  return (
    <div className="task-welcome-actions" role="group" aria-label={t('chat.welcome.suggestions')}>
      {suggestions.map(({ id, Icon }) => (
        <button
          key={id}
          type="button"
          data-tooltip-ignore="true"
          onClick={id === 'searchKnowledge' ? onBrowseKnowledge
            : () => onPrompt(t(`chat.welcome.${id}.prompt`), id !== 'createDeliverable')}
        >
          <Icon size={16} aria-hidden="true" />
          {t(`chat.welcome.${id}.title`)}
        </button>
      ))}
      {codeSuggestions.map(({ id, Icon }) => (
        <button
          key={id}
          type="button"
          data-tooltip-ignore="true"
          onClick={() => onPrompt(t(`workspace.${id}Prompt`), false)}
        >
          <Icon size={16} aria-hidden="true" />
          {t(`workspace.${id}`)}
        </button>
      ))}
    </div>
  )
}
