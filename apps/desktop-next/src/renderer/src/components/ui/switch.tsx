import { Switch as SwitchPrimitive } from '@base-ui/react/switch'
import { cn } from '@/lib/utils'

function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      nativeButton
      render={<button type="button" />}
      data-slot="switch"
      className={cn(
        `relative inline-flex h-5 w-8 flex-none cursor-pointer items-center rounded-full p-[2px] before:absolute before:inset-x-[-6px] before:inset-y-[-7px] before:content-[''] outline-none transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color-mix(in_srgb,var(--blue)_72%,var(--text))] data-unchecked:bg-[var(--desktop-switch-track)] data-checked:bg-[var(--brand)] data-disabled:cursor-not-allowed data-disabled:opacity-48 [&_[data-slot=switch-thumb]]:data-checked:translate-x-3`,
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-4 rounded-full bg-accent-fg shadow-[0_1px_2px_color-mix(in_srgb,var(--ls-heading)_15%,transparent)] transition-transform duration-150"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
