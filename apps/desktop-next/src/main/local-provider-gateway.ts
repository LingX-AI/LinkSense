import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { streamAiSdkGateway } from '@linksense/ai-adapter/ai-sdk-gateway'
import { createParser, type EventSourceMessage } from 'eventsource-parser'
import { z } from 'zod'
import {
  ModelProtocolError,
  anthropicMessagesRequestToResponses,
  anthropicMessagesResponseToResponses,
  anthropicMessagesStreamToResponses,
  buildChatCompletionRequest,
  chatCompletionStreamToResponses,
  chatCompletionToResponse,
  responsesRequestToAnthropicMessages,
  responsesResponseToAnthropicMessages,
  responsesStreamToAnthropicMessages,
  rewriteResponsesPayload,
  translateResponsesRequest,
  type ResponsesStreamEvent,
  type ToolCompatibilityContext,
} from '@linksense/shared/model-gateway'
import {
  isContextLengthExceededError, isModelImagePart, modelGatewayErrorMessages, modelGatewayFailureCode,
  modelImageOmittedPlaceholder, nativeProviderFailureCode, omitUnsupportedModelImages,
} from '@linksense/shared'
import type { ModelProviderConfig, ModelProviderModel, ProviderProtocol } from '../shared/model-providers.ts'
import { describeFailureCause, failureText, safeFailureText } from '../shared/failure-message.ts'
import { anthropicBaseUrl, providerHeaders, readProviderError } from './model-providers.ts'

const maxRequestBody = 64 * 1024 * 1024
const requestTimeoutMs = 15 * 60_000
const maxSseEventCharacters = 16 * 1024 * 1024
const defaultAnthropicMaxTokens = 8_192
const responsesThinkingSignaturePrefix = 'linksense-responses:'
const gatewayRequestSchema = z.looseObject({ model: z.string().min(1), stream: z.boolean().nullish() })

type InboundProtocol = 'responses' | 'anthropic-messages'
type UpstreamPath = ProviderProtocol | 'count-tokens'

const turnRequest = z.strictObject({ release: z.string().regex(/^[\w-]{43}$/u).optional() })
interface ProviderTurn {
  owner: string
  latestRequest?: string
  expiry: NodeJS.Timeout
  failure?: { message: string; status?: number }
}

class GatewayHttpError extends Error {
  readonly detail?: string
  readonly upstreamStatus?: number
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, detail?: string, upstreamStatus?: number) {
    super(code)
    this.detail = detail
    this.upstreamStatus = upstreamStatus
    this.name = 'GatewayHttpError'
    this.status = status
    this.code = code
  }
}

export interface LocalProviderGateway {
  /** Base URL used by Responses clients such as Codex, Pi and DSH. */
  readonly url: string
  /** Issue or reuse the process-local token bound to one configured provider. */
  issueToken(providerId: string): string
  revokeProvider(providerId: string): void
  close(): Promise<void>
}

export interface LocalProviderGatewayOptions {
  resolveProvider(providerId: string): Promise<ModelProviderConfig | null>
  fetch?: typeof fetch
  requestBodyLimit?: number
  requestTimeoutMs?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function sameToken(actual: string | null, expected: string): boolean {
  if (actual === null) return false
  const left = Buffer.from(actual)
  const right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}

function requestToken(request: IncomingMessage): string | null {
  const authorization = request.headers.authorization
  if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) {
    return authorization.slice('Bearer '.length)
  }
  const apiKey = request.headers['x-api-key']
  return typeof apiKey === 'string' && apiKey !== '' ? apiKey : null
}

function safeHeaderValue(value: string | string[] | undefined): string | null {
  const text = Array.isArray(value) ? value[0] : value
  if (!text || text.length > 2_048 || /[\r\n]/u.test(text)) return null
  return text
}

function publicMessage(code: string): string {
  const messages: Readonly<Record<string, string>> = modelGatewayErrorMessages
  switch (code) {
    case 'invalid_gateway_token':
      return 'Invalid gateway credentials.'
    case 'model_not_authorized':
      return 'The requested model is not configured for this provider.'
    case 'model_provider_image_unsupported':
      return 'The selected model does not support image input.'
    case 'model_provider_unsupported_tool':
      return 'The selected provider protocol does not support this tool type.'
    case 'model_provider_unsupported_format':
      return 'The selected provider protocol does not support this output format.'
    case 'model_provider_unsupported_effort':
      return 'The selected provider protocol does not support this reasoning effort.'
    case 'model_provider_unsupported_content':
      return 'The selected provider protocol does not support this content type.'
    case 'context_length_exceeded':
      return 'The request exceeded the model context window.'
    case 'invalid_json':
      return 'The request body is invalid.'
    case 'unsupported_media_type':
      return 'The request content type is unsupported.'
    case 'not_found':
      return 'Not found.'
    case 'gateway_unavailable':
      return 'The model gateway is unavailable.'
    default:
      return Object.hasOwn(messages, code) ? messages[code] : modelGatewayErrorMessages.model_provider_error
  }
}

function anthropicErrorType(status: number): string {
  if (status === 401) return 'authentication_error'
  if (status === 402) return 'billing_error'
  if (status === 403) return 'permission_error'
  if (status === 404) return 'not_found_error'
  if (status === 409) return 'conflict_error'
  if (status === 413) return 'request_too_large'
  if (status === 429) return 'rate_limit_error'
  if (status === 504) return 'timeout_error'
  if (status === 529) return 'overloaded_error'
  if (status >= 500) return 'api_error'
  return 'invalid_request_error'
}

function upstreamStatusForInbound(status: number, inbound: InboundProtocol): number {
  if (status === 401 || status === 403 || status === 429) return status
  if (status === 408 || status === 504) return 504
  if (status === 529) return inbound === 'anthropic-messages' ? 529 : 502
  if (status >= 500) return 502
  if (status >= 400 && status <= 499) return status
  return 502
}

function protocolFailureCode(error: ModelProtocolError): string {
  switch (error.code) {
    case 'unsupported_image':
      return 'model_provider_image_unsupported'
    case 'unsupported_tool':
      return 'model_provider_unsupported_tool'
    case 'unsupported_format':
      return 'model_provider_unsupported_format'
    case 'unsupported_effort':
      return 'model_provider_unsupported_effort'
    case 'unsupported_content':
      return 'model_provider_unsupported_content'
    case 'invalid_request':
      return 'model_provider_invalid_request'
    case 'invalid_response':
      return 'model_provider_error'
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  if (response.destroyed || response.writableEnded) return
  if (response.headersSent) {
    response.end()
    return
  }
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(JSON.stringify(body))
}

function sendProtocolError(
  response: ServerResponse,
  inbound: InboundProtocol,
  status: number,
  code: string,
  requestId: string,
): void {
  const message = publicMessage(code)
  if (inbound === 'anthropic-messages') {
    sendJson(response, status, {
      type: 'error',
      error: { type: anthropicErrorType(status), code, message },
      request_id: requestId,
    })
    return
  }
  sendJson(response, status, {
    error: { type: 'model_gateway_error', code, message },
  })
}

async function readBody(request: IncomingMessage, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += bytes.byteLength
    if (size > limit) {
      request.resume()
      return null
    }
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}

async function* readUpstream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  limit = Infinity,
): AsyncGenerator<string> {
  const reader = body.getReader()
  const cancel = () => { void reader.cancel().catch(() => undefined) }
  signal.addEventListener('abort', cancel, { once: true })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  try {
    while (!signal.aborted) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > limit) throw new ModelProtocolError('invalid_response')
      yield decoder.decode(chunk.value, { stream: true })
    }
    signal.throwIfAborted()
    const rest = decoder.decode()
    if (rest) yield rest
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

async function readUpstreamJson(body: ReadableStream<Uint8Array>, limit: number, signal: AbortSignal): Promise<unknown> {
  let text = ''
  for await (const chunk of readUpstream(body, signal, limit)) text += chunk
  return JSON.parse(text)
}

function beginSse(response: ServerResponse): void {
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-content-type-options': 'nosniff',
  })
  response.flushHeaders()
}

async function writeChunk(response: ServerResponse, chunk: string): Promise<void> {
  if (response.destroyed || response.writableEnded) {
    throw new Error('model gateway client disconnected')
  }
  if (response.write(chunk)) return
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      response.off('drain', onDrain)
      response.off('close', onClose)
      response.off('error', onError)
    }
    const onDrain = () => {
      cleanup()
      resolve()
    }
    const onClose = () => {
      cleanup()
      reject(new Error('model gateway client disconnected'))
    }
    const onError = (error: Error) => {
      cleanup()
      reject(error)
    }
    response.once('drain', onDrain)
    response.once('close', onClose)
    response.once('error', onError)
  })
}

async function writeSse(
  response: ServerResponse,
  event: string,
  data: unknown,
): Promise<void> {
  await writeChunk(response, `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

async function* parseSse(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  protocol: ProviderProtocol,
): AsyncGenerator<EventSourceMessage> {
  const pending: EventSourceMessage[] = []
  const parser = createParser({
    maxBufferSize: maxSseEventCharacters,
    onError() { throw new ModelProtocolError('invalid_response') },
    onEvent(event) {
      if (event.data.length > maxSseEventCharacters) throw new ModelProtocolError('invalid_response')
      pending.push(event)
    },
  })
  for await (const text of readUpstream(body, signal)) {
    parser.feed(text)
    for (const event of pending) {
      // The translation bridges intentionally discard private provider error messages.
      if (protocol !== 'responses' && (event.event === 'error' || event.data.includes('"error"'))) {
        const data: unknown = JSON.parse(event.data)
        if (isRecord(data)) checkProviderResult(data, event.event)
      }
      yield event
    }
    pending.length = 0
  }
}

function checkProviderResult(data: Record<string, unknown>, event?: string): void {
  const response = isRecord(data.response) ? data.response : data
  if (event === 'error' || event === 'response.failed' || data.type === 'error' ||
      data.type === 'response.failed' || data.error != null || response.error != null || response.status === 'failed') {
    throw new GatewayHttpError(502, nativeProviderFailureCode(data) ?? 'model_provider_error', failureText(data))
  }
}

async function* nativeEvents(
  events: AsyncIterable<EventSourceMessage>,
  protocol: InboundProtocol,
): AsyncGenerator<ResponsesStreamEvent> {
  for await (const event of events) {
    if (event.data.trim() === '[DONE]') break
    const data: unknown = JSON.parse(event.data)
    if (!isRecord(data)) throw new ModelProtocolError('invalid_response')
    checkProviderResult(data, event.event)
    const name = event.event ?? stringValue(data.type)
    if (!name || /[\r\n]/u.test(name)) throw new ModelProtocolError('invalid_response')
    yield { event: name, data }
    if (protocol === 'responses'
      ? name === 'response.completed' || name === 'response.incomplete'
      : name === 'message_stop') return
  }
  throw new ModelProtocolError('invalid_response')
}

function isEventStream(contentType: string | null): boolean {
  return (contentType ?? '').toLowerCase().startsWith('text/event-stream')
}

function isJson(contentType: string | null): boolean {
  return (contentType ?? '').toLowerCase().startsWith('application/json')
}

function upstreamUrl(provider: ModelProviderConfig, path: UpstreamPath): string {
  const baseUrl = provider.baseUrl.replace(/\/+$/u, '')
  if (path === 'responses') return `${baseUrl}/responses`
  if (path === 'chat-completions') return `${baseUrl}/chat/completions`
  return anthropicBaseUrl(baseUrl) + (path === 'count-tokens' ? '/v1/messages/count_tokens' : '/v1/messages')
}

function providerModel(provider: ModelProviderConfig, id: string): ModelProviderModel | undefined {
  return provider.models.find(model => model.id === id)
    ?? (provider.source !== 'magpie' && provider.defaultModel === id && id ? { id, name: id } : undefined)
}

const effortOrder = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const

function constrainReasoningEffort(
  body: Record<string, unknown>,
  model: ModelProviderModel,
): void {
  if (!model.reasoning || !isRecord(body.reasoning)) return
  const effort = stringValue(body.reasoning.effort)
  if (!effort || model.reasoning.levels.includes(effort)) return
  const requestedIndex = effortOrder.findIndex(level => level === effort)
  if (requestedIndex < 0) return
  const supported = model.reasoning.levels
    .map(level => ({ level, index: effortOrder.findIndex(item => item === level) }))
    .filter(item => item.index >= 0 && item.index <= requestedIndex)
    .sort((left, right) => right.index - left.index)
  if (supported[0]) body.reasoning = { effort: supported[0].level }
  else delete body.reasoning
}

function containsImage(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsImage)
  if (!isRecord(value)) return false
  if (value.type === 'image' || isModelImagePart(value)) return true
  for (const [key, child] of Object.entries(value)) {
    if (
      key === 'tools' ||
      key === 'tool_choice' ||
      key === 'parameters' ||
      key === 'input_schema'
    ) {
      continue
    }
    if (containsImage(child)) return true
  }
  return false
}

function hasUserContent(content: unknown): boolean {
  if (typeof content === 'string') return content.trim() !== ''
  return Array.isArray(content) && content.some(part => isRecord(part) && (
    part.type === 'image' || isModelImagePart(part) || part.type === 'document' || part.type === 'input_file' ||
    ((part.type === 'text' || part.type === 'input_text') && stringValue(part.text)?.trim())
  ))
}

function omitAnthropicImage(block: unknown): unknown {
  return isRecord(block) && block.type === 'image'
    ? { type: 'text', text: modelImageOmittedPlaceholder }
    : block
}

function omitHistoricalImages(body: Record<string, unknown>, inbound: InboundProtocol): void {
  const items = inbound === 'responses' ? body.input : body.messages
  if (!Array.isArray(items)) return
  let currentStart = 0
  let assistantReplied = false
  for (const [index, item] of items.entries()) {
    if (!isRecord(item)) continue
    if (item.role === 'assistant' || (inbound === 'responses' &&
      (item.type === 'function_call' || item.type === 'custom_tool_call'))) {
      assistantReplied = true
    } else if (assistantReplied && item.role === 'user' && hasUserContent(item.content)) {
      assistantReplied = false
      // Anthropic can combine tool output and text in a continuation of the same turn.
      if (inbound === 'anthropic-messages' && Array.isArray(item.content) &&
        item.content.some(block => isRecord(block) && block.type === 'tool_result')) continue
      currentStart = index
    }
  }
  for (const item of items.slice(0, currentStart)) {
    if (!isRecord(item)) continue
    if (inbound === 'responses') {
      omitUnsupportedModelImages({ content: item.content, output: item.output })
    } else if (Array.isArray(item.content)) {
      item.content = item.content.map(block => {
        if (isRecord(block) && block.type === 'tool_result' && Array.isArray(block.content)) {
          return { ...block, content: block.content.map(omitAnthropicImage) }
        }
        return omitAnthropicImage(block)
      })
    }
  }
}

function isCallableTool(tool: unknown): boolean {
  return isRecord(tool) && (tool.type === 'function' || tool.type === 'custom') && Boolean(stringValue(tool.name)?.trim())
}

function isTranslatableTool(tool: unknown): boolean {
  if (!isRecord(tool)) return false
  if (tool.type === 'namespace') {
    return Boolean(stringValue(tool.name)?.trim()) && Array.isArray(tool.tools) && tool.tools.every(isCallableTool)
  }
  return tool.type === 'tool_search' || isCallableTool(tool)
}

function omitResponsesThinking(body: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(body.messages)) return body
  const messages = body.messages.flatMap((message: unknown) => {
    if (!isRecord(message) || message.role !== 'assistant' || !Array.isArray(message.content)) return [message]
    const content = message.content.filter((block: unknown) =>
      !isRecord(block) || block.type !== 'thinking' ||
      !stringValue(block.signature)?.startsWith(responsesThinkingSignaturePrefix))
    if (content.length === message.content.length) return [message]
    return content.length ? [{ ...message, content }] : []
  })
  return { ...body, messages }
}

function translateRequest(
  body: Record<string, unknown>,
  inbound: InboundProtocol,
  provider: ModelProviderConfig,
  model: ModelProviderModel,
  thinkingSignature: string | undefined,
): { body: Record<string, unknown>; context?: ToolCompatibilityContext } {
  const protocol = provider.protocol ?? 'responses'
  if (inbound === protocol) return { body: inbound === 'anthropic-messages' ? omitResponsesThinking(body) : body }
  // Namespace children lose their original type when the shared adapter flattens them.
  if (body.tools !== undefined &&
      (!Array.isArray(body.tools) || (inbound === 'responses' && !body.tools.every(isTranslatableTool)))) {
    throw new ModelProtocolError('unsupported_tool')
  }
  const translated = inbound === 'responses' ? translateResponsesRequest(body) : {
    body: anthropicMessagesRequestToResponses(body, {
      includeReasoning: Boolean(model.reasoning) || provider.source === 'magpie',
      thinkingSignature,
      omitRedundantToolContinuation: protocol === 'responses' && provider.source === undefined,
    }),
  }
  const payload = translated.body
  if (inbound === 'anthropic-messages' && isRecord(body.thinking) && body.thinking.type === 'disabled') {
    payload.reasoning = { effort: 'none' }
  }
  constrainReasoningEffort(payload, model)
  const limit = model.maxOutputTokens ?? (inbound === 'anthropic-messages' ? defaultAnthropicMaxTokens : undefined)
  if (limit && typeof payload.max_output_tokens === 'number') {
    payload.max_output_tokens = Math.min(payload.max_output_tokens, limit)
  }
  if (protocol === 'chat-completions') {
    const chat = buildChatCompletionRequest(payload, body.stream === true)
    // The shared Chat adapter omits unsupported tools. Desktop agents must know when a requested tool was lost.
    if ((Array.isArray(payload.tools) && payload.tools.length !== (Array.isArray(chat.tools) ? chat.tools.length : 0)) ||
        (payload.tool_choice !== undefined && payload.tool_choice !== 'auto' && payload.tool_choice !== 'none' && chat.tool_choice === undefined)) {
      throw new ModelProtocolError('unsupported_tool')
    }
    translated.body = chat
  } else if (protocol === 'anthropic-messages') {
    translated.body = responsesRequestToAnthropicMessages(payload, {
      defaultMaxTokens: model.maxOutputTokens ?? defaultAnthropicMaxTokens,
    })
  }
  return translated
}

function translateStream(
  events: AsyncIterable<EventSourceMessage>,
  protocol: ProviderProtocol,
  inbound: InboundProtocol,
  model: string,
  thinkingSignature: string | undefined,
): AsyncIterable<ResponsesStreamEvent> {
  if (protocol === inbound) return nativeEvents(events, inbound)
  const responses = protocol === 'chat-completions' ? chatCompletionStreamToResponses(events, model, true)
    : protocol === 'anthropic-messages' ? anthropicMessagesStreamToResponses(events, model)
      : nativeEvents(events, 'responses')
  return inbound === 'responses' ? responses : responsesStreamToAnthropicMessages(responses, model, { thinkingSignature })
}

function translateResult(
  value: Record<string, unknown>,
  protocol: ProviderProtocol,
  inbound: InboundProtocol,
  model: string,
  thinkingSignature: string | undefined,
  context?: ToolCompatibilityContext,
): Record<string, unknown> {
  if (protocol === inbound) return value
  const result = protocol === 'chat-completions' ? chatCompletionToResponse(value, model)
    : protocol === 'anthropic-messages' ? anthropicMessagesResponseToResponses(value, model)
      : value
  if (inbound === 'anthropic-messages') return responsesResponseToAnthropicMessages(result, model, { thinkingSignature })
  const rewritten = context ? rewriteResponsesPayload(result, context) : result
  if (!isRecord(rewritten)) throw new ModelProtocolError('invalid_response')
  return rewritten
}

async function writeCompletedResponsesAsSse(
  response: ServerResponse,
  result: Record<string, unknown>,
): Promise<void> {
  if ((result.status != null && result.status !== 'completed' && result.status !== 'incomplete') ||
      !Array.isArray(result.output) || !result.output.every(isRecord)) throw new ModelProtocolError('invalid_response')
  const incomplete = result.status === 'incomplete' || isRecord(result.incomplete_details)
  const output = result.output.filter(item => {
    if (item.type !== 'function_call' && item.type !== 'custom_tool_call' && item.type !== 'tool_search_call') return true
    if (incomplete) return false
    if (item.status != null && item.status !== 'completed') throw new ModelProtocolError('invalid_response')
    if (item.type === 'function_call' && (!stringValue(item.call_id) || !stringValue(item.name) ||
        typeof item.arguments !== 'string' || !isRecord(JSON.parse(item.arguments)))) {
      throw new ModelProtocolError('invalid_response')
    }
    return true
  })
  beginSse(response)
  let sequence = 0
  const inProgress = { ...result, status: 'in_progress', output: [], output_text: '', incomplete_details: null }
  await writeSse(response, 'response.created', {
    type: 'response.created',
    sequence_number: sequence++,
    response: inProgress,
  })
  await writeSse(response, 'response.in_progress', {
    type: 'response.in_progress',
    sequence_number: sequence++,
    response: inProgress,
  })
  for (const [outputIndex, item] of output.entries()) {
    const inProgressItem = {
      ...item, status: 'in_progress',
      ...(item.type === 'message' && { content: [] }),
      ...(item.type === 'function_call' && { arguments: '' }),
    }
    await writeSse(response, 'response.output_item.added', {
      type: 'response.output_item.added',
      output_index: outputIndex,
      sequence_number: sequence++,
      item: inProgressItem,
    })
    if (item.type === 'message' && Array.isArray(item.content)) {
      const parts = item.content.filter(isRecord)
      for (const [contentIndex, part] of parts.entries()) {
        if (part.type !== 'output_text' && part.type !== 'text') continue
        const text = typeof part.text === 'string' ? part.text : ''
        await writeSse(response, 'response.content_part.added', {
          type: 'response.content_part.added',
          item_id: item.id,
          output_index: outputIndex,
          content_index: contentIndex,
          sequence_number: sequence++,
          part: { type: 'output_text', text: '', annotations: [] },
        })
        if (text !== '') {
          await writeSse(response, 'response.output_text.delta', {
            type: 'response.output_text.delta',
            item_id: item.id,
            output_index: outputIndex,
            content_index: contentIndex,
            sequence_number: sequence++,
            delta: text,
          })
        }
        await writeSse(response, 'response.output_text.done', {
          type: 'response.output_text.done',
          item_id: item.id,
          output_index: outputIndex,
          content_index: contentIndex,
          sequence_number: sequence++,
          text,
        })
        await writeSse(response, 'response.content_part.done', {
          type: 'response.content_part.done',
          item_id: item.id,
          output_index: outputIndex,
          content_index: contentIndex,
          sequence_number: sequence++,
          part,
        })
      }
    }
    if (item.type === 'function_call') {
      const args = item.arguments
      await writeSse(response, 'response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        item_id: item.id,
        output_index: outputIndex,
        sequence_number: sequence++,
        delta: args,
      })
      await writeSse(response, 'response.function_call_arguments.done', {
        type: 'response.function_call_arguments.done',
        item_id: item.id,
        output_index: outputIndex,
        sequence_number: sequence++,
        arguments: args,
      })
    }
    await writeSse(response, 'response.output_item.done', {
      type: 'response.output_item.done',
      output_index: outputIndex,
      sequence_number: sequence++,
      item,
    })
  }
  const terminal = incomplete ? 'response.incomplete' : 'response.completed'
  await writeSse(response, terminal, {
    type: terminal,
    sequence_number: sequence,
    response: { ...result, output },
  })
  response.end()
}

async function writeAnthropicMessageAsSse(
  response: ServerResponse,
  message: Record<string, unknown>,
  thinkingSignature: string | undefined,
): Promise<void> {
  if (!Array.isArray(message.content) || !message.content.every(isRecord)) throw new ModelProtocolError('invalid_response')
  const content = message.content.filter(block => {
    if (block.type !== 'tool_use') return true
    if (message.stop_reason === 'max_tokens' || message.stop_reason === 'model_context_window_exceeded' ||
        message.stop_reason === 'refusal') return false
    if (message.stop_reason !== 'tool_use' || !stringValue(block.id) || !stringValue(block.name) || !isRecord(block.input)) {
      throw new ModelProtocolError('invalid_response')
    }
    return true
  })
  beginSse(response)
  const usage = isRecord(message.usage) ? message.usage : {}
  await writeSse(response, 'message_start', {
    type: 'message_start',
    message: {
      ...message,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage,
    },
  })
  let index = 0
  for (const block of content) {
    if (block.type === 'text' || (thinkingSignature && block.type === 'thinking')) {
      const kind = block.type
      const text = stringValue(block[kind]) ?? ''
      await writeSse(response, 'content_block_start', {
        type: 'content_block_start',
        index,
        content_block: kind === 'thinking' ? { type: kind, thinking: '', signature: '' } : { type: kind, text: '' },
      })
      if (text !== '') {
        await writeSse(response, 'content_block_delta', {
          type: 'content_block_delta',
          index,
          delta: { type: `${kind}_delta`, [kind]: text },
        })
      }
      if (kind === 'thinking') {
        await writeSse(response, 'content_block_delta', {
          type: 'content_block_delta',
          index,
          delta: { type: 'signature_delta', signature: thinkingSignature },
        })
      }
      await writeSse(response, 'content_block_stop', {
        type: 'content_block_stop',
        index,
      })
      index += 1
      continue
    }
    if (block.type === 'tool_use') {
      const { id, name, input } = block
      await writeSse(response, 'content_block_start', {
        type: 'content_block_start',
        index,
        content_block: { type: 'tool_use', id, name, input: {} },
      })
      await writeSse(response, 'content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: {
          type: 'input_json_delta',
          partial_json: JSON.stringify(input),
        },
      })
      await writeSse(response, 'content_block_stop', {
        type: 'content_block_stop',
        index,
      })
      index += 1
    }
  }
  await writeSse(response, 'message_delta', {
    type: 'message_delta',
    delta: {
      stop_reason: message.stop_reason ?? 'end_turn',
      stop_sequence: message.stop_sequence ?? null,
    },
    usage,
  })
  await writeSse(response, 'message_stop', { type: 'message_stop' })
  response.end()
}

class LocalProviderGatewayRuntime implements LocalProviderGateway {
  private readonly options: LocalProviderGatewayOptions
  private readonly server: Server
  private readonly fetchImpl: typeof fetch
  private readonly turns = new Map<string, ProviderTurn>()
  private readonly tokensByProvider = new Map<string, string>()
  private readonly providersByToken = new Map<string, { providerId: string; revoked: AbortController }>()
  private readonly sockets = new Set<import('node:net').Socket>()
  private listeningUrl: string | null = null
  private closing = false

  constructor(options: LocalProviderGatewayOptions) {
    this.options = options
    this.fetchImpl = options.fetch ?? fetch
    this.server = createServer((request, response) => {
      const requestId = randomBytes(12).toString('hex')
      void this.handleRequest(request, response, requestId).catch(() => {
        this.handleUnexpectedFailure(request, response, requestId)
      })
    })
    this.server.on('connection', (socket) => {
      this.sockets.add(socket)
      socket.once('close', () => this.sockets.delete(socket))
    })
  }

  get url(): string {
    if (!this.listeningUrl) throw new Error('provider gateway has not started')
    return this.listeningUrl
  }

  async start(): Promise<void> {
    if (this.listeningUrl) throw new Error('provider gateway already started')
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        this.server.off('listening', onListening)
        reject(error)
      }
      const onListening = () => {
        this.server.off('error', onError)
        resolve()
      }
      this.server.once('error', onError)
      this.server.once('listening', onListening)
      this.server.listen(0, '127.0.0.1')
    })
    const address = this.server.address() as AddressInfo
    this.listeningUrl = `http://127.0.0.1:${address.port}/v1`
  }

  issueToken(providerId: string): string {
    const existing = this.tokensByProvider.get(providerId)
    if (existing) return existing
    const token = randomBytes(32).toString('base64url')
    this.tokensByProvider.set(providerId, token)
    this.providersByToken.set(token, { providerId, revoked: new AbortController() })
    return token
  }

  revokeProvider(providerId: string): void {
    const token = this.tokensByProvider.get(providerId)
    if (!token) return
    const grant = this.providersByToken.get(token)
    this.tokensByProvider.delete(providerId)
    this.providersByToken.delete(token)
    for (const [key, turn] of this.turns) if (turn.owner === token) this.releaseTurn(key)
    grant?.revoked.abort()
  }

  private releaseTurn(token: string) {
    clearTimeout(this.turns.get(token)?.expiry)
    this.turns.delete(token)
  }

  // The worker keeps the owner token private. Each SDK gets a separate, short-lived
  // grant so its wire error stays generic and simultaneous chats never share a reason.
  private exchangeTurn(owner: string, body: unknown, response: ServerResponse) {
    const request = turnRequest.safeParse(body)
    if (!request.success) throw new GatewayHttpError(400, 'model_provider_invalid_request')
    const { release } = request.data
    if (release) {
      const turn = this.turns.get(release)
      if (!turn || !sameToken(owner, turn.owner)) throw new GatewayHttpError(403, 'model_not_authorized')
      this.releaseTurn(release)
      return sendJson(response, 200, turn.failure ?? {})
    }
    const token = randomBytes(32).toString('base64url')
    // Reap abandoned grants if a worker crashes before releasing its turn.
    const expiry = setTimeout(() => this.releaseTurn(token), 24 * 60 * 60_000).unref()
    this.turns.set(token, { owner, expiry })
    sendJson(response, 200, { token })
  }

  async close(): Promise<void> {
    if (this.closing) return
    this.closing = true
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()
    for (const id of this.tokensByProvider.keys()) this.revokeProvider(id)
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve())
    })
  }

  private async fetchUpstream(
    provider: ModelProviderConfig,
    path: UpstreamPath,
    body: Record<string, unknown>,
    signal: AbortSignal,
    requestHeaders: IncomingMessage['headers'],
    inbound: InboundProtocol,
  ): Promise<Response> {
    const protocol = provider.protocol ?? 'responses'
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: body.stream === true ? 'text/event-stream' : 'application/json',
      'user-agent': 'LinkSense-Desktop-Model-Gateway/1.0',
      ...providerHeaders(provider.apiKey, protocol, provider.anthropicAuth),
    }
    if (protocol === 'anthropic-messages') {
      const beta = safeHeaderValue(requestHeaders['anthropic-beta'])
      if (beta) headers['anthropic-beta'] = beta
    }
    signal.throwIfAborted()
    let upstream: Response
    try {
      upstream = await this.fetchImpl(upstreamUrl(provider, path), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
        redirect: 'error',
      })
    } catch (error) {
      if (signal.aborted) throw new GatewayHttpError(504, 'model_provider_timeout')
      throw new GatewayHttpError(502, 'model_provider_unavailable', describeFailureCause(error, provider.apiKey))
    }
    if (!upstream.ok) {
      const payload = await readProviderError(upstream, signal)
      const detail = failureText(payload) || 'HTTP ' + upstream.status + ' ' + upstream.statusText
      if (isContextLengthExceededError(payload, upstream.status)) {
        throw new GatewayHttpError(400, 'context_length_exceeded', detail, upstream.status)
      }
      throw new GatewayHttpError(
        upstreamStatusForInbound(upstream.status, inbound),
        modelGatewayFailureCode(upstream.status), detail, upstream.status,
      )
    }
    return upstream
  }

  private async handleRequest(
    request: IncomingMessage,
    response: ServerResponse,
    requestId: string,
  ): Promise<void> {
    const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1')
    const pathname = requestUrl.pathname
    const exchange = pathname === '/v1/turn'
    const aiSdk = pathname === '/v1/v4/ai/language-model' || pathname === '/v4/ai/language-model'
    const inbound: InboundProtocol | null =
      exchange || aiSdk || pathname === '/v1/responses' || pathname === '/responses'
        ? 'responses'
        : pathname === '/v1/messages' ||
            pathname === '/messages' ||
            pathname === '/v1/messages/count_tokens' ||
            pathname === '/messages/count_tokens'
          ? 'anthropic-messages'
          : null
    if (this.closing) {
      sendProtocolError(response, inbound ?? 'responses', 503, 'gateway_unavailable', requestId)
      return
    }
    if (!inbound) {
      sendProtocolError(response, 'responses', 404, 'not_found', requestId)
      return
    }
    const countOnly = pathname.endsWith('/count_tokens')
    if (
      request.method !== 'POST' ||
      (requestUrl.search !== '' &&
        !(inbound === 'anthropic-messages' && requestUrl.search === '?beta=true'))
    ) {
      sendProtocolError(response, inbound, 404, 'not_found', requestId)
      return
    }
    if (request.headers.host !== '127.0.0.1:' + request.socket.localPort) {
      sendProtocolError(response, inbound, 404, 'not_found', requestId)
      return
    }
    const contentType = (request.headers['content-type'] ?? '').split(';', 1)[0]?.trim()
    if (contentType !== 'application/json') {
      sendProtocolError(response, inbound, 415, 'unsupported_media_type', requestId)
      return
    }
    const token = requestToken(request)
    const turn = token ? this.turns.get(token) : undefined
    const owner = turn?.owner ?? token
    const grant = owner ? this.providersByToken.get(owner) : undefined
    if (!token || !grant || !sameToken(owner, this.tokensByProvider.get(grant.providerId) ?? '')) {
      sendProtocolError(response, inbound, 401, 'invalid_gateway_token', requestId)
      return
    }
    if (exchange && turn) return sendProtocolError(response, inbound, 403, 'model_not_authorized', requestId)
    const body = await readBody(request, exchange ? 256 : this.options.requestBodyLimit ?? maxRequestBody)
    if (body === null) {
      sendProtocolError(response, inbound, 413, 'request_body_too_large', requestId)
      return
    }
    let json: unknown
    try {
      json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
    } catch {
      sendProtocolError(response, inbound, 400, 'invalid_json', requestId)
      return
    }
    if (grant.revoked.signal.aborted) {
      sendProtocolError(response, inbound, 401, 'invalid_gateway_token', requestId)
      return
    }
    const controller = new AbortController()
    const signal = AbortSignal.any([
      controller.signal,
      grant.revoked.signal,
      AbortSignal.timeout(this.options.requestTimeoutMs ?? requestTimeoutMs),
    ])
    const abort = () => controller.abort()
    response.once('close', abort)
    if (turn && !countOnly && !aiSdk) {
      turn.expiry.refresh()
      turn.latestRequest = requestId
      delete turn.failure
    }
    let providerKey = ''
    try {
      if (exchange) return this.exchangeTurn(token, json, response)
      if (aiSdk) {
        // The inner /responses request enforces the provider, model and image policy once.
        const result = await streamAiSdkGateway({
          baseURL: this.url, token, model: request.headers['ai-language-model-id'], body: json, signal,
        })
        if ('status' in result) throw new GatewayHttpError(result.status, result.code)
        beginSse(response)
        for await (const part of result.stream) {
          signal.throwIfAborted()
          if (part.type === 'error') throw new GatewayHttpError(502, 'model_provider_error')
          await writeSse(response, 'message', part)
        }
        response.end()
        return
      }
      const payload = gatewayRequestSchema.safeParse(json)
      if (!payload.success) throw new GatewayHttpError(400, 'model_provider_invalid_request')
      const parsed = payload.data
      const provider = await this.options.resolveProvider(grant.providerId)
        .catch(error => { throw new GatewayHttpError(503, 'model_provider_unavailable', describeFailureCause(error)) })
      signal.throwIfAborted()
      if (!provider || provider.id !== grant.providerId) throw new GatewayHttpError(403, 'model_not_authorized')
      providerKey = provider.apiKey
      const requested = parsed.model
      const model = providerModel(provider, requested) ??
        (inbound === 'anthropic-messages' && requested.endsWith('[1m]') ? providerModel(provider, requested.slice(0, -4)) : undefined)
      if (!model) throw new GatewayHttpError(403, 'model_not_authorized')
      if (model.supportsImageInput === false && containsImage(parsed)) {
        omitHistoricalImages(parsed, inbound)
        if (containsImage(parsed)) throw new GatewayHttpError(422, 'model_provider_image_unsupported')
      }
      parsed.model = model.id
      const protocol = provider.protocol ?? 'responses'
      if (countOnly && protocol !== 'anthropic-messages') {
        // shortcut: approximate UTF-8 size without inference until the upstream offers compatible counting.
        sendJson(response, 200, { input_tokens: Math.max(1, Math.ceil(Buffer.byteLength(JSON.stringify(parsed)) / 4)) })
        return
      }
      const streaming = !countOnly && parsed.stream === true
      // Carry the route marker in the signature field so replay can distinguish upstreams.
      const thinkingSignature = inbound === 'anthropic-messages' && protocol === 'responses' && provider.source === undefined
        ? responsesThinkingSignaturePrefix + createHash('sha256')
          .update(JSON.stringify([provider.id, upstreamUrl(provider, protocol), model.id])).digest('base64url')
        : undefined
      const { body: upstreamBody, context } = translateRequest(parsed, inbound, provider, model, thinkingSignature)
      const upstream = await this.fetchUpstream(
        provider, countOnly ? 'count-tokens' : protocol, upstreamBody, signal, request.headers, inbound,
      )
      const contentType = upstream.headers.get('content-type')
      if (!upstream.body) throw new ModelProtocolError('invalid_response')
      if (streaming && isEventStream(contentType)) {
        beginSse(response)
        const events = parseSse(upstream.body, signal, protocol)
        for await (const event of translateStream(events, protocol, inbound, model.id, thinkingSignature)) {
          signal.throwIfAborted()
          const data = context ? rewriteResponsesPayload(event.data, context) : event.data
          if (isRecord(data)) await writeSse(response, event.event, data)
        }
        response.end()
        return
      }
      if (!isJson(contentType)) {
        void upstream.body.cancel().catch(() => undefined)
        throw new ModelProtocolError('invalid_response')
      }
      const value = await readUpstreamJson(
        upstream.body, countOnly ? 4096 : this.options.requestBodyLimit ?? maxRequestBody, signal,
      )
      if (!isRecord(value)) throw new ModelProtocolError('invalid_response')
      checkProviderResult(value)
      if (countOnly) {
        const count = value.input_tokens
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) throw new ModelProtocolError('invalid_response')
        sendJson(response, 200, { input_tokens: count })
        return
      }
      const result = translateResult(value, protocol, inbound, model.id, thinkingSignature, context)
      if (!streaming) sendJson(response, 200, result)
      else if (inbound === 'responses') await writeCompletedResponsesAsSse(response, result)
      else await writeAnthropicMessageAsSse(response, result, thinkingSignature)
    } catch (error) {
      if (response.destroyed || response.writableEnded) return
      const failure = grant.revoked.signal.aborted ? new GatewayHttpError(401, 'invalid_gateway_token')
        : signal.aborted ? new GatewayHttpError(504, 'model_provider_timeout')
        : error instanceof GatewayHttpError ? error
        : error instanceof ModelProtocolError
          ? new GatewayHttpError(error.code === 'invalid_response' ? 502 : 400, protocolFailureCode(error))
          : new GatewayHttpError(502, 'model_provider_error')
      const { status, code } = failure
      if (turn?.latestRequest === requestId && !signal.aborted && failure.detail) {
        const message = safeFailureText(failure.detail, providerKey, token, turn.owner)
        turn.failure = { message, ...(failure.upstreamStatus && { status: failure.upstreamStatus }) }
      }
      if (response.headersSent) {
        if (aiSdk) {
          await writeSse(response, 'message', { type: 'error', error: publicMessage(code) }).catch(() => undefined)
        } else if (inbound === 'anthropic-messages') {
          await writeSse(response, 'error', {
            type: 'error',
            error: { type: 'api_error', code, message: publicMessage(code) },
          }).catch(() => undefined)
        } else {
          await writeSse(response, 'response.failed', {
            type: 'response.failed',
            response: {
              status: 'failed',
              error: { code, message: publicMessage(code) },
            },
          }).catch(() => undefined)
        }
        response.end()
        return
      }
      sendProtocolError(response, inbound, status, code, requestId)
    } finally {
      controller.abort()
      response.off('close', abort)
    }
  }

  private handleUnexpectedFailure(
    request: IncomingMessage,
    response: ServerResponse,
    requestId: string,
  ): void {
    if (response.destroyed || response.writableEnded) return
    const inbound: InboundProtocol =
      (request.url ?? '').includes('/messages') ? 'anthropic-messages' : 'responses'
    sendProtocolError(response, inbound, 502, 'model_provider_error', requestId)
  }

}

export async function startLocalProviderGateway(
  options: LocalProviderGatewayOptions,
): Promise<LocalProviderGateway> {
  const gateway = new LocalProviderGatewayRuntime(options)
  await gateway.start()
  return gateway
}
