import { Radio as RadioPrimitive } from '@base-ui/react/radio'
import { RadioGroup as RadioGroupPrimitive } from '@base-ui/react/radio-group'
import { cn } from '@/lib/utils'

function RadioGroup({ className, ...props }: RadioGroupPrimitive.Props) {
  // `relative` keeps Base UI's visually hidden radio inputs inside the group's scroll container;
  // otherwise they anchor to the document and clicking an option scrolls the whole app shell.
  return <RadioGroupPrimitive data-slot="radio-group" className={cn('relative flex flex-col gap-2', className)} {...props} />
}

function RadioGroupItem({ className, ...props }: RadioPrimitive.Root.Props) {
  return (
    <RadioPrimitive.Root
      data-slot="radio"
      className={cn(
        'inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-strong)] bg-elevated outline-none transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color-mix(in_srgb,var(--blue)_72%,var(--text))] data-checked:border-[var(--brand)] data-disabled:cursor-not-allowed data-disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <RadioPrimitive.Indicator data-slot="radio-indicator" className="size-2 rounded-full bg-[var(--brand)]" />
    </RadioPrimitive.Root>
  )
}

export { RadioGroup, RadioGroupItem }
