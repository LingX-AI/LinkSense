import {
  lazy,
  Suspense,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react"
import type { EditorState } from "@codemirror/state"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  FileCodeIcon,
  FileDiffIcon,
  FolderOpenIcon,
  ListOrderedIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  ScanSearchIcon,
  SearchIcon,
  XIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"

import { isLoginSessionCurrent, type LoginSessionBoundary } from "@/api/session"
import { ErrorState, LoadingState } from "@/components/feedback/page-state"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useDesktopUpdateState } from "@/features/desktop-update/desktop-update-state"
import { cn } from "@/lib/utils"
import { copyTextToClipboard } from "@/lib/clipboard"

import { LocalArtifactDiscardDialog } from "./local-artifact-discard-dialog"
import type { LocalCodeEditorActions } from "./local-code-editor"
import { localCodex, type LocalCodexFileChange, type LocalCodexThread } from "./local-codex-bridge"
import { LocalUnifiedDiff } from "./local-diff"
import { hasLocalFileDiff } from "./local-file-change"
import { localFileLabel } from "./local-file-label"
import type { LocalCodexWorkbench } from "./use-local-codex"
import { useDesktopTaskSession, type LocalArtifactEdit } from "./workbench-session"

const WorkbenchMarkdown = lazy(() => import("./workbench-markdown"))
const LocalCodeEditor = lazy(() => import("./local-code-editor"))
const LocalSavedDiff = lazy(() => import("./local-saved-diff"))

// At this width the chat retains more than 500px alongside the file.
export const localArtifactDockWidth = 896
const localArtifactTextLimit = 256 * 1024

export type LocalArtifactTarget = {
  openId: number
  path: string
  trigger: HTMLElement | null
  docked: boolean
  change?: LocalCodexFileChange
  preferFile?: boolean
  line?: number
}

export type LocalArtifactPreviewActions = {
  guardTransition: (action: () => void) => void
  showLine: (line: number) => void
  showDiff: () => void
}

type ArtifactTab = "file" | "diff"
type SaveState = "saved" | "conflict" | "busy" | "unavailable" | "tooLarge"

function uniformLineBreak(text: string) {
  const first = /\r\n|\r|\n/u.exec(text)?.[0] ?? "\n"
  for (const entry of text.matchAll(/\r\n|\r|\n/gu)) {
    if (entry[0] !== first) return undefined
  }
  return first === "\r\n" ? "\r\n" : first === "\r" ? "\r" : "\n"
}

export function LocalArtifactPreview({
  ref,
  target,
  thread,
  login,
  threadKey,
  inRuntime,
  viewport,
  transcript,
  readOnly,
  fileBrowser,
  taskFolder,
  fileNavigation,
  onBrowseFiles,
  onInsertPath,
  onReveal,
  onDismiss,
}: {
  ref: Ref<LocalArtifactPreviewActions>
  target: LocalArtifactTarget
  thread: LocalCodexThread
  login: LoginSessionBoundary
  threadKey: readonly unknown[]
  inRuntime: LocalCodexWorkbench["inRuntime"]
  viewport: RefObject<HTMLDivElement | null>
  transcript: RefObject<HTMLDivElement | null>
  readOnly: boolean
  fileBrowser?: ReactNode
  taskFolder?: ReactNode
  fileNavigation?: ReactNode
  onBrowseFiles: (trigger: HTMLButtonElement) => void
  onInsertPath?: (relativePath: string) => HTMLTextAreaElement | null
  onReveal: () => void
  onDismiss: () => void
}) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const update = useDesktopUpdateState()
  const updateLocksEditor = update?.state === "downloading" || update?.state === "staged"
  const { artifactRecovery, discardArtifactEdit, setArtifactEditorState } =
    useDesktopTaskSession()
  const headingId = useId()
  const panel = useRef<HTMLElement>(null)
  const layoutFocus = useRef<"close" | "tab" | "outside" | null>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const fileTab = useRef<HTMLButtonElement>(null)
  const diffTab = useRef<HTMLButtonElement>(null)
  const previousEditorState = useRef<EditorState>(null)
  const returnFocusOverride = useRef<HTMLTextAreaElement>(null)
  const [editorActions, setEditorActions] = useState<LocalCodeEditorActions | null>(null)
  const [showMarkdownSource, setShowMarkdownSource] = useState(target.line !== undefined)
  const [lineRequest, setLineRequest] = useState(() => target.line === undefined ? undefined : { line: target.line })
  const handledLineRequest = useRef<typeof lineRequest>(undefined)
  const [docked, setDocked] = useState(target.docked)
  const [open, setOpen] = useState(true)
  const [edit, setEdit] = useState<LocalArtifactEdit | undefined>(() => {
    const recovered = artifactRecovery.get()
    if (!readOnly && recovered?.threadId === thread.id && recovered.path === target.path)
      return recovered.edit
  })
  const [editRequest, setEditRequest] = useState(edit)
  const [editAdmitted, setEditAdmitted] = useState(false)
  const [editUnavailable, setEditUnavailable] = useState(false)
  const nativeEditRequested = useRef(false)
  const hasCodexDiff = hasLocalFileDiff(target.change)
  const [tab, setTab] = useState<ArtifactTab>(() =>
    !edit && hasCodexDiff && !target.preferFile && !target.line ? "diff" : "file"
  )
  const [saveState, setSaveState] = useState<SaveState>()
  const [lastSave, setLastSave] = useState<{ before: string; after: string }>()
  const [saving, setSaving] = useState(false)
  const saveLock = useRef(false)
  const [discardAction, setDiscardAction] = useState<() => void>()
  const [diskComparison, setDiskComparison] = useState<string>()
  const diskComparisonRevision = useRef(0)
  const [compareFailed, setCompareFailed] = useState(false)
  const [copyFailed, setCopyFailed] = useState<boolean>()
  const mounted = useRef(false)
  const key = [...threadKey, "artifact", target.path] as const
  const preview = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      inRuntime(() => localCodex.readArtifact(thread.id, target.path, signal)),
    enabled: open && tab === "file",
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    networkMode: "always",
  })
  const dirty = edit !== undefined && edit.draft !== edit.original
  useImperativeHandle(ref, () => ({
    guardTransition,
    showLine: (line) => {
      setShowMarkdownSource(true)
      setTab("file")
      setLineRequest({ line })
    },
    showDiff: () => setTab("diff"),
  }))

  useLayoutEffect(() => {
    if (!lineRequest || !editorActions || tab !== "file" || handledLineRequest.current === lineRequest)
      return
    handledLineRequest.current = lineRequest
    editorActions.revealLine(lineRequest.line)
  }, [editorActions, lineRequest, tab])

  const confirmationOpen = discardAction !== undefined
  const fileBrowserOpen = Boolean(fileBrowser)
  const onResize = useEffectEvent((width: number) => {
    const next = width >= localArtifactDockWidth
    if (next === docked) return
    const active = document.activeElement
    layoutFocus.current = active === closeButton.current
      ? "close"
      : panel.current?.contains(active)
        ? "tab"
        : "outside"
    setDocked(next)
  })
  useLayoutEffect(() => {
    mounted.current = true
    artifactRecovery.setPreviewOpen(true)
    return () => {
      mounted.current = false
      artifactRecovery.setPreviewOpen(false)
      // Save completion can race with a runtime loss. The next editor uses the
      // old revision and rechecks the disk instead of assuming the write failed.
      if (!isLoginSessionCurrent(login)) {
        // The old editor is unmounting. Retire its marker under the current
        // document's queue without publishing a draft from the old login.
        void localCodex.setArtifactEditorState("clean").catch(() => undefined)
        return
      }
      const state = artifactRecovery.get() ? "dirty" : "clean"
      setArtifactEditorState(state)
      void localCodex.setArtifactEditorState(state, login).catch(() => undefined)
    }
  }, [artifactRecovery, login, setArtifactEditorState])
  const reserveEditor = useEffectEvent((state: "editing" | "dirty") =>
    inRuntime(() => localCodex.setArtifactEditorState(state, login))
  )
  useLayoutEffect(() => {
    if (!editRequest || !open || tab !== "file" || readOnly || updateLocksEditor)
      return
    let current = true
    nativeEditRequested.current = true
    const state = editRequest.draft === editRequest.original ? "editing" : "dirty"
    void reserveEditor(state).then(
      () => {
        if (!current || !isLoginSessionCurrent(login)) return
        setEdit(editRequest)
        setEditAdmitted(true)
        setEditRequest(undefined)
      },
      () => {
        if (!current || !isLoginSessionCurrent(login)) return
        setEditUnavailable(true)
        setEditRequest(undefined)
      }
    )
    return () => { current = false }
  }, [editRequest, login, open, readOnly, tab, updateLocksEditor])
  useLayoutEffect(() => {
    if (dirty) {
      artifactRecovery.set({ threadId: thread.id, path: target.path, change: target.change, edit })
    } else {
      const recovered = artifactRecovery.get()
      if (recovered?.threadId === thread.id && recovered.path === target.path)
        artifactRecovery.set(undefined)
    }
  }, [artifactRecovery, dirty, edit, target.change, target.path, thread.id])
  useLayoutEffect(() => {
    const draftState = artifactRecovery.get() ? "dirty" : "clean"
    setArtifactEditorState(saving ? "saving" : draftState)
    if (saving) return
    if (editAdmitted) {
      // An empty undo history or a successful save leaves the editor able
      // to accept another keystroke. Only leaving edit mode releases it.
      const state = draftState === "dirty" ? "dirty" : "editing"
      void localCodex.setArtifactEditorState(state, login).catch(() => undefined)
    } else if (draftState === "clean" && !editRequest && nativeEditRequested.current) {
      nativeEditRequested.current = false
      void localCodex.setArtifactEditorState("clean", login).catch(() => undefined)
    }
  }, [artifactRecovery, dirty, editAdmitted, editRequest, login, saving, setArtifactEditorState])
  useLayoutEffect(() => {
    const element = viewport.current
    // Keep the invoking pane mounted until its confirmation has been answered.
    if (!open || confirmationOpen || fileBrowserOpen || !element || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) onResize(entry.contentRect.width)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [confirmationOpen, fileBrowserOpen, open, viewport])

  useLayoutEffect(() => {
    if (!docked) return
    const focus = layoutFocus.current
    if (focus === "tab") {
      const tabButton = tab === "diff" ? diffTab.current : fileTab.current
      tabButton?.focus({ preventScroll: true })
    } else if (focus === "close" || (focus === null && !edit)) {
      closeButton.current?.focus({ preventScroll: true })
    }
    // Restore focus only when the pane moves, not during subsequent edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docked])

  function guardTransition(action: () => void) {
    if (saveLock.current || discardAction) return
    if (dirty) setDiscardAction(() => action)
    else action()
  }

  const returnFocus = () => {
    if (returnFocusOverride.current?.isConnected) return returnFocusOverride.current
    return target.trigger?.isConnected ? target.trigger : (transcript.current ?? false)
  }
  const closeDock = () => {
    onDismiss()
    const destination = returnFocus()
    if (destination) destination.focus({ preventScroll: true })
  }
  const requestClose = () => guardTransition(docked ? closeDock : () => setOpen(false))
  const name = localFileLabel(target.path, thread.cwd)
  const file = preview.data?.state === "text" ? preview.data : undefined
  const isMarkdown = /\.(md|markdown)$/iu.test(name)
  const fileText = file?.text
  const lineBreak = useMemo(
    () => fileText === undefined ? undefined : uniformLineBreak(fileText),
    [fileText]
  )
  const showEditor = Boolean(edit || (file && (!isMarkdown || showMarkdownSource)))
  const revision = file?.editable && file.revision
  const canEdit = !readOnly && !updateLocksEditor && Boolean(revision && lineBreak)
  const hasDiff = hasCodexDiff || Boolean(lastSave || diskComparison !== undefined)
  const closeLabel = t("common.close")
  const requestEdit = (next: LocalArtifactEdit) => {
    setEditUnavailable(false)
    setSaveState(undefined)
    setEditRequest(next)
  }
  const copyDraft = async () => {
    if (!edit) return
    try {
      await copyTextToClipboard(edit.draft)
      if (mounted.current && isLoginSessionCurrent(login)) setCopyFailed(false)
    } catch {
      if (mounted.current && isLoginSessionCurrent(login)) setCopyFailed(true)
    }
  }
  const compareWithDisk = async () => {
    const revision = ++diskComparisonRevision.current
    setCompareFailed(false)
    const result = await preview.refetch()
    if (
      !mounted.current ||
      !isLoginSessionCurrent(login) ||
      revision !== diskComparisonRevision.current
    ) return
    if (result.isSuccess && result.data.state === "text") {
      setDiskComparison(result.data.text)
      setTab("diff")
    } else {
      setCompareFailed(true)
    }
  }
  useLayoutEffect(() => {
    if (tab === "diff" && diskComparison !== undefined)
      diffTab.current?.focus({ preventScroll: true })
  }, [diskComparison, tab])
  const reloadFile = () => guardTransition(() => {
    diskComparisonRevision.current++
    setEdit(undefined)
    setEditAdmitted(false)
    setEditRequest(undefined)
    setEditUnavailable(false)
    setSaveState(undefined)
    setDiskComparison(undefined)
    setCompareFailed(false)
    setCopyFailed(undefined)
    void preview.refetch()
    fileTab.current?.focus({ preventScroll: true })
  })
  const saveFile = async () => {
    if (!editAdmitted || !edit || !dirty || readOnly || updateLocksEditor || saveLock.current || saveState === "conflict") return
    const { original, draft, revision } = edit
    if (new TextEncoder().encode(draft).byteLength > localArtifactTextLimit) {
      setSaveState("tooLarge")
      return
    }
    saveLock.current = true
    setSaving(true)
    setSaveState(undefined)
    try {
      await localCodex.setArtifactEditorState("saving", login)
      if (!mounted.current || !isLoginSessionCurrent(login)) return
      const result = await inRuntime(() => localCodex.saveArtifact(thread.id, target.path, revision, draft))
      if (!mounted.current || !isLoginSessionCurrent(login)) return
      if (result.state === "saved") {
        setEdit((current) => current && { ...current, original: draft, revision: result.revision })
        setLastSave({ before: original, after: draft })
        cache.setQueryData(key, {
          state: "text",
          name: file?.name ?? name,
          relativePath: file?.relativePath,
          text: draft,
          editable: true,
          revision: result.revision,
        })
      }
      setSaveState(result.state)
    } catch {
      if (mounted.current && isLoginSessionCurrent(login)) setSaveState("unavailable")
    } finally {
      saveLock.current = false
      if (mounted.current && isLoginSessionCurrent(login)) setSaving(false)
    }
  }

  const insertPath = () => {
    if (!file?.relativePath || !onInsertPath) return
    const path = file.relativePath
    guardTransition(() => {
      const input = onInsertPath(path)
      if (!input) return
      returnFocusOverride.current = input
      if (docked) closeDock()
      else setOpen(false)
    })
  }

  const headerClass =
    "flex min-h-[var(--mac-header-height,3.5rem)] min-w-0 shrink-0 items-center gap-2 border-b border-divider px-3 py-2 sm:px-4"
  const titleClass =
    "min-w-0 flex-1 truncate text-sm leading-snug font-semibold"
  const headerActions = (
    <div className="ms-auto flex shrink-0 items-center gap-1">
      {fileNavigation}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("desktopWorkbench.files.title")}
        aria-haspopup="dialog"
        aria-keyshortcuts="Meta+P Control+P"
        title={t("desktopWorkbench.files.title")}
        onClick={(event) => onBrowseFiles(event.currentTarget)}
      >
        <ScanSearchIcon aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("desktopWorkbench.showInFolder")}
        title={t("desktopWorkbench.showInFolder")}
        onClick={onReveal}
      >
        <FolderOpenIcon aria-hidden="true" />
      </Button>
      <Button
        ref={closeButton}
        type="button"
        variant="ghost"
        size="icon"
        aria-label={closeLabel}
        title={closeLabel}
        aria-keyshortcuts="Escape"
        className="motion-reduce:transition-none"
        onClick={requestClose}
      >
        <XIcon aria-hidden="true" />
      </Button>
    </div>
  )
  const body = (
    <Tabs
      value={tab}
      onValueChange={(value) => setTab(value === "diff" ? "diff" : "file")}
      className="min-h-0 flex-1 gap-0"
    >
      <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-x-2 border-b border-divider px-3 py-1">
        <TabsList aria-label={t("desktopWorkbench.editor.views")} className="gap-0 px-0">
          <TabsTrigger ref={fileTab} value="file" className="min-h-7 px-2.5 text-xs">
            <FileCodeIcon className="size-3.5" aria-hidden="true" />
            {t("desktopWorkbench.editor.file")}
          </TabsTrigger>
          {hasDiff && (
            <TabsTrigger ref={diffTab} value="diff" className="min-h-7 px-2.5 text-xs">
              <FileDiffIcon className="size-3.5" aria-hidden="true" />
              {t("desktopWorkbench.editor.changes")}
            </TabsTrigger>
          )}
        </TabsList>
        {tab === "file" && file && (
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            {isMarkdown && !edit && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setShowMarkdownSource(!showMarkdownSource)}>
                {t(showMarkdownSource ? "desktopWorkbench.editor.markdownPreview" : "desktopWorkbench.editor.markdownSource")}
              </Button>
            )}
            {showEditor && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={!editorActions}
                  aria-keyshortcuts="Meta+F Control+F"
                  aria-label={t("desktopWorkbench.editor.find")}
                  title={t("desktopWorkbench.editor.find")}
                  onClick={() => editorActions?.find()}
                >
                  <SearchIcon aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={!editorActions}
                  aria-keyshortcuts="Meta+Alt+G Control+Alt+G"
                  aria-label={t("desktopWorkbench.editor.goToLine")}
                  title={t("desktopWorkbench.editor.goToLine")}
                  onClick={() => editorActions?.goToLine()}
                >
                  <ListOrderedIcon aria-hidden="true" />
                </Button>
              </>
            )}
            {onInsertPath && file.relativePath && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={saving}
                aria-label={t("desktopWorkbench.editor.insertPath")}
                title={t("desktopWorkbench.editor.insertPath")}
                onClick={insertPath}
              >
                <MessageSquarePlusIcon aria-hidden="true" />
              </Button>
            )}
            {edit ? (
              <>
            {!editAdmitted && editUnavailable && !readOnly && !updateLocksEditor && (
              <Button type="button" variant="outline" size="sm" onClick={() => requestEdit(edit)}>
                {t("common.retry")}
              </Button>
            )}
            {dirty && <span className="text-xs text-muted-foreground">{t("desktopWorkbench.editor.unsaved")}</span>}
            <Button
              type="button"
              size="sm"
              aria-busy={saving || undefined}
              aria-keyshortcuts="Meta+S Control+S"
              disabled={!editAdmitted || !dirty || saving || saveState === "conflict" || readOnly || updateLocksEditor}
              onClick={() => void saveFile()}
            >
              {t(saving ? "common.saving" : "common.save")}
            </Button>
              </>
            ) : canEdit && revision && lineBreak ? (
              <Button type="button" variant="outline" size="sm" disabled={editRequest !== undefined} aria-busy={editRequest !== undefined || undefined} onClick={() => {
                previousEditorState.current = null
                requestEdit({ original: file.text, draft: file.text, revision, lineBreak })
              }}>
                <PencilIcon className="size-3.5" aria-hidden="true" />
                {t("common.edit")}
              </Button>
            ) : null}
          </div>
        )}
      </div>
      {editUnavailable && tab === "file" && (
        <p role="alert" className="shrink-0 border-b border-divider bg-(--app-activity-surface) px-4 py-2 text-xs">
          {t("desktopWorkbench.editor.editUnavailable")}
        </p>
      )}
      {saveState && tab === "file" && (
        <div className={cn(
          "flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-divider px-4 py-2 text-xs",
          saveState === "saved" ? "text-muted-foreground" : "bg-(--app-activity-surface) text-foreground"
        )}>
          <p role={saveState === "saved" ? "status" : "alert"}>
            {t(`desktopWorkbench.editor.save.${saveState}`)}
          </p>
          {saveState === "conflict" && (
            <div className="flex flex-wrap items-center gap-1">
              <Button type="button" variant="outline" size="sm" disabled={preview.isFetching} onClick={() => void compareWithDisk()}>
                {t("desktopWorkbench.editor.compareDisk")}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => void copyDraft()}>{t("desktopWorkbench.editor.copyDraft")}</Button>
              <Button type="button" variant="ghost" size="sm" onClick={reloadFile}>{t("desktopWorkbench.editor.reload")}</Button>
              {copyFailed !== undefined && <span role="status">{t(copyFailed ? "desktopWorkbench.editor.copyFailed" : "common.copied")}</span>}
              {compareFailed && <p role="status">{t("desktopWorkbench.editor.compareFailed")}</p>}
            </div>
          )}
        </div>
      )}
      <TabsContent value="file" keepMounted={edit !== undefined} className="flex min-h-0 flex-col">
        <div
          data-slot="desktop-local-artifact-body"
          role="region"
          aria-labelledby={headingId}
          tabIndex={showEditor ? undefined : 0}
          className={cn("flex min-h-0 min-w-0 flex-1 flex-col overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", showEditor ? "overflow-hidden" : "overflow-auto p-4")}
        >
          {showEditor && (edit || file) ? (
            <>
            {!edit && revision && !lineBreak && !readOnly && (
              <p className="border-b border-divider px-4 py-2 text-xs text-muted-foreground">{t("desktopWorkbench.editor.mixedLineBreaks")}</p>
            )}
            <Suspense fallback={<LoadingState />}>
              <LocalCodeEditor
                key={edit ? "edit" : (file?.revision ?? preview.dataUpdatedAt)}
                ref={setEditorActions}
                name={name}
                label={t(edit ? "desktopWorkbench.editor.content" : "desktopWorkbench.editor.source", { name })}
                initialText={() => edit?.draft ?? file?.text ?? ""}
                lineBreak={edit?.lineBreak}
                previousStateRef={edit ? previousEditorState : undefined}
                focusOnMount={edit !== undefined && tab === "file"}
                readOnly={!editAdmitted || !open || readOnly || saving || updateLocksEditor}
                onChange={edit ? (draft) => {
                  setEdit((current) => current && { ...current, draft })
                  setSaveState((current) => current === "conflict" ? current : undefined)
                } : undefined}
                onSave={edit ? () => void saveFile() : undefined}
              />
            </Suspense>
            </>
          ) : preview.isPending ? (
            <LoadingState />
          ) : preview.isError ? (
            <ErrorState message={t("desktopWorkbench.localPreviewFailed")} onRetry={() => void preview.refetch()} />
          ) : preview.data.state === "unsupported" ? (
            <div className="grid min-h-full place-content-center justify-items-center gap-3 text-center">
              <p className="max-w-80 text-sm leading-relaxed text-muted-foreground">
                {t("desktopWorkbench.localPreviewUnsupported")}
              </p>
              <Button type="button" variant="outline" size="sm" onClick={onReveal}>
                {t("desktopWorkbench.showInFolder")}
              </Button>
            </div>
          ) : (
            <>
              {revision && !lineBreak && !readOnly && (
                <p className="pb-3 text-xs text-muted-foreground">{t("desktopWorkbench.editor.mixedLineBreaks")}</p>
              )}
              <Suspense fallback={<LoadingState />}>
                <WorkbenchMarkdown text={preview.data.text} />
              </Suspense>
            </>
          )}
        </div>
      </TabsContent>
      {hasDiff && (
        <TabsContent value="diff" className="min-h-0 space-y-3 overflow-auto overscroll-contain p-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:p-4">
          {diskComparison !== undefined && edit && (
            <Suspense fallback={<LoadingState />}>
              <LocalSavedDiff before={diskComparison} after={edit.draft} label={t("desktopWorkbench.editor.diskDiff")} />
            </Suspense>
          )}
          {lastSave && (
            <Suspense fallback={<LoadingState />}>
              <LocalSavedDiff {...lastSave} label={t("desktopWorkbench.editor.savedDiff")} />
            </Suspense>
          )}
          {hasCodexDiff && (
            <LocalUnifiedDiff
              change={target.change}
              cwd={thread.cwd}
              label={t("desktopWorkbench.editor.codexDiff")}
            />
          )}
        </TabsContent>
      )}
    </Tabs>
  )
  const confirmation = (
    <LocalArtifactDiscardDialog
      name={name}
      open={confirmationOpen}
      saving={saving}
      onCancel={() => setDiscardAction(undefined)}
      onDiscard={() => {
        if (saveLock.current) return
        discardArtifactEdit()
        setDiscardAction(undefined)
        discardAction?.()
      }}
    />
  )

  return docked ? (
    <aside
      ref={panel}
      data-slot="desktop-local-artifact-preview"
      data-layout="docked"
      aria-labelledby={headingId}
      className="flex min-h-0 w-[min(42%,34rem)] min-w-0 shrink-0 flex-col border-s border-divider bg-card"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && !confirmationOpen && !fileBrowserOpen) {
          event.preventDefault()
          requestClose()
        }
      }}
    >
      <header className={headerClass}>
        <h2 id={headingId} className={titleClass} title={name}>{name}</h2>
        {headerActions}
      </header>
      {taskFolder}
      {body}
      {confirmation}
      {fileBrowser}
    </aside>
  ) : (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!next) requestClose() }}
      onOpenChangeComplete={(nextOpen) => { if (!nextOpen) onDismiss() }}
    >
      <DialogContent
        data-slot="desktop-local-artifact-preview"
        data-layout="focused"
        ref={(element) => { panel.current = element }}
        portalContainer={viewport}
        initialFocus={() =>
          (layoutFocus.current === "tab" &&
            (tab === "diff" ? diffTab.current : fileTab.current)) ||
          closeButton.current ||
          false
        }
        finalFocus={() => (open ? false : returnFocus())}
        showCloseButton={false}
        overlayClassName="absolute"
        className="absolute inset-0 flex h-full w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-0 bg-card p-0 shadow-none sm:max-w-none data-open:animate-none data-closed:animate-none"
      >
        <header className={headerClass}>
          <DialogTitle id={headingId} className={titleClass} title={name}>{name}</DialogTitle>
          {headerActions}
        </header>
        {taskFolder}
        {body}
        {confirmation}
        {fileBrowser}
      </DialogContent>
    </Dialog>
  )
}
