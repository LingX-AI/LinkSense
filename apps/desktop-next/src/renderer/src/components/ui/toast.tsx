import * as React from 'react'
import { cn } from '@/lib/utils'

const TOAST_CLASS = 'absolute top-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 max-w-[70%] pt-2 pr-2.5 pb-2 pl-3.5 rounded-[var(--r-md)] bg-elevated shadow-[var(--shadow)] text-[13.5px]'

function Toast({
  className,
  tone = 'default',
  ...props
}: React.ComponentProps<'div'> & { tone?: 'default' | 'error' }) {
  return (
    <div
      data-slot="toast"
      role="alert"
      className={cn(TOAST_CLASS, tone === 'error' && 'text-danger', className)}
      {...props}
    />
  )
}

function ToastText({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="toast-text"
      className={cn('overflow-hidden text-ellipsis whitespace-nowrap', className)}
      {...props}
    />
  )
}

export { Toast, ToastText }