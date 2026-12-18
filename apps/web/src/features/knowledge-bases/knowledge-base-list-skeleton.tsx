import { useTranslation } from "react-i18next"

import { cn } from "@/lib/utils"

const rows = [
  { title: "w-44", meta: ["w-16", "w-12", "w-20", "w-24"], badge: "w-14" },
  { title: "w-56", meta: ["w-24", "w-12", "w-16", "w-20"], badge: "w-16" },
  { title: "w-36", meta: ["w-12", "w-16", "w-24", "w-16"], badge: "w-14" },
  { title: "w-48", meta: ["w-20", "w-12", "w-16", "w-28"], badge: "w-16" },
  { title: "w-40", meta: ["w-16", "w-20", "w-12", "w-24"], badge: "w-14" },
] as const

export function KnowledgeBaseListSkeleton() {
  const { t } = useTranslation()
  return (
    <section
      className="knowledge-card-list"
      role="status"
      aria-busy="true"
      aria-live="polite"
    >
      <span className="sr-only">{t("common.pageLoading")}</span>
      <div
        aria-hidden="true"
        className="knowledge-card-list-header hidden sm:grid"
      >
        <span />
        <span className="min-w-0">{t("knowledge.title")}</span>
        <span>{t("common.status")}</span>
        <span />
      </div>
      {rows.map((row, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="knowledge-card-skeleton-row"
        >
          <span className="knowledge-card-skeleton-icon" />
          <div className="knowledge-card-main">
            <span
              className={cn(
                "knowledge-card-skeleton-block h-3.5 max-w-full rounded-full",
                row.title
              )}
            />
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
              {row.meta.map((width, metaIndex) => (
                <span
                  key={metaIndex}
                  className={cn(
                    "knowledge-card-skeleton-block h-2.5 max-w-full rounded-full",
                    width
                  )}
                />
              ))}
            </div>
          </div>
          <span
            className={cn(
              "knowledge-card-skeleton-block h-5 rounded-full",
              row.badge
            )}
          />
          <span className="knowledge-card-skeleton-chevron" />
        </div>
      ))}
    </section>
  )
}
