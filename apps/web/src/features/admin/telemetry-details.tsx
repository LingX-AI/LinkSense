import type { TelemetryStatus } from "@linksense/shared"
import { ChevronDownIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { normalizeLanguage } from "@/i18n"

export function TelemetryDetails({
  preview,
}: {
  preview?: TelemetryStatus["preview"]
}) {
  const { t, i18n } = useTranslation()
  const lang =
    normalizeLanguage(i18n.resolvedLanguage) === "zh-CN" ? "zh" : "en"
  const dashboard = `https://linksense.org/stats/?lang=${lang}`
  const link =
    "inline-flex min-h-9 items-center rounded-sm text-link-foreground underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
  const links = (
    <div className="flex flex-wrap items-center gap-x-4 text-sm">
      {preview && (
        <>
          <CollapsibleTrigger
            render={
              <Button
                type="button"
                variant="link"
                className="h-auto min-h-9 px-0 whitespace-normal"
              />
            }
          >
            {t("telemetry.preview")}
            <ChevronDownIcon
              aria-hidden="true"
              className="group-aria-expanded/button:rotate-180 motion-safe:transition-transform"
            />
          </CollapsibleTrigger>
          <a
            className={link}
            href={dashboard}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t("telemetry.dashboard")}
          </a>
        </>
      )}
      <a
        className={link}
        href={dashboard + "&page=method"}
        target="_blank"
        rel="noopener noreferrer"
      >
        {t("telemetry.method")}
      </a>
      <a
        className={link}
        href={dashboard + "&page=privacy"}
        target="_blank"
        rel="noopener noreferrer"
      >
        {t("telemetry.privacy")}
      </a>
    </div>
  )
  if (!preview) return links

  return (
    <Collapsible className="grid min-w-0 gap-1 text-sm">
      {links}
      <CollapsibleContent>
        <dl className="grid min-w-0 gap-2 rounded-lg bg-muted p-3 text-sm">
          {(["id", "version", "edition", "arch", "os"] as const).map(
            (field) => {
              const value = preview[field]
              return (
                <div
                  key={field}
                  className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1"
                >
                  <dt>{t(`telemetry.${field}`)}</dt>
                  <dd className="wrap-anywhere text-muted-foreground">
                    {value === "unknown"
                      ? t("telemetry.unknown")
                      : (value ?? t("telemetry.generated"))}
                  </dd>
                </div>
              )
            }
          )}
        </dl>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {t("telemetry.retention")}
        </p>
      </CollapsibleContent>
    </Collapsible>
  )
}
