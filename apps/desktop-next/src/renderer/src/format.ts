/** Derive a chat title from the first line of the first user message. */
export function titleFrom(text: string, fallback = 'New chat'): string {
  const line = text.trim().split('\n')[0].replace(/\s+/g, ' ').trim()
  if (!line) return fallback
  return line.length > 48 ? `${line.slice(0, 47).trimEnd()}…` : line
}

export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

export const formatBytes = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function formatDate(value: string, locale?: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      }).format(date)
}

export function formatDateTime(
  value: string,
  timeZone?: string,
  locale?: string,
): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const format = (zone?: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
      ...(zone ? { timeZone: zone } : {}),
    }).format(date)
  try {
    return format(timeZone)
  } catch {
    return format()
  }
}
