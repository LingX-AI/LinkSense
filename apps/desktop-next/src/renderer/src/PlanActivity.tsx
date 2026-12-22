import { memo, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CheckCircle2Icon,
  ChevronRightIcon,
  CircleIcon,
  ListChecksIcon,
  LoaderCircleIcon,
} from 'lucide-react'
import type { Part } from '../../shared/protocol'
import { latestPlan, type PlanStepStatus } from './runtimePresentation'

function StatusIcon({ status }: { status: PlanStepStatus }) {
  if (status === 'completed') return <CheckCircle2Icon size={15} aria-hidden="true" />
  if (status === 'inProgress') return <LoaderCircleIcon size={15} className="plan-step-spinner" aria-hidden="true" />
  return <CircleIcon size={15} aria-hidden="true" />
}

export const PlanActivity = memo(function PlanActivity({ parts }: { parts: Part[] }) {
  const { t } = useTranslation()
  const plan = useMemo(() => latestPlan(parts), [parts])
  if (!plan) return null
  const percent = Math.round((plan.completed / plan.total) * 100)
  return (
    <details className="runtime-plan" open>
      <summary>
        <ListChecksIcon size={16} aria-hidden="true" />
        <span className="runtime-plan-title">{t('chat.plan.title')}</span>
        <span className="runtime-plan-count">
          {t('chat.plan.summary', { completed: plan.completed, total: plan.total })}
        </span>
        <span
          className="runtime-plan-progress"
          role="progressbar"
          aria-label={t('chat.plan.title')}
          aria-valuemin={0}
          aria-valuemax={plan.total}
          aria-valuenow={plan.completed}
        >
          <span style={{ width: `${percent}%` }} />
        </span>
        <ChevronRightIcon size={14} className="tool-caret" aria-hidden="true" />
      </summary>
      <ol className="runtime-plan-steps">
        {plan.entries.map((entry, index) => (
          <li key={`${index}:${entry.text}`} className="runtime-plan-step" data-state={entry.status}>
            <span className="runtime-plan-step-icon">
              <StatusIcon status={entry.status} />
            </span>
            <span className="runtime-plan-step-text">{entry.text}</span>
            <span className="sr-only">{t(`chat.plan.status.${entry.status}`)}</span>
          </li>
        ))}
      </ol>
    </details>
  )
})