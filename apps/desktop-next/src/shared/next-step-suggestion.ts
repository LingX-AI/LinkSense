import { aiHarnessKindSchema } from '@linksense/shared/ai-harness'
import { z } from 'zod'

export const nextStepSuggestionInputSchema = z.strictObject({
  requestId: z.string().trim().min(1).max(120),
  location: z.enum(['local', 'cloud']),
  targetId: z.string().trim().min(1).max(200),
  turnId: z.string().trim().min(1).max(200),
  agent: aiHarnessKindSchema.optional(),
})

export type NextStepSuggestionInput = z.infer<typeof nextStepSuggestionInputSchema>

export interface NextStepSuggestionResult {
  suggestion: string | null
}

export interface CloudSuggestionMessage {
  role: 'user' | 'assistant'
  content_text: string
  turn_id: string | null
}

export interface CloudSuggestionTurn {
  id: string
  sequence_no: number
}

export function messagesThroughCloudTurn(
  messages: readonly CloudSuggestionMessage[],
  turns: readonly CloudSuggestionTurn[],
  turnId: string,
): CloudSuggestionMessage[] {
  const targetSequence = turns.find(turn => turn.id === turnId)?.sequence_no
  if (targetSequence === undefined) return []
  const sequences = new Map(turns.map(turn => [turn.id, turn.sequence_no]))
  return messages.filter(message => {
    const sequence = message.turn_id === null ? undefined : sequences.get(message.turn_id)
    return sequence !== undefined && sequence <= targetSequence
  })
}
