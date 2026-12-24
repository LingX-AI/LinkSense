import { memo, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CheckCircle2Icon,
  CircleIcon,
  ListChecksIcon,
  LoaderCircleIcon,
} from 'lucide-react'
import type { Part } from '../../shared/protocol'
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceTitle,
} from '@/components/ui/trace'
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
    <TraceCollapsible defaultOpen className="runtime-plan gap-1 min-w-0 text-[13px] text-muted">
      <TraceCollapsibleTrigger
        type="button"
        className="runtime-plan-head w-full gap-2 min-h-[30px] hover:text-ink"
      >
        <TraceIcon className="runtime-plan-icon">
          <ListChecksIcon size={16} />
        </TraceIcon>
        <TraceTitle className="runtime-plan-title text-ink font-[560] whitespace-nowrap">{t('chat.plan.title')}</TraceTitle>
        <TraceDescription className="runtime-plan-count text-xs whitespace-nowrap">
          {t('chat.plan.summary', { completed: plan.completed, total: plan.total })}
        </TraceDescription>
        <span
          className="runtime-plan-progress flex-1 min-w-9 max-w-[150px] h-1 rounded-full bg-selected overflow-hidden"
          role="progressbar"
          aria-label={t('chat.plan.title')}
          aria-valuemin={0}
          aria-valuemax={plan.total}
          aria-valuenow={plan.completed}
        >
          <span style={{ width: `${percent}%` }} />
        </span>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="runtime-plan-body">
        <ol className="runtime-plan-steps grid gap-0.5 m-0 [list-style:none]">
          {plan.entries.map((entry, index) => (
            <li key={`${index}:${entry.text}`} className="runtime-plan-step flex items-start gap-2 py-1 [overflow-wrap:anywhere]" data-state={entry.status}>
              <span className="runtime-plan-step-icon flex-none inline-flex mt-0.5 text-subtle">
                <StatusIcon status={entry.status} />
              </span>
              <span className="runtime-plan-step-text flex-1 min-w-0">{entry.text}</span>
              <span className="sr-only">{t(`chat.plan.status.${entry.status}`)}</span>
            </li>
          ))}
        </ol>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
})
