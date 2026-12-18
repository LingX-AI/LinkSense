import { createHash } from 'node:crypto'
import path from 'node:path'
import { reasoningEffortValues } from '@linksense/shared'
import type { SharedModelConfig } from './model-providers.ts'
import { writePrivateFile } from './local-credentials.ts'

function dshReasoningEfforts(levels: readonly string[]): Record<string, string> | false {
  // DSH rejects the whole provider for an unknown selector or an off-only map.
  const supported = reasoningEffortValues.filter(level => level !== 'ultra' && levels.includes(level))
  if (!supported.length) return false
  const efforts: Record<string, string> = Object.fromEntries(supported.map(level => [level, level]))
  if (levels.includes('off')) efforts.off = 'off'
  else if (levels.includes('none')) efforts.off = 'none'
  return efforts
}

/** An ephemeral CLI patch uses the native DSH provider registry; never modify ~/.dsh. */
export async function prepareDshSharedModel(dataDir: string, taskId: string, config: SharedModelConfig) {
  if (config.protocol !== 'responses' || !config.apiKey) throw new Error('MODEL_PROVIDER_INCOMPATIBLE')
  const provider = 'linksense-' + config.providerId
  const models = config.models.map(model => ({
    id: model.id,
    name: model.name,
    contextWindow: model.contextWindow ?? 128_000,
    maxTokens: model.maxOutputTokens ?? 16_384,
    input: model.supportsImageInput ? ['text', 'image'] : ['text'],
    ...(model.reasoning && { reasoningEfforts: dshReasoningEfforts(model.reasoning.levels) }),
  }))
  const route = {
    api: 'openai-responses',
    baseURL: config.baseUrl,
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
  return { ...config, patchPath, runtimeHome }
}
