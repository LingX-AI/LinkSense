import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  organizationMemoryChangeSchema,
  organizationMemoryFieldLimits,
  type OrganizationMemoryContent,
  type OrganizationMemoryEntry,
} from "@linksense/shared"

import { ApiError } from "@/api/client"
import { getErrorMessage } from "@/api/error-message"
import { notify } from "@/components/feedback/notification"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { useSaveOrganizationMemory } from "@/features/organization-memory/queries"

export function MemoryEditorDialog({
  entry,
  previousRequest,
  admin = false,
  onClose,
}: {
  entry: OrganizationMemoryEntry | null
  previousRequest?: OrganizationMemoryContent & { id: string }
  admin?: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const initialContent = previousRequest ?? entry
  const [title, setTitle] = useState(initialContent?.title ?? "")
  const [body, setBody] = useState(initialContent?.body ?? "")
  const [appliesTo, setAppliesTo] = useState(initialContent?.applies_to ?? "")
  const [invalidFields, setInvalidFields] = useState<readonly PropertyKey[]>([])
  const mutation = useSaveOrganizationMemory(
    admin ? "admin" : "member",
    previousRequest?.id
  )
  const pending = mutation.isPending
  const dialogTitle = admin
    ? entry
      ? "editEntry"
      : "createEntry"
    : previousRequest
      ? "reapply"
      : entry
        ? "modifyMemory"
        : "proposeNew"
  const isMemberEdit = dialogTitle === "modifyMemory"
  const description = admin
    ? "publishDescription"
    : isMemberEdit
      ? "modifyDescription"
      : "proposeDescription"
  const submitLabel = admin
    ? "publish"
    : isMemberEdit
      ? "submitModification"
      : "submit"
  const conflict =
    mutation.error instanceof ApiError &&
    mutation.error.errorCode === "CONFLICT"

  function submit() {
    if (pending) return
    const result = organizationMemoryChangeSchema.safeParse({
      title,
      body,
      applies_to: appliesTo.trim() || null,
      ...(entry && { entry_id: entry.id, base_revision_id: entry.revision_id }),
    })
    if (!result.success) {
      setInvalidFields(result.error.issues.flatMap((issue) => issue.path))
      return
    }
    setInvalidFields([])
    mutation.mutate(result.data, {
      onSuccess: () => {
        notify.success(
          t(
            admin
              ? "organizationMemory.entryPublished"
              : "organizationMemory.proposalSubmitted"
          )
        )
        onClose()
      },
    })
  }

  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return
        if (pending) details.cancel()
        else onClose()
      }}
    >
      <DialogContent variant="workspace" closeLabel={t("common.close")}>
        <DialogHeader>
          <DialogTitle>{t(`organizationMemory.${dialogTitle}`)}</DialogTitle>
          <DialogDescription>
            {t(`organizationMemory.${description}`)}
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex min-w-0 flex-col gap-6"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <FieldGroup>
            <Field data-invalid={invalidFields.includes("title") || undefined}>
              <FieldLabel htmlFor={`${id}-title`}>
                {t("organizationMemory.entryTitle")}
              </FieldLabel>
              <Input
                id={`${id}-title`}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                required
                maxLength={organizationMemoryFieldLimits.title}
                disabled={pending}
                aria-invalid={invalidFields.includes("title") || undefined}
              />
            </Field>
            <Field data-invalid={invalidFields.includes("body") || undefined}>
              <FieldLabel htmlFor={`${id}-body`}>
                {t("organizationMemory.body")}
              </FieldLabel>
              <Textarea
                id={`${id}-body`}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                required
                maxLength={organizationMemoryFieldLimits.body}
                className="max-h-72 overflow-y-auto"
                rows={6}
                disabled={pending}
                aria-invalid={invalidFields.includes("body") || undefined}
              />
            </Field>
            <Field
              data-invalid={invalidFields.includes("applies_to") || undefined}
            >
              <FieldLabel htmlFor={`${id}-applies`}>
                {t("organizationMemory.appliesToOptional")}
              </FieldLabel>
              <Textarea
                id={`${id}-applies`}
                value={appliesTo}
                onChange={(event) => setAppliesTo(event.target.value)}
                maxLength={organizationMemoryFieldLimits.appliesTo}
                rows={2}
                disabled={pending}
                aria-invalid={invalidFields.includes("applies_to") || undefined}
              />
            </Field>
          </FieldGroup>
          {(invalidFields.length !== 0 || mutation.error) && (
            <Alert variant="destructive">
              <AlertDescription>
                {invalidFields.length
                  ? t("organizationMemory.formInvalid")
                  : conflict
                    ? t("organizationMemory.editConflict")
                    : getErrorMessage(mutation.error, t)}
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={pending}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={pending || conflict}>
              {t(
                pending ? "common.saving" : `organizationMemory.${submitLabel}`
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
