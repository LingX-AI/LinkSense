// @vitest-environment node

import { describe, expect, it } from "vitest"

import {
  getConversationComposerInputSegments,
  getConversationComposerPastedUrlLocks,
  insertSpaceAfterPastedUrl,
  limitConversationComposerUrlSegments,
  shiftConversationComposerUrlLocks,
  type ConversationComposerInputSegment,
} from "@/features/conversations/conversation-composer-url-highlighting"

function getUrls(segments: readonly ConversationComposerInputSegment[]) {
  return segments
    .filter(
      (
        segment
      ): segment is Extract<
        ConversationComposerInputSegment,
        { kind: "url" }
      > => segment.kind === "url"
    )
    .map((segment) => segment.value)
}

describe("conversation composer URL highlighting", () => {
  it("stops a URL before following Chinese prose", () => {
    const segments = getConversationComposerInputSegments(
      "https://www.infocare.org.cn/后续说明"
    )

    expect(getUrls(segments)).toEqual(["https://www.infocare.org.cn/"])
    expect(segments.at(-1)).toEqual({
      kind: "text",
      value: "后续说明",
      start: "https://www.infocare.org.cn/".length,
      end: "https://www.infocare.org.cn/后续说明".length,
    })
  })

  it("keeps ASCII paths and query parameters while excluding prose punctuation", () => {
    const segments = getConversationComposerInputSegments(
      "请查看 https://example.com/reports/monthly?from=chat，随后整理。"
    )

    expect(getUrls(segments)).toEqual([
      "https://example.com/reports/monthly?from=chat",
    ])
    expect(segments.at(-1)).toMatchObject({
      kind: "text",
      value: "，随后整理。",
    })
  })

  it("recognizes www URLs and removes closing prose punctuation", () => {
    const segments = getConversationComposerInputSegments(
      "参考（www.linksense.ai/library）。"
    )

    expect(getUrls(segments)).toEqual(["www.linksense.ai/library"])
  })

  it("does not highlight malformed or embedded URL-like text", () => {
    const segments = getConversationComposerInputSegments(
      "versionhttps://example.com 和 https://，都不是可用网址"
    )

    expect(getUrls(segments)).toEqual([])
  })
})

describe("conversation composer pasted URL locks", () => {
  it("locks a pasted URL and keeps characters typed after it as plain text", () => {
    const pasted = "https://github.com/LingX-AI/LinkSense"
    const locks = getConversationComposerPastedUrlLocks("", pasted)

    expect(locks).toEqual([{ start: 0, end: pasted.length }])

    const typed = `${pasted}sdfasdf`
    const segments = limitConversationComposerUrlSegments(
      typed,
      getConversationComposerInputSegments(typed),
      locks
    )

    expect(getUrls(segments)).toEqual([pasted])
    expect(segments.at(-1)).toEqual({
      kind: "text",
      value: "sdfasdf",
      start: pasted.length,
      end: typed.length,
    })
  })

  it("ignores pasted text without a URL and offsets pasted URLs after existing text", () => {
    expect(
      getConversationComposerPastedUrlLocks("已有内容", "已有内容补充")
    ).toEqual([])

    const pastedUrl = "https://example.com/report"
    const pasted = `见 ${pastedUrl} 后整理`
    expect(getConversationComposerPastedUrlLocks("", pasted)).toEqual([
      { start: 2, end: 2 + pastedUrl.length },
    ])
  })

  it("keeps a pasted URL lock aligned through edits", () => {
    const pasted = "https://example.com"
    const locks = getConversationComposerPastedUrlLocks("", pasted)

    expect(
      shiftConversationComposerUrlLocks(locks, pasted, `${pasted}typed`)
    ).toEqual(locks)
    expect(
      shiftConversationComposerUrlLocks(locks, pasted, `看 ${pasted}`)
    ).toEqual([{ start: 2, end: 2 + pasted.length }])
    expect(
      shiftConversationComposerUrlLocks(locks, pasted, pasted.slice(0, -1))
    ).toEqual([{ start: 0, end: pasted.length - 1 }])
    const edited = pasted.replace("example", "exXample")
    const editedLocks = shiftConversationComposerUrlLocks(locks, pasted, edited)
    expect(editedLocks).toEqual([{ start: 0, end: edited.length }])
    expect(
      getUrls(
        limitConversationComposerUrlSegments(
          `${edited}typed`,
          getConversationComposerInputSegments(`${edited}typed`),
          editedLocks
        )
      )
    ).toEqual([edited])
  })
})

describe("conversation composer pasted URL spacing", () => {
  it("inserts a space after a URL pasted at the end and moves the caret past it", () => {
    const url = "https://github.com/LingX-AI/LinkSense"
    expect(
      insertSpaceAfterPastedUrl(url, url.length, [
        { start: 0, end: url.length },
      ])
    ).toEqual({ value: `${url} `, caret: url.length + 1 })
  })

  it("separates a URL pasted before existing text but not before existing whitespace", () => {
    const url = "https://example.com"
    expect(
      insertSpaceAfterPastedUrl(`${url}后面`, url.length, [
        { start: 0, end: url.length },
      ])
    ).toEqual({ value: `${url} 后面`, caret: url.length + 1 })
    expect(
      insertSpaceAfterPastedUrl(`${url} 后面`, url.length, [
        { start: 0, end: url.length },
      ])
    ).toBeUndefined()
  })

  it("does not add a space without a pasted URL ending at the caret", () => {
    expect(insertSpaceAfterPastedUrl("text", 4, [])).toBeUndefined()
    expect(
      insertSpaceAfterPastedUrl("https://example.com,", 0, [
        { start: 0, end: 19 },
      ])
    ).toBeUndefined()
  })
})
