import { Trash2Icon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  ActionTooltipContent,
  Tooltip,
  TooltipTrigger,
} from "@/components/ui/tooltip"

export function MemoryDeleteButton({
  label,
  onClick,
}: {
  label: string
  onClick: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            onClick={onClick}
          />
        }
      >
        <Trash2Icon aria-hidden="true" />
      </TooltipTrigger>
      <ActionTooltipContent>{label}</ActionTooltipContent>
    </Tooltip>
  )
}
