import { createContext, useContext, useId, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { BriefcaseBusiness, CodeXml } from 'lucide-react'
import { workspaceMode, type WorkspaceMode } from './taskStart'
import './workspaceMode.css'

const preference = 'linksense.workspaceMode'
const Workspace = createContext<{ mode: WorkspaceMode; choose: (mode: WorkspaceMode) => void } | null>(null)

// A workspace is a view of the same task. Changing it must never create a session,
// send a prompt, change permissions, move a draft, or remount either composer.
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<WorkspaceMode>(() => {
    try { return workspaceMode(localStorage.getItem(preference)) } catch { return 'work' }
  })
  const value = useMemo(() => ({
    mode,
    choose(next: WorkspaceMode) {
      setMode(next)
      try { localStorage.setItem(preference, next) } catch { /* Use the in-memory preference. */ }
    },
  }), [mode])
  return <Workspace.Provider value={value}>{children}</Workspace.Provider>
}

export function useWorkspaceMode() {
  return useContext(Workspace)?.mode ?? 'work'
}

export function WorkspaceSwitch({ onChoose }: { onChoose?: () => void }) {
  const { t } = useTranslation()
  const workspace = useContext(Workspace)
  const name = useId()
  if (!workspace) return null
  return (
    <div className="workspace-switch no-drag" role="radiogroup" aria-label={t('workspace.view')}>
      {(['work', 'code'] as const).map(mode => {
        const Icon = mode === 'work' ? BriefcaseBusiness : CodeXml
        return (
          <label key={mode} title={t(`workspace.${mode}Hint`)}>
            <input type="radio" name={name} value={mode} checked={workspace.mode === mode}
              aria-label={t(`workspace.${mode}`)}
              onChange={() => { workspace.choose(mode); onChoose?.() }} />
            <Icon size={15} aria-hidden="true" />
          </label>
        )
      })}
    </div>
  )
}
