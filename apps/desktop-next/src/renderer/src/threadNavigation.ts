/** Find the nearest user turn after/before the visible message index. */
export function adjacentUserMessageIndex(
  messages: readonly { role: 'user' | 'assistant' }[],
  fromIndex: number,
  direction: -1 | 1,
): number | null {
  let index = fromIndex < 0
    ? (direction > 0 ? -1 : messages.length)
    : fromIndex
  for (index += direction; index >= 0 && index < messages.length; index += direction) {
    if (messages[index].role === 'user') return index
  }
  return null
}
