import { useState } from "react"
import type {
  OrganizationMemoryEntry,
  OrganizationMemoryProposalRecord,
} from "@linksense/shared"
import { BookOpenIcon, PlusIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { getErrorMessage } from "@/api/error-message"
import { ConfirmDialog } from "@/components/feedback/confirm-dialog"
import { ErrorState, LoadingState } from "@/components/feedback/page-state"
import { notify } from "@/components/feedback/notification"
import { SettingsCard } from "@/components/settings/settings-card"
import { SettingsSectionHeader } from "@/components/settings/settings-section-header"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { MemoryDeleteDialog } from "@/features/organization-memory/memory-delete-dialog"
import { MemoryEditorDialog } from "@/features/organization-memory/memory-editor-dialog"
import { MemoryEntries } from "@/features/organization-memory/memory-entries"
import { MemoryProposals } from "@/features/organization-memory/memory-proposals"
import {
  useOrganizationMemory,
  useOrganizationMemoryProposals,
  useWithdrawOrganizationMemory,
} from "@/features/organization-memory/queries"

export function OrganizationMemorySettingsSection() {
  const { t } = useTranslation()
  const [tab, setTab] = useState("entries")
  const [editing, setEditing] = useState<{
    entry: OrganizationMemoryEntry | null
    previousRequest?: OrganizationMemoryProposalRecord
  }>()
  const [withdrawing, setWithdrawing] =
    useState<OrganizationMemoryProposalRecord>()
  const [deleting, setDeleting] = useState<OrganizationMemoryProposalRecord>()
  const snapshot = useOrganizationMemory()
  const proposals = useOrganizationMemoryProposals(
    "member",
    tab === "proposals"
  )
  const memory = snapshot.data
  const enabled = memory?.enabled === true && !snapshot.isError
  const withdrawal = useWithdrawOrganizationMemory()

  return (
    <SettingsCard
      aria-labelledby="organization-memory-heading"
      layout="split"
      icon={<BookOpenIcon />}
      header={
        <SettingsSectionHeader
          id="organization-memory-heading"
          title={t("organizationMemory.title")}
          description={t("organizationMemory.memberDescription")}
        />
      }
    >
      <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <TabsList className="max-w-full">
            <TabsTrigger value="entries">
              {t("organizationMemory.entries")}
            </TabsTrigger>
            <TabsTrigger value="proposals">
              {t("organizationMemory.myProposals")}
            </TabsTrigger>
          </TabsList>
          {enabled && (
            <Button size="sm" onClick={() => setEditing({ entry: null })}>
              <PlusIcon data-icon="inline-start" aria-hidden="true" />
              {t("organizationMemory.proposeNew")}
            </Button>
          )}
        </div>
        <TabsContent value="entries" className="min-w-0">
          {snapshot.isPending ? (
            <LoadingState />
          ) : snapshot.isError ? (
            <ErrorState
              message={getErrorMessage(snapshot.error, t)}
              onRetry={() => void snapshot.refetch()}
            />
          ) : enabled ? (
            <MemoryEntries
              entries={memory.entries}
              onEdit={(entry) => setEditing({ entry })}
            />
          ) : (
            <Alert appearance="soft" role="note">
              <AlertTitle>{t("organizationMemory.disabledTitle")}</AlertTitle>
              <AlertDescription>
                {t("organizationMemory.disabledDescription")}
              </AlertDescription>
            </Alert>
          )}
        </TabsContent>
        <TabsContent value="proposals" className="min-w-0">
          {proposals.isPending ? (
            <LoadingState />
          ) : proposals.isError ? (
            <ErrorState
              message={getErrorMessage(proposals.error, t)}
              onRetry={() => void proposals.refetch()}
            />
          ) : (
            <MemoryProposals
              proposals={proposals.data.proposals}
              currentEntries={memory?.entries}
              memberActions={{
                onWithdraw: setWithdrawing,
                onDelete: setDeleting,
                onReapply: enabled
                  ? (previousRequest) =>
                      setEditing({
                        entry:
                          memory.entries.find(
                            ({ id }) => id === previousRequest.entry_id
                          ) ?? null,
                        previousRequest,
                      })
                  : undefined,
              }}
            />
          )}
        </TabsContent>
      </Tabs>
      {enabled && editing && (
        <MemoryEditorDialog
          entry={editing.entry}
          previousRequest={editing.previousRequest}
          onClose={() => setEditing(undefined)}
        />
      )}
      {withdrawing && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setWithdrawing(undefined)
          }}
          title={t(
            withdrawing.status === "approved"
              ? "organizationMemory.requestWithdrawal"
              : "organizationMemory.withdrawUpdate"
          )}
          description={t(
            withdrawing.status === "approved"
              ? "organizationMemory.withdrawApprovedConfirmation"
              : "organizationMemory.withdrawUpdateConfirmation",
            { title: withdrawing.title }
          )}
          confirmLabel={t(
            withdrawing.status === "approved"
              ? "organizationMemory.submitWithdrawal"
              : "organizationMemory.confirmWithdrawal"
          )}
          pending={withdrawal.isPending}
          onConfirm={() =>
            withdrawal.mutate(withdrawing.id, {
              onSuccess: ({ status }) => {
                notify.success(
                  t(
                    status === "pending"
                      ? "organizationMemory.withdrawalPending"
                      : "organizationMemory.withdrawn"
                  )
                )
                setWithdrawing(undefined)
              },
              onError: (error) => notify.error(getErrorMessage(error, t)),
            })
          }
        />
      )}
      {deleting && (
        <MemoryDeleteDialog
          id={deleting.id}
          title={deleting.title}
          target="memberProposal"
          onClose={() => setDeleting(undefined)}
        />
      )}
    </SettingsCard>
  )
}
