import { sideChatSelectionMaximumLength } from '@linksense/shared'
import { z } from 'zod'

const ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/u)
const sourceText = z.string().trim().min(1).max(sideChatSelectionMaximumLength)
export const sideChatHistoryLimit = 8
export const sideChatReplyLimit = 24_000
const question = z.string().trim().min(1).max(12_000)
const history = z.array(z.strictObject({
  role: z.enum(['user', 'assistant']),
  text: z.string().min(1).max(sideChatReplyLimit),
})).max(sideChatHistoryLimit)
export const sideChatRequestSchema = z.discriminatedUnion('location', [
  z.strictObject({
    location: z.literal('local'), requestId: z.uuid(), taskId: ulid,
    source: z.strictObject({ messageId: ulid, text: sourceText }),
    agent: z.enum(['codex', 'claude']),
    model: z.string().min(1).max(256).optional(),
    effort: z.string().min(1).max(32).optional(),
    question, history,
  }),
  z.strictObject({
    location: z.literal('cloud'), requestId: z.uuid(), taskId: z.uuid(),
    source: z.strictObject({ messageId: z.uuid(), text: sourceText }),
    accountScope: z.string().min(1).max(2000),
    question,
  }),
])
export type SideChatRequest = z.infer<typeof sideChatRequestSchema>
export type SideChatLocalRequest = Extract<SideChatRequest, { location: 'local' }>
export type SideChatHistory = z.infer<typeof history>
export type SideChatTarget = Omit<SideChatLocalRequest, 'requestId' | 'question' | 'history'> |
  Omit<Extract<SideChatRequest, { location: 'cloud' }>, 'requestId' | 'question'>
