import { useRef } from 'react'
import type { Message } from '../../shared/protocol'
import { promptHistoryFromMessages } from './promptHistory'

function userMessagesFor(messages: readonly Message[], taskId: string | null): Message[] {
  if (!taskId) return []
  return messages.filter(message => message.task_id === taskId && message.role === 'user')
}

function sameMessages(previous: readonly Message[], next: readonly Message[]): boolean {
  if (previous.length !== next.length) return false
  for (let index = 0; index < previous.length; index++) {
    if (previous[index] !== next[index]) return false
  }
  return true
}

/**
 * Assistant streaming clones the transcript on every frame while user prompts stay
 * unchanged. Reuse the parsed history list until a user message actually changes.
 */
export function usePromptHistory(messages: readonly Message[], taskId: string | null): string[] {
  const cache = useRef<{ taskId: string | null; sources: Message[]; history: string[] } | null>(null)
  const sources = userMessagesFor(messages, taskId)
  const current = cache.current
  if (current && current.taskId === taskId && sameMessages(current.sources, sources)) {
    return current.history
  }
  const history = promptHistoryFromMessages(messages, taskId)
  cache.current = { taskId, sources, history }
  return history
}
