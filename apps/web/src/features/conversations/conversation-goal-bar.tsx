import { useId, useState, type FormEvent, type ReactNode } from "react"
import {
  LoaderCircleIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  TargetIcon,
  Trash2Icon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { z } from "zod"

import type { ThreadGoal } from "@/api/contracts"
import { ConfirmDialog } from "@/components/feedback/confirm-dialog"
import { FieldShell } from "@/components/forms/form-field"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  ActionTooltipContent,
  Tooltip,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  formatGoalDuration,
  projectGoalElapsedSeconds,
} from "@/features/conversations/conversation-goal-utils"
import { useGoalClockNow } from "@/features/conversations/conversation-goal-clock"
import { normalizeLanguage } from "@/i18n"
import { shouldAutoFocusOnDesktop } from "@/lib/responsive"

const tokenBudgetInput = z
  .string()
  .regex(/^\d*$/u)
  .transform((value) => (value === "" ? null : Number(value)))
  .pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable())

type GoalAction = "edit" | "pause" | "resume" | "clear" | null

type ConversationGoalBarProps = Readonly<{
  goal: ThreadGoal
  editableBudget?: boolean
  turnInProgress?: boolean
  synchronizing?: boolean
  pendingAction?: GoalAction
  onEdit: (input: { objective: string; token_budget?: number | null }) => void
  onPause: () => void
  onResume: () => void
  onClear: () => void
}>

export function ConversationGoalBar({
  goal,
  editableBudget = false,
  turnInProgress = false,
  synchronizing = false,
  pendingAction = null,
  onEdit,
  onPause,
  onResume,
  onClear,
}: ConversationGoalBarProps) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
  const numberFormatter = new Intl.NumberFormat(language)
  const objectiveId = useId()
  const budgetId = useId()
  const resumeHintId = useId()
  const [editOpen, setEditOpen] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [clearOpen, setClearOpen] = useState(false)
  const [objective, setObjective] = useState(goal.objective)
  const [budgetDraft, setBudgetDraft] = useState<string>()
  const nowMs = useGoalClockNow(goal.status === "active")
  const elapsedSeconds = projectGoalElapsedSeconds(goal, nowMs)
  const busy = pendingAction !== null
  const controlsDisabled = busy || synchronizing
  const showResume = [
    "paused",
    "blocked",
    "usageLimited",
    "budgetLimited",
  ].includes(goal.status)

  const resuming = editableBudget && showResume && pendingAction === "resume"
  const budgetExhausted =
    editableBudget &&
    goal.token_budget !== null &&
    goal.token_budget <= goal.tokens_used
  const resumeBlock = budgetExhausted
    ? "conversation.goal.budgetExhausted"
    : editableBudget && showResume && !resuming && turnInProgress
      ? "conversation.goal.resumeAfterTurn"
      : null

  const openEdit = () => {
    setObjective(goal.objective)
    setBudgetDraft(undefined)
    setEditOpen(true)
  }

  const normalizedObjective = objective.trim()
  const budgetValue = budgetDraft ?? String(goal.token_budget ?? "")
  const budget =
    editableBudget && editOpen
      ? tokenBudgetInput.safeParse(budgetValue)
      : undefined
  const budgetInvalid =
    budget &&
    (!budget.success ||
      (budget.data !== null && budget.data <= goal.tokens_used))
  const showBudgetError = budgetInvalid && budgetDraft !== undefined
  const submitEdit = (event: FormEvent) => {
    event.preventDefault()
    if (!normalizedObjective || budgetInvalid || controlsDisabled) return
    onEdit({
      objective: normalizedObjective,
      ...(budget?.success && budget.data !== goal.token_budget
        ? { token_budget: budget.data }
        : {}),
    })
    setEditOpen(false)
  }

  const goalObjective = (
    <span className="conversation-goal-objective block" title={goal.objective}>
      {goal.objective}
    </span>
  )

  return (
    <>
      <section
        className="conversation-goal-bar"
        aria-label={t("conversation.goal.regionLabel")}
        data-status={goal.status}
      >
        <div className="conversation-goal-copy">
          <TargetIcon className="conversation-goal-icon" aria-hidden="true" />
          <span className="conversation-goal-status">
            {resuming
              ? t("conversation.goal.resuming")
              : t(`conversation.goal.statusLabel.${goal.status}`)}
          </span>
          {resumeBlock ? (
            <div className="min-w-0 py-1">
              {goalObjective}
              <p
                id={resumeHintId}
                role="status"
                className="text-xs text-pretty text-muted-foreground"
              >
                {t(resumeBlock)}
              </p>
            </div>
          ) : (
            goalObjective
          )}
          {!synchronizing && (
            <Button
              type="button"
              variant="ghost"
              className="conversation-goal-elapsed"
              aria-label={t("conversation.goal.details")}
              disabled={busy}
              onClick={() => setDetailsOpen(true)}
            >
              {formatGoalDuration(elapsedSeconds)}
            </Button>
          )}
        </div>

        <div className="conversation-goal-actions">
          <GoalIconButton
            label={t("conversation.goal.edit")}
            disabled={controlsDisabled}
            pending={pendingAction === "edit"}
            onClick={openEdit}
          >
            <PencilIcon aria-hidden="true" />
          </GoalIconButton>

          {goal.status === "active" && (
            <GoalIconButton
              label={t("conversation.goal.pause")}
              disabled={controlsDisabled}
              pending={pendingAction === "pause"}
              onClick={onPause}
            >
              <PauseIcon aria-hidden="true" />
            </GoalIconButton>
          )}
          {showResume && (
            <GoalIconButton
              label={t("conversation.goal.resume")}
              describedBy={resumeBlock ? resumeHintId : undefined}
              disabled={controlsDisabled || resumeBlock !== null}
              pending={pendingAction === "resume"}
              onClick={onResume}
            >
              <PlayIcon aria-hidden="true" />
            </GoalIconButton>
          )}

          <GoalIconButton
            label={t("conversation.goal.clear")}
            disabled={controlsDisabled}
            pending={pendingAction === "clear"}
            onClick={() => setClearOpen(true)}
          >
            <Trash2Icon aria-hidden="true" />
          </GoalIconButton>
        </div>
      </section>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent closeLabel={t("common.close")}>
          <DialogHeader>
            <DialogTitle>{t("conversation.goal.editTitle")}</DialogTitle>
            <DialogDescription>
              {t(
                editableBudget && goal.status === "active"
                  ? "conversation.goal.editAndPauseDescription"
                  : "conversation.goal.editDescription"
              )}
            </DialogDescription>
          </DialogHeader>
          <form className="form-stack" onSubmit={submitEdit}>
            <Label
              required
              className="text-sm font-medium text-[var(--app-text)]"
              htmlFor={objectiveId}
            >
              {t("conversation.goal.objective")}
            </Label>
            <Textarea
              id={objectiveId}
              aria-required="true"
              value={objective}
              maxLength={4_000}
              autoFocus={!budgetExhausted && shouldAutoFocusOnDesktop()}
              onChange={(event) => setObjective(event.target.value)}
            />
            {editableBudget && (
              <FieldShell
                id={budgetId}
                label={t("conversation.goal.tokenBudget")}
                hint={
                  <span id={`${budgetId}-hint`}>
                    {t("conversation.goal.budgetHint", {
                      used: numberFormatter.format(goal.tokens_used),
                    })}
                  </span>
                }
                error={
                  showBudgetError
                    ? t("conversation.goal.invalidBudget", {
                        used: numberFormatter.format(goal.tokens_used),
                        max: numberFormatter.format(Number.MAX_SAFE_INTEGER),
                      })
                    : undefined
                }
              >
                <Input
                  id={budgetId}
                  type="text"
                  className="tabular-nums"
                  inputMode="numeric"
                  value={budgetValue}
                  aria-invalid={showBudgetError || undefined}
                  aria-describedby={`${budgetId}-${showBudgetError ? "error" : "hint"}`}
                  placeholder={t("conversation.goal.noTokenBudget")}
                  disabled={controlsDisabled}
                  autoFocus={budgetExhausted && shouldAutoFocusOnDesktop()}
                  onChange={(event) => setBudgetDraft(event.target.value)}
                />
              </FieldShell>
            )}
            <DialogFooter>
              <DialogClose
                render={
                  <Button type="button" variant="ghost" disabled={busy} />
                }
              >
                {t("common.cancel")}
              </DialogClose>
              <Button
                type="submit"
                disabled={
                  !normalizedObjective || budgetInvalid || controlsDisabled
                }
                aria-busy={pendingAction === "edit" ? true : undefined}
              >
                {pendingAction === "edit" && (
                  <LoaderCircleIcon
                    className="animate-spin"
                    aria-hidden="true"
                  />
                )}
                {t("common.save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={detailsOpen} onOpenChange={setDetailsOpen}>
        <DialogContent closeLabel={t("common.close")}>
          <DialogHeader>
            <DialogTitle>{t("conversation.goal.detailsTitle")}</DialogTitle>
            <DialogDescription>
              {t(`conversation.goal.statusDescription.${goal.status}`)}
            </DialogDescription>
          </DialogHeader>
          <dl className="conversation-goal-details">
            <GoalDetail
              label={t("conversation.goal.objective")}
              value={goal.objective}
            />
            <GoalDetail
              label={t("conversation.goal.elapsedLabel")}
              value={formatGoalDuration(elapsedSeconds)}
            />
            <GoalDetail
              label={t("conversation.goal.tokensUsed")}
              value={numberFormatter.format(goal.tokens_used)}
            />
            <GoalDetail
              label={t("conversation.goal.tokenBudget")}
              value={
                goal.token_budget === null
                  ? t("conversation.goal.noTokenBudget")
                  : numberFormatter.format(goal.token_budget)
              }
            />
          </dl>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="secondary" />}>
              {t("common.close")}
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        title={t("conversation.goal.clearTitle")}
        description={t(
          editableBudget
            ? "conversation.goal.clearManagedDescription"
            : "conversation.goal.clearDescription"
        )}
        confirmLabel={t("conversation.goal.clear")}
        destructive
        pending={pendingAction === "clear"}
        onConfirm={onClear}
      />
    </>
  )
}

function GoalIconButton({
  label,
  describedBy,
  disabled,
  pending,
  onClick,
  children,
}: Readonly<{
  label: string
  describedBy?: string
  disabled?: boolean
  pending?: boolean
  onClick: () => void
  children: ReactNode
}>) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="conversation-goal-action message-action-button"
            aria-label={label}
            aria-describedby={describedBy}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        {pending ? (
          <LoaderCircleIcon className="animate-spin" aria-hidden="true" />
        ) : (
          children
        )}
      </TooltipTrigger>
      <ActionTooltipContent>{label}</ActionTooltipContent>
    </Tooltip>
  )
}

function GoalDetail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}
