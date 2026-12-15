import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { Agent, AgentConfigOption, AgentId, AgentStatus } from '../../shared/protocol'
import { ReasoningModelPicker } from './ReasoningModelPicker'
import {
  displayedCurrentModel,
  displayedModelChoices,
  isDefaultModelChoice,
  selectableEfforts,
} from './modelPresentation'

type SelectOption = Extract<AgentConfigOption, { type: 'select' }>
type BooleanOption = Extract<AgentConfigOption, { type: 'boolean' }>
type FastOption = SelectOption | BooleanOption

interface Props {
  agents: Agent[]
  /** Agent the next message goes to. */
  agent: AgentId | null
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
}: Props) {
  const { t } = useTranslation()
  const options = agent ? optionsByAgent[agent] ?? null : null
  const model = findSelect(options, 'model')
  const choices = useMemo(() => {
    if (!agent || !model) return []
    return displayedModelChoices(agent, model).map(choice => {
      if (isDefaultModelChoice(choice)) return { ...choice, name: t('chat.model.defaultModel') }
      if (agent !== 'dsh' && choice.value.includes('/') && choice.name !== choice.value && !choice.description)
        return { ...choice, description: choice.value }
      return choice
    })
  }, [agent, model, t])
  if (!agent || !agents.some(a => a.available)) return null
  const name = agents.find(a => a.id === agent)?.name ?? agent
  const current = model && displayedCurrentModel(agent, model)
  const effort = findSelect(options, 'thought_level')
  const fast = options?.find(isFastOption)
  const status = !hasChat ? t('chat.model.addProject')
    : statusByAgent[agent]?.state === 'exited' ? t('chat.model.unavailableAgent', { name })
    : !options ? t('chat.model.startingAgent', { name })
    : !choices.length ? t('chat.model.notAvailable') : undefined

  return (
    <ReasoningModelPicker
      label={current?.name || model?.current_value || t('chat.model.pick')}
      selected={current?.value}
      choices={choices}
      disabled={busy}
      status={status}
      onSelect={value => { if (model) onSetConfig(agent, model.id, value) }}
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
