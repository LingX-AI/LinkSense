import { Popover as PopoverPrimitive } from '@base-ui/react/popover'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

/** Shared popover surface atoms (elevated panel with border, shadow and scrollbars). */
export const POPOVER_SURFACE_CLASS =
  'min-w-[min(196px,var(--available-width,95vw))] max-w-[min(320px,var(--available-width,95vw))] max-h-[min(var(--popup-max-height),var(--available-height,100vh))] overflow-y-auto overscroll-contain rounded-[14px] border border-edge bg-elevated p-[5px] text-[13px] text-ink shadow-[var(--shadow)] outline-none [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar]:h-2 [&::-webkit-scrollbar-thumb]:border-2'

function Popover({ ...props }: PopoverPrimitive.Root.Props) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />
}

function PopoverTrigger({ ...props }: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverContent({
  anchor,
  bare = false,
  className,
  positionerClassName,
  align = 'center',
  alignOffset = 0,
  portalContainer,
  side = 'bottom',
  sideOffset = 4,
  collisionPadding = 10,
  collisionBoundary,
  collisionAvoidance,
  ...props
}: PopoverPrimitive.Popup.Props &
  Pick<
    PopoverPrimitive.Positioner.Props,
    'align' | 'alignOffset' | 'anchor' | 'side' | 'sideOffset' | 'collisionPadding' | 'collisionBoundary' | 'collisionAvoidance'
  > & {
    bare?: boolean
    portalContainer?: PopoverPrimitive.Portal.Props['container']
    positionerClassName?: string
  }) {
  return (
    <PopoverPrimitive.Portal container={portalContainer}>
      <PopoverPrimitive.Positioner
        anchor={anchor}
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        collisionBoundary={collisionBoundary}
        collisionAvoidance={collisionAvoidance}
        className={cn('isolate z-[140] [-webkit-app-region:no-drag]', positionerClassName)}
      >
        <PopoverPrimitive.Popup
          data-slot="popover-content"
          data-browser-occluder=""
          className={cn(
            !bare && cn(POPOVER_SURFACE_CLASS, 'z-50 flex w-[min(320px,var(--available-width))] flex-col duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0'),
            className,
          )}
          {...props}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  )
}

function PopoverClose({ ...props }: PopoverPrimitive.Close.Props) {
  return <PopoverPrimitive.Close data-slot="popover-close" {...props} />
}

function PopoverHeader({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="popover-header" className={cn('flex flex-col gap-1 text-[13px]', className)} {...props} />
}

function PopoverTitle({ className, ...props }: PopoverPrimitive.Title.Props) {
  return <PopoverPrimitive.Title data-slot="popover-title" className={cn('text-[14px] font-medium text-ink', className)} {...props} />
}

function PopoverDescription({ className, ...props }: PopoverPrimitive.Description.Props) {
  return <PopoverPrimitive.Description data-slot="popover-description" className={cn('text-muted', className)} {...props} />
}

export { Popover, PopoverClose, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger }
