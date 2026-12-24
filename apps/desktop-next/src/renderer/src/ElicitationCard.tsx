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
import { PERMISSION_ACTIONS_CLASS, PERMISSION_CLASS, PERMISSION_HEAD_CLASS, PERMISSION_TITLE_CLASS } from './permissionClasses'
import { Button, IconButton } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Input } from '@/components/ui/input'
import { motion } from 'motion/react'
import { motionTransition } from '@/lib/motion'


const ELICITATION_FIELDS_CLASS = 'elicitation-fields flex flex-col gap-2 my-0.5'
const ELICITATION_FIELD_CLASS = 'elicitation-field flex flex-col gap-[5px] min-w-0 p-0 border-0 [&_legend]:mb-[5px] [&_legend]:text-ink [&_legend]:text-[13px] [&_legend]:font-semibold'
const ELICITATION_DESCRIPTION_CLASS = 'elicitation-description text-muted text-[12.5px] leading-[1.45]'
const ELICITATION_CHOICE_CLASS = 'elicitation-choice flex items-start gap-2 py-2 px-2.5 border border-edge rounded-[var(--r-sm)] cursor-pointer hover:bg-hover [&_[data-slot=checkbox]]:mt-0.5 [&_[data-slot=radio]]:mt-0.5 [&_span]:flex [&_span]:flex-col [&_span]:gap-0.5 [&_span]:text-[13px] [&_small]:text-muted [&_small]:text-[12px] [&_small]:font-normal'
const ELICITATION_INPUT_CLASS = 'elicitation-input min-h-[34px] py-[7px] px-2.5 border border-[var(--border-strong)] rounded-[var(--r-sm)] bg-canvas text-ink font-[inherit] focus:border-accent focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-[var(--text-secondary)]'
const ELICITATION_URL_CLASS = 'elicitation-url-host self-start py-[5px] px-2 rounded-[var(--r-sm)] bg-[var(--bg-subtle)] text-muted font-[var(--mono)] text-[12px] break-all'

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
    <IconButton bare
      type="button"
      className="permission-head-action"
      disabled={pending}
      aria-label={t('permission.question.minimizeQuestion')}
      onClick={() => setMinimized(true)}
    >
      <ChevronsDown size={14} aria-hidden="true" />
      <span>{t('permission.question.minimizeQuestion')}</span>
    </IconButton>
  )
  const minimizedView = (
    <motion.div
      className={`${PERMISSION_CLASS} elicitation is-minimized`}
      initial={{ opacity: 0, y: -3 }} animate={{ opacity: 1, y: 0 }} transition={motionTransition.fast}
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
          <span className="elicitation-minimized-title">{questionTitle}</span>
        )}
      </div>
      <Button
        type="button"
        variant="ghost"
        className="elicitation-show-question"
        onClick={() => setMinimized(false)}
      >
        <ChevronDown size={14} aria-hidden="true" />
        <span>{t('permission.question.showQuestion')}</span>
      </Button>
    </motion.div>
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
      <motion.div className={`${PERMISSION_CLASS} elicitation`} role="group" aria-labelledby={id} aria-busy={pending}
        initial={{ opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }} transition={motionTransition.fast}
        aria-describedby={`${id}-status`} data-request-kind={pendingView.kind}
        onClickCapture={blockUnarmedPointer}>
        <span id={`${id}-status`} className="sr-only" role="status" aria-live="polite">{pendingView.liveStatus}</span>
        <div className={PERMISSION_HEAD_CLASS}>
          <IconHand size={15} aria-hidden="true" />
          <span className="permission-head-text">{t('permission.question.securePage', { agent: agentName })}</span>
          {minimizeButton}
        </div>
        <div id={id} className={PERMISSION_TITLE_CLASS}>{request.message}</div>
        <div className={ELICITATION_URL_CLASS}>{host}</div>
        <div className={PERMISSION_ACTIONS_CLASS}>
          {failed && <ApprovalFailure onRetry={() => lastAttempt.current && attempt(lastAttempt.current)} />}
          <Button type="button" variant="ghost" disabled={pending} onClick={() => respond({ action: 'cancel' })}>
            {t('common.cancel')}
          </Button>
          <Button type="button" disabled={pending} onClick={() => respond({ action: 'decline' })}>
            {t('permission.question.notNow')}
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={pending}
            onClick={() => attempt(() => window.linksense
              .openExternal(request.url)
              .then((): ElicitationResponse => ({ action: 'accept' })))}
          >
            {t('permission.question.openPage')}
          </Button>
        </div>
      </motion.div>
    )
  }

  return (
    <motion.form
      className={`${PERMISSION_CLASS} elicitation`}
      initial={{ opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }} transition={motionTransition.fast}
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
      <div className={PERMISSION_HEAD_CLASS}>
        <IconHand size={15} aria-hidden="true" />
        <span className="permission-head-text">{t('permission.question.hasQuestion', { agent: agentName })}</span>
        {minimizeButton}
      </div>
      <div id={id} className={PERMISSION_TITLE_CLASS}>
        {questionTitle}
      </div>
      <div className={ELICITATION_FIELDS_CLASS}>
        {fields.map((field) => (
          <fieldset key={field.key} className={ELICITATION_FIELD_CLASS} disabled={pending}>
            <legend>
              {field.label}
              {field.required && <span aria-label={t('permission.question.required')}> *</span>}
            </legend>
            {field.description && <div className={ELICITATION_DESCRIPTION_CLASS}>{field.description}</div>}
            {field.kind === 'single-select' && (
              <RadioGroup name={field.key} value={values[field.key] as string | undefined} disabled={pending}
                onValueChange={next => setValue(field.key, next)} className="gap-1.5">
                {field.choices.map((choice) => (
                  <label key={String(choice.value)} className={ELICITATION_CHOICE_CLASS}>
                    <RadioGroupItem value={choice.value} disabled={pending} />
                    <span>
                      <strong>{choice.label}</strong>
                      {choice.description && <small>{choice.description}</small>}
                    </span>
                  </label>
                ))}
              </RadioGroup>
            )}
            {field.kind === 'multi-select' &&
              field.choices.map((choice) => {
                const current = Array.isArray(values[field.key]) ? (values[field.key] as string[]) : []
                const value = String(choice.value)
                return (
                  <label key={value} className={ELICITATION_CHOICE_CLASS}>
                    <Checkbox
                      disabled={pending}
                      checked={current.includes(value)}
                      onCheckedChange={(next) =>
                        setValue(
                          field.key,
                          next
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
              <RadioGroup name={field.key} value={typeof values[field.key] === 'boolean' ? String(values[field.key]) : undefined} disabled={pending}
                onValueChange={next => setValue(field.key, next === 'true')} className="elicitation-boolean">
                {[true, false].map(answer => (
                  <label className={ELICITATION_CHOICE_CLASS} key={String(answer)}>
                    <RadioGroupItem value={String(answer)} disabled={pending} />
                    <span>{t(answer ? 'permission.question.yes' : 'decisionForm.no')}</span>
                  </label>
                ))}
              </RadioGroup>
            )}
            {field.kind === 'boolean' && !field.required && (
              <label className={ELICITATION_CHOICE_CLASS}>
                <Checkbox
                  disabled={pending}
                  checked={values[field.key] === true}
                  onCheckedChange={(next) => setValue(field.key, next)}
                />
                <span>{t('permission.question.yes')}</span>
              </label>
            )}
            {field.kind === 'text' && (
              <Input
                className={ELICITATION_INPUT_CLASS}
                aria-label={field.label}
                value={
                  typeof values[field.key] === 'string' ? (values[field.key] as string) : ''
                }
                required={field.required}
                onChange={(event) => setValue(field.key, event.target.value)}
              />
            )}
            {field.kind === 'number' && (
              <Input
                className={ELICITATION_INPUT_CLASS}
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
      <div className={PERMISSION_ACTIONS_CLASS}>
        {failed && <ApprovalFailure onRetry={() => lastAttempt.current && attempt(lastAttempt.current)} />}
        <Button type="button" variant="ghost" disabled={pending} onClick={() => respond({ action: 'cancel' })}>
          {t('common.cancel')}
        </Button>
        <Button type="button" disabled={pending} onClick={() => respond({ action: 'decline' })}>
          {t('permission.question.skip')}
        </Button>
        <Button type="submit" variant="primary" disabled={pending || missingRequired}>
          {pending ? <span className="shimmer">{t('permission.card.submitting')}</span> : t('permission.question.submit')}
        </Button>
      </div>
    </motion.form>
  )
}
