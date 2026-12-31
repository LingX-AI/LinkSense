export type ConversationComposerInputSegment =
  | Readonly<{
      kind: "text"
      value: string
      start: number
      end: number
    }>
  | Readonly<{
      kind: "url"
      value: string
      start: number
      end: number
    }>

const URL_PREFIX_PATTERN = /https?:\/\/|www\./giu
const URL_CHARACTER_PATTERN = /^[A-Za-z0-9!$&'()*+,./:;=?@_~#%-]$/u
const URL_START_BOUNDARY_PATTERN = /[A-Za-z0-9_@]/u
const URL_TRAILING_PUNCTUATION_PATTERN = /[.,!?;:]$/u

function isUrlStartBoundary(value: string, start: number) {
  if (start === 0) return true
  return !URL_START_BOUNDARY_PATTERN.test(value[start - 1] ?? "")
}

function getUrlCandidateEnd(value: string, start: number) {
  let end = start
  while (end < value.length && URL_CHARACTER_PATTERN.test(value.charAt(end))) {
    end += 1
  }
  return end
}

function hasUnmatchedClosingCharacter(
  value: string,
  opening: string,
  closing: string
) {
  return (
    Array.from(value).filter((character) => character === closing).length >
    Array.from(value).filter((character) => character === opening).length
  )
}

function trimTrailingUrlPunctuation(value: string) {
  let trimmed = value

  while (trimmed) {
    const lastCharacter = trimmed.at(-1) ?? ""
    if (URL_TRAILING_PUNCTUATION_PATTERN.test(lastCharacter)) {
      trimmed = trimmed.slice(0, -1)
      continue
    }
    if (
      (lastCharacter === ")" &&
        hasUnmatchedClosingCharacter(trimmed, "(", ")")) ||
      (lastCharacter === "]" &&
        hasUnmatchedClosingCharacter(trimmed, "[", "]")) ||
      (lastCharacter === "}" && hasUnmatchedClosingCharacter(trimmed, "{", "}"))
    ) {
      trimmed = trimmed.slice(0, -1)
      continue
    }
    return trimmed
  }

  return trimmed
}

function isSupportedUrl(value: string) {
  const normalizedValue = value.startsWith("www.") ? `https://${value}` : value

  try {
    const parsed = new URL(normalizedValue)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false
    }
    if (!parsed.hostname) return false

    return (
      !value.startsWith("www.") ||
      (parsed.hostname.includes(".") && !parsed.hostname.endsWith("."))
    )
  } catch {
    return false
  }
}

export type ConversationComposerUrlLock = Readonly<{
  start: number
  end: number
}>

function getTextEdit(previousValue: string, nextValue: string) {
  const maxPrefix = Math.min(previousValue.length, nextValue.length)
  let prefix = 0
  while (prefix < maxPrefix && previousValue[prefix] === nextValue[prefix]) {
    prefix += 1
  }
  const maxSuffix = maxPrefix - prefix
  let suffix = 0
  while (
    suffix < maxSuffix &&
    previousValue[previousValue.length - 1 - suffix] ===
      nextValue[nextValue.length - 1 - suffix]
  ) {
    suffix += 1
  }
  return {
    prefix,
    end: nextValue.length - suffix,
    removedEnd: previousValue.length - suffix,
    delta: nextValue.length - previousValue.length,
  }
}

// A pasted URL keeps its highlighted length; characters typed after the paste
// stay plain text instead of joining the URL token.
export function getConversationComposerPastedUrlLocks(
  previousValue: string,
  nextValue: string
): readonly ConversationComposerUrlLock[] {
  const edit = getTextEdit(previousValue, nextValue)
  if (edit.end <= edit.prefix) return []
  const insertedValue = nextValue.slice(edit.prefix, edit.end)
  return getConversationComposerInputSegments(insertedValue)
    .filter(
      (
        segment
      ): segment is Extract<
        ConversationComposerInputSegment,
        { kind: "url" }
      > => segment.kind === "url"
    )
    .map((segment) => ({
      start: edit.prefix + segment.start,
      end: edit.prefix + segment.end,
    }))
}

export function shiftConversationComposerUrlLocks(
  locks: readonly ConversationComposerUrlLock[],
  previousValue: string,
  nextValue: string
): readonly ConversationComposerUrlLock[] {
  if (locks.length === 0 || previousValue === nextValue) return locks
  const { prefix, removedEnd, delta } = getTextEdit(previousValue, nextValue)
  const shifted: ConversationComposerUrlLock[] = []
  for (const lock of locks) {
    if (prefix >= lock.end) {
      shifted.push(lock)
      continue
    }
    if (removedEnd <= lock.start) {
      shifted.push({ start: lock.start + delta, end: lock.end + delta })
      continue
    }
    const keepsPrefix = lock.start < prefix
    const keepsSuffix = removedEnd < lock.end
    if (keepsPrefix && keepsSuffix) {
      shifted.push({ start: lock.start, end: lock.end + delta })
      continue
    }
    if (keepsPrefix) {
      shifted.push({ start: lock.start, end: prefix })
      continue
    }
    if (keepsSuffix) {
      shifted.push({ start: removedEnd + delta, end: lock.end + delta })
    }
  }
  return shifted.filter((lock) => lock.end > lock.start)
}

export function insertSpaceAfterPastedUrl(
  value: string,
  caret: number,
  locks: readonly ConversationComposerUrlLock[]
): { value: string; caret: number } | undefined {
  const lastLock = locks.at(-1)
  if (!lastLock || lastLock.end !== caret) return undefined
  if (caret < value.length && /\s/u.test(value.charAt(caret))) return undefined
  return {
    value: `${value.slice(0, caret)} ${value.slice(caret)}`,
    caret: caret + 1,
  }
}

export function limitConversationComposerUrlSegments(
  value: string,
  segments: readonly ConversationComposerInputSegment[],
  locks: readonly ConversationComposerUrlLock[]
): readonly ConversationComposerInputSegment[] {
  if (locks.length === 0) return segments
  const limited: ConversationComposerInputSegment[] = []
  for (const segment of segments) {
    if (segment.kind !== "url") {
      limited.push(segment)
      continue
    }
    let end = segment.end
    for (const lock of locks) {
      if (lock.start >= segment.start && lock.start < end && lock.end < end) {
        end = lock.end
      }
    }
    if (end >= segment.end) {
      limited.push(segment)
      continue
    }
    limited.push(
      {
        kind: "url",
        value: value.slice(segment.start, end),
        start: segment.start,
        end,
      },
      {
        kind: "text",
        value: value.slice(end, segment.end),
        start: end,
        end: segment.end,
      }
    )
  }
  return limited
}

export function getConversationComposerInputSegments(
  value: string
): readonly ConversationComposerInputSegment[] {
  if (!value) return []

  const matches: Array<
    Extract<ConversationComposerInputSegment, { kind: "url" }>
  > = []
  const matcher = new RegExp(URL_PREFIX_PATTERN)
  let match: RegExpExecArray | null

  while ((match = matcher.exec(value)) !== null) {
    const start = match.index
    if (!isUrlStartBoundary(value, start)) continue

    const candidate = trimTrailingUrlPunctuation(
      value.slice(start, getUrlCandidateEnd(value, start))
    )
    if (!candidate || !isSupportedUrl(candidate)) continue

    const end = start + candidate.length
    matches.push({ kind: "url", value: candidate, start, end })
    matcher.lastIndex = end
  }

  if (!matches.length) {
    return [{ kind: "text", value, start: 0, end: value.length }]
  }

  const segments: ConversationComposerInputSegment[] = []
  let cursor = 0
  for (const match of matches) {
    if (cursor < match.start) {
      segments.push({
        kind: "text",
        value: value.slice(cursor, match.start),
        start: cursor,
        end: match.start,
      })
    }
    segments.push(match)
    cursor = match.end
  }
  if (cursor < value.length) {
    segments.push({
      kind: "text",
      value: value.slice(cursor),
      start: cursor,
      end: value.length,
    })
  }

  return segments
}
