import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

const TOOLTIP_CONTENT_CLASS =
  'w-max max-w-[min(280px,calc(100vw-16px))] px-2.5 py-[7px] rounded-[11px] text-[12px] leading-[1.25] font-[450] tracking-[-0.005em] text-[#f4f4f4] bg-[#303030] shadow-[0_8px_24px_rgba(0,0,0,0.3),inset_0_0_0_1px_rgba(255,255,255,0.1)] pointer-events-none origin-top transition-[opacity,transform] duration-100 data-[starting-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[ending-style]:opacity-0'

function TooltipProvider({ delay = 0, ...props }: TooltipPrimitive.Provider.Props) {
  return <TooltipPrimitive.Provider data-slot="tooltip-provider" delay={delay} {...props} />
}

function Tooltip<Payload>({ ...props }: TooltipPrimitive.Root.Props<Payload>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

function TooltipTrigger<Payload>({ ...props }: TooltipPrimitive.Trigger.Props<Payload>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

function TooltipContent({
  className,
  side = 'top',
  sideOffset = 4,
  align = 'center',
  alignOffset = 0,
  children,
  ...props
}: TooltipPrimitive.Popup.Props &
  Pick<TooltipPrimitive.Positioner.Props, 'align' | 'alignOffset' | 'side' | 'sideOffset'>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        collisionPadding={8}
        className="z-[140] [-webkit-app-region:no-drag]"
      >
        <TooltipPrimitive.Popup
          data-slot="tooltip-content"
          role="tooltip"
          data-browser-occluder=""
          className={cn(TOOLTIP_CONTENT_CLASS, className)}
          {...props}
        >
          {children}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  )
}

function TooltipArrow({ className, ...props }: ComponentProps<typeof TooltipPrimitive.Arrow>) {
  return <TooltipPrimitive.Arrow data-slot="tooltip-arrow" className={cn('fill-[#303030]', className)} {...props} />
}

export { Tooltip, TooltipArrow, TooltipContent, TooltipProvider, TooltipTrigger }
