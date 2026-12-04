import { memo, useId, useRef, useState, type Ref } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { FileIcon, ShieldCheckIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { isLoginSessionCurrent, type LoginSessionBoundary } from "@/api/session"
import { ErrorState } from "@/components/feedback/page-state"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"

import {
  localCodex,
  type LocalCodexApproval,
  type LocalCodexThread,
} from "./local-codex-bridge"
import { localFileLabel } from "./local-file-label"
import { localTurnKey, type LocalCodexWorkbench } from "./use-local-codex"

export const LocalTaskFiles = memo(function LocalTaskFiles({
  thread,
  paths,
  headingRef,
  onPreview,
  onReveal,
}: {
  thread: LocalCodexThread
  paths: readonly string[]
  headingRef: Ref<HTMLHeadingElement>
  onPreview: (path: string, button: HTMLButtonElement) => void
  onReveal: (path: string) => void
}) {
  const { t } = useTranslation()
  return (
    <section
      id="desktop-local-artifacts"
      aria-labelledby="desktop-local-artifacts-heading"
      className="grid gap-2.5 border-t border-divider pt-4"
    >
      <h2
        ref={headingRef}
        id="desktop-local-artifacts-heading"
        tabIndex={-1}
        className="w-fit rounded-sm text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
      >
        {t("desktopWorkbench.localFiles")}
      </h2>
      <ul className="divide-y divide-divider rounded-xl border border-divider bg-card px-3">
        {paths.map((path) => {
          const name = localFileLabel(path, thread.cwd)
          return (
            <li
              key={path}
              className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2"
            >
              <FileIcon
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="min-w-24 flex-1 text-sm wrap-anywhere">
                {name}
              </span>
              <div className="ms-auto flex flex-wrap items-center justify-end gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t("desktopWorkbench.previewFile", { name })}
                  onClick={(event) => onPreview(path, event.currentTarget)}
                >
                  {t("common.view")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onReveal(path)}
                >
                  {t("taskArtifacts.showInFinder")}
                </Button>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
})

export function LocalTaskApprovals({
  threadId,
  threadKey,
  turnId,
  codex,
  login,
}: {
  threadId: string
  threadKey: readonly unknown[]
  turnId: string
  codex: LocalCodexWorkbench
  login: LoginSessionBoundary
}) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const { inRuntime } = codex
  const approvalKey = [...localTurnKey(threadKey, turnId), "approvals"]
  const approvals = useQuery({
    queryKey: approvalKey,
    queryFn: ({ signal }) =>
      inRuntime(async () =>
        (await localCodex.approvals(threadId, signal)).filter(
          (approval) => approval.turnId === turnId
        )
      ),
    gcTime: 0,
    retry: false,
    networkMode: "always",
  })
  const respond = async (approval: LocalCodexApproval, accept: boolean) => {
    await inRuntime(() => localCodex.respond(threadId, approval.id, accept))
    if (isLoginSessionCurrent(login)) {
      await cache.cancelQueries({ queryKey: approvalKey })
      if (!isLoginSessionCurrent(login)) return
      cache.setQueryData<LocalCodexApproval[]>(approvalKey, (current) =>
        current?.filter(({ id }) => id !== approval.id)
      )
      void cache.invalidateQueries({ queryKey: approvalKey })
    }
  }

  if (!approvals.isError && !approvals.data?.length) return null

  return (
    <section
      aria-label={t("statuses.pendingApproval")}
      className="grid max-h-(--local-approval-height) min-w-0 gap-2 overflow-auto overscroll-contain rounded-xl [--local-approval-height:min(24rem,29svh)]"
    >
      {approvals.isError && (
        <ErrorState
          message={t("desktopWorkbench.approvalsFailed")}
          onRetry={() => void approvals.refetch()}
        />
      )}
      {approvals.data?.map((approval) => (
        <LocalApproval
          key={approval.id}
          approval={approval}
          respond={(accept) => respond(approval, accept)}
        />
      ))}
    </section>
  )
}

const approvalTitles = {
  command: "desktopWorkbench.commandApproval",
  fileChange: "desktopWorkbench.fileApproval",
  computerObserve: "desktopWorkbench.computer.observeApproval",
  computerClick: "desktopComputerUse.approvalClickQuestion",
  computerType: "desktopComputerUse.approvalTypeQuestion",
} as const

function LocalApproval({
  approval,
  respond,
}: {
  approval: LocalCodexApproval
  respond: (allow: boolean) => Promise<void>
}) {
  const { t } = useTranslation()
  const headingId = useId()
  const disclosureId = useId()
  const textLabelId = useId()
  const sending = useRef(false)
  const [pending, setPending] = useState<"allow" | "deny">()
  const [failed, setFailed] = useState(false)
  const observe = approval.kind === "computerObserve"
  const opensPicker = observe && !approval.target
  const command = approval.kind === "command"
  const fileChange = approval.kind === "fileChange"
  const answer = async (allow: boolean) => {
    if (sending.current) return
    sending.current = true
    setPending(allow ? "allow" : "deny")
    setFailed(false)
    try {
      await respond(allow)
    } catch {
      setFailed(true)
      setPending(undefined)
      sending.current = false
    }
  }

  return (
    <section
      aria-labelledby={headingId}
      data-slot="desktop-local-approval"
      data-kind={approval.kind}
      className="grid max-h-(--local-approval-height) min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-2.5 rounded-xl border border-divider bg-(--app-activity-surface) p-3 sm:[@media(height>42rem)]:p-4 [@media(max-height:42rem)]:gap-1.5"
    >
      <h2
        id={headingId}
        className="flex min-w-0 items-start gap-2 text-sm font-semibold wrap-anywhere"
      >
        <ShieldCheckIcon
          className="mt-0.5 size-4 shrink-0 text-link-foreground"
          aria-hidden="true"
        />
        {t(approvalTitles[approval.kind])}
      </h2>
      <div
        data-slot="desktop-local-approval-review"
        role="group"
        aria-labelledby={headingId}
        tabIndex={0}
        className="grid min-h-0 min-w-0 content-start gap-2.5 overflow-auto overscroll-contain rounded-md focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [@media(max-height:42rem)]:gap-1.5"
      >
        {command && approval.cwd && (
          <p className="text-xs wrap-anywhere text-muted-foreground">
            {approval.cwd}
          </p>
        )}
        {(command || fileChange) && (
          <pre className="rounded-md bg-muted p-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
            {command ? approval.command : approval.paths.join("\n")}
          </pre>
        )}
        {observe && (
          <p id={disclosureId} className="text-sm text-muted-foreground">
            {t("desktopWorkbench.computer.observeDisclosure")}
          </p>
        )}
        {approval.kind === "computerType" && (
          <figure aria-labelledby={textLabelId} className="grid min-w-0 gap-1">
            <figcaption id={textLabelId} className="text-xs font-medium">
              {t("desktopWorkbench.computer.inputText")}
            </figcaption>
            <pre
              data-slot="desktop-local-computer-input"
              dir="auto"
              className="rounded-md bg-muted p-2 font-mono text-sm wrap-anywhere whitespace-pre-wrap"
            >
              {approval.text}
            </pre>
          </figure>
        )}
        {"target" in approval && approval.target && (
          <p className="text-xs wrap-anywhere text-muted-foreground">
            {t("desktopWorkbench.computer.window", { window: approval.target })}
          </p>
        )}
        {"ref" in approval && (
          <p className="text-xs wrap-anywhere text-muted-foreground">
            {t("desktopWorkbench.computer.element", { ref: approval.ref })}
          </p>
        )}
      </div>
      <div className="grid gap-2">
        {failed && (
          <ErrorState message={t("desktopWorkbench.approvalFailed")} />
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            data-action="deny"
            size="sm"
            variant="outline"
            disabled={pending !== undefined}
            onClick={() => void answer(false)}
          >
            {t("desktopWorkbench.deny")}
          </Button>
          <Button
            type="button"
            data-action={opensPicker ? "select-window" : "allow-once"}
            size="sm"
            aria-describedby={observe ? disclosureId : undefined}
            disabled={pending !== undefined}
            onClick={() => void answer(true)}
          >
            {pending === "allow" && (
              <Spinner
                data-icon="inline-start"
                className="motion-reduce:animate-none"
              />
            )}
            {t(
              opensPicker
                ? "desktopComputerUse.selectAction"
                : "desktopWorkbench.allowOnce"
            )}
          </Button>
        </div>
      </div>
    </section>
  )
}
