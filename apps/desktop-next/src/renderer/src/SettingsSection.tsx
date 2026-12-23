import { ChevronDownIcon } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'

interface Props {
  id: string
  title: string
  description?: string
  children: ReactNode
}

export function SettingsSection({ id, title, description, children }: Props) {
  return (
    <section className="settings-section grid grid-cols-[minmax(0,1fr)] gap-[var(--desktop-section-header-gap)] m-0 [.settings-section+&]:mt-[var(--desktop-section-gap)]" aria-labelledby={id}>
      <header className="settings-section-label min-w-0">
        <h2 id={id} className="text-[var(--ls-heading)]">{title}</h2>
        {description && <p id={`${id}-description`}>{description}</p>}
      </header>
      <div className="settings-section-body min-w-0 grid grid-cols-[minmax(0,1fr)] gap-2 [&>*]:min-w-0">{children}</div>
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
