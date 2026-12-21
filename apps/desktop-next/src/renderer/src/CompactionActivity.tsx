import { CheckIcon, ListCollapseIcon } from 'lucide-react'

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
      <span className="compaction-activity-icon" aria-hidden="true">
        <ListCollapseIcon size={15} />
      </span>
      <span className="compaction-activity-label">{label}</span>
      <span className="compaction-activity-state" aria-hidden="true">
        {active ? <span className="compaction-activity-spinner" /> : <CheckIcon size={14} />}
      </span>
    </div>
  )
}
