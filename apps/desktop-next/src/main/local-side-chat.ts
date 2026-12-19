import { pathToFileURL } from 'node:url'
import {
  sideChatReplyLimit,
  type SideChatAttachment,
  type SideChatLocalRequest,
  type SideChatReference,
} from '../shared/side-chat.ts'
import { sideChatPrompt } from '../shared/side-chat-context.ts'
import type { SharedModelConfig } from './model-providers.ts'
import { JsonRpcProcess } from './runtime/json-rpc.ts'
import { object, string, type ObjectValue } from './runtime/protocol.ts'

export function sideChatPromptBlocks(text: string, attachments: SideChatAttachment[]): ObjectValue[] {
  return [
    { type: 'text', text },
    ...attachments.map(attachment => attachment.type === 'image'
      ? { type: 'image', mimeType: attachment.mime_type, data: attachment.data }
      : { type: 'resource_link', name: attachment.name, uri: pathToFileURL(attachment.path).href }),
  ]
}

export async function runLocalSideChat(
  input: SideChatLocalRequest, messages: unknown, cwd: string, env: NodeJS.ProcessEnv,
  resolveModel: () => Promise<SharedModelConfig>, signal: AbortSignal, report: (text: string) => void,
  mainChatToolUrl?: string, references?: SideChatReference[],
): Promise<string> {
  signal.throwIfAborted()
  if (!env.LINKSENSE_HARNESS_WORKER) throw new Error('HARNESS_WORKER_UNAVAILABLE')
  if (input.agent !== 'codex' && input.agent !== 'claude') throw new Error('SIDE_CHAT_AGENT_UNAVAILABLE')
  const text = sideChatPrompt(messages, input, references)
  const parts = new Map<string, string>()
  let reportTimer: ReturnType<typeof setTimeout> | undefined
  const reply = () => [...parts.values()].join('\n\n').slice(0, sideChatReplyLimit)
  const opened = new JsonRpcProcess(
    process.execPath, [env.LINKSENSE_HARNESS_WORKER, input.agent, '--side-chat'], message => {
      const params = object(message.params)
      if (message.method === 'shared-model-provider.resolve') {
        void resolveModel().then(result => {
          if (!signal.aborted) opened.send({ id: message.id, result })
        }).catch(error => {
          if (!signal.aborted) opened.send({ id: message.id, result: { error: error instanceof Error ? error.message : 'MODEL_PROVIDER_KEY_UNAVAILABLE' } })
        })
      } else if (message.method === 'permission.request' || message.method === 'elicitation.request') {
        opened.send({ id: message.id, result: { action: 'cancel', option_id: null } })
      } else if (message.method === 'runtime.part') {
        const part = object(params.part)
        if (part.type !== 'text' || signal.aborted) return
        parts.set(string(params.key), string(part.text).slice(0, sideChatReplyLimit))
        reportTimer ??= setTimeout(() => {
          reportTimer = undefined
          if (!signal.aborted) report(reply())
        }, 40)
      }
    }, () => {}, {
      ...env,
      ...(mainChatToolUrl && { LINKSENSE_SIDE_CHAT_MCP_URL: mainChatToolUrl }),
    },
  )
  const abort = () => opened.close()
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  try {
    await opened.request('session.open', { cwd, config: { model: input.model, thought_level: input.effort } })
    signal.throwIfAborted()
    await opened.request('turn.start', { input: sideChatPromptBlocks(text, input.attachments ?? []) }, 300_000)
    signal.throwIfAborted()
    const result = reply().trim()
    if (!result) throw new Error('SIDE_CHAT_EMPTY_REPLY')
    return result
  } finally {
    clearTimeout(reportTimer)
    signal.removeEventListener('abort', abort)
    opened.close()
  }
}
