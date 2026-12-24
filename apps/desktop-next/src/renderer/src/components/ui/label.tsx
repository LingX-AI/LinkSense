import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

function Label({ className, ...props }: ComponentProps<'label'>) {
  return (
    <label
      data-slot="label"
      className={cn('flex cursor-pointer items-center gap-2 text-[13px] text-ink select-none has-[[data-disabled]]:cursor-not-allowed has-[[data-disabled]]:opacity-60', className)}
      {...props}
    />
  )
}

export { Label }
