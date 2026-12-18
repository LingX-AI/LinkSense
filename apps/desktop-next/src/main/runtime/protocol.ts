import type { Part } from '../../shared/protocol'

export type ObjectValue = Record<string, unknown>
export function object(value: unknown): ObjectValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as ObjectValue)
    : {}
}
export function array(value: unknown): ObjectValue[] {
  return Array.isArray(value) ? value.map(object) : []
}
export function string(value: unknown): string {
  return typeof value === 'string' ? value : ''
}
export interface OpenParams {
  taskId?: string
  browserMcpUrl?: string
  computerMcpUrl?: string
  cwd: string
  sessionId?: string
  config?: Record<string, unknown>
}
export interface RuntimeSink {
  part(key: string, part: Part): void
  event(type: string, data: unknown, sourceSessionId?: string): void
  request(
    method: 'permission.request' | 'elicitation.request' | 'model-provider.resolve' | 'shared-model-provider.resolve',
    params: unknown,
    signal?: AbortSignal,
  ): Promise<unknown>
  config(options: unknown[]): void
}
export interface NativeDriver {
  open(params: OpenParams): Promise<{ sessionId: string }>
  prompt(input: ObjectValue[]): Promise<ObjectValue>
  command?(command: string, argument: string): Promise<ObjectValue>
  steer?(text: string): Promise<void>
  configure(id: string, value: unknown): Promise<void>
  cancel(): Promise<void>
  close(): void
}
export function selectOption(
  id: string,
  name: string,
  category: string,
  currentValue: string,
  options: { value: string; name: string }[],
) {
  return { id, name, category, type: 'select', currentValue, options }
}

/** Provider-specific question schemas end here; the renderer only sees a form. */
export function questionForm(questions: ObjectValue[]) {
  const properties = Object.fromEntries(
    questions.map((q, i) => {
      const key = string(q.id) || string(q.question) || String(i)
      const options = array(q.options)
      const choices = options.map((option) => ({
        const: string(option.label) || string(option.value),
        title: string(option.label) || string(option.value),
        ...(option.description ? { description: string(option.description) } : {}),
      }))
      return [
        key,
        {
          type: q.multiSelect ? 'array' : 'string',
          title: string(q.question) || string(q.header),
          description: options
            .map(
              (o) =>
                `${string(o.label)}${o.description ? `: ${string(o.description)}` : ''}`,
            )
            .join('\n'),
          // A free-text field supports both the provider's options and custom answers.
          ...(!q.multiSelect && choices.length ? { oneOf: choices } : {}),
          ...(q.multiSelect
            ? {
                items: {
                  type: 'string',
                  anyOf: choices,
                  enum: options.map((o) => string(o.label)),
                },
              }
            : {}),
        },
      ]
    }),
  )
  return {
    mode: 'form',
    message: 'Please answer to continue',
    presentation: 'linksense',
    requestedSchema: {
      type: 'object',
      properties,
      required: Object.keys(properties),
    },
  }
}
