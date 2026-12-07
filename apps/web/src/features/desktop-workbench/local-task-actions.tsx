import {
  memo,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type Ref,
} from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { TFunction } from "i18next"
import {
  ChevronDownIcon,
  FileIcon,
  MessageCircleQuestionIcon,
  ScanSearchIcon,
  ShieldCheckIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"

import { isLoginSessionCurrent, type LoginSessionBoundary } from "@/api/session"
import { ErrorState } from "@/components/feedback/page-state"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  RadioGroup,
  RadioGroupItem,
  RadioGroupOption,
} from "@/components/ui/radio-group"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"

import {
  localCodex,
  type LocalCodexApproval,
  type LocalCodexFileChange,
  type LocalCodexQuestionAnswer,
  type LocalCodexQuestionRequest,
  type LocalCodexThread,
} from "./local-codex-bridge"
import { LocalFileChangeReview, LocalUnifiedDiff } from "./local-diff"
import { localFileLabel } from "./local-file-label"
import { localTurnKey, type LocalCodexWorkbench } from "./use-local-codex"

const otherQuestionChoice = "__linksense_local_other__"
const questionOptionChoice = (index: number) => `option:${index}`
const maxQuestionAnswerBytes = 4096

export const LocalTaskFiles = memo(function LocalTaskFiles({
  thread,
  paths,
  changes,
  truncated,
  diff,
  diffTruncated,
  headingRef,
  reviewDisabled,
  reviewPending,
  onReview,
  onPreview,
  onReveal,
}: {
  thread: LocalCodexThread
  paths: readonly string[]
  changes: readonly LocalCodexFileChange[]
  truncated?: boolean
  diff?: string
  diffTruncated?: boolean
  headingRef: Ref<HTMLHeadingElement>
  reviewDisabled: boolean
  reviewPending: boolean
  onReview: () => void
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
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h2
          ref={headingRef}
          id="desktop-local-artifacts-heading"
          tabIndex={-1}
          className="w-fit rounded-sm text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
        >
          {t("desktopWorkbench.localFiles")}
        </h2>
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
      </div>
      <LocalTaskFileList
        thread={thread}
        paths={paths}
        onPreview={onPreview}
        onReveal={onReveal}
      />
      {changes.length > 0 ? (
        <LocalFileChangeReview changes={changes} truncated={truncated} />
      ) : diff ? (
        <LocalUnifiedDiff diff={diff} truncated={diffTruncated} />
      ) : null}
    </section>
  )
})

export const LocalTaskFileList = memo(function LocalTaskFileList({
  thread,
  paths,
  onPreview,
  onReveal,
}: {
  thread: LocalCodexThread
  paths: readonly string[]
  onPreview: (path: string, button: HTMLButtonElement) => void
  onReveal: (path: string) => void
}) {
  const { t } = useTranslation()
  if (paths.length === 0) return null
  return (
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
              <Button variant="ghost" size="sm" onClick={() => onReveal(path)}>
                {t("desktopWorkbench.showInFolder")}
              </Button>
            </div>
          </li>
        )
      })}
    </ul>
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
      data-slot="desktop-local-approvals"
      data-runtime-id={codex.runtimeId}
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

export function LocalTaskQuestions({
  threadId,
  threadKey,
  codex,
  login,
}: {
  threadId: string
  threadKey: readonly unknown[]
  codex: LocalCodexWorkbench
  login: LoginSessionBoundary
}) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const { inRuntime } = codex
  const questionKey = [...threadKey, "questions"] as const
  const questions = useQuery({
    queryKey: questionKey,
    queryFn: ({ signal }) =>
      inRuntime(() => localCodex.questions(threadId, signal)),
    gcTime: 0,
    retry: false,
    networkMode: "always",
  })
  const respond = async (
    request: LocalCodexQuestionRequest,
    answers: LocalCodexQuestionAnswer[]
  ) => {
    await inRuntime(() =>
      localCodex.answerQuestions(threadId, request.turnId, request.id, answers)
    )
    if (!isLoginSessionCurrent(login)) return
    await cache.cancelQueries({ queryKey: questionKey })
    if (!isLoginSessionCurrent(login)) return
    cache.setQueryData<LocalCodexQuestionRequest[]>(questionKey, (current) =>
      current?.filter(({ id }) => id !== request.id)
    )
    void cache.invalidateQueries({ queryKey: questionKey })
  }

  if (!questions.isError && !questions.data?.length) return null

  return (
    <section
      aria-label={t("conversation.userInput.title")}
      className="grid min-w-0 gap-3"
    >
      {questions.isError && (
        <ErrorState
          message={t("desktopWorkbench.questionsFailed")}
          onRetry={() => void questions.refetch()}
        />
      )}
      {questions.data?.map((request) => (
        <LocalQuestionRequest
          key={request.id}
          request={request}
          respond={(answers) => respond(request, answers)}
        />
      ))}
    </section>
  )
}

function LocalQuestionRequest({
  request,
  respond,
}: {
  request: LocalCodexQuestionRequest
  respond: (answers: LocalCodexQuestionAnswer[]) => Promise<void>
}) {
  const { t } = useTranslation()
  const formId = useId()
  const form = useRef<HTMLFormElement>(null)
  const sending = useRef(false)
  const [selections, setSelections] = useState<Record<string, string>>({})
  const [freeform, setFreeform] = useState<Record<string, string>>({})
  const [showErrors, setShowErrors] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [failed, setFailed] = useState(false)
  const answers = useMemo(
    () =>
      request.questions.flatMap((question): LocalCodexQuestionAnswer[] => {
        const options = question.options ?? []
        const selection = selections[question.id]
        const optionIndex = selection?.startsWith("option:")
          ? Number.parseInt(selection.slice("option:".length), 10)
          : -1
        const option = Number.isInteger(optionIndex)
          ? options[optionIndex]
          : undefined
        const custom = options.length === 0 || selection === otherQuestionChoice
        const value = custom ? freeform[question.id] : option?.label
        return value?.trim() &&
          new TextEncoder().encode(value).length <= maxQuestionAnswerBytes
          ? [
              {
                questionId: question.id,
                value,
                ...(custom && { custom: true }),
              },
            ]
          : []
      }),
    [freeform, request.questions, selections]
  )
  const complete = answers.length === request.questions.length

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (sending.current) return
    if (!complete) {
      setShowErrors(true)
      window.requestAnimationFrame(() =>
        form.current
          ?.querySelector<HTMLElement>(
            '[aria-invalid="true"] [role="radio"][tabindex="0"], [aria-invalid="true"][role="combobox"], input[aria-invalid="true"]'
          )
          ?.focus()
      )
      return
    }
    sending.current = true
    setSubmitting(true)
    setFailed(false)
    void respond(answers).catch(() => {
      sending.current = false
      setSubmitting(false)
      setFailed(true)
    })
  }

  return (
    <form
      ref={form}
      data-slot="desktop-local-question"
      aria-labelledby={`${formId}-title`}
      className="grid min-w-0 gap-4 rounded-xl border border-divider bg-(--app-activity-surface) p-3 sm:p-4"
      noValidate
      onSubmit={submit}
    >
      <header className="grid min-w-0 gap-1">
        <h2
          id={`${formId}-title`}
          className="flex min-w-0 items-center gap-2 text-sm font-semibold"
        >
          <MessageCircleQuestionIcon
            className="size-4 shrink-0 text-link-foreground"
            aria-hidden="true"
          />
          {t("conversation.userInput.title")}
        </h2>
        <p className="text-xs leading-5 text-muted-foreground">
          {t(
            request.isBlocking
              ? "conversation.userInput.description"
              : "conversation.userInput.asyncDescription"
          )}
        </p>
      </header>
      <FieldGroup className="gap-4">
        {request.questions.map((question, questionIndex) => {
          const options = question.options ?? []
          const selection = selections[question.id]
          const inputId = `${formId}-question-${questionIndex}`
          const legendId = `${inputId}-legend`
          const errorId = `${inputId}-error`
          const secretId = `${inputId}-secret`
          const custom =
            options.length === 0 || selection === otherQuestionChoice
          const value = custom ? (freeform[question.id] ?? "") : selection
          const tooLong =
            new TextEncoder().encode(freeform[question.id] ?? "").length >
            maxQuestionAnswerBytes
          const invalid = showErrors && (!value?.trim() || tooLong)
          const description = [
            question.isSecret && custom ? secretId : undefined,
            invalid ? errorId : undefined,
          ]
            .filter(Boolean)
            .join(" ")
          return (
            <FieldSet
              key={question.id}
              className="min-w-0 gap-2.5"
              disabled={submitting}
            >
              <FieldLegend
                id={legendId}
                required
                variant="label"
                className="mb-1.5 w-full items-start"
              >
                <span className="grid min-w-0 gap-0.5">
                  <span className="text-xs font-semibold text-muted-foreground">
                    {question.header}
                  </span>
                  <span className="text-sm leading-5 font-normal text-foreground">
                    {question.question}
                  </span>
                </span>
              </FieldLegend>
              {options.length > 0 && options.length <= 5 && (
                <RadioGroup
                  name={`${formId}-${question.id}`}
                  aria-labelledby={legendId}
                  aria-required="true"
                  aria-invalid={invalid || undefined}
                  aria-describedby={description || undefined}
                  value={selection ?? null}
                  disabled={submitting}
                  onValueChange={(value) =>
                    setSelections((current) => ({
                      ...current,
                      [question.id]: value,
                    }))
                  }
                >
                  {options.map((option, optionIndex) => {
                    const optionId = `${inputId}-option-${optionIndex}`
                    return (
                      <RadioGroupOption
                        key={`${option.label}:${optionIndex}`}
                        htmlFor={optionId}
                        className="min-w-0 grow basis-56 items-start"
                      >
                        <RadioGroupItem
                          id={optionId}
                          value={questionOptionChoice(optionIndex)}
                          className="mt-0.5"
                        />
                        <span className="grid min-w-0 gap-0.5">
                          <span className="text-sm">{option.label}</span>
                          {option.description && (
                            <span className="text-xs leading-4 text-muted-foreground">
                              {option.description}
                            </span>
                          )}
                        </span>
                      </RadioGroupOption>
                    )
                  })}
                  {question.isOther && (
                    <RadioGroupOption
                      htmlFor={`${inputId}-other`}
                      className="min-w-0 grow basis-56"
                    >
                      <RadioGroupItem
                        id={`${inputId}-other`}
                        value={otherQuestionChoice}
                      />
                      <span className="text-sm">
                        {t("conversation.userInput.other")}
                      </span>
                    </RadioGroupOption>
                  )}
                </RadioGroup>
              )}
              {options.length > 5 && (
                <Select
                  modal={false}
                  value={selection ?? null}
                  disabled={submitting}
                  onValueChange={(value) =>
                    setSelections((current) => ({
                      ...current,
                      [question.id]: value ?? "",
                    }))
                  }
                >
                  <SelectTrigger
                    id={`${inputId}-select`}
                    aria-labelledby={legendId}
                    aria-invalid={invalid || undefined}
                    aria-describedby={description || undefined}
                    className="w-full"
                  >
                    <SelectValue>
                      {selection === otherQuestionChoice
                        ? t("conversation.userInput.other")
                        : (options[
                            Number.parseInt(
                              selection?.slice("option:".length) ?? "",
                              10
                            )
                          ]?.label ??
                          t("conversation.userInput.selectPlaceholder"))}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {options.map((option, optionIndex) => (
                        <SelectItem
                          key={`${option.label}:${optionIndex}`}
                          value={questionOptionChoice(optionIndex)}
                        >
                          <span className="grid min-w-0 gap-0.5">
                            <span>{option.label}</span>
                            {option.description && (
                              <span className="text-xs leading-4 text-muted-foreground">
                                {option.description}
                              </span>
                            )}
                          </span>
                        </SelectItem>
                      ))}
                      {question.isOther && (
                        <SelectItem value={otherQuestionChoice}>
                          {t("conversation.userInput.other")}
                        </SelectItem>
                      )}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              )}
              {custom && (
                <Field
                  className="gap-1.5"
                  data-invalid={invalid || undefined}
                  data-disabled={submitting || undefined}
                >
                  <FieldLabel htmlFor={`${inputId}-answer`}>
                    {options.length > 0
                      ? t("conversation.userInput.other")
                      : t("conversation.userInput.answerPlaceholder")}
                  </FieldLabel>
                  <Input
                    id={`${inputId}-answer`}
                    name={question.id}
                    type={question.isSecret ? "password" : "text"}
                    autoComplete="off"
                    required
                    maxLength={maxQuestionAnswerBytes}
                    disabled={submitting}
                    aria-invalid={invalid || undefined}
                    aria-describedby={description || undefined}
                    value={freeform[question.id] ?? ""}
                    onChange={(event) => {
                      const value = event.currentTarget.value
                      setFreeform((current) => ({
                        ...current,
                        [question.id]: value,
                      }))
                    }}
                  />
                  {question.isSecret && (
                    <FieldDescription id={secretId} size="sm">
                      {t("conversation.userInput.secretDescription")}
                    </FieldDescription>
                  )}
                </Field>
              )}
              {invalid && (
                <FieldError id={errorId}>
                  {tooLong
                    ? t("desktopWorkbench.questionAnswerTooLong")
                    : t("conversation.userInput.requiredWaiting")}
                </FieldError>
              )}
            </FieldSet>
          )
        })}
      </FieldGroup>
      {failed && <ErrorState message={t("desktopWorkbench.questionFailed")} />}
      <div className="flex justify-end">
        <Button
          type="submit"
          size="sm"
          disabled={submitting}
          aria-busy={submitting || undefined}
        >
          {submitting && (
            <Spinner
              data-icon="inline-start"
              className="motion-reduce:animate-none"
            />
          )}
          {t(
            submitting
              ? "conversation.userInput.submitting"
              : "conversation.userInput.submit"
          )}
        </Button>
      </div>
    </form>
  )
}

const approvalTitles = {
  command: "desktopWorkbench.commandApproval",
  fileChange: "desktopWorkbench.fileApproval",
  computerObserve: "desktopWorkbench.computer.observeApproval",
  computerClick: "desktopComputerUse.approvalClickQuestion",
  computerType: "desktopComputerUse.approvalTypeQuestion",
} as const

function commandApprovalSummary(
  approval: Extract<LocalCodexApproval, { kind: "command" }>,
  t: TFunction
) {
  if (approval.reason) return approval.reason
  const action = approval.commandActions?.[0]
  if (!action) return t("desktopWorkbench.commandAction.unknown")
  switch (action.type) {
    case "read":
      return t("desktopWorkbench.commandAction.read", {
        path: action.path,
      })
    case "listFiles":
      return action.path
        ? t("desktopWorkbench.commandAction.listFiles", {
            path: action.path,
          })
        : t("desktopWorkbench.commandAction.listCurrentFolder")
    case "search":
      return t("desktopWorkbench.commandAction.search", {
        query: action.query || t("desktopWorkbench.commandAction.content"),
        path: action.path || t("desktopWorkbench.commandAction.currentFolder"),
      })
    case "unknown":
      return t("desktopWorkbench.commandAction.unknown")
  }
}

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
  const highRiskId = useId()
  const sending = useRef(false)
  const [pending, setPending] = useState<"allow" | "deny">()
  const [failed, setFailed] = useState(false)
  const [highRiskConfirmed, setHighRiskConfirmed] = useState(false)
  const observe = approval.kind === "computerObserve"
  const opensPicker = observe && !approval.target
  const command = approval.kind === "command"
  const fileChange = approval.kind === "fileChange"
  const highRisk =
    (approval.kind === "computerClick" || approval.kind === "computerType") &&
    approval.risk === "high"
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
      data-approval-id={approval.id}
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
        {command && (
          <>
            <p className="text-sm leading-relaxed">
              {commandApprovalSummary(approval, t)}
            </p>
            <Collapsible className="min-w-0 rounded-lg border border-divider bg-card">
              <CollapsibleTrigger
                render={<Button variant="ghost" size="sm" />}
                className="group flex h-8 w-full justify-start gap-2 px-2.5 text-xs font-normal text-muted-foreground"
              >
                {t("desktopWorkbench.commandDetails")}
                <ChevronDownIcon
                  className="ms-auto size-3.5 transition-transform group-data-panel-open:rotate-180 motion-reduce:transition-none"
                  aria-hidden="true"
                />
              </CollapsibleTrigger>
              <CollapsibleContent className="grid gap-2 border-t border-divider p-2.5">
                {approval.cwd && (
                  <p className="text-xs wrap-anywhere text-muted-foreground">
                    {approval.cwd}
                  </p>
                )}
                <pre className="rounded-md bg-muted p-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
                  {approval.command}
                </pre>
              </CollapsibleContent>
            </Collapsible>
          </>
        )}
        {fileChange && (approval.changes?.length ?? 0) > 0 ? (
          <LocalFileChangeReview
            changes={approval.changes ?? []}
            truncated={approval.truncated}
          />
        ) : fileChange ? (
          <pre className="rounded-md bg-muted p-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
            {approval.paths.join("\n")}
          </pre>
        ) : null}
        {command && approval.truncated && (
          <p role="status" className="text-xs text-muted-foreground">
            {t("desktopWorkbench.approvalTruncated")}
          </p>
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
        {highRisk && (
          <div className="grid gap-2 rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-sm">
            <p>{t("desktopWorkbench.computer.highRisk")}</p>
            <FieldLabel htmlFor={highRiskId} className="flex items-start gap-2">
              <Checkbox
                id={highRiskId}
                checked={highRiskConfirmed}
                onCheckedChange={setHighRiskConfirmed}
              />
              <span>{t("desktopWorkbench.computer.confirmHighRisk")}</span>
            </FieldLabel>
          </div>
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
            disabled={pending !== undefined || (highRisk && !highRiskConfirmed)}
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
