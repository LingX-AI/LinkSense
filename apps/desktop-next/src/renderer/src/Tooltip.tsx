import type { ReactNode } from 'react'
import { Tooltip as TooltipRoot, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export function Tooltip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <TooltipRoot>
      <TooltipTrigger delay={350} render={<span className="inline-flex" />}>
        {children}
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </TooltipRoot>
  )
}
