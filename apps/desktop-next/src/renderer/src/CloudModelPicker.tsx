import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { CloudModelPreference } from './useCloudModelPreference'
import { ReasoningModelPicker } from './ReasoningModelPicker'

export function CloudModelPicker({ models, disabled }: {
  models: CloudModelPreference
  disabled: boolean
}) {
  const { t } = useTranslation()
  const { preference, loading, saving, error, select, reload } = models
  const selected = preference?.models.find(model => model.enabled && model.id === preference.selected_model)
  const status = error ? t(`chat.model.${error}`)
    : loading ? t('cloud.list.loadingMore') : !selected ? t('chat.model.unconfigured') : undefined
  const choices = useMemo(() => preference?.configured ? preference.models.filter(model => model.enabled).map(model => ({
    value: model.id,
    name: model.display_name,
    supportsImageInput: model.supports_image_input,
    contextWindow: model.context_window ?? undefined,
  })) : [], [preference])
  return (
    <ReasoningModelPicker
      label={selected?.display_name ?? t('chat.model.label')}
      choices={choices}
      selected={selected?.id}
      disabled={disabled || saving}
      onSelect={id => { void select(id) }}
      effort={preference?.selected_reasoning_effort ?? undefined}
      efforts={selected?.supported_reasoning_efforts.map(value => ({
        value, name: t(`chat.model.levels.${value}`), select: () => { void select(selected.id, value) },
      }))}
      defaultEffort={selected?.default_reasoning_effort}
      status={status}
      onRetry={error === 'load' ? reload : undefined}
      scopeHint={choices.length > 1 || (selected && selected.supported_reasoning_efforts.length > 1)
        ? t('chat.model.cloudScope') : undefined}
    />
  )
}
