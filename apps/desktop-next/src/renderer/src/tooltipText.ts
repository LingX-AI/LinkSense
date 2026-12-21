const compact = (value: string) => {
  const text = value.replace(/\s+/g, ' ').trim()
  if (!text) return null
  return text.length > 88 ? `${text.slice(0, 85)}…` : text
}

const isCodeLikeTitle = (title: string) => /^[-a-z]+(?:_[-a-z]+)+$/i.test(title)

/**
 * Tooltip for fully readable visible text: only surface a title when it adds
 * information that is not already shown. Truncated text is handled by the caller.
 */
export function readableTextTooltip(visible: string | null, title: string | null): string | null {
  if (!visible || !title || isCodeLikeTitle(title)) return null
  const normalizedTitle = title.replace(/\s+/g, ' ').trim()
  return normalizedTitle && normalizedTitle !== visible ? compact(title) : null
}

export function tooltipTitle(title: string | null): string | null {
  return title && !isCodeLikeTitle(title) ? compact(title) : null
}

export { compact }
