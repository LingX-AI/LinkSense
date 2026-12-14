function responseItem(text: string) {
  return {
    type: 'message',
    id: 'message-1',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
}

export function sseResponse(text: string): string {
  const item = responseItem(text)
  return [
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
  ]
    .map(
      ([event, data]) =>
        `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`,
    )
    .join('')
}
