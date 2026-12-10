import { formatPatch, OMIT_HEADERS, structuredPatch } from "diff"
import { useMemo } from "react"
import { useTranslation } from "react-i18next"

import { LocalUnifiedDiff } from "./local-diff"

export default function LocalSavedDiff({ before, after, label }: { before: string; after: string; label: string }) {
  const { t } = useTranslation()
  const patch = useMemo(() => {
    // Use a unified diff for text with any of the supported line endings.
    const normalize = (text: string) => text.replace(/\r\n?/gu, "\n")
    const oldText = normalize(before)
    const newText = normalize(after)
    if (oldText === newText) return ""
    const result = structuredPatch("", "", oldText, newText, undefined, undefined, {
      context: 3,
      timeout: 35,
      maxEditLength: 1000,
    })
    return result && formatPatch(result, OMIT_HEADERS)
  }, [before, after])

  return patch ? (
    <LocalUnifiedDiff diff={patch} label={label} />
  ) : (
    <figure className="rounded-lg border border-divider bg-card px-3 py-2 text-xs">
      <figcaption className="font-medium">{label}</figcaption>
      <p className="pt-1 text-muted-foreground">
        {t(patch === "" ? "desktopWorkbench.editor.noDifference" : "desktopWorkbench.diff.truncated")}
      </p>
    </figure>
  )
}
