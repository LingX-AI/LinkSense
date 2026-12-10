import { useState } from "react"
import type {
  OrganizationMemoryEntry,
  OrganizationMemoryProposalRecord,
} from "@linksense/shared"
import { PlusIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { getErrorMessage } from "@/api/error-message"
import { ErrorState, LoadingState } from "@/components/feedback/page-state"
import { SettingsCard } from "@/components/settings/settings-card"
import { SettingsSectionHeader } from "@/components/settings/settings-section-header"
import { PageLayout } from "@/components/shell/page-layout"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { MemoryEditorDialog } from "@/features/organization-memory/memory-editor-dialog"
import { MemoryDeleteDialog } from "@/features/organization-memory/memory-delete-dialog"
import { MemoryEntries } from "@/features/organization-memory/memory-entries"
import { MemoryProposals } from "@/features/organization-memory/memory-proposals"
import { MemoryReviewDialog } from "@/features/organization-memory/memory-review-dialog"
import {
  useAdminOrganizationMemory,
  useOrganizationMemoryProposals,
  useOrganizationMemorySettings,
} from "@/features/organization-memory/queries"

export function AdminOrganizationMemoryPage() {
  const { t } = useTranslation()
  const [tab, setTab] = useState("entries")
  const [editing, setEditing] = useState<OrganizationMemoryEntry | null>()
  const [reviewing, setReviewing] = useState<OrganizationMemoryProposalRecord>()
  const [deleting, setDeleting] = useState<{
    id: string
    title: string
    target: "entry" | "adminProposal"
  }>()
  const snapshot = useAdminOrganizationMemory()
  const proposals = useOrganizationMemoryProposals(
    "admin",
    tab !== "entries",
    tab === "all"
  )
  const settings = useOrganizationMemorySettings()
  const entries = snapshot.data?.entries ?? []

  return (
    <PageLayout
      variant="workspace"
      title={t("organizationMemory.title")}
      description={t("organizationMemory.adminDescription")}
      actions={
        <Button onClick={() => setEditing(null)}>
          <PlusIcon data-icon="inline-start" aria-hidden="true" />
          {t("organizationMemory.createEntry")}
        </Button>
      }
    >
      <div className="flex min-w-0 flex-col gap-5">
        <SettingsCard aria-labelledby="organization-memory-setting-heading">
          <SettingsSectionHeader
            id="organization-memory-setting-heading"
            title={t("organizationMemory.settingTitle")}
            description={t("organizationMemory.settingDescription")}
            descriptionId="organization-memory-setting-description"
            actionAlignment="center"
            action={
              <Switch
                checked={snapshot.data?.enabled ?? false}
                disabled={
                  !snapshot.data || snapshot.isError || settings.isPending
                }
                onCheckedChange={(checked) => settings.mutate(checked)}
                aria-labelledby="organization-memory-setting-heading"
                aria-describedby="organization-memory-setting-description"
              />
            }
          />
          {settings.isError && (
            <Alert variant="destructive">
              <AlertDescription>
                {getErrorMessage(settings.error, t)}
              </AlertDescription>
            </Alert>
          )}
        </SettingsCard>
        <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-4">
          <TabsList className="max-w-full">
            <TabsTrigger value="entries">
              {t("organizationMemory.entries")}
            </TabsTrigger>
            <TabsTrigger value="proposals">
              {t("organizationMemory.pendingProposals")}
            </TabsTrigger>
            <TabsTrigger value="all">
              {t("organizationMemory.allUpdateRequests")}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="entries" className="min-w-0">
            {snapshot.isPending ? (
              <LoadingState variant="workspace" />
            ) : snapshot.isError ? (
              <ErrorState
                variant="workspace"
                message={getErrorMessage(snapshot.error, t)}
                onRetry={() => void snapshot.refetch()}
              />
            ) : (
              <MemoryEntries
                entries={entries}
                onEdit={setEditing}
                onDelete={({ id, title }) =>
                  setDeleting({ id, title, target: "entry" })
                }
                deletableEntryIds={snapshot.data?.deletable_entry_ids}
                admin
              />
            )}
          </TabsContent>
          <TabsContent
            value={tab === "all" ? "all" : "proposals"}
            className="min-w-0"
          >
            {proposals.isPending || snapshot.isPending ? (
              <LoadingState variant="workspace" />
            ) : proposals.isError || snapshot.isError ? (
              <ErrorState
                variant="workspace"
                message={getErrorMessage(proposals.error ?? snapshot.error, t)}
                onRetry={() => {
                  if (snapshot.isError) void snapshot.refetch()
                  if (proposals.isError) void proposals.refetch()
                }}
              />
            ) : (
              <MemoryProposals
                proposals={proposals.data.proposals}
                onReview={setReviewing}
                onDelete={({ id, title }) =>
                  setDeleting({ id, title, target: "adminProposal" })
                }
                showAll={tab === "all"}
              />
            )}
          </TabsContent>
        </Tabs>
      </div>
      {editing !== undefined && (
        <MemoryEditorDialog
          entry={editing}
          onClose={() => setEditing(undefined)}
          admin
        />
      )}
      {reviewing && (
        <MemoryReviewDialog
          proposal={reviewing}
          current={entries.find((entry) => entry.id === reviewing.entry_id)}
          onClose={() => setReviewing(undefined)}
        />
      )}
      {deleting && (
        <MemoryDeleteDialog
          {...deleting}
          onClose={() => setDeleting(undefined)}
        />
      )}
    </PageLayout>
  )
}
