import { memo, useEffect, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { PermissionDetails, PermissionRequest } from '../../shared/protocol'
import { IconFile, IconHand, IconTerminal } from './icons'
import { approvalDiffRuns, permissionPresentation } from './permissionPresentation'
import { pendingRequestPresentation } from './pendingRequestPresentation'
import { ComputerApprovalAccess } from './ComputerAccess'
import { useComputerAccess } from './useComputerAccess'
import { computerPermissionReady } from '../../shared/computer-permissions'
import { ApprovalFailure } from './ApprovalFailure'
import { approvalSubmitShortcut } from './approvalShortcuts'
import { blocksApprovalPointerClick, usePointerArmed } from './usePointerArmed'
import './decisionCards.css'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Button, IconButton } from '@/components/ui/button'
import { AnimatePresence, motion } from 'motion/react'
import { motionTransition } from '@/lib/motion'


const APPROVAL_FORM_CLASS = 'permission permission-approval p-0 gap-0 overflow-hidden min-w-0 rounded-xl flex flex-col focus:outline-none [&_pre]:select-text [&_code]:select-text'
const APPROVAL_HEAD_CLASS = 'permission-head flex items-center gap-2 text-[12px] font-normal text-subtle mb-[5px]'
const APPROVAL_TITLE_CLASS = 'permission-title font-[var(--font)] text-[14px] font-semibold leading-[1.5] [overflow-wrap:anywhere]'
const APPROVAL_REASON_CLASS = 'm-0 mt-1 text-[12px] leading-[1.5] text-muted [overflow-wrap:anywhere]'
const APPROVAL_PRE_CLASS = 'm-0 mt-[7px] py-2 px-2.5 bg-hover rounded-md font-[var(--mono)] text-[12px] leading-[1.6] whitespace-pre-wrap [overflow-wrap:anywhere] max-h-[260px] overflow-auto scroll-fade-y'
const APPROVAL_VERSION_PRE_CLASS = 'm-0 mt-1 py-2 px-2.5 bg-hover rounded-md font-[var(--mono)] text-[12px] leading-[1.6] whitespace-pre-wrap [overflow-wrap:anywhere] max-h-[260px] overflow-auto scroll-fade-y'
const APPROVAL_BODY_CLASS = 'approval-body p-3 pb-2 min-w-0'
const APPROVAL_FILES_CLASS = 'approval-files mt-2.5 border border-divider rounded-[var(--r-sm)] bg-canvas overflow-hidden'
const APPROVAL_FILE_CLASS = 'approval-file py-2 px-2.5 text-[12px] [&+&]:border-t [&+&]:border-divider'
const APPROVAL_SUMMARY_CLASS = 'flex items-center gap-[7px] cursor-pointer [&_svg]:shrink-0 focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-[var(--text-secondary)]'
const APPROVAL_DETAIL_LABEL_CLASS = 'approval-detail-label shrink-0 text-[11px] text-subtle'
const APPROVAL_CONTEXT_CLASS = 'approval-context flex flex-wrap gap-x-2 gap-y-1 mt-[7px] text-[11px] text-subtle [&_code]:text-muted [&_code]:[overflow-wrap:anywhere] [&_code]:min-w-0'
const APPROVAL_INPUT_CLASS = 'approval-input mt-2 text-[12px] text-muted'
const APPROVAL_VERSION_CLASS = 'approval-file-version mt-2 text-muted'
const APPROVAL_OPTIONS_CLASS = 'approval-options border-0 pt-0 pr-2 pb-2 pl-2 m-0 min-w-0 flex flex-col gap-0.5'
const APPROVAL_OPTION_BASE = 'approval-option flex items-start gap-[9px] p-2 rounded-md text-[13px] leading-[1.4] cursor-pointer [overflow-wrap:anywhere] [&_[data-slot=radio]]:mt-0.5 [&_small]:block [&_small]:mt-[3px] [&_small]:text-[11px] [&_small]:text-muted'
const APPROVAL_FOOTER_CLASS = 'approval-footer flex justify-end items-center flex-wrap gap-1.5 border-t border-divider py-2 px-3'
const APPROVAL_CANCEL_CLASS = 'approval-cancel min-h-[30px] py-[5px] px-3 rounded-2xl border-0 font-[inherit] text-[12px] cursor-pointer flex items-center gap-[7px] text-muted bg-transparent hover:bg-hover disabled:opacity-45 disabled:cursor-default [&_kbd]:font-[inherit] [&_kbd]:text-[10px] [&_kbd]:text-subtle [&_kbd]:py-px [&_kbd]:px-1 [&_kbd]:rounded [&_kbd]:bg-hover focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-[var(--text-secondary)]'
const APPROVAL_SUBMIT_CLASS = 'approval-submit min-h-[30px] py-[5px] px-3 rounded-2xl border-0 font-[inherit] text-[12px] cursor-pointer bg-ink text-canvas font-semibold hover:enabled:opacity-85 disabled:opacity-45 disabled:cursor-default focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-[var(--text-secondary)] flex items-center gap-[7px] [&_kbd]:font-[inherit] [&_kbd]:text-[10px] [&_kbd]:font-normal [&_kbd]:opacity-75 [&_kbd]:py-px [&_kbd]:px-1 [&_kbd]:rounded [&_kbd]:bg-[color-mix(in_srgb,var(--canvas)_20%,transparent)]'

// Approval payloads can contain a large patch. Only materialize expanded previews.
export const FileChange = memo(function FileChange({ file }: { file: PermissionDetails['files'][number] }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <details className={APPROVAL_FILE_CLASS} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className={APPROVAL_SUMMARY_CLASS}>
        <IconFile size={14} />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{file.path}</span>
        <span className={APPROVAL_DETAIL_LABEL_CLASS}>{t('permission.card.viewChanges')}</span>
      </summary>
      <AnimatePresence initial={false}>
        {open && <motion.div className="approval-change-content min-w-0"
          initial={{ opacity: 0, y: -2 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -2 }}
          transition={motionTransition.fast}>
          {file.diff !== undefined ? (
            <pre className={`approval-diff ${APPROVAL_PRE_CLASS}`}><code>{approvalDiffRuns(file.diff).map(run => (
              <span key={run.offset} className={`is-${run.kind}`}>{run.text}</span>
            ))}</code></pre>
          ) : file.before !== undefined || file.after !== undefined ? (
            <>
              {file.before !== undefined && <div className={APPROVAL_VERSION_CLASS}><span>{t('permission.card.before')}</span><pre className={APPROVAL_VERSION_PRE_CLASS}>{file.before}</pre></div>}
              {file.after !== undefined && <div className={APPROVAL_VERSION_CLASS}><span>{t('permission.card.after')}</span><pre className={APPROVAL_VERSION_PRE_CLASS}>{file.after}</pre></div>}
            </>
          ) : <p className={`approval-unavailable ${APPROVAL_REASON_CLASS}`}>{t('permission.card.noPreview')}</p>}
        </motion.div>}
      </AnimatePresence>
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
  const formRef = useRef<HTMLFormElement>(null)
  // Make the advertised Enter shortcut work immediately after a prompt asks for approval.
  // Never steal focus from a dialog or from a composer that already holds a draft.
  useEffect(() => {
    const form = formRef.current
    if (!form) return
    const active = document.activeElement
    if (active instanceof HTMLElement && form.contains(active)) return
    const modalOpen = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="dialog-content"], [aria-modal="true"]'))
      .some(element => element.getClientRects().length > 0)
    if (modalOpen) return
    if (active instanceof HTMLElement && active.closest('[role="menu"], [data-slot="popover-content"]')) return
    const editable = active instanceof HTMLElement
      ? active.closest<HTMLElement>('input, textarea, select, [contenteditable="true"], [role="textbox"]')
      : null
    if (editable) {
      const inComposer = editable.closest('.composer-area, .side-chat-composer, .cloud-composer')
      if (!inComposer) return
      const draft = editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement
        ? editable.value : editable.textContent ?? ''
      const placeholderOnly = editable.querySelector('.cm-placeholder') !== null
      if (!placeholderOnly && draft.replace(/[\u200B-\u200D\uFEFF]/g, '').trim()) return
    }
    const previous = active instanceof HTMLElement ? active : null
    form.focus({ preventScroll: true })
    return () => {
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [request.request_id])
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
    <form ref={formRef} tabIndex={-1} className={APPROVAL_FORM_CLASS} aria-busy={pending} aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-status`}
      onClickCapture={blockUnarmedPointer}
      onSubmit={event => { event.preventDefault(); if (valid && !pending) choose(selected) }}
      onKeyDown={event => {
        // Scoped to this card: typing in the composer must not authorize a request.
        if (event.key === 'Escape' && !pending) { event.preventDefault(); event.stopPropagation(); choose(model.cancelOptionId); return }
        if (pending || !valid || !approvalSubmitShortcut(event.nativeEvent)) return
        const target = event.target as HTMLElement | null
        if (target?.closest('button, summary, a, textarea, select, input:not([type="radio"]), [data-slot="radio"]')) return
        event.preventDefault()
        event.stopPropagation()
        choose(selected)
      }}>
      <span id={`${id}-status`} className="sr-only" role="status" aria-live="polite">{pendingView.liveStatus}</span>
      <div className={APPROVAL_BODY_CLASS}>
        <div className={APPROVAL_HEAD_CLASS}><Icon size={15} /><span>{agentName} · {pendingView.category}</span></div>
        <div id={`${id}-title`} className={APPROVAL_TITLE_CLASS}>{model.title}</div>
        {model.reason && model.reason !== model.title && <p className={`approval-reason ${APPROVAL_REASON_CLASS}`}>{model.reason}</p>}
        {details.command && <pre className={`approval-command ${APPROVAL_PRE_CLASS}`}><code>{details.command}</code></pre>}
        {details.cwd && <div className={APPROVAL_CONTEXT_CLASS}><span>{t('permission.card.workingDirectory')}</span><code>{details.cwd}</code></div>}
        {details.files.length > 0 && (
          <div className={APPROVAL_FILES_CLASS}>
            {details.files.map((file, index) => <FileChange key={`${file.path}-${index}`} file={file} />)}
          </div>
        )}
        {details.kind === 'files' && !details.files.length && <p className={`approval-unavailable ${APPROVAL_REASON_CLASS}`}>{t('permission.card.noFiles')}</p>}
        {details.input != null && (
          <details className={APPROVAL_INPUT_CLASS} onToggle={event => setShowInput(event.currentTarget.open)}>
            <summary>{t('permission.card.requestDetails')}</summary>
            {showInput && <pre className={APPROVAL_PRE_CLASS}>{JSON.stringify(details.input, null, 2)}</pre>}
          </details>
        )}
        {computerPermission && <ComputerApprovalAccess permission={computerPermission} access={access} />}
      </div>
      <fieldset className={APPROVAL_OPTIONS_CLASS} disabled={pending}>
        <legend className="sr-only">{t('permission.card.chooseScope')}</legend>
        <RadioGroup name={`${id}-decision`} value={selected} disabled={pending}
          onValueChange={next => { setSelected(next); setFailed(false) }} className="gap-0.5">
          {model.options.map(option => (
            <label key={option.id} className={`${APPROVAL_OPTION_BASE}${selected === option.id && !disabled(option) ? ' is-selected' : ''}${disabled(option) ? ' is-disabled' : ''}`}>
              <RadioGroupItem value={option.id} disabled={pending || disabled(option)} />
              <span>{option.label}{option.description && <small>{option.description}</small>}</span>
            </label>
          ))}
        </RadioGroup>
      </fieldset>
      <div className={APPROVAL_FOOTER_CLASS}>
        {failed && <ApprovalFailure onRetry={() => choose(lastChoice.current)} />}
        <IconButton bare type="button" className={APPROVAL_CANCEL_CLASS} disabled={pending} onClick={() => choose(model.cancelOptionId)}>{model.cancelLabel}<kbd>Esc</kbd></IconButton>
        <Button bare type="submit" className={APPROVAL_SUBMIT_CLASS} aria-keyshortcuts="Enter" disabled={pending || !valid}>{pending ? <span className="shimmer">{t('permission.card.submitting')}</span> : <>{t('permission.card.submit')}<kbd>Enter</kbd></>}</Button>
      </div>
    </form>
  )
}
