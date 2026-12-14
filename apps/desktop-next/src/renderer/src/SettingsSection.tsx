import { ChevronDownIcon, type LucideIcon } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'

interface Props {
  id: string
  title: string
  description?: string
  icon: LucideIcon
  children: ReactNode
}

export function SettingsSection({ id, title, description, icon: Icon, children }: Props) {
  return (
    <section className="settings-section" aria-labelledby={id}>
      <div className="settings-section-label">
        <span className="settings-section-icon" aria-hidden="true"><Icon size={20} /></span>
        <div>
          <h2 id={id}>{title}</h2>
          {description && <p id={`${id}-description`}>{description}</p>}
        </div>
      </div>
      <div className="settings-section-body">{children}</div>
    </section>
  )
}

/** Keep the platform picker and its keyboard behavior, including type-ahead. */
export function SettingsSelect({ className, ...props }: ComponentProps<'select'>) {
  return (
    <span className="settings-select">
      <select className={className ? `settings-text-input ${className}` : 'settings-text-input'} {...props} />
      <ChevronDownIcon size={16} aria-hidden="true" />
    </span>
  )
}
