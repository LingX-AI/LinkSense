import { useEffect, useRef, useState } from "react"
import { useMutation } from "@tanstack/react-query"
import { CheckIcon, LinkIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { apiRequest } from "@/api/client"
import type { Conversation } from "@/api/contracts"
import { getErrorMessage } from "@/api/error-message"
import { ErrorState } from "@/components/feedback/page-state"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  buildConversationShareUrl,
  conversationShareReceiptSchema,
  copyConversationShareUrl,
} from "@/features/conversations/conversation-share-contracts"
import {
  captureConversationShareSnapshot,
  projectConversationShareSnapshot,
} from "@/features/conversations/conversation-share-content"
import { ConversationShareLinks } from "./conversation-share-links"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ConversationThread } from "@/features/conversations/conversation-thread"

export function ConversationShareDialog({
  conversation,
  open,
  onOpenChange,
}: Readonly<{
  conversation: Conversation
  open: boolean
  onOpenChange: (open: boolean) => void
}>) {
  // Mount a fresh session on every opening, including externally controlled
  // closes. Late requests from an old session cannot replace its successor.
  if (!open) return null
  return (
    <ConversationShareSession
      key={conversation.id}
      conversation={conversation}
      onOpenChange={onOpenChange}
    />
  )
}

function ConversationShareSession({
  conversation,
  onOpenChange,
}: Readonly<{
  conversation: Conversation
  onOpenChange: (open: boolean) => void
}>) {
  const { t } = useTranslation()
  const [snapshot] = useState(() =>
    captureConversationShareSnapshot(conversation)
  )
  const [preview] = useState(() => projectConversationShareSnapshot(snapshot))
  const [manage, setManage] = useState(false)
  const [days, setDays] = useState<0 | 1 | 7 | 30>(0)
  const lifetimes = [
    [0, t("sensitiveData.noExpiry")],
    [1, t("sensitiveData.oneDay")],
    [7, t("sensitiveData.sevenDays")],
    [30, t("sensitiveData.thirtyDays")],
  ] as const
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState<string | null>(null)
  const [shareUrlPath, setShareUrlPath] = useState<string | null>(null)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const createShareMutation = useMutation({
    mutationFn: () =>
      apiRequest(`/conversations/${snapshot.conversation.id}/share`, {
        method: "POST",
        body: { snapshot, ...(days && { expires_in_days: days }) },
        schema: conversationShareReceiptSchema,
      }),
  })

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      onOpenChange(true)
      return
    }
    active.current = false
    onOpenChange(false)
  }

  const copyLink = async () => {
    setCopied(false)
    setCopyError(null)
    let urlPath = shareUrlPath
    if (!urlPath) {
      try {
        urlPath = (await createShareMutation.mutateAsync()).url_path
        if (!active.current) return
        setShareUrlPath(urlPath)
      } catch (error) {
        if (!active.current) return
        setCopyError(getErrorMessage(error, t))
        return
      }
    }
    try {
      await copyConversationShareUrl(buildConversationShareUrl(urlPath))
      if (!active.current) return
      setCopied(true)
    } catch {
      if (!active.current) return
      setCopied(false)
      setCopyError(t("conversation.share.copyFailed"))
    }
  }

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent
        className="conversation-share-dialog"
        closeLabel={t("common.close")}
        overlayClassName="conversation-share-dialog-overlay"
      >
        <DialogHeader className="conversation-share-dialog-header">
          <DialogTitle className="conversation-share-dialog-title">
            {t("conversation.share.title", { title: preview.title })}
          </DialogTitle>
          <DialogDescription className="conversation-share-dialog-description">
            {t(
              manage
                ? "sensitiveData.manageLinks"
                : "conversation.share.description"
            )}
          </DialogDescription>
        </DialogHeader>

        {manage ? (
          <ConversationShareLinks
            conversationId={conversation.id}
            onRevoke={(id) => {
              if (shareUrlPath === `/share/${id}`) {
                setShareUrlPath(null)
                setCopied(false)
                setCopyError(null)
              }
            }}
          />
        ) : (
          <div
            className="conversation-share-preview"
            aria-label={t("conversation.share.previewLabel")}
          >
            <ConversationThread
              conversation={preview}
              onDownload={() => undefined}
              editingDisabled
              embedded
              hideMessageActions
            />
          </div>
        )}

        <div className="grid gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {!manage && (
              <Select
                value={days}
                disabled={!!shareUrlPath || createShareMutation.isPending}
                onValueChange={(value) => {
                  if (value !== null) setDays(value)
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={t("sensitiveData.lifetime")}
                >
                  <SelectValue>
                    {lifetimes.find(([value]) => value === days)?.[1]}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {lifetimes.map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={createShareMutation.isPending}
              onClick={() => setManage(!manage)}
            >
              {t(manage ? "common.back" : "sensitiveData.manageLinks")}
            </Button>
          </div>
          {!manage && (
            <div className="conversation-share-dialog-footer">
              <p>{t("conversation.share.anyoneWithLink")}</p>
              <Button
                type="button"
                className="conversation-share-copy-button"
                disabled={
                  createShareMutation.isPending ||
                  snapshot.messages.length === 0
                }
                onClick={() => void copyLink()}
              >
                {copied ? (
                  <CheckIcon className="size-3" aria-hidden="true" />
                ) : (
                  <LinkIcon className="size-3" aria-hidden="true" />
                )}
                {t(
                  copied
                    ? "conversation.share.copied"
                    : "conversation.share.copyLink"
                )}
              </Button>
            </div>
          )}
        </div>
        {!manage && copyError && (
          <div className="conversation-share-error">
            <ErrorState message={copyError} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
