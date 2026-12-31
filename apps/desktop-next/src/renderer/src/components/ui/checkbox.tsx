import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox'
import { Check, Minus } from 'lucide-react'
import { cn } from '@/lib/utils'

function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        'group peer relative inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[5px] border border-[color-mix(in_srgb,var(--ls-muted)_50%,var(--ls-border))] bg-elevated text-accent-fg transition-colors duration-150 outline-none hover:not-disabled:border-[var(--brand)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color-mix(in_srgb,var(--blue)_72%,var(--text))] data-checked:border-[var(--accent)] data-checked:bg-accent data-indeterminate:border-[var(--accent)] data-indeterminate:bg-accent data-disabled:cursor-not-allowed data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-3',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator className="grid place-content-center">
        <Check size={12} strokeWidth={3} aria-hidden="true" className="group-data-indeterminate:hidden" />
        <Minus size={12} strokeWidth={3} aria-hidden="true" className="hidden group-data-indeterminate:block" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
