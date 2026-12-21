import type { Message } from '../../shared/protocol'

export type PromptHistoryDirection = 'up' | 'down'

export interface PromptHistoryCursor {
  index: number | null
  draft: string
}

export interface PromptHistoryResult {
  value: string
  cursor: PromptHistoryCursor
}

export function promptHistoryFromMessages(messages: readonly Message[], taskId: string | null): string[] {
  if (!taskId) return []
  return messages
    .filter(message => message.task_id === taskId && message.role === 'user')
    .map(message => message.parts
      .filter((part): part is Extract<typeof part, { type: 'text' }> => part.type === 'text')
      .map(part => part.text)
      .join('\n\n'))
    .filter(text => text.trim().length > 0)
}

export function navigatePromptHistory(
  history: readonly string[],
  current: string,
  cursor: PromptHistoryCursor,
  direction: PromptHistoryDirection,
): PromptHistoryResult | null {
  if (history.length === 0) return null
  if (cursor.index === null) {
    if (direction === 'down' || current.trim().length > 0) return null
    const index = history.length - 1
    return { value: history[index], cursor: { index, draft: current } }
  }
  if (direction === 'up') {
    const index = Math.max(0, cursor.index - 1)
    return { value: history[index], cursor: { index, draft: cursor.draft } }
  }
  if (cursor.index < history.length - 1) {
    const index = cursor.index + 1
    return { value: history[index], cursor: { index, draft: cursor.draft } }
  }
  return { value: cursor.draft, cursor: { index: null, draft: '' } }
}
