import {
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react"
import dayjs from "dayjs"
import type { TFunction } from "i18next"
import { useTranslation } from "react-i18next"

import {
  conversationFormResponseMatchesSchema,
  conversationFormRecommendationDelayMs,
  conversationFormValueMatchesField,
  type ConversationFormPrimitive,
  type ConversationFormResponseContent,
  type ConversationFormUiHint,
  type ConversationFormResponseValue,
  type ConversationUserInputResponse,
} from "@linksense/shared"

import type { ConversationUserInputRequest } from "@/api/contracts"
import { DatePicker } from "@/components/forms/date-picker"
import { DateTimePicker } from "@/components/forms/date-time-picker"
import { Button } from "@/components/ui/button"
import { CardContent } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  RadioGroup,
  RadioGroupItem,
  RadioGroupOption,
} from "@/components/ui/radio-group"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { ConversationUserInputRequestFooter } from "@/features/conversations/conversation-user-input-request-footer"
import { useFormRecommendationCountdown } from "@/features/conversations/use-form-recommendation-countdown"
import { cn } from "@/lib/utils"

type StructuredRequest = Extract<ConversationUserInputRequest, { kind: "form" }>
type FormValue = string | boolean | string[]

export function ConversationStructuredUserInputForm({
  request,
  formId,
  disabled,
  submitting,
  terminal,
  onSubmit,
}: {
  request: StructuredRequest
  formId: string
  disabled: boolean
  submitting: boolean
  terminal: boolean
  onSubmit: (response: ConversationUserInputResponse) => void
}) {
  const { t } = useTranslation()
  const remainingSeconds = useFormRecommendationCountdown(request)
  const recommendation =
    request.waiting_policy?.kind === "optional"
      ? request.waiting_policy.recommendation
      : null
  const waitingForRecommendation = remainingSeconds === 0
  const formDisabled = disabled || waitingForRecommendation
  const savedAnswer =
    request.response_source !== null && request.response_content !== null
  const [values, setValues] = useState<Record<string, FormValue>>(() =>
    initialValues(request)
  )
  const [validatedFields, setValidatedFields] = useState<Set<string>>(
    () => new Set()
  )
  const required = useMemo(
    () => new Set(request.requested_schema.required ?? []),
    [request.requested_schema.required]
  )
  const fields = Object.entries(request.requested_schema.properties)
  const fieldError = (id: string, field: ConversationFormPrimitive) =>
    validateField(field, values[id], required.has(id), t)

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (formDisabled) return
    setValidatedFields(new Set(fields.map(([id]) => id)))
    if (fields.some(([id, field]) => fieldError(id, field))) return
    const content = buildResponseContent(request, values)
    if (
      !conversationFormResponseMatchesSchema(request.requested_schema, content)
    ) {
      return
    }
    onSubmit({ action: "accept", content })
  }

  const clearValidation = (fieldId: string) => {
    setValidatedFields((current) => {
      if (!current.has(fieldId)) return current
      const next = new Set(current)
      next.delete(fieldId)
      return next
    })
  }

  return (
    <form
      className={cn(
        "conversation-structured-user-input-form",
        terminal && "conversation-structured-user-input-form-readonly",
        "flex min-h-0 flex-1 flex-col gap-0",
        !terminal && "-mb-(--card-spacing)"
      )}
      onSubmit={handleSubmit}
      noValidate
      aria-readonly={terminal || savedAnswer || undefined}
    >
      <CardContent className="pb-(--card-spacing)">
        <FieldGroup>
          {fields.map(([fieldId, field], index) => (
            <StructuredField
              key={fieldId}
              fieldId={fieldId}
              inputId={`${formId}-field-${index}`}
              field={field}
              value={values[fieldId]}
              required={required.has(fieldId)}
              disabled={formDisabled || savedAnswer}
              recommendation={recommendation?.[fieldId]}
              error={
                validatedFields.has(fieldId) ? fieldError(fieldId, field) : null
              }
              uiHint={request.ui_hints[fieldId]}
              onBlur={() =>
                setValidatedFields((current) => new Set(current).add(fieldId))
              }
              onEditStart={() => clearValidation(fieldId)}
              onChange={(value) => {
                clearValidation(fieldId)
                setValues((current) => ({ ...current, [fieldId]: value }))
              }}
            />
          ))}
        </FieldGroup>
      </CardContent>
      {!terminal && (
        <ConversationUserInputRequestFooter
          disabled={formDisabled}
          cancelDisabled={disabled || savedAnswer}
          complete
          submitting={submitting}
          hint={
            <FieldDescription
              size="sm"
              role={recommendation ? "timer" : undefined}
            >
              {recommendation
                ? waitingForRecommendation
                  ? t("conversation.userInput.applyingRecommendation")
                  : t("conversation.userInput.recommendationCountdown", {
                      seconds:
                        remainingSeconds ??
                        conversationFormRecommendationDelayMs / 1_000,
                    })
                : t("conversation.userInput.requiredWaiting")}
            </FieldDescription>
          }
          onCancel={() => onSubmit({ action: "cancel" })}
        >
          {recommendation && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={formDisabled || savedAnswer}
              onClick={() =>
                onSubmit({ action: "accept", content: recommendation })
              }
            >
              {t("conversation.userInput.useRecommendation")}
            </Button>
          )}
        </ConversationUserInputRequestFooter>
      )}
    </form>
  )
}

function isWithinField(
  field: HTMLElement,
  target: EventTarget | null
): boolean {
  if (!(target instanceof Node)) return false
  if (field.contains(target)) return true
  // Date and time pickers render their dialogs outside the field.
  for (const trigger of field.querySelectorAll("[aria-controls]")) {
    const id = trigger.getAttribute("aria-controls")
    if (id && field.ownerDocument.getElementById(id)?.contains(target))
      return true
  }
  return false
}

function StructuredField({
  fieldId,
  inputId,
  field,
  value,
  required,
  disabled,
  error,
  uiHint,
  recommendation,
  onBlur,
  onEditStart,
  onChange,
}: {
  fieldId: string
  inputId: string
  field: ConversationFormPrimitive
  value: FormValue | undefined
  required: boolean
  disabled: boolean
  error: string | null
  uiHint?: ConversationFormUiHint
  recommendation?: ConversationFormResponseValue
  onBlur: () => void
  onEditStart: () => void
  onChange: (value: FormValue) => void
}) {
  const { t } = useTranslation()
  const invalid = Boolean(error)
  const errorId = `${inputId}-error`
  const descriptionId = `${inputId}-description`
  const describedBy = [
    field.description ? descriptionId : null,
    error ? errorId : null,
  ]
    .filter(Boolean)
    .join(" ")
  const label = field.title ?? fieldId
  const singleSelect = "enum" in field || "oneOf" in field
  const radio = singleSelect && uiHint?.control === "radio"
  const dropdown = singleSelect && !radio
  const labelId = radio ? `${inputId}-label` : undefined

  return (
    <Field
      className="min-w-0 gap-1.5"
      data-invalid={invalid || undefined}
      data-disabled={disabled || undefined}
      onBlur={(event) => {
        if (disabled || dropdown) return
        if (!isWithinField(event.currentTarget, event.relatedTarget)) onBlur()
      }}
    >
      <FieldLabel
        id={labelId}
        htmlFor={radio ? undefined : inputId}
        className="text-sm font-medium"
        required={required}
      >
        {label}
      </FieldLabel>
      {field.description && (
        <FieldDescription id={descriptionId} size="sm" className="leading-4">
          {field.description}
        </FieldDescription>
      )}
      {recommendation !== undefined && (
        <FieldDescription size="sm" className="leading-4">
          {t("conversation.userInput.recommendedAnswer", {
            answer: formatRecommendation(field, recommendation, t),
          })}
        </FieldDescription>
      )}
      <StructuredControl
        field={field}
        inputId={inputId}
        label={label}
        labelId={labelId}
        required={required}
        radio={radio}
        value={value}
        disabled={disabled}
        invalid={invalid}
        describedBy={describedBy || undefined}
        placeholder={uiHint?.placeholder}
        multiline={
          uiHint?.control === "textarea" ||
          (field.type === "string" &&
            !("enum" in field) &&
            !("oneOf" in field) &&
            (field.maxLength ?? 0) > 500)
        }
        onBlur={onBlur}
        onEditStart={onEditStart}
        onChange={onChange}
        t={t}
      />
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </Field>
  )
}

function StructuredControl(input: {
  field: ConversationFormPrimitive
  inputId: string
  label: string
  labelId?: string
  required: boolean
  radio: boolean
  value: FormValue | undefined
  disabled: boolean
  invalid: boolean
  describedBy?: string
  placeholder?: string
  multiline: boolean
  onBlur: () => void
  onEditStart: () => void
  onChange: (value: FormValue) => void
  t: TFunction
}) {
  const { field } = input
  const selectOpen = useRef(false)
  if (field.type === "boolean") {
    return (
      <Checkbox
        id={input.inputId}
        checked={input.value === true}
        disabled={input.disabled}
        aria-label={input.label}
        aria-invalid={input.invalid || undefined}
        aria-describedby={input.describedBy}
        nativeButton
        render={(checkboxProps) => (
          <Label className="flex cursor-pointer items-center gap-2 rounded-lg bg-background/30 px-2.5 py-1.5 transition-colors has-data-[checked]:bg-muted/50">
            <Button
              {...checkboxProps}
              type="button"
              variant="ghost"
              size="icon-xs"
            />
            <span className="text-sm">
              {input.value === true
                ? input.t("conversation.userInput.booleanYes")
                : input.t("conversation.userInput.booleanNo")}
            </span>
          </Label>
        )}
        onCheckedChange={(checked) => input.onChange(checked === true)}
      />
    )
  }
  if (field.type === "number" || field.type === "integer") {
    return (
      <Input
        id={input.inputId}
        type="number"
        step={field.type === "integer" ? 1 : "any"}
        min={field.minimum}
        max={field.maximum}
        placeholder={input.placeholder}
        value={typeof input.value === "string" ? input.value : ""}
        disabled={input.disabled}
        aria-invalid={input.invalid || undefined}
        aria-describedby={input.describedBy}
        onChange={(event) => input.onChange(event.target.value)}
      />
    )
  }
  if (field.type === "array") {
    const selected = Array.isArray(input.value) ? input.value : []
    return (
      <div
        role="group"
        aria-label={input.label}
        aria-invalid={input.invalid || undefined}
        aria-describedby={input.describedBy}
        className="grid gap-1.5 sm:grid-cols-2"
      >
        {enumOptions(field).map((option, index) => {
          const optionId = `${input.inputId}-option-${index}`
          return (
            <Checkbox
              key={option.value}
              id={optionId}
              checked={selected.includes(option.value)}
              disabled={input.disabled}
              nativeButton
              render={(checkboxProps) => (
                <Label className="flex cursor-pointer items-start gap-2.5 rounded-lg bg-background/30 px-2.5 py-2 transition-colors has-data-[checked]:bg-muted/50">
                  <Button
                    {...checkboxProps}
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-sm font-medium">{option.label}</span>
                    {option.description && (
                      <span className="text-xs leading-4 text-muted-foreground">
                        {option.description}
                      </span>
                    )}
                  </span>
                </Label>
              )}
              onCheckedChange={(checked) =>
                input.onChange(
                  checked === true
                    ? [...selected, option.value]
                    : selected.filter((value) => value !== option.value)
                )
              }
            />
          )
        })}
      </div>
    )
  }
  if ("enum" in field || "oneOf" in field) {
    const options = enumOptions(field)
    const selected = typeof input.value === "string" ? input.value : ""
    if (input.radio) {
      return (
        <RadioGroup
          aria-labelledby={input.labelId}
          aria-required={input.required || undefined}
          aria-invalid={input.invalid || undefined}
          aria-describedby={input.describedBy}
          value={selected || null}
          disabled={input.disabled}
          onValueChange={(value) => {
            if (typeof value === "string") input.onChange(value)
          }}
        >
          {options.map((option, index) => {
            const optionId = `${input.inputId}-option-${index}`
            return (
              <RadioGroupOption
                key={option.value}
                htmlFor={optionId}
                className="min-w-0 grow basis-56 items-start"
              >
                <RadioGroupItem id={optionId} value={option.value} />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm">{option.label}</span>
                  {option.description && (
                    <span className="text-xs leading-4 text-muted-foreground">
                      {option.description}
                    </span>
                  )}
                </span>
              </RadioGroupOption>
            )
          })}
        </RadioGroup>
      )
    }
    return (
      <Select
        modal={false}
        value={selected || null}
        disabled={input.disabled}
        onOpenChange={(open, { reason }) => {
          // Focus can land on the popup itself before any listbox option.
          // While open, let Base UI distinguish leaving from returning to the trigger.
          selectOpen.current = open
          if (input.disabled) return
          if (open) {
            input.onEditStart()
          } else if (reason === "focus-out" || reason === "outside-press") {
            input.onBlur()
          }
        }}
        onValueChange={(value) => input.onChange(value ?? "")}
      >
        <SelectTrigger
          id={input.inputId}
          className="w-full"
          aria-invalid={input.invalid || undefined}
          aria-describedby={input.describedBy}
          onBlur={() => {
            if (!input.disabled && !selectOpen.current) input.onBlur()
          }}
        >
          <SelectValue>
            {options.find((option) => option.value === selected)?.label ??
              input.t("conversation.userInput.selectPlaceholder")}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span>{option.label}</span>
                  {option.description && (
                    <span className="text-xs leading-4 text-muted-foreground">
                      {option.description}
                    </span>
                  )}
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    )
  }
  if ("format" in field && field.format === "date") {
    return (
      <DatePicker
        id={input.inputId}
        value={typeof input.value === "string" ? input.value : ""}
        disabled={input.disabled}
        placeholder={input.t("conversation.userInput.datePlaceholder")}
        clearLabel={input.t("conversation.userInput.clearDate")}
        size="sm"
        onValueChange={input.onChange}
      />
    )
  }
  if ("format" in field && field.format === "date-time") {
    return (
      <DateTimePicker
        id={input.inputId}
        value={typeof input.value === "string" ? input.value : ""}
        disabled={input.disabled}
        label={input.label}
        datePlaceholder={input.t("conversation.userInput.datePlaceholder")}
        clearDateLabel={input.t("conversation.userInput.clearDate")}
        hourLabel={input.t("conversation.userInput.hour")}
        minuteLabel={input.t("conversation.userInput.minute")}
        size="sm"
        className="gap-1.5 sm:grid-cols-[minmax(0,1.55fr)_minmax(6.5rem,0.8fr)]"
        onValueChange={input.onChange}
      />
    )
  }
  const shared = {
    id: input.inputId,
    value: typeof input.value === "string" ? input.value : "",
    disabled: input.disabled,
    maxLength: "maxLength" in field ? field.maxLength : undefined,
    placeholder:
      input.placeholder ?? input.t("conversation.userInput.answerPlaceholder"),
    "aria-invalid": input.invalid || undefined,
    "aria-describedby": input.describedBy,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      input.onChange(event.target.value),
  }
  return input.multiline ? (
    <Textarea {...shared} rows={3} />
  ) : (
    <Input
      {...shared}
      type={
        "format" in field && field.format === "email"
          ? "email"
          : "format" in field && field.format === "uri"
            ? "url"
            : "text"
      }
    />
  )
}

function formatRecommendation(
  field: ConversationFormPrimitive,
  value: ConversationFormResponseValue,
  t: TFunction
): string {
  if (typeof value === "boolean")
    return t(
      value
        ? "conversation.userInput.booleanYes"
        : "conversation.userInput.booleanNo"
    )
  const options =
    field.type === "array"
      ? "anyOf" in field.items
        ? field.items.anyOf
        : field.items.enum.map((value) => ({ const: value, title: value }))
      : field.type === "string" && "oneOf" in field
        ? field.oneOf
        : field.type === "string" && "enum" in field
          ? field.enum.map((value, index) => ({
              const: value,
              title:
                "enumNames" in field
                  ? (field.enumNames?.[index] ?? value)
                  : value,
            }))
          : []
  const label = (entry: string) =>
    options.find((option) => option.const === entry)?.title ?? entry
  return Array.isArray(value)
    ? value.map(label).join(", ")
    : typeof value === "string"
      ? label(value)
      : String(value)
}

function initialValues(request: StructuredRequest): Record<string, FormValue> {
  const persisted =
    request.response_content ??
    ((request.status === "pending" || request.status === "answering") &&
    request.waiting_policy?.kind === "optional"
      ? request.waiting_policy.recommendation
      : null)
  const useSchemaDefaults =
    persisted === null &&
    (request.status === "pending" || request.status === "answering")
  return Object.fromEntries(
    Object.entries(request.requested_schema.properties).map(
      ([fieldId, field]) => {
        const hasPersistedValue =
          persisted !== null &&
          Object.prototype.hasOwnProperty.call(persisted, fieldId)
        const persistedValue = hasPersistedValue
          ? persisted?.[fieldId]
          : undefined
        if (field.type === "array") {
          return [
            fieldId,
            Array.isArray(persistedValue)
              ? persistedValue
              : useSchemaDefaults
                ? (field.default ?? [])
                : [],
          ]
        }
        if (field.type === "boolean") {
          return [
            fieldId,
            typeof persistedValue === "boolean"
              ? persistedValue
              : useSchemaDefaults
                ? (field.default ?? false)
                : false,
          ]
        }
        if (field.type === "number" || field.type === "integer") {
          return [
            fieldId,
            typeof persistedValue === "number"
              ? String(persistedValue)
              : !useSchemaDefaults || field.default === undefined
                ? ""
                : String(field.default),
          ]
        }
        const stringValue =
          typeof persistedValue === "string"
            ? persistedValue
            : useSchemaDefaults
              ? (field.default ?? "")
              : ""
        if ("format" in field && field.format === "date-time" && stringValue) {
          const parsed = dayjs(stringValue)
          return [
            fieldId,
            parsed.isValid() ? parsed.format("YYYY-MM-DDTHH:mm") : "",
          ]
        }
        return [fieldId, stringValue]
      }
    )
  )
}

function buildResponseContent(
  request: StructuredRequest,
  values: Record<string, FormValue>
): ConversationFormResponseContent {
  const required = new Set(request.requested_schema.required ?? [])
  const content: ConversationFormResponseContent = {}
  for (const [fieldId, field] of Object.entries(
    request.requested_schema.properties
  )) {
    const value = values[fieldId]
    if (field.type === "boolean") {
      content[fieldId] = value === true
      continue
    }
    if (field.type === "number" || field.type === "integer") {
      if (typeof value === "string" && value.trim() !== "") {
        content[fieldId] = Number(value)
      }
      continue
    }
    if (field.type === "array") {
      const selected = Array.isArray(value) ? value : []
      if (selected.length > 0 || required.has(fieldId)) {
        content[fieldId] = selected
      }
      continue
    }
    if (typeof value !== "string" || (!value && !required.has(fieldId))) {
      continue
    }
    if ("format" in field && field.format === "date-time") {
      const parsed = dayjs(value)
      if (parsed.isValid()) content[fieldId] = parsed.toISOString()
      continue
    }
    content[fieldId] = value
  }
  return content
}

function validateField(
  field: ConversationFormPrimitive,
  value: FormValue | undefined,
  required: boolean,
  t: TFunction
): string | null {
  const empty =
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  if (empty) {
    return required ? t("conversation.userInput.validation.required") : null
  }
  if (field.type === "boolean") {
    return typeof value === "boolean"
      ? null
      : t("conversation.userInput.validation.invalid")
  }
  if (field.type === "number" || field.type === "integer") {
    const number = typeof value === "string" ? Number(value) : Number.NaN
    if (!Number.isFinite(number)) {
      return t("conversation.userInput.validation.invalidNumber")
    }
    if (field.type === "integer" && !Number.isInteger(number)) {
      return t("conversation.userInput.validation.integer")
    }
    if (field.minimum !== undefined && number < field.minimum) {
      return t("conversation.userInput.validation.minimum", {
        value: field.minimum,
      })
    }
    if (field.maximum !== undefined && number > field.maximum) {
      return t("conversation.userInput.validation.maximum", {
        value: field.maximum,
      })
    }
    return null
  }
  if (field.type === "array") {
    if (!Array.isArray(value)) {
      return t("conversation.userInput.validation.invalid")
    }
    if (field.minItems !== undefined && value.length < field.minItems) {
      return t("conversation.userInput.validation.minimumSelections", {
        count: field.minItems,
      })
    }
    if (field.maxItems !== undefined && value.length > field.maxItems) {
      return t("conversation.userInput.validation.maximumSelections", {
        count: field.maxItems,
      })
    }
    return conversationFormValueMatchesField(field, value)
      ? null
      : t("conversation.userInput.validation.invalid")
  }
  if (typeof value !== "string") {
    return t("conversation.userInput.validation.invalid")
  }
  const minLength = "minLength" in field ? field.minLength : undefined
  const maxLength = "maxLength" in field ? field.maxLength : undefined
  if (minLength !== undefined && value.length < minLength) {
    return t("conversation.userInput.validation.minimumLength", {
      count: minLength,
    })
  }
  if (maxLength !== undefined && value.length > maxLength) {
    return t("conversation.userInput.validation.maximumLength", {
      count: maxLength,
    })
  }
  if (!conversationFormValueMatchesField(field, value)) {
    if ("format" in field) {
      if (field.format === "email") {
        return t("conversation.userInput.validation.invalidEmail")
      }
      if (field.format === "uri") {
        return t("conversation.userInput.validation.invalidUri")
      }
      if (field.format === "date") {
        return t("conversation.userInput.validation.invalidDate")
      }
      if (field.format === "date-time") {
        return t("conversation.userInput.validation.invalidDateTime")
      }
    }
    return t("conversation.userInput.validation.invalid")
  }
  return null
}

function enumOptions(
  field: Extract<ConversationFormPrimitive, { type: "string" | "array" }>
): Array<{ value: string; label: string; description?: string }> {
  if (field.type === "array") {
    return "enum" in field.items
      ? field.items.enum.map((value) => ({ value, label: value }))
      : field.items.anyOf.map((option) => ({
          value: option.const,
          label: option.title,
          ...(option.description ? { description: option.description } : {}),
        }))
  }
  if ("oneOf" in field) {
    return field.oneOf.map((option) => ({
      value: option.const,
      label: option.title,
      ...(option.description ? { description: option.description } : {}),
    }))
  }
  if ("enum" in field) {
    return field.enum.map((value, index) => ({
      value,
      label: "enumNames" in field ? (field.enumNames?.[index] ?? value) : value,
    }))
  }
  return []
}
