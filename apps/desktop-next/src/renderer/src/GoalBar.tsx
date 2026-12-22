import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { TargetIcon } from 'lucide-react'
import {
  formatGoalDuration,
  formatGoalTokens,
  projectGoalElapsedSeconds,
  type TaskGoal,
} from './goalPresentation'

export function GoalBar({ goal }: { goal: TaskGoal }) {
  const { t, i18n } = useTranslation()
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    setNowMs(Date.now())
    if (goal.status !== 'active') return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [goal.status, goal.updatedAt])
  const elapsed = projectGoalElapsedSeconds(goal, nowMs)
  return (
    <section
      className="task-goal-bar"
      data-status={goal.status}
      aria-label={t('chat.goal.regionLabel')}
    >
      <span className="task-goal-status">
        <TargetIcon size={14} aria-hidden="true" />
        {t(`chat.goal.status.${goal.status}`)}
      </span>
      <span className="task-goal-objective" title={goal.objective}>
        {t('chat.goal.label')} · {goal.objective}
      </span>
      <span className="task-goal-meta">
        <span>{formatGoalDuration(elapsed, t)}</span>
        <span>{formatGoalTokens(goal.tokensUsed, goal.tokenBudget, i18n.resolvedLanguage, t)}</span>
      </span>
    </section>
  )
}