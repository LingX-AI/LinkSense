import { useLayoutEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import type { Blocker } from "react-router-dom"

import { isDesktopEditor } from "@/app/desktop-editor"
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

function answerDesktop(allow: boolean) {
  window.dispatchEvent(
    new CustomEvent("linksense:settings:decision", { detail: allow })
  )
}

// A desktop sidebar click may unmount this view without a router transition.
// Keep the decision and all draft values inside the form until the user answers.
export function SettingsLeaveDialog({
  dirty,
  pending,
  blocker,
  description,
  onDiscard,
}: {
  dirty: boolean
  pending: boolean
  blocker?: Blocker
  description?: string
  onDiscard?: () => void
}) {
  const { t } = useTranslation()
  const [requested, setRequested] = useState(false)

  useLayoutEffect(() => {
    if ((!dirty && !pending) || !isDesktopEditor(window.location.pathname))
      return
    const leave = (event: Event) => {
      if (event.defaultPrevented) return
      event.preventDefault()
      if (pending) answerDesktop(false)
      else setRequested(true)
    }
    // A pending save gets first refusal when this page has multiple forms.
    window.addEventListener("linksense:settings:leave", leave, pending)
    return () =>
      window.removeEventListener("linksense:settings:leave", leave, pending)
  }, [dirty, pending])

  if (!requested && blocker?.state !== "blocked") return null

  const decide = (discard: boolean) => {
    if (discard) onDiscard?.()
    if (requested) {
      setRequested(false)
      answerDesktop(discard)
    }
    if (blocker?.state === "blocked") {
      if (discard) blocker.proceed()
      else blocker.reset()
    }
  }

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) decide(false)
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("settings.unsavedChangesTitle")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {description ?? t("settings.unsavedFormDescription")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("settings.stayOnPage")}</AlertDialogCancel>
          <AlertDialogAction
            type="button"
            variant="destructive"
            onClick={() => decide(true)}
          >
            {t("settings.discardChanges")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
