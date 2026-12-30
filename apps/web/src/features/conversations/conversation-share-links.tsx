import { useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { conversationShareListSchema } from "@linksense/shared"
import { z } from "zod"

import { apiRequest } from "@/api/client"
import { getErrorMessage } from "@/api/error-message"
import { ErrorState } from "@/components/feedback/page-state"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { normalizeLanguage } from "@/i18n"
import { formatDateTime } from "@/i18n/date"

export function ConversationShareLinks({
  conversationId,
  onRevoke,
}: {
  conversationId: string
  onRevoke: (id: string) => void
}) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
  const [offset, setOffset] = useState(0)
  const [confirming, setConfirming] = useState<string | null>(null)
  const path = `/conversations/${conversationId}/shares`
  const list = useQuery({
    queryKey: ["conversation-share-links", conversationId, offset],
    queryFn: ({ signal }) =>
      apiRequest(`${path}?offset=${offset}`, {
        schema: conversationShareListSchema,
        signal,
      }),
    gcTime: 0,
    retry: false,
  })
  const revoke = useMutation({
    mutationFn: (id: string) =>
      apiRequest(`${path}/revoke`, {
        method: "POST",
        body: { share_id: id },
        schema: z.strictObject({ revoked: z.literal(true) }),
      }),
    onSuccess: async (_, id) => {
      onRevoke(id)
      setConfirming(null)
      if (offset && list.data?.links.length === 1) setOffset(offset - 20)
      else await list.refetch()
    },
  })
  if (list.isPending) return <Spinner aria-label={t("common.loading")} />
  if (list.isError)
    return (
      <ErrorState
        message={getErrorMessage(list.error, t)}
        onRetry={() => void list.refetch()}
      />
    )
  return (
    <div className="grid content-start gap-3 overflow-y-auto p-3 text-sm">
      <p className="text-muted-foreground">{t("sensitiveData.revokeHelp")}</p>
      {list.data.links.length === 0 && <p>{t("sensitiveData.noLinks")}</p>}
      {list.data.links.map((link) => (
        <div
          key={link.id}
          className="flex flex-wrap items-center justify-between gap-2 border-t pt-3"
        >
          <div className="grid gap-1">
            <time dateTime={link.created_at}>
              {formatDateTime(link.created_at, language)}
            </time>
            <span className="text-xs text-muted-foreground">
              {link.expires_at
                ? t("sensitiveData.endsAt", {
                    time: formatDateTime(link.expires_at, language),
                  })
                : t("sensitiveData.noExpiry")}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {confirming === link.id && (
              <Button
                size="sm"
                variant="ghost"
                disabled={revoke.isPending}
                onClick={() => setConfirming(null)}
              >
                {t("common.cancel")}
              </Button>
            )}
            <Button
              size="sm"
              variant={confirming === link.id ? "destructive" : "outline"}
              disabled={revoke.isPending}
              onClick={() => {
                if (confirming === link.id) revoke.mutate(link.id)
                else setConfirming(link.id)
              }}
            >
              {t(
                confirming === link.id
                  ? "sensitiveData.revokeConfirm"
                  : "sensitiveData.revokeLink"
              )}
            </Button>
          </div>
        </div>
      ))}
      {revoke.isError && (
        <ErrorState message={getErrorMessage(revoke.error, t)} />
      )}
      {(offset > 0 || list.data.has_more) && (
        <div className="flex justify-between gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={revoke.isPending || !offset}
            onClick={() => setOffset(offset - 20)}
          >
            {t("common.previous")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={revoke.isPending || !list.data.has_more}
            onClick={() => setOffset(offset + 20)}
          >
            {t("common.next")}
          </Button>
        </div>
      )}
    </div>
  )
}
