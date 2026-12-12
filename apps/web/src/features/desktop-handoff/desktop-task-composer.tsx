import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  desktopHandoffFollowupSchema,
  type DesktopHandoffReceipt,
} from "@linksense/shared"
import { useCallback, useEffect, useId, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"

import { ApiError } from "@/api/client"
import { isLoginSessionCurrent, type LoginSessionBoundary } from "@/api/session"
import { waitForSseReconnectDelay } from "@/api/sse-reconnect-delay"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { createRandomUuid } from "@/lib/random-uuid"
import {
  desktopTaskKeys,
  readDesktopReceipt,
  readDesktopTask,
  sendDesktopFollowup,
} from "./desktop-task-api"

const maximumLength =
  desktopHandoffFollowupSchema.shape.text.maxLength ?? 32_000
const receiptWaitMs = 60_000

type Attempt = {
  requestId: string
  deadline: number
  status:
    "posting" | "pending" | "verify" | "retry" | "rejected" | "unconfirmed"
}

type Draft = {
  text: string
  attempt?: Attempt
  received?: boolean
}

const emptyDraft: Draft = { text: "" }

export function DesktopTaskComposer({
  accountId,
  taskId,
  loginSessionBoundary,
  blockedReason,
  allowDraftWhileBlocked = false,
}: {
  accountId: string
  taskId: string
  loginSessionBoundary: LoginSessionBoundary
  blockedReason?: string
  allowDraftWhileBlocked?: boolean
}) {
  const { t } = useTranslation()
  const formId = useId()
  const queryClient = useQueryClient()
  const draftKey = useMemo(
    () => [...desktopTaskKeys.draft(accountId, taskId), loginSessionBoundary],
    [accountId, loginSessionBoundary, taskId]
  )
  const { data: draft = emptyDraft } = useQuery<Draft>({
    queryKey: draftKey,
    queryFn: skipToken,
    gcTime: 20 * 60_000,
  })
  const { attempt, text } = draft
  const [checking, setChecking] = useState(false)

  const updateDraft = useCallback(
    (update: (previous: Draft) => Draft) => {
      if (!isLoginSessionCurrent(loginSessionBoundary)) return
      queryClient.setQueryData<Draft>(draftKey, (previous) =>
        update(previous ?? emptyDraft)
      )
    },
    [draftKey, loginSessionBoundary, queryClient]
  )

  const setAttemptStatus = useCallback(
    (requestId: string, status: Attempt["status"]) => {
      updateDraft((previous) =>
        previous.attempt?.requestId === requestId
          ? { ...previous, attempt: { ...previous.attempt, status } }
          : previous
      )
    },
    [updateDraft]
  )

  const applyReceipt = useCallback(
    (requestId: string, receipt: DesktopHandoffReceipt) => {
      if (
        receipt.request_id !== requestId ||
        !isLoginSessionCurrent(loginSessionBoundary)
      )
        return

      if (receipt.status === "accepted") {
        updateDraft((previous) =>
          previous.attempt?.requestId === requestId
            ? { text: "", received: true }
            : previous
        )
        void queryClient.invalidateQueries(
          { queryKey: desktopTaskKeys.detail(accountId, taskId) },
          { cancelRefetch: false }
        )
      } else {
        setAttemptStatus(requestId, receipt.status)
      }
    },
    [
      accountId,
      loginSessionBoundary,
      queryClient,
      setAttemptStatus,
      taskId,
      updateDraft,
    ]
  )

  const pendingAttempt = attempt?.status === "pending" ? attempt : undefined
  useEffect(() => {
    if (!pendingAttempt) return
    const { requestId, deadline } = pendingAttempt
    const controller = new AbortController()
    const { signal } = controller
    async function poll() {
      while (!signal.aborted && performance.now() < deadline) {
        await waitForSseReconnectDelay(1_200, signal)
        if (signal.aborted) return
        try {
          const receipt = await readDesktopReceipt(
            taskId,
            requestId,
            loginSessionBoundary,
            signal
          )
          if (
            receipt.request_id === requestId &&
            receipt.status !== "pending"
          ) {
            if (!signal.aborted) applyReceipt(requestId, receipt)
            return
          }
        } catch (error) {
          if (
            error instanceof ApiError &&
            [401, 403, 404].includes(error.status)
          ) {
            break
          }
        }
      }
      if (!signal.aborted) setAttemptStatus(requestId, "verify")
    }
    void poll()
    return () => controller.abort()
  }, [
    applyReceipt,
    loginSessionBoundary,
    pendingAttempt,
    setAttemptStatus,
    taskId,
  ])

  async function send() {
    if (blockedReason || !isLoginSessionCurrent(loginSessionBoundary)) return
    const current = queryClient.getQueryData<Draft>(draftKey) ?? emptyDraft
    if (
      !current.text.trim() ||
      (current.attempt &&
        !["rejected", "retry"].includes(current.attempt.status))
    )
      return

    const requestId =
      current.attempt?.status === "retry"
        ? current.attempt.requestId
        : createRandomUuid()
    updateDraft(() => ({
      text: current.text,
      attempt: {
        requestId,
        deadline: performance.now() + receiptWaitMs,
        status: "posting",
      },
    }))
    try {
      const receipt = await sendDesktopFollowup(
        taskId,
        requestId,
        current.text,
        loginSessionBoundary
      )
      if (receipt.request_id !== requestId) {
        setAttemptStatus(requestId, "verify")
      } else {
        applyReceipt(requestId, receipt)
      }
    } catch (error) {
      const rejected =
        error instanceof ApiError &&
        (error.status === 400 || error.status === 403 || error.status === 404)
      setAttemptStatus(requestId, rejected ? "rejected" : "verify")
      if (
        error instanceof ApiError &&
        error.status >= 400 &&
        error.status < 500
      ) {
        void queryClient.invalidateQueries(
          { queryKey: desktopTaskKeys.detail(accountId, taskId) },
          { cancelRefetch: false }
        )
      }
    }
  }

  async function checkDelivery() {
    if (!attempt || checking || !isLoginSessionCurrent(loginSessionBoundary))
      return
    const { requestId } = attempt
    setChecking(true)
    try {
      const receipt = await readDesktopReceipt(
        taskId,
        requestId,
        loginSessionBoundary,
        AbortSignal.timeout(10_000)
      )
      if (receipt.request_id !== requestId) {
        setAttemptStatus(requestId, "verify")
      } else if (receipt.status === "pending") {
        updateDraft((previous) =>
          previous.attempt?.requestId === requestId
            ? {
                ...previous,
                attempt: {
                  requestId,
                  deadline: performance.now() + receiptWaitMs,
                  status: "pending",
                },
              }
            : previous
        )
      } else {
        applyReceipt(requestId, receipt)
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        try {
          // The receipt endpoint also hides sessions that the caller cannot read.
          await readDesktopTask(taskId, AbortSignal.timeout(10_000))
          setAttemptStatus(requestId, "retry")
        } catch {
          setAttemptStatus(requestId, "verify")
        }
      } else {
        setAttemptStatus(requestId, "verify")
      }
    } finally {
      setChecking(false)
    }
  }

  const canSend =
    !blockedReason &&
    (!attempt || attempt.status === "rejected" || attempt.status === "retry")
  const canEdit =
    (!blockedReason || allowDraftWhileBlocked) &&
    (!attempt || attempt.status === "rejected")
  const deliveryCopy =
    attempt?.status === "posting" || attempt?.status === "pending"
      ? "awaiting"
      : (attempt?.status ?? (draft.received ? "received" : undefined))

  return (
    <form
      className="grid gap-2 border-t border-border pt-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (canSend) void send()
      }}
    >
      <div
        className="grid min-h-5 gap-1 text-sm text-muted-foreground"
        role="status"
      >
        {blockedReason && <p>{blockedReason}</p>}
        {deliveryCopy && <p>{t(`desktopHandoff.${deliveryCopy}`)}</p>}
      </div>
      <Label
        className={canEdit ? "sr-only" : "text-sm font-medium"}
        htmlFor={formId}
      >
        {t("desktopHandoff.followup")}
      </Label>
      <Textarea
        id={formId}
        className="max-h-36 min-h-16 overflow-y-auto read-only:opacity-75"
        value={text}
        maxLength={maximumLength}
        placeholder={canEdit ? t("desktopHandoff.placeholder") : undefined}
        readOnly={!canEdit}
        onChange={(event) => {
          if (!canEdit) return
          const value = event.target.value
          updateDraft(() => ({ text: value }))
        }}
      />
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground tabular-nums">
          {t("desktopHandoff.count", {
            count: text.length,
            limit: maximumLength,
          })}
        </span>
        <div className="flex flex-wrap justify-end gap-2">
          {attempt?.status === "verify" && (
            <Button
              type="button"
              variant="outline"
              disabled={checking}
              onClick={() => void checkDelivery()}
            >
              {t("desktopHandoff.checkDelivery")}
            </Button>
          )}
          {attempt?.status === "unconfirmed" && (
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                updateDraft((previous) => ({ text: previous.text }))
              }
            >
              {t("desktopHandoff.clearAttempt")}
            </Button>
          )}
          <Button type="submit" disabled={!canSend || !text.trim()}>
            {t("desktopHandoff.send")}
          </Button>
        </div>
      </div>
    </form>
  )
}
