import type { ReactNode } from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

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

export interface SettingsOption {
  value: string
  label: ReactNode
  disabled?: boolean
}

interface SettingsSelectProps {
  value: string
  onChange(value: string): void
  options: readonly SettingsOption[]
  id?: string
  name?: string
  disabled?: boolean
  className?: string
  placeholder?: ReactNode
  'aria-label'?: string
  'aria-labelledby'?: string
  'aria-describedby'?: string
  'aria-busy'?: boolean
}

export function SettingsSelect({
  value,
  onChange,
  options,
  id,
  name,
  disabled,
  className,
  placeholder,
  ...aria
}: SettingsSelectProps) {
  return (
    <Select value={value} items={options.map(option => ({ value: option.value, label: option.label }))}
      onValueChange={next => onChange(next ?? '')} disabled={disabled} name={name}>
      <SelectTrigger
        id={id}
        aria-label={aria['aria-label']}
        aria-labelledby={aria['aria-labelledby']}
        aria-describedby={aria['aria-describedby']}
        aria-busy={aria['aria-busy']}
        className={className ? `settings-select w-full ${className}` : 'settings-select w-full'}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map(option => (
          <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
