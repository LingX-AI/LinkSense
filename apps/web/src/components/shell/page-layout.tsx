import type { ReactNode } from "react"

import { cn } from "@/lib/utils"
import { PageTopBar } from "@/components/shell/page-top-bar"
import { WorkspaceUiDemoNotice } from "@/features/ui-demo/workspace-ui-demo-notice"

export function PageLayout({
  title,
  description,
  descriptionId,
  descriptionAccessory,
  actions,
  beforeHeader,
  afterHeader,
  afterHeaderClassName,
  className,
  variant = "default",
  navigationTitle,
  navigationActions,
  children,
}: {
  title: string
  description?: string
  descriptionId?: string
  descriptionAccessory?: ReactNode
  actions?: ReactNode
  beforeHeader?: ReactNode
  afterHeader?: ReactNode
  afterHeaderClassName?: string
  className?: string
  variant?: "default" | "workspace"
  navigationTitle?: string
  navigationActions?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="management-scroll scrollbar-gutter-stable">
      <PageTopBar
        title={navigationTitle ?? title}
        actions={navigationActions}
      />
      <div
        className={cn(
          "management-page",
          variant === "workspace" &&
            "[&>.management-header]:items-start! [&>.management-header_p]:mt-2! [&>.management-header_p]:max-w-none! sm:[&>.management-header>.management-actions]:pt-1",
          className
        )}
      >
        {beforeHeader && <div className="mb-6">{beforeHeader}</div>}
        <header className="management-header" role="banner">
          <div className="min-w-0">
            <h1 className="text-pretty">{title}</h1>
            {(description || descriptionAccessory) && (
              <div
                className={cn(
                  descriptionAccessory && "management-header-description-row"
                )}
              >
                {description && (
                  <p
                    id={descriptionId}
                    title={description}
                    className={cn(
                      descriptionAccessory && "management-header-description",
                      "text-pretty"
                    )}
                  >
                    {description}
                  </p>
                )}
                {descriptionAccessory}
              </div>
            )}
          </div>
          {actions && <div className="management-actions">{actions}</div>}
        </header>
        {afterHeader && (
          <div className={cn("mb-6", afterHeaderClassName)}>{afterHeader}</div>
        )}
        <WorkspaceUiDemoNotice />
        {children}
      </div>
    </div>
  )
}
