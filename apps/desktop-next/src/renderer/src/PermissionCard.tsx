import { memo, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { PermissionDetails, PermissionRequest } from '../../shared/protocol'
import { IconFile, IconHand, IconTerminal } from './icons'
import { approvalDiffRuns, permissionPresentation } from './permissionPresentation'
import { pendingRequestPresentation } from './pendingRequestPresentation'
import { ComputerApprovalAccess } from './ComputerAccess'
import { useComputerAccess } from './useComputerAccess'
import { computerPermissionReady } from '../../shared/computer-permissions'
import { ApprovalFailure } from './ApprovalFailure'
import { blocksApprovalPointerClick, usePointerArmed } from './usePointerArmed'
import './decisionCards.css'

// Approval payloads can contain a large patch. Only materialize expanded previews.
export const FileChange = memo(function FileChange({ file }: { file: PermissionDetails['files'][number] }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <details className="approval-file" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>
        <IconFile size={14} />
        <span>{file.path}</span>
        <span className="approval-detail-label">{t('permission.card.viewChanges')}</span>
      </summary>
      {open && (file.diff !== undefined ? (
        <pre className="approval-diff"><code>{approvalDiffRuns(file.diff).map(run => (
          <span key={run.offset} className={`is-${run.kind}`}>{run.text}</span>
        ))}</code></pre>
      ) : file.before !== undefined || file.after !== undefined ? (
        <>
          {file.before !== undefined && <div className="approval-file-version"><span>{t('permission.card.before')}</span><pre>{file.before}</pre></div>}
          {file.after !== undefined && <div className="approval-file-version"><span>{t('permission.card.after')}</span><pre>{file.after}</pre></div>}
        </>
      ) : <p className="approval-unavailable">{t('permission.card.noPreview')}</p>)}
    </details>
  )
})

export function PermissionCard({ request, agentName, onChoose }: {
  request: PermissionRequest
  agentName: string
  onChoose: (optionId: string | null) => Promise<boolean>
}) {
  const { t } = useTranslation()
  const armed = usePointerArmed()
  const blockUnarmedPointer = (event: ReactMouseEvent<HTMLElement>) => {
    if (!blocksApprovalPointerClick(armed, event.detail)) return
    event.preventDefault()
    event.stopPropagation()
  }
  const model = useMemo(() => permissionPresentation(request, t), [request, t])
  const pendingView = useMemo(
    () => pendingRequestPresentation({ kind: 'permission', request }, t, { category: model.category }),
    [request, t, model.category],
  )
  const [showInput, setShowInput] = useState(false)
  const { details, computerPermission } = model
  const access = useComputerAccess(computerPermission)
  const needsAccess = computerPermission !== null && (
    access.message !== null || access.guiding !== null || access.checking ||
    !computerPermissionReady(access.status, computerPermission)
  )
  const disabled = (option: typeof model.options[number]) =>
    option.disabled || (needsAccess && option.kind.startsWith('allow_'))
  const id = useId()
  const [selected, setSelected] = useState<string | null>(model.initialOptionId)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const inFlight = useRef(false)
  const lastChoice = useRef<string | null>(null)
  const choose = (option: string | null) => {
    if (inFlight.current) return
    inFlight.current = true
    lastChoice.current = option
    setPending(true)
    setFailed(false)
    void Promise.resolve(onChoose(option)).then(
      delivered => {
        inFlight.current = false
        if (!delivered) {
          setPending(false)
          setFailed(true)
        }
      },
      () => {
        inFlight.current = false
        setPending(false)
        setFailed(true)
      },
    )
  }
  const valid = model.options.some(option => option.id === selected && !disabled(option))
  const Icon = details.kind === 'files' ? IconFile : details.kind === 'command' ? IconTerminal : IconHand

  return (
    <form className="permission permission-approval" aria-busy={pending} aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-status`}
      onClickCapture={blockUnarmedPointer}
      onSubmit={event => { event.preventDefault(); if (valid && !pending) choose(selected) }}
      onKeyDown={event => {
        // Scoped to this card: typing in the composer must not authorize a request.
        if (event.key === 'Escape' && !pending) { event.preventDefault(); event.stopPropagation(); choose(model.cancelOptionId) }
      }}>
      <span id={`${id}-status`} className="sr-only" role="status" aria-live="polite">{pendingView.liveStatus}</span>
      <div className="approval-body">
        <div className="permission-head"><Icon size={15} /><span>{agentName} · {pendingView.category}</span></div>
        <div id={`${id}-title`} className="permission-title">{model.title}</div>
        {model.reason && model.reason !== model.title && <p className="approval-reason">{model.reason}</p>}
        {details.command && <pre className="approval-command"><code>{details.command}</code></pre>}
        {details.cwd && <div className="approval-context"><span>{t('permission.card.workingDirectory')}</span><code>{details.cwd}</code></div>}
        {details.files.length > 0 && (
          <div className="approval-files">
            {details.files.map((file, index) => <FileChange key={`${file.path}-${index}`} file={file} />)}
          </div>
        )}
        {details.kind === 'files' && !details.files.length && <p className="approval-unavailable">{t('permission.card.noFiles')}</p>}
        {details.input != null && (
          <details className="approval-input" onToggle={event => setShowInput(event.currentTarget.open)}>
            <summary>{t('permission.card.requestDetails')}</summary>
            {showInput && <pre>{JSON.stringify(details.input, null, 2)}</pre>}
          </details>
        )}
        {computerPermission && <ComputerApprovalAccess permission={computerPermission} access={access} />}
      </div>
      <fieldset className="approval-options" disabled={pending}>
        <legend className="sr-only">{t('permission.card.chooseScope')}</legend>
        {model.options.map(option => (
          <label key={option.id} className={`approval-option${selected === option.id && !disabled(option) ? ' is-selected' : ''}${disabled(option) ? ' is-disabled' : ''}`}>
            <input type="radio" name={`${id}-decision`} value={option.id} checked={selected === option.id && !disabled(option)}
              disabled={disabled(option)} onChange={() => { setSelected(option.id); setFailed(false) }} />
            <span>{option.label}{option.description && <small>{option.description}</small>}</span>
          </label>
        ))}
      </fieldset>
      <div className="approval-footer">
        {failed && <ApprovalFailure onRetry={() => choose(lastChoice.current)} />}
        <button type="button" className="approval-cancel" disabled={pending} onClick={() => choose(model.cancelOptionId)}>{model.cancelLabel}<kbd>Esc</kbd></button>
        <button type="submit" className="approval-submit" disabled={pending || !valid}>{pending ? t('permission.card.submitting') : t('permission.card.submit')}</button>
      </div>
    </form>
  )
}
