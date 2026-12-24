import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

const FOCUS_CLASS = 'outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color-mix(in_srgb,var(--blue)_72%,var(--text))] disabled:cursor-default'

const buttonVariants = cva(
  `inline-flex shrink-0 items-center justify-center whitespace-nowrap font-medium transition-[color,background-color,border-color,opacity] duration-150 ${FOCUS_CLASS} disabled:opacity-55 [&_svg]:flex-none`,
  {
    variants: {
      variant: {
        default: 'rounded-full border border-[var(--border-strong)] px-[14px] py-[6px] text-[13.5px] text-ink hover:not-disabled:bg-hover',
        primary: 'rounded-full border border-[var(--accent)] bg-accent px-[14px] py-[6px] text-[13.5px] text-accent-fg hover:not-disabled:opacity-90',
        danger: 'rounded-full border border-[var(--danger)] bg-[var(--danger)] px-[14px] py-[6px] text-[13.5px] text-white hover:not-disabled:bg-[color-mix(in_srgb,var(--danger)_88%,#000)] disabled:opacity-58 dark:text-[var(--bg)]',
        ghost: 'rounded-full border border-transparent px-[14px] py-[6px] text-[13.5px] text-muted hover:not-disabled:bg-hover hover:not-disabled:text-ink',
      },
      size: {
        default: '',
        icon: 'h-8 w-8 p-0',
        'icon-sm': 'h-6 w-6 p-0',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
)

const iconButtonVariants = cva(
  `inline-flex shrink-0 items-center justify-center rounded-[var(--r-sm)] text-muted transition-colors duration-150 ${FOCUS_CLASS} hover:not-disabled:bg-hover hover:not-disabled:text-ink disabled:opacity-55 [&_svg]:flex-none`,
  {
    variants: {
      size: {
        default: 'h-8 w-8',
        small: 'h-6 w-6',
      },
    },
    defaultVariants: { size: 'default' },
  },
)

function Button({
  className,
  variant = 'default',
  size = 'default',
  bare = false,
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants> & { bare?: boolean }) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(!bare && buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
}

function IconButton({
  className,
  size = 'default',
  bare = false,
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof iconButtonVariants> & { bare?: boolean }) {
  return (
    <ButtonPrimitive
      data-slot="icon-button"
      className={cn(!bare && iconButtonVariants({ size }), className)}
      {...props}
    />
  )
}

export { Button, IconButton, buttonVariants, iconButtonVariants }
