import {
  lazy,
  memo,
  Suspense,
  useEffect,
  useId,
  useState,
  type ReactNode,
} from "react"
import { CheckIcon, CopyIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { NavLink } from "react-router-dom"

import { notify } from "@/components/feedback/notification"
import { Button, buttonVariants } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { copyTextToClipboard } from "@/lib/clipboard"
import { cn } from "@/lib/utils"

const WorkbenchMarkdown = lazy(() => import("./workbench-markdown"))

export function WorkbenchPane({
  sidebar,
  sidebarCollapsed,
  titlebar,
  navigation,
  footer,
  children,
}: {
  sidebar: ReactNode
  sidebarCollapsed: boolean
  titlebar: ReactNode
  navigation: ReactNode
  footer: ReactNode
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        "grid min-h-0 flex-1",
        sidebarCollapsed
          ? "grid-rows-[auto_minmax(0,1fr)]"
          : "grid-rows-[auto_minmax(0,2fr)_minmax(0,3fr)] sm:grid-cols-[var(--app-workbench-sidebar-width)_minmax(0,1fr)] sm:grid-rows-[auto_minmax(0,1fr)]"
      )}
    >
      <header
        data-slot="desktop-workbench-titlebar"
        className={cn(
          "flex min-h-14 min-w-0 items-center justify-between gap-1 px-3 py-1.5",
          sidebarCollapsed
            ? "border-b border-(--app-divider)"
            : "bg-(--app-workbench-sidebar) sm:border-e sm:border-(--app-workbench-divider)"
        )}
      >
        {titlebar}
        {sidebarCollapsed && footer}
      </header>
      <aside
        id="desktop-workbench-sidebar"
        hidden={sidebarCollapsed}
        className={cn(
          "min-h-0 min-w-0 flex-col border-b border-(--app-workbench-divider) bg-(--app-workbench-sidebar) sm:border-e sm:border-b-0",
          sidebarCollapsed ? "hidden" : "flex"
        )}
      >
        {navigation}
        <div
          data-slot="desktop-workbench-history"
          tabIndex={-1}
          className="flex min-h-0 flex-1 [scrollbar-gutter:stable] flex-col gap-2 overflow-auto overscroll-contain px-3 pb-3"
        >
          {sidebar}
        </div>
        <div
          data-slot="desktop-workbench-sidebar-footer"
          className="flex h-14 shrink-0 items-center border-t border-(--app-workbench-divider) px-3"
        >
          {footer}
        </div>
      </aside>
      <main
        id="desktop-workbench-main"
        tabIndex={-1}
        className={cn(
          "flex min-h-0 min-w-0 flex-col bg-(--app-canvas)",
          !sidebarCollapsed && "sm:col-start-2 sm:row-span-2 sm:row-start-1"
        )}
      >
        {children}
      </main>
    </div>
  )
}

export function WorkbenchHistoryLink({
  to,
  icon,
  title,
  trailing,
  actions,
}: {
  to: string
  icon: ReactNode
  title: string
  trailing?: ReactNode
  actions?: ReactNode
}) {
  const trailingId = useId()
  return (
    <li className="group/row relative flex min-w-0">
      <NavLink
        to={to}
        title={title}
        aria-label={title}
        aria-describedby={trailing ? trailingId : undefined}
        className={cn(
          buttonVariants({ variant: "ghost", size: "sm" }),
          "group h-9 w-full min-w-0 justify-start gap-2.5 rounded-lg px-2.5 font-normal text-(--app-sidebar-action) hover:bg-(--app-workbench-hover) aria-[current=page]:bg-(--app-workbench-selected) aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:shadow-[var(--app-workbench-selected-shadow)] forced-colors:aria-[current=page]:border-[Highlight]",
          actions && "pe-9"
        )}
      >
        <span className="grid size-5 shrink-0 place-items-center rounded-md text-muted-foreground group-aria-[current=page]:text-link-foreground [&_svg]:size-3.5">
          {icon}
        </span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {trailing && (
          <span id={trailingId} className="contents">
            {trailing}
          </span>
        )}
      </NavLink>
      {actions && (
        <span className="pointer-events-none absolute end-1 top-1/2 z-10 -translate-y-1/2 opacity-0 transition-opacity group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100 group-hover/row:pointer-events-auto group-hover/row:opacity-100 motion-reduce:transition-none">
          {actions}
        </span>
      )}
    </li>
  )
}

export function WorkbenchLoadMore({
  pending,
  failed,
  onClick,
}: {
  pending: boolean
  failed?: boolean
  onClick: () => void
}) {
  const { t } = useTranslation()
  return (
    <Button
      variant="ghost"
      size="sm"
      className="self-start"
      disabled={pending}
      onClick={onClick}
    >
      {pending && <Spinner data-icon="inline-start" />}
      {failed ? t("common.retry") : t("common.loadMore")}
    </Button>
  )
}

export const WorkbenchMessage = memo(function WorkbenchMessage({
  label,
  text,
  fromUser,
  markdown,
}: {
  label: string
  text: string
  fromUser?: boolean
  markdown?: boolean
}) {
  const { t } = useTranslation()
  const [copyState, setCopyState] = useState<"idle" | "copied">("idle")
  useEffect(() => {
    if (copyState !== "copied") return
    const timer = window.setTimeout(() => setCopyState("idle"), 1_500)
    return () => window.clearTimeout(timer)
  }, [copyState])
  const copy = async () => {
    try {
      await copyTextToClipboard(text)
      setCopyState("copied")
    } catch {
      notify.error(t("conversation.copyMessageFailed"))
    }
  }
  if (!text) return null
  const plainText = <p className="wrap-anywhere whitespace-pre-wrap">{text}</p>
  return (
    <article
      data-role={fromUser ? "user" : "assistant"}
      aria-label={label}
      dir="auto"
      className={cn(
        "group/message relative text-sm leading-(--app-ui-reading-line-height)",
        fromUser
          ? "ms-auto w-fit max-w-[min(44rem,82%)] rounded-[1.15rem] border border-(--app-workbench-user-border) bg-(--app-user-surface) px-4 py-3 shadow-[var(--app-workbench-user-shadow)]"
          : "min-w-0 px-0 py-0.5 pe-9"
      )}
    >
      {markdown ? (
        <Suspense fallback={plainText}>
          <WorkbenchMarkdown text={text} />
        </Suspense>
      ) : (
        plainText
      )}
      {!fromUser && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="absolute end-0 top-0 opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100 focus-visible:opacity-100 motion-reduce:transition-none"
          aria-label={t(
            copyState === "copied"
              ? "conversation.messageCopied"
              : "conversation.copyMessage"
          )}
          aria-live="polite"
          onClick={() => void copy()}
        >
          {copyState === "copied" ? (
            <CheckIcon aria-hidden="true" />
          ) : (
            <CopyIcon aria-hidden="true" />
          )}
        </Button>
      )}
    </article>
  )
})
