import { ChevronDownIcon, CloudIcon, LaptopIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router-dom"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

import { desktopCloudPath, desktopLocalPath } from "./paths"

export function DesktopExecutionPicker({
  cloud,
  disabled,
}: {
  cloud: boolean
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const mode = cloud ? "cloud" : "device"
  const Icon = cloud ? CloudIcon : LaptopIcon
  const label = t(`desktopWorkbench.${mode}`)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            aria-label={`${t("desktopWorkbench.executionLocation")} · ${label}`}
            className="h-8 max-w-full gap-1.5 rounded-full bg-(--app-workbench-context-surface) px-2.5 text-xs font-medium"
            data-slot="desktop-execution-picker"
          />
        }
      >
        <Icon className="size-3.5" aria-hidden="true" />
        <span className="truncate">{label}</span>
        <ChevronDownIcon className="size-3 text-muted-foreground" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t("desktopWorkbench.executionLocation")}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={mode}
            onValueChange={(value: unknown) => {
              if (value === "device") void navigate(desktopLocalPath)
              if (value === "cloud") void navigate(desktopCloudPath)
            }}
          >
            {([
              { value: "device", icon: LaptopIcon },
              { value: "cloud", icon: CloudIcon },
            ] as const).map(({ value, icon: ModeIcon }) => (
              <DropdownMenuRadioItem
                key={value}
                value={value}
                closeOnClick
                className="items-start gap-2 py-2"
              >
                <ModeIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span className="grid min-w-0 gap-0.5">
                  {t(`desktopWorkbench.${value}`)}
                  <span className="text-xs font-normal text-muted-foreground">
                    {t(`desktopWorkbench.${value}ExecutionDescription`)}
                  </span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
