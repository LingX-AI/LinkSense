import { useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { ChevronDown, ChevronsDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ElicitationRequest, ElicitationResponse } from '../../shared/protocol'
import { IconHand } from './icons'
import { elicitationFields } from './elicitationPresentation'
import { pendingRequestPresentation } from './pendingRequestPresentation'
import { ApprovalFailure } from './ApprovalFailure'
import { blocksApprovalPointerClick, usePointerArmed } from './usePointerArmed'
import './decisionCards.css'

type FormValue = string | number | boolean | string[]

export function ElicitationCard({
  request,
  agentName,
  onRespond,
}: {
  request: ElicitationRequest
  agentName: string
  onRespond: (response: ElicitationResponse) => Promise<boolean>
}) {
  const { t } = useTranslation()
  const id = useId()
  const armed = usePointerArmed()
  const blockUnarmedPointer = (event: ReactMouseEvent<HTMLElement>) => {
    if (!blocksApprovalPointerClick(armed, event.detail)) return
    event.preventDefault()
    event.stopPropagation()
  }
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const [minimized, setMinimized] = useState(false)
  const inFlight = useRef(false)
  const lastAttempt = useRef<(() => Promise<ElicitationResponse>) | null>(null)
  const attempt = (send: () => Promise<ElicitationResponse>) => {
    if (inFlight.current) return
    inFlight.current = true
    lastAttempt.current = send
    setPending(true)
    setFailed(false)
    void send()
      .catch((): ElicitationResponse => ({ action: 'cancel' }))
      .then(response => onRespond(response))
      .then(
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
  const respond = (response: ElicitationResponse) => attempt(() => Promise.resolve(response))
  const fields = useMemo(
    () => (request.mode === 'form' ? elicitationFields(request) : []),
    [request],
  )
  const pendingView = useMemo(
    () => pendingRequestPresentation({ kind: 'elicitation', request }, t),
    [request, t],
  )
  const [values, setValues] = useState<Record<string, FormValue>>(() =>
    Object.fromEntries(
      fields.flatMap((field) =>
        field.defaultValue === undefined ? [] : [[field.key, field.defaultValue]],
      ),
    ),
  )

  const setValue = (key: string, value: FormValue) => {
    setValues((current) => ({ ...current, [key]: value }))
    setFailed(false)
  }
  const missingRequired = fields.some((field) => {
    if (!field.required) return false
    const value = values[field.key]
    return value === undefined || value === '' || (Array.isArray(value) && value.length === 0)
  })

  const submit = () => {
    const content = Object.fromEntries(
      Object.entries(values).filter(
        ([, value]) => value !== '' && (!Array.isArray(value) || value.length > 0),
      ),
    )
    respond({ action: 'accept', content })
  }

  const questionTitle = request.presentation === 'linksense'
    ? t('permission.question.defaultMessage')
    : request.message
  const minimizeButton = (
    <button
      type="button"
      className="permission-head-action"
      disabled={pending}
      aria-label={t('permission.question.minimizeQuestion')}
      title={t('permission.question.minimizeQuestion')}
      onClick={() => setMinimized(true)}
    >
      <ChevronsDown size={14} aria-hidden="true" />
      <span>{t('permission.question.minimizeQuestion')}</span>
    </button>
  )
  const minimizedView = (
    <div
      className="permission elicitation is-minimized"
      role="group"
      aria-label={t('permission.question.waitingForAnswer', { agent: agentName })}
      data-request-kind={pendingView.kind}
      onClickCapture={blockUnarmedPointer}
    >
      <div className="elicitation-minimized-copy">
        <IconHand size={15} aria-hidden="true" />
        <span className="elicitation-minimized-label">
          {t('permission.question.waitingForAnswer', { agent: agentName })}
        </span>
        {questionTitle && (
          <span className="elicitation-minimized-title" title={questionTitle}>{questionTitle}</span>
        )}
      </div>
      <button
        type="button"
        className="btn btn-ghost elicitation-show-question"
        onClick={() => setMinimized(false)}
      >
        <ChevronDown size={14} aria-hidden="true" />
        <span>{t('permission.question.showQuestion')}</span>
      </button>
    </div>
  )

  if (minimized) return minimizedView

  if (request.mode === 'url') {
    let host = request.url
    try {
      host = new URL(request.url).host
    } catch {
      // The main process validates the URL again before opening it.
    }
    return (
      <div className="permission elicitation" role="group" aria-labelledby={id} aria-busy={pending}
        aria-describedby={`${id}-status`} data-request-kind={pendingView.kind}
        onClickCapture={blockUnarmedPointer}>
        <span id={`${id}-status`} className="sr-only" role="status" aria-live="polite">{pendingView.liveStatus}</span>
        <div className="permission-head">
          <IconHand size={15} aria-hidden="true" />
          <span className="permission-head-text">{t('permission.question.securePage', { agent: agentName })}</span>
          {minimizeButton}
        </div>
        <div id={id} className="permission-title">{request.message}</div>
        <div className="elicitation-url-host">{host}</div>
        <div className="permission-actions">
          {failed && <ApprovalFailure onRetry={() => lastAttempt.current && attempt(lastAttempt.current)} />}
          <button type="button" className="btn btn-ghost" disabled={pending} onClick={() => respond({ action: 'cancel' })}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn" disabled={pending} onClick={() => respond({ action: 'decline' })}>
            {t('permission.question.notNow')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={pending}
            onClick={() => attempt(() => window.linksense
              .openExternal(request.url)
              .then((): ElicitationResponse => ({ action: 'accept' })))}
          >
            {t('permission.question.openPage')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <form
      className="permission elicitation"
      aria-labelledby={id}
      aria-describedby={`${id}-status`}
      aria-busy={pending}
      data-request-kind={pendingView.kind}
      onClickCapture={blockUnarmedPointer}
      onSubmit={(event) => {
        event.preventDefault()
        if (!missingRequired) submit()
      }}
    >
      <span id={`${id}-status`} className="sr-only" role="status" aria-live="polite">{pendingView.liveStatus}</span>
      <div className="permission-head">
        <IconHand size={15} aria-hidden="true" />
        <span className="permission-head-text">{t('permission.question.hasQuestion', { agent: agentName })}</span>
        {minimizeButton}
      </div>
      <div id={id} className="permission-title">
        {questionTitle}
      </div>
      <div className="elicitation-fields">
        {fields.map((field) => (
          <fieldset key={field.key} className="elicitation-field" disabled={pending}>
            <legend>
              {field.label}
              {field.required && <span aria-label={t('permission.question.required')}> *</span>}
            </legend>
            {field.description && <div className="elicitation-description">{field.description}</div>}
            {field.kind === 'single-select' &&
              field.choices.map((choice) => (
                <label key={String(choice.value)} className="elicitation-choice">
                  <input
                    type="radio"
                    name={field.key}
                    checked={values[field.key] === choice.value}
                    onChange={() => setValue(field.key, choice.value)}
                  />
                  <span>
                    <strong>{choice.label}</strong>
                    {choice.description && <small>{choice.description}</small>}
                  </span>
                </label>
              ))}
            {field.kind === 'multi-select' &&
              field.choices.map((choice) => {
                const current = Array.isArray(values[field.key]) ? (values[field.key] as string[]) : []
                const value = String(choice.value)
                return (
                  <label key={value} className="elicitation-choice">
                    <input
                      type="checkbox"
                      checked={current.includes(value)}
                      onChange={(event) =>
                        setValue(
                          field.key,
                          event.target.checked
                            ? [...current, value]
                            : current.filter((item) => item !== value),
                        )
                      }
                    />
                    <span>
                      <strong>{choice.label}</strong>
                      {choice.description && <small>{choice.description}</small>}
                    </span>
                  </label>
                )
              })}
            {field.kind === 'boolean' && field.required && (
              <div className="elicitation-boolean">
                {[true, false].map(answer => (
                  <label className="elicitation-choice" key={String(answer)}>
                    <input
                      type="radio"
                      name={field.key}
                      value={String(answer)}
                      checked={values[field.key] === answer}
                      onChange={() => setValue(field.key, answer)}
                    />
                    <span>{t(answer ? 'permission.question.yes' : 'decisionForm.no')}</span>
                  </label>
                ))}
              </div>
            )}
            {field.kind === 'boolean' && !field.required && (
              <label className="elicitation-choice">
                <input
                  type="checkbox"
                  checked={values[field.key] === true}
                  onChange={(event) => setValue(field.key, event.target.checked)}
                />
                <span>{t('permission.question.yes')}</span>
              </label>
            )}
            {field.kind === 'text' && (
              <input
                className="elicitation-input"
                aria-label={field.label}
                value={
                  typeof values[field.key] === 'string' ? (values[field.key] as string) : ''
                }
                required={field.required}
                onChange={(event) => setValue(field.key, event.target.value)}
              />
            )}
            {field.kind === 'number' && (
              <input
                className="elicitation-input"
                aria-label={field.label}
                type="number"
                step={request.requestedSchema.properties?.[field.key]?.type === 'integer' ? 1 : 'any'}
                value={
                  typeof values[field.key] === 'number' ? (values[field.key] as number) : ''
                }
                required={field.required}
                onChange={(event) =>
                  setValue(field.key, event.target.value === '' ? '' : Number(event.target.value))
                }
              />
            )}
          </fieldset>
        ))}
      </div>
      <div className="permission-actions">
        {failed && <ApprovalFailure onRetry={() => lastAttempt.current && attempt(lastAttempt.current)} />}
        <button type="button" className="btn btn-ghost" disabled={pending} onClick={() => respond({ action: 'cancel' })}>
          {t('common.cancel')}
        </button>
        <button type="button" className="btn" disabled={pending} onClick={() => respond({ action: 'decline' })}>
          {t('permission.question.skip')}
        </button>
        <button type="submit" className="btn btn-primary" disabled={pending || missingRequired}>
          {t(pending ? 'permission.card.submitting' : 'permission.question.submit')}
        </button>
      </div>
    </form>
  )
}
