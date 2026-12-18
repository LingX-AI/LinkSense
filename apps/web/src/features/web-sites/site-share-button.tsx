import { useState } from "react"
import { GlobeIcon } from "lucide-react"
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import type { ConversationFile } from "@/api/contracts"
import { useOfficePreviewPortalContainer } from "@/components/media/office-preview/office-preview-fullscreen-context"
import { Button } from "@/components/ui/button"
import { listWebSites, webSiteKeys } from "./api"
import {
  SiteDialog,
  type SiteLookup,
  type WebSiteSourceFile,
} from "./site-dialog"

export function SiteShareButton({
  file,
  conversationId,
}: {
  file: ConversationFile
  conversationId: string
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const publishable = file.kind === "artifact" && /\.html?$/iu.test(file.name)
  if (!publishable) return null
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="text-muted-foreground hover:text-foreground"
        onClick={() => setOpen(true)}
      >
        <GlobeIcon data-icon="inline-start" aria-hidden="true" />
        {t("webSites.share")}
      </Button>
      {open && (
        <SiteShareDialog
          source={{ conversationId, fileId: file.id, name: file.name }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

function SiteShareDialog({
  source,
  onClose,
}: {
  source: WebSiteSourceFile
  onClose: () => void
}) {
  const portalContainer = useOfficePreviewPortalContainer()
  const query = useQuery({
    queryKey: webSiteKeys.list({ originFileId: source.fileId }),
    refetchOnMount: "always",
    retry: false,
    queryFn: ({ signal }) =>
      listWebSites({ originFileId: source.fileId, signal }),
  })
  const lookup: SiteLookup =
    query.isPending || !query.isFetchedAfterMount
      ? { kind: "loading" }
      : query.error
        ? {
            kind: "error",
            error: query.error,
            retry: () => {
              void query.refetch()
            },
          }
        : {
            kind: "ready",
            site: query.data.items[0] ?? null,
            refreshing: query.isRefetching,
          }
  return (
    <SiteDialog
      action={{ kind: "share", source }}
      portalContainer={portalContainer}
      onClose={onClose}
      lookup={lookup}
    />
  )
}
