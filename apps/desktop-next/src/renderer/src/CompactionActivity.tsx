import { CheckIcon, ListCollapseIcon } from 'lucide-react'
import { Trace, TraceIcon, TraceLine, TraceTitle } from '@/components/ui/trace'

interface Props {
  active: boolean
  label: string
}

/** A stable status row shared by inline and standalone compaction events. */
export function CompactionActivity({ active, label }: Props) {
  return (
    <div
      className={`compaction-activity${active ? ' is-active' : ' is-complete'}`}
      data-state={active ? 'active' : 'complete'}
      role="status"
      aria-live="polite"
      aria-busy={active}
    >
      <Trace className="w-full">
        <TraceLine status={active ? 'running' : undefined} className="w-full text-inherit">
          <TraceIcon className="compaction-activity-icon size-6">
            <ListCollapseIcon size={15} />
          </TraceIcon>
          <TraceTitle className="compaction-activity-label flex-1 min-w-0">{label}</TraceTitle>
          <span className="compaction-activity-state" aria-hidden="true">
            {active ? <span className="compaction-activity-spinner" /> : <CheckIcon size={14} />}
          </span>
        </TraceLine>
      </Trace>
    </div>
  )
}
