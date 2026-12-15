import { useQuery } from "@tanstack/react-query";
import {
  LoaderCircle,
  MessageCircle,
  ListTodo,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  Navigate,
  NavLink,
  Outlet,
  useLocation,
  useMatch,
  useParams,
} from "react-router-dom";

import { useBootstrap } from "@/app/bootstrap-state";
import { Button } from "@/components/ui/button";
import { DesignIcon } from "@/components/ui/design-icon";
import { cn } from "@/lib/utils";
import { ConversationPage } from "@/pages/conversation-pages";

import { assistantKeys, bootstrapAssistant } from "./api";

export function AssistantGate() {
  const { bootstrap, isLoading } = useBootstrap();
  if (isLoading) return <AssistantLoading />;
  if (!bootstrap?.personal_assistant?.enabled) {
    return <Navigate to="/conversations/new" replace />;
  }
  return <Outlet />;
}

export function AssistantLayout() {
  const { t } = useTranslation();
  const location = useLocation();
  const match = useMatch("/assistant/chat/:conversationId");
  const chatPath = match?.params.conversationId
    ? `/assistant/chat/${match.params.conversationId}`
    : "/assistant";

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--app-canvas)]">
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--app-border)] px-4 md:px-6">
        <div className="flex items-center gap-2.5 font-semibold">
          <DesignIcon name="sparkles" className="size-4.5" />
          <span>{t("assistant.nav")}</span>
        </div>
        <nav className="flex items-center gap-1 rounded-lg bg-muted p-1" aria-label={t("assistant.nav")}>
          <NavLink
            to={chatPath}
            className={cn(
              "flex h-7 items-center gap-1.5 rounded-md px-3 text-sm text-muted-foreground transition-colors",
              location.pathname.startsWith("/assistant/chat") || location.pathname === "/assistant"
                ? "bg-background text-foreground shadow-sm"
                : "hover:text-foreground",
            )}
          >
            <MessageCircle className="size-3.5" />
            {t("assistant.chat")}
          </NavLink>
          <NavLink
            to="/assistant/todos"
            className={cn(
              "flex h-7 items-center gap-1.5 rounded-md px-3 text-sm text-muted-foreground transition-colors",
              location.pathname === "/assistant/todos"
                ? "bg-background text-foreground shadow-sm"
                : "hover:text-foreground",
            )}
          >
            <ListTodo className="size-3.5" />
            {t("assistant.todos")}
          </NavLink>
        </nav>
      </header>
      <div className="min-h-0 flex-1">
        <Outlet />
      </div>
    </div>
  );
}

export function AssistantLoading({ failed = false, onRetry }: { failed?: boolean; onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
      <LoaderCircle className={cn("size-5", !failed && "animate-spin")} />
      <span>{t(failed ? "assistant.loadFailed" : "assistant.loading")}</span>
      {failed && onRetry ? (
        <Button type="button" variant="link" onClick={onRetry}>
          {t("assistant.retry")}
        </Button>
      ) : null}
    </div>
  );
}

export function AssistantHomePage() {
  const query = useQuery({
    queryKey: assistantKeys.home,
    queryFn: ({ signal }) => bootstrapAssistant(signal),
    staleTime: Infinity,
    retry: false,
  });
  if (query.data) return <Navigate to={`/assistant/chat/${query.data.conversation_id}`} replace />;
  return <AssistantLoading failed={query.isError} onRetry={() => void query.refetch()} />;
}

export function AssistantChatPage() {
  const { conversationId } = useParams<{ conversationId: string }>();
  const query = useQuery({
    queryKey: assistantKeys.home,
    queryFn: ({ signal }) => bootstrapAssistant(signal),
    staleTime: Infinity,
    retry: false,
  });
  if (query.isError) return <AssistantLoading failed onRetry={() => void query.refetch()} />;
  if (!query.data) return <AssistantLoading />;
  if (query.data.conversation_id !== conversationId) {
    return <Navigate to={`/assistant/chat/${query.data.conversation_id}`} replace />;
  }
  return <ConversationPageForAssistant />;
}

function ConversationPageForAssistant() {
  return <ConversationPage />;
}
