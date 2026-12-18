import type { AgentConfigOption, AgentId, Attachment } from '../../shared/protocol'

type SelectOption = Extract<AgentConfigOption, { type: 'select' }>
type Choice = SelectOption['options'][number]

export function localRuntimeError(message: string, t: (key: string) => string): string {
  if (message === 'PI_UNAVAILABLE') return t('models.piFailed')
  if (message === 'MAGPIE_UNAVAILABLE') return t('models.magpieOffline')
  if (message === 'MAGPIE_MODEL_MISSING') return t('models.magpieMissing')
  if (message === 'DSH_ACCOUNT_REQUIRED') return t('models.dshLogin')
  if (message === 'DSH_UNAVAILABLE') return t('models.dshFailed')
  if (message.includes('MODEL_PROVIDER_INCOMPATIBLE')) return t('models.sharedIncompatible')
  if (message.includes('MODEL_PROVIDER_MODEL_MISSING')) return t('models.sharedMissing')
  if (message.includes('MODEL_PROVIDER_DRAFT_ONLY')) return t('models.sharedDraftOnly')
  if (message.includes('MODEL_PROVIDER_KEY_UNAVAILABLE')) return t('models.keyUnavailable')
  if (message.includes('MODEL_PROVIDER_SAVE_FAILED')) return t('providerForm.saveFailed')
  if (message === 'CLAUDE_EFFORT_NOT_APPLIED') return t('chat.model.save')
  if (message === 'CONTEXT_COMPACTION_UNAVAILABLE') return t('contextUsage.updateFailed')
  return message
}

export function nativeSharedModelValue(agent: AgentId, provider: string, model: string): string {
  if (agent === 'pi') return `linksense-${provider}/${model}`
  if (agent === 'dsh') return JSON.stringify([`linksense-${provider}`, model])
  return model
}

export function isDefaultModelChoice(choice: Choice): boolean {
  return choice.value === 'default'
}

function aliasTarget(option: SelectOption, alias: Choice) {
  return option.options.find(choice => !isDefaultModelChoice(choice) &&
    !!alias.description && (alias.description === choice.name || alias.description === choice.value))
}

/** Older sessions can identify the default by description instead of resolvedModel. */
export function displayedModelChoices(agent: AgentId, option: SelectOption): Choice[] {
  if (agent !== 'claude') return option.options
  return option.options.filter(choice => !isDefaultModelChoice(choice) || !aliasTarget(option, choice))
}

/** Resolve Claude's provider-default alias to the explicit model shown in the UI. */
export function displayedCurrentModel(agent: AgentId, option: SelectOption): Choice | undefined {
  const current = option.options.find((choice) => choice.value === option.current_value)
  if (agent === 'claude' && current && isDefaultModelChoice(current)) {
    return aliasTarget(option, current) ?? current
  }
  return current
}

export function blocksImageInput(
  agent: AgentId | null,
  model: SelectOption | undefined,
  attachments: readonly Pick<Attachment, 'type'>[],
): boolean {
  return agent === 'codex' && !!model && attachments.some(file => file.type === 'image') &&
    displayedCurrentModel(agent, model)?.supportsImageInput === false
}

export function filterModels<T extends Pick<Choice, 'name' | 'value' | 'description'>>(models: T[], query: string): T[] {
  const term = query.trim().toLocaleLowerCase()
  if (!term) return models
  return models.filter(({ name, value, description }) =>
    name.toLocaleLowerCase().includes(term) || value.toLocaleLowerCase().includes(term) ||
    description?.toLocaleLowerCase().includes(term))
}

export function visibleModelChoices(models: Choice[], selected: string | undefined, limit: number): Choice[] {
  if (models.length <= limit) return models
  const active = models.findIndex(choice => choice.value === selected)
  return active >= limit
    ? [models[active], ...models.slice(0, limit - 1)]
    : models.slice(0, limit)
}

export function selectableEfforts(option: SelectOption | undefined): Choice[] {
  // A model switch can leave the previous model's level in the session.
  // The new model's advertised choices remain valid for an explicit selection.
  return option?.options.filter(choice => !choice.disabled) ?? []
}
