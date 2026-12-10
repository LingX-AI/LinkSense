import { useEffect, useRef, useState, type RefObject } from "react"
import { useQuery } from "@tanstack/react-query"
import { ArrowUpIcon, FileIcon, FolderIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

import { localCodex } from "./local-codex-bridge"
import { localFileLabel } from "./local-file-label"
import type { LocalCodexWorkbench } from "./use-local-codex"

type FileSelection = { path: string; line?: number }
export type FileSearchMode = "name" | "contents"

function resultKey({ path, line }: FileSelection) {
  return JSON.stringify([path, line])
}

export function LocalFileBrowser({
  threadId,
  threadKey,
  folderName,
  initialMode,
  returnFocus,
  inRuntime,
  onClose,
}: {
  threadId: string
  threadKey: readonly unknown[]
  folderName: string
  initialMode: FileSearchMode
  returnFocus: RefObject<HTMLElement | null>
  inRuntime: LocalCodexWorkbench["inRuntime"]
  onClose: (selection?: FileSelection) => void
}) {
  const { t, i18n } = useTranslation()
  const input = useRef<HTMLInputElement>(null)
  const pickedFile = useRef<FileSelection>(undefined)
  const [open, setOpen] = useState(true)
  const [mode, setMode] = useState(initialMode)
  const [directory, setDirectory] = useState("")
  const [query, setQuery] = useState("")
  const [debouncedSearch, setDebouncedSearch] = useState("")
  const [selection, setSelection] = useState("")
  const search = query.trim()
  const contentSearch = mode === "contents"
  const canSearch = !contentSearch || Array.from(search).length >= 2
  const waitingForSearch = Boolean(search && search !== debouncedSearch)
  const activeDirectory = contentSearch || search ? "" : directory

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 160)
    return () => window.clearTimeout(timer)
  }, [search])

  const listing = useQuery({
    queryKey: [...threadKey, "files", mode, activeDirectory, search],
    queryFn: ({ signal }) => inRuntime(async () => {
      if (contentSearch) {
        const result = await localCodex.searchFileContents(threadId, search, signal)
        return { entries: result.matches, truncated: result.truncated }
      }
      return localCodex.browseFiles(threadId, activeDirectory, search, signal)
    }),
    enabled: open && canSearch && !waitingForSearch,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    networkMode: "always",
  })
  const loading = canSearch && (waitingForSearch || listing.isPending)
  const entries = !canSearch || loading || listing.isError ? [] : listing.data?.entries ?? []
  const selectedValue = entries.some((entry) => resultKey(entry) === selection)
    ? selection
    : entries[0] ? resultKey(entries[0]) : ""
  const description = t("desktopWorkbench.files.description", { folder: folderName })
  const searchLabel = t(contentSearch ? "desktopWorkbench.files.searchContents" : "desktopWorkbench.files.search")
  const numbers = new Intl.NumberFormat(i18n.resolvedLanguage, { useGrouping: false })

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(next) => {
        if (!next) onClose(pickedFile.current)
      }}
    >
      <DialogContent
        data-slot="desktop-local-file-browser"
        initialFocus={input}
        finalFocus={() => returnFocus.current?.isConnected ? returnFocus.current : false}
        closeLabel={t("common.close")}
        className="flex max-h-[min(34rem,calc(100dvh-2rem))] min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-[34rem] data-open:animate-none data-closed:animate-none"
      >
        <DialogHeader className="gap-1 px-4 pt-3.5 pr-12 pb-2.5">
          <DialogTitle className="text-base leading-6">
            {t("desktopWorkbench.files.title")}
          </DialogTitle>
          <DialogDescription className="truncate text-xs" title={description}>
            {description}
          </DialogDescription>
        </DialogHeader>
        <ToggleGroup
          aria-label={t("desktopWorkbench.files.searchScope")}
          value={[mode]}
          onValueChange={([next]) => {
            if (next === "name" || next === "contents") {
              setMode(next)
              setSelection("")
            }
          }}
          size="sm"
          spacing={1}
          className="mx-3 mb-1 flex-wrap"
        >
          <ToggleGroupItem value="name">{t("desktopWorkbench.files.names")}</ToggleGroupItem>
          <ToggleGroupItem value="contents">{t("desktopWorkbench.files.contents")}</ToggleGroupItem>
        </ToggleGroup>
        <Command
          label={searchLabel}
          shouldFilter={false}
          vimBindings={false}
          value={selectedValue}
          onValueChange={setSelection}
          className="h-auto min-h-0 rounded-none bg-transparent px-2 pt-0 pb-2"
        >
          <CommandInput
            ref={input}
            value={query}
            onValueChange={setQuery}
            maxLength={128}
            placeholder={searchLabel}
            className="forced-colors:focus-visible:outline-solid"
          />
          {!contentSearch && !search && directory && (
            <div className="flex min-w-0 items-center gap-1.5 px-1 pt-1.5">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t("desktopWorkbench.files.up")}
                title={t("desktopWorkbench.files.up")}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.stopPropagation()
                }}
                onClick={() => {
                  setSelection("")
                  setDirectory(directory.slice(0, Math.max(0, directory.lastIndexOf("/"))))
                  input.current?.focus()
                }}
              >
                <ArrowUpIcon aria-hidden="true" />
              </Button>
              <span className="min-w-0 truncate text-xs text-muted-foreground" title={directory}>
                {directory}
              </span>
            </div>
          )}
          <CommandList
            label={t("desktopWorkbench.files.title")}
            aria-busy={loading}
            className="mt-1 min-h-20 max-h-[min(55dvh,22rem)] overscroll-contain p-1"
          >
            {loading ? (
              <div className="flex min-h-20 items-center justify-center gap-2 p-3 text-xs text-muted-foreground">
                <Spinner className="size-4 motion-reduce:animate-none" aria-hidden="true" />
                {t("common.loading")}
              </div>
            ) : canSearch && listing.isError ? (
              <div className="grid min-h-20 place-content-center justify-items-center gap-2 p-3 text-center text-sm">
                <p role="status">{t("desktopWorkbench.files.failed")}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.stopPropagation()
                  }}
                  onClick={() => void listing.refetch()}
                >
                  {t("common.retry")}
                </Button>
              </div>
            ) : entries.length ? (
              entries.map((entry) => {
                const { path } = entry
                const match = "line" in entry ? entry : undefined
                const folder = "kind" in entry && entry.kind === "directory"
                const Icon = folder ? FolderIcon : FileIcon
                const line = match && numbers.format(match.line)
                const label = folder
                  ? t("desktopWorkbench.files.directory", { name: localFileLabel(path) })
                  : match
                    ? t("desktopWorkbench.files.match", { path, line, text: match.text })
                    : path
                const key = resultKey(entry)
                return (
                  <CommandItem
                    key={key}
                    value={key}
                    title={match ? label : path}
                    aria-label={label}
                    className="min-h-9 rounded-lg in-data-[slot=dialog-content]:rounded-lg forced-colors:data-selected:outline-solid"
                    onSelect={() => {
                      if (folder) {
                        setSelection("")
                        setDirectory(path)
                        input.current?.focus()
                      } else {
                        pickedFile.current = { path, line: match?.line }
                        setOpen(false)
                      }
                    }}
                  >
                    <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
                    <span className="grid min-w-0 flex-1">
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="min-w-0 flex-1 truncate">
                          {search ? path : localFileLabel(path)}
                        </span>
                        {line && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">:{line}</span>}
                      </span>
                      {match && (
                        <span className="truncate font-mono text-xs leading-relaxed text-muted-foreground">
                          {match.text}
                        </span>
                      )}
                    </span>
                  </CommandItem>
                )
              })
            ) : (
              <p role="status" className="grid min-h-20 place-items-center p-3 text-center text-sm text-muted-foreground">
                {t(!canSearch
                  ? "desktopWorkbench.files.contentsHint"
                  : search ? "desktopWorkbench.files.noMatches" : "desktopWorkbench.files.empty")}
              </p>
            )}
          </CommandList>
          {canSearch && !loading && listing.data?.truncated && (
            <p role="status" className="border-t border-divider px-2 pt-2 text-xs text-muted-foreground">
              {t(contentSearch ? "desktopWorkbench.files.contentsTruncated" : "desktopWorkbench.files.truncated")}
            </p>
          )}
        </Command>
      </DialogContent>
    </Dialog>
  )
}
