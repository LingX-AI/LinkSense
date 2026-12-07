import {
  lazy,
  Suspense,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react"
import { useQuery } from "@tanstack/react-query"
import { XIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { ErrorState, LoadingState } from "@/components/feedback/page-state"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"

import { localCodex, type LocalCodexThread } from "./local-codex-bridge"
import { localFileLabel } from "./local-file-label"
import type { LocalCodexWorkbench } from "./use-local-codex"

const WorkbenchMarkdown = lazy(() => import("./workbench-markdown"))

// At this width the chat retains more than 500px alongside the file.
export const localArtifactDockWidth = 896

export type LocalArtifactTarget = {
  path: string
  trigger: HTMLButtonElement
  docked: boolean
}

export function LocalArtifactPreview({
  target,
  thread,
  threadKey,
  inRuntime,
  viewport,
  transcript,
  onReveal,
  onDismiss,
}: {
  target: LocalArtifactTarget
  thread: LocalCodexThread
  threadKey: readonly unknown[]
  inRuntime: LocalCodexWorkbench["inRuntime"]
  viewport: RefObject<HTMLDivElement | null>
  transcript: RefObject<HTMLDivElement | null>
  onReveal: () => void
  onDismiss: () => void
}) {
  const { t } = useTranslation()
  const headingId = useId()
  const closeButton = useRef<HTMLButtonElement>(null)
  const [docked, setDocked] = useState(target.docked)
  const [open, setOpen] = useState(true)
  const preview = useQuery({
    queryKey: [...threadKey, "artifact", target.path],
    queryFn: ({ signal }) =>
      inRuntime(() => localCodex.readArtifact(thread.id, target.path, signal)),
    enabled: open,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    networkMode: "always",
  })

  useLayoutEffect(() => {
    const element = viewport.current
    if (!open || !element || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setDocked(entry.contentRect.width >= localArtifactDockWidth)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [open, viewport])

  useLayoutEffect(() => {
    if (docked) closeButton.current?.focus({ preventScroll: true })
  }, [docked])

  const returnFocus = () =>
    target.trigger.isConnected ? target.trigger : (transcript.current ?? false)
  const closeDock = () => {
    onDismiss()
    const destination = returnFocus()
    if (destination) destination.focus({ preventScroll: true })
  }
  const name = preview.data?.name ?? localFileLabel(target.path, thread.cwd)
  const label = t("common.close")
  const isMarkdown = /\.(md|markdown)$/iu.test(name)
  const headerClass =
    "flex min-w-0 shrink-0 flex-wrap items-center gap-2 border-b border-divider px-4 py-2"
  const titleClass =
    "line-clamp-2 min-w-0 flex-1 basis-24 text-sm leading-snug font-semibold wrap-anywhere"
  const closeControl = (
    <Button
      ref={closeButton}
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      aria-keyshortcuts="Escape"
      className="motion-reduce:transition-none"
      onClick={docked ? closeDock : undefined}
    >
      <XIcon aria-hidden="true" />
    </Button>
  )
  const headerActions = (
    <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="motion-reduce:transition-none"
        onClick={onReveal}
      >
        {t("desktopWorkbench.showInFolder")}
      </Button>
      {docked ? closeControl : <DialogClose render={closeControl} />}
    </div>
  )
  const body = (
    <div
      data-slot="desktop-local-artifact-body"
      role="region"
      aria-labelledby={headingId}
      tabIndex={0}
      className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain p-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      {preview.isPending ? (
        <LoadingState />
      ) : preview.isError ? (
        <ErrorState
          message={t("desktopWorkbench.localPreviewFailed")}
          onRetry={() => void preview.refetch()}
        />
      ) : preview.data.state === "unsupported" ? (
        <div className="grid min-h-full place-content-center justify-items-center gap-3 text-center">
          <p className="max-w-80 text-sm leading-relaxed text-muted-foreground">
            {t("desktopWorkbench.localPreviewUnsupported")}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={onReveal}>
            {t("desktopWorkbench.showInFolder")}
          </Button>
        </div>
      ) : isMarkdown ? (
        <Suspense fallback={<LoadingState />}>
          <WorkbenchMarkdown text={preview.data.text} />
        </Suspense>
      ) : (
        <pre className="rounded-lg bg-muted p-4 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
          {preview.data.text}
        </pre>
      )}
    </div>
  )

  return docked ? (
    <aside
      data-slot="desktop-local-artifact-preview"
      data-layout="docked"
      aria-labelledby={headingId}
      className="flex min-h-0 w-[min(42%,32rem)] min-w-0 shrink-0 flex-col border-s border-divider bg-card"
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault()
          closeDock()
        }
      }}
    >
      <header className={headerClass}>
        <h2 id={headingId} className={titleClass}>
          {name}
        </h2>
        {headerActions}
      </header>
      {body}
    </aside>
  ) : (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) onDismiss()
      }}
    >
      <DialogContent
        data-slot="desktop-local-artifact-preview"
        data-layout="focused"
        portalContainer={viewport}
        initialFocus={closeButton}
        finalFocus={() => (open ? false : returnFocus())}
        showCloseButton={false}
        overlayClassName="absolute"
        className={cn(
          "absolute inset-0 flex h-full w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-0 bg-card p-0 shadow-none sm:max-w-none",
          "data-open:animate-none data-closed:animate-none"
        )}
      >
        <header className={headerClass}>
          <DialogTitle id={headingId} className={titleClass}>
            {name}
          </DialogTitle>
          {headerActions}
        </header>
        {body}
      </DialogContent>
    </Dialog>
  )
}
