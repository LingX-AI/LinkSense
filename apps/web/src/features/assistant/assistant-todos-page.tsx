import { useMemo, useState, type FormEvent } from "react";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AssistantTodo, AssistantTodoPriority } from "@linksense/shared";
import { ArrowUpRight, CalendarClock, Check, Circle, Plus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

import {
  assistantKeys,
  createAssistantTodo,
  deleteAssistantTodo,
  dispatchAssistantTodo,
  listAssistantTodos,
  updateAssistantTodo,
} from "./api";
import { AssistantLoading } from "./assistant-layout";

type Filter = "all" | "pending" | "completed";

export function AssistantTodosPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<Filter>("all");
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [priority, setPriority] = useState<AssistantTodoPriority>("normal");
  const [actionError, setActionError] = useState(false);

  const todosQuery = useQuery({
    queryKey: assistantKeys.todos,
    queryFn: ({ signal }) => listAssistantTodos(signal),
  });
  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: assistantKeys.todos });
  };
  const onError = () => setActionError(true);
  const createMutation = useMutation({
    mutationFn: createAssistantTodo,
    onSuccess: async () => {
      setTitle("");
      setNotes("");
      setDueAt("");
      setPriority("normal");
      setActionError(false);
      await invalidate();
    },
    onError,
  });
  const updateMutation = useMutation({
    mutationFn: ({ todo, status }: { todo: AssistantTodo; status: "pending" | "completed" }) =>
      updateAssistantTodo(todo.id, { status }),
    onSuccess: async () => {
      setActionError(false);
      await invalidate();
    },
    onError,
  });
  const deleteMutation = useMutation({
    mutationFn: deleteAssistantTodo,
    onSuccess: async () => {
      setActionError(false);
      await invalidate();
    },
    onError,
  });
  const dispatchMutation = useMutation({
    mutationFn: dispatchAssistantTodo,
    onSuccess: async (result) => {
      setActionError(false);
      await Promise.all([
        invalidate(),
        queryClient.invalidateQueries({ queryKey: ["conversations"] }),
      ]);
      navigate(`/conversations/${result.conversation_id}`);
    },
    onError,
  });

  const items = useMemo(
    () => (todosQuery.data?.items ?? []).filter((todo) => filter === "all" || todo.status === filter),
    [todosQuery.data?.items, filter],
  );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return;
    setActionError(false);
    createMutation.mutate({
      title: title.trim(),
      notes: notes.trim() || null,
      due_at: dueAt ? new Date(dueAt).toISOString() : null,
      priority,
      conversation_id: null,
    });
  };

  const formatDue = (value: string | null) => {
    if (!value) return t("assistant.noDue");
    return new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 py-6 md:px-8 lg:grid-cols-[340px_minmax(0,1fr)]">
        <section className="h-fit rounded-xl border border-[var(--app-border)] bg-card p-5">
          <h1 className="text-base font-semibold">{t("assistant.newTodo")}</h1>
          <form className="mt-5 space-y-4" onSubmit={submit}>
            <div className="space-y-1.5 text-sm">
              <Label htmlFor="assistant-todo-title">{t("assistant.title")}</Label>
              <Input id="assistant-todo-title" value={title} onChange={(event) => setTitle(event.target.value)} placeholder={t("assistant.titlePlaceholder")} maxLength={200} required />
            </div>
            <div className="space-y-1.5 text-sm">
              <Label htmlFor="assistant-todo-notes">{t("assistant.notes")}</Label>
              <Textarea id="assistant-todo-notes" value={notes} onChange={(event) => setNotes(event.target.value)} placeholder={t("assistant.notesPlaceholder")} maxLength={4000} className="min-h-24" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5 text-sm">
                <Label htmlFor="assistant-todo-due-at">{t("assistant.dueAt")}</Label>
                <Input id="assistant-todo-due-at" type="datetime-local" value={dueAt} onChange={(event) => setDueAt(event.target.value)} />
              </div>
              <div className="space-y-1.5 text-sm">
                <Label htmlFor="assistant-todo-priority">{t("assistant.priority")}</Label>
                <Select value={priority} onValueChange={(value) => { if (value) setPriority(value); }}>
                  <SelectTrigger id="assistant-todo-priority" className="w-full">
                    <SelectValue>{t(`assistant.priorities.${priority}`)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {(["low", "normal", "high"] as const).map((value) => (
                        <SelectItem key={value} value={value}>{t(`assistant.priorities.${value}`)}</SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <Button type="submit" className="w-full" disabled={!title.trim() || createMutation.isPending}>
              <Plus className="size-4" />
              {t(createMutation.isPending ? "assistant.creating" : "assistant.create")}
            </Button>
          </form>
          <p className="mt-4 text-xs leading-5 text-muted-foreground">{t("assistant.localOnly")}</p>
        </section>

        <section className="min-w-0">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold">{t("assistant.todos")}</h2>
            <div className="flex rounded-lg bg-muted p-1">
              {(["all", "pending", "completed"] as const).map((value) => (
                <Button key={value} type="button" variant="ghost" size="sm" onClick={() => setFilter(value)} className={cn("text-muted-foreground", filter === value && "bg-background text-foreground shadow-sm")}>
                  {t(`assistant.${value}`)}
                </Button>
              ))}
            </div>
          </div>
          {actionError ? <p role="alert" className="mt-4 text-sm text-destructive-text">{t("assistant.requestFailed")}</p> : null}
          {todosQuery.isLoading ? <div className="h-48"><AssistantLoading /></div> : null}
          {todosQuery.isError ? <div className="h-48"><AssistantLoading failed onRetry={() => void todosQuery.refetch()} /></div> : null}
          {todosQuery.isSuccess && items.length === 0 ? (
            <div className="mt-4 rounded-xl border border-dashed border-[var(--app-border)] px-6 py-16 text-center text-sm text-muted-foreground">{t("assistant.empty")}</div>
          ) : null}
          <div className="mt-4 space-y-3">
            {items.map((todo) => {
              const overdue = todo.status === "pending" && todo.due_at !== null && new Date(todo.due_at).getTime() < todosQuery.dataUpdatedAt;
              const busy = updateMutation.isPending || deleteMutation.isPending || dispatchMutation.isPending;
              return (
                <article key={todo.id} className="rounded-xl border border-[var(--app-border)] bg-card p-4">
                  <div className="flex items-start gap-3">
                    <Button type="button" variant="ghost" size="icon-sm" className="mt-0.5 text-muted-foreground hover:text-foreground" disabled={busy} onClick={() => updateMutation.mutate({ todo, status: todo.status === "completed" ? "pending" : "completed" })} aria-label={t(todo.status === "completed" ? "assistant.reopen" : "assistant.complete")}>
                      {todo.status === "completed" ? <Check className="size-5 text-primary-action" /> : <Circle className="size-5" />}
                    </Button>
                    <div className="min-w-0 flex-1">
                      <h3 className={cn("break-words font-medium", todo.status === "completed" && "text-muted-foreground line-through")}>{todo.title}</h3>
                      {todo.notes ? <p className="mt-1.5 whitespace-pre-wrap break-words text-sm text-muted-foreground">{todo.notes}</p> : null}
                      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span className="rounded-md bg-muted px-2 py-1">{t(`assistant.priorities.${todo.priority}`)}</span>
                        {todo.due_at ? <span className={cn("flex items-center gap-1 rounded-md bg-muted px-2 py-1", overdue && "bg-destructive/10 text-destructive-text")}><CalendarClock className="size-3.5" />{formatDue(todo.due_at)}{overdue ? ` · ${t("assistant.overdue")}` : ""}</span> : null}
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        {todo.conversation_id ? (
                          <Button type="button" variant="outline" size="sm" onClick={() => navigate(`/conversations/${todo.conversation_id}`)}><ArrowUpRight />{t("assistant.openTask")}</Button>
                        ) : (
                          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => dispatchMutation.mutate(todo.id)}><ArrowUpRight />{t(dispatchMutation.isPending ? "assistant.dispatching" : "assistant.dispatch")}</Button>
                        )}
                        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { if (window.confirm(t("assistant.deleteConfirm"))) deleteMutation.mutate(todo.id); }}><Trash2 />{t("assistant.delete")}</Button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
