import { useTranslation } from "react-i18next"

import { cn } from "@/lib/utils"

import type { LocalCodexFileChange } from "./local-codex-bridge"
import { localFileLabel } from "./local-file-label"

function diffLines(diff: string) {
  let offset = 0
  return diff.split("\n").map((line) => {
    const value = { key: `${offset}:${line}`, line }
    offset += line.length + 1
    return value
  })
}

function DiffLines({ diff }: { diff: string }) {
  return (
    <pre className="max-h-72 overflow-auto overscroll-contain border-t border-divider bg-muted/40 py-2 font-mono text-[11px] leading-4 wrap-anywhere whitespace-pre-wrap">
      {diffLines(diff).map(({ key, line }) => (
        <span
          key={key}
          data-diff-line
          data-kind={
            line.startsWith("+") && !line.startsWith("+++")
              ? "add"
              : line.startsWith("-") && !line.startsWith("---")
                ? "delete"
                : line.startsWith("@@")
                  ? "hunk"
                  : undefined
          }
          className={cn(
            "block min-h-4 px-3",
            line.startsWith("+") &&
              !line.startsWith("+++") &&
              "bg-success/10 text-foreground",
            line.startsWith("-") &&
              !line.startsWith("---") &&
              "bg-destructive/[0.08] text-destructive-text",
            line.startsWith("@@") && "text-link-foreground"
          )}
        >
          {line || " "}
        </span>
      ))}
    </pre>
  )
}

export function LocalFileChangeReview({
  changes,
  truncated,
  className,
}: {
  changes: readonly LocalCodexFileChange[]
  truncated?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  if (changes.length === 0) return null
  return (
    <div className={cn("grid gap-2", className)}>
      {changes.map((change) => (
        <figure
          key={`${change.path}:${change.movePath ?? ""}:${change.kind}`}
          className="min-w-0 overflow-hidden rounded-lg border border-divider bg-card"
        >
          <figcaption className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-xs">
            <span className="shrink-0 rounded-md bg-(--app-activity-surface) px-1.5 py-0.5 font-medium text-muted-foreground">
              {t(`desktopWorkbench.diff.kind.${change.kind}`)}
            </span>
            <span className="min-w-0 font-mono wrap-anywhere">
              {localFileLabel(change.path)}
              {change.movePath ? ` → ${localFileLabel(change.movePath)}` : null}
            </span>
          </figcaption>
          {change.diff && <DiffLines diff={change.diff} />}
        </figure>
      ))}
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
}: {
  diff: string
  truncated?: boolean
}) {
  const { t } = useTranslation()
  if (!diff) return null
  return (
    <figure className="min-w-0 overflow-hidden rounded-lg border border-divider bg-card">
      <figcaption className="px-3 py-2 text-xs font-medium">
        {t("desktopWorkbench.diff.latest")}
      </figcaption>
      <DiffLines diff={diff} />
      {truncated && (
        <p
          role="status"
          className="border-t border-divider px-3 py-2 text-xs text-muted-foreground"
        >
          {t("desktopWorkbench.diff.truncated")}
        </p>
      )}
    </figure>
  )
}
