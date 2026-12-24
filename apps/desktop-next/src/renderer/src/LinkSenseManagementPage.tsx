import { InfoIcon, LogInIcon, SearchIcon, SearchXIcon, type LucideIcon } from 'lucide-react'
import { createContext, type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { LinkSenseConnectionState, LinkSenseWebEditor } from '../../shared/linksense'
import { LinkSenseManagementHeading } from './LinkSenseManagementHeading'
import { InlineEditor } from './InlineEditor'
import { createResourceEditor, type ResourceEditorSession } from './resourceEditor'
import { cloudAccount } from './useCloudHistory'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'

type OpenEditor = (target: LinkSenseWebEditor, trigger: HTMLButtonElement) => Promise<void>
export const ResourceEditorContext = createContext<OpenEditor | null>(null)

interface Props {
  description: string
  icon: LucideIcon
  editor: LinkSenseWebEditor
  status: LinkSenseConnectionState | null
  unavailable?: { title: string; description: string }
  filters: ReactNode
  children: ReactNode
  onConnect(): void
  onReload(): Promise<void>
}

export function ConnectionPrompt({ icon: Icon, description, onConnect }: Pick<Props, 'icon' | 'description' | 'onConnect'>) {
  const { t } = useTranslation()
  return (
    <section className="connection-state" aria-labelledby="resource-connect-heading">
      <span className="connection-state-icon" aria-hidden="true"><Icon size={22} /></span>
      <h2 id="resource-connect-heading">{t('common.signInTitle')}</h2>
      <p>{description}</p>
      <Button bare type="button" className="settings-action settings-primary" onClick={onConnect}>
        <LogInIcon size={16} aria-hidden="true" />
        {t('cloud.gate.connect')}
      </Button>
    </section>
  )
}

export function ResourceSearch({ value, onChange, label, placeholder }: {
  value: string
  onChange(value: string): void
  label: string
  placeholder: string
}) {
  return (
    <label className="capabilities-search">
      <SearchIcon size={16} aria-hidden="true" />
      <Input bare type="search" value={value} aria-label={label} placeholder={placeholder}
        onChange={event => onChange(event.currentTarget.value)} />
    </label>
  )
}

export function ResourceState({ loading, filtered, children }: {
  loading?: boolean
  filtered?: boolean
  children: ReactNode
}) {
  const Icon = filtered ? SearchXIcon : InfoIcon
  return (
    <div className="capabilities-state" role="status">
      {loading ? <span className="settings-action-spinner" aria-hidden="true" /> : <Icon size={18} aria-hidden="true" />}
      <span>{children}</span>
    </div>
  )
}

export function ResourceSummary({ icon: Icon, title, badges, children }: {
  icon: LucideIcon
  title: string
  badges: ReactNode
  children: ReactNode
}) {
  return (
    <>
      <span className="resource-icon" aria-hidden="true"><Icon size={19} /></span>
      <div className="resource-copy">
        <div className="resource-title">
          <h2>{title}</h2>
          {badges}
        </div>
        {children}
      </div>
    </>
  )
}

export function LinkSenseManagementPage(props: Props) {
  const accountScope = cloudAccount(props.status)
  return <ManagementSurface key={accountScope} {...props} accountScope={accountScope} />
}

function ManagementSurface({
  description, icon: Icon, editor, status, unavailable, filters, children, onConnect, onReload, accountScope,
}: Props & { accountScope: string | null }) {
  const { t } = useTranslation()
  const [controller] = useState(createResourceEditor)
  const [session, setSession] = useState<ResourceEditorSession | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const returnTo = useRef<{ trigger: HTMLButtonElement; top: number } | null>(null)

  useLayoutEffect(() => () => {
    if (controller.current) controller.close(controller.current)
  }, [controller])

  useLayoutEffect(() => {
    if (session || !returnTo.current || !list.current) return
    const { trigger, top } = returnTo.current
    returnTo.current = null
    list.current.scrollTop = top
    const focusTarget = trigger.isConnected && !trigger.disabled ? trigger : list.current
    focusTarget.focus({ preventScroll: true })
  }, [session])

  const openEditor: OpenEditor = (target, trigger) => {
    const previous = controller.current
    const ready = controller.open(target, accountScope)
    if (!previous && controller.current) {
      returnTo.current = { trigger, top: list.current?.scrollTop ?? 0 }
      setSession(controller.current)
    }
    return ready
  }

  const back = () => {
    if (!session || session !== controller.current) return
    const loaded = controller.close(session)
    setSession(null)
    if (loaded) void onReload()
  }

  return (
    <>
      <div ref={list} className="settings-page capabilities-page" hidden={session !== null} tabIndex={-1}>
        <div className="settings-content min-w-0">
          <LinkSenseManagementHeading
            description={description}
            signedIn={accountScope !== null}
            onEdit={trigger => {
              void openEditor(editor, trigger).catch(cause => {
                if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
                  console.warn('Resource editor failed to open')
                }
              })
            }}
          />
          {!status ? (
            <ResourceState loading>{t('common.loadingLinkSense')}</ResourceState>
          ) : accountScope && unavailable ? (
            <section className="connection-state" aria-labelledby="resource-unavailable-heading">
              <span className="connection-state-icon" aria-hidden="true"><Icon size={22} /></span>
              <h2 id="resource-unavailable-heading">{unavailable.title}</h2>
              <p>{unavailable.description}</p>
            </section>
          ) : accountScope ? (
            <ResourceEditorContext.Provider value={openEditor}>
              <div className="resource-filters">{filters}</div>
              {children}
            </ResourceEditorContext.Provider>
          ) : (
            <ConnectionPrompt icon={Icon} description={description} onConnect={onConnect} />
          )}
        </div>
      </div>
      {session && (
        <InlineEditor
          target={session.target}
          accountScope={session.accountScope}
          onBack={back}
          onReady={session.onReady}
        />
      )}
    </>
  )
}
