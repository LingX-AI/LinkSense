import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ModelPreference, ReasoningEffort, UpdateModelPreference } from '@linksense/shared'
import { modelPreferenceForAlternativeHarness, type AiHarnessKind } from '@linksense/shared'
import type { LinkSenseCloudModelTarget } from '../../shared/model-providers'

interface CloudModelView {
  harness?: AiHarnessKind
  accountScope: string | null
  conversationId: string | null
  enabled: boolean
  locked: boolean
  readContextWindow?: boolean
  busy?: boolean
}

export interface CloudModelPreference {
  preference: ModelPreference | null
  catalog?: ModelPreference['models']
  loading: boolean
  saving: boolean
  error: 'load' | 'save' | 'denied' | null
  select(modelId: string, effort?: ReasoningEffort): Promise<boolean>
  reload(): void
  isSaving(): boolean
}

interface ScopedPreference {
  target: LinkSenseCloudModelTarget
  preference: ModelPreference | null
  saving: boolean
  error: CloudModelPreference['error']
}

export function cloudModelTarget(view: CloudModelView): LinkSenseCloudModelTarget | null {
  if (!view.accountScope || !view.enabled ||
      (view.locked && (!view.conversationId || !view.readContextWindow))) return null
  return { accountScope: view.accountScope, conversationId: view.conversationId }
}

export function cloudModelSelection(
  preference: ModelPreference | null,
  modelId: string,
  effort?: ReasoningEffort,
): UpdateModelPreference | null {
  if (!preference?.configured) return null
  const model = preference.models.find(item => item.enabled && item.id === modelId)
  if (!model) return null
  const current = preference.selected_reasoning_effort
  const next = effort ?? (current && model.supported_reasoning_efforts.includes(current)
    ? current : model.default_reasoning_effort)
  if (!model.supported_reasoning_efforts.includes(next) ||
      (modelId === preference.selected_model && current === next)) return null
  return { selected_model: modelId, selected_reasoning_effort: next }
}

export function useCloudModelPreference({
  accountScope, conversationId, enabled, locked, readContextWindow, harness, busy = false,
}: CloudModelView): CloudModelPreference {
  // Identity changes on every transition, including A → B → A. Late results
  // cannot be displayed in a different account, task, or fresh draft.
  const target = useMemo(() => cloudModelTarget({ accountScope, conversationId, enabled, locked, readContextWindow }),
    [accountScope, conversationId, enabled, locked, readContextWindow, harness])
  const active = useRef<LinkSenseCloudModelTarget | null>(null)
  const pending = useRef<LinkSenseCloudModelTarget | null>(null)
  const generation = useRef(0)
  const [state, setState] = useState<ScopedPreference | null>(null)
  const current = state?.target === target ? state : null
  const raw = current?.preference ?? null
  const preference = useMemo(() => raw && harness && harness !== 'codex'
    ? modelPreferenceForAlternativeHarness(raw, harness) : raw, [raw, harness])

  const isSaving = useCallback(() => target !== null && pending.current === target, [target])
  const reload = useCallback(() => {
    if (!target || active.current !== target || isSaving()) return
    const request = ++generation.current
    setState(null)
    void window.linksense.linksenseCloudModelPreference(target).then(result => {
      if (generation.current !== request) return
      setState({
        target, preference: result.ok ? result.preference : null, saving: false,
        error: result.ok ? null : result.error === 'denied' ? 'denied' : 'load',
      })
    }).catch(() => {
      if (generation.current === request) setState({ target, preference: null, saving: false, error: 'load' })
    })
  }, [target, isSaving])

  useLayoutEffect(() => {
    active.current = target
    if (!target) {
      setState(null)
      return
    }
    const timer = window.setTimeout(reload, 0)
    return () => {
      active.current = null
      ++generation.current
      window.clearTimeout(timer)
    }
  }, [target, reload])

  const select = useCallback(async (modelId: string, effort?: ReasoningEffort): Promise<boolean> => {
    if (locked || busy || !target || active.current !== target || isSaving()) return false
    const selection = cloudModelSelection(preference, modelId, effort)
    if (!selection) return false
    ++generation.current
    pending.current = target
    setState({ target, preference: raw, saving: true, error: null })
    try {
      const result = await window.linksense.linksenseSetCloudModelPreference({ ...target, selection })
      if (active.current !== target) return false
      if (!result.ok) {
        const denied = result.error === 'denied'
        setState({ target, preference: denied ? null : raw, saving: false, error: denied ? 'denied' : 'save' })
        return false
      }
      setState({ target, preference: result.preference, saving: false, error: null })
      return true
    } catch {
      if (active.current === target) setState({ target, preference: raw, saving: false, error: 'save' })
      return false
    } finally {
      if (pending.current === target) pending.current = null
    }
  }, [target, preference, raw, locked, busy, isSaving])

  return {
    preference, catalog: raw?.models, loading: target !== null && current === null,
    saving: current?.saving ?? false, error: current?.error ?? null, select, reload, isSaving,
  }
}
