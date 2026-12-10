import { useLayoutEffect, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  ArrowUpIcon,
  ChevronRightIcon,
  FileIcon,
  FilesIcon,
  FolderIcon,
  RotateCwIcon,
  XIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

import { localCodex } from "./local-codex-bridge"
import { localFileLabel } from "./local-file-label"
import type { LocalCodexWorkbench } from "./use-local-codex"

export function LocalTaskFolder({
  threadId,
  runtimeKey,
  folderName,
  directory,
  activePath,
  inRuntime,
  onMount,
  onDirectoryChange,
  onOpenFile,
  onClose,
}: {
  threadId: string
  runtimeKey: readonly unknown[]
  folderName: string
  directory: string
  activePath?: string
  inRuntime: LocalCodexWorkbench["inRuntime"]
  onMount: (heading: HTMLHeadingElement) => void
  onDirectoryChange: (directory: string) => void
  onOpenFile: (path: string, trigger: HTMLButtonElement) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const heading = useRef<HTMLHeadingElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const returningTo = useRef("")
  const [focusedPath, setFocusedPath] = useState("")
  const listing = useQuery({
    // Thread/turn invalidations do not rescan folders. Refresh is explicit.
    queryKey: [...runtimeKey, "task-folder", threadId, directory],
    queryFn: ({ signal }) =>
      inRuntime(() => localCodex.browseFiles(threadId, directory, "", signal)),
    staleTime: Infinity,
    // The browser moves into and out of the preview on the same commit.
    gcTime: 1000,
    retry: false,
    networkMode: "always",
  })
  const entries = listing.data?.entries ?? []
  const tabStop = entries.find((entry) => entry.path === focusedPath)?.path ??
    entries.find((entry) => entry.path === activePath)?.path ??
    entries[0]?.path

  useLayoutEffect(() => {
    if (heading.current) onMount(heading.current)
  }, [onMount])
  useLayoutEffect(() => {
    if (!returningTo.current || listing.isPending) return
    const index = listing.data?.entries.findIndex(
      (entry) => entry.path === returningTo.current
    ) ?? -1
    returningTo.current = ""
    if (index >= 0 && document.activeElement === heading.current)
      list.current?.querySelectorAll("button")[index]?.focus()
  }, [listing.data, listing.isPending])

  const location = directory || folderName
  return (
    <section
      id="desktop-local-task-folder"
      data-slot="desktop-local-task-folder"
      aria-label={t("desktopWorkbench.files.explorer")}
      className="flex max-h-[min(36%,12rem)] min-h-0 min-w-0 shrink-0 flex-col border-b border-divider bg-(--app-workbench-context-surface)"
    >
      <header className="flex min-w-0 shrink-0 items-center gap-1.5 px-3 py-1">
        {directory && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("desktopWorkbench.files.up")}
            title={t("desktopWorkbench.files.up")}
            onClick={() => {
              returningTo.current = directory
              heading.current?.focus({ preventScroll: true })
              onDirectoryChange(directory.slice(0, Math.max(0, directory.lastIndexOf("/"))))
            }}
          >
            <ArrowUpIcon aria-hidden="true" />
          </Button>
        )}
        <h2
          ref={heading}
          tabIndex={-1}
          className="min-w-0 flex-1 truncate rounded-sm px-1 text-xs font-medium focus-visible:outline-2 focus-visible:outline-ring"
          title={location}
        >
          {location}
        </h2>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("common.refresh")}
          title={t("common.refresh")}
          aria-disabled={listing.isFetching || undefined}
          onClick={() => {
            if (!listing.isFetching) void listing.refetch()
          }}
        >
          {listing.isFetching ? (
            <Spinner className="motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <RotateCwIcon aria-hidden="true" />
          )}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("desktopWorkbench.files.closeBrowser")}
          title={t("desktopWorkbench.files.closeBrowser")}
          onClick={() => onClose()}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </header>
      <div
        className="min-h-0 overflow-auto overscroll-contain px-3 pb-1.5"
        aria-busy={listing.isFetching}
      >
        {listing.isError && (
          <p role="status" className="px-1 py-1 text-xs text-muted-foreground">
            {t("desktopWorkbench.files.failed")}
          </p>
        )}
        {listing.isSuccess && entries.length === 0 && (
          <p role="status" className="px-1 py-1 text-xs text-muted-foreground">
            {t("desktopWorkbench.files.empty")}
          </p>
        )}
        {entries.length > 0 && (
          <ul
            ref={list}
            role="list"
            onKeyDown={(event) => {
              if (event.defaultPrevented || event.nativeEvent.isComposing ||
                event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
                return
              const buttons = Array.from(event.currentTarget.querySelectorAll("button"))
              const index = buttons.findIndex((button) => button === event.target)
              if (index < 0) return
              const next = {
                ArrowDown: Math.min(index + 1, buttons.length - 1),
                ArrowUp: Math.max(index - 1, 0),
                Home: 0,
                End: buttons.length - 1,
              }[event.key]
              if (next === undefined) return
              event.preventDefault()
              buttons[next]?.focus()
            }}
          >
            {entries.map((entry) => {
              const folder = entry.kind === "directory"
              const current = !folder && entry.path === activePath
              const name = localFileLabel(entry.path)
              const Icon = folder ? FolderIcon : FileIcon
              return (
                <li key={entry.path}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tabIndex={entry.path === tabStop ? 0 : -1}
                    aria-current={current || undefined}
                    aria-label={folder ? t("desktopWorkbench.files.directory", { name }) : name}
                    title={entry.path}
                    className={cn(
                      "h-8 w-full min-w-0 justify-start gap-2 px-1.5 text-xs font-normal focus-visible:ring-inset motion-reduce:transition-none",
                      current && "border-(--app-workbench-selected-border) bg-(--app-workbench-selected) font-medium forced-colors:border-[Highlight]"
                    )}
                    onFocus={() => setFocusedPath(entry.path)}
                    onClick={(event) => {
                      if (folder) {
                        heading.current?.focus({ preventScroll: true })
                        onDirectoryChange(entry.path)
                      } else {
                        onOpenFile(entry.path, event.currentTarget)
                      }
                    }}
                  >
                    <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-start">{name}</span>
                    {folder && <ChevronRightIcon className="size-3 text-muted-foreground" aria-hidden="true" />}
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
        {listing.data?.truncated && (
          <p role="status" className="px-1 py-1 text-xs text-muted-foreground">
            {t("desktopWorkbench.files.truncated")}
          </p>
        )}
      </div>
    </section>
  )
}

export function LocalRecentFiles({
  files,
  activePath,
  onOpen,
}: {
  files: readonly { path: string; label: string }[]
  activePath?: string
  onOpen: (path: string, trigger: HTMLButtonElement | null) => void
}) {
  const { t } = useTranslation()
  const trigger = useRef<HTMLButtonElement>(null)
  const pending = useRef<string>(undefined)
  const label = t("desktopWorkbench.files.recent")

  return (
    <DropdownMenu
      onOpenChangeComplete={(open) => {
        if (open || pending.current === undefined) return
        const path = pending.current
        pending.current = undefined
        onOpen(path, trigger.current)
      }}
    >
      <DropdownMenuTrigger
        render={<Button ref={trigger} variant="ghost" size="icon-sm" />}
        data-slot="desktop-local-recent-files"
        aria-label={label}
        title={label}
      >
        <FilesIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="motion-reduce:animate-none data-open:animate-none data-closed:animate-none"
      >
        <DropdownMenuRadioGroup value={activePath ?? ""} aria-label={label}>
          {files.map((file) => (
            <DropdownMenuRadioItem
              key={file.path}
              value={file.path}
              label={file.label}
              title={file.label}
              className="forced-colors:focus-visible:outline-solid"
              closeOnClick
              onClick={() => {
                if (file.path !== activePath) pending.current = file.path
              }}
            >
              <FileIcon aria-hidden="true" />
              <span className="min-w-0 truncate">{file.label}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
