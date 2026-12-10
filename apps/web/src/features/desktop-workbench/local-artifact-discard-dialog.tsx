import { useRef } from "react"
import { useTranslation } from "react-i18next"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"

export function LocalArtifactDiscardDialog({
  name,
  open,
  saving = false,
  onCancel,
  onDiscard,
}: {
  name: string
  open: boolean
  saving?: boolean
  onCancel: () => void
  onDiscard: () => void
}) {
  const { t } = useTranslation()
  const keepEditing = useRef<HTMLButtonElement>(null)
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel()
      }}
    >
      <AlertDialogContent
        size="sm"
        initialFocus={keepEditing}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t("settings.unsavedChangesTitle")}</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">
            {saving
              ? t("desktopWorkbench.editor.savingBeforeLeaving")
              : t("desktopWorkbench.editor.discard", { name })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={keepEditing}>
            {t("settings.stayOnPage")}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={saving}
            onClick={onDiscard}
          >
            {t("settings.discardChanges")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
