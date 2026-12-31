import type { AgentConfigOption, AgentId } from '../../shared/protocol.ts'
import { localAgentIdSchema } from '../../shared/local-agents.ts'

const CONFIG_PREFERENCES_KEY = 'linksense.new-chat.agent-config'
const PROJECT_PREFERENCE_KEY = 'linksense.new-chat.project'
const CONFIG_CATEGORIES = ['model', 'mode'] as const

export type AgentConfigCategory = (typeof CONFIG_CATEGORIES)[number]
type ConfigPreferences = Partial<Record<AgentId, Partial<Record<AgentConfigCategory, string>>>>
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>
type ProjectStorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function readConfigPreferences(storage: StorageLike): ConfigPreferences {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(CONFIG_PREFERENCES_KEY) ?? '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const preferences: ConfigPreferences = {}
    for (const [id, raw] of Object.entries(parsed)) {
      const agent = localAgentIdSchema.safeParse(id)
      if (!agent.success || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      const values: Partial<Record<AgentConfigCategory, string>> = {}
      for (const category of CONFIG_CATEGORIES) {
        const value = (raw as Record<string, unknown>)[category]
        if (typeof value === 'string' && value) values[category] = value
      }
      if (Object.keys(values).length) preferences[agent.data] = values
    }
    return preferences
  } catch {
    return {}
  }
}

export function readAgentConfigPreference(
  storage: StorageLike,
  agent: AgentId,
  category: AgentConfigCategory,
): string | null {
  return readConfigPreferences(storage)[agent]?.[category] ?? null
}

export function saveAgentConfigPreference(
  storage: StorageLike,
  agent: AgentId,
  category: AgentConfigCategory,
  value: string,
): void {
  try {
    const preferences = readConfigPreferences(storage)
    storage.setItem(CONFIG_PREFERENCES_KEY, JSON.stringify({
      ...preferences,
      [agent]: { ...preferences[agent], [category]: value },
    }))
  } catch {
    // Restricted storage must not prevent changing the current task.
  }
}

export function configPreferenceToApply(
  options: readonly AgentConfigOption[] | null | undefined,
  category: AgentConfigCategory,
  preferred: string | null,
): { configId: string; value: string } | null {
  if (!preferred) return null
  const option = options?.find((candidate): candidate is Extract<AgentConfigOption, { type: 'select' }> =>
    candidate.type === 'select' && candidate.category === category)
  if (!option || option.current_value === preferred) return null
  const choice = option.options.find(candidate => candidate.value === preferred && !candidate.disabled)
  return choice ? { configId: option.id, value: choice.value } : null
}

export function readPreferredProjectId(storage: StorageLike): string | null {
  try {
    const value = storage.getItem(PROJECT_PREFERENCE_KEY)
    return value?.trim() ? value : null
  } catch {
    return null
  }
}

export function savePreferredProjectId(storage: ProjectStorageLike, projectId: string | null): void {
  try {
    if (projectId) storage.setItem(PROJECT_PREFERENCE_KEY, projectId)
    else storage.removeItem(PROJECT_PREFERENCE_KEY)
  } catch {
    // Restricted storage must not prevent choosing a project.
  }
}
