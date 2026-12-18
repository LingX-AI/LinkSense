import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { agentConnectionIssue } from './localAgentPresentation'
import type { Agent, AgentConfigOption, AgentConfigSelectOption, AgentId, AgentStatus } from '../../shared/protocol'
import { sharedEndpointFor, type ModelProviderSummary } from '../../shared/model-providers'
import { configuredModels } from './providerForm'
import { ReasoningModelPicker } from './ReasoningModelPicker'
import {
  displayedCurrentModel,
  displayedModelChoices,
  isDefaultModelChoice,
  nativeSharedModelValue,
  selectableEfforts,
} from './modelPresentation'

type SelectOption = Extract<AgentConfigOption, { type: 'select' }>
type BooleanOption = Extract<AgentConfigOption, { type: 'boolean' }>
type FastOption = SelectOption | BooleanOption

interface Props {
  agents: Agent[]
  /** Agent the next message goes to. */
  agent: AgentId | null
  draft: boolean
  sharedProviders: ModelProviderSummary[]
  sharedProviderId?: string
  onChooseModelSource: (agent: AgentId, providerId: string, modelId?: string) => void
  /** Session options per agent for this chat; null while a session is starting. */
  optionsByAgent: Partial<Record<AgentId, AgentConfigOption[] | null>>
  statusByAgent: Partial<Record<AgentId, AgentStatus | null>>
  /** False until a project exists; sessions (and so models) need one. */
  hasChat: boolean
  onManage: () => void
  busy: boolean
  running: boolean
  onSetConfig: (agent: AgentId, configId: string, value: string | boolean) => void
}

function findSelect(options: AgentConfigOption[] | null | undefined, category: string) {
  return options?.find((o): o is SelectOption => o.type === 'select' && o.category === category)
}

function isFastOption(option: AgentConfigOption): option is FastOption {
  return (
    (option.type === 'select' || option.type === 'boolean') &&
    option.category === 'model_config' &&
    /fast/i.test(`${option.id} ${option.name}`)
  )
}

function fastControl(fast: FastOption | undefined, set: (value: boolean | string) => void) {
  if (!fast) return
  if (fast.type === 'boolean') {
    return { enabled: fast.current_value, toggle: () => set(!fast.current_value) }
  }
  if (!['on', 'off'].every(value => fast.options.some(o => !o.disabled && o.value === value))) return
  const enabled = fast.current_value === 'on'
  return { enabled, toggle: () => set(enabled ? 'off' : 'on') }
}

/** Native sessions advertise the model, effort levels and optional fast mode independently. */
export function ModelPicker({
  agents, agent, optionsByAgent, statusByAgent, hasChat, busy, running, onSetConfig, onManage,
  draft, sharedProviders, sharedProviderId, onChooseModelSource,
}: Props) {
  const { t } = useTranslation()
  const options = agent ? optionsByAgent[agent] ?? null : null
  const model = findSelect(options, 'model')
  const nativeChoices = useMemo(() => {
    if (!agent || !model) return []
    return displayedModelChoices(agent, model).map(choice => {
      if (isDefaultModelChoice(choice)) return { ...choice, name: t('chat.model.defaultModel') }
      if (agent !== 'dsh' && choice.value.includes('/') && choice.name !== choice.value && !choice.description)
        return { ...choice, description: choice.value }
      return choice
    })
  }, [agent, model, t])
  if (!agent || !agents.some(a => a.available)) return null
  const provider = sharedProviders.find(item => item.id === sharedProviderId)
  const sharedKey = (providerId: string, modelId: string) => JSON.stringify(['shared', providerId, modelId])
  const nativeKey = JSON.stringify(['native'])
  const sources = new Map<string, { provider: string; model?: string }>()
  const sourceNative = sharedProviderId && agent === 'pi'
    ? nativeChoices.filter(choice => choice.value.startsWith(`linksense-${sharedProviderId}/`)) : nativeChoices
  const choices: AgentConfigSelectOption[] = provider && draft && configuredModels(provider).length ? [] : sourceNative.map(choice => ({
    ...choice, ...(provider && { description: [provider.name, choice.description].filter(Boolean).join(' · ') }),
  }))
  if (provider && draft) {
    sources.set(nativeKey, { provider: '' })
    choices.push({ value: nativeKey, name: t('models.nativeSource') })
  }
  for (const item of sharedProviders) {
    const compatible = !!sharedEndpointFor(agent, item)
    for (const candidate of configuredModels(item)) {
      const native = item.id === sharedProviderId ? sourceNative.find(choice =>
        choice.value === nativeSharedModelValue(agent, item.id, candidate.id)) : undefined
      if (!draft && native) continue
      const value = sharedKey(item.id, candidate.id)
      sources.set(value, { provider: item.id, model: candidate.id })
      const reason = !compatible ? t('models.sharedIncompatible')
        : item.apiKeyNeedsReentry ? t('models.keyUnavailable')
          : native?.disabled ? native.disabled_reason
            : !draft ? t('models.sharedDraftOnly') : undefined
      choices.push({
        ...candidate, value, name: candidate.name, description: item.name,
        ...((reason || native?.disabled) && { disabled: true, disabled_reason: [item.name, reason].filter(Boolean).join(' · ') }),
      })
    }
  }
  const name = agents.find(a => a.id === agent)?.name ?? agent
  const current = model && displayedCurrentModel(agent, model)
  const currentShared = provider && draft && configuredModels(provider).find(candidate =>
    nativeSharedModelValue(agent, provider.id, candidate.id) === current?.value)
  const selected = currentShared && provider ? sharedKey(provider.id, currentShared.id) : current?.value
  const effort = findSelect(options, 'thought_level')
  const fast = options?.find(isFastOption)
  const connection = statusByAgent[agent]
  const issue = agentConnectionIssue(connection)
  const status = !hasChat ? t('chat.model.addProject')
    : issue ? t(issue.messageKey)
    : connection?.state === 'exited' ? t('settings.localProviders.connectionIdle')
    : !options ? t('chat.model.startingAgent', { name })
    : !choices.length ? t('chat.model.notAvailable') : undefined

  return (
    <ReasoningModelPicker
      label={current?.name || model?.current_value || t('chat.model.pick')}
      selected={selected}
      choices={choices}
      disabled={busy}
      status={status}
      onSelect={value => {
        const source = sources.get(value)
        if (source) onChooseModelSource(agent, source.provider, source.model)
        else if (model) onSetConfig(agent, model.id, value)
      }}
      onManage={onManage}
      effort={effort?.current_value}
      efforts={effort && selectableEfforts(effort).map(stop => ({
        value: stop.value,
        name: stop.value === '' ? t('chat.model.levels.providerDefault')
          : t(`chat.model.levels.${stop.value}`, { defaultValue: stop.name }),
        select: () => onSetConfig(agent, effort.id, stop.value),
      }))}
      fast={fast && fastControl(fast, value => onSetConfig(agent, fast.id, value))}
      fastDisabled={running}
      scopeHint={running ? t('chat.model.runningScope') : undefined}
    />
  )
}
