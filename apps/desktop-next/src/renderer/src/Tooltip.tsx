import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip'
import type { ReactNode } from 'react'

const TOOLTIP_POPUP_CLASS = 'w-max max-w-[min(280px,calc(100vw-16px))] px-2.5 py-[7px] rounded-[11px] text-[12px] leading-[1.25] font-[450] tracking-[-0.005em] text-[#f4f4f4] bg-[#303030] shadow-[0_8px_24px_rgba(0,0,0,0.3),inset_0_0_0_1px_rgba(255,255,255,0.1)] pointer-events-none origin-top transition-[opacity,transform] duration-100 data-[starting-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[ending-style]:opacity-0'

export function Tooltip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger delay={350} render={<span className="inline-flex" />}>
        {children}
      </BaseTooltip.Trigger>
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side="bottom" sideOffset={6} collisionPadding={8} className="menu-position">
          <BaseTooltip.Popup role="tooltip" className={TOOLTIP_POPUP_CLASS} data-browser-occluder="">
            {label}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  )
}
