import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowUpRightIcon, PuzzleIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Link, useLocation } from "react-router-dom"
import { builtInCapabilityId } from "@linksense/shared"

import type { ConversationMessage } from "@/api/contracts"
import { conversationSettingsReturnState } from "@/components/shell/settings-return-navigation"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  browserExtensionConnectionKey,
  useBrowserExtensionState,
} from "./extension-state"
import { browserExtensionRequest } from "./bridge"
import { browserUseBrowser } from "./browser-support"
import { browserExtensionSettingsPath } from "./settings-path"

export function BrowserUsePrompt({
  userId,
  messages,
  runtimeSetupRequired = false,
}: {
  userId: string
  messages: readonly Pick<
    ConversationMessage,
    | "id"
    | "role"
    | "content"
    | "delivery_status"
    | "selected_capabilities"
    | "turn_id"
  >[]
  runtimeSetupRequired?: boolean
}) {
  const { t } = useTranslation()
  const location = useLocation()
  const queryClient = useQueryClient()
  const [supportedBrowser] = useState(() => browserUseBrowser() !== null)
  const storageKey = `linksense.browser-use.prompt-dismissed:${userId}`
  const [dismissed, setDismissed] = useState(() => {
    try {
      // Legacy flags also included accidental outside clicks.
      return sessionStorage.getItem(storageKey) === "explicit"
    } catch {
      return false
    }
  })
  const latestRequest = messages.findLast((message) => message.role === "user")
  const latestRequestSelectedBrowserUse =
    latestRequest?.selected_capabilities?.some(
      (capability) =>
        capability.id === builtInCapabilityId("linksense-local-browser")
    ) ?? false
  const extension = useBrowserExtensionState(userId)
  const needsSetup =
    supportedBrowser &&
    Boolean(extension.data) &&
    !extension.isError &&
    extension.data?.pairing_mode !== "connected"
  const triggerKey =
    !latestRequest ||
    latestRequest?.delivery_status === "sending" ||
    latestRequest?.id.startsWith("optimistic-")
      ? null
      : runtimeSetupRequired
        ? `runtime:${latestRequest.turn_id ?? latestRequest.id}`
        : latestRequestSelectedBrowserUse
          ? `manual:${latestRequest.id}`
          : null
  // Deterministic triggers only: check the live extension state once per
  // trigger. No model inference and no per-message API request.
  const connectionCheck = useQuery({
    queryKey: ["browser-use-connection-check", userId, triggerKey],
    queryFn: async ({ signal }) => {
      const current = await browserExtensionRequest("detect", undefined, {
        owner_id: userId,
        signal,
      })
      queryClient.setQueryData(browserExtensionConnectionKey(userId), current)
      return current
    },
    enabled: needsSetup && !dismissed && triggerKey !== null,
    retry: false,
    retryOnMount: false,
    staleTime: Infinity,
    gcTime: 30 * 60 * 1000,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

  if (
    dismissed ||
    !needsSetup ||
    triggerKey === null ||
    !connectionCheck.data ||
    connectionCheck.data.pairing_mode === "connected"
  )
    return null

  const detected = connectionCheck.data.detected === true
  function dismiss(): void {
    setDismissed(true)
    try {
      sessionStorage.setItem(storageKey, "explicit")
    } catch {
      // Keep dismissal effective for this chat when session storage is unavailable.
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-(--app-composer-width) justify-start">
      <Popover key={latestRequest?.id} defaultOpen modal={false}>
        <PopoverTrigger
          render={
            <Button variant="outline" size="sm" className="rounded-full" />
          }
        >
          <PuzzleIcon aria-hidden="true" />
          {t("browserUse.previewTitle")}
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          sideOffset={8}
          initialFocus={false}
          finalFocus={false}
          className="w-80 max-w-[calc(100vw-2rem)] gap-3 motion-reduce:animate-none"
        >
          <span
            aria-hidden="true"
            className="grid size-10 place-items-center rounded-xl bg-accent text-primary"
          >
            <PuzzleIcon className="size-5" />
          </span>
          <PopoverTitle>{t("browserUse.setupTitle")}</PopoverTitle>
          <PopoverDescription className="text-sm leading-relaxed">
            {t(
              detected
                ? "browserUse.setupDisconnected"
                : "browserUse.setupMissing"
            )}
          </PopoverDescription>
          <p className="text-xs text-muted-foreground">
            {t("browserUse.supportedBrowsers")}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("browserUse.setupOptional")}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={dismiss}>
              {t("browserUse.setupDismiss")}
            </Button>
            <Button
              nativeButton={false}
              role="link"
              size="sm"
              render={
                <Link
                  to={browserExtensionSettingsPath}
                  state={conversationSettingsReturnState(location)}
                />
              }
              onClick={dismiss}
            >
              {t(
                detected ? "browserUse.setupConnect" : "browserUse.setupInstall"
              )}
              <ArrowUpRightIcon aria-hidden="true" />
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}
