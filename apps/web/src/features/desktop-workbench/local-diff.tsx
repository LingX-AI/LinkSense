import { useTranslation } from "react-i18next"
import { FileDiffIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import type { LocalCodexFileChange } from "./local-codex-bridge"
import { hasLocalFileDiff, localFileChangeKind } from "./local-file-change"
import { localFileLabel } from "./local-file-label"

const maxDiffLines = 2000

function localFilePatch({ diff, movePath }: LocalCodexFileChange) {
  if (!diff || !movePath) return diff
  // Codex appends this trailer. Show the structured move paths instead.
  const trailer = `\n\nMoved to: ${movePath}`
  return diff.endsWith(trailer) ? diff.slice(0, -trailer.length) : diff
}

function diffLines(diff: string, fileKind?: LocalCodexFileChange["kind"]) {
  let offset = 0
  let hunk: { old: number; oldEnd: number; next: number; nextEnd: number } | undefined
  const lines = diff.split("\n", maxDiffLines + 1)
  if (lines.at(-1) === "") lines.pop()
  const truncated = lines.length > maxDiffLines
  const rows = lines.slice(0, maxDiffLines).map((content, index) => {
    const line = content.replace(/\r$/u, "")
    const key = offset
    offset += content.length + 1
    if (fileKind === "add") return { key, line: `+${line}`, kind: "add", next: index + 1 }
    if (fileKind === "delete") return { key, line: `-${line}`, kind: "delete", old: index + 1 }
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line)
    if (header) {
      const old = Number(header[1])
      const next = Number(header[3])
      hunk = { old, oldEnd: old + Number(header[2] ?? 1), next, nextEnd: next + Number(header[4] ?? 1) }
      return { key, line, kind: "hunk" }
    }
    if (!hunk || (hunk.old >= hunk.oldEnd && hunk.next >= hunk.nextEnd))
      return { key, line }
    if (line.startsWith("+"))
      return { key, line, kind: "add", next: hunk.next++ }
    if (line.startsWith("-"))
      return { key, line, kind: "delete", old: hunk.old++ }
    if (line.startsWith(" "))
      return { key, line, old: hunk.old++, next: hunk.next++ }
    return { key, line }
  })
  return { rows, truncated }
}

function DiffLines({ diff, truncated, fileKind }: {
  diff: string
  truncated?: boolean
  fileKind?: LocalCodexFileChange["kind"]
}) {
  const { t } = useTranslation()
  const { rows, truncated: clipped } = diffLines(diff, fileKind)
  return (
    <>
      <pre
        tabIndex={0}
        aria-label={t("desktopWorkbench.editor.patch")}
        className="max-h-72 overflow-auto overscroll-contain border-t border-divider bg-muted/40 py-2 font-mono text-xs leading-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {rows.map(({ key, line, kind, old, next }) => (
          <span
            key={key}
            data-diff-line
            data-kind={kind}
            className={cn(
              "grid min-h-5 grid-cols-[2.75rem_2.75rem_minmax(0,1fr)]",
              kind === "add" && "bg-success/10 text-foreground",
              kind === "delete" && "bg-destructive/[0.08] text-destructive-text",
              kind === "hunk" && "bg-muted text-link-foreground"
            )}
          >
            <span aria-hidden="true" className="border-e border-divider pe-1.5 text-end text-muted-foreground tabular-nums select-none">{old}</span>
            <span aria-hidden="true" className="border-e border-divider pe-1.5 text-end text-muted-foreground tabular-nums select-none">{next}</span>
            <span className="px-2 wrap-anywhere whitespace-pre-wrap">{line || " "}</span>
          </span>
        ))}
      </pre>
      {(truncated || clipped) && (
        <p className="border-t border-divider px-3 py-2 text-xs text-muted-foreground">
          {t("desktopWorkbench.diff.truncated")}
        </p>
      )}
    </>
  )
}

export function LocalFileChangeReview({
  changes,
  truncated,
  className,
  onOpenArtifact,
}: {
  changes: readonly LocalCodexFileChange[]
  truncated?: boolean
  className?: string
  onOpenArtifact?: (
    path: string,
    trigger: HTMLButtonElement,
    change: LocalCodexFileChange
  ) => void
}) {
  const { t } = useTranslation()
  if (changes.length === 0) return null
  return (
    <div className={cn("grid gap-2", className)}>
      {changes.map((change) => {
        const patch = localFilePatch(change)
        return (
          <figure
            key={`${change.path}:${change.movePath ?? ""}:${change.kind}`}
            className="min-w-0 overflow-hidden rounded-lg border border-divider bg-card"
          >
            <figcaption className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-xs">
              <span className="shrink-0 rounded-md bg-(--app-activity-surface) px-1.5 py-0.5 font-medium text-muted-foreground">
                {t(`desktopWorkbench.diff.kind.${localFileChangeKind(change)}`)}
              </span>
              <span className="min-w-0 font-mono wrap-anywhere">
                {localFileLabel(change.path)}
                {change.movePath ? ` → ${localFileLabel(change.movePath)}` : null}
              </span>
              {onOpenArtifact && hasLocalFileDiff(change) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="ms-auto shrink-0"
                  aria-label={t("desktopWorkbench.editor.viewDiff", {
                    name: localFileLabel(change.movePath ?? change.path),
                  })}
                  onClick={(event) =>
                    onOpenArtifact(
                      change.movePath ?? change.path,
                      event.currentTarget,
                      change
                    )
                  }
                >
                  <FileDiffIcon aria-hidden="true" />
                </Button>
              )}
            </figcaption>
            {patch ? (
              <DiffLines
                diff={patch}
                fileKind={change.kind}
                truncated={change.truncated && !truncated}
              />
            ) : change.truncated && !truncated ? (
              <p className="border-t border-divider px-3 py-2 text-xs text-muted-foreground">
                {t("desktopWorkbench.diff.truncated")}
              </p>
            ) : null}
          </figure>
        )
      })}
      {truncated && (
        <p role="status" className="text-xs text-muted-foreground">
          {t("desktopWorkbench.diff.truncated")}
        </p>
      )}
    </div>
  )
}

export function LocalUnifiedDiff({
  diff,
  truncated,
  label,
  change,
  cwd,
}: {
  diff?: string
  truncated?: boolean
  label?: string
  change?: LocalCodexFileChange
  cwd?: string
}) {
  const { t } = useTranslation()
  const patch = change ? localFilePatch(change) : diff
  const clipped = change ? change.truncated : truncated
  if (!patch && !clipped && !hasLocalFileDiff(change)) return null
  return (
    <figure className="min-w-0 overflow-hidden rounded-lg border border-divider bg-card">
      <figcaption className="px-3 py-2 text-xs font-medium">
        {label ?? t("desktopWorkbench.diff.latest")}
      </figcaption>
      {change && (
        <div className="flex flex-wrap items-center gap-2 px-3 pb-2 text-xs">
          <span className="shrink-0 rounded-md bg-(--app-activity-surface) px-1.5 py-0.5 font-medium text-muted-foreground">
            {t(`desktopWorkbench.diff.kind.${localFileChangeKind(change)}`)}
          </span>
          {change.movePath && (
            <span className="min-w-0 font-mono wrap-anywhere">
              {localFileLabel(change.path, cwd)}
              {" → "}
              {localFileLabel(change.movePath, cwd)}
            </span>
          )}
        </div>
      )}
      {patch ? (
        <DiffLines diff={patch} truncated={clipped} fileKind={change?.kind} />
      ) : (
        <p className="border-t border-divider px-3 py-2 text-xs text-muted-foreground">
          {t(
            clipped
              ? "desktopWorkbench.diff.truncated"
              : "desktopWorkbench.diff.noTextChanges"
          )}
        </p>
      )}
    </figure>
  )
}
