function responseItem(text: string) {
  return {
    type: 'message',
    id: 'message-1',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
}

export function sseBrowserNavigation(url: string): string {
  const item = {
    type: 'function_call', id: 'item-browser', call_id: 'call-browser', status: 'completed',
    namespace: 'mcp__linksense_browser', name: 'browser_navigate', arguments: JSON.stringify({ url }),
  }
  return encodeEvents([
    ['response.created', { response: { id: 'resp-browser', status: 'in_progress' } }],
    ['response.output_item.added', { output_index: 0, item }],
    ['response.output_item.done', { output_index: 0, item }],
    ['response.completed', { response: { id: 'resp-browser', status: 'completed', output: [item] } }],
  ])
}

export function sseResponse(text: string): string {
  const item = responseItem(text)
  return encodeEvents([
    ['response.created', { response: { id: 'resp-1', status: 'in_progress' } }],
    [
      'response.output_item.added',
      { output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
    ],
    [
      'response.output_text.delta',
      { output_index: 0, content_index: 0, item_id: 'message-1', delta: text },
    ],
    ['response.output_item.done', { output_index: 0, item }],
    [
      'response.completed',
      {
        response: {
          id: 'resp-1',
          status: 'completed',
          output: [item],
          usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
        },
      },
    ],
  ])
}

function encodeEvents(events: Array<[string, Record<string, unknown>]>): string {
  return events
    .map(
      ([event, data]) =>
        `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`,
    )
    .join('')
}
