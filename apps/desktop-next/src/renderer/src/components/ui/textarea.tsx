import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'flex field-sizing-content min-h-16 w-full resize-y rounded-[8px] border border-[var(--border-strong)] bg-canvas px-2.5 py-[7px] text-[13px] leading-normal text-ink transition-colors duration-150 outline-none placeholder:text-subtle focus:border-[var(--text-secondary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color-mix(in_srgb,var(--blue)_72%,var(--text))] disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-[var(--danger)]',
        className,
      )}
      {...props}
    />
  )
}

export { Textarea }
