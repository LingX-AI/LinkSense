import type { Ref } from "react"
import {
  ChevronDownIcon,
  FileIcon,
  FolderOpenIcon,
  GitBranchIcon,
  ScanSearchIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { Progress } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

import type {
  LocalCodexFileChange,
  LocalCodexPlan,
  LocalCodexStatus,
  LocalCodexThread,
  LocalCodexTokenUsage,
} from "./local-codex-bridge"
import { LocalFileChangeReview, LocalUnifiedDiff } from "./local-diff"
import { localFileLabel } from "./local-file-label"

export function LocalTaskOverview({
  docked,
  expanded,
  panelRef,
  headingRef,
  thread,
  runtime,
  plan,
  tokenUsage,
  hasReviewableChanges,
  paths,
  patchChanges,
  truncated,
  diff,
  diffTruncated,
  reviewDisabled,
  reviewPending,
  onReview,
  onPreview,
  onReveal,
  onClose,
}: {
  docked: boolean
  expanded: boolean
  panelRef: Ref<HTMLElement>
  headingRef: Ref<HTMLHeadingElement>
  thread?: LocalCodexThread
  runtime?: Extract<LocalCodexStatus, { state: "ready" }>
  plan?: LocalCodexPlan
  tokenUsage?: LocalCodexTokenUsage
  hasReviewableChanges: boolean
  paths: readonly string[]
  patchChanges?: readonly LocalCodexFileChange[]
  truncated?: boolean
  diff?: string
  diffTruncated?: boolean
  reviewDisabled: boolean
  reviewPending: boolean
  onReview: () => void
  onPreview: (path: string, button: HTMLButtonElement) => void
  onReveal: (path: string) => void
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const containerTitle = "desktop-local-task-overview-heading"
  const progressTitle = "desktop-local-overview-progress"
  const executionTitle = "desktop-local-overview-execution"
  const changesTitle = "desktop-local-artifacts-heading"
  const currentStep =
    plan?.steps.find((step) => step.status === "inProgress") ??
    plan?.steps.find((step) => step.status === "pending")
  const steps = plan?.steps.length ?? 0
  const completed =
    plan?.steps.filter((step) => step.status === "completed").length ?? 0
  const number = new Intl.NumberFormat(i18n.resolvedLanguage)
  const progressLabel = t("desktopWorkbench.plan.summary", {
    completed: number.format(completed),
    total: number.format(steps),
  })
  const Container = docked ? "aside" : "section"
  const ChangesHeading = expanded ? "h3" : "h2"
  return (
    <Container
      ref={panelRef}
      id="desktop-local-task-overview"
      data-slot="desktop-local-task-overview"
      data-layout={docked ? "docked" : "inline"}
      aria-labelledby={expanded ? containerTitle : changesTitle}
      className={cn(
        "min-w-0",
        docked
          ? "flex min-h-0 w-[min(38%,20rem)] min-w-66 shrink-0 flex-col border-s border-(--app-workbench-divider) bg-card"
          : expanded && "rounded-xl border border-divider bg-card"
      )}
      onKeyDown={(event) => {
        if (
          expanded &&
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault()
          onClose()
        }
      }}
    >
      {expanded && (
        <header
          className={cn(
            "flex shrink-0 items-center gap-2 border-b border-(--app-workbench-divider) px-4",
            docked ? "min-h-[var(--mac-header-height,3.5rem)]" : "min-h-14"
          )}
        >
          <h2
            ref={headingRef}
            id={containerTitle}
            tabIndex={-1}
            className="min-w-0 flex-1 rounded-sm text-sm font-semibold wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
          >
            {t("desktopWorkbench.overview.title")}
          </h2>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-8 motion-reduce:transition-none"
            aria-label={t("desktopWorkbench.overview.close")}
            aria-keyshortcuts="Escape"
            onClick={onClose}
          >
            <XIcon aria-hidden="true" />
          </Button>
        </header>
      )}
      <div
        className={cn(
          "grid content-start gap-4",
          expanded && "p-4",
          docked && "min-h-0 flex-1 overflow-auto overscroll-contain"
        )}
      >
        {expanded && plan && (steps > 0 || plan.explanation) && (
          <section
            aria-labelledby={progressTitle}
            className="grid min-w-0 gap-2 rounded-xl border border-divider bg-(--app-activity-surface) p-3"
          >
            <h3 id={progressTitle} className="text-sm font-medium">
              {t("desktopWorkbench.plan.title")}
            </h3>
            {steps > 0 && (
              <Progress
                max={steps}
                value={completed}
                aria-labelledby={progressTitle}
                aria-valuetext={progressLabel}
                className="[&_[data-slot=progress-indicator]]:transition-none"
              >
                <span
                  className="text-xs text-muted-foreground tabular-nums"
                  aria-hidden="true"
                >
                  {progressLabel}
                </span>
              </Progress>
            )}
            {currentStep ? (
              <p className="text-xs leading-relaxed wrap-anywhere">
                <span className="block font-medium text-link-foreground">
                  {t(`desktopWorkbench.plan.status.${currentStep.status}`)}
                </span>
                {currentStep.step}
              </p>
            ) : plan.explanation ? (
              <p className="text-xs leading-relaxed wrap-anywhere text-muted-foreground">
                {plan.explanation}
              </p>
            ) : null}
          </section>
        )}
        {expanded && (thread || runtime || tokenUsage) && (
          <section
            aria-labelledby={executionTitle}
            className="grid min-w-0 gap-2.5"
          >
            <h3 id={executionTitle} className="text-sm font-medium">
              {t("desktopWorkbench.overview.execution")}
            </h3>
            <ul className="grid gap-2 rounded-xl border border-divider bg-(--app-activity-surface) p-3 text-xs leading-relaxed text-muted-foreground">
              {thread && (
                <li className="flex min-w-0 items-start gap-2 wrap-anywhere">
                  <FolderOpenIcon
                    className="mt-0.5 size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>
                    {t("desktopWorkbench.context.folder", { path: thread.cwd })}
                  </span>
                </li>
              )}
              {thread?.gitRepository && (
                <li className="flex min-w-0 items-start gap-2 wrap-anywhere">
                  <GitBranchIcon
                    className="mt-0.5 size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>
                    <span className="block">
                      {t("desktopWorkbench.context.branch", {
                        branch: thread.gitBranch || "HEAD",
                      })}
                    </span>
                    <span
                      className={
                        thread.gitDirty ? "text-foreground" : undefined
                      }
                    >
                      {t(
                        thread.gitDirty
                          ? "desktopWorkbench.context.dirty"
                          : "desktopWorkbench.context.clean"
                      )}
                    </span>
                  </span>
                </li>
              )}
              {runtime && (
                <li className="flex min-w-0 items-start gap-2 wrap-anywhere">
                  <TerminalIcon
                    className="mt-0.5 size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>
                    <span className="block">
                      {t("desktopWorkbench.context.codex", {
                        version: runtime.version,
                      })}
                    </span>
                    {runtime.path &&
                      t("desktopWorkbench.context.executable", {
                        path: runtime.path,
                      })}
                  </span>
                </li>
              )}
              {tokenUsage && (
                <li
                  data-slot="desktop-local-context-usage"
                  className="tabular-nums"
                >
                  {t("desktopWorkbench.contextUsage", {
                    used: number.format(tokenUsage.usedTokens),
                    total: number.format(tokenUsage.contextWindow),
                    percent: number.format(
                      Math.min(
                        100,
                        Math.round(
                          (tokenUsage.usedTokens / tokenUsage.contextWindow) *
                            100
                        )
                      )
                    ),
                  })}
                </li>
              )}
            </ul>
          </section>
        )}
        <section
          id="desktop-local-artifacts"
          aria-labelledby={expanded ? changesTitle : undefined}
          className={cn(
            "grid min-w-0 gap-2.5",
            !expanded && "border-t border-divider pt-4"
          )}
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <ChangesHeading
              id={changesTitle}
              className="min-w-0 text-sm font-medium wrap-anywhere"
            >
              {t("conversation.taskOverview.changes")}
            </ChangesHeading>
            {hasReviewableChanges && thread && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={reviewDisabled}
                aria-busy={reviewPending || undefined}
                onClick={onReview}
              >
                {reviewPending ? (
                  <Spinner
                    data-icon="inline-start"
                    className="motion-reduce:animate-none"
                  />
                ) : (
                  <ScanSearchIcon data-icon="inline-start" aria-hidden="true" />
                )}
                {t("desktopWorkbench.review.action")}
              </Button>
            )}
          </div>
          {thread && paths.length > 0 ? (
            <ul className="divide-y divide-divider rounded-xl border border-divider bg-card px-3">
              {paths.map((path) => {
                const name = localFileLabel(path, thread.cwd)
                return (
                  <li
                    key={path}
                    className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-2"
                  >
                    <FileIcon
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span className="min-w-20 flex-1 text-xs wrap-anywhere">
                      {name}
                    </span>
                    <div className="ms-auto flex flex-wrap items-center justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={t("desktopWorkbench.previewFile", { name })}
                        onClick={(event) =>
                          onPreview(path, event.currentTarget)
                        }
                      >
                        {t("common.view")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => onReveal(path)}
                      >
                        {t("desktopWorkbench.showInFolder")}
                      </Button>
                    </div>
                  </li>
                )
              })}
            </ul>
          ) : !diff && !hasReviewableChanges ? (
            <p className="text-xs text-muted-foreground">
              {t("conversation.taskOverview.noChanges")}
            </p>
          ) : null}
          {truncated && (
            <p className="text-xs text-muted-foreground">
              {t("desktopWorkbench.diff.truncated")}
            </p>
          )}
          {(diff || patchChanges) && (
            <Collapsible className="min-w-0">
              <CollapsibleTrigger
                render={<Button variant="ghost" size="sm" />}
                className="group w-full justify-between px-2.5 text-xs motion-reduce:transition-none"
              >
                {t("desktopWorkbench.diff.latest")}
                <ChevronDownIcon
                  className="size-3.5 transition-transform group-data-panel-open:rotate-180 motion-reduce:transition-none"
                  aria-hidden="true"
                />
              </CollapsibleTrigger>
              <CollapsibleContent keepMounted={false} className="pt-1.5">
                {diff ? (
                  <LocalUnifiedDiff diff={diff} truncated={diffTruncated} />
                ) : patchChanges ? (
                  <LocalFileChangeReview changes={patchChanges} />
                ) : null}
              </CollapsibleContent>
            </Collapsible>
          )}
        </section>
      </div>
    </Container>
  )
}
