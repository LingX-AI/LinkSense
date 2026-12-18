import { createHash } from 'node:crypto'
import path from 'node:path'
import { anthropicBaseUrl, type SharedModelConfig } from './model-providers.ts'
import { writePrivateFile } from './local-credentials.ts'

/** An ephemeral CLI patch uses the native DSH provider registry; never modify ~/.dsh. */
export async function prepareDshSharedModel(dataDir: string, taskId: string, config: SharedModelConfig) {
  const provider = 'linksense-' + config.providerId
  const api = config.protocol === 'anthropic-messages' ? 'anthropic-messages'
    : config.protocol === 'responses' ? 'openai-responses' : 'openai-completions'
  const models = config.models.map(model => ({
    id: model.id,
    name: model.name,
    contextWindow: model.contextWindow ?? 128_000,
    maxTokens: model.maxOutputTokens ?? 16_384,
    input: model.supportsImageInput ? ['text', 'image'] : ['text'],
    ...(model.reasoning && {
      reasoningEfforts: Object.fromEntries(model.reasoning.levels.map(level => [level, level])),
    }),
  }))
  const route = {
    api,
    baseURL: api === 'anthropic-messages' ? anthropicBaseUrl(config.baseUrl) : config.baseUrl,
    apiKeyEnv: 'LINKSENSE_SHARED_MODEL_KEY',
    models,
  }
  const patch = [
    { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { [provider]: route } } },
    { id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model', config: { provider, model: config.defaultModel } },
    { id: 'acp', name: '@deepseek-ai/dsh-acp', config: { provider, model: config.defaultModel, streamAssistantText: true } },
  ]
  const runtimeHome = path.join(dataDir, 'runtime', 'dsh-models',
    createHash('sha256').update(taskId).digest('hex'))
  const patchPath = path.join(runtimeHome, 'provider.json')
  await writePrivateFile(patchPath, JSON.stringify(patch))
  return { ...config, apiKey: config.apiKey || 'linksense-local', patchPath, runtimeHome }
}
