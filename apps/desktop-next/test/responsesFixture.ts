function responseItem(text: string) {
  return {
    type: 'message',
    id: 'message-1',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
}

export function responsesToolReply(toolName: string, toolInput: unknown, namespace?: string, modelId = 'fixture'): string {
  const item = {
    type: 'function_call', id: 'item-shared-fixture', call_id: 'call_shared_fixture',
    status: 'completed', namespace, name: toolName, arguments: JSON.stringify(toolInput),
  }
  const response = { id: 'resp-shared-fixture', model: modelId, object: 'response', created_at: 1 }
  return encodeEvents([
    ['response.created', { response: { ...response, status: 'in_progress', output: [] } }],
    ['response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', arguments: '' } }],
    ['response.function_call_arguments.delta', { output_index: 0, item_id: item.id, delta: item.arguments }],
    ['response.function_call_arguments.done', { output_index: 0, item_id: item.id, arguments: item.arguments }],
    ['response.output_item.done', { output_index: 0, item }],
    ['response.completed', { response: {
      ...response, status: 'completed', output: [item],
      usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 },
    } }],
  ])
}

export function sseBrowserNavigation(url: string): string {
  return responsesToolReply('mcp_linksense_browser__browser_navigate', { url })
}

export function sseResponse(text: string, model = 'fixture'): string {
  const response = { id: 'resp-1', model, created_at: 1, object: 'response' }
  const item = responseItem(text)
  return encodeEvents([
    ['response.created', { response: { ...response, status: 'in_progress', output: [] } }],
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
          ...response,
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
