import { StateEffect, StateField, type ChangeDesc } from '@codemirror/state'
import { invertedEffects } from '@codemirror/commands'
import type { ProjectFileSearchResult } from '../../shared/protocol'
import { validMentions, type MentionSpan } from '../../shared/project-mentions.ts'
export { validMentions } from '../../shared/project-mentions.ts'

export interface MentionTrigger {
  start: number
  end: number
  query: string
}

export function findMentionTrigger(value: string, caret: number, selectionEnd: number): MentionTrigger | null {
  if (caret !== selectionEnd || caret < 0 || caret > value.length) return null
  // Spaces are valid inside a folder name, but " @" starts another mention and " /" a command.
  const before = /(^|\s)@((?:[^\s/]+(?: +(?!@)[^\s/]+)*\/)*[^\s@/]*)$/u.exec(value.slice(0, caret))
  if (!before) return null
  const suffix = /^\S*/u.exec(value.slice(caret))?.[0] ?? ''
  if (suffix.includes('@')) return null
  return { start: before.index + before[1].length, end: caret + suffix.length, query: before[2] }
}

export function completeMention(value: string, trigger: MentionTrigger, item: ProjectFileSearchResult) {
  const before = value.slice(0, trigger.start)
  const after = value.slice(trigger.end)
  const text = `${before}@${item.path}${item.directory ? '/' : ''}`
  return { text: text + (/^[\t ]/u.test(after) ? '' : ' ') + after, caret: text.length + 1 }
}

export function mapSpans(spans: readonly MentionSpan[], changes: ChangeDesc): MentionSpan[] {
  return spans.flatMap(({ from, to }) => {
    // An equal-length replacement is still plain text. Inserts at the two edges are safe.
    if (changes.touchesRange(from + 1, to - 1)) return []
    const start = changes.mapPos(from, 1)
    const end = changes.mapPos(to, -1)
    return end - start === to - from ? [{ from: start, to: end }] : []
  })
}

export const setMentionSpans = StateEffect.define<MentionSpan[]>({ map: mapSpans })
export const mentionSpans = StateField.define<MentionSpan[]>({
  create: () => [],
  update(previous, transaction) {
    const replacement = transaction.effects.find(effect => effect.is(setMentionSpans))
    if (replacement) return validMentions(transaction.newDoc.toString(), replacement.value)
    return transaction.docChanged ? mapSpans(previous, transaction.changes) : previous
  },
  provide: field => invertedEffects.of(transaction => {
    const spans = transaction.startState.field(field)
    return transaction.docChanged && (spans.length || transaction.effects.some(effect => effect.is(setMentionSpans)))
      ? [setMentionSpans.of(spans)] : []
  }),
})
