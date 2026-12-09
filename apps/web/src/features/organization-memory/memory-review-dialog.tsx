import { useId, useState } from "react"
import {
  organizationMemoryFieldLimits,
  type OrganizationMemoryEntry,
  type OrganizationMemoryProposalRecord,
  type OrganizationMemoryReviewInput,
} from "@linksense/shared"
import { useTranslation } from "react-i18next"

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
import { dialogBodyStyles } from "@/components/ui/dialog-layout"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Textarea } from "@/components/ui/textarea"
import { MemoryEntryContent } from "@/features/organization-memory/memory-entries"
import { useReviewOrganizationMemory } from "@/features/organization-memory/queries"
import { cn } from "@/lib/utils"

export function MemoryReviewDialog({
  proposal,
  current,
  onClose,
}: {
  proposal: OrganizationMemoryProposalRecord
  current: OrganizationMemoryEntry | undefined
  onClose: () => void
}) {
  const { t } = useTranslation()
  const commentId = useId()
  const [comment, setComment] = useState("")
  const withdrawalId =
    proposal.status === "approved" && proposal.withdrawal?.status === "pending"
      ? proposal.withdrawal.id
      : undefined
  const mutation = useReviewOrganizationMemory(proposal.id, withdrawalId)
  const pending = mutation.isPending
  const pendingDecision = pending ? mutation.variables?.decision : undefined
  const isEdit = !withdrawalId && proposal.entry_id !== null
  const hasTitleChange =
    current !== undefined && current.title !== proposal.title
  const conflict =
    mutation.error instanceof ApiError &&
    mutation.error.errorCode === "CONFLICT"
  const stale = Boolean(
    isEdit && current?.revision_id !== proposal.base_revision_id
  )

  function review(decision: OrganizationMemoryReviewInput["decision"]) {
    if (pending || (decision === "approve" && (stale || conflict))) return
    mutation.mutate(
      { decision, comment: comment.trim() || undefined },
      {
        onSuccess: ({ status }) => {
          notify.success(
            t(
              withdrawalId
                ? status === "approved"
                  ? "organizationMemory.withdrawn"
                  : "organizationMemory.withdrawalRejected"
                : `organizationMemory.${status}`
            )
          )
          onClose()
        },
      }
    )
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
      <DialogContent
        variant="workspace"
        closeLabel={t("common.close")}
        className={cn(
          "flex flex-col gap-4 overflow-hidden [&_[data-slot=dialog-header]]:gap-1 [&_[data-slot=dialog-title]]:text-xl [&_[data-slot=dialog-title]]:font-semibold [&_[data-slot=dialog-title]:not(.sr-only)]:min-h-0",
          isEdit && "sm:max-w-200"
        )}
      >
        <DialogHeader className="shrink-0">
          <p className="pr-12 text-xs font-medium text-muted-foreground">
            {t(
              withdrawalId
                ? "organizationMemory.reviewWithdrawal"
                : isEdit
                  ? "organizationMemory.editReview"
                  : "organizationMemory.newReview"
            )}
          </p>
          <DialogTitle className="wrap-anywhere">{proposal.title}</DialogTitle>
          <DialogDescription>
            {t(
              withdrawalId
                ? current?.revision_id === proposal.id
                  ? "organizationMemory.reviewCurrentWithdrawalDescription"
                  : "organizationMemory.reviewWithdrawalDescription"
                : isEdit
                  ? "organizationMemory.reviewDescription"
                  : "organizationMemory.newReviewDescription"
            )}
          </DialogDescription>
        </DialogHeader>
        <div className={dialogBodyStyles("flex min-w-0 flex-col gap-4")}>
          <div className={cn("grid min-w-0 gap-3", isEdit && "sm:grid-cols-2")}>
            {isEdit && (
              <section className="flex min-w-0 flex-col gap-2 rounded-xl bg-muted/55 px-4 py-3.5">
                <h3 className="text-xs font-medium text-muted-foreground">
                  {t("organizationMemory.current")}
                </h3>
                {current ? (
                  <>
                    {hasTitleChange && (
                      <p className="font-medium wrap-anywhere">
                        {current.title}
                      </p>
                    )}
                    <MemoryEntryContent content={current} />
                  </>
                ) : (
                  <p className="text-muted-foreground">
                    {t("common.notAvailable")}
                  </p>
                )}
              </section>
            )}
            <section className="flex min-w-0 flex-col gap-2 rounded-xl bg-accent/50 px-4 py-3.5">
              <h3 className="text-xs font-semibold text-primary">
                {t("organizationMemory.proposed")}
              </h3>
              {isEdit && hasTitleChange && (
                <p className="font-medium wrap-anywhere">{proposal.title}</p>
              )}
              <MemoryEntryContent content={proposal} />
            </section>
          </div>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={commentId}>
                {t("organizationMemory.reviewCommentOptional")}
              </FieldLabel>
              <Textarea
                id={commentId}
                value={comment}
                onChange={(event) => setComment(event.target.value)}
                maxLength={organizationMemoryFieldLimits.reviewComment}
                className="min-h-16"
                rows={2}
                disabled={pending}
              />
            </Field>
          </FieldGroup>
          {(stale || mutation.error) && (
            <Alert variant="destructive">
              <AlertDescription>
                {stale
                  ? t("organizationMemory.stale")
                  : getErrorMessage(mutation.error, t)}
              </AlertDescription>
            </Alert>
          )}
        </div>
        <DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-between border-t border-border pt-4 sm:justify-between">
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            {t("common.cancel")}
          </Button>
          <div className="ml-auto flex flex-wrap justify-end gap-2">
            <Button
              variant="destructive-ghost"
              onClick={() => review("reject")}
              disabled={pending}
              aria-busy={pendingDecision === "reject" || undefined}
            >
              {t(
                pendingDecision === "reject"
                  ? "common.saving"
                  : withdrawalId
                    ? "organizationMemory.rejectWithdrawal"
                    : "organizationMemory.reject"
              )}
            </Button>
            <Button
              onClick={() => review("approve")}
              disabled={pending || stale || conflict}
              aria-busy={pendingDecision === "approve" || undefined}
            >
              {t(
                pendingDecision === "approve"
                  ? "common.saving"
                  : withdrawalId
                    ? "organizationMemory.approveWithdrawal"
                    : "organizationMemory.approve"
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
