import { useState } from "react"
import type { OrganizationMemoryEntry } from "@linksense/shared"
import { SearchIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { EmptyState } from "@/components/feedback/page-state"
import { Button } from "@/components/ui/button"
import { InputGroup, InputGroupAddon } from "@/components/ui/input-group"
import { SearchInput } from "@/components/ui/search-input"
import { MemoryDeleteButton } from "@/features/organization-memory/memory-delete-button"
import { KnowledgeCitationExcerpt } from "@/features/knowledge-bases/knowledge-markdown"

type MemoryContent = Pick<OrganizationMemoryEntry, "body" | "applies_to">

export function MemoryEntryContent({ content }: { content: MemoryContent }) {
  const { t } = useTranslation()

  return (
    <div className="flex min-w-0 flex-col gap-2.5 wrap-anywhere">
      <KnowledgeCitationExcerpt
        className="min-w-0 overflow-x-auto leading-relaxed"
        excerpt={content.body}
        framed={false}
      />
      {content.applies_to && (
        <dl className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs leading-relaxed text-muted-foreground">
          <dt className="shrink-0 font-medium">
            {t("organizationMemory.appliesTo")}
          </dt>
          <dd className="min-w-0 whitespace-pre-wrap">{content.applies_to}</dd>
        </dl>
      )}
    </div>
  )
}

export function MemoryEntries({
  entries,
  admin = false,
  onEdit,
  deletableEntryIds,
  onDelete,
}: {
  entries: readonly OrganizationMemoryEntry[]
  admin?: boolean
  onEdit: (entry: OrganizationMemoryEntry) => void
  deletableEntryIds?: readonly string[]
  onDelete?: (entry: OrganizationMemoryEntry) => void
}) {
  const { t, i18n } = useTranslation()
  const [search, setSearch] = useState("")
  const query = search.trim().toLocaleLowerCase(i18n.resolvedLanguage)
  const matches = entries.filter(({ title, body, applies_to }) =>
    [title, body, applies_to].some((text) =>
      text?.toLocaleLowerCase(i18n.resolvedLanguage).includes(query)
    )
  )
  const deletableEntries = new Set(deletableEntryIds)

  if (!entries.length) {
    return <EmptyState title={t("organizationMemory.noEntries")} />
  }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <InputGroup className="w-full sm:max-w-sm">
        <InputGroupAddon>
          <SearchIcon aria-hidden="true" />
        </InputGroupAddon>
        <SearchInput
          aria-label={t("organizationMemory.search")}
          placeholder={t("organizationMemory.search")}
          value={search}
          onValueChange={setSearch}
        />
      </InputGroup>
      {matches.length === 0 ? (
        <EmptyState title={t("organizationMemory.noMatches")} />
      ) : (
        <div className="min-w-0 divide-y divide-border rounded-2xl border border-border bg-card text-card-foreground">
          {matches.map((entry) => (
            <section
              key={entry.id}
              className="flex min-w-0 flex-wrap items-center gap-3 px-4 py-4 sm:px-6 sm:py-5"
              aria-labelledby={`memory-entry-${entry.id}`}
            >
              <div className="flex min-w-0 flex-1 basis-56 flex-col gap-3">
                <h2
                  id={`memory-entry-${entry.id}`}
                  className="min-w-0 text-base font-semibold wrap-anywhere"
                >
                  {entry.title}
                </h2>
                <MemoryEntryContent content={entry} />
              </div>
              <div
                role="group"
                aria-label={t("common.actions")}
                className="ms-auto flex items-center gap-2"
              >
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onEdit(entry)}
                >
                  {t(admin ? "common.edit" : "organizationMemory.modifyEntry")}
                </Button>
                {onDelete && deletableEntries.has(entry.id) && (
                  <MemoryDeleteButton
                    label={t("organizationMemory.deleteEntry")}
                    onClick={() => onDelete(entry)}
                  />
                )}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
