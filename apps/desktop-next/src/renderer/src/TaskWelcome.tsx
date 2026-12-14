import { useTranslation } from 'react-i18next'
import { BookOpen, ChartColumn, FileText, SquarePen } from 'lucide-react'

export function TaskWelcome() {
  const { t, i18n } = useTranslation()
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
