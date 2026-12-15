import { useRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, Bug, ChartColumn, CodeXml, FileText, GitPullRequest, ListChecks, Route, SquarePen } from 'lucide-react'
import { Menu } from './Menu'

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

const codeSuggestions = [
  { id: 'explore', Icon: Route },
  { id: 'debug', Icon: Bug },
  { id: 'review', Icon: GitPullRequest },
  { id: 'tests', Icon: ListChecks },
] as const

interface Props {
  inputRef: RefObject<HTMLTextAreaElement | null>
  onPrompt: (text: string, needsFile: boolean) => void
  onBrowseKnowledge: () => void
}

export function TaskSuggestions({ inputRef, onPrompt, onBrowseKnowledge }: Props) {
  const { t } = useTranslation()
  const insertingPrompt = useRef(false)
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
      <Menu
        className="coding-prompts"
        triggerClassName="coding-prompts-trigger"
        trigger={<><CodeXml size={16} aria-hidden="true" />{t('workspace.codingPrompts')}</>}
        onOpenChange={open => { if (open) insertingPrompt.current = false }}
        finalFocus={() => insertingPrompt.current ? inputRef.current : true}
        entries={codeSuggestions.map(({ id, Icon }) => ({
          id,
          label: t(`workspace.${id}`),
          description: t(`workspace.${id}Hint`),
          icon: <Icon size={15} aria-hidden="true" />,
          onSelect: () => {
            insertingPrompt.current = true
            onPrompt(t(`workspace.${id}Prompt`), false)
          },
        }))}
      />
    </div>
  )
}
