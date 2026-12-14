import type { AgentConfigOption, AgentId, Attachment } from '../../shared/protocol'

type SelectOption = Extract<AgentConfigOption, { type: 'select' }>
type Choice = SelectOption['options'][number]

export function isDefaultModelChoice(choice: Choice): boolean {
  return choice.value === 'default' || /^default\b/i.test(choice.name)
}

/** Claude advertises both "Default → Opus" and explicit Opus; expose one choice. */
export function displayedModelChoices(agent: AgentId, option: SelectOption): Choice[] {
  if (agent !== 'claude') return option.options
  const explicit = option.options.filter((choice) => !isDefaultModelChoice(choice))
  return explicit.length > 0 ? explicit : option.options
}

/** Resolve Claude's provider-default alias to the explicit model shown in the UI. */
export function displayedCurrentModel(agent: AgentId, option: SelectOption): Choice | undefined {
  const current = option.options.find((choice) => choice.value === option.current_value)
  if (agent === 'claude' && current && isDefaultModelChoice(current)) {
    return displayedModelChoices(agent, option)[0] ?? current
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

export function filterModels<T extends Pick<Choice, 'name' | 'value'>>(models: T[], query: string): T[] {
  const term = query.trim().toLocaleLowerCase()
  if (!term) return models
  return models.filter(({ name, value }) =>
    name.toLocaleLowerCase().includes(term) || value.toLocaleLowerCase().includes(term))
}

export function visibleModelChoices(models: Choice[], selected: string | undefined, limit: number): Choice[] {
  if (models.length <= limit) return models
  const active = models.findIndex(choice => choice.value === selected)
  return active >= limit
    ? [models[active], ...models.slice(0, limit - 1)]
    : models.slice(0, limit)
}

export function selectableEfforts(option: SelectOption | undefined): Choice[] {
  if (!option) return []
  const values = option.options.filter(choice => !choice.disabled)
  return values.some(choice => choice.value === option.current_value) ? values : []
}
