import {
  useMemo,
  useState,
  type FormEvent,
} from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import {
  conversationFormResponseMatchesSchema,
  type ConversationFormPrimitive,
  type ConversationFormResponseContent,
  type ConversationPlanReview,
  type ConversationUserInputRequest,
  type ConversationUserInputResponse,
} from '@linksense/shared'

type FormValue = string | boolean | string[]

const OTHER = '__other__'

function fieldLabel(field: ConversationFormPrimitive, fieldId: string): string {
  return field.title ?? fieldId.replace(/[_-]+/gu, ' ')
}

function fieldOptions(field: ConversationFormPrimitive): Array<{
  value: string
  label: string
  description?: string
}> {
  if (field.type === 'array') {
    return 'enum' in field.items
      ? field.items.enum.map(value => ({ value, label: value }))
      : field.items.anyOf.map(option => ({
          value: option.const,
          label: option.title,
          description: option.description,
        }))
  }
  if (field.type === 'string' && 'oneOf' in field) {
    return field.oneOf.map(option => ({
      value: option.const,
      label: option.title,
      description: option.description,
    }))
  }
  if (field.type === 'string' && 'enum' in field) {
    return field.enum.map((value, index) => ({
      value,
      label: 'enumNames' in field ? field.enumNames?.[index] ?? value : value,
    }))
  }
  return []
}

function initialFieldValue(field: ConversationFormPrimitive): FormValue | undefined {
  if (field.type === 'boolean') return field.default ?? false
  if (field.type === 'array') return field.default ?? []
  if (field.type === 'number' || field.type === 'integer') {
    return field.default === undefined ? '' : String(field.default)
  }
  return typeof field.default === 'string' ? field.default : ''
}

function isMissing(value: FormValue | undefined): boolean {
  if (value === undefined) return true
  if (typeof value === 'string') return value.trim().length === 0
  if (Array.isArray(value)) return value.length === 0
  return false
}

function validateValue(
  field: ConversationFormPrimitive,
  value: FormValue | undefined,
  required: boolean,
  t: TFunction,
): string | null {
  if (isMissing(value))
    return required ? t('cloudAttention.validation.required') : null
  if (
    field.type === 'string' &&
    !('enum' in field) &&
    !('oneOf' in field) &&
    typeof value === 'string'
  ) {
    if (field.minLength !== undefined && value.length < field.minLength) {
      return t('cloudAttention.validation.minLength', {
        count: field.minLength,
      })
    }
    if (field.maxLength !== undefined && value.length > field.maxLength) {
      return t('cloudAttention.validation.maxLength', {
        count: field.maxLength,
      })
    }
  }
  if (
    (field.type === 'number' || field.type === 'integer') &&
    typeof value === 'string'
  ) {
    const number = Number(value)
    if (!Number.isFinite(number))
      return t('cloudAttention.validation.number')
    if (field.type === 'integer' && !Number.isInteger(number)) {
      return t('cloudAttention.validation.integer')
    }
    if (field.minimum !== undefined && number < field.minimum) {
      return t('cloudAttention.validation.minimum', { value: field.minimum })
    }
    if (field.maximum !== undefined && number > field.maximum) {
      return t('cloudAttention.validation.maximum', { value: field.maximum })
    }
  }
  if (field.type === 'array' && Array.isArray(value)) {
    if (field.minItems !== undefined && value.length < field.minItems) {
      return t('cloudAttention.validation.minItems', {
        count: field.minItems,
      })
    }
    if (field.maxItems !== undefined && value.length > field.maxItems) {
      return t('cloudAttention.validation.maxItems', {
        count: field.maxItems,
      })
    }
  }
  return null
}

export function CloudUserInputCard({
  request,
  submitting,
  onSubmit,
}: {
  request: ConversationUserInputRequest
  submitting: boolean
  onSubmit: (response: ConversationUserInputResponse) => Promise<boolean>
}) {
  if (request.kind === 'form') {
    return (
      <StructuredInputCard
        request={request}
        submitting={submitting}
        onSubmit={onSubmit}
      />
    )
  }
  return (
    <QuestionInputCard
      request={request}
      submitting={submitting}
      onSubmit={onSubmit}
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
  const saved =
    request.kind === 'async_questions' ? request.response_content : null
  const [selections, setSelections] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      request.questions.flatMap(question => {
        const value = saved?.[question.id]
        const index = value
          ? question.options?.findIndex(option => option.label === value) ?? -1
          : -1
        return index >= 0 ? [[question.id, String(index)]] : []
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
    <form className="cloud-attention-card" onSubmit={submit}>
      <div className="cloud-attention-head">
        <div>
          <span className="cloud-attention-kicker">
            {request.kind === 'async_questions'
              ? t('cloudAttention.question.kickerAsync')
              : t('cloudAttention.question.kicker')}
          </span>
          <h2>{t('cloudAttention.question.title')}</h2>
        </div>
        <span className="cloud-attention-status">
          {t('cloudAttention.waiting')}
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
                  onChange={event =>
                    setAnswers(current => ({
                      ...current,
                      [question.id]: event.currentTarget.value,
                    }))
                  }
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
  const fields = Object.entries(request.requested_schema.properties)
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
  const errors = Object.fromEntries(
    fields.flatMap(([fieldId, field]) => {
      const error = validateValue(
        field,
        values[fieldId],
        required.has(fieldId),
        t,
      )
      return error ? [[fieldId, error]] : []
    }),
  )
  const approval = request.response_semantics
  const submit = (event: FormEvent) => {
    event.preventDefault()
    setShowErrors(true)
    if (disabled || Object.keys(errors).length > 0) return
    const content = buildFormContent(fields, values)
    if (!conversationFormResponseMatchesSchema(request.requested_schema, content)) {
      return
    }
    void onSubmit({ action: 'accept', content })
  }
  return (
    <form className="cloud-attention-card" onSubmit={submit} noValidate>
      <div className="cloud-attention-head">
        <div>
          <span className="cloud-attention-kicker">
            {approval.kind === 'approval'
              ? t('cloudAttention.form.approvalKicker')
              : t('cloudAttention.form.inputKicker')}
          </span>
          <h2>{request.message}</h2>
        </div>
        <span className="cloud-attention-status">
          {t('cloudAttention.waiting')}
        </span>
      </div>
      <div className="cloud-form-grid">
        {fields.map(([fieldId, field]) => {
          const label = fieldLabel(field, fieldId)
          const options = fieldOptions(field)
          const value = values[fieldId]
          const error = showErrors ? errors[fieldId] : null
          return (
            <label key={fieldId} className="cloud-form-field">
              <span>
                {label}
                {required.has(fieldId) && (
                  <span className="cloud-required" aria-hidden="true"> *</span>
                )}
              </span>
              {field.description && <small>{field.description}</small>}
              {field.type === 'array' ? (
                <span className="cloud-checkbox-list">
                  {options.map(option => {
                    const checked = Array.isArray(value) && value.includes(option.value)
                    return (
                      <label key={option.value} className="cloud-checkbox">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={disabled}
                          onChange={event => {
                            const current = Array.isArray(value) ? value : []
                            setValues(previous => ({
                              ...previous,
                              [fieldId]: event.currentTarget.checked
                                ? [...current, option.value]
                                : current.filter(item => item !== option.value),
                            }))
                          }}
                        />
                        <span title={option.description}>{option.label}</span>
                      </label>
                    )
                  })}
                </span>
              ) : options.length > 0 ? (
                <select
                  className="cloud-form-input"
                  value={typeof value === 'string' ? value : ''}
                  disabled={disabled}
                  required={required.has(fieldId)}
                  onChange={event =>
                    setValues(previous => ({
                      ...previous,
                      [fieldId]: event.currentTarget.value,
                    }))
                  }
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
                    type="checkbox"
                    checked={value === true}
                    disabled={disabled}
                    onChange={event =>
                      setValues(previous => ({
                        ...previous,
                        [fieldId]: event.currentTarget.checked,
                      }))
                    }
                  />
                  <span>{label}</span>
                </label>
              ) : field.type === 'number' || field.type === 'integer' ? (
                <input
                  className="cloud-form-input"
                  type="number"
                  step={field.type === 'integer' ? 1 : 'any'}
                  min={field.minimum}
                  max={field.maximum}
                  value={typeof value === 'string' ? value : ''}
                  disabled={disabled}
                  required={required.has(fieldId)}
                  onChange={event =>
                    setValues(previous => ({
                      ...previous,
                      [fieldId]: event.currentTarget.value,
                    }))
                  }
                />
              ) : (
                <textarea
                  className="cloud-form-input cloud-form-textarea"
                  rows={request.ui_hints[fieldId]?.control === 'textarea' ? 4 : 2}
                  maxLength={
                    field.type === 'string' &&
                    !('enum' in field) &&
                    !('oneOf' in field)
                      ? field.maxLength
                      : undefined
                  }
                  value={typeof value === 'string' ? value : ''}
                  disabled={disabled}
                  required={required.has(fieldId)}
                  placeholder={request.ui_hints[fieldId]?.placeholder}
                  onChange={event =>
                    setValues(previous => ({
                      ...previous,
                      [fieldId]: event.currentTarget.value,
                    }))
                  }
                />
              )}
              {error && <span className="cloud-form-error" role="alert">{error}</span>}
            </label>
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
  const disabled = submitting || review.status !== 'pending'
  return (
    <section className="cloud-attention-card cloud-plan-review" aria-labelledby={`plan-review-${review.id}`}>
      <div className="cloud-attention-head">
        <div>
          <span className="cloud-attention-kicker">
            {t('cloudAttention.plan.kicker')}
          </span>
          <h2 id={`plan-review-${review.id}`}>
            {t('cloudAttention.plan.title')}
          </h2>
        </div>
        <span className="cloud-attention-status">
          {review.status === 'preparing'
            ? t('cloudAttention.plan.preparing')
            : t('cloudAttention.waiting')}
        </span>
      </div>
      {planText && (
        <div className="cloud-plan-excerpt">
          {planText.slice(0, 800)}
          {planText.length > 800 ? '…' : ''}
        </div>
      )}
      {revising && (
        <textarea
          className="cloud-form-input cloud-form-textarea"
          rows={3}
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
          disabled={disabled}
          onClick={() => void onAction('exit')}
        >
          {t('cloudAttention.plan.exit')}
        </button>
        <button
          type="button"
          className="cloud-secondary"
          disabled={disabled}
          onClick={() => void onAction('skip')}
        >
          {t('cloudAttention.plan.skip')}
        </button>
        {revising ? (
          <>
            <button
              type="button"
              className="cloud-secondary"
              onClick={() => setRevising(false)}
            >
              {t('cloudAttention.plan.back')}
            </button>
            <button
              type="button"
              className="cloud-primary"
              disabled={disabled || feedback.trim().length === 0}
              onClick={() => void onAction('revise', feedback)}
            >
              {submitting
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
              onClick={() => setRevising(true)}
            >
              {t('cloudAttention.plan.revise')}
            </button>
            <button
              type="button"
              className="cloud-primary"
              disabled={disabled}
              onClick={() => void onAction('implement')}
            >
              {submitting
                ? t('cloudAttention.plan.starting')
                : t('cloudAttention.plan.implement')}
            </button>
          </>
        )}
      </div>
    </section>
  )
}

function buildFormContent(
  fields: Array<[string, ConversationFormPrimitive]>,
  values: Record<string, FormValue | undefined>,
): ConversationFormResponseContent {
  const content: Record<string, string | boolean | string[] | number> = {}
  for (const [fieldId, field] of fields) {
    const value = values[fieldId]
    if (isMissing(value)) continue
    if (field.type === 'number' || field.type === 'integer') {
      content[fieldId] = Number(value)
    } else {
      content[fieldId] = value as string | boolean | string[]
    }
  }
  return content as ConversationFormResponseContent
}
