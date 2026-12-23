import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  conversationFormResponseMatchesSchema,
  type ConversationPlanReview,
  type ConversationUserInputRequest,
  type ConversationUserInputResponse,
} from '@linksense/shared'

import {
  buildFormContent,
  fieldLabel,
  fieldOptions,
  initialFieldValue,
  validateValue,
  type FormValue,
} from './cloudFormPresentation'
import './decisionCards.css'

const OTHER = '__other__'

const ATTENTION_CARD_CLASS = 'cloud-attention-card grid gap-2.5 p-3 border border-[color-mix(in_srgb,var(--blue)_22%,var(--border))] rounded-2xl bg-[linear-gradient(135deg,color-mix(in_srgb,var(--brand-soft)_70%,transparent),transparent_55%),var(--bg-elevated)] shadow-[0_8px_26px_rgba(17,19,20,0.06)]'
const ATTENTION_HEAD_CLASS = 'cloud-attention-head flex items-start justify-between gap-4 [@container_main-workspace_(max-width:580px)]:gap-2 [&_h2]:mt-1 [&_h2]:mx-0 [&_h2]:mb-0 [&_h2]:text-ink [&_h2]:text-section-title [&_h2]:font-[560] [&_h2]:leading-[1.4] [&_h2]:whitespace-pre-wrap'
const ATTENTION_KICKER_CLASS = 'cloud-attention-kicker text-brand text-[10px] font-bold tracking-[0.07em] uppercase'
const ATTENTION_STATUS_CLASS = 'cloud-attention-status flex-none py-[3px] px-[7px] rounded-full bg-selected text-muted text-[10px] font-semibold'
const FORM_INPUT_CLASS = 'cloud-form-input w-full min-w-0 py-2 px-[9px] border border-edge rounded-[9px] outline-0 bg-canvas text-ink font-[inherit] text-[12.5px] font-normal select-text focus:border-[var(--border-strong)]'
const CHOICE_CLASS = 'cloud-choice flex items-start gap-2 min-w-0 py-2 px-[9px] border border-[var(--desktop-group-edge)] rounded-[10px] bg-canvas cursor-pointer hover:border-[color-mix(in_srgb,var(--blue)_30%,var(--border))] hover:bg-hover [&_input]:mt-0.5 [&_input]:mx-0 [&_input]:mb-0 [&_input]:accent-[var(--brand)]'
const CHECKBOX_CLASS = 'cloud-checkbox flex items-start gap-2 min-w-0 py-2 px-[9px] border border-[var(--desktop-group-edge)] rounded-[10px] bg-canvas cursor-pointer hover:border-[color-mix(in_srgb,var(--blue)_30%,var(--border))] hover:bg-hover [&_input]:mt-0.5 [&_input]:mx-0 [&_input]:mb-0 [&_input]:accent-[var(--brand)]'
const CHECKBOX_LIST_ITEM_CLASS = 'cloud-checkbox flex items-center gap-2 min-w-0 py-1.5 px-2 border border-[var(--desktop-group-edge)] rounded-[10px] bg-canvas cursor-pointer font-[450] hover:border-[color-mix(in_srgb,var(--blue)_30%,var(--border))] hover:bg-hover [&_input]:mt-0 [&_input]:mx-0 [&_input]:mb-0 [&_input]:accent-[var(--brand)]'
const CHOICE_LIST_CLASS = 'cloud-choice-list grid gap-[5px]'
const CHECKBOX_LIST_CLASS = 'cloud-checkbox-list flex flex-wrap gap-[5px]'
const ATTENTION_ACTIONS_CLASS = 'cloud-attention-actions flex flex-wrap justify-end gap-[7px] [&_button]:min-h-[31px]'
const PRIMARY_CLASS = 'cloud-primary min-h-9 py-2 px-3.5 rounded-[10px] text-[12.5px] font-semibold border border-edge bg-brand text-accent-fg hover:brightness-106'
const SECONDARY_CLASS = 'cloud-secondary min-h-9 py-2 px-3.5 rounded-[10px] text-[12.5px] font-semibold border border-edge text-muted hover:bg-hover hover:text-ink'

export function CloudUserInputCard({
  request,
  submitting,
  onSubmit,
}: {
  request: ConversationUserInputRequest
  submitting: boolean
  onSubmit: (response: ConversationUserInputResponse) => Promise<boolean>
}) {
  const inFlight = useRef(false)
  const respond = async (response: ConversationUserInputResponse) => {
    if (inFlight.current || submitting || request.status !== 'pending') return false
    inFlight.current = true
    try {
      return await onSubmit(response)
    } finally {
      inFlight.current = false
    }
  }
  if (request.kind === 'form') {
    return (
      <StructuredInputCard
        request={request}
        submitting={submitting || request.status === 'answering'}
        onSubmit={respond}
      />
    )
  }
  return (
    <QuestionInputCard
      request={request}
      submitting={submitting || request.status === 'answering'}
      onSubmit={respond}
    />
  )
}

function QuestionInputCard({
  request,
  submitting,
  onSubmit,
}: {
  request: Extract<
    ConversationUserInputRequest,
    { kind: 'questions' | 'async_questions' }
  >
  submitting: boolean
  onSubmit: (response: ConversationUserInputResponse) => Promise<boolean>
}) {
  const { t } = useTranslation()
  const titleId = useId()
  const saved =
    request.kind === 'async_questions' ? request.response_content : null
  const [selections, setSelections] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      request.questions.flatMap(question => {
        const value = saved?.[question.id]
        const index = value
          ? question.options?.findIndex(option => option.label === value) ?? -1
          : -1
        if (index >= 0) return [[question.id, String(index)]]
        return value && question.is_other ? [[question.id, OTHER]] : []
      }),
    ),
  )
  const [answers, setAnswers] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(saved ?? {}).filter((entry): entry is [string, string] =>
        typeof entry[1] === 'string',
      ),
    ),
  )
  const disabled = submitting || request.status !== 'pending'
  const complete = request.questions.every(question => {
    const options = question.options ?? []
    const selected = selections[question.id]
    if (options.length === 0 || selected === OTHER) {
      return (answers[question.id] ?? '').trim().length > 0
    }
    return selected !== undefined && options[Number(selected)] !== undefined
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (disabled || !complete) return
    const content = Object.fromEntries(
      request.questions.flatMap(question => {
        const options = question.options ?? []
        const selected = selections[question.id]
        const answer =
          options.length === 0 || selected === OTHER
            ? answers[question.id]?.trim()
            : options[Number(selected)]?.label
        return answer ? [[question.id, answer]] : []
      }),
    )
    void onSubmit({ action: 'accept', content })
  }
  return (
    <form className={ATTENTION_CARD_CLASS} aria-labelledby={titleId} aria-busy={submitting} onSubmit={submit}>
      <div className={ATTENTION_HEAD_CLASS}>
        <div>
          <span className={ATTENTION_KICKER_CLASS}>
            {request.kind === 'async_questions'
              ? t('cloudAttention.question.kickerAsync')
              : t('cloudAttention.question.kicker')}
          </span>
          <h2 id={titleId}>{t('cloudAttention.question.title')}</h2>
        </div>
        <span className={ATTENTION_STATUS_CLASS} role="status">
          {t(submitting ? 'cloudAttention.submitting' : 'cloudAttention.waiting')}
        </span>
      </div>
      <div className="cloud-question-list grid gap-2.5 [&_fieldset]:min-w-0 [&_fieldset]:grid [&_fieldset]:gap-[9px] [&_fieldset]:m-0 [&_fieldset]:p-0 [&_fieldset]:border-0 [&_legend]:p-0 [&_legend]:text-ink [&_legend]:text-[13px] [&_legend]:font-[550] [&_legend]:leading-[1.45]">
        {request.questions.map(question => {
          const options = question.options ?? []
          const selected = selections[question.id]
          return (
            <fieldset key={question.id} disabled={disabled}>
              <legend>
                {question.header && (
                  <span className="cloud-question-header block mb-[3px] text-subtle text-[10px] font-[650] tracking-[0.04em] uppercase">{question.header}</span>
                )}
                {question.question}
              </legend>
              {options.length > 0 && (
                <div className={CHOICE_LIST_CLASS}>
                  {options.map((option, index) => (
                    <label key={`${option.label}:${index}`} className={CHOICE_CLASS}>
                      <input
                        type="radio"
                        name={`${request.id}:${question.id}`}
                        value={String(index)}
                        checked={selected === String(index)}
                        onChange={() =>
                          setSelections(current => ({
                            ...current,
                            [question.id]: String(index),
                          }))
                        }
                      />
                      <span className="min-w-0 grid gap-0.5">
                        <strong className="text-[12.5px] font-[540]">{option.label}</strong>
                        {option.description && <small className="text-subtle text-[11px] leading-[1.4]">{option.description}</small>}
                      </span>
                    </label>
                  ))}
                  {question.is_other && (
                    <label className={CHOICE_CLASS}>
                      <input
                        type="radio"
                        name={`${request.id}:${question.id}`}
                        value={OTHER}
                        checked={selected === OTHER}
                        onChange={() =>
                          setSelections(current => ({
                            ...current,
                            [question.id]: OTHER,
                          }))
                        }
                      />
                      <span className="min-w-0 grid gap-0.5">
                        <strong className="text-[12.5px] font-[540]">{t('cloudAttention.question.other')}</strong>
                      </span>
                    </label>
                  )}
                </div>
              )}
              {(options.length === 0 || selected === OTHER) && (
                <input
                  className={FORM_INPUT_CLASS}
                  type={question.is_secret ? 'password' : 'text'}
                  maxLength={4_000}
                  value={answers[question.id] ?? ''}
                  placeholder={t('cloudAttention.question.placeholder')}
                  aria-label={question.question}
                  autoComplete={question.is_secret ? 'new-password' : 'off'}
                  spellCheck={!question.is_secret}
                  onChange={event => {
                    const answer = event.currentTarget.value
                    setAnswers(current => ({ ...current, [question.id]: answer }))
                  }}
                />
              )}
            </fieldset>
          )
        })}
      </div>
      <div className={ATTENTION_ACTIONS_CLASS}>
        <button
          type="button"
          className={SECONDARY_CLASS}
          disabled={disabled}
          onClick={() => void onSubmit({ action: 'cancel' })}
        >
          {t('cloudAttention.cancel')}
        </button>
        <button type="submit" className={PRIMARY_CLASS} disabled={disabled || !complete}>
          {submitting
            ? t('cloudAttention.submitting')
            : t('cloudAttention.question.submit')}
        </button>
      </div>
    </form>
  )
}

function StructuredInputCard({
  request,
  submitting,
  onSubmit,
}: {
  request: Extract<ConversationUserInputRequest, { kind: 'form' }>
  submitting: boolean
  onSubmit: (response: ConversationUserInputResponse) => Promise<boolean>
}) {
  const { t } = useTranslation()
  const titleId = useId()
  const fields = useMemo(
    () => Object.entries(request.requested_schema.properties),
    [request.requested_schema.properties],
  )
  const required = useMemo(
    () => new Set(request.requested_schema.required ?? []),
    [request.requested_schema.required],
  )
  const [values, setValues] = useState<Record<string, FormValue | undefined>>(
    () =>
      Object.fromEntries(
        fields.map(([fieldId, field]) => [fieldId, initialFieldValue(field)]),
      ),
  )
  const [showErrors, setShowErrors] = useState(false)
  const disabled = submitting || request.status !== 'pending'
  const errors = useMemo(() => Object.fromEntries(
    fields.flatMap(([fieldId, field]) => {
      const error = validateValue(
        field,
        values[fieldId],
        required.has(fieldId),
        t,
      )
      return error ? [[fieldId, error]] : []
    }),
  ), [fields, required, t, values])
  const approval = request.response_semantics
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (disabled) return
    setShowErrors(true)
    const firstError = fields.findIndex(([fieldId]) => Object.hasOwn(errors, fieldId))
    if (firstError >= 0) {
      event.currentTarget.querySelectorAll('.cloud-form-field')[firstError]
        ?.querySelector<HTMLElement>('input, select, textarea')?.focus()
      return
    }
    const content = buildFormContent(fields, values)
    if (!conversationFormResponseMatchesSchema(request.requested_schema, content)) {
      return
    }
    void onSubmit({ action: 'accept', content })
  }
  return (
    <form className={ATTENTION_CARD_CLASS} aria-labelledby={titleId} aria-busy={submitting} onSubmit={submit} noValidate>
      <div className={ATTENTION_HEAD_CLASS}>
        <div>
          <span className={ATTENTION_KICKER_CLASS}>
            {approval.kind === 'approval'
              ? t('cloudAttention.form.approvalKicker')
              : t('cloudAttention.form.inputKicker')}
          </span>
          <h2 id={titleId}>{request.message}</h2>
        </div>
        <span className={ATTENTION_STATUS_CLASS} role="status">
          {t(submitting ? 'cloudAttention.submitting' : 'cloudAttention.waiting')}
        </span>
      </div>
      <div className="cloud-form-grid grid gap-2.5">
        {fields.map(([fieldId, field]) => {
          const label = fieldLabel(field, fieldId)
          const options = fieldOptions(field)
          const value = values[fieldId]
          const error = showErrors && Object.hasOwn(errors, fieldId) ? errors[fieldId] : null
          const hint = request.ui_hints[fieldId]
          const id = `${titleId}-${fieldId}`
          const radio = options.length > 0 && hint?.control === 'radio' && field.type === 'string'
          const setValue = (answer: FormValue) => {
            setValues(previous => ({ ...previous, [fieldId]: answer }))
          }
          const describedBy = [
            field.description ? `${id}-description` : '',
            error ? `${id}-error` : '',
          ].filter(Boolean).join(' ') || undefined
          const input = {
            id,
            name: fieldId,
            disabled,
            required: required.has(fieldId),
            'aria-invalid': error ? true : undefined,
            'aria-describedby': describedBy,
          }
          const text = {
            ...input,
            maxLength: ('maxLength' in field ? field.maxLength : undefined) ?? 4_000,
            value: typeof value === 'string' ? value : '',
            placeholder: hint?.placeholder,
          }
          return (
            <div key={fieldId} className="cloud-form-field min-w-0 grid gap-[5px] text-ink text-[12px] font-[540] [&>small]:text-subtle [&>small]:text-[10.5px] [&>small]:font-normal [&>small]:leading-[1.4]">
              {field.type !== 'boolean' && (
                <label id={`${id}-label`} htmlFor={radio || field.type === 'array' ? undefined : id}>
                  {label}
                  {input.required && <span className="cloud-required text-danger" aria-hidden="true"> *</span>}
                </label>
              )}
              {field.description && <small id={`${id}-description`}>{field.description}</small>}
              {field.type === 'array' || radio ? (
                <div
                  className={radio ? CHOICE_LIST_CLASS : CHECKBOX_LIST_CLASS}
                  role={radio ? 'radiogroup' : 'group'}
                  aria-labelledby={`${id}-label`}
                  aria-describedby={describedBy}
                  aria-required={radio ? input.required : undefined}
                  aria-invalid={input['aria-invalid']}
                >
                  {options.map(option => (
                    <label key={option.value} className={radio ? CHOICE_CLASS : CHECKBOX_LIST_ITEM_CLASS}>
                      <input
                        type={radio ? 'radio' : 'checkbox'}
                        name={fieldId}
                        value={option.value}
                        checked={radio ? value === option.value : Array.isArray(value) && value.includes(option.value)}
                        disabled={disabled}
                        onChange={event => {
                          if (radio) return setValue(option.value)
                          const current = Array.isArray(value) ? value : []
                          setValue(event.currentTarget.checked
                            ? [...current, option.value]
                            : current.filter(item => item !== option.value))
                        }}
                      />
                      <span className="min-w-0 grid gap-0.5">
                        <strong className="text-[12.5px] font-[540]">{option.label}</strong>
                        {option.description && <small className="text-subtle text-[11px] leading-[1.4]">{option.description}</small>}
                      </span>
                    </label>
                  ))}
                </div>
              ) : options.length > 0 ? (
                <select
                  {...input}
                  className={FORM_INPUT_CLASS}
                  value={typeof value === 'string' ? value : ''}
                  onChange={event => setValue(event.currentTarget.value)}
                >
                  <option value="">{t('cloudAttention.form.choose')}</option>
                  {options.map(option => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : field.type === 'boolean' ? (
                <label className={CHECKBOX_CLASS}>
                  <input
                    {...input}
                    type="checkbox"
                    required={false}
                    checked={value === true}
                    onChange={event => setValue(event.currentTarget.checked)}
                  />
                  <span>{label}</span>
                </label>
              ) : field.type === 'number' || field.type === 'integer' ? (
                <input
                  {...input}
                  className={FORM_INPUT_CLASS}
                  type="number"
                  step={field.type === 'integer' ? 1 : 'any'}
                  min={field.minimum}
                  max={field.maximum}
                  value={typeof value === 'string' ? value : ''}
                  placeholder={hint?.placeholder}
                  onChange={event => setValue(event.currentTarget.value)}
                />
              ) : hint?.control === 'textarea' || ('maxLength' in field && (field.maxLength ?? 0) > 500) ? (
                <textarea
                  {...text}
                  className={`${FORM_INPUT_CLASS} cloud-form-textarea resize-y leading-[1.45]`}
                  rows={4}
                  onChange={event => setValue(event.currentTarget.value)}
                />
              ) : (
                <input
                  {...text}
                  className={FORM_INPUT_CLASS}
                  type={('format' in field && field.format === 'email') ? 'email'
                    : ('format' in field && field.format === 'uri') ? 'url'
                      : ('format' in field && field.format === 'date') ? 'date' : 'text'}
                  onChange={event => setValue(event.currentTarget.value)}
                />
              )}
              {error && <span id={`${id}-error`} className="cloud-form-error text-danger text-[10.5px] font-[450]" role="alert">{error}</span>}
            </div>
          )
        })}
      </div>
      <div className={ATTENTION_ACTIONS_CLASS}>
        <button
          type="button"
          className={SECONDARY_CLASS}
          disabled={disabled}
          onClick={() => void onSubmit({ action: 'cancel' })}
        >
          {t('cloudAttention.cancel')}
        </button>
        <button type="submit" className={PRIMARY_CLASS} disabled={disabled}>
          {submitting
            ? t('cloudAttention.submitting')
            : approval.kind === 'approval'
              ? t('cloudAttention.form.submitDecision')
              : t('cloudAttention.form.submit')}
        </button>
      </div>
    </form>
  )
}

export function CloudPlanReviewCard({
  review,
  planText,
  submitting,
  onAction,
}: {
  review: ConversationPlanReview
  planText: string | null
  submitting: boolean
  onAction: (
    action: 'implement' | 'revise' | 'skip' | 'exit',
    feedback?: string,
  ) => Promise<boolean>
}) {
  const { t } = useTranslation()
  const [revising, setRevising] = useState(false)
  const [feedback, setFeedback] = useState('')
  const inFlight = useRef(false)
  const [action, setAction] = useState<Parameters<typeof onAction>[0] | null>(null)
  const disabled = submitting || action !== null || review.status !== 'pending'
  const decide = async (next: Parameters<typeof onAction>[0]) => {
    if (disabled || inFlight.current) return
    inFlight.current = true
    setAction(next)
    try {
      await onAction(next, next === 'revise' ? feedback : undefined)
    } finally {
      inFlight.current = false
      setAction(null)
    }
  }
  const reviseButton = useRef<HTMLButtonElement>(null)
  const revisionField = useRef<HTMLTextAreaElement>(null)
  const restoreFocus = useRef(false)
  useEffect(() => {
    if (revising) revisionField.current?.focus()
    else if (restoreFocus.current) {
      restoreFocus.current = false
      reviseButton.current?.focus()
    }
  }, [revising])
  return (
    <section className={`${ATTENTION_CARD_CLASS} cloud-plan-review`} aria-busy={submitting} aria-labelledby={`plan-review-${review.id}`}>
      <div className={ATTENTION_HEAD_CLASS}>
        <div>
          <span className={ATTENTION_KICKER_CLASS}>
            {t('cloudAttention.plan.kicker')}
          </span>
          <h2 id={`plan-review-${review.id}`}>
            {t('cloudAttention.plan.title')}
          </h2>
        </div>
        <span className={ATTENTION_STATUS_CLASS} role="status">
          {review.status === 'preparing'
            ? t('cloudAttention.plan.preparing')
            : t(submitting ? 'cloudAttention.submitting' : 'cloudAttention.waiting')}
        </span>
      </div>
      {planText && (
        <div className="cloud-plan-excerpt max-h-[170px] overflow-auto py-2.5 px-[11px] border border-edge rounded-[10px] bg-[color-mix(in_srgb,var(--bg)_70%,transparent)] text-muted text-[11.5px] leading-normal whitespace-pre-wrap select-text" role="region" aria-label={t('cloudAttention.plan.title')} tabIndex={0}>
          {planText}
        </div>
      )}
      {revising && (
        <textarea
          className={`${FORM_INPUT_CLASS} cloud-form-textarea resize-y leading-[1.45]`}
          rows={3}
          disabled={disabled}
          ref={revisionField}
          maxLength={1_000_000}
          value={feedback}
          placeholder={t('cloudAttention.plan.feedbackPlaceholder')}
          aria-label={t('cloudAttention.plan.feedbackAria')}
          onChange={event => setFeedback(event.currentTarget.value)}
        />
      )}
      <div className={ATTENTION_ACTIONS_CLASS}>
        <button
          type="button"
          className={SECONDARY_CLASS}
          disabled={disabled || revising}
          onClick={() => void decide('exit')}
        >
          {t('cloudAttention.plan.exit')}
        </button>
        <button
          type="button"
          className={SECONDARY_CLASS}
          disabled={disabled || revising}
          onClick={() => void decide('skip')}
        >
          {t('cloudAttention.plan.skip')}
        </button>
        {revising ? (
          <>
            <button
              type="button"
              className={SECONDARY_CLASS}
              disabled={disabled}
              onClick={() => { restoreFocus.current = true; setRevising(false) }}
            >
              {t('cloudAttention.plan.back')}
            </button>
            <button
              type="button"
              className={PRIMARY_CLASS}
              disabled={disabled || feedback.trim().length === 0}
              onClick={() => void decide('revise')}
            >
              {action === 'revise'
                ? t('cloudAttention.plan.sending')
                : t('cloudAttention.plan.submitRevision')}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className={SECONDARY_CLASS}
              disabled={disabled}
              ref={reviseButton}
              onClick={() => setRevising(true)}
            >
              {t('cloudAttention.plan.revise')}
            </button>
            <button
              type="button"
              className={PRIMARY_CLASS}
              disabled={disabled}
              onClick={() => void decide('implement')}
            >
              {action === 'implement'
                ? t('cloudAttention.plan.starting')
                : t('cloudAttention.plan.implement')}
            </button>
          </>
        )}
      </div>
    </section>
  )
}
