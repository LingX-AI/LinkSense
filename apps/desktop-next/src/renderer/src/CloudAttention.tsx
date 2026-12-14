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
    <form className="cloud-attention-card" aria-labelledby={titleId} aria-busy={submitting} onSubmit={submit}>
      <div className="cloud-attention-head">
        <div>
          <span className="cloud-attention-kicker">
            {request.kind === 'async_questions'
              ? t('cloudAttention.question.kickerAsync')
              : t('cloudAttention.question.kicker')}
          </span>
          <h2 id={titleId}>{t('cloudAttention.question.title')}</h2>
        </div>
        <span className="cloud-attention-status" role="status">
          {t(submitting ? 'cloudAttention.submitting' : 'cloudAttention.waiting')}
        </span>
      </div>
      <div className="cloud-question-list">
        {request.questions.map(question => {
          const options = question.options ?? []
          const selected = selections[question.id]
          return (
            <fieldset key={question.id} disabled={disabled}>
              <legend>
                {question.header && (
                  <span className="cloud-question-header">{question.header}</span>
                )}
                {question.question}
              </legend>
              {options.length > 0 && (
                <div className="cloud-choice-list">
                  {options.map((option, index) => (
                    <label key={`${option.label}:${index}`} className="cloud-choice">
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
                      <span>
                        <strong>{option.label}</strong>
                        {option.description && <small>{option.description}</small>}
                      </span>
                    </label>
                  ))}
                  {question.is_other && (
                    <label className="cloud-choice">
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
                      <span>
                        <strong>{t('cloudAttention.question.other')}</strong>
                      </span>
                    </label>
                  )}
                </div>
              )}
              {(options.length === 0 || selected === OTHER) && (
                <input
                  className="cloud-form-input"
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
      <div className="cloud-attention-actions">
        <button
          type="button"
          className="cloud-secondary"
          disabled={disabled}
          onClick={() => void onSubmit({ action: 'cancel' })}
        >
          {t('cloudAttention.cancel')}
        </button>
        <button type="submit" className="cloud-primary" disabled={disabled || !complete}>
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
    <form className="cloud-attention-card" aria-labelledby={titleId} aria-busy={submitting} onSubmit={submit} noValidate>
      <div className="cloud-attention-head">
        <div>
          <span className="cloud-attention-kicker">
            {approval.kind === 'approval'
              ? t('cloudAttention.form.approvalKicker')
              : t('cloudAttention.form.inputKicker')}
          </span>
          <h2 id={titleId}>{request.message}</h2>
        </div>
        <span className="cloud-attention-status" role="status">
          {t(submitting ? 'cloudAttention.submitting' : 'cloudAttention.waiting')}
        </span>
      </div>
      <div className="cloud-form-grid">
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
            <div key={fieldId} className="cloud-form-field">
              {field.type !== 'boolean' && (
                <label id={`${id}-label`} htmlFor={radio || field.type === 'array' ? undefined : id}>
                  {label}
                  {input.required && <span className="cloud-required" aria-hidden="true"> *</span>}
                </label>
              )}
              {field.description && <small id={`${id}-description`}>{field.description}</small>}
              {field.type === 'array' || radio ? (
                <div
                  className={radio ? 'cloud-choice-list' : 'cloud-checkbox-list'}
                  role={radio ? 'radiogroup' : 'group'}
                  aria-labelledby={`${id}-label`}
                  aria-describedby={describedBy}
                  aria-required={radio ? input.required : undefined}
                  aria-invalid={input['aria-invalid']}
                >
                  {options.map(option => (
                    <label key={option.value} className={radio ? 'cloud-choice' : 'cloud-checkbox'}>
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
                      <span>
                        {option.label}
                        {option.description && <small>{option.description}</small>}
                      </span>
                    </label>
                  ))}
                </div>
              ) : options.length > 0 ? (
                <select
                  {...input}
                  className="cloud-form-input"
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
                <label className="cloud-checkbox">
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
                  className="cloud-form-input"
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
                  className="cloud-form-input cloud-form-textarea"
                  rows={4}
                  onChange={event => setValue(event.currentTarget.value)}
                />
              ) : (
                <input
                  {...text}
                  className="cloud-form-input"
                  type={('format' in field && field.format === 'email') ? 'email'
                    : ('format' in field && field.format === 'uri') ? 'url'
                      : ('format' in field && field.format === 'date') ? 'date' : 'text'}
                  onChange={event => setValue(event.currentTarget.value)}
                />
              )}
              {error && <span id={`${id}-error`} className="cloud-form-error" role="alert">{error}</span>}
            </div>
          )
        })}
      </div>
      <div className="cloud-attention-actions">
        <button
          type="button"
          className="cloud-secondary"
          disabled={disabled}
          onClick={() => void onSubmit({ action: 'cancel' })}
        >
          {t('cloudAttention.cancel')}
        </button>
        <button type="submit" className="cloud-primary" disabled={disabled}>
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
    <section className="cloud-attention-card cloud-plan-review" aria-busy={submitting} aria-labelledby={`plan-review-${review.id}`}>
      <div className="cloud-attention-head">
        <div>
          <span className="cloud-attention-kicker">
            {t('cloudAttention.plan.kicker')}
          </span>
          <h2 id={`plan-review-${review.id}`}>
            {t('cloudAttention.plan.title')}
          </h2>
        </div>
        <span className="cloud-attention-status" role="status">
          {review.status === 'preparing'
            ? t('cloudAttention.plan.preparing')
            : t(submitting ? 'cloudAttention.submitting' : 'cloudAttention.waiting')}
        </span>
      </div>
      {planText && (
        <div className="cloud-plan-excerpt" role="region" aria-label={t('cloudAttention.plan.title')} tabIndex={0}>
          {planText}
        </div>
      )}
      {revising && (
        <textarea
          className="cloud-form-input cloud-form-textarea"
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
      <div className="cloud-attention-actions">
        <button
          type="button"
          className="cloud-secondary"
          disabled={disabled || revising}
          onClick={() => void decide('exit')}
        >
          {t('cloudAttention.plan.exit')}
        </button>
        <button
          type="button"
          className="cloud-secondary"
          disabled={disabled || revising}
          onClick={() => void decide('skip')}
        >
          {t('cloudAttention.plan.skip')}
        </button>
        {revising ? (
          <>
            <button
              type="button"
              className="cloud-secondary"
              disabled={disabled}
              onClick={() => { restoreFocus.current = true; setRevising(false) }}
            >
              {t('cloudAttention.plan.back')}
            </button>
            <button
              type="button"
              className="cloud-primary"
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
              className="cloud-secondary"
              disabled={disabled}
              ref={reviseButton}
              onClick={() => setRevising(true)}
            >
              {t('cloudAttention.plan.revise')}
            </button>
            <button
              type="button"
              className="cloud-primary"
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
