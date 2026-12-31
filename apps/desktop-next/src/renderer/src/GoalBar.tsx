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
      className="task-goal-bar flex flex-wrap items-center gap-x-3 gap-y-1.5 w-full min-w-0 py-2 px-3 border border-edge rounded-xl bg-elevated text-[12px] text-muted max-[560px]:items-start"
      data-status={goal.status}
      aria-label={t('chat.goal.regionLabel')}
    >
      <span className="task-goal-status inline-flex items-center gap-1.5 flex-none text-brand font-semibold">
        <TargetIcon size={14} aria-hidden="true" />
        {t(`chat.goal.status.${goal.status}`)}
      </span>
      <span className="task-goal-objective flex-1 min-w-[160px] overflow-hidden text-ink text-ellipsis whitespace-nowrap max-[560px]:basis-full max-[560px]:order-3 max-[560px]:whitespace-normal">
        {t('chat.goal.label')} · {goal.objective}
      </span>
      <span className="task-goal-meta inline-flex flex-none gap-2.5 text-subtle tabular-nums">
        <span>{formatGoalDuration(elapsed, t)}</span>
        <span>{formatGoalTokens(goal.tokensUsed, goal.tokenBudget, i18n.resolvedLanguage, t)}</span>
      </span>
    </section>
  )
}