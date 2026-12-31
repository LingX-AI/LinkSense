import { Input as InputPrimitive } from '@base-ui/react/input'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

function Input({ className, type, bare = false, ...props }: ComponentProps<'input'> & { bare?: boolean }) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={bare ? className : cn(
        'flex h-8 w-full min-w-0 items-center rounded-[8px] border border-[var(--desktop-field-edge)] bg-canvas px-[9px] py-[5px] text-[length:var(--desktop-ui-size)] leading-5 text-ink transition-colors duration-150 outline-none placeholder:text-subtle hover:not-disabled:not-focus:border-[color-mix(in_srgb,var(--ls-muted)_48%,var(--ls-border))] focus:border-[var(--ls-muted)] disabled:cursor-not-allowed disabled:opacity-65 aria-invalid:border-[var(--danger)]',
        className,
      )}
      {...props}
    />
  )
}

export { Input }
