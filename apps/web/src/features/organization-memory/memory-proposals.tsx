import type {
  OrganizationMemoryEntry,
  OrganizationMemoryProposalRecord,
} from "@linksense/shared"
import { ChevronDownIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { EmptyState } from "@/components/feedback/page-state"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { MemoryDeleteButton } from "@/features/organization-memory/memory-delete-button"
import { MemoryEntryContent } from "@/features/organization-memory/memory-entries"
import { normalizeLanguage } from "@/i18n"
import { formatDateTime } from "@/i18n/date"

type ProposalAction = (proposal: OrganizationMemoryProposalRecord) => void

type ProposalActions = {
  onReview?: ProposalAction
  onDelete?: ProposalAction
  memberActions?: {
    onWithdraw: ProposalAction
    onReapply?: ProposalAction
    onDelete: ProposalAction
  }
}

export function MemoryProposals({
  proposals,
  currentEntries,
  showAll,
  ...actions
}: ProposalActions & {
  proposals: readonly OrganizationMemoryProposalRecord[]
  currentEntries?: readonly OrganizationMemoryEntry[]
  showAll?: boolean
}) {
  const { t } = useTranslation()

  if (!proposals.length) {
    return (
      <EmptyState
        title={t(
          actions.onReview
            ? showAll
              ? "organizationMemory.noUpdateRequests"
              : "organizationMemory.noPendingProposals"
            : "organizationMemory.noMyProposals"
        )}
      />
    )
  }

  const currentRevisions = new Map(
    currentEntries?.map(({ id, revision_id }) => [id, revision_id])
  )
  const groups = new Map<
    string,
    {
      latest: OrganizationMemoryProposalRecord
      earlier: OrganizationMemoryProposalRecord[]
    }
  >()
  for (const proposal of proposals) {
    const key =
      actions.memberActions && proposal.entry_id
        ? `entry:${proposal.entry_id}`
        : `proposal:${proposal.id}`
    const group = groups.get(key)
    if (group) group.earlier.push(proposal)
    else groups.set(key, { latest: proposal, earlier: [] })
  }

  return (
    <ul className="min-w-0 divide-y divide-border rounded-2xl border border-border bg-card text-card-foreground">
      {Array.from(groups, ([key, { latest, earlier }]) => {
        const currentRevisionId = latest.entry_id
          ? currentRevisions.get(latest.entry_id)
          : undefined
        return (
          <li key={key}>
            <MemoryProposalRow
              proposal={latest}
              currentRevisionId={currentRevisionId}
              {...actions}
            />
            {earlier.length > 0 && (
              <Collapsible className="min-w-0 px-4 pb-3 sm:px-5">
                <CollapsibleTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="sm"
                      className="group text-muted-foreground"
                    />
                  }
                >
                  {t("organizationMemory.relatedRequests")}
                  <ChevronDownIcon
                    data-icon="inline-end"
                    aria-hidden="true"
                    className="group-aria-expanded:rotate-180"
                  />
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ul className="mt-2 min-w-0 divide-y divide-border rounded-xl border border-border bg-muted/35">
                    {earlier.map((proposal) => (
                      <li key={proposal.id}>
                        <MemoryProposalRow
                          proposal={proposal}
                          currentRevisionId={currentRevisionId}
                          {...actions}
                        />
                      </li>
                    ))}
                  </ul>
                </CollapsibleContent>
              </Collapsible>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function MemoryProposalRow({
  proposal,
  currentRevisionId,
  onReview,
  onDelete,
  memberActions,
}: ProposalActions & {
  proposal: OrganizationMemoryProposalRecord
  currentRevisionId?: string
}) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
  const deleteLabel = t("organizationMemory.deleteRequest")
  const withdrawal = proposal.withdrawal
  const withdrawn = withdrawal?.status === "approved"
  const withdrawalUnderReview =
    proposal.status === "approved" && withdrawal?.status === "pending"
  const withdrawalRejected =
    proposal.status === "approved" && withdrawal?.status === "rejected"
  const isCurrent = proposal.id === currentRevisionId
  const deleteRequest =
    onDelete ?? (withdrawn ? memberActions?.onDelete : undefined)
  const reapply = withdrawn ? memberActions?.onReapply : undefined
  const needsReview =
    proposal.status === "pending" &&
    !withdrawn &&
    withdrawal?.status !== "pending"
  const review = needsReview || withdrawalUnderReview ? onReview : undefined
  const withdraw =
    withdrawn || withdrawalUnderReview ? undefined : memberActions?.onWithdraw
  const replacesCurrent =
    needsReview && proposal.base_revision_id === currentRevisionId
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-3 px-4 py-3.5 sm:px-5 sm:py-4">
      <div className="flex min-w-0 flex-1 basis-56 flex-col gap-3">
        <header className="flex min-w-0 flex-col gap-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="min-w-0 text-base leading-snug font-semibold wrap-anywhere">
              {proposal.title}
            </h2>
            <Badge variant="secondary" weight="normal">
              {t(
                withdrawn
                  ? "organizationMemory.withdrawn"
                  : isCurrent
                    ? "organizationMemory.entries"
                    : `organizationMemory.${proposal.status}`
              )}
            </Badge>
            {(withdrawalUnderReview || withdrawalRejected) && (
              <Badge variant="secondary" weight="normal">
                {t(
                  withdrawalUnderReview
                    ? "organizationMemory.withdrawalPending"
                    : "organizationMemory.withdrawalRejected"
                )}
              </Badge>
            )}
          </div>
          <dl className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs leading-relaxed text-muted-foreground">
            {onReview && proposal.submitted_by_name && (
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                <dt className="shrink-0">
                  {t("organizationMemory.submittedBy")}
                </dt>
                <dd className="min-w-0 wrap-anywhere">
                  {proposal.submitted_by_name}
                </dd>
              </div>
            )}
            <div className="flex flex-wrap items-baseline gap-x-1.5">
              <dt>{t("organizationMemory.submittedAt")}</dt>
              <dd className="tabular-nums">
                <time dateTime={proposal.submitted_at}>
                  {formatDateTime(proposal.submitted_at, language)}
                </time>
              </dd>
            </div>
            {proposal.reviewed_at && (
              <div className="flex flex-wrap items-baseline gap-x-1.5">
                <dt>{t("organizationMemory.reviewedAt")}</dt>
                <dd className="tabular-nums">
                  <time dateTime={proposal.reviewed_at}>
                    {formatDateTime(proposal.reviewed_at, language)}
                  </time>
                </dd>
              </div>
            )}
          </dl>
        </header>
        {replacesCurrent && (
          <p className="text-xs text-muted-foreground">
            {t("organizationMemory.replacesCurrentOnApproval")}
          </p>
        )}
        <MemoryEntryContent content={proposal} />
        {proposal.review_comment && (
          <dl className="flex min-w-0 flex-col gap-1 border-s-2 border-border ps-3 text-sm">
            <dt className="text-xs font-medium text-muted-foreground">
              {t("organizationMemory.reviewComment")}
            </dt>
            <dd className="wrap-anywhere whitespace-pre-wrap">
              {proposal.review_comment}
            </dd>
          </dl>
        )}
        {withdrawal?.review_comment && proposal.status === "approved" && (
          <dl className="flex min-w-0 flex-col gap-1 border-s-2 border-border ps-3 text-sm">
            <dt className="text-xs font-medium text-muted-foreground">
              {t("organizationMemory.withdrawalComment")}
            </dt>
            <dd className="wrap-anywhere whitespace-pre-wrap">
              {withdrawal.review_comment}
            </dd>
          </dl>
        )}
      </div>
      {(review || reapply || withdraw || deleteRequest) && (
        <div
          role="group"
          aria-label={t("common.actions")}
          className="ms-auto flex max-w-full min-w-0 items-center gap-2"
        >
          {review && (
            <Button
              variant="outline"
              size="sm"
              className="h-auto min-h-7 min-w-0 shrink whitespace-normal"
              onClick={() => review(proposal)}
            >
              {t(
                withdrawalUnderReview
                  ? "organizationMemory.reviewWithdrawal"
                  : "organizationMemory.review"
              )}
            </Button>
          )}
          {reapply && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => reapply(proposal)}
            >
              {t("organizationMemory.reapply")}
            </Button>
          )}
          {withdraw && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => withdraw(proposal)}
            >
              {t(
                proposal.status === "approved"
                  ? "organizationMemory.requestWithdrawal"
                  : "organizationMemory.withdrawUpdate"
              )}
            </Button>
          )}
          {deleteRequest && (
            <MemoryDeleteButton
              label={deleteLabel}
              onClick={() => deleteRequest(proposal)}
            />
          )}
        </div>
      )}
    </div>
  )
}
