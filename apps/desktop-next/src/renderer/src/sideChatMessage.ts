export function sideChatMessageForMain(label: string, text: string): string {
  const body = text.trim()
  return body ? `${label}\n${body}` : ''
}
