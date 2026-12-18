import type { AgentConfigOption, AgentId, Attachment } from '../../shared/protocol'
import { knownAgentFailure } from './localAgentPresentation.ts'

type SelectOption = Extract<AgentConfigOption, { type: 'select' }>
type Choice = SelectOption['options'][number]

export function localRuntimeError(message: string, t: (key: string) => string): string {
  const failure = knownAgentFailure(message)
  if (failure) return t(failure.messageKey)
  if (message === 'CLAUDE_EFFORT_NOT_APPLIED') return t('chat.model.save')
  if (message === 'CONTEXT_COMPACTION_UNAVAILABLE') return t('contextUsage.updateFailed')
  return message
}

export function nativeSharedModelValue(agent: AgentId, provider: string, model: string): string {
  if (agent === 'pi') return `linksense-${provider}/${model}`
  if (agent === 'dsh') return JSON.stringify([`linksense-${provider}`, model])
  return model
}

export function displayedCurrentModel(option: SelectOption): Choice | undefined {
  return option.options.find(choice => choice.value === option.current_value)
}

export function blocksImageInput(
  model: SelectOption | undefined,
  attachments: readonly Pick<Attachment, 'type'>[],
): boolean {
  return !!model && attachments.some(file => file.type === 'image') &&
    displayedCurrentModel(model)?.supportsImageInput === false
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
