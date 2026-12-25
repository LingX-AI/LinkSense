import type { TFunction } from 'i18next'
import {
  conversationFormValueMatchesField,
  type ConversationFormPrimitive,
  type ConversationFormResponseContent,
} from '@linksense/shared'

export type FormValue = string | boolean | string[]

export function fieldLabel(field: ConversationFormPrimitive, fieldId: string): string {
  return field.title ?? fieldId.replace(/[_-]+/gu, ' ')
}

export function fieldOptions(field: ConversationFormPrimitive): Array<{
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

export function initialFieldValue(field: ConversationFormPrimitive): FormValue | undefined {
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

export function validateValue(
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
    const maximum = field.maxLength ?? 4_000
    if (value.length > maximum) {
      return t('cloudAttention.validation.maxLength', {
        count: maximum,
      })
    }
    if (!conversationFormValueMatchesField(field, value)) {
      switch (field.format) {
        case 'email': return t('decisionForm.invalidEmail')
        case 'uri': return t('decisionForm.invalidUri')
        case 'date': return t('decisionForm.invalidDate')
        case 'date-time': return t('decisionForm.invalidDateTime')
      }
      return t('decisionForm.invalid')
    }
    return null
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
    return null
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
  return value !== undefined && conversationFormValueMatchesField(field, value)
    ? null
    : t('decisionForm.invalid')
}

export function buildFormContent(
  fields: Array<[string, ConversationFormPrimitive]>,
  values: Record<string, FormValue | undefined>,
): ConversationFormResponseContent {
  const content: ConversationFormResponseContent = {}
  for (const [fieldId, field] of fields) {
    const value = values[fieldId]
    if (value === undefined || isMissing(value)) continue
    if (field.type === 'number' || field.type === 'integer') {
      content[fieldId] = Number(value)
    } else {
      content[fieldId] = value
    }
  }
  return content
}
