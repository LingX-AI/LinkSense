import * as React from 'react'
import { Menu as MenuPrimitive } from '@base-ui/react/menu'
import { CheckIcon, ChevronRightIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

const ITEM_BASE =
  `relative flex min-h-[32px] w-full cursor-default items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left text-[13px] leading-[18px] font-[450] text-ink outline-none select-none hover:not-disabled:bg-hover focus-visible:bg-hover data-[highlighted]:bg-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[variant=destructive]:text-danger data-[variant=destructive]:focus-visible:bg-[color-mix(in_srgb,var(--danger)_9%,transparent)] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4`

function DropdownMenu<Payload>({ ...props }: MenuPrimitive.Root.Props<Payload>) {
  return <MenuPrimitive.Root data-slot="dropdown-menu" {...props} />
}

function DropdownMenuPortal({ ...props }: MenuPrimitive.Portal.Props) {
  return <MenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />
}

function DropdownMenuTrigger<Payload>({ ...props }: MenuPrimitive.Trigger.Props<Payload>) {
  return <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />
}

function DropdownMenuContent({
  align = 'start',
  alignOffset = 0,
  side = 'bottom',
  sideOffset = 4,
  anchor,
  bare = false,
  className,
  positionerClassName,
  portalContainer,
  collisionPadding = 8,
  collisionBoundary,
  collisionAvoidance,
  ...props
}: MenuPrimitive.Popup.Props &
  Pick<
    MenuPrimitive.Positioner.Props,
    'align' | 'alignOffset' | 'side' | 'sideOffset' | 'anchor' | 'collisionPadding' | 'collisionBoundary' | 'collisionAvoidance'
  > & {
    bare?: boolean
    portalContainer?: MenuPrimitive.Portal.Props['container']
    positionerClassName?: string
  }) {
  return (
    <MenuPrimitive.Portal container={portalContainer}>
      <MenuPrimitive.Positioner
        className={cn('isolate z-[140] outline-none [-webkit-app-region:no-drag]', positionerClassName)}
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        anchor={anchor}
        collisionPadding={collisionPadding}
        collisionBoundary={collisionBoundary}
        collisionAvoidance={collisionAvoidance}
      >
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-content"
          data-browser-occluder=""
          className={cn(
            !bare && 'z-50 max-h-[min(var(--popup-max-height),var(--available-height))] w-max min-w-32 max-w-[min(320px,var(--available-width))] origin-[var(--transform-origin)] overflow-x-hidden overflow-y-auto rounded-[14px] border border-edge bg-elevated p-[5px] text-[13px] text-ink shadow-[var(--shadow)] outline-none duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:overflow-hidden data-closed:fade-out-0',
            className,
          )}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  )
}

function DropdownMenuGroup({ ...props }: MenuPrimitive.Group.Props) {
  return <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: MenuPrimitive.GroupLabel.Props & { inset?: boolean }) {
  return (
    <MenuPrimitive.GroupLabel
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn('px-2 py-1.5 text-[11px] font-semibold tracking-[0.01em] text-subtle data-inset:pl-7', className)}
      {...props}
    />
  )
}

function DropdownMenuItem({
  className,
  inset,
  variant = 'default',
  bare = false,
  ...props
}: MenuPrimitive.Item.Props & {
  inset?: boolean
  variant?: 'default' | 'destructive'
  bare?: boolean
}) {
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(!bare && ITEM_BASE, 'data-inset:pl-7', className)}
      {...props}
    />
  )
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  inset,
  bare = false,
  indicatorClassName,
  ...props
}: MenuPrimitive.CheckboxItem.Props & { inset?: boolean; bare?: boolean; indicatorClassName?: string }) {
  return (
    <MenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      data-inset={inset}
      className={cn(!bare && ITEM_BASE, 'pr-8 data-inset:pl-7', className)}
      checked={checked}
      {...props}
    >
      <span className={cn('pointer-events-none absolute right-2 flex items-center justify-center', indicatorClassName)} data-slot="dropdown-menu-checkbox-item-indicator">
        <MenuPrimitive.CheckboxItemIndicator>
          <CheckIcon className="size-4" />
        </MenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
    </MenuPrimitive.CheckboxItem>
  )
}

function DropdownMenuRadioGroup({ ...props }: MenuPrimitive.RadioGroup.Props) {
  return <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
}

function DropdownMenuRadioItem({
  className,
  children,
  inset,
  bare = false,
  indicatorClassName,
  ...props
}: MenuPrimitive.RadioItem.Props & { inset?: boolean; bare?: boolean; indicatorClassName?: string }) {
  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      data-inset={inset}
      className={cn(!bare && ITEM_BASE, 'pr-8 data-inset:pl-7', className)}
      {...props}
    >
      <span className={cn('pointer-events-none absolute right-2 flex items-center justify-center', indicatorClassName)} data-slot="dropdown-menu-radio-item-indicator">
        <MenuPrimitive.RadioItemIndicator>
          <CheckIcon className="size-4" />
        </MenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </MenuPrimitive.RadioItem>
  )
}

function DropdownMenuSeparator({ className, bare = false, ...props }: MenuPrimitive.Separator.Props & { bare?: boolean }) {
  return <MenuPrimitive.Separator data-slot="dropdown-menu-separator" className={cn(!bare && '-mx-1 my-1 h-px bg-divider', className)} {...props} />
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="dropdown-menu-shortcut" className={cn('ml-auto text-[11px] tracking-widest text-subtle', className)} {...props} />
}

function DropdownMenuSub({ ...props }: MenuPrimitive.SubmenuRoot.Props) {
  return <MenuPrimitive.SubmenuRoot data-slot="dropdown-menu-sub" {...props} />
}

function DropdownMenuSubTrigger({
  className,
  inset,
  bare = false,
  showChevron = true,
  children,
  ...props
}: MenuPrimitive.SubmenuTrigger.Props & { inset?: boolean; bare?: boolean; showChevron?: boolean }) {
  return (
    <MenuPrimitive.SubmenuTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      className={cn(!bare && ITEM_BASE, 'data-inset:pl-7 data-popup-open:bg-hover', className)}
      {...props}
    >
      {children}
      {showChevron && <ChevronRightIcon className="ml-auto" />}
    </MenuPrimitive.SubmenuTrigger>
  )
}

function DropdownMenuSubContent({
  align = 'start',
  alignOffset = -3,
  side = 'right',
  sideOffset = 0,
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent>) {
  return (
    <DropdownMenuContent
      data-slot="dropdown-menu-sub-content"
      className={cn('w-max min-w-32', className)}
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      {...props}
    />
  )
}

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
}
