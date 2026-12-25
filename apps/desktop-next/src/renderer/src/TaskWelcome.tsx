import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, Bug, ChartColumn, FileText, GitPullRequest, ListChecks, Route, SquarePen } from 'lucide-react'
import brandIcon from '../../main/assets/linksense.png?url'
import { greetingPeriod } from './taskStart'
import { Button } from '@/components/ui/button'
import { motion } from 'motion/react'
import { motionTransition } from '@/lib/motion'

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
    <div className="task-welcome px-[var(--workspace-gutter)] text-center">
      <motion.div className="task-welcome-heading flex min-w-0 items-center justify-center gap-[9px]"
        initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={motionTransition.base}>
        <img className="task-welcome-logo flex-none block w-[30px] h-[30px] rounded-[9px]" src={brandIcon} alt="" width={30} height={30} />
        <h1>{greeting}</h1>
      </motion.div>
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
    <motion.div className="task-welcome-actions" role="group" aria-label={t('chat.welcome.suggestions')}
      initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={motionTransition.base}>
      {suggestions.map(({ id, Icon }) => (
        <Button bare
          key={id}
          type="button"
          onClick={id === 'searchKnowledge' ? onBrowseKnowledge
            : () => onPrompt(t(`chat.welcome.${id}.prompt`), id !== 'createDeliverable')}
        >
          <Icon size={16} aria-hidden="true" />
          {t(`chat.welcome.${id}.title`)}
        </Button>
      ))}
      {codeSuggestions.map(({ id, Icon }) => (
        <Button bare
          key={id}
          type="button"
          onClick={() => onPrompt(t(`workspace.${id}Prompt`), false)}
        >
          <Icon size={16} aria-hidden="true" />
          {t(`workspace.${id}`)}
        </Button>
      ))}
    </motion.div>
  )
}
