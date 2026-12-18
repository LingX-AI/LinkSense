import { pathToFileURL } from 'node:url'
import {
  sideChatReplyLimit,
  type SideChatAttachment,
  type SideChatLocalRequest,
  type SideChatReference,
} from '../shared/side-chat.ts'
import { sideChatPrompt } from '../shared/side-chat-context.ts'
import type { CodexModelConfig, SharedModelConfig } from './model-providers.ts'
import { CodexDriver } from './runtime/codex.ts'
import { ClaudeDriver } from './runtime/claude.ts'
import type { ObjectValue, RuntimeSink } from './runtime/protocol.ts'
import { sideChatMainToolName, sideChatMcpServerName } from './side-chat-tool-host.ts'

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
  resolveModel: () => Promise<CodexModelConfig>, signal: AbortSignal, report: (text: string) => void,
  mainChatToolUrl?: string, references?: SideChatReference[],
  resolveSharedModel?: () => Promise<SharedModelConfig>,
): Promise<string> {
  const text = sideChatPrompt(messages, input, references)
  const parts = new Map<string, string>()
  let result = ''
  let reportTimer: ReturnType<typeof setTimeout> | undefined
  const sink: RuntimeSink = {
    config: () => {},
    event: () => {},
    request: async method => {
      if (method === 'model-provider.resolve') {
        const config = await resolveModel()
        signal.throwIfAborted()
        return config
      }
      if (method === 'shared-model-provider.resolve') {
        if (!resolveSharedModel) throw new Error('MODEL_PROVIDER_REQUIRED')
        const config = await resolveSharedModel()
        signal.throwIfAborted()
        return config
      }
      return method === 'permission.request' ? { option_id: 'deny' } : { action: 'cancel' }
    },
    part: (key, part) => {
      if (part.type !== 'text' || signal.aborted) return
      parts.set(key, part.text.slice(0, sideChatReplyLimit))
      if (reportTimer) return
      reportTimer = setTimeout(() => {
        reportTimer = undefined
        result = [...parts.values()].join('\n\n').slice(0, sideChatReplyLimit)
        if (!signal.aborted) report(result)
      }, 40)
    },
  }
  const linkedMcp = mainChatToolUrl
    ? () => Promise.resolve({
        [`mcp_servers.${sideChatMcpServerName}`]: {
          url: mainChatToolUrl,
          enabled_tools: [sideChatMainToolName],
          default_tools_approval_mode: 'approve',
          tools: { [sideChatMainToolName]: { approval_mode: 'approve' } },
          required: false,
        },
      })
    : undefined
  const driver = input.agent === 'codex'
    ? new CodexDriver(sink, linkedMcp, env)
    : new ClaudeDriver(sink, env, mainChatToolUrl)
  const abort = () => driver.close()
  signal.throwIfAborted()
  signal.addEventListener('abort', abort, { once: true })
  try {
    await driver.open({ cwd, config: { model: input.model, thought_level: input.effort } })
    signal.throwIfAborted()
    await driver.prompt(sideChatPromptBlocks(text, input.attachments ?? []))
    signal.throwIfAborted()
    result = [...parts.values()].join('\n\n').trim().slice(0, sideChatReplyLimit)
    if (!result) throw new Error('SIDE_CHAT_EMPTY_REPLY')
    return result
  } finally {
    clearTimeout(reportTimer)
    signal.removeEventListener('abort', abort)
    driver.close()
  }
}
