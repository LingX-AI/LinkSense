import { createRandomUuid } from "@/lib/random-uuid"
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type ReactNode,
  type SetStateAction,
} from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ChevronDownIcon,
  Edit3Icon,
  ExternalLinkIcon,
  MoreHorizontalIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { Link, useLocation, useSearchParams } from "react-router-dom"
import { z } from "zod"
import type { TFunction } from "i18next"

import { apiRequest } from "@/api/client"
import {
  isWorkspaceUiDemoEnabled,
  workspaceUiDemoQueryKey,
} from "@/features/ui-demo/workspace-ui-demo-mode"
import {
  automationCreateInputSchema,
  automationListSchema,
  automationPinnedConversationListSchema,
  automationRunNowResultSchema,
  automationSchema,
  modelPreferenceSchema,
  type Automation,
  type AutomationCreateInput,
  type AutomationRunNowResult,
  type AutomationSchedule,
  type ModelPreference,
  type ReasoningEffort,
} from "@/api/contracts"
import { getErrorMessage } from "@/api/error-message"
import { ConfirmDialog } from "@/components/feedback/confirm-dialog"
import { notify } from "@/components/feedback/notification"
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from "@/components/feedback/page-state"
import { StatusBanner } from "@/components/feedback/status-banner"
import { DatePicker } from "@/components/forms/date-picker"
import { FieldShell } from "@/components/forms/form-field"
import { TimePicker } from "@/components/forms/time-picker"
import { PageLayout } from "@/components/shell/page-layout"
import dailyBriefIcon from "@/assets/automations/figma-daily-brief.svg"
import weeklyReviewIcon from "@/assets/automations/figma-weekly-review.svg"
import followUpIcon from "@/assets/automations/figma-follow-up.svg"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { normalizeLanguage, type SupportedLanguage } from "@/i18n"
import { readUrlEnum, updateUrlSearchParams } from "@/lib/url-search-params"
import { formatDateTime, formatRelativeDate } from "@/i18n/date"
import { cn } from "@/lib/utils"

type AutomationForm = {
  notificationTarget: AutomationNotificationTarget | null
  title: string
  instruction: string
  stopCondition: string
  maxRuns: string
  freshTask: boolean
  targetMode: "existing_task" | "new_task"
  conversationId: string
  frequency: AutomationSchedule["frequency"]
  interval: string
  minute: string
  time: string
  weekdays: string[]
  dayOfMonth: string
  monthOfYear: string
  timeZone: string
  expiresEnabled: boolean
  expiresOn: string
  modelPreferenceEnabled: boolean
  modelId: string
  reasoningEffort: ReasoningEffort
}

type AutomationFilter = "all" | Automation["status"]

type AutomationTemplateId = "dailyBrief" | "weeklyReview" | "followUpMonitor"

type AutomationEditorState =
  { mode: "create" } | { mode: "edit"; automation: Automation }

type AutomationRunNowVariables = {
  automation: Automation
  requestId: string
}

type AutomationListData = z.infer<typeof automationListSchema>
type AutomationPinnedTaskListData = z.infer<
  typeof automationPinnedConversationListSchema
>

const emptySchema = z.unknown()
const automationEditorFormId = "automation-editor-form"
const automationActionButtonClassName =
  "text-[length:var(--app-font-13)] font-normal hover:border-input-hover hover:bg-accent active:border-ring active:bg-primary/15"
const automationFilterValues = ["all", "active", "paused"] as const
const frequencyValues = ["hourly", "daily", "weekly", "monthly"] as const
const weekdayValues = ["1", "2", "3", "4", "5", "6", "7"] as const
const dayValues = Array.from({ length: 31 }, (_, index) => String(index + 1))
const monthValues = [
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "10",
  "11",
  "12",
] as const
const automationTemplates = [
  {
    id: "dailyBrief",
    icon: dailyBriefIcon,
    time: "08:00",
    weekdays: ["1", "2", "3", "4", "5"],
  },
  {
    id: "weeklyReview",
    icon: weeklyReviewIcon,
    time: "16:00",
    weekdays: ["5"],
  },
  {
    id: "followUpMonitor",
    icon: followUpIcon,
    time: "09:00",
    weekdays: ["1", "2", "3", "4", "5"],
  },
] as const satisfies ReadonlyArray<{
  id: AutomationTemplateId
  icon: string
  time: string
  weekdays: readonly (typeof weekdayValues)[number][]
}>

function automationRunNowNotificationId(automationId: string) {
  return `automation-run-now-${automationId}`
}

export function AutomationPage() {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
  const queryClient = useQueryClient()
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const selectedAutomationId = searchParams.get("automation")
  const selectedAutomationActions = useRef<HTMLButtonElement>(null)
  const [editor, setEditor] = useState<AutomationEditorState | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Automation | null>(null)
  const [form, setForm] = useState<AutomationForm>(createDefaultForm)
  const [formError, setFormError] = useState<string | null>(null)
  const [pageError, setPageError] = useState<string | null>(null)
  const filter = readUrlEnum(
    searchParams,
    "status",
    automationFilterValues,
    "all"
  )
  const setFilter = (value: AutomationFilter) => {
    setSearchParams(
      (current) =>
        updateUrlSearchParams(current, {
          status: value === "all" ? null : value,
          automation: null,
        }),
      { replace: true }
    )
  }
  const editing = editor?.mode === "edit" ? editor.automation : null

  const automationsQuery = useQuery({
    queryKey: ["automations", ...workspaceUiDemoQueryKey()],
    queryFn: ({ signal }) =>
      apiRequest("/automations", { schema: automationListSchema, signal }),
  })
  const pinnedTasksQuery = useQuery({
    queryKey: ["automations", "pinned-tasks", ...workspaceUiDemoQueryKey()],
    enabled: Boolean(editor),
    queryFn: ({ signal }) =>
      apiRequest("/automations/pinned-tasks", {
        schema: automationPinnedConversationListSchema,
        signal,
      }),
  })
  const modelPreferenceQuery = useQuery({
    queryKey: ["me", "model-preference", "automation-editor"],
    queryFn: ({ signal }) =>
      apiRequest("/me/model-preference", {
        schema: modelPreferenceSchema,
        signal,
      }),
    enabled: Boolean(editor),
    retry: false,
  })

  const frequencyItems = useMemo(
    () =>
      frequencyValues.map((value) => ({
        value,
        label: t(`automation.frequency.${value}`),
      })),
    [t]
  )
  const taskItems = useMemo(
    () =>
      (pinnedTasksQuery.data?.items ?? []).map((task) => ({
        value: task.id,
        label: task.title,
      })),
    [pinnedTasksQuery.data?.items]
  )
  const monthItems = useMemo(
    () =>
      monthValues.map((value) => ({
        value,
        label: t("automation.monthOption", { month: Number(value) }),
      })),
    [t]
  )
  const weekdayItems = useMemo(
    () =>
      weekdayValues.map((value) => ({
        value,
        label: t(`automation.weekday.${value}`),
      })),
    [t]
  )
  const dayItems = useMemo(
    () =>
      dayValues.map((value) => ({
        value,
        label: t("automation.dayOption", { day: Number(value) }),
      })),
    [t]
  )
  const automationsByFilter = useMemo(() => {
    const items = automationsQuery.data?.items ?? []
    return {
      all: items,
      active: items.filter((automation) => automation.status === "active"),
      paused: items.filter((automation) => automation.status === "paused"),
    } satisfies Record<AutomationFilter, Automation[]>
  }, [automationsQuery.data?.items])
  const automationInView = automationsByFilter[filter].some(
    (automation) => automation.id === selectedAutomationId
  )
  useEffect(() => {
    if (!automationInView || editor) return
    const frame = requestAnimationFrame(() =>
      selectedAutomationActions.current?.focus()
    )
    return () => cancelAnimationFrame(frame)
  }, [automationInView, editor, location.key])

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["automations"] }),
      queryClient.invalidateQueries({ queryKey: ["conversations"] }),
    ])
  }

  const saveMutation = useMutation({
    mutationFn: (input: AutomationCreateInput) =>
      apiRequest(editing ? `/automations/${editing.id}` : "/automations", {
        method: editing ? "PATCH" : "POST",
        body: input,
        schema: automationSchema,
      }),
    onSuccess: (savedAutomation, input) => {
      queryClient.setQueryData<AutomationListData>(
        ["automations"],
        (current) => ({
          items: [
            savedAutomation,
            ...(current?.items ?? []).filter(
              (automation) => automation.id !== savedAutomation.id
            ),
          ],
        })
      )
      if (input.target.mode === "new_task") {
        queryClient.setQueryData<AutomationPinnedTaskListData>(
          ["automations", "pinned-tasks"],
          (current) =>
            current
              ? {
                  items: [
                    savedAutomation.conversation,
                    ...current.items.filter(
                      (task) => task.id !== savedAutomation.conversation.id
                    ),
                  ],
                }
              : current
        )
        void queryClient.invalidateQueries({
          queryKey: ["conversations", "sidebar"],
          exact: true,
        })
      }
      setEditor(null)
      setForm(createDefaultForm())
      setFormError(null)
      setPageError(null)
    },
    onError: (error) => setFormError(getErrorMessage(error, t)),
  })

  const statusMutation = useMutation({
    mutationFn: (automation: Automation) =>
      apiRequest(`/automations/${automation.id}`, {
        method: "PATCH",
        body: {
          status: automation.status === "active" ? "paused" : "active",
        },
        schema: automationSchema,
      }),
    onSuccess: async () => {
      setPageError(null)
      await invalidate()
    },
    onError: (error) => setPageError(getErrorMessage(error, t)),
  })

  const runNowMutation = useMutation<
    AutomationRunNowResult,
    Error,
    AutomationRunNowVariables
  >({
    mutationFn: ({ automation, requestId }) =>
      apiRequest(`/automations/${automation.id}/run`, {
        method: "POST",
        body: { request_id: requestId },
        schema: automationRunNowResultSchema,
      }),
    onMutate: ({ automation }) => {
      setPageError(null)
      notify.loading(
        t("automation.runNowLoading", { name: automation.title }),
        {
          id: automationRunNowNotificationId(automation.id),
        }
      )
    },
    onSuccess: async (
      result: AutomationRunNowResult,
      { automation }: AutomationRunNowVariables
    ) => {
      notify.success(
        t(
          result.status === "queued"
            ? "automation.runNowQueued"
            : "automation.runNowStarted",
          { name: automation.title }
        ),
        { id: automationRunNowNotificationId(automation.id) }
      )
      await invalidate()
    },
    onError: (error, { automation }) => {
      const message = getErrorMessage(error, t)
      setPageError(message)
      notify.error(message, {
        id: automationRunNowNotificationId(automation.id),
      })
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (automation: Automation) =>
      apiRequest(`/automations/${automation.id}`, {
        method: "DELETE",
        schema: emptySchema,
      }),
    onSuccess: async () => {
      setDeleteTarget(null)
      setPageError(null)
      await invalidate()
    },
    onError: (error) => setPageError(getErrorMessage(error, t)),
  })

  const openCreate = (templateId?: AutomationTemplateId) => {
    setForm(
      templateId ? createFormFromTemplate(templateId, t) : createDefaultForm()
    )
    setFormError(null)
    setEditor({ mode: "create" })
  }

  const openEdit = (automation: Automation) => {
    setForm(formFromAutomation(automation, modelPreferenceQuery.data ?? null))
    setFormError(null)
    setEditor({ mode: "edit", automation })
  }

  const closeEditor = () => {
    setEditor(null)
    setForm(createDefaultForm())
    setFormError(null)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (saveMutation.isPending) return
    const parsed = automationCreateInputSchema.safeParse(
      automationInputFromForm(form)
    )
    if (!parsed.success) {
      setFormError(t("automation.validation"))
      return
    }
    saveMutation.mutate(parsed.data)
  }

  return (
    <>
      {editor && (
        <AutomationEditorPane
          mode={editor.mode}
          formError={formError}
          pending={saveMutation.isPending}
          onClose={closeEditor}
          onSubmit={submit}
          t={t}
        >
          <AutomationFormFields
            form={form}
            setForm={setForm}
            frequencyItems={frequencyItems}
            taskItems={taskItems}
            monthItems={monthItems}
            weekdayItems={weekdayItems}
            dayItems={dayItems}
            pinnedTasksLoading={pinnedTasksQuery.isLoading}
            modelPreference={modelPreferenceQuery.data ?? null}
            modelPreferenceLoading={
              modelPreferenceQuery.isLoading || modelPreferenceQuery.isFetching
            }
            t={t}
          />
        </AutomationEditorPane>
      )}
      <PageLayout
        variant="workspace"
        title={t("automation.title")}
        description={t("automation.description")}
        actions={
          <Button type="button" onClick={() => openCreate()}>
            <PlusIcon data-icon="inline-start" aria-hidden="true" />
            {t("automation.create")}
          </Button>
        }
      >
        <div
          className="min-w-0"
          data-slot="automation-list"
          data-testid="automation-workspace"
        >
          {pageError && (
            <StatusBanner variant="error">{pageError}</StatusBanner>
          )}
          {automationsQuery.isLoading && <LoadingState variant="workspace" />}
          {automationsQuery.isError && (
            <ErrorState
              variant="workspace"
              message={getErrorMessage(automationsQuery.error, t)}
              onRetry={() => void automationsQuery.refetch()}
            />
          )}
          {(automationsQuery.data?.items.length ?? 0) > 0 && (
            <Tabs
              value={filter}
              onValueChange={(value) => {
                if (isAutomationFilter(value)) setFilter(value)
              }}
              className="gap-4"
            >
              <TabsList aria-label={t("automation.filterLabel")}>
                {automationFilterValues.map((value) => (
                  <TabsTrigger key={value} value={value}>
                    {t(`automation.filter.${value}`)}
                  </TabsTrigger>
                ))}
              </TabsList>

              {automationFilterValues.map((value) => (
                <TabsContent key={value} value={value}>
                  {automationsByFilter[value].length === 0 ? (
                    <EmptyState
                      title={t("automation.filteredEmpty", {
                        filter: t(`automation.filter.${value}`),
                      })}
                    />
                  ) : (
                    <Table
                      aria-label={t("automation.title")}
                      className="min-w-200 table-fixed [&_td]:border-b [&_td]:border-divider [&_td]:after:hidden [&_th]:border-b [&_th]:border-divider [&_th]:after:hidden"
                    >
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-[31%] px-3">
                            {t("automation.name")}
                          </TableHead>
                          <TableHead className="w-[18%] px-3">
                            {t("automation.repeat")}
                          </TableHead>
                          <TableHead className="w-[21%] px-3">
                            {t("automation.nextRun")}
                          </TableHead>
                          <TableHead className="w-[13%] px-3">
                            {t("common.status")}
                          </TableHead>
                          <TableHead className="w-44 px-3">
                            {t("common.actions")}
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {automationsByFilter[value].map((automation) => {
                          const isActive = automation.status === "active"
                          const selected =
                            automation.id === selectedAutomationId
                          const nextRun =
                            isActive && automation.next_run_at
                              ? formatRelativeDate(
                                  automation.next_run_at,
                                  language
                                )
                              : null
                          const lastRunFailure =
                            automation.last_run_status === "failed"
                              ? t(
                                  automation.last_error_code ===
                                    "AUTOMATION_EMPTY_RESULT"
                                    ? "automation.lastRunEmptyResult"
                                    : "automation.lastRunFailed"
                                )
                              : null

                          return (
                            <TableRow
                              key={automation.id}
                              data-state={selected ? "selected" : undefined}
                            >
                              <TableCell className="h-14 px-3 py-2.5 whitespace-normal">
                                <h2
                                  className="truncate text-sm font-medium"
                                  title={automation.title}
                                >
                                  {automation.title}
                                </h2>
                                {lastRunFailure && (
                                  <p className="mt-1 text-xs text-destructive">
                                    {lastRunFailure}
                                  </p>
                                )}
                                {automation.monitoring &&
                                  (automation.monitoring.max_runs ||
                                    automation.monitoring.stop_condition ||
                                    automation.monitoring.context_mode ===
                                      "fresh_task") && (
                                    <p className="mt-1 text-xs text-muted-foreground">
                                      {t("monitoring.count", {
                                        count:
                                          automation.monitoring
                                            .automatic_run_count,
                                      })}
                                      {automation.monitoring.stop_reason && (
                                        <>
                                          {" "}
                                          ·{" "}
                                          {t(
                                            `monitoring.${automation.monitoring.stop_reason}`
                                          )}
                                        </>
                                      )}
                                    </p>
                                  )}
                              </TableCell>
                              <TableCell className="px-3 py-2.5 whitespace-normal text-muted-foreground">
                                {formatSchedule(automation.schedule, t)}
                              </TableCell>
                              <TableCell
                                className="px-3 py-2.5 whitespace-normal text-muted-foreground"
                                title={
                                  nextRun
                                    ? formatOptionalDate(
                                        automation.next_run_at,
                                        language,
                                        t
                                      )
                                    : undefined
                                }
                              >
                                {nextRun
                                  ? t("automation.nextRunRelative", {
                                      relative: nextRun,
                                    })
                                  : "—"}
                              </TableCell>
                              <TableCell className="px-3 py-2.5">
                                <Tooltip>
                                  <TooltipTrigger
                                    render={
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className={cn(
                                          "h-auto px-0 py-1 font-normal hover:bg-transparent",
                                          isActive
                                            ? "text-link-foreground"
                                            : "text-muted-foreground"
                                        )}
                                        disabled={statusMutation.isPending}
                                        aria-label={t(
                                          isActive
                                            ? "automation.pauseNamed"
                                            : "automation.resumeNamed",
                                          { name: automation.title }
                                        )}
                                        onClick={() =>
                                          statusMutation.mutate(automation)
                                        }
                                      />
                                    }
                                  >
                                    {t(
                                      `automation.status.${automation.status}`
                                    )}
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    {t(
                                      isActive
                                        ? "automation.pause"
                                        : "automation.resume"
                                    )}
                                  </TooltipContent>
                                </Tooltip>
                              </TableCell>
                              <TableCell className="px-3 py-2.5">
                                <div className="flex items-center justify-between gap-2">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className={automationActionButtonClassName}
                                    disabled={
                                      isActive
                                        ? runNowMutation.isPending
                                        : statusMutation.isPending
                                    }
                                    onClick={() => {
                                      if (isActive) {
                                        runNowMutation.mutate({
                                          automation,
                                          requestId: createRandomUuid(),
                                        })
                                      } else {
                                        statusMutation.mutate(automation)
                                      }
                                    }}
                                  >
                                    {t(
                                      isActive
                                        ? "automation.runNow"
                                        : "automation.resume"
                                    )}
                                  </Button>
                                  <DropdownMenu>
                                    <DropdownMenuTrigger
                                      render={
                                        <Button
                                          ref={
                                            selected
                                              ? selectedAutomationActions
                                              : undefined
                                          }
                                          type="button"
                                          variant="ghost"
                                          size="icon-sm"
                                          className="rounded-md hover:bg-(--app-sidebar-action-hover) focus-visible:bg-(--app-sidebar-action-hover) active:bg-primary/15 aria-expanded:bg-(--app-sidebar-action-hover) data-popup-open:bg-(--app-sidebar-action-hover)"
                                          aria-label={t(
                                            "automation.moreActionsNamed",
                                            {
                                              name: automation.title,
                                            }
                                          )}
                                        />
                                      }
                                    >
                                      <MoreHorizontalIcon aria-hidden="true" />
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent
                                      align="end"
                                      className="min-w-44"
                                    >
                                      <DropdownMenuGroup>
                                        <DropdownMenuItem
                                          disabled={
                                            runNowMutation.isPending ||
                                            isWorkspaceUiDemoEnabled()
                                          }
                                          onClick={() =>
                                            runNowMutation.mutate({
                                              automation,
                                              requestId: createRandomUuid(),
                                            })
                                          }
                                        >
                                          <PlayIcon aria-hidden="true" />
                                          {t("automation.runNow")}
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                          disabled={isWorkspaceUiDemoEnabled()}
                                          render={
                                            <Link
                                              to={`/conversations/${automation.monitoring?.last_run_conversation_id ?? automation.conversation.id}`}
                                            />
                                          }
                                        >
                                          <ExternalLinkIcon aria-hidden="true" />
                                          {t("automation.openTask")}
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                          onClick={() => openEdit(automation)}
                                        >
                                          <Edit3Icon aria-hidden="true" />
                                          {t("common.edit")}
                                        </DropdownMenuItem>
                                      </DropdownMenuGroup>
                                      <DropdownMenuSeparator />
                                      <DropdownMenuGroup>
                                        <DropdownMenuItem
                                          variant="destructive"
                                          onClick={() =>
                                            setDeleteTarget(automation)
                                          }
                                        >
                                          <Trash2Icon aria-hidden="true" />
                                          {t("common.delete")}
                                        </DropdownMenuItem>
                                      </DropdownMenuGroup>
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                </div>
                              </TableCell>
                            </TableRow>
                          )
                        })}
                      </TableBody>
                    </Table>
                  )}
                </TabsContent>
              ))}
            </Tabs>
          )}

          <AutomationSuggestions
            onSelect={(templateId) => openCreate(templateId)}
            t={t}
          />
        </div>

        <ConfirmDialog
          variant="workspace"
          open={Boolean(deleteTarget)}
          onOpenChange={(open) => !open && setDeleteTarget(null)}
          title={t("automation.deleteTitle")}
          description={t("automation.deleteDescription", {
            name: deleteTarget?.title ?? "",
          })}
          confirmLabel={t("common.delete")}
          destructive
          pending={deleteMutation.isPending}
          onConfirm={() => {
            if (deleteTarget) deleteMutation.mutate(deleteTarget)
          }}
        />
      </PageLayout>
    </>
  )
}

function AutomationSuggestions({
  onSelect,
  t,
}: {
  onSelect: (templateId: AutomationTemplateId) => void
  t: TFunction
}) {
  return (
    <section
      className="@container mt-8 flex w-full flex-col gap-3"
      aria-labelledby="automation-suggestions-title"
    >
      <h2
        id="automation-suggestions-title"
        className="text-base font-medium text-heading"
      >
        {t("automation.suggestions.title")}
      </h2>
      <ul className="flex flex-col">
        {automationTemplates.map((template) => {
          const title = t(`automation.suggestions.${template.id}.title`)
          const scheduleId = `automation-template-${template.id}-schedule`
          const descriptionId = `automation-template-${template.id}-description`

          return (
            <li
              key={template.id}
              className="relative grid min-w-0 grid-cols-[2.25rem_minmax(0,1fr)] items-start gap-x-4 gap-y-3 border-b border-divider px-4 py-3 transition-colors last:border-b-0 focus-within:bg-(--app-hover-subtle) hover:bg-(--app-hover-subtle) @min-[32rem]:grid-cols-[2.25rem_minmax(0,1fr)_auto] @min-[32rem]:items-center"
            >
              <img
                src={template.icon}
                alt=""
                width="36"
                height="36"
                className="size-9 shrink-0 rounded-[9px] object-contain"
                aria-hidden="true"
              />
              <div className="flex min-w-0 flex-col gap-1.5">
                <div className="flex min-w-0 flex-col items-start gap-y-1 @min-[28rem]:flex-row @min-[28rem]:flex-wrap @min-[28rem]:items-center @min-[28rem]:gap-x-3">
                  <h3 className="text-sm leading-5 font-medium text-foreground">
                    {title}
                  </h3>
                  <span className="inline-flex items-center gap-3">
                    <span
                      className="hidden h-3.5 w-px shrink-0 bg-border @min-[28rem]:block"
                      aria-hidden="true"
                    />
                    <span
                      id={scheduleId}
                      className="text-sm leading-5 text-muted-foreground tabular-nums"
                    >
                      {t(`automation.suggestions.${template.id}.schedule`)}
                    </span>
                  </span>
                </div>
                <p
                  id={descriptionId}
                  className="text-sm leading-[var(--app-line-22)] text-muted-foreground"
                >
                  {t(`automation.suggestions.${template.id}.description`)}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={cn(
                  "col-start-2 max-w-full shrink-0 justify-self-start @min-[32rem]:col-auto @min-[32rem]:justify-self-end",
                  automationActionButtonClassName
                )}
                aria-label={t("automation.suggestions.useTemplateNamed", {
                  name: title,
                })}
                aria-describedby={`${scheduleId} ${descriptionId}`}
                onClick={() => onSelect(template.id)}
              >
                {t("automation.suggestions.useTemplate")}
              </Button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function AutomationEditorPane({
  mode,
  formError,
  pending,
  onClose,
  onSubmit,
  t,
  children,
}: {
  mode: AutomationEditorState["mode"]
  formError: string | null
  pending: boolean
  onClose: () => void
  onSubmit: (event: FormEvent) => void
  t: TFunction
  children: ReactNode
}) {
  const creating = mode === "create"

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
    >
      <DialogContent
        variant="workspace"
        showCloseButton={false}
        initialFocus={() => document.getElementById("automation-title")}
        className="automation-editor-pane top-4 right-4 bottom-4 left-auto flex w-[calc(100%-2rem)] max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-160"
        data-mode={mode}
      >
        <header className="flex shrink-0 items-start justify-between gap-4 p-6">
          <div className="min-w-0">
            <DialogTitle
              id="automation-editor-panel-title"
              className="text-lg leading-[var(--app-line-26)] font-medium"
            >
              {t(creating ? "automation.createTitle" : "automation.editTitle")}
            </DialogTitle>
            <DialogDescription className="mt-2 text-sm leading-[var(--app-line-22)] text-muted-foreground">
              {t("automation.editorDescription")}
            </DialogDescription>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("common.close")}
            onClick={onClose}
            disabled={pending}
          >
            <XIcon aria-hidden="true" />
          </Button>
        </header>
        <Separator />
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5">
          {formError && (
            <StatusBanner variant="error">{formError}</StatusBanner>
          )}
          <form
            id={automationEditorFormId}
            className="min-w-0"
            onSubmit={onSubmit}
          >
            {children}
          </form>
        </div>
        <Separator />
        <footer className="flex shrink-0 justify-end gap-3 p-6">
          <Button
            type="button"
            variant="ghost"
            onClick={onClose}
            disabled={pending}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            form={automationEditorFormId}
            disabled={pending}
            aria-busy={pending || undefined}
          >
            {pending && <Spinner data-icon="inline-start" />}
            {t(creating ? "common.create" : "common.save")}
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  )
}

function AutomationFormFields({
  form,
  setForm,
  frequencyItems,
  taskItems,
  monthItems,
  weekdayItems,
  dayItems,
  pinnedTasksLoading,
  modelPreference,
  modelPreferenceLoading,
  t,
}: {
  form: AutomationForm
  setForm: Dispatch<SetStateAction<AutomationForm>>
  frequencyItems: Array<{
    value: AutomationSchedule["frequency"]
    label: string
  }>
  taskItems: Array<{ value: string; label: string }>
  monthItems: Array<{ value: string; label: string }>
  weekdayItems: Array<{ value: string; label: string }>
  dayItems: Array<{ value: string; label: string }>
  pinnedTasksLoading: boolean
  modelPreference: ModelPreference | null
  modelPreferenceLoading: boolean
  t: TFunction
}) {
  function updateForm<Key extends keyof AutomationForm>(
    key: Key,
    value: AutomationForm[Key]
  ) {
    setForm((current) => ({ ...current, [key]: value }))
  }

  return (
    <FieldGroup className="gap-5">
      <FieldShell id="automation-title" label={t("automation.name")} required>
        <Input
          id="automation-title"
          value={form.title}
          maxLength={160}
          autoComplete="off"
          required
          onChange={(event) => updateForm("title", event.target.value)}
        />
      </FieldShell>

      <FieldShell
        id="automation-instruction"
        required
        label={t("automation.instruction")}
        hint={t("automation.instructionHint")}
      >
        <Textarea
          id="automation-instruction"
          value={form.instruction}
          className="max-h-80 min-h-25 overflow-y-auto p-3"
          required
          onChange={(event) => updateForm("instruction", event.target.value)}
        />
      </FieldShell>

      <Field className="gap-2">
        <FieldLabel required>{t("automation.runIn")}</FieldLabel>
        <Tabs
          value={form.targetMode}
          onValueChange={(value) => {
            if (value === "existing_task" || value === "new_task") {
              updateForm("targetMode", value)
            }
          }}
        >
          <TabsList aria-label={t("automation.runIn")}>
            <TabsTrigger value="existing_task">
              {t("automation.existingTask")}
            </TabsTrigger>
            <TabsTrigger value="new_task">
              {t("automation.newTask")}
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <FieldDescription>
          {t(
            form.targetMode === "new_task"
              ? "automation.newTaskHint"
              : "automation.existingTaskHint"
          )}
        </FieldDescription>
      </Field>

      {form.targetMode === "existing_task" && (
        <FieldShell
          id="automation-task"
          required
          label={t("automation.task")}
          hint={
            taskItems.length === 0 && !pinnedTasksLoading
              ? t("automation.noPinnedTasks")
              : undefined
          }
        >
          <Select
            items={taskItems}
            value={form.conversationId || null}
            onValueChange={(value) => updateForm("conversationId", value ?? "")}
          >
            <SelectTrigger
              id="automation-task"
              className="w-full"
              aria-required="true"
            >
              <SelectValue placeholder={t("automation.selectTask")} />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {taskItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </FieldShell>
      )}

      <fieldset className="flex min-w-0 flex-col gap-5">
        <legend className="mb-3 text-base leading-6 font-medium">
          {t("monitoring.title")}
        </legend>
        <FieldShell
          id="automation-stop-condition"
          label={t("monitoring.stopCondition")}
          hint={t("monitoring.stopHint")}
        >
          <Textarea
            id="automation-stop-condition"
            name="stop_condition"
            maxLength={500}
            value={form.stopCondition}
            onChange={(event) =>
              updateForm("stopCondition", event.target.value)
            }
          />
        </FieldShell>
        <FieldShell
          id="automation-max-runs"
          label={t("monitoring.maxRuns")}
          hint={t("monitoring.maxHint")}
        >
          <Input
            id="automation-max-runs"
            name="max_runs"
            type="number"
            min={1}
            max={10_000}
            step={1}
            value={form.maxRuns}
            onChange={(event) => updateForm("maxRuns", event.target.value)}
          />
        </FieldShell>
        <div className="flex items-start gap-3">
          <Checkbox
            id="automation-fresh-task"
            checked={form.freshTask}
            onCheckedChange={(checked) =>
              updateForm("freshTask", checked === true)
            }
          />
          <div className="space-y-1">
            <Label
              htmlFor="automation-fresh-task"
              className="text-sm font-medium"
            >
              {t("monitoring.freshTask")}
            </Label>
            <p className="text-xs text-muted-foreground">
              {t("monitoring.freshHint")}
            </p>
          </div>
        </div>
      </fieldset>

      <AutomationNotificationField
        value={form.notificationTarget}
        onChange={(value) => updateForm("notificationTarget", value)}
      />
      <div className="min-w-0">
        <FieldGroup className="gap-5">
          <FieldShell
            id="automation-frequency"
            label={t("automation.repeat")}
            required
          >
            <Select
              items={frequencyItems}
              value={form.frequency}
              onValueChange={(value) => {
                if (isFrequency(value)) updateForm("frequency", value)
              }}
            >
              <SelectTrigger
                id="automation-frequency"
                className="w-full"
                aria-required="true"
              >
                <SelectValue>
                  {t(`automation.frequency.${form.frequency}`)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {frequencyItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </FieldShell>

          {form.frequency === "hourly" && (
            <FieldShell
              id="automation-minute"
              required
              label={t("automation.minuteOfHour")}
              hint={t("automation.minuteOfHourHint")}
            >
              <Input
                id="automation-minute"
                type="number"
                min={0}
                max={59}
                inputMode="numeric"
                value={form.minute}
                required
                onChange={(event) => updateForm("minute", event.target.value)}
              />
            </FieldShell>
          )}

          {form.frequency === "weekly" && (
            <FieldShell
              id="automation-weekday"
              required
              label={t("automation.weekdays")}
            >
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      id="automation-weekday"
                      type="button"
                      variant="input"
                      className="w-full justify-between text-left"
                      aria-label={t("automation.weekdays")}
                    />
                  }
                >
                  <span className="min-w-0 flex-1 truncate">
                    {weekdayItems
                      .filter((item) => form.weekdays.includes(item.value))
                      .map((item) => item.label)
                      .join(t("automation.weekdaySeparator"))}
                  </span>
                  <ChevronDownIcon data-icon="inline-end" aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuGroup>
                    {weekdayItems.map((item) => {
                      const checked = form.weekdays.includes(item.value)
                      return (
                        <DropdownMenuCheckboxItem
                          key={item.value}
                          checked={checked}
                          disabled={checked && form.weekdays.length === 1}
                          onCheckedChange={(nextChecked) => {
                            const selected = new Set(form.weekdays)
                            if (nextChecked) selected.add(item.value)
                            else selected.delete(item.value)
                            updateForm(
                              "weekdays",
                              weekdayItems
                                .filter((option) => selected.has(option.value))
                                .map((option) => option.value)
                                .filter(isWeekdayValue)
                            )
                          }}
                        >
                          {item.label}
                        </DropdownMenuCheckboxItem>
                      )
                    })}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </FieldShell>
          )}

          {form.frequency === "monthly" && (
            <FieldShell
              id="automation-day-of-month"
              required
              label={t("automation.dayOfMonth")}
              hint={t("automation.invalidMonthDayHint")}
            >
              <Select
                items={dayItems}
                value={form.dayOfMonth}
                onValueChange={(value) =>
                  updateForm("dayOfMonth", value ?? "1")
                }
              >
                <SelectTrigger
                  id="automation-day-of-month"
                  className="w-full"
                  aria-required="true"
                >
                  <SelectValue>
                    {t("automation.dayOption", {
                      day: Number(form.dayOfMonth),
                    })}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {dayItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </FieldShell>
          )}

          {form.frequency === "yearly" && (
            <div className="grid gap-4 sm:grid-cols-2">
              <FieldShell
                id="automation-month-of-year"
                required
                label={t("automation.monthOfYear")}
              >
                <Select
                  items={monthItems}
                  value={form.monthOfYear}
                  onValueChange={(value) =>
                    updateForm("monthOfYear", value ?? "1")
                  }
                >
                  <SelectTrigger
                    id="automation-month-of-year"
                    aria-required="true"
                    className="w-full"
                  >
                    <SelectValue>
                      {t("automation.monthOption", {
                        month: Number(form.monthOfYear),
                      })}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {monthItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </FieldShell>
              <FieldShell
                id="automation-year-day"
                required
                label={t("automation.dayOfMonth")}
              >
                <Select
                  items={dayItems}
                  value={form.dayOfMonth}
                  onValueChange={(value) =>
                    updateForm("dayOfMonth", value ?? "1")
                  }
                >
                  <SelectTrigger
                    id="automation-year-day"
                    className="w-full"
                    aria-required="true"
                  >
                    <SelectValue>
                      {t("automation.dayOption", {
                        day: Number(form.dayOfMonth),
                      })}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {dayItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </FieldShell>
            </div>
          )}

          {form.frequency !== "hourly" && (
            <Field className="form-field gap-1.5">
              <FieldLabel
                id="automation-time-label"
                className="form-label"
                required
              >
                {t("automation.time")}
              </FieldLabel>
              <TimePicker
                id="automation-time"
                value={form.time}
                labelledBy="automation-time-label"
                hourLabel={t("automation.hour")}
                minuteLabel={t("automation.minute")}
                onValueChange={(value) => updateForm("time", value)}
              />
            </Field>
          )}

          <FieldDescription>
            {t("automation.timeZone", { timeZone: form.timeZone })}
          </FieldDescription>
        </FieldGroup>
      </div>

      <Field className="gap-3">
        <FieldLabel
          htmlFor="automation-expires-enabled"
          className="flex cursor-pointer items-start gap-3"
        >
          <Checkbox
            id="automation-expires-enabled"
            className="mt-0.5"
            checked={form.expiresEnabled}
            onCheckedChange={(checked) => {
              const enabled = checked === true
              setForm((current) => ({
                ...current,
                expiresEnabled: enabled,
                expiresOn: enabled ? current.expiresOn : "",
              }))
            }}
          />
          <span className="min-w-0">
            <span className="block text-sm font-medium">
              {t("automation.expiresEnabled")}
            </span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              {t("automation.expiresEnabledHint")}
            </span>
          </span>
        </FieldLabel>

        {form.expiresEnabled && (
          <FieldShell
            id="automation-expires-on"
            required
            label={t("automation.expiresOn")}
          >
            <DatePicker
              id="automation-expires-on"
              value={form.expiresOn}
              placeholder={t("automation.expiresOnPlaceholder")}
              clearLabel={t("automation.clearExpiresOn")}
              clearable={false}
              onValueChange={(value) => updateForm("expiresOn", value)}
            />
          </FieldShell>
        )}
      </Field>

      <Field className="gap-3">
        <FieldLabel
          htmlFor="automation-model-override-enabled"
          className="flex cursor-pointer items-start gap-3"
        >
          <Checkbox
            id="automation-model-override-enabled"
            className="mt-0.5"
            checked={form.modelPreferenceEnabled}
            onCheckedChange={(checked) => {
              const enabled = checked === true
              setForm((current) => {
                if (!enabled) {
                  return {
                    ...current,
                    modelPreferenceEnabled: false,
                    modelId: "",
                    reasoningEffort: resolveDefaultReasoningEffort(
                      current.modelId,
                      modelPreference
                    ),
                  }
                }
                const fallbackModelId =
                  current.modelId || modelPreference?.selected_model || ""
                return {
                  ...current,
                  modelPreferenceEnabled: true,
                  modelId: fallbackModelId,
                  reasoningEffort: resolveDefaultReasoningEffort(
                    fallbackModelId,
                    modelPreference
                  ),
                }
              })
            }}
          />
          <span className="min-w-0">
            <span className="block text-sm font-medium">
              {t("automation.modelOverride")}
            </span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              {t("automation.modelOverrideHint")}
            </span>
          </span>
        </FieldLabel>

        {form.modelPreferenceEnabled && (
          <AutomationModelPreferenceFields
            form={form}
            setForm={setForm}
            modelPreference={modelPreference}
            modelPreferenceLoading={modelPreferenceLoading}
            t={t}
          />
        )}
      </Field>
    </FieldGroup>
  )
}

function AutomationModelPreferenceFields({
  form,
  setForm,
  modelPreference,
  modelPreferenceLoading,
  t,
}: {
  form: AutomationForm
  setForm: Dispatch<SetStateAction<AutomationForm>>
  modelPreference: ModelPreference | null
  modelPreferenceLoading: boolean
  t: TFunction
}) {
  if (
    !modelPreferenceLoading &&
    (!modelPreference ||
      !modelPreference.configured ||
      modelPreference.models.length === 0)
  ) {
    return (
      <FieldDescription>
        {t("automation.modelOverrideUnavailable")}
      </FieldDescription>
    )
  }
  const availableModels = modelPreference?.models ?? []
  const selectedModel = availableModels.find(
    (model) => model.id === form.modelId
  )
  const supportedEfforts = selectedModel?.supported_reasoning_efforts ?? []
  const effortItems: Array<{ value: ReasoningEffort; label: string }> =
    supportedEfforts.map((effort) => ({
      value: effort,
      label: t(`reasoningEffort.${effort}`),
    }))

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <FieldShell
        id="automation-model-id"
        required
        label={t("automation.modelLabel")}
        hint={
          modelPreferenceLoading
            ? t("automation.modelOverrideLoading")
            : undefined
        }
      >
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                id="automation-model-id"
                type="button"
                variant="input"
                className="w-full justify-between text-left"
                aria-label={t("automation.modelLabel")}
                disabled={
                  modelPreferenceLoading || availableModels.length === 0
                }
              />
            }
          >
            <span className="min-w-0 flex-1 truncate">
              {selectedModel?.display_name ?? t("automation.modelNotSelected")}
            </span>
            <ChevronDownIcon data-icon="inline-end" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="min-w-48"
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel>
                {t("automation.modelLabel")}
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={form.modelId}
                onValueChange={(value) => {
                  setForm((current) => ({
                    ...current,
                    modelId: value,
                    reasoningEffort: resolveDefaultReasoningEffort(
                      value,
                      modelPreference
                    ),
                  }))
                }}
              >
                {availableModels.map((model) => (
                  <DropdownMenuRadioItem
                    key={model.id}
                    value={model.id}
                    closeOnClick={false}
                    className="min-h-9 text-sm"
                  >
                    <span className="max-w-[min(20rem,calc(100vw-5rem))] truncate">
                      {model.display_name}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </FieldShell>

      <FieldShell
        id="automation-reasoning-effort"
        required
        label={t("automation.reasoningEffortLabel")}
      >
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                id="automation-reasoning-effort"
                type="button"
                variant="input"
                className="w-full justify-between text-left"
                aria-label={t("automation.reasoningEffortLabel")}
                disabled={effortItems.length === 0}
              />
            }
          >
            <span className="min-w-0 flex-1 truncate">
              {form.reasoningEffort
                ? t(`reasoningEffort.${form.reasoningEffort}`)
                : t("automation.reasoningEffortNotSelected")}
            </span>
            <ChevronDownIcon data-icon="inline-end" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="min-w-36"
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel>
                {t("automation.reasoningEffortLabel")}
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={form.reasoningEffort}
                onValueChange={(value) =>
                  setForm((current) => ({
                    ...current,
                    reasoningEffort: value as ReasoningEffort,
                  }))
                }
              >
                {effortItems.map((item) => (
                  <DropdownMenuRadioItem
                    key={item.value}
                    value={item.value}
                    closeOnClick={false}
                    className="min-h-9 text-sm"
                  >
                    {item.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </FieldShell>
    </div>
  )
}

function resolveDefaultReasoningEffort(
  modelId: string,
  preference: ModelPreference | null
): ReasoningEffort {
  if (!preference || !modelId) {
    return "medium"
  }
  const model = preference.models.find((candidate) => candidate.id === modelId)
  return model?.default_reasoning_effort ?? "medium"
}

function createDefaultForm(): AutomationForm {
  return {
    notificationTarget: null,
    title: "",
    instruction: "",
    stopCondition: "",
    maxRuns: "",
    freshTask: false,
    targetMode: "existing_task",
    conversationId: "",
    frequency: "daily",
    interval: "1",
    minute: "0",
    time: "09:00",
    weekdays: ["1"],
    dayOfMonth: "1",
    monthOfYear: "1",
    timeZone: detectedTimeZone(),
    expiresEnabled: false,
    expiresOn: "",
    modelPreferenceEnabled: false,
    modelId: "",
    reasoningEffort: "medium",
  }
}

function createFormFromTemplate(
  templateId: AutomationTemplateId,
  t: TFunction
): AutomationForm {
  const template = automationTemplates.find(
    (candidate) => candidate.id === templateId
  )
  if (!template) return createDefaultForm()

  return {
    ...createDefaultForm(),
    title: t(`automation.suggestions.${template.id}.title`),
    instruction: t(`automation.suggestions.${template.id}.instruction`),
    targetMode: "new_task",
    frequency: "weekly",
    time: template.time,
    weekdays: [...template.weekdays],
  }
}

function formFromAutomation(
  automation: Automation,
  modelPreference: ModelPreference | null
): AutomationForm {
  const form = createDefaultForm()
  form.notificationTarget = automation.notification_target ?? null
  const schedule = automation.schedule
  form.title = automation.title
  form.instruction = automation.instruction
  form.stopCondition = automation.monitoring?.stop_condition ?? ""
  form.maxRuns = automation.monitoring?.max_runs?.toString() ?? ""
  form.freshTask = automation.monitoring?.context_mode === "fresh_task"
  form.targetMode = "existing_task"
  form.conversationId = automation.conversation.id
  form.frequency = schedule.frequency
  form.interval = String(schedule.interval)
  form.timeZone = schedule.time_zone
  form.expiresEnabled = automation.expires_on !== null
  form.expiresOn = automation.expires_on ?? ""
  if (schedule.frequency === "hourly") {
    form.minute = String(schedule.minute)
  } else {
    form.time = schedule.time
  }
  if (schedule.frequency === "weekly") {
    form.weekdays = schedule.weekdays.map(String)
  }
  if (schedule.frequency === "monthly" || schedule.frequency === "yearly") {
    form.dayOfMonth = String(schedule.day_of_month)
  }
  if (schedule.frequency === "yearly") {
    form.monthOfYear = String(schedule.month_of_year)
  }
  if (automation.model_preference) {
    form.modelPreferenceEnabled = true
    form.modelId = automation.model_preference.model_id
    form.reasoningEffort = automation.model_preference.reasoning_effort
  } else if (
    modelPreference?.configured &&
    modelPreference.selected_model &&
    modelPreference.selected_reasoning_effort
  ) {
    form.modelId = modelPreference.selected_model
    form.reasoningEffort = modelPreference.selected_reasoning_effort
  }
  return form
}

function automationInputFromForm(form: AutomationForm): unknown {
  const scheduleBase = {
    frequency: form.frequency,
    interval: Number(form.interval),
    time_zone: form.timeZone,
  }
  const schedule =
    form.frequency === "hourly"
      ? { ...scheduleBase, frequency: "hourly", minute: Number(form.minute) }
      : form.frequency === "weekly"
        ? {
            ...scheduleBase,
            frequency: "weekly",
            weekdays: form.weekdays.map(Number),
            time: form.time,
          }
        : form.frequency === "monthly"
          ? {
              ...scheduleBase,
              frequency: "monthly",
              day_of_month: Number(form.dayOfMonth),
              time: form.time,
            }
          : form.frequency === "yearly"
            ? {
                ...scheduleBase,
                frequency: "yearly",
                month_of_year: Number(form.monthOfYear),
                day_of_month: Number(form.dayOfMonth),
                time: form.time,
              }
            : { ...scheduleBase, frequency: "daily", time: form.time }
  return {
    title: form.title,
    notification_target: form.notificationTarget,
    instruction: form.instruction,
    monitoring: {
      stop_condition: form.stopCondition.trim() || null,
      max_runs: form.maxRuns.trim() ? Number(form.maxRuns) : null,
      context_mode: form.freshTask ? "fresh_task" : "reuse_task",
    },
    target:
      form.targetMode === "new_task"
        ? { mode: "new_task" }
        : {
            mode: "existing_task",
            conversation_id: form.conversationId,
          },
    schedule,
    expires_on: form.expiresEnabled ? form.expiresOn : null,
    model_preference: form.modelPreferenceEnabled
      ? {
          model_id: form.modelId,
          reasoning_effort: form.reasoningEffort,
        }
      : null,
  }
}

function formatSchedule(schedule: AutomationSchedule, t: TFunction): string {
  const interval = schedule.interval
  switch (schedule.frequency) {
    case "hourly":
      return t("automation.schedule.hourly", {
        interval,
        minute: schedule.minute,
      })
    case "daily":
      return t("automation.schedule.daily", { interval, time: schedule.time })
    case "weekly":
      return t("automation.schedule.weekly", {
        interval,
        time: schedule.time,
        weekdays: schedule.weekdays
          .map((weekday) => t(`automation.weekday.${weekday}`))
          .join(t("automation.weekdaySeparator")),
      })
    case "monthly":
      return t("automation.schedule.monthly", {
        interval,
        day: schedule.day_of_month,
        time: schedule.time,
      })
    case "yearly":
      return t("automation.schedule.yearly", {
        interval,
        month: schedule.month_of_year,
        day: schedule.day_of_month,
        time: schedule.time,
      })
  }
}

function formatOptionalDate(
  value: string | null,
  language: SupportedLanguage,
  t: TFunction
): string {
  return value ? formatDateTime(value, language) : t("common.notAvailable")
}

function detectedTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  } catch {
    return "UTC"
  }
}

function isFrequency(value: unknown): value is AutomationSchedule["frequency"] {
  return frequencyValues.some((frequency) => frequency === value)
}

function isAutomationFilter(value: unknown): value is AutomationFilter {
  return automationFilterValues.some((filter) => filter === value)
}

function isWeekdayValue(
  value: string | null
): value is (typeof weekdayValues)[number] {
  return weekdayValues.some((weekday) => weekday === value)
}
import { type AutomationNotificationTarget } from "@linksense/shared"
import { AutomationNotificationField } from "@/features/conversations/automation-notification-field"
