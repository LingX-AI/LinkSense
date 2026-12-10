import { useTranslation } from "react-i18next"

import { getErrorMessage } from "@/api/error-message"
import { notify } from "@/components/feedback/notification"
import { Alert, AlertDescription } from "@/components/ui/alert"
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
import {
  useDeleteOrganizationMemory,
  type MemoryDeletionTarget,
} from "@/features/organization-memory/queries"

export function MemoryDeleteDialog({
  id,
  title,
  target,
  onClose,
}: {
  id: string
  title: string
  target: MemoryDeletionTarget
  onClose: () => void
}) {
  const { t } = useTranslation()
  const removal = useDeleteOrganizationMemory(id, target)
  const entry = target === "entry"
  const description = {
    entry: "organizationMemory.deleteEntryDescription",
    adminProposal: "organizationMemory.deleteRequestDescription",
    memberProposal: "organizationMemory.deleteWithdrawnRequestDescription",
  } as const

  return (
    <AlertDialog
      open
      onOpenChange={(open, details) => {
        if (open) return
        if (removal.isPending) details.cancel()
        else onClose()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t(
              entry
                ? "organizationMemory.deleteEntry"
                : "organizationMemory.deleteRequest"
            )}
          </AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">
            {t(description[target], { title })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {removal.isError && (
          <Alert variant="destructive">
            <AlertDescription>
              {getErrorMessage(removal.error, t)}
            </AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={removal.isPending}>
            {t("common.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={removal.isPending}
            onClick={() =>
              removal.mutate(undefined, {
                onSuccess: () => {
                  notify.success(
                    t(
                      entry
                        ? "organizationMemory.entryDeleted"
                        : "organizationMemory.requestDeleted"
                    )
                  )
                  onClose()
                },
              })
            }
          >
            {t(removal.isPending ? "common.saving" : "common.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
