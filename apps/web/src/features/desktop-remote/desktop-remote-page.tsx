import { useRef, useState, type FormEvent } from "react"
import {
  DESKTOP_REMOTE_PROMPT_MAX_BYTES,
  desktopRemoteCommandInputSchema,
  desktopRemoteStatusSchema,
  type DesktopRemoteCommand,
} from "@linksense/shared"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowUpIcon,
  MonitorIcon,
  RefreshCwIcon,
  SquareIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"

import { ApiError, apiRequest } from "@/api/client"
import { isLoginSessionCurrent, type LoginSessionBoundary } from "@/api/session"
import { useAuth } from "@/app/auth-state"
import { ErrorState, LoadingState } from "@/components/feedback/page-state"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { useDesktopModelPreference } from "@/features/desktop-workbench/use-desktop-model-preference"
import { useWorkbenchLogin } from "@/features/desktop-workbench/workbench-session"
import { createRandomUuid } from "@/lib/random-uuid"
import { cn } from "@/lib/utils"

import { desktopRemotePath } from "./paths"

type Submission = {
  id: string
  connectionId: string
  kind: DesktopRemoteCommand["kind"]
  uncertain: boolean
}

const remoteRequestTimeoutMs = 8_000

async function withRemoteRequestDeadline<T>(
  request: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal
): Promise<T> {
  parent?.throwIfAborted()
  const controller = new AbortController()
  const abort = () => controller.abort(parent?.reason)
  parent?.addEventListener("abort", abort, { once: true })
  const timeout = setTimeout(() => controller.abort(), remoteRequestTimeoutMs)
  try {
    return await request(controller.signal)
  } finally {
    clearTimeout(timeout)
    parent?.removeEventListener("abort", abort)
  }
}

function pending(status: string | undefined) {
  return status === "pending" || status === "processing"
}

export default function DesktopRemotePage() {
  const { user } = useAuth()
  const login = useWorkbenchLogin()
  return user ? (
    <RemoteTasks key={`${user.id}:${login}`} userId={user.id} login={login} />
  ) : null
}

function RemoteTasks({
  userId,
  login,
}: {
  userId: string
  login: LoginSessionBoundary
}) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const queryKey = ["desktop-remote", "connection", userId, login] as const
  const status = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      withRemoteRequestDeadline(
        (requestSignal) =>
          apiRequest(`${desktopRemotePath}/connection`, {
            schema: desktopRemoteStatusSchema,
            signal: requestSignal,
            loginSessionBoundary: login,
          }),
        signal
      ),
    retry: false,
    staleTime: 0,
    refetchInterval: (query) => {
      const current = query.state.data
      if (query.state.status !== "success" || !current?.connection) return false
      return pending(current.request?.status) ||
        current.task?.status === "running" ||
        current.task?.status === "waiting"
        ? 2_000
        : 8_000
    },
  })
  const current = status.isSuccess && !status.isPaused ? status.data : undefined
  const connection = current?.connection
  const task = current?.task
  const request = current?.request
  const activeTask = task?.status === "running" || task?.status === "waiting"
  const preference = useDesktopModelPreference(
    userId,
    login,
    Boolean(connection)
  )
  const modelOptions =
    preference.data?.models.filter((model) => model.enabled) ?? []
  const [selectedModel, setSelectedModel] = useState<string>()
  const model =
    modelOptions.find(({ id }) => id === selectedModel) ??
    modelOptions.find(({ id }) => id === preference.data?.selected_model) ??
    modelOptions.find(({ id }) => id === preference.data?.default_model)
  const [draft, setDraft] = useState("")
  const [submission, setSubmission] = useState<Submission>()
  const [checkedRequest, setCheckedRequest] =
    useState<Pick<Submission, "id" | "connectionId">>()
  const [refused, setRefused] = useState(false)
  const sendingRef = useRef(false)
  const [sending, setSending] = useState(false)
  const matchingRequest =
    submission &&
    request?.id === submission.id &&
    connection?.id === submission.connectionId
      ? request.status
      : undefined
  if (submission && matchingRequest === "accepted") {
    if (submission.kind !== "stop") setDraft("")
    setSubmission(undefined)
  } else if (submission && matchingRequest === "failed") {
    setSubmission(undefined)
    setRefused(true)
  }
  const uncheckedRequest =
    connection &&
    request?.status === "unknown" &&
    (request.id !== checkedRequest?.id ||
      connection.id !== checkedRequest.connectionId)
      ? { id: request.id, connectionId: connection.id }
      : undefined
  const uncertain =
    !sending &&
    Boolean(
      uncheckedRequest ||
      (submission &&
        matchingRequest === undefined &&
        (submission.uncertain || current !== undefined))
    )
  const busy =
    sending ||
    pending(request?.status) ||
    submission !== undefined ||
    uncheckedRequest !== undefined
  const oversized =
    new TextEncoder().encode(draft).length > DESKTOP_REMOTE_PROMPT_MAX_BYTES
  const canSend = Boolean(
    connection &&
    status.isSuccess &&
    !busy &&
    model &&
    preference.isSuccess &&
    draft.trim() &&
    !oversized &&
    !activeTask
  )
  const canStop = Boolean(
    connection && status.isSuccess && activeTask && task?.turn_id && !busy
  )

  async function submit(kind: DesktopRemoteCommand["kind"]) {
    if (!connection || sendingRef.current || !isLoginSessionCurrent(login))
      return
    if (kind === "stop" ? !canStop : !canSend) return
    let id: string
    try {
      id = createRandomUuid()
    } catch {
      setRefused(true)
      return
    }
    const effort =
      model?.id === preference.data?.selected_model
        ? preference.data?.selected_reasoning_effort
        : model?.default_reasoning_effort
    const input = desktopRemoteCommandInputSchema.safeParse({
      connection_id: connection.id,
      command:
        kind === "stop"
          ? { kind, id, thread_id: task?.thread_id, turn_id: task?.turn_id }
          : {
              kind,
              id,
              model: model?.id,
              prompt: draft.trim(),
              ...(effort ? { effort } : {}),
              ...(kind === "continue" ? { thread_id: task?.thread_id } : {}),
            },
    })
    if (!input.success) {
      setRefused(true)
      return
    }
    sendingRef.current = true
    const next = { id, kind, connectionId: connection.id, uncertain: false }
    setRefused(false)
    setSubmission(next)
    setSending(true)
    try {
      await cache.cancelQueries({ queryKey, exact: true })
      const response = await withRemoteRequestDeadline((signal) =>
        apiRequest(`${desktopRemotePath}/commands`, {
          method: "POST",
          body: input.data,
          schema: desktopRemoteStatusSchema,
          loginSessionBoundary: login,
          signal,
        })
      )
      if (isLoginSessionCurrent(login)) {
        cache.setQueryData(queryKey, response)
      }
    } catch (error) {
      if (!isLoginSessionCurrent(login)) return
      if (
        error instanceof ApiError &&
        [400, 403, 404, 409, 413, 422].includes(error.status)
      ) {
        setSubmission(undefined)
        setRefused(true)
      } else {
        setSubmission({ ...next, uncertain: true })
      }
    } finally {
      sendingRef.current = false
      setSending(false)
      if (isLoginSessionCurrent(login))
        void cache.invalidateQueries({ queryKey, exact: true })
    }
  }

  function submitPrompt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void submit(task ? "continue" : "start")
  }

  return (
    <section
      data-slot="desktop-remote-web"
      className="h-full overflow-y-auto overscroll-contain"
    >
      <div className="mx-auto w-full max-w-2xl px-4 pt-14 pb-8 sm:px-6 sm:pt-12">
        <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-48 space-y-1.5">
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
              {t("desktopRemote.title")}
            </h1>
            <p className="text-sm text-muted-foreground">
              {t("desktopRemote.webDescription")}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            className="min-h-11 max-w-full"
            disabled={status.isFetching || sending}
            focusableWhenDisabled
            aria-busy={status.isFetching || undefined}
            onClick={() => void status.refetch({ cancelRefetch: false })}
          >
            <RefreshCwIcon
              aria-hidden="true"
              data-icon="inline-start"
              className={cn(status.isFetching && "motion-safe:animate-spin")}
            />
            {t("desktopRemote.checkConnection")}
          </Button>
        </header>
        {status.isPending && !status.isPaused && <LoadingState />}
        {(status.isError || status.isPaused) && (
          <ErrorState message={t("desktopRemote.unavailable")} />
        )}
        {current && !connection && (
          <div className="flex items-start gap-3 rounded-xl border border-border bg-card p-4 sm:p-5">
            <MonitorIcon
              className="mt-0.5 size-5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <div className="min-w-0 space-y-1">
              <h2 className="text-sm font-medium">
                {t("desktopRemote.disconnected")}
              </h2>
              <p className="text-sm text-muted-foreground">
                {t("desktopRemote.webSetup")}
              </p>
            </div>
          </div>
        )}
        {connection && (
          <div className="grid min-w-0 gap-4">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4 sm:p-5">
              <div className="flex min-w-0 items-start gap-3">
                <MonitorIcon
                  className="mt-0.5 size-5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <div className="text-sm font-medium wrap-anywhere">
                    {connection.folder_name}
                  </div>
                  <div
                    role="status"
                    className="mt-1 text-sm text-muted-foreground"
                  >
                    {task
                      ? t(`desktopRemote.task.${task.status}`)
                      : t("desktopRemote.noTask")}
                  </div>
                </div>
              </div>
              <Badge variant="secondary">
                {t("desktopRemote.status.connected")}
              </Badge>
            </div>
            {task?.status === "waiting" && (
              <p className="text-sm text-muted-foreground">
                {t("desktopRemote.localApproval")}
              </p>
            )}
            {activeTask ? (
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled={!canStop}
                  onClick={() => void submit("stop")}
                >
                  <SquareIcon data-icon="inline-start" aria-hidden="true" />
                  {t("desktopRemote.stop")}
                </Button>
              </div>
            ) : (
              <form
                onSubmit={submitPrompt}
                className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4 sm:p-5"
              >
                <div className="grid gap-1.5">
                  <Label htmlFor="desktop-remote-prompt">
                    {t("desktopRemote.prompt")}
                  </Label>
                  <Textarea
                    id="desktop-remote-prompt"
                    value={draft}
                    readOnly={busy}
                    aria-invalid={oversized || undefined}
                    aria-describedby={
                      oversized ? "desktop-remote-prompt-error" : undefined
                    }
                    onChange={(event) => setDraft(event.target.value)}
                    placeholder={t("desktopRemote.promptPlaceholder")}
                    className="min-h-24 resize-y text-base sm:text-sm"
                  />
                  {oversized && (
                    <p
                      id="desktop-remote-prompt-error"
                      className="text-sm text-destructive-text"
                    >
                      {t("desktopRemote.tooLong")}
                    </p>
                  )}
                </div>
                {preference.isError && (
                  <ErrorState
                    message={t("desktopRemote.modelsFailed")}
                    onRetry={() => void preference.refetch()}
                  />
                )}
                {preference.isSuccess && modelOptions.length === 0 && (
                  <p role="status" className="text-sm text-muted-foreground">
                    {t("desktopRemote.modelUnavailable")}
                  </p>
                )}
                <div className="grid min-w-0 gap-3 sm:flex sm:flex-wrap sm:items-end sm:justify-between">
                  {modelOptions.length > 0 && (
                    <div className="grid min-w-0 gap-1.5 sm:max-w-64">
                      <Label htmlFor="desktop-remote-model">
                        {t("conversation.model")}
                      </Label>
                      <Select
                        value={model?.id ?? null}
                        items={modelOptions.map(({ id, display_name }) => ({
                          value: id,
                          label: display_name,
                        }))}
                        onValueChange={(value) =>
                          setSelectedModel(value ?? undefined)
                        }
                        disabled={busy}
                      >
                        <SelectTrigger
                          id="desktop-remote-model"
                          className="min-h-11 w-full"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {modelOptions.map((option) => (
                            <SelectItem key={option.id} value={option.id}>
                              {option.display_name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  <div className="ml-auto flex min-w-0 flex-wrap justify-end gap-2">
                    {task && (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 max-w-full"
                        disabled={!canSend}
                        onClick={() => void submit("start")}
                      >
                        {t("desktopRemote.start")}
                      </Button>
                    )}
                    <Button
                      type="submit"
                      className="min-h-11 max-w-full"
                      disabled={!canSend}
                    >
                      <ArrowUpIcon
                        data-icon="inline-start"
                        aria-hidden="true"
                      />
                      {t(
                        task ? "desktopRemote.continue" : "desktopRemote.start"
                      )}
                    </Button>
                  </div>
                </div>
              </form>
            )}
          </div>
        )}
        {busy && !uncertain && (
          <p role="status" className="mt-3 text-sm text-muted-foreground">
            {t("desktopRemote.pending")}
          </p>
        )}
        {refused && (
          <p role="alert" className="mt-3 text-sm text-destructive-text">
            {t("desktopRemote.refused")}
          </p>
        )}
        {uncertain && (
          <div className="mt-3 grid justify-items-start gap-2 rounded-xl border border-border bg-card p-4">
            <p role="alert" className="text-sm">
              {t("desktopRemote.uncertain")}
            </p>
            <Button
              variant="outline"
              className="min-h-11 max-w-full"
              onClick={() => {
                if (uncheckedRequest) setCheckedRequest(uncheckedRequest)
                setSubmission(undefined)
              }}
            >
              {t("desktopRemote.unlock")}
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}
