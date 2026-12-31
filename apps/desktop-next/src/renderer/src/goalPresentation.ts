import type { TFunction } from 'i18next'
import { formatWorkDuration } from './messagePresentation.ts'

export const taskGoalStatuses = [
  'active',
  'paused',
  'blocked',
  'usageLimited',
  'budgetLimited',
  'complete',
] as const

export type TaskGoalStatus = (typeof taskGoalStatuses)[number]

export interface TaskGoal {
  objective: string
  status: TaskGoalStatus
  tokenBudget: number | null
  tokensUsed: number
  timeUsedSeconds: number
  updatedAt: string | null
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function nonNegativeInteger(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

/**
 * Accept both the API's snake_case snapshot (`detail.goal`) and Codex's
 * camelCase native `thread/goal/updated` payload.
 */
export function normalizeGoal(value: unknown): TaskGoal | null {
  const goal = record(value)
  const objective = typeof goal.objective === 'string' ? goal.objective.trim() : ''
  if (!objective || objective.length > 4_000) return null
  if (typeof goal.status !== 'string' || !taskGoalStatuses.includes(goal.status as TaskGoalStatus)) {
    return null
  }
  const rawBudget = goal.tokenBudget ?? goal.token_budget
  const tokenBudget = rawBudget === null || rawBudget === undefined
    ? null
    : typeof rawBudget === 'number' && Number.isSafeInteger(rawBudget) && rawBudget >= 0
      ? rawBudget
      : null
  const rawUpdatedAt = goal.updatedAt ?? goal.updated_at
  return {
    objective,
    status: goal.status as TaskGoalStatus,
    tokenBudget,
    tokensUsed: nonNegativeInteger(goal.tokensUsed ?? goal.tokens_used),
    timeUsedSeconds: nonNegativeInteger(goal.timeUsedSeconds ?? goal.time_used_seconds),
    updatedAt: typeof rawUpdatedAt === 'string' && Number.isFinite(Date.parse(rawUpdatedAt))
      ? rawUpdatedAt
      : null,
  }
}

export function projectGoalElapsedSeconds(
  goal: Pick<TaskGoal, 'status' | 'timeUsedSeconds' | 'updatedAt'>,
  nowMs: number,
): number {
  const reported = Math.max(0, Math.floor(goal.timeUsedSeconds))
  if (goal.status !== 'active' || !goal.updatedAt) return reported
  const updatedAtMs = Date.parse(goal.updatedAt)
  if (!Number.isFinite(updatedAtMs) || nowMs <= updatedAtMs) return reported
  return reported + Math.floor((nowMs - updatedAtMs) / 1_000)
}

export function formatGoalDuration(seconds: number, t: TFunction): string {
  return formatWorkDuration(Math.max(0, Math.floor(seconds)) * 1_000, t)
}

export function formatGoalTokens(
  used: number,
  budget: number | null,
  language: string | undefined,
  t: TFunction,
): string {
  const formatter = new Intl.NumberFormat(language)
  return budget === null
    ? t('chat.goal.tokens', { used: formatter.format(used) })
    : t('chat.goal.tokensBudget', {
        used: formatter.format(used),
        budget: formatter.format(budget),
      })
}